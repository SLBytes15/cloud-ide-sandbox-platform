import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { buildFileTree, inMemoryFiles } from '../src/controllers/file.controller.js';
import { inMemoryWorkspaces } from '../src/controllers/workspace.controller.js';

describe('Workspace, File & Execution REST API Integration (In-Memory Fallback Store)', () => {
  const app = createApp();
  let server: http.Server | null = null;
  let baseUrl = '';

  async function ensureServerStarted() {
    if (server) return;
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => {
        const address = server!.address();
        if (address && typeof address !== 'string') {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });
  }

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((err) => (err ? reject(err) : resolve()));
      });
      server = null;
    }
    inMemoryFiles.clear();
    inMemoryWorkspaces.clear();
  });

  it('should execute full workspace/file CRUD lifecycle and cascade cleanup via HTTP', async () => {
    await ensureServerStarted();

    // 1. Health endpoint reports degraded DB status cleanly when Mongo is disconnected
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson: any = await healthRes.json();
    assert.equal(healthJson.service, 'cloud-ide-api');
    assert.equal(healthJson.database.status, 'disconnected');

    // 2. Create workspace with Go runtime
    const createWsRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Integration Go WS', runtime: 'go', description: 'HTTP lifecycle test' }),
    });
    assert.equal(createWsRes.status, 201);
    const createWsJson: any = await createWsRes.json();
    assert.equal(createWsJson.success, true);
    const wsId = createWsJson.data.id;
    assert.ok(wsId);
    assert.equal(createWsJson.data.runtime, 'go');

    // 3. List workspaces includes newly created workspace
    const listWsRes = await fetch(`${baseUrl}/api/v1/workspaces`);
    assert.equal(listWsRes.status, 200);
    const listWsJson: any = await listWsRes.json();
    assert.equal(listWsJson.success, true);
    assert.ok(listWsJson.data.some((w: any) => w.id === wsId));

    // 4. Seeded template file (main.go) exists in workspace files
    const filesRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/files`);
    assert.equal(filesRes.status, 200);
    const filesJson: any = await filesRes.json();
    assert.equal(filesJson.success, true);
    assert.ok(filesJson.data.files.some((f: any) => f.name === 'main.go' && f.path === '/main.go'));

    // 5. Create custom file, verify duplicate rejection (409), and reject traversal (400)
    const createFileRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'helper.go', path: '/pkg/helper.go', content: 'package main\n' }),
    });
    assert.equal(createFileRes.status, 201);
    const createFileJson: any = await createFileRes.json();
    const fileId = createFileJson.data.id;

    const dupFileRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'helper.go', path: '/pkg/helper.go', content: 'duplicate' }),
    });
    assert.equal(dupFileRes.status, 409);
    const dupFileJson: any = await dupFileRes.json();
    assert.equal(dupFileJson.success, false);
    assert.equal(dupFileJson.error.code, 'CONFLICT');

    const traversalRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'passwd', path: '/../../etc/passwd', content: 'nope' }),
    });
    assert.equal(traversalRes.status, 400);
    const traversalJson: any = await traversalRes.json();
    assert.equal(traversalJson.success, false);
    assert.equal(traversalJson.error.code, 'BAD_REQUEST');

    // 6. Update file content, fetch by ID, and delete single file (verifying 404 after delete)
    const updateRes = await fetch(`${baseUrl}/api/v1/files/${fileId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'package main\nfunc Help() {}\n' }),
    });
    assert.equal(updateRes.status, 200);
    const updateJson: any = await updateRes.json();
    assert.equal(updateJson.data.content, 'package main\nfunc Help() {}\n');

    const getFileRes = await fetch(`${baseUrl}/api/v1/files/${fileId}`);
    assert.equal(getFileRes.status, 200);
    const getFileJson: any = await getFileRes.json();
    assert.equal(getFileJson.data.id, fileId);
    assert.equal(getFileJson.data.content, 'package main\nfunc Help() {}\n');

    // Create directory and verify PUT content rejection (400 BAD_REQUEST)
    const createDirRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'sub', path: '/sub', type: 'directory' }),
    });
    assert.equal(createDirRes.status, 201);
    const dirId = ((await createDirRes.json()) as any).data.id;

    const dirWriteRes = await fetch(`${baseUrl}/api/v1/files/${dirId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'cannot write to dir' }),
    });
    assert.equal(dirWriteRes.status, 400);
    assert.equal(((await dirWriteRes.json()) as any).error.code, 'BAD_REQUEST');

    const delFileRes = await fetch(`${baseUrl}/api/v1/files/${fileId}`, { method: 'DELETE' });
    assert.equal(delFileRes.status, 200);
    const delFileJson: any = await delFileRes.json();
    assert.equal(delFileJson.data.deleted, true);
    assert.equal(delFileJson.data.id, fileId);

    const missingFileRes = await fetch(`${baseUrl}/api/v1/files/${fileId}`);
    assert.equal(missingFileRes.status, 404);
    assert.equal(((await missingFileRes.json()) as any).error.code, 'NOT_FOUND');

    // Invalid file creation payloads -> 400 BAD_REQUEST
    for (const invalidFilePayload of [
      { name: 'bad', path: '/bad', type: 'symlink' },
      { name: 'bad', path: '/bad', content: 1234 },
      { name: 'bad/name', path: '/bad/name', content: '' },
      { name: '..', path: '/dotdot', content: '' },
    ]) {
      const badFileRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(invalidFilePayload),
      });
      assert.equal(badFileRes.status, 400);
      assert.equal(((await badFileRes.json()) as any).error.code, 'BAD_REQUEST');
    }

    // 7. Execute code endpoint fails closed (503 RUNTIME_UNAVAILABLE) with standard error envelope
    const execRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'fmt.Println("hi")', runtime: 'go' }),
    });
    assert.equal(execRes.status, 503);
    const execJson: any = await execRes.json();
    assert.equal(execJson.success, false);
    assert.equal(execJson.error.code, 'RUNTIME_UNAVAILABLE');
    assert.ok(execJson.error.message.includes('Isolated code execution is unavailable'));

    // 8. Delete workspace and verify cascade cleanup + 404 on subsequent lookup
    const delWsRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}`, { method: 'DELETE' });
    assert.equal(delWsRes.status, 200);
    assert.equal(inMemoryFiles.has(wsId), false);

    const missingWsRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}`);
    assert.equal(missingWsRes.status, 404);
    const missingWsJson: any = await missingWsRes.json();
    assert.equal(missingWsJson.success, false);
    assert.equal(missingWsJson.error.code, 'NOT_FOUND');

    const delMissingWsRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}`, { method: 'DELETE' });
    assert.equal(delMissingWsRes.status, 404);
    assert.equal(((await delMissingWsRes.json()) as any).error.code, 'NOT_FOUND');
  });

  it('should format malformed JSON and unknown endpoints safely via HTTP middleware', async () => {
    await ensureServerStarted();

    const badJsonRes = await fetch(`${baseUrl}/api/v1/workspaces/ws_test/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"code": ',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody: any = await badJsonRes.json();
    assert.equal(badJsonBody.success, false);
    assert.equal(badJsonBody.error.code, 'MALFORMED_JSON');

    const notFoundRes = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    const notFoundBody: any = await notFoundRes.json();
    assert.equal(notFoundBody.success, false);
    assert.equal(notFoundBody.error.code, 'NOT_FOUND');
  });

  it('should accept >100KB execution code payloads within 1MB JSON limit and reject >1MB payloads with 413', async () => {
    await ensureServerStarted();

    // 150KB valid JS comment payload (> default 100kb limit, <= MAX_CODE_LENGTH=500k & 1mb limit)
    const largeCode = `// ${'a'.repeat(150_000)}\nconsole.log(1);`;
    const acceptedRes = await fetch(`${baseUrl}/api/v1/workspaces/ws_large_payload/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: largeCode, runtime: 'node' }),
    });
    assert.equal(acceptedRes.status, 503);
    const acceptedJson: any = await acceptedRes.json();
    assert.equal(acceptedJson.error.code, 'RUNTIME_UNAVAILABLE');

    // >1.1MB payload exceeds Express JSON limit -> 413 PAYLOAD_TOO_LARGE
    const oversizedBody = JSON.stringify({ code: 'b'.repeat(1_200_000), runtime: 'node' });
    const tooLargeRes = await fetch(`${baseUrl}/api/v1/workspaces/ws_large_payload/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedBody,
    });
    assert.equal(tooLargeRes.status, 413);
    const tooLargeJson: any = await tooLargeRes.json();
    assert.equal(tooLargeJson.success, false);
    assert.equal(tooLargeJson.error.code, 'PAYLOAD_TOO_LARGE');
  });

  it('should correctly build hierarchical file tree from flat array', () => {
    const flatFiles = [
      { id: '1', name: 'src', path: '/src', type: 'directory' as const, parentId: null },
      { id: '2', name: 'index.ts', path: '/src/index.ts', type: 'file' as const, parentId: '1' },
      { id: '3', name: 'README.md', path: '/README.md', type: 'file' as const, parentId: null },
    ];

    const tree = buildFileTree(flatFiles);
    assert.equal(tree.length, 2);

    const srcDir = tree.find((t) => t.name === 'src');
    assert.ok(srcDir);
    assert.equal(srcDir.children?.length, 1);
    assert.equal(srcDir.children?.[0].name, 'index.ts');

    const readme = tree.find((t) => t.name === 'README.md');
    assert.ok(readme);
    assert.equal(readme.type, 'file');
  });
});
