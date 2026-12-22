# Glossary

The vocabulary this repository uses in code, commits and issue titles. One row per term:
the meaning, and the words we deliberately avoid so the same thing is not named three ways.
A concept that is missing here is a signal to add it (via `/domain-modeling`) rather than to
invent a synonym.

## Launch and routing

| Term | Meaning | Don't call it |
|---|---|---|
| **launcher** | The platform entry that reads `.env`, prepares a home, mounts extensions and starts `pi`: `bin/pi-agent` for zsh platforms and `bin/pi-agent.ps1` for the experimental native Windows path. | wrapper, starter, bootstrap |
| **home** | The agent directory `pi-home/<name>` holding `settings.json`, `models.json`, `mcp.json`, `auth.json`, `AGENTS.md`, `sessions/`, `extensions/`. Selected by the first bare argument or `PIA_HOME_NAME`; always repo-local. | profile, config dir, workspace |
| **home name** | The `<name>` in `pi-home/<name>`; defaults to `pi-agent`. Validated (no `/`, no leading `-`) before any path is built. | profile name |
| **workspace** | `PIA_WORKSPACE` — the directory the launcher `cd`s into before writing anything and the cwd pi boots in. Not the home. | project dir |
| **model ref** | The `--model` value, always `pi-agent/<PIA_MODEL>`: provider id `pi-agent` from `models.json`, model id from `.env`. | model id |
| **route** | The resolved endpoint triple: protocol + base URL + model id, printed at boot as `Route: …`. | endpoint |
| **dry run** | `PIA_DRY_RUN=1`: prints the `exec pi …` line and writes no file. | debug mode |

## Permission layer

| Term | Meaning | Don't call it |
|---|---|---|
| **rule table** | `assets/permission-rules.json` — data only: `maxSurfaceBytes` plus rows of `id/tool/match/scope/pattern/action/reason`. | policy file, config |
| **rule engine** | `third-party/pi-permission-rules` (submodule): `parseRules` / `evaluate` plus the shell analyzer and surface mapper. No I/O, no policy. | evaluator library, plugin |
| **extension** | `assets/pi-permission.ts`, mounted with `--extension`: the only pi-specific glue, registering `pi.on("tool_call", …)`. | plugin |
| **verdict** | What `evaluate` returns for one call: `{action: 'deny' \| 'ask', ruleId, reason, code, oversize?}`; `undefined` means "no rule fired". | decision, result |
| **surface** | The narrow text a rule matches: `command`, `path`, `url`, `args` or `any`. One surface per rule, so a bash rule cannot fire on a file path. | input |
| **fail-closed** | When the table or engine cannot load, the tools in `FAIL_CLOSED` (`bash`, `read`, `grep`, `write`, `edit`, `powershell`) are refused with a reason naming the paths. Other tools still run. | lockdown, panic mode |
| **degraded** | Launcher state when the extension is mounted but the engine or table is missing: the session boots, the fail-closed set is refused. | broken, fallback |
| **off** | `PIA_PERMISSION=off`: the extension is not mounted at all. The documented way to boot unguarded. | disabled, bypass |

## Files and state

| Term | Meaning | Don't call it |
|---|---|---|
| **prepare-home** | `assets/prepare-home.mjs`, run on every boot: rewrites `models.json` whole, upserts exactly three keys in `settings.json`, upserts the tavily row in `mcp.json`. | generator, bootstrap script |
| **owned keys** | The only keys the launcher may write: `defaultProvider`, `defaultModel`, `defaultProjectTrust`. Everything else in `settings.json` is left untouched. | managed keys |
| **secret-free home** | The invariant that generated files carry variable *names* (`$PIA_AUTH_TOKEN`, `${TAVILY_API_KEY}`), never values; `.env` stays 0600 and gitignored. | redaction |
| **backup** | The timestamped copy under `backups/` written before prepare-home replaces `models.json` or an `AGENTS.md` that is a real file. | snapshot |
| **trash** | `bin/trash` — the only deletion path (AGENTS.md A2). A `deny` rule refuses `rm`/`Remove-Item` at the tool boundary instead of a PATH shim. | rm, delete |

## pi facts the repo leans on

| Term | Meaning | Don't call it |
|---|---|---|
| **agent-dir** | pi's `--agent-dir <dir>` / `PI_CODING_AGENT_DIR`: the whole home, inherited by child pi processes. Both are set so a nested pi sees the same home. | config root |
| **trust** | pi's `defaultProjectTrust` (`never` \| `ask` \| `always`), written by the launcher as `never`; saved `/trust` decisions in `<home>/trust.json` outrank it, and `--approve` is one-process only. | sandbox mode |
| **TUI mode** | `--tui-mode regular` (terminal scrollback, the default here) or `fullscreen` (alternate screen). | display mode |
| **offline / version check** | `PI_OFFLINE=1` and `PI_SKIP_VERSION_CHECK=1`, both exported by default; they are `unset` rather than set to `0` when turned off, because pi treats a set value as "on". | network mode |
