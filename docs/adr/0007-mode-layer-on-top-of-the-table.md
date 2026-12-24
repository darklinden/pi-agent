# 0007. The mode layer sits on top of the rule table, it does not replace it

- Status: superseded by [0014](0014-plan-and-workspace-write-from-third-party-extensions.md)
- Date: 2026-12-02
- Relates to: [0004](0004-permission-extension-fail-closed.md), [0005](0005-rule-engine-as-submodule.md)

Superseded: the runtime mode set is now `plan` and `workspace-write`, built from `@narumitw/pi-plan-mode` and `@yandy0725/pi-sandbox` over the built-in rule table; see [ADR-0014](0014-plan-and-workspace-write-from-third-party-extensions.md). This ADR remains as the history of the picc-based layer.

This ADR concerns permission-layer ordering only. It does not approve the broader third-party
component shortlist in the DSH replacement plan; see [replacement-plan.md](../replacement-plan.md)
for the current provenance and acceptance gates.

## Context

`third-party/pi-permission-rules` answers one question — *never* — for six surfaces: `rm`,
git history rewrites, secret reads, `curl | sh`, remote copies. It has no modes, no allow
list, and no dialog.

Claude Code's permission model answers a different question — *when*: `default`,
`acceptEdits`, `plan`, `bypassPermissions`, `auto`, plus an allow/ask/deny rule table with
`Bash(git commit:*)`-style wildcards and a global config file. Users coming from Claude Code
ask for exactly that.

The candidate to supply it, `picc-permission-modes` (pinned submodule
`third-party/picc-permission-modes`), was audited first:

- No `eval`, no dynamic imports, no telemetry, no base64 blobs.
- One outbound path: the `auto` classifier POSTs to the endpoint it is configured with
  (`autoMode.provider`, else `ANTHROPIC_AUTH_TOKEN`); the shipped mode never reaches it.
- One process spawn: `$EDITOR` on the plan file, from the `ExitPlanMode` dialog.
- Deny rules are evaluated before every mode branch, including `bypassPermissions`.
- It reads `~/.claude/settings.json` when its own allow/deny/ask lists are all empty, and
  persists that block into its config — a silent loosening path.
- Its `Bash(...)` matching splits `&&`/`;`/`|` subcommands but does **not** expand
  `bash -c "…"`, which this repository's engine does.
- `upstream/` inside it is 13k lines ported from Claude Code's BashTool, declared MIT by the
  fork; the provenance is the fork author's claim, not Anthropic's.

## Decision

Keep `assets/permission-rules.json` + the engine as the always-on, fail-closed policy, and
mount picc after it as an optional mode layer:

- `bin/pi-agent` passes `--extension assets/pi-permission.ts` **before**
  `--extension third-party/picc-permission-modes/index.ts`. pi runs `tool_call` handlers in
  mount order and a block ends the chain, so the table's deny settles the call before picc
  can show a dialog.
- Every mode, `bypassPermissions` included, still runs into the table: picc's own gate calls
  `computeDecision` first and cannot allow what the table denies.
- The mode layer's config is a tracked file (`assets/permission-modes.json`) with a
  deliberately non-empty `permissions.deny`, so `~/.claude/settings.json` is never imported.
  The starting mode comes from `PIA_PERMISSION_MODE` (default `acceptEdits`), and
  `--permission-mode` wins over it.
- Missing runtime deps (`diff`, `shell-quote` — pi ships neither) or a missing submodule
  downgrade the launch to “rule table only” with a warning; they never disarm it.

## Consequences

- Two `tool_call` gates exist. The one that decides *never* is ours and is tested by
  `test/smoke.mjs`; the one that decides *when* is upstream and pinned by gitlink. Neither
  is allowed to grow the other's rules.
- `plan` is read-only *intent*, not a hard block, and `auto` sends a transcript excerpt to
  its classifier endpoint. Both are upstream behaviour, documented in the README, and not
  what `PIA_PERMISSION_MODE` defaults to.
- A `bash -c "rm -rf x"` is stopped by the table (subcommand/`bash -c` expansion) and not by
  picc's prefix match. If picc is ever promoted to the only gate, that gap becomes a
  regression against AGENTS A2.
- A mode layer that owns `shift+tab` inherits pi's shortcut policy: `app.thinking.cycle`
  is a reserved action, so the extension's binding is dropped at registration unless that
  action moves to another key. `bin/pi-agent` writes the moved key into
  `<home>/keybindings.json`; `test/smoke.mjs` and a pty probe (`acceptEdits` → `plan` on
  `\x1b[Z`) are what keep the shortcut from silently disappearing again.
- The global import is closed by the tracked config, the project one is not: with no
  `<cwd>/.pi/permissions.json` in place, picc reads `<cwd>/.claude/settings{,.local}.json`
  and writes the merged block into `<cwd>/.pi/permissions.json`. It is a read of another
  tool's project config plus a file creation inside the project being worked on; the
  table's deny still settles the call first.
- Reviewing a picc bump means reviewing `upstream/` too, and accepting its provenance. The
  MIT notice in that repository is the fork author's, not this repository's to extend.
