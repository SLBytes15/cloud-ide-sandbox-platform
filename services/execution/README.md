# Execution Service

## Overview
This package provides execution-job orchestration and a Docker Engine container-lifecycle adapter. Container process execution and stream collection are not connected to the API yet, and user code must not be executed directly on the API host.

## Planned capabilities
The execution service is intended to provide:
1. **Containerized Code Execution:** Utilizing the Docker Engine API to spin up short-lived, isolated runtime containers for user code.
2. **Interactive Terminal Sessions:** Orchestrating PTY allocation via `node-pty` connected through WebSockets (`ws`) to client-side `xterm.js`.
3. **Defense-in-Depth Isolation:**
   - Linux Namespaces (`pid`, `net`, `ipc`, `mnt`, `uts`, `user`)
   - Control Groups (`cgroups v2`) for strict CPU, memory, and disk I/O caps.
   - Restricted system call filtering via `seccomp` profiles.
   - Read-only root filesystems and disabled network egress by default for untrusted code execution.

## Runtime foundation and current boundary

The package contains testable runtime orchestration and a Docker Engine container-lifecycle adapter:

- validated execution request data;
- uniquely identified job records;
- enforced `pending -> running|failed` and `running -> completed|failed|timeout` state transitions, with terminal states immutable;
- a `RuntimeAdapter` interface with a required availability check;
- Docker Engine create/start/stop/remove lifecycle calls with configured resource controls;
- wall-clock timeout orchestration;
- bounded stdout/stderr capture;
- cleanup invocation after success and failure.

An adapter result with a non-zero exit code is recorded as a failed job, while
its exit code and bounded output remain available for diagnosis.

The orchestration runtime rejects missing, unhealthy, or incomplete adapters before creating a job or invoking execution. It also rejects invalid timeout/output-limit configuration. Adapter execution and cleanup errors are returned as generic job errors rather than exposing internal process details. The API's script runner intentionally refuses to execute code until a verified isolated container execution adapter is configured. It must not fall back to spawning user code as a child process on the API host. The lifecycle manager also fails closed when Docker Engine is unavailable; the mock manager is for tests and is not reported as a live runtime.

Request validation runs before runtime availability checks. Cleanup is bounded by the configured timeout; a cleanup error or timeout is recorded as a failed job rather than leaving it in `running`.

The Docker adapter configures memory, CPU, PID, read-only-root-filesystem, tmpfs, network mode, and dropped capabilities in the container create request. These are configuration-level controls only: they have not been verified against a live Docker daemon in this environment. No claim is made here about container escape resistance or production-grade isolation.

## Test status

The Node test suite uses explicit fake adapters and mock managers:

- fake-adapter success;
- fake-adapter non-zero exit reported as failed;
- fake-adapter failure;
- fake-adapter timeout and abort;
- fake-adapter health preflight, incomplete adapters, invalid configuration, sanitized failures, and late or duplicate completion;
- cleanup after partial adapter initialization, plus cleanup assertions and repeated mock-manager cleanup;
- mock lifecycle duplicate-start behavior;
- a tripwire test that the execution runner rejects requests without invoking Node.js host process APIs.

### What the tests establish

- **Unit-tested orchestration:** request/config validation, availability preflight, job state transitions, timeout abort signaling, output handling, and bounded cleanup using fake `RuntimeAdapter` implementations.
- **Mocked lifecycle behavior:** `MockContainerLifecycleManager` state changes and cleanup, plus assertions about the requested Docker host-configuration object. These checks do not start a container or prove that a runtime enforces the requested settings.
- **Host-process fallback rejection:** a tripwire test confirms the currently unconfigured API runner rejects execution without invoking the monitored Node.js child-process APIs. It does not prove that every possible host execution mechanism is absent.

The test suite does not exercise process signal delivery to `LifecycleService`, a live container lifecycle, submitted-code execution inside a real container, container isolation, or resource enforcement. Real container execution and isolation remain unverified; tests with fakes or mocks are not Docker integration tests and do not establish sandbox security.
