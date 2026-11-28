import type { ExecutionResult, ExecutionUiStatus } from './executionState.js';
import type { WorkspaceRuntime } from '@cloud-ide/shared';

export interface ExecutionFlowState {
  status: ExecutionUiStatus;
  requestId: number;
  result?: ExecutionResult;
  requestError?: string;
}

export interface ExecutionRunContext {
  workspaceId: string;
  filePath: string;
  content: string;
  runtime: WorkspaceRuntime;
}

export function createExecutionFlowState(): ExecutionFlowState;
export function beginExecutionFlow(state: ExecutionFlowState): ExecutionFlowState;
export function resolveExecutionFlow(state: ExecutionFlowState, requestId: number, result: ExecutionResult): ExecutionFlowState;
export function failExecutionFlow(state: ExecutionFlowState, requestId: number): ExecutionFlowState;
