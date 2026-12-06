import { randomUUID } from 'node:crypto';

export type ExecutionStatus = 'pending' | 'running' | 'completed' | 'failed' | 'timeout';

export interface ExecutionRequest {
  workspaceId: string;
  entryFile?: string;
  command?: string;
}

export interface ExecutionJob {
  id: string;
  workspaceId: string;
  command: string;
  status: ExecutionStatus;
  exitCode?: number | null;
  stdout: string;
  stderr: string;
  error?: string;
  durationMs: number;
  createdAt: string;
  completedAt?: string;
}

export interface RuntimeResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RuntimeAdapter {
  isAvailable(): Promise<boolean>;
  run(job: ExecutionJob, signal: AbortSignal): Promise<RuntimeResult>;
  cleanup(jobId: string): Promise<void>;
}

export interface RuntimeOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  idFactory?: () => string;
  now?: () => number;
}

export class ExecutionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutionValidationError';
  }
}

export class ExecutionTimeoutError extends Error {
  constructor(jobId: string) {
    super(`Execution ${jobId} exceeded the configured timeout`);
    this.name = 'ExecutionTimeoutError';
  }
}

export class RuntimeUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = 'RUNTIME_UNAVAILABLE';

  constructor(message = 'Isolated code execution is unavailable') {
    super(message);
    this.name = 'RuntimeUnavailableError';
  }
}

function validateText(value: unknown, field: string, maxLength: number, required = false): string | undefined {
  if (value === undefined) {
    if (required) throw new ExecutionValidationError(`${field} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw new ExecutionValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new ExecutionValidationError(`${field} must not be empty`);
  if (trimmed.length > maxLength) throw new ExecutionValidationError(`${field} exceeds ${maxLength} characters`);
  if (trimmed.includes('\0')) throw new ExecutionValidationError(`${field} contains a NUL character`);
  return trimmed || undefined;
}

export function validateExecutionRequest(input: ExecutionRequest): ExecutionRequest {
  if (!input || typeof input !== 'object') throw new ExecutionValidationError('request must be an object');
  const workspaceId = validateText(input.workspaceId, 'workspaceId', 128, true);
  const entryFile = validateText(input.entryFile, 'entryFile', 1024);
  const command = validateText(input.command, 'command', 4096);
  return {
    workspaceId: workspaceId!,
    ...(entryFile ? { entryFile } : {}),
    ...(command ? { command } : {})
  };
}

export class ExecutionJobManager {
  private readonly jobs = new Map<string, ExecutionJob>();

  constructor(
    private readonly idFactory: () => string = randomUUID,
    private readonly now: () => number = Date.now
  ) {}

  create(request: ExecutionRequest): ExecutionJob {
    const validated = validateExecutionRequest(request);
    const now = this.now();
    const id = this.idFactory();
    if (this.jobs.has(id)) throw new Error('Execution job ID already exists');
    const job: ExecutionJob = {
      id,
      workspaceId: validated.workspaceId,
      command: validated.command ?? validated.entryFile ?? '',
      status: 'pending',
      stdout: '',
      stderr: '',
      durationMs: 0,
      createdAt: new Date(now).toISOString()
    };
    this.jobs.set(job.id, job);
    return { ...job };
  }

  transition(jobId: string, status: ExecutionStatus, details: Partial<ExecutionJob> = {}): ExecutionJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`Unknown execution job: ${jobId}`);
    const validTransition =
      (job.status === 'pending' && (status === 'running' || status === 'failed'))
      || (job.status === 'running' && (
        status === 'completed' || status === 'failed' || status === 'timeout'
      ));
    if (!validTransition) {
      throw new Error(`Invalid execution job transition: ${job.status} -> ${status}`);
    }

    job.status = status;
    if (details.exitCode !== undefined) job.exitCode = details.exitCode;
    if (details.stdout !== undefined) job.stdout = details.stdout;
    if (details.stderr !== undefined) job.stderr = details.stderr;
    if (details.error !== undefined) job.error = details.error;
    if (details.durationMs !== undefined) job.durationMs = details.durationMs;
    if (status === 'completed' || status === 'failed' || status === 'timeout') {
      job.completedAt = new Date(this.now()).toISOString();
    }
    this.jobs.set(jobId, job);
    return { ...job };
  }

  get(jobId: string): ExecutionJob | undefined {
    const job = this.jobs.get(jobId);
    return job ? { ...job } : undefined;
  }
}

function truncateOutput(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const encoder = new TextEncoder();
  let bytes = encoder.encode(value);
  if (bytes.length <= maxBytes) return { value, truncated: false };
  bytes = bytes.subarray(0, maxBytes);
  return { value: new TextDecoder().decode(bytes), truncated: true };
}

export class ExecutionRuntime {
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(
    private readonly adapter: RuntimeAdapter | undefined,
    private readonly jobs: ExecutionJobManager,
    options: RuntimeOptions = {}
  ) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxOutputBytes = options.maxOutputBytes ?? 1_048_576;

    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > 2_147_483_647) {
      throw new ExecutionValidationError('timeoutMs must be a positive integer supported by the runtime');
    }
    if (!Number.isSafeInteger(this.maxOutputBytes) || this.maxOutputBytes <= 0) {
      throw new ExecutionValidationError('maxOutputBytes must be a positive safe integer');
    }
  }

  async execute(request: ExecutionRequest): Promise<ExecutionJob> {
    const validatedRequest = validateExecutionRequest(request);
    const adapter = await this.ensureRuntimeAvailable();
    const job = this.jobs.create(validatedRequest);
    const running = this.jobs.transition(job.id, 'running');
    const startedAt = Date.now();
    const controller = new AbortController();

    try {
      const result = await this.runWithTimeout(adapter, running, controller);
      const stdout = truncateOutput(result.stdout, this.maxOutputBytes);
      const stderr = truncateOutput(result.stderr, this.maxOutputBytes);
      const stderrValue = stderr.truncated
        ? `${stderr.value}\n[output truncated]`
        : stderr.value;
      const stdoutValue = stdout.truncated ? `${stdout.value}\n[output truncated]` : stdout.value;
      const durationMs = Date.now() - startedAt;
      const cleanupSucceeded = await this.cleanup(adapter, job.id);
      if (!cleanupSucceeded) {
        return this.jobs.transition(job.id, 'failed', {
          exitCode: result.exitCode,
          stdout: stdoutValue,
          stderr: stderrValue,
          error: 'Cleanup failed',
          durationMs
        });
      }
      const succeeded = result.exitCode === 0;
      return this.jobs.transition(job.id, succeeded ? 'completed' : 'failed', {
        exitCode: result.exitCode,
        stdout: stdoutValue,
        stderr: stderrValue,
        ...(!succeeded ? { error: 'Execution exited with a non-zero status' } : {}),
        durationMs
      });
    } catch (error) {
      const timedOut = error instanceof ExecutionTimeoutError;
      const cleanupSucceeded = await this.cleanup(adapter, job.id);
      return this.jobs.transition(job.id, cleanupSucceeded && timedOut ? 'timeout' : 'failed', {
        exitCode: null,
        error: `${timedOut ? 'Execution timed out' : 'Execution failed'}${cleanupSucceeded ? '' : '; cleanup failed'}`,
        durationMs: Date.now() - startedAt
      });
    }
  }

  private async ensureRuntimeAvailable(): Promise<RuntimeAdapter> {
    const adapter = this.adapter;
    try {
      if (
        !adapter
        || typeof adapter.isAvailable !== 'function'
        || typeof adapter.run !== 'function'
        || typeof adapter.cleanup !== 'function'
      ) {
        throw new RuntimeUnavailableError();
      }
      if (await adapter.isAvailable() === true) return adapter;
    } catch {
      // Health-check details are intentionally not exposed to callers.
    }
    throw new RuntimeUnavailableError();
  }

  private async cleanup(adapter: RuntimeAdapter, jobId: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(() => adapter.cleanup(jobId)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Cleanup timed out')), this.timeoutMs);
        })
      ]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private runWithTimeout(
    adapter: RuntimeAdapter,
    job: ExecutionJob,
    controller: AbortController
  ): Promise<RuntimeResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<RuntimeResult>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ExecutionTimeoutError(job.id));
      }, this.timeoutMs);
    });

    return Promise.race([
      Promise.resolve().then(() => adapter.run(job, controller.signal)),
      timeout
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }
}
