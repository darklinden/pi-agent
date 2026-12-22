# pi-agent DSH replacement workstream

## Current state

This workstream is **implementation-ready**. The maintainer approved `spec.md` and the 12-ticket vertical plan. It is not a completion claim; implementation must follow the blocker edges and matrix evidence rules.

The existing worktree contains experimental additions retained by the maintainer: a read-only installation diagnostic, a PowerShell launcher, and a DeepSeek speech extension. Their presence does not make those capabilities accepted, secure, or platform-verified.

## Start here

1. Read [the replacement plan](../../docs/replacement-plan.md) for the user-approved boundaries and delivery order.
2. Read [the approved specification](spec.md) for the inventory and four-platform matrix.
3. Read [the component plan](component-selection.md) before selecting or installing any package.
4. Read [the issue map](map.md) to find the current frontier and blockers.
5. Read the selected issue completely, including comments, before changing code.

## Run one ticket

1. From the repository root, run `git status --short` and `git diff --cached --name-status`. Record pre-existing paths, including untracked files. Never print environment values. Check `git ls-files -- <path>` before relying on a local launcher, test or configuration file. If a required change overlaps someone else's work, isolate the change or stop and identify the overlap.
2. Take the lowest numbered ready ticket whose listed predecessors are resolved. Skip deferred 04/05 for this phase. If already claimed, check ownership before continuing. Set `Status: claimed` before edits. Do not mark a dependency resolved to advance the queue.
3. Use the ticket's user-visible outcome. Reproduce one missing behavior at the approved interface, observe failure, implement the smallest fix, rerun, then repeat. For existing behavior record a characterization result. Research tickets need an evidence-backed decision before integration. A rejected candidate is not a delivered feature.
4. Follow the [offline runbook](#offline-runbook). Record failures and unavailable prerequisites. For missing credentials test the unconfigured state; record the live cell as unverified. If the phase criteria cannot be met, use `needs-info`, record the exact next action, and proceed only to independently unblocked work.
5. On success append the completion record, set `resolved` for the specified slice only and update [map](map.md). Recompute dependents: change `needs-info` to `ready-for-agent` only when all predecessors are resolved and no other information is missing. Keep the four-platform final gate.
6. Review `git diff --check` and the actual patch including new files. Under the standing per-ticket commit instruction and only where permitted, stage only reviewed paths, check `git diff --cached --check -- <paths>` and use `git commit --only -m "type(scope): lowercase subject" -- <paths>` for wholly ticket-owned files. This includes all working changes to those paths; never use it for mixed edits. Include the issue and map. No blanket add, reset, amend, push or submodule commits. Check `git show --stat -1` and compare the remaining staged paths to step 1. If denied or cancelled, stop that operation; record what remains uncommitted.

## Offline runbook

Ticket commands below are **targets**, not claims that suites exist or passed. Create missing suites during the relevant ticket. Use Node 22.18+ with built-in TypeScript stripping for hook tests. Start with a focused suite; run the same assertions on both current targets. Example for 06, once the test exists:

```sh
node --experimental-strip-types --test test/permission-hook.test.mjs
docker run --pull=never --network none --read-only -w /work \
  -v "$PWD/test/permission-hook.test.mjs:/work/test/permission-hook.test.mjs:ro" \
  -v "$PWD/assets/pi-permission.ts:/work/assets/pi-permission.ts:ro" \
  -v "$PWD/assets/permission-rules.json:/work/assets/permission-rules.json:ro" \
  -v "$PWD/third-party/pi-permission-rules/lib:/work/third-party/pi-permission-rules/lib:ro" \
  -v "$PWD/third-party/pi-permission-rules/package.json:/work/third-party/pi-permission-rules/package.json:ro" \
  node:22-bookworm node --experimental-strip-types --test test/permission-hook.test.mjs
```

Check each mount source exists first. For other tickets substitute the exact test and reviewed dependencies, not the entire checkout. Use a fresh repo-local `tmp/` fixture for writable data; mount only that fixture writable at `/work/tmp` when needed. Record actual image digest, architecture, Node and tool versions. Prepare missing prerequisites separately with approval; never silently pull or install on startup. A Node-only image does not supply pi, zsh, GUI apps or desktop trash services.

Run launcher tests only in an isolated fixture with synthetic configuration, a clean allowlisted environment and no real home. The launcher sources the checkout's `.env` if present; setting a dry-run flag alone does not isolate it. Do not rerun legacy smoke or speech tests against real configuration or with permanent cleanup. Adapt fixtures to repository `tmp/` and real OS trash first. Never execute destructive or remote commands used as rule-test data. A simulated handler, fake executable or mock service proves only the boundary tested.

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

Copy this into the ticket, one table per independent task. Replace every pending field with evidence or an explicit reason. Never paste secrets, transcripts or private paths.

```md
## Answer
Delivered slice and entry:
Reference task and reviewed source/version/license:
Prerequisites and data sent:
Exact commands and fixture setup:
| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | not yet verified | pending |
| Docker Linux | not yet verified | pending |
| WSL2 | not yet verified | deferred |
| Native Windows | not yet verified | deferred |
Open gaps / approved exceptions and decision references:
Next eligible ticket and remaining blockers:
```

## Positive guardrails

Use pi as the only agent runtime. Keep integrations independently reviewable. Treat third-party packages as untrusted until source, license, dependencies, platform claims, and credential/data flow are reviewed. Keep missing external services visible as capability-specific unconfigured states.
