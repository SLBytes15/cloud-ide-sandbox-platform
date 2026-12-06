import { Request, Response, NextFunction } from 'express';
import { scriptRunner } from '@cloud-ide/execution';
import { ExecutionJobModel } from '../models/executionJob.model.js';
import { BadRequestError, ConflictError } from '../utils/errors.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { isDatabaseConnected } from '../config/database.js';
import type { WorkspaceRuntime } from '@cloud-ide/shared';

export const ALLOWED_RUNTIMES: readonly WorkspaceRuntime[] = ['node', 'python', 'cpp', 'go', 'rust'] as const;
export const MIN_TIMEOUT_MS = 100;
export const MAX_TIMEOUT_MS = 30000;
export const DEFAULT_TIMEOUT_MS = 5000;
export const MAX_CODE_LENGTH = 500000;
export const MAX_WORKSPACE_ID_LENGTH = 128;

// Concurrency tracking: workspaces currently executing code
export const activeWorkspaceExecutions = new Set<string>();

export function isWorkspaceExecuting(workspaceId: string): boolean {
  return activeWorkspaceExecutions.has(workspaceId);
}

export interface ValidatedExecutionInput {
  workspaceId: string;
  runtime: WorkspaceRuntime;
  code: string;
  timeoutMs: number;
}

export function validateExecutionInput(
  rawWorkspaceId: unknown,
  body: any
): ValidatedExecutionInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestError('Request body must be a valid JSON object');
  }

  const { code, runtime = 'node', timeoutMs = DEFAULT_TIMEOUT_MS, workspaceId: bodyWsId } = body;

  // Workspace ID extraction and validation
  const extractedWsId =
    (typeof rawWorkspaceId === 'string' && rawWorkspaceId.trim()) ||
    (typeof bodyWsId === 'string' && bodyWsId.trim()) ||
    'ws_default';

  if (extractedWsId.length > MAX_WORKSPACE_ID_LENGTH) {
    throw new BadRequestError(`Field "workspaceId" exceeds maximum length of ${MAX_WORKSPACE_ID_LENGTH} characters`);
  }
  if (extractedWsId.includes('\0')) {
    throw new BadRequestError('Field "workspaceId" contains illegal NUL character');
  }

  // Code validation
  if (code === undefined || code === null) {
    throw new BadRequestError('Field "code" is required');
  }
  if (typeof code !== 'string') {
    throw new BadRequestError('Field "code" must be a string');
  }
  if (!code.trim()) {
    throw new BadRequestError('Field "code" must not be empty');
  }
  if (code.length > MAX_CODE_LENGTH) {
    throw new BadRequestError(`Field "code" exceeds maximum length of ${MAX_CODE_LENGTH} characters`);
  }
  if (code.includes('\0')) {
    throw new BadRequestError('Field "code" contains illegal NUL character');
  }

  // Runtime validation
  if (typeof runtime !== 'string' || !ALLOWED_RUNTIMES.includes(runtime as WorkspaceRuntime)) {
    throw new BadRequestError(
      `Invalid runtime "${runtime}". Supported runtimes are: ${ALLOWED_RUNTIMES.join(', ')}`
    );
  }

  // Timeout validation: reject arrays, booleans, objects, null, or blank strings
  const isValidTimeoutType =
    typeof timeoutMs === 'number' ||
    (typeof timeoutMs === 'string' && timeoutMs.trim().length > 0);
  const parsedTimeout = isValidTimeoutType ? Number(timeoutMs) : NaN;
  if (!Number.isFinite(parsedTimeout) || !Number.isInteger(parsedTimeout)) {
    throw new BadRequestError('Field "timeoutMs" must be an integer');
  }
  if (parsedTimeout < MIN_TIMEOUT_MS || parsedTimeout > MAX_TIMEOUT_MS) {
    throw new BadRequestError(
      `Field "timeoutMs" must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} milliseconds`
    );
  }

  return {
    workspaceId: extractedWsId,
    runtime: runtime as WorkspaceRuntime,
    code,
    timeoutMs: parsedTimeout,
  };
}

export type RunnerLike = Pick<typeof scriptRunner, 'execute'>;

export function createExecuteHandler(runner: RunnerLike = scriptRunner) {
  return async function handleExecuteCode(req: Request, res: Response, next: NextFunction) {
    const startTime = Date.now();
    try {
      const rawWorkspaceId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const validated = validateExecutionInput(rawWorkspaceId, req.body);
      const triggeredBy = (req as any).user?.id || 'usr_anonymous';

      // Duplicate-request & concurrent execution prevention per workspace
      if (activeWorkspaceExecutions.has(validated.workspaceId)) {
        throw new ConflictError(
          `An execution job is already in progress for workspace "${validated.workspaceId}"`
        );
      }

      activeWorkspaceExecutions.add(validated.workspaceId);

      try {
        const result = await runner.execute({
          workspaceId: validated.workspaceId,
          runtime: validated.runtime,
          code: validated.code,
          timeoutMs: validated.timeoutMs,
        });

        const completedAt = new Date();
        const durationMs = typeof result.durationMs === 'number' && Number.isFinite(result.durationMs) && result.durationMs >= 0
          ? result.durationMs
          : Math.max(0, completedAt.getTime() - startTime);

        const allowedStatuses = ['completed', 'failed', 'timeout'] as const;
        const normalizedStatus = allowedStatuses.includes(result.status as any)
          ? (result.status as 'completed' | 'failed' | 'timeout')
          : 'failed';

        const normalizedResult = {
          ...result,
          jobId: typeof result.jobId === 'string' && result.jobId.trim() ? result.jobId : `job_${Date.now()}`,
          workspaceId: result.workspaceId || validated.workspaceId,
          status: normalizedStatus,
          output: typeof result.output === 'string' ? result.output : '',
          error: typeof result.error === 'string' ? result.error : undefined,
          exitCode: typeof result.exitCode === 'number' && Number.isInteger(result.exitCode)
            ? result.exitCode
            : null,
          durationMs,
        };

        // Audit log execution job if database is available
        if (isDatabaseConnected() && validated.workspaceId) {
          try {
            await ExecutionJobModel.create({
              workspaceId: validated.workspaceId,
              triggeredBy,
              command: `${validated.runtime} execution`,
              status: normalizedResult.status,
              exitCode: normalizedResult.exitCode,
              output: normalizedResult.output,
              error: normalizedResult.error,
              durationMs,
              completedAt,
            });
          } catch {
            // Non-blocking audit failure
          }
        }

        return sendSuccess(res, normalizedResult, 'Code executed successfully', 200);
      } catch (execErr: any) {
        const completedAt = new Date();
        const durationMs = Math.max(0, completedAt.getTime() - startTime);
        const failureStatus = execErr?.name === 'ExecutionTimeoutError' ? 'timeout' : 'failed';

        // Audit log failed execution job if database is available
        if (isDatabaseConnected() && validated.workspaceId) {
          try {
            await ExecutionJobModel.create({
              workspaceId: validated.workspaceId,
              triggeredBy,
              command: `${validated.runtime} execution`,
              status: failureStatus,
              exitCode: null,
              output: '',
              error: execErr?.message || 'Execution failed',
              durationMs,
              completedAt,
            });
          } catch {
            // Non-blocking audit failure
          }
        }

        throw execErr;
      } finally {
        activeWorkspaceExecutions.delete(validated.workspaceId);
      }
    } catch (err) {
      return next(err);
    }
  };
}

export const executeCode = createExecuteHandler(scriptRunner);
