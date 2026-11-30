const REQUEST_FAILED_MESSAGE = 'Execution request failed. Check your connection and try again.';

export function createExecutionFlowState() {
  return { status: 'idle', requestId: 0 };
}

export function beginExecutionFlow(state, source) {
  if (state.status === 'pending' || state.status === 'running') return state;
  return { status: 'pending', requestId: state.requestId + 1, source };
}

export function resolveExecutionFlow(state, requestId, result) {
  if (state.status !== 'pending' || state.requestId !== requestId) return state;
  return { ...state, status: result.status, result, requestId };
}

export function failExecutionFlow(state, requestId, requestError) {
  if (state.status !== 'pending' || state.requestId !== requestId) return state;
  return {
    ...state,
    status: 'request-error',
    requestError: typeof requestError === 'string' && requestError.trim()
      ? requestError.trim()
      : REQUEST_FAILED_MESSAGE,
    requestId,
  };
}
