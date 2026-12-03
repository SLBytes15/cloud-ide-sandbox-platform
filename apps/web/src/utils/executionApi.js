import { DEFAULT_REQUEST_TIMEOUT_MS, withRequestTimeout } from './requestTimeout.js';

const REQUEST_FAILED_MESSAGE = 'Execution request failed. Check your connection and try again.';
const RESULT_STATUSES = new Set(['completed', 'failed', 'timeout']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isExecutionResult(value, workspaceId) {
  return isRecord(value)
    && typeof value.jobId === 'string'
    && value.workspaceId === workspaceId
    && RESULT_STATUSES.has(value.status)
    && typeof value.output === 'string'
    && (value.exitCode === null || (typeof value.exitCode === 'number' && Number.isInteger(value.exitCode)))
    && typeof value.durationMs === 'number'
    && Number.isFinite(value.durationMs)
    && value.durationMs >= 0
    && (value.error === undefined || typeof value.error === 'string');
}

export async function executeExecutionRequest(
  context,
  fetcher = fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
) {
  return withRequestTimeout(async (signal) => {
    let response;
    try {
      response = await fetcher(
        `/api/v1/workspaces/${encodeURIComponent(context.workspaceId)}/execute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: context.content, runtime: context.runtime }),
          signal,
        },
      );
    } catch (error) {
      if (error instanceof TypeError) throw new Error(REQUEST_FAILED_MESSAGE);
      throw error;
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      const message = response.ok
        ? 'The execution API returned an invalid response.'
        : `Execution request failed (HTTP ${response.status}).`;
      throw new Error(message);
    }

    if (!response.ok || !isRecord(payload) || payload.success !== true) {
      const message = isRecord(payload)
        && isRecord(payload.error)
        && typeof payload.error.message === 'string'
        && payload.error.message.trim()
        ? payload.error.message
        : `Execution request failed (HTTP ${response.status}).`;
      throw new Error(message);
    }

    if (!isExecutionResult(payload.data, context.workspaceId)) {
      throw new Error('The execution API returned an invalid result.');
    }

    const { jobId, status, output, error, exitCode, durationMs } = payload.data;
    return { jobId, status, output, error, exitCode, durationMs };
  }, timeoutMs);
}
