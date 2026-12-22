# Commit sync comment-remover and Tavily helpers

Type: task
Status: ready-for-agent
Blocked by: 06, 07

## Scope

Verify commit assistance, repository synchronization, comment-remover and optional Tavily MCP while preserving human control of Git history and destructive actions.

## Acceptance

Record dry-run/write/check behavior, safe failure handling, machine-directive preservation and optional-service states across all platforms.

## Execution checklist

Use the reference helpers' help/contract only; never run them against the working repository. Keep changes in helper entries, relevant config adapters and fixtures. Use the [offline runbook](../README.md#offline-runbook) for each suite on macOS and Docker Linux.

- [ ] Commit helper: demonstrate staged-only preview, empty index and unrelated unstaged changes. Confirm Conventional Commits formatting. Preview must leave HEAD and index untouched. Target `node --test test/commit-helper.test.mjs`.
- [ ] Sync: in a synthetic repository graph check superproject/submodule consistency, dirty child, mismatched pointer and remote failure. Verify proposed order and safe stop. Do not change real history, push or bypass Git policy. Target `node --test test/repo-sync.test.mjs`.
- [ ] Comment remover: distinguish preview, explicit write and check exit status on supported fixture languages. Preserve strings, directives, licenses and vendor trees; second pass must be idempotent. Target `node --test test/comment-remover.test.mjs`.
- [ ] Tavily: start with the existing home generator. Verify optional server configuration, unrelated entries, header variable references, missing key, explicit off and mock search response. Live search requires authorization. Target `node --test test/tavily.test.mjs`.

Record four results independently. Return to the [open coverage register](../map.md#open-coverage-register); finishing 12 does not close other siblings or the final matrix.
