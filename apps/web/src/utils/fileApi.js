import { DEFAULT_REQUEST_TIMEOUT_MS, withRequestTimeout } from './requestTimeout.js';

const REQUEST_FAILED_MESSAGE = 'File request failed. Check your connection and try again.';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFileNode(value, workspaceId, expectedPath) {
  return isRecord(value)
    && typeof value.id === 'string'
    && value.workspaceId === workspaceId
    && typeof value.name === 'string'
    && typeof value.path === 'string'
    && value.path === expectedPath
    && (value.type === 'file' || value.type === 'directory')
    && typeof value.createdAt === 'string'
    && typeof value.updatedAt === 'string'
    && (value.content === undefined || typeof value.content === 'string');
}

async function requestFileApi(url, options, fetcher, timeoutMs) {
  return withRequestTimeout(async (signal) => {
    let response;
    try {
      response = await fetcher(url, { ...options, signal });
    } catch (error) {
      if (error instanceof TypeError) throw new Error(REQUEST_FAILED_MESSAGE);
      throw error;
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(response.ok
        ? 'The file API returned an invalid response.'
        : `File request failed (HTTP ${response.status}).`);
    }

    if (!response.ok || !isRecord(payload) || payload.success !== true) {
      const message = isRecord(payload)
        && isRecord(payload.error)
        && typeof payload.error.message === 'string'
        && payload.error.message.trim()
        ? payload.error.message
        : `File request failed (HTTP ${response.status}).`;
      throw new Error(message);
    }

    return payload.data;
  }, timeoutMs);
}

export async function createWorkspaceFile(
  workspaceId,
  file,
  fetcher = fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
) {
  const data = await requestFileApi(
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/files`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(file),
    },
    fetcher,
    timeoutMs,
  );

  if (!isFileNode(data, workspaceId, file.path) || data.name !== file.name || data.type !== file.type) {
    throw new Error('The file API returned an invalid file.');
  }
  return data;
}

export async function saveWorkspaceFile(
  fileId,
  workspaceId,
  content,
  fetcher = fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
) {
  const data = await requestFileApi(
    `/api/v1/files/${encodeURIComponent(fileId)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    },
    fetcher,
    timeoutMs,
  );

  if (!isFileNode(data, workspaceId, data?.path) || data.id !== fileId || data.type !== 'file' || data.content !== content) {
    throw new Error('The file API returned an invalid saved file.');
  }
  return data;
}

export async function deleteWorkspaceFile(
  fileId,
  fetcher = fetch,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
) {
  const data = await requestFileApi(
    `/api/v1/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
    fetcher,
    timeoutMs,
  );

  if (!isRecord(data) || data.deleted !== true || data.id !== fileId) {
    throw new Error('The file API returned an invalid delete result.');
  }
}
