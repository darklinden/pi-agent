# Permission policy and fail-closed behavior

Type: task
Status: ready-for-agent
Blocked by: 03
Deferred testing: 04 (WSL2), 05 (native Windows); neither is waived.

## Scope

Verify deny, ask, unattended ask refusal, policy-load failure and the boundary between tool policy and OS isolation on all four platforms.

## Acceptance

Record one matrix state per platform with negative tests proving denied actions cannot proceed.

## Execution checklist

Start here. Read `assets/pi-permission.ts`, `assets/permission-rules.json` and the exported evaluator contract. Keep the submodule unchanged. Target `test/permission-hook.test.mjs`; use [both offline commands](../README.md#offline-runbook). The earlier one-off macOS missing-table probe is not a committed suite.

- [ ] Capture the registered `tool_call` handler with a fake pi context. Feed synthetic inputs only; count prompts and simulated dispatches. A blocked call must never dispatch. Verify an ordinary allowed read does dispatch.
- [ ] Exercise matching ask and deny together in both orders. Expect deny with rule ID, zero prompts, even when the UI would approve. Verify an oversized matched surface is denied.
- [ ] Expect unattended ask, rejection and dismissal to block. Allow once must not authorize the next identical call. Verify the actual prompt choices and count.
- [ ] With missing engine, missing table and malformed table separately, check bash, powershell, write, edit, read and grep all refuse, one notice per load failure, and an unrelated diagnostic remains available. Restore fixture environment between cases.
- [ ] Record hook behavior separately from actual pi dispatch and mode ordering. Verify real pi integration with a harmless instrumented tool in an isolated session before claiming it. This is not OS isolation. Record both current hosts and both deferred cells; next 07.
