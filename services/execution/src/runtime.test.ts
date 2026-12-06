import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ExecutionJobManager,
  ExecutionRuntime,
  ExecutionTimeoutError,
  ExecutionValidationError,
  validateExecutionRequest,
  type ExecutionJob,
  type RuntimeAdapter,
  type RuntimeResult
} from './runtime.js';

class FakeRuntimeAdapter implements RuntimeAdapter {
  cleanedUp: string[] = [];
  constructor(private readonly result: RuntimeResult | Error) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async run(_job: ExecutionJob, _signal: AbortSignal): Promise<RuntimeResult> {
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }

  async cleanup(jobId: string): Promise<void> {
    this.cleanedUp.push(jobId);
  }
}

test('request validation rejects missing workspace and unsafe NUL values', () => {
  assert.throws(
    () => validateExecutionRequest({ workspaceId: '' }),
    ExecutionValidationError
  );
  assert.throws(
    () => validateExecutionRequest({ workspaceId: 'ws-1', command: 'echo ok\0' }),
    ExecutionValidationError
  );
});

test('job manager creates unique pending jobs and records state transitions', () => {
  let sequence = 0;
  const manager = new ExecutionJobManager(
    () => `job-${++sequence}`,
    () => Date.parse('2026-11-25T12:00:00.000Z')
  );
  const job = manager.create({ workspaceId: 'ws-1', command: 'echo hello' });

  assert.equal(job.status, 'pending');
  assert.equal(job.id, 'job-1');
  assert.equal(manager.transition(job.id, 'running').status, 'running');
});

test('job manager rejects duplicate IDs and invalid state transitions', () => {
  const manager = new ExecutionJobManager(() => 'job-fixed');
  const job = manager.create({ workspaceId: 'ws-1', command: 'echo hello' });

  assert.throws(() => manager.create({ workspaceId: 'ws-2' }), /ID already exists/);
  assert.throws(() => manager.transition(job.id, 'completed'), /Invalid execution job transition/);
  manager.transition(job.id, 'running', { id: 'forged-id', status: 'completed' });
  assert.equal(manager.get(job.id)?.id, job.id);
  assert.equal(manager.get(job.id)?.status, 'running');
  manager.transition(job.id, 'completed');
  assert.throws(() => manager.transition(job.id, 'failed'), /Invalid execution job transition/);
  assert.equal(manager.get(job.id)?.status, 'completed');
});

test('fake-adapter success captures stdout, stderr, exit code, and cleanup', async () => {
  const adapter = new FakeRuntimeAdapter({
    exitCode: 0,
    stdout: 'hello\n',
    stderr: ''
  });
  const manager = new ExecutionJobManager(() => 'job-success');
  const runtime = new ExecutionRuntime(adapter, manager);

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'echo hello' });

  assert.equal(job.status, 'completed');
  assert.equal(job.exitCode, 0);
  assert.equal(job.stdout, 'hello\n');
  assert.deepEqual(adapter.cleanedUp, ['job-success']);
});

test('fake-adapter non-zero exit records failure and still cleans up', async () => {
  const adapter = new FakeRuntimeAdapter({
    exitCode: 1,
    stdout: '',
    stderr: 'command failed'
  });
  const manager = new ExecutionJobManager(() => 'job-non-zero-exit');
  const runtime = new ExecutionRuntime(adapter, manager);

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'fail' });

  assert.equal(job.status, 'failed');
  assert.equal(job.exitCode, 1);
  assert.equal(job.stderr, 'command failed');
  assert.equal(job.error, 'Execution exited with a non-zero status');
  assert.deepEqual(adapter.cleanedUp, ['job-non-zero-exit']);
});

test('fake-adapter failure records status and cleans up', async () => {
  let initialized = false;
  let cleanupCount = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      return true;
    },
    async run() {
      initialized = true;
      throw new Error('C:\\host\\private\\adapter details');
    },
    async cleanup() {
      assert.equal(initialized, true);
      cleanupCount++;
    }
  };
  const manager = new ExecutionJobManager(() => 'job-failed');
  const runtime = new ExecutionRuntime(adapter, manager);

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'false' });

  assert.equal(job.status, 'failed');
  assert.equal(job.error, 'Execution failed');
  assert.equal(cleanupCount, 1);
  assert.doesNotMatch(job.error, /C:\\host|private|adapter details/);
});

test('synchronous adapter failure clears the timeout and cleans up', async () => {
  let signal: AbortSignal | undefined;
  let cleanupCount = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      return true;
    },
    run(_job, runSignal) {
      signal = runSignal;
      throw new Error('adapter failed synchronously');
    },
    async cleanup() {
      cleanupCount++;
    }
  };
  const manager = new ExecutionJobManager(() => 'job-sync-failure');
  const runtime = new ExecutionRuntime(adapter, manager, { timeoutMs: 10 });

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'fail' });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(job.status, 'failed');
  assert.equal(job.error, 'Execution failed');
  assert.equal(signal?.aborted, false);
  assert.equal(cleanupCount, 1);
});

test('fake-adapter cleanup failure is recorded without throwing to the caller', async () => {
  class CleanupFailureAdapter implements RuntimeAdapter {
    async isAvailable(): Promise<boolean> {
      return true;
    }

    async run(_job: ExecutionJob, _signal: AbortSignal): Promise<RuntimeResult> {
      return { exitCode: 0, stdout: '', stderr: '' };
    }

    async cleanup(_jobId: string): Promise<void> {
      throw new Error('cleanup failed');
    }
  }

  const manager = new ExecutionJobManager(() => 'job-cleanup-failure');
  const runtime = new ExecutionRuntime(new CleanupFailureAdapter(), manager);

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'echo hello' });

  assert.equal(job.status, 'failed');
  assert.match(job.error ?? '', /Cleanup failed/);
  assert.doesNotMatch(job.error ?? '', /cleanup failed/);
});

test('fake-adapter cleanup that never settles fails the job instead of leaving it running', async () => {
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      return true;
    },
    async run() {
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async cleanup() {
      return new Promise<void>(() => {});
    }
  };
  const manager = new ExecutionJobManager(() => 'job-cleanup-timeout');
  const runtime = new ExecutionRuntime(adapter, manager, { timeoutMs: 5 });

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'echo hello' });

  assert.equal(job.status, 'failed');
  assert.equal(job.error, 'Cleanup failed');
  assert.ok(job.completedAt);
});

test('fake-adapter timeout aborts and cleans up', async () => {
  class TimeoutFakeAdapter implements RuntimeAdapter {
    cleanedUp = false;
    aborted = false;

    async isAvailable(): Promise<boolean> {
      return true;
    }

    async run(_job: ExecutionJob, signal: AbortSignal): Promise<RuntimeResult> {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          this.aborted = true;
          reject(new ExecutionTimeoutError(_job.id));
        }, { once: true });
      });
    }

    async cleanup(_jobId: string): Promise<void> {
      this.cleanedUp = true;
    }
  }

  const adapter = new TimeoutFakeAdapter();
  const manager = new ExecutionJobManager(() => 'job-timeout');
  const runtime = new ExecutionRuntime(adapter, manager, { timeoutMs: 10 });

  const job = await runtime.execute({ workspaceId: 'ws-1', command: 'sleep 100' });

  assert.equal(job.status, 'timeout');
  assert.equal(adapter.aborted, true);
  assert.equal(adapter.cleanedUp, true);
});

test('missing or unavailable runtime is rejected before job creation or execution', async () => {
  let runCount = 0;
  let cleanupCount = 0;
  const unavailableAdapter: RuntimeAdapter = {
    async isAvailable() {
      return false;
    },
    async run() {
      runCount++;
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async cleanup() {
      cleanupCount++;
    }
  };
  const manager = new ExecutionJobManager(() => 'job-unavailable');
  const missingRuntime = new ExecutionRuntime(undefined, manager);
  const unavailableRuntime = new ExecutionRuntime(unavailableAdapter, manager);

  await assert.rejects(
    missingRuntime.execute({ workspaceId: 'ws-1', command: 'must not run' }),
    { code: 'RUNTIME_UNAVAILABLE', statusCode: 503 }
  );
  await assert.rejects(
    unavailableRuntime.execute({ workspaceId: 'ws-1', command: 'must not run' }),
    { code: 'RUNTIME_UNAVAILABLE', statusCode: 503 }
  );

  assert.equal(manager.get('job-unavailable'), undefined);
  assert.equal(runCount, 0);
  assert.equal(cleanupCount, 0);
});

test('runtime rejects truthy non-boolean availability responses before job creation', async () => {
  let runCount = 0;
  let idCount = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      return false;
    },
    async run() {
      runCount++;
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async cleanup() {}
  };
  Object.defineProperty(adapter, 'isAvailable', { value: async () => 'available' });
  const manager = new ExecutionJobManager(() => {
    idCount++;
    return `job-${idCount}`;
  });

  await assert.rejects(
    new ExecutionRuntime(adapter, manager).execute({ workspaceId: 'ws-1', command: 'must not run' }),
    { code: 'RUNTIME_UNAVAILABLE', statusCode: 503 }
  );

  assert.equal(idCount, 0);
  assert.equal(runCount, 0);
});

test('invalid request is rejected before runtime availability checks', async () => {
  let availabilityChecks = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      availabilityChecks++;
      return false;
    },
    async run() {
      throw new Error('must not run');
    },
    async cleanup() {}
  };
  const manager = new ExecutionJobManager();
  const runtime = new ExecutionRuntime(adapter, manager);

  await assert.rejects(
    runtime.execute({ workspaceId: '', command: 'must not run' }),
    ExecutionValidationError
  );
  assert.equal(availabilityChecks, 0);
});

test('incomplete runtime adapters are rejected before creating a job or running code', async () => {
  let runCount = 0;
  let cleanupCount = 0;
  let idCount = 0;
  const manager = new ExecutionJobManager(() => {
    idCount++;
    return `job-${idCount}`;
  });
  const malformedAdapters: RuntimeAdapter[] = [];

  for (const missingMethod of ['isAvailable', 'run', 'cleanup'] as const) {
    const adapter: RuntimeAdapter = {
      async isAvailable() {
        return true;
      },
      async run() {
        runCount++;
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      async cleanup() {
        cleanupCount++;
      }
    };
    Object.defineProperty(adapter, missingMethod, { value: undefined });
    malformedAdapters.push(adapter);
  }

  for (const adapter of malformedAdapters) {
    await assert.rejects(
      new ExecutionRuntime(adapter, manager).execute({ workspaceId: 'ws-1', command: 'must not run' }),
      { code: 'RUNTIME_UNAVAILABLE', statusCode: 503 }
    );
  }

  assert.equal(idCount, 0);
  assert.equal(runCount, 0);
  assert.equal(cleanupCount, 0);
});

test('runtime health-check failures are sanitized and fail closed', async () => {
  let runCount = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      throw new Error('C:\\host\\private\\runtime.sock');
    },
    async run() {
      runCount++;
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async cleanup() {}
  };
  const runtime = new ExecutionRuntime(adapter, new ExecutionJobManager());

  await assert.rejects(
    runtime.execute({ workspaceId: 'ws-1', command: 'must not run' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Isolated code execution is unavailable');
      assert.doesNotMatch(error.message, /private|runtime\.sock/);
      return true;
    }
  );
  assert.equal(runCount, 0);
});

test('runtime rejects invalid timeout and output limits', () => {
  const manager = new ExecutionJobManager();
  const adapter = new FakeRuntimeAdapter({ exitCode: 0, stdout: '', stderr: '' });

  for (const options of [
    { timeoutMs: 0 },
    { timeoutMs: Number.NaN },
    { timeoutMs: 2_147_483_648 },
    { maxOutputBytes: 0 },
    { maxOutputBytes: Number.POSITIVE_INFINITY }
  ]) {
    assert.throws(
      () => new ExecutionRuntime(adapter, manager, options),
      ExecutionValidationError
    );
  }
});

test('late adapter completion after timeout cannot replace the terminal timeout result', async () => {
  let resolveRun: ((result: RuntimeResult) => void) | undefined;
  let cleanupCount = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      return true;
    },
    run() {
      return new Promise((resolve) => {
        resolveRun = resolve;
      });
    },
    async cleanup() {
      cleanupCount++;
    }
  };
  const manager = new ExecutionJobManager(() => 'job-late-completion');
  const runtime = new ExecutionRuntime(adapter, manager, { timeoutMs: 5 });

  const result = await runtime.execute({ workspaceId: 'ws-1', command: 'wait' });
  assert.equal(result.status, 'timeout');

  resolveRun?.({ exitCode: 0, stdout: 'late result', stderr: '' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(manager.get('job-late-completion')?.status, 'timeout');
  assert.equal(manager.get('job-late-completion')?.stdout, '');
  assert.equal(cleanupCount, 1);
});

test('duplicate adapter completions keep the first result and clean up once', async () => {
  let resolveRun: ((result: RuntimeResult) => void) | undefined;
  let cleanupCount = 0;
  const adapter: RuntimeAdapter = {
    async isAvailable() {
      return true;
    },
    run() {
      return new Promise((resolve) => {
        resolveRun = resolve;
      });
    },
    async cleanup() {
      cleanupCount++;
    }
  };
  const manager = new ExecutionJobManager(() => 'job-duplicate-completion');
  const runtime = new ExecutionRuntime(adapter, manager);
  const execution = runtime.execute({ workspaceId: 'ws-1', command: 'wait' });

  while (!resolveRun) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  resolveRun({ exitCode: 0, stdout: 'first result', stderr: '' });
  resolveRun({ exitCode: 1, stdout: 'duplicate result', stderr: 'late error' });

  const job = await execution;
  assert.equal(job.status, 'completed');
  assert.equal(job.exitCode, 0);
  assert.equal(job.stdout, 'first result');
  assert.equal(job.stderr, '');
  assert.equal(cleanupCount, 1);
  assert.equal(manager.get(job.id)?.stdout, 'first result');
});
