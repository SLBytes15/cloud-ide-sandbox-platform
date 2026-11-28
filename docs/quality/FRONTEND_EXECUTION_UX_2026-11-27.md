# Frontend Execution UX — 2026-11-27

Owner: Swathi (frontend / IDE experience)

## Contract check

- The canonical `docs/API_CONTRACTS.md` still does not specify an execution endpoint or request/response schema.
- `apps/api/src/routes/execution.routes.ts` currently registers `POST /:id/execute` and `POST /run`. The controller reads `code`, `runtime`, and `timeoutMs`; `packages/shared/src/types/execution.ts` instead defines `ExecutionRequest` with `workspaceId`, `entryFile`, and `command`.
- The latest backend runtime fails closed when an isolated runtime adapter is unavailable. That safety behavior does not itself define the frontend wire contract.
- No execution request is sent from the browser in this change. The Run action is enabled only when an app owner supplies the internal typed callback; the current app supplies none.

## Frontend change

- Added a contract-independent execution flow around that callback: pending state, duplicate-submit guard, generic network-failure state, retry, and request IDs that ignore stale results.
- Kept editor state separate from execution state. A failed request does not write to or replace the editor buffer.
- Added a keyboard-operable Run/Retry/Run again control when a callback exists. The same focused button stays mounted across pending and completion transitions; pending state uses `aria-disabled` with a duplicate-submit guard. Status and error announcements use live-region semantics, and the control has a visible keyboard focus outline. Existing narrow-screen execution panel sizing remains in effect.
- No backend, sandbox, shared API contract, URL, or WebSocket path was changed. Output/error/result fields are displayed only through the existing typed UI model and shared-job adapter.

## Verification

- `npm.cmd --workspace @cloud-ide/web run test` — 12 passed, 0 failed. Tests cover pending/loading, duplicate submission, network failure, retry, stale response rejection, and empty output.
- `npm.cmd --workspace @cloud-ide/web run typecheck` — passed.
- `npm.cmd exec --workspace @cloud-ide/web -- vite build --configLoader runner` — passed; Vite emitted its existing large-chunk warning.
- `git diff --check` — passed.
- Browser and screen-reader checks were not performed. Live execution, API response mapping, and stdout/stderr streaming remain blocked on an approved documented contract.

## Dependency request

Please confirm in the team approval record the canonical execution route, request fields, success/error envelope, terminal result fields, auth/workspace authorization expectations, and whether output streaming uses the declared `execution:*` WebSocket events. The frontend will remain disconnected from the current route until those details are accepted and recorded.
