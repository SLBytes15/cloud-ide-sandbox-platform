import type { ExecutionResult } from './executionState.js';
import type { ExecutionRunContext } from './executionFlow.js';

export function executeExecutionRequest(
  context: ExecutionRunContext,
  fetcher?: typeof fetch,
  timeoutMs?: number,
): Promise<ExecutionResult>;
