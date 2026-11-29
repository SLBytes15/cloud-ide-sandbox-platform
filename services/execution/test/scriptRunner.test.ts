import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { RuntimeUnavailableError } from '../src/runtime.js';

describe('Execution runner', () => {
  it('refuses execution without invoking host process APIs when no isolated adapter is configured', async () => {
    const apiNames = ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'] as const;
    const originalDescriptors = new Map<(typeof apiNames)[number], PropertyDescriptor>();
    const invokedApis: string[] = [];

    try {
      for (const name of apiNames) {
        const descriptor = Object.getOwnPropertyDescriptor(childProcess, name);
        assert.ok(descriptor);
        originalDescriptors.set(name, descriptor);
        Object.defineProperty(childProcess, name, {
          ...descriptor,
          value: () => {
            invokedApis.push(name);
            throw new Error(`Unexpected host process API invocation: ${name}`);
          }
        });
      }
      syncBuiltinESMExports();

      const { ExecutionRunner } = await import('../src/scriptRunner.js');
      const runner = new ExecutionRunner();

      await assert.rejects(
        runner.execute({
          workspaceId: 'ws_test_subsecond',
          runtime: 'node',
          code: 'console.log("should not run")',
        }),
        (error: unknown) => {
          assert.ok(error instanceof RuntimeUnavailableError);
          assert.equal(error.statusCode, 503);
          assert.equal(error.code, 'RUNTIME_UNAVAILABLE');
          assert.doesNotMatch(error.message, /host|private|secret|environment|stack/i);
          return true;
        }
      );
      assert.deepEqual(invokedApis, []);
    } finally {
      for (const [name, descriptor] of originalDescriptors) {
        Object.defineProperty(childProcess, name, descriptor);
      }
      syncBuiltinESMExports();
    }
  });
});
