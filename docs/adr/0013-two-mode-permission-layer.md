# 0013. The permission layer has two modes and a CC-format global wildcard file

- Status: superseded by [0014](0014-plan-and-workspace-write-from-third-party-extensions.md)
- Date: 2026-12-24
- Relates to: [0007](0007-mode-layer-on-top-of-the-table.md), [0009](0009-home-owns-capability-set.md), [GLOSSARY.md](../../GLOSSARY.md)
- Supersedes: [0007](0007-mode-layer-on-top-of-the-table.md)

Superseded: the maintainer chose dedicated third-party pi extensions for plan review/approval and OS-level workspace confinement, and kept the existing rule table as the sole permission baseline instead of adding a CC-format global permission file; see [ADR-0014](0014-plan-and-workspace-write-from-third-party-extensions.md).

## Context

ADR-0007 adopted `picc-permission-modes` with Claude Code's full mode set. The maintainer narrowed the requirement to `plan` mode, `workspace-write` mode, and Claude Code format global permission wildcard management. The existing `assets/permission-rules.json` is an active pi-specific deny/ask baseline, not a CC-format wildcard file.

## Decision

`picc-permission-modes` is removed as a runtime dependency. A pi-native permission layer provides two modes:

- `plan`: read and search tools are allowed; `write`, `edit`, `bash` and `powershell` calls are denied until the session switches to `workspace-write`.
- `workspace-write`: the default mode; `write` and `edit` are allowed only inside the workspace root (`PIA_WORKSPACE` when set, otherwise cwd); home, `.env` and paths outside the workspace are not writable. This is a tool-boundary policy, not an OS sandbox.

The built-in `assets/permission-rules.json` remains an immutable deny/ask safety baseline. A separate CC-format global permission file under `assets/` with `permissions.allow/ask/deny` is symlinked into each home and shared by all homes. Deny wins, and the baseline cannot be overridden by an allow rule.

## Consequences

The runtime no longer depends on picc or its Claude Code BashTool port. The built-in baseline keeps protecting deletion, Git history, secret reads and pipe-to-shell even when the global wildcard file contains broad allow rules. The exact CC wildcard subset, precedence among ask and allow rules, and mode-switching UX belong in the spec and tickets.
