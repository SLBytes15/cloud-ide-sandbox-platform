import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { errorHandler } from '../src/middleware/errorHandler.js';
import {
  buildFileTree,
  inMemoryFiles,
  deleteFallbackFilesByWorkspace,
  updateFileContent,
  escapeRegExp,
} from '../src/controllers/file.controller.js';
import {
  createWorkspace,
  deleteWorkspace,
  inMemoryWorkspaces,
} from '../src/controllers/workspace.controller.js';
import { NotFoundError } from '../src/utils/errors.js';

function createMockExpress() {
  const req: any = { method: 'GET', path: '/test' };
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
  };
  const next = () => {};
  return { req, res, next };
}

describe('Backend Hardening, Error Resilience & Data Integrity (Week 1–4 Verification)', () => {
  it('should format Mongoose CastError as 400 INVALID_ID_FORMAT', () => {
    const { req, res, next } = createMockExpress();
    const castError: any = new Error('Cast to ObjectId failed');
    castError.name = 'CastError';
    castError.value = 'invalid_hex_id_123';

    errorHandler(castError, req, res, next);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'INVALID_ID_FORMAT');
    assert.ok(res.body.error.message.includes('invalid_hex_id_123'));
  });

  it('should format Mongoose ValidationError as 400 VALIDATION_ERROR', () => {
    const { req, res, next } = createMockExpress();
    const valError: any = new Error('Workspace validation failed: name is required');
    valError.name = 'ValidationError';
    valError.errors = { name: { message: 'name is required' } };

    errorHandler(valError, req, res, next);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });

  it('should format MongoDB duplicate key error (11000) as 409 CONFLICT', () => {
    const { req, res, next } = createMockExpress();
    const dupError: any = new Error('E11000 duplicate key error');
    dupError.code = 11000;

    errorHandler(dupError, req, res, next);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'CONFLICT');
    assert.ok(res.body.error.message.includes('duplicate key'));
  });

  it('should format JSON SyntaxError from body parser as 400 MALFORMED_JSON', () => {
    const { req, res, next } = createMockExpress();
    const syntaxErr: any = new SyntaxError('Unexpected token in JSON');
    syntaxErr.status = 400;
    syntaxErr.body = '{"bad_json": }';

    errorHandler(syntaxErr, req, res, next);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'MALFORMED_JSON');
    assert.equal(res.body.error.message, 'Malformed JSON payload in request body');
  });

  it('should suppress stack traces and internal errors in production environment', () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      const { req, res, next } = createMockExpress();
      const internalErr = new Error('Database password failed: supersecret123');

      errorHandler(internalErr as any, req, res, next);

      assert.equal(res.statusCode, 500);
      assert.equal(res.body.success, false);
      assert.equal(res.body.error.code, 'INTERNAL_SERVER_ERROR');
      assert.equal(res.body.error.message, 'An unexpected internal error occurred');
      assert.equal(res.body.error.details, undefined);
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('should build deeply nested file trees and handle orphaned items gracefully', () => {
    const files = [
      { id: 'dir_a', name: 'src', path: '/src', type: 'directory' as const, parentId: null },
      { id: 'dir_b', name: 'components', path: '/src/components', type: 'directory' as const, parentId: 'dir_a' },
      { id: 'file_c', name: 'App.tsx', path: '/src/components/App.tsx', type: 'file' as const, parentId: 'dir_b' },
      { id: 'file_orphan', name: 'orphan.ts', path: '/orphan.ts', type: 'file' as const, parentId: 'non_existent_dir' },
    ];

    const tree = buildFileTree(files);

    assert.equal(tree.length, 2); // 'src' directory and 'orphan.ts' placed at root
    const src = tree.find((t) => t.id === 'dir_a');
    assert.ok(src);
    assert.equal(src.children?.length, 1);
    assert.equal(src.children?.[0].id, 'dir_b');
    assert.equal(src.children?.[0].children?.length, 1);
    assert.equal(src.children?.[0].children?.[0].id, 'file_c');

    const orphan = tree.find((t) => t.id === 'file_orphan');
    assert.ok(orphan); // Orphaned node recovered at root without throwing
  });

  it('should clean up fallback store files upon workspace cascade deletion', () => {
    const testWsId = 'ws_cascade_test_01';
    inMemoryFiles.set(testWsId, [
      {
        id: 'file_test_01',
        workspaceId: testWsId,
        name: 'test.ts',
        path: '/test.ts',
        type: 'file',
        size: 10,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    assert.ok(inMemoryFiles.has(testWsId));
    assert.equal(inMemoryFiles.get(testWsId)?.length, 1);

    // Call cascade cleanup
    deleteFallbackFilesByWorkspace(testWsId);

    assert.equal(inMemoryFiles.has(testWsId), false);
  });

  it('should format MongoServerSelectionError as 503 DATABASE_UNAVAILABLE without leaking connection string', () => {
    const { req, res, next } = createMockExpress();
    const dbErr: any = new Error('failed to connect to server [127.0.0.1:27017] on first connect [Error: connect ECONNREFUSED mongodb://admin:secret123@localhost:27017/cloud_ide]');
    dbErr.name = 'MongoServerSelectionError';

    errorHandler(dbErr, req, res, next);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'DATABASE_UNAVAILABLE');
    assert.equal(res.body.error.message, 'Database service is currently unavailable. Please retry later.');
    // Ensure raw URI and secret are not in output
    assert.equal(JSON.stringify(res.body).includes('secret123'), false);
    assert.equal(JSON.stringify(res.body).includes('admin:'), false);
  });

  it('should sanitize connection strings and passwords in unexpected errors in non-production mode', () => {
    const { req, res, next } = createMockExpress();
    const leakedErr: any = new Error('Connection to mongodb://dbuser:supersecretpass@cluster.mongodb.net/prod failed with secret=myTopSecretKey');
    leakedErr.statusCode = 400; // Client-visible status

    errorHandler(leakedErr, req, res, next);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.ok(res.body.error.message.includes('mongodb://[redacted]'));
    assert.ok(res.body.error.message.includes('secret=[redacted]'));
    assert.equal(res.body.error.message.includes('supersecretpass'), false);
    assert.equal(res.body.error.message.includes('myTopSecretKey'), false);
  });

  it('should format NotFoundError for missing workspace or file as 404 NOT_FOUND', () => {
    const { req, res, next } = createMockExpress();
    const notFoundErr = new NotFoundError('Workspace with ID ws_missing_123 not found');

    errorHandler(notFoundErr, req, res, next);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'NOT_FOUND');
    assert.ok(res.body.error.message.includes('ws_missing_123'));
  });

  it('should seed default template files in fallback store when creating workspace and cascade delete them', async () => {
    const req: any = {
      body: {
        name: 'Auto Seeded WS',
        runtime: 'python',
        description: 'Testing fallback template file seeding',
      },
    };
    const res: any = {
      statusCode: 200,
      body: null,
      status(c: number) { this.statusCode = c; return this; },
      json(d: any) { this.body = d; return this; },
    };
    let nextErr: any = null;
    const next = (err?: any) => { nextErr = err; };

    await createWorkspace(req, res, next);

    assert.equal(nextErr, null);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.success, true);

    const wsId = res.body.data.id;
    assert.ok(inMemoryWorkspaces.has(wsId));
    // Verify template files were seeded in fallback store
    assert.ok(inMemoryFiles.has(wsId));
    const files = inMemoryFiles.get(wsId) || [];
    assert.ok(files.length >= 2);
    assert.ok(files.some((f) => f.name === 'main.py'));
    assert.ok(files.some((f) => f.name === 'README.md'));

    // Now delete workspace and verify cascade cleanup
    const delReq: any = { params: { id: wsId } };
    const delRes: any = {
      statusCode: 200,
      body: null,
      status(c: number) { this.statusCode = c; return this; },
      json(d: any) { this.body = d; return this; },
    };
    await deleteWorkspace(delReq, delRes, next);

    assert.equal(delRes.statusCode, 200);
    assert.equal(inMemoryWorkspaces.has(wsId), false);
    assert.equal(inMemoryFiles.has(wsId), false);
  });

  it('should reject updating content of a directory node in fallback store with 400 BAD_REQUEST', async () => {
    const testWsId = 'ws_dir_reject_test';
    const dirId = 'dir_test_node';
    inMemoryFiles.set(testWsId, [
      {
        id: dirId,
        workspaceId: testWsId,
        name: 'src',
        path: '/src',
        type: 'directory',
        size: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    const req: any = {
      params: { fileId: dirId },
      body: { content: 'illegal text content inside a directory' },
    };
    const res: any = {
      statusCode: 200,
      body: null,
      status(c: number) { this.statusCode = c; return this; },
      json(d: any) { this.body = d; return this; },
    };
    let nextErr: any = null;
    const next = (err?: any) => { nextErr = err; };

    await updateFileContent(req, res, next);

    assert.ok(nextErr);
    assert.equal(nextErr.statusCode, 400);
    assert.ok(nextErr.message.includes('Cannot update content of a directory node'));

    // Cleanup
    deleteFallbackFilesByWorkspace(testWsId);
  });

  it('should format 413 PayloadTooLargeError as 413 PAYLOAD_TOO_LARGE without stack trace', () => {
    const { req, res, next } = createMockExpress();
    const largeErr: any = new Error('request entity too large');
    largeErr.status = 413;
    largeErr.statusCode = 413;
    largeErr.type = 'entity.too.large';

    errorHandler(largeErr, req, res, next);

    assert.equal(res.statusCode, 413);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(res.body.error.message, 'Request payload exceeds maximum allowed size');
  });

  it('should safely escape regex metacharacters in directory paths before building RegExp queries', () => {
    const weirdDir = '/v1.0/[src]+(bak)$^?';
    const regex = new RegExp(`^${escapeRegExp(weirdDir)}/`);

    assert.equal(regex.test('/v1.0/[src]+(bak)$^?/index.ts'), true);
    assert.equal(regex.test('/v1X0/[src]+(bak)$^?/index.ts'), false);
    assert.equal(regex.test('/other/index.ts'), false);
  });
});
