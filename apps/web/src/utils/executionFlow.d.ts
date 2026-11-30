import type { ExecutionResult, ExecutionUiStatus } from './executionState.js';
import type { WorkspaceRuntime } from '@cloud-ide/shared';

export interface ExecutionFlowState {
  status: ExecutionUiStatus;
  requestId: number;
  source?: ExecutionSource;
  result?: ExecutionResult;
  requestError?: string;
}

export interface ExecutionRunContext {
  workspaceId: string;
  filePath: string;
  content: string;
  runtime: WorkspaceRuntime;
}

export interface ExecutionSource {
  workspaceId: string;
  filePath: string;
}

export function createExecutionFlowState(): ExecutionFlowState;
export function beginExecutionFlow(state: ExecutionFlowState, source?: ExecutionSource): ExecutionFlowState;
export function resolveExecutionFlow(state: ExecutionFlowState, requestId: number, result: ExecutionResult): ExecutionFlowState;
export function failExecutionFlow(state: ExecutionFlowState, requestId: number, requestError?: string): ExecutionFlowState;
