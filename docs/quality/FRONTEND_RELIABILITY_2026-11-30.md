# Frontend Reliability Review — 2026-11-30

**Owner:** Swathi — Frontend / IDE Experience  
**Working mode:** Coding agent (Copilot SDK in VS Code)  
**Branch:** `swathi`  
**Starting commit:** `d3f8561`  
**Commit created:** No; changes are uncommitted as requested.

## Scope and existing behavior

The review covered workspace/file selection, editor buffers and tabs, execution flow, output presentation, relevant accessibility labels, keyboard focus styling, and responsive IDE layout. Existing file-selection and editor-state behavior was left unchanged.

Before this change, the Run action was disabled in the application because `CloudIde` had no default execution adapter. The execution flow already guarded duplicate submissions and ignored stale request IDs, and starting a request already cleared the previous result. However, the panel displayed the currently selected file/workspace rather than the source of an in-flight or completed request, and the request catch path replaced every backend error with a generic connection message.

## Changes

- Added a default frontend adapter for the implemented `POST /api/v1/workspaces/:id/execute` route. It sends the active workspace ID in the path and `{ code, runtime }` in the body; it does not invent a file-path, command, or timeout field.
- Validates the actual success envelope and execution result fields (`jobId`, `workspaceId`, terminal `status`, `output`, optional `error`, `exitCode`, and `durationMs`). A malformed or mismatched-workspace response is reported as an error rather than shown as a result.
- Surfaces the API error envelope's message, including the current `503 RUNTIME_UNAVAILABLE`, and retains a clear generic message for fetch/network failures. No fabricated success or output is produced.
- Stores the source workspace/file with each execution flow so output and errors remain labeled with the code that was submitted if the user switches files while the request is pending.
- Added regression coverage for the API path/body, unavailable runtime response, malformed and cross-workspace responses, request source association, repeated runs, retry, and stale responses.

## API contract and dependencies

The frontend follows the current implementation in `apps/api/src/routes/index.ts` and `apps/api/src/controllers/execution.controller.ts`. Successful responses use the standard API envelope; the result shape comes from `services/execution/src/scriptRunner.ts`.

The canonical `docs/API_CONTRACTS.md` still omits the execution endpoint, and `packages/shared/src/types/execution.ts` defines `ExecutionRequest` with `workspaceId`, `entryFile`, and `command`, unlike the implemented controller's path ID and `{ code, runtime, timeoutMs? }` body. Neither the shared contract nor backend was changed here. The API owners should resolve and document that discrepancy. No authentication behavior or runtime/security policy was added or changed.

## Files changed

- `apps/web/src/components/CloudIde.tsx`
- `apps/web/src/components/ExecutionPanel.tsx`
- `apps/web/src/utils/executionApi.js`
- `apps/web/src/utils/executionApi.d.ts`
- `apps/web/src/utils/executionFlow.js`
- `apps/web/src/utils/executionFlow.d.ts`
- `apps/web/test/frontendState.test.js`
- `docs/quality/FRONTEND_RELIABILITY_2026-11-30.md`

## Verification

| Command | Result |
| --- | --- |
| `npm.cmd --workspace @cloud-ide/web run test` | Exit 0; 19 passed, 0 failed |
| `npm.cmd --workspace @cloud-ide/web run typecheck` | Exit 0 |
| `npm.cmd --workspace @cloud-ide/web run build` | Exit 0; Vite reported the existing large-chunk warning |
| `npm.cmd test` | Exit 0; 112 passed across execution (21), API (72), and web (19) |
| `npm.cmd run typecheck` | Exit 0 across all workspaces |
| `git diff --check` | Exit 0 |

No frontend `lint` script is configured in `apps/web/package.json`.

## Runtime limitations and remaining risks

- The API currently fails closed with `503 RUNTIME_UNAVAILABLE` because no verified isolated execution adapter is configured. The frontend displays that response; this change does not make user code execute.
- HTTP success/output rendering is tested with controlled fixture responses. No live isolated runtime or Docker integration was exercised.
- The API contract documentation/shared request type discrepancy and authentication policy remain for team approval. No unsupported Docker, container-isolation, or container-escape claims are made.
