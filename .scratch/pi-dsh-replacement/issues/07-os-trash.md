# Cross-platform OS trash

Type: task
Status: ready-for-agent
Blocked by: 03, 06
Deferred testing: 04 (WSL2), 05 (native Windows); neither is waived.

## Scope

Verify recoverable deletion destinations and failure behavior through the supported trash path on each platform.

## Acceptance

Native Windows evidence must be native, not inferred from WSL2.

## Execution checklist

Inspect `bin/trash` and the platform branch it selects. Target `node --test test/os-trash.test.mjs` on both current hosts using the [runbook](../README.md#offline-runbook). Limit changes to the trash entry, adapter and tests. Never operate on a user file.

- [ ] Use fresh synthetic files under repo `tmp/`, including spaces and Unicode. Inspect resolved paths and link types first. Test unsupported targets and unavailable backends using simulated adapters; errors must leave the source intact, with no permanent fallback.
- [ ] Verify the policy directs recoverable operations to trash. On macOS verify a fixture in Finder Trash; on Linux verify the real desktop/XDG trash entry and original-path metadata. Verify recoverability, not just source disappearance. A simulated backend or container without a real trash service is not destination proof.
- [ ] Keep WSL Linux files, WSL mounted Windows volumes and native Recycle Bin as distinct deferred checks. Record per-host backend, exact commands and evidence. Recheck 08 and 12 when resolved.
