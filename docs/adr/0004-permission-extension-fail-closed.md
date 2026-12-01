# 0004. Permission is an extension plus a JSON table, and it fails closed

- Status: accepted
- Date: 2026-11-30

## Context

pi has no per-tool approval prompt: its own docs say it does not ask before every tool call.
The only runtime seam is the `tool_call` extension hook, which can rewrite `event.input` or
return `{block: true, reason}`. `dsh-agent` gets this from a cordis plugin installed into a
profile; pi has no plugin loader, so that shape does not transfer.

## Decision

Split the layer in two:

- **policy** — `assets/permission-rules.json`, a tracked data file (six rules: `no-rm`,
  `no-powershell-delete`, `no-git-history`, `no-secret-read`, `no-pipe-to-shell`,
  `ask-remote-copy`);
- **mechanism** — `assets/pi-permission.ts`, mounted with `--extension`, which calls the
  vendored evaluator on every `tool_call` and maps the verdict: `deny` → `{block: true}`,
  `ask` → a `ctx.ui.select` prompt, no UI → block.

That the policy is data matters: a rule change is reviewable as a diff, and the same table
can be exercised by `test/smoke.mjs` without booting pi.

Failure is one-directional. If the table or the engine cannot be loaded, the tools in
`FAIL_CLOSED` (`bash`, `read`, `grep`, `write`, `edit`, `powershell`) are refused with a
reason that names both paths; other tools still run so the session can explain itself.
`PIA_PERMISSION=off` is the only supported way to boot unguarded, and it is loud.

## Consequences

- A typo in the JSON cannot silently disarm the policy — it disables the effectful tools.
- `ask` degenerates to a denial wherever no human can answer (`--print`); in RPC mode the
  prompt surfaces as an `extension_ui_request`.
- The rules are text patterns, not a parser: they are a policy aid, not the isolation
  boundary. Quoting and unparseable lines err toward denial, which is accepted.
