# pi-agent DSH replacement workstream

## Current state

This workstream is **implementation-ready**. The maintainer approved `spec.md` and the 12-ticket vertical plan. It is not a completion claim; implementation must follow the blocker edges and matrix evidence rules.

The existing worktree contains experimental additions retained by the maintainer: a read-only installation diagnostic, a PowerShell launcher, and a DeepSeek speech extension. Their presence does not make those capabilities accepted, secure, or platform-verified.

## Start here

1. Read [the replacement plan](../../docs/replacement-plan.md) for the user-approved boundaries and delivery order.
2. Read [the capability baseline](spec.md) for the inventory and four-platform matrix.
3. Read [the component plan](component-selection.md) before selecting or installing any package.
4. Read [the issue map](map.md) to find the current frontier and blockers.
5. Read the selected issue completely, including comments, before changing code.

## Gate before implementation

The approved acceptance seam is **capability × platform**: each row is accepted only from user-observable behavior and platform evidence, with external prerequisites recorded separately. Read `spec.md` and the selected ticket before changing code.

## Source of truth

- Scope and boundaries: `docs/replacement-plan.md`
- Capability and platform inventory: `spec.md`
- Candidate provenance and selection gates: `component-selection.md`
- Ticket order and blockers: `map.md` and each issue's `Blocked by:` line
- Runtime behavior: the repository code and tests, not README claims

## Required issue completion record

When an issue is approved and implemented, update its `Status:` to `resolved`, add an `## Answer` section with the delivered behavior and exact verification commands, and update `map.md` with the evidence and the next unblocked issue. A passing unit test is not platform acceptance; record each platform separately.

Use these states in the answer and evidence ledger: `supported and tested`, `supported with external prerequisite`, `unsupported with approved exception`, or `not yet verified`. For each in-scope capability, record macOS, Linux, WSL2 and native Windows independently. Record `pwsh unavailable`, missing application software, missing credentials, or skipped tests as `not yet verified`, not as pass.

Every implementation issue must leave these artifacts: the user-visible behavior, the exact offline commands, the external prerequisites, the four platform states, the known gaps against the reference task, and the next matrix row or issue it unblocks.

## Positive guardrails

Use pi as the only agent runtime. Keep integrations independently reviewable. Treat third-party packages as untrusted until source, license, dependencies, platform claims, and credential/data flow are reviewed. Keep missing external services visible as capability-specific unconfigured states.
