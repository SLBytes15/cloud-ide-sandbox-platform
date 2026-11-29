const REQUEST_FAILED_MESSAGE = 'Execution request failed. Check your connection and try again.';

export function createExecutionFlowState() {
  return { status: 'idle', requestId: 0 };
}

export function beginExecutionFlow(state) {
  if (state.status === 'pending' || state.status === 'running') return state;
  return { status: 'pending', requestId: state.requestId + 1 };
}

export function resolveExecutionFlow(state, requestId, result) {
  if (state.status !== 'pending' || state.requestId !== requestId) return state;
  return { status: result.status, result, requestId };
}

export function failExecutionFlow(state, requestId) {
  if (state.status !== 'pending' || state.requestId !== requestId) return state;
  return { status: 'request-error', requestError: REQUEST_FAILED_MESSAGE, requestId };
}
