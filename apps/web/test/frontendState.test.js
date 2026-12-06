import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEditorModelPath,
  createWorkspaceEditorState,
  addWorkspaceFile,
  closeWorkspaceFile,
  findWorkspaceFile,
  markWorkspaceFileSaved,
  openWorkspaceFile,
  removeFileTreeItem,
  removeWorkspaceFileState,
  replaceWorkspaceFiles,
  updateWorkspaceFileContent,
  updateWorkspaceEditorState,
} from '../src/utils/workspaceState.js';
import {
  createWorkspaceFile,
  deleteWorkspaceFile,
  saveWorkspaceFile,
} from '../src/utils/fileApi.js';
import {
  createTerminalSocketUrl,
  terminalConnectionTransition,
} from '../src/utils/terminalConnection.js';
import {
  getExecutionOutputSections,
  hasExecutionOutput,
  adaptExecutionJob,
  getExecutionStatusLabel,
} from '../src/utils/executionState.js';
import {
  beginExecutionFlow,
  createExecutionFlowState,
  failExecutionFlow,
  resolveExecutionFlow,
} from '../src/utils/executionFlow.js';
import { executeExecutionRequest } from '../src/utils/executionApi.js';
import { withRequestTimeout } from '../src/utils/requestTimeout.js';

test('opening, switching, and closing file tabs preserves each file buffer', () => {
  const initial = createWorkspaceEditorState([], [
    { path: '/src/one.js', content: 'one' },
    { path: '/src/two.js', content: 'two' },
  ]);
  const first = openWorkspaceFile(initial, 'ws-1', '/src/one.js');
  const second = openWorkspaceFile(first, 'ws-1', '/src/two.js');
  const switched = openWorkspaceFile(second, 'ws-1', '/src/one.js');

  assert.deepEqual(switched.openTabs.map((tab) => tab.path), ['/src/one.js', '/src/two.js']);
  assert.equal(switched.activeTabPath, '/src/one.js');
  assert.equal(switched.fileBuffers.get(switched.activeTabPath), 'one');

  const closed = closeWorkspaceFile(switched, '/src/one.js');
  assert.deepEqual(closed.openTabs.map((tab) => tab.path), ['/src/two.js']);
  assert.equal(closed.activeTabPath, '/src/two.js');
  assert.equal(closed.fileBuffers.get('/src/two.js'), 'two');
});

test('closing a dirty tab requires confirmation and can be cancelled', () => {
  const initial = createWorkspaceEditorState([], [
    { path: '/src/one.js', content: 'edited' },
  ], [
    { id: 'one', name: 'one.js', path: '/src/one.js', isDirty: true },
  ], '/src/one.js');

  let confirmedPath = '';
  const cancelled = closeWorkspaceFile(initial, '/src/one.js', (path) => {
    confirmedPath = path;
    return false;
  });
  assert.equal(cancelled, initial);
  assert.equal(confirmedPath, '/src/one.js');

  const confirmed = closeWorkspaceFile(initial, '/src/one.js', () => true);
  assert.deepEqual(confirmed.openTabs, []);
  assert.equal(confirmed.activeTabPath, '');
});

test('editor content changes update the active file buffer and mark its tab dirty', () => {
  const initial = createWorkspaceEditorState([], [
    { path: '/src/one.js', content: 'one' },
    { path: '/src/two.js', content: 'two' },
  ], [
    { id: 'one', name: 'one.js', path: '/src/one.js' },
    { id: 'two', name: 'two.js', path: '/src/two.js' },
  ], '/src/one.js');

  const updated = updateWorkspaceFileContent(initial, '/src/one.js', 'edited');
  assert.equal(updated.fileBuffers.get('/src/one.js'), 'edited');
  assert.equal(updated.fileBuffers.get('/src/two.js'), 'two');
  assert.equal(updated.openTabs.find((tab) => tab.path === '/src/one.js').isDirty, true);
  assert.equal(updated.openTabs.find((tab) => tab.path === '/src/two.js').isDirty, undefined);
});

test('created files are persisted in editor state and saved snapshots preserve edits made in flight', () => {
  const file = {
    id: 'file-new',
    workspaceId: 'ws-1',
    name: 'new.js',
    path: '/new.js',
    type: 'file',
    content: '',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  };
  const added = addWorkspaceFile(createWorkspaceEditorState([], []), 'ws-1', file);
  assert.equal(findWorkspaceFile(added.fileTree, '/new.js').id, 'file-new');
  assert.equal(added.activeTabPath, '/new.js');
  assert.equal(added.openTabs[0].isDirty, undefined);

  const requestSnapshot = updateWorkspaceFileContent(added, '/new.js', 'saved draft');
  const latestEdit = updateWorkspaceFileContent(requestSnapshot, '/new.js', 'newer edit');
  const saved = markWorkspaceFileSaved(latestEdit, '/new.js', 'saved draft');
  assert.equal(saved.fileBuffers.get('/new.js'), 'newer edit');
  assert.equal(saved.savedBuffers.get('/new.js'), 'saved draft');
  assert.equal(saved.openTabs[0].isDirty, true);

  const reverted = updateWorkspaceFileContent(saved, '/new.js', 'saved draft');
  assert.equal(reverted.openTabs[0].isDirty, false);

  const removed = removeWorkspaceFileState(reverted, '/new.js');
  assert.equal(removed.activeTabPath, '');
  assert.equal(removed.fileBuffers.has('/new.js'), false);
  assert.equal(removed.savedBuffers.has('/new.js'), false);
});

test('workspace buffers and tabs remain isolated for identical paths', () => {
  let states = new Map([
    ['one', createWorkspaceEditorState([], [{ path: '/src/index.js', content: 'one' }], [
      { id: 'one-tab', name: 'index.js', path: '/src/index.js' },
    ], '/src/index.js')],
    ['two', createWorkspaceEditorState([], [{ path: '/src/index.js', content: 'two' }], [
      { id: 'two-tab', name: 'index.js', path: '/src/index.js' },
    ], '/src/index.js')],
  ]);

  states = updateWorkspaceEditorState(states, 'one', (state) => ({
    ...state,
    fileBuffers: new Map(state.fileBuffers).set('/src/index.js', 'edited one'),
  }));

  assert.equal(states.get('one').fileBuffers.get('/src/index.js'), 'edited one');
  assert.equal(states.get('two').fileBuffers.get('/src/index.js'), 'two');
  assert.equal(states.get('two').openTabs[0].id, 'two-tab');
});

test('Monaco model paths are unique across workspaces for the same file path', () => {
  assert.notEqual(
    createEditorModelPath('workspace one', '/src/index.js'),
    createEditorModelPath('workspace-two', '/src/index.js'),
  );
  assert.equal(createEditorModelPath('workspace one', '/src/index.js'), '/workspace%20one/src/index.js');
});

test('loading server files keeps a dirty buffer and drops stale clean tabs', () => {
  const current = createWorkspaceEditorState([], [
    { path: '/dirty.js', content: 'local edit' },
    { path: '/clean.js', content: 'old content' },
  ], [
    { id: 'dirty', name: 'dirty.js', path: '/dirty.js', isDirty: true },
    { id: 'clean', name: 'clean.js', path: '/clean.js' },
  ], '/clean.js');

  const next = replaceWorkspaceFiles(current, [], [
    { path: '/dirty.js', content: 'server version' },
    { path: '/fresh.js', content: 'fresh' },
  ]);

  assert.equal(next.fileBuffers.get('/dirty.js'), 'local edit');
  assert.equal(next.fileBuffers.get('/fresh.js'), 'fresh');
  assert.deepEqual(next.openTabs.map((tab) => tab.path), ['/dirty.js']);
  assert.equal(next.activeTabPath, '/dirty.js');
});

test('nested file removal updates the matching tree node only', () => {
  const tree = [{
    id: 'src', name: 'src', path: '/src', type: 'directory', children: [
      { id: 'a', name: 'a.js', path: '/src/a.js', type: 'file' },
      { id: 'b', name: 'b.js', path: '/src/b.js', type: 'file' },
    ],
  }];

  const next = removeFileTreeItem(tree, '/src/a.js');
  assert.deepEqual(next[0].children.map((item) => item.path), ['/src/b.js']);
  assert.equal(tree[0].children.length, 2);
});

test('terminal socket URL uses ws/wss and safely encodes workspace id', () => {
  assert.equal(
    createTerminalSocketUrl({ protocol: 'http:', host: 'localhost:5173' }, 'workspace one'),
    'ws://localhost:5173/ws/terminal?workspaceId=workspace+one',
  );
  assert.equal(
    createTerminalSocketUrl({ protocol: 'https:', host: 'ide.example.test' }, 'ws-2'),
    'wss://ide.example.test/ws/terminal?workspaceId=ws-2',
  );
});

test('terminal lifecycle does not report a closed or failed socket as connected', () => {
  let status = terminalConnectionTransition('disconnected', 'connect');
  assert.equal(status, 'connecting');
  status = terminalConnectionTransition(status, 'open');
  assert.equal(status, 'connected');
  status = terminalConnectionTransition(status, 'reconnect');
  assert.equal(status, 'reconnecting');
  status = terminalConnectionTransition(status, 'error');
  assert.equal(status, 'error');
  assert.equal(terminalConnectionTransition(status, 'close'), 'error');
  assert.equal(terminalConnectionTransition('connected', 'disconnect'), 'disconnected');
  assert.equal(terminalConnectionTransition('connected', 'dispose'), 'closed');
});

test('execution panel labels only states supported by the shared job model', () => {
  assert.equal(getExecutionStatusLabel('idle'), 'Idle');
  assert.equal(getExecutionStatusLabel('pending'), 'Pending');
  assert.equal(getExecutionStatusLabel('running'), 'Running');
  assert.equal(getExecutionStatusLabel('completed'), 'Completed');
  assert.equal(getExecutionStatusLabel('failed'), 'Failed');
  assert.equal(getExecutionStatusLabel('timeout'), 'Timed out');
  assert.equal(getExecutionStatusLabel('request-error'), 'Unavailable');
});

test('execution output avoids rendering identical error text twice', () => {
  assert.deepEqual(
    getExecutionOutputSections({ status: 'failed', output: 'SyntaxError', error: 'SyntaxError', exitCode: 1, durationMs: 2 }),
    { output: 'SyntaxError', error: '' },
  );
  assert.deepEqual(
    getExecutionOutputSections({ status: 'failed', output: 'before error', error: 'ReferenceError', exitCode: 1, durationMs: 2 }),
    { output: 'before error', error: 'ReferenceError' },
  );
});

test('execution empty state appears only when output and error are both empty', () => {
  assert.equal(hasExecutionOutput({ status: 'completed', output: '', exitCode: 0, durationMs: 1 }), false);
  assert.equal(hasExecutionOutput({ status: 'failed', output: '', error: 'SyntaxError', exitCode: 1, durationMs: 1 }), true);
});

test('shared execution jobs adapt into the panel without inventing pending results', () => {
  const pendingFixture = {
    id: 'job-1', workspaceId: 'ws-1', command: 'node /src/index.js', status: 'pending', createdAt: '2026-11-26T00:00:00.000Z',
  };
  assert.deepEqual(adaptExecutionJob(pendingFixture), { status: 'pending' });

  const failedFixture = {
    ...pendingFixture, status: 'failed', output: '', error: 'SyntaxError', exitCode: 1, durationMs: 7,
  };
  assert.deepEqual(adaptExecutionJob(failedFixture), {
    status: 'failed',
    result: { jobId: 'job-1', status: 'failed', output: '', error: 'SyntaxError', exitCode: 1, durationMs: 7 },
  });
});

test('execution flow prevents duplicate submissions while pending', () => {
  const pending = beginExecutionFlow(createExecutionFlowState());
  assert.equal(pending.status, 'pending');
  assert.equal(pending.result, undefined);
  assert.equal(pending.requestId, 1);
  assert.equal(beginExecutionFlow(pending), pending);
});

test('execution errors can be retried and stale responses are ignored', () => {
  const firstRequest = beginExecutionFlow(createExecutionFlowState());
  const failed = failExecutionFlow(firstRequest, firstRequest.requestId);
  assert.equal(failed.status, 'request-error');
  assert.match(failed.requestError, /connection/);

  const retry = beginExecutionFlow(failed);
  assert.equal(retry.status, 'pending');
  assert.equal(retry.requestId, 2);
  assert.equal(resolveExecutionFlow(retry, firstRequest.requestId, {
    status: 'completed', output: 'stale', exitCode: 0, durationMs: 1,
  }), retry);

  const completed = resolveExecutionFlow(retry, retry.requestId, {
    status: 'completed', output: '', exitCode: 0, durationMs: 2,
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.result.output, '');
});

test('execution flow keeps results attached to the file that was run', () => {
  const source = { workspaceId: 'ws-old', filePath: '/src/old.js' };
  const pending = beginExecutionFlow(createExecutionFlowState(), source);
  const completed = resolveExecutionFlow(pending, pending.requestId, {
    status: 'completed', output: 'old result', exitCode: 0, durationMs: 1,
  });

  assert.deepEqual(completed.source, source);
  assert.equal(completed.result.output, 'old result');
});

test('starting another execution clears the old result and captures its own source', () => {
  const firstSource = { workspaceId: 'ws-1', filePath: '/src/one.js' };
  const firstRequest = beginExecutionFlow(createExecutionFlowState(), firstSource);
  const completed = resolveExecutionFlow(firstRequest, firstRequest.requestId, {
    status: 'completed', output: 'old output', exitCode: 0, durationMs: 1,
  });
  const secondSource = { workspaceId: 'ws-2', filePath: '/src/two.js' };
  const secondRequest = beginExecutionFlow(completed, secondSource);

  assert.equal(secondRequest.result, undefined);
  assert.equal(secondRequest.requestError, undefined);
  assert.deepEqual(secondRequest.source, secondSource);
});

test('execution API uses the implemented route and request fields', async () => {
  let requestUrl;
  let requestOptions;
  const result = await executeExecutionRequest({
    workspaceId: 'workspace one',
    filePath: '/src/index.js',
    content: 'console.log(42)',
    runtime: 'node',
  }, async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          jobId: 'job-1',
          workspaceId: 'workspace one',
          status: 'completed',
          output: '42',
          exitCode: 0,
          durationMs: 4,
        },
        timestamp: '2026-11-30T00:00:00.000Z',
      }),
    };
  });

  assert.equal(requestUrl, '/api/v1/workspaces/workspace%20one/execute');
  assert.equal(requestOptions.method, 'POST');
  assert.deepEqual(JSON.parse(requestOptions.body), { code: 'console.log(42)', runtime: 'node' });
  assert.deepEqual(result, {
    jobId: 'job-1',
    status: 'completed',
    output: '42',
    error: undefined,
    exitCode: 0,
    durationMs: 4,
  });
});

test('execution API surfaces backend unavailable errors without fabricating a result', async () => {
  await assert.rejects(
    executeExecutionRequest({
      workspaceId: 'ws-1',
      filePath: '/src/index.js',
      content: 'console.log(42)',
      runtime: 'node',
    }, async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        error: {
          code: 'RUNTIME_UNAVAILABLE',
          message: 'Isolated code execution is unavailable: no verified container execution adapter is configured',
        },
        timestamp: '2026-11-30T00:00:00.000Z',
      }),
    })),
    { message: 'Isolated code execution is unavailable: no verified container execution adapter is configured' },
  );
});

test('execution API rejects malformed success payloads', async () => {
  await assert.rejects(
    executeExecutionRequest({
      workspaceId: 'ws-1',
      filePath: '/src/index.js',
      content: 'console.log(42)',
      runtime: 'node',
    }, async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { output: '42' } }),
    })),
    { message: 'The execution API returned an invalid result.' },
  );
});

test('execution API rejects results for a different workspace', async () => {
  await assert.rejects(
    executeExecutionRequest({
      workspaceId: 'ws-1',
      filePath: '/src/index.js',
      content: 'console.log(42)',
      runtime: 'node',
    }, async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          jobId: 'job-1',
          workspaceId: 'ws-2',
          status: 'completed',
          output: '42',
          exitCode: 0,
          durationMs: 4,
        },
      }),
    })),
    { message: 'The execution API returned an invalid result.' },
  );
});

test('execution API times out a stalled request and aborts its fetch', async () => {
  let aborted = false;
  await assert.rejects(
    executeExecutionRequest({
      workspaceId: 'ws-1',
      filePath: '/src/index.js',
      content: 'console.log(42)',
      runtime: 'node',
    }, (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    }), 5),
    { message: 'Request timed out after 5 ms.' },
  );
  assert.equal(aborted, true);
});

test('request timeout aborts backend work instead of leaving the UI pending', async () => {
  let aborted = false;
  await assert.rejects(
    withRequestTimeout((signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    }), 5),
    { message: 'Request timed out after 5 ms.' },
  );
  assert.equal(aborted, true);
});

test('execution success and failure results retain the supplied status and output fields', () => {
  const first = beginExecutionFlow(createExecutionFlowState());
  const succeeded = resolveExecutionFlow(first, first.requestId, {
    status: 'completed', output: '42', exitCode: 0, durationMs: 5,
  });
  assert.equal(succeeded.status, 'completed');
  assert.equal(succeeded.result.output, '42');
  assert.equal(succeeded.result.exitCode, 0);

  const second = beginExecutionFlow(succeeded);
  const failed = resolveExecutionFlow(second, second.requestId, {
    status: 'failed', output: '', error: 'SyntaxError', exitCode: 1, durationMs: 3,
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.result.error, 'SyntaxError');
  assert.equal(failed.result.exitCode, 1);
});

test('file API uses the implemented workspace create and file update/delete routes', async () => {
  const file = {
    id: 'file-1',
    workspaceId: 'workspace one',
    name: 'new.js',
    path: '/new.js',
    type: 'file',
    content: 'console.log(42)',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  };
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    if (options.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ success: true, data: file }) };
    }
    if (options.method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: file }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { deleted: true, id: 'file-1' } }),
    };
  };

  const created = await createWorkspaceFile('workspace one', {
    name: 'new.js', path: '/new.js', type: 'file', content: 'console.log(42)',
  }, fetcher);
  const saved = await saveWorkspaceFile('file-1', 'workspace one', 'console.log(42)', fetcher);
  await deleteWorkspaceFile('file-1', fetcher);

  assert.equal(created.id, 'file-1');
  assert.equal(saved.content, 'console.log(42)');
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method]), [
    ['/api/v1/workspaces/workspace%20one/files', 'POST'],
    ['/api/v1/files/file-1', 'PUT'],
    ['/api/v1/files/file-1', 'DELETE'],
  ]);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    name: 'new.js', path: '/new.js', type: 'file', content: 'console.log(42)',
  });
  assert.deepEqual(JSON.parse(calls[1].options.body), { content: 'console.log(42)' });
});

test('file API displays backend and connection failures without reporting success', async () => {
  await assert.rejects(
    createWorkspaceFile('ws-1', {
      name: 'new.js', path: '/new.js', type: 'file', content: '',
    }, async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        error: { code: 'DATABASE_UNAVAILABLE', message: 'File storage is unavailable' },
      }),
    })),
    { message: 'File storage is unavailable' },
  );
  await assert.rejects(
    saveWorkspaceFile('file-1', 'ws-1', '', async () => {
      throw new TypeError('fetch failed');
    }),
    { message: 'File request failed. Check your connection and try again.' },
  );
});
