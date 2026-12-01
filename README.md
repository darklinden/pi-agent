# pi-agent

A launcher for the **pi** coding agent's TUI (`@earendil-works/pi-coding-agent`)
that gives a session its own home, model endpoint, global instructions and a
declarative deny/ask permission table — the same launch contract
[dsh-agent](https://github.com/darklinden/dsh-agent) provides for DSH, with pi
instead of the harness.

> pi has no per-tool approval prompt ("it does not ask for approval before every
> tool call" — pi's `docs/security.md`). The policy layer here is therefore an
> extension wired to pi's `tool_call` hook, and the policy itself is a tracked
> JSON table. It is a policy aid, not an isolation boundary: patterns run over
> text, and a determined command can still hide from them. pi's own guidance —
> containers or a dedicated user — is what actually confines effects.

## Goal

**Replace the dsh-agent launch contract with a pi one.** A session started here must be as
isolated and as reviewable as one started by `dsh-agent`, with no DeepSeek Harness in the
loop: the endpoint declared in `.env`, one home per context, global instructions linked in,
a deny/ask policy enforced at the tool boundary, and pi's own TUI on the terminal.

"Usable" is not a feeling; it is these checks, in order of what a new clone hits first:

1. **Boots from nothing but this repo** — `git submodule update --init`, `cp .env.example
   .env` (fill the three required values), `./bin/pi-agent` opens pi's TUI. No DSH install,
   no profile, no linked bundle, no wrapper around another agent.
2. **The route is the declared one** — boot prints `Route: pi-agent/<model> via <protocol>
   @ <baseUrl>`, and `pi --agent-dir pi-home/pi-agent --offline --list-models` lists
   `pi-agent/<model>`. `--model` is passed on every boot, never inferred from settings.
3. **The home is generated, idempotent and secret-free** — a second boot prints
   `Config: models:unchanged settings:unchanged mcp:unchanged`, and no token value is ever
   written into the home, only `$VAR` references.
4. **The policy is live** — a `deny` rule blocks the call and names its `ruleId`; an `ask`
   rule prompts (or blocks where no one can answer); removing the rule table makes
   `bash`/`read`/`grep`/`write`/`edit`/`powershell` fail closed and print both paths.
5. **Deletion and history stay human** — `rm` is a deny rule, `bin/trash` is the only
   deletion path, and commits/pushes belong to the person who started the session.
6. **The tests pass offline** — `node test/smoke.mjs` and
   `cd third-party/pi-permission-rules && node --test` are green without network or a TTY.

Not the goal: forking `dsh-agent`, keeping DSH installed as a runtime, or becoming a general
agent framework. The remaining DSH reference is historical (the engine was renamed from
`dsh-permission-rules`; `PROVENANCE.md` records it). The deliberate differences — no
`wrong-cmd`, no TUI link/rebuild, no preset takeover — are under
[Differences from dsh-agent](#differences-from-dsh-agent).

## Layout

```
bin/pi-agent          the launcher (zsh); the only entry point
bin/trash             move files to the OS trash (AGENTS.md A2 names it)
assets/global-AGENTS.md   the global instruction layer, symlinked into a home
assets/permission-rules.json   deny/ask rule table (data, not code)
assets/pi-permission.ts        the extension that enforces the table
assets/prepare-home.mjs        writes models.json / settings.json / mcp.json
third-party/pi-permission-rules/  rule engine submodule (MIT; PROVENANCE.md inside)
test/smoke.mjs        rule-table + home-file tests, no network needed
pi-home/              gitignored runtime state, one directory per home
backups/              gitignored: replaced home files and AGENTS.md content
tmp/                  gitignored scratch
```

## Requirements

- `pi` ≥ 1.7.0 on `PATH` (`npm install -g @earendil-works/pi-coding-agent`).
  The launcher does not check the version: it moves in install/upgrade, not at
  boot.
- `zsh`, and `node` (the home writer is a Node script).

## Install

```sh
git clone <this repo> pi-agent
cd pi-agent
cp .env.example .env && chmod 600 .env   # fill in PIA_* and the two secrets
./bin/pi-agent                           # first run creates pi-home/pi-agent
```

`bin/` is not added to `PATH` for you; use `./bin/pi-agent` or add it yourself.

## Usage

```sh
pi-agent                       # home pi-home/pi-agent
pi-agent work                  # home pi-home/work (bare first arg selects a home)
pi-agent work --print "hi"     # the selector is consumed here; pi never sees it
pi-agent --tui-mode fullscreen # a leading '-' selects no home
pi-agent install npm:<pkg>     # subcommands reach pi with only --agent-dir prefixed
PIA_DRY_RUN=1 pi-agent         # print the command instead of exec'ing pi
```

An explicit `--model` / `--tui-mode` on the command line is a per-run override
and wins over `.env`; otherwise the launcher pins both.

Precedence: `.env` is sourced last, so a key it assigns wins over the ambient
environment (same rule as dsh-agent). Keep switches you want to override per run
commented out in `.env` — e.g. `PIA_PERMISSION=off ./bin/pi-agent` works while
`.env` leaves `PIA_PERMISSION` unset.

## What a launch writes

| file | ownership | behaviour |
|---|---|---|
| `<home>/models.json` | launcher | Regenerated whole on every start: one provider `pi-agent`, one model, `apiKey: "$PIA_AUTH_TOKEN"`. The previous file is copied to `backups/models/` first. |
| `<home>/settings.json` | shared | Read-modify-write of `defaultProvider`, `defaultModel`, `defaultProjectTrust` only. Every other preference you set with `/settings` survives. |
| `<home>/mcp.json` | shared | Read-modify-write of the single `tavily` server entry. Other servers survive; `PIA_TAVILY=off` removes only that row. |
| `<home>/AGENTS.md` | launcher | Symlinked to `assets/global-AGENTS.md` on every launch. Anything else is replaced; differing content is backed up to `backups/agents/` first. |
| `<home>/trust.json` | **pi + you** | Never written by the launcher. `/trust` decisions live here. |
| `<home>/sessions/` | pi | Sessions are grouped per working directory by pi itself. |

Two invariants hold by construction: no secret is ever written to a home file
(`apiKey` stores the variable *name*, and the tavily URL stores
`${TAVILY_API_KEY}`), and a home file whose content did not change keeps its
mtime.

## Project trust

`defaultProjectTrust` defaults to `never`: a working directory cannot load
`.pi/settings.json`, `.pi/extensions`, `.pi/skills`, `.pi/mcp.json` or project
`.agents/skills` into a session it did not ask for, and no prompt appears at
boot. To load them when you do want that:

1. `/trust` inside the session — saves the decision in `<home>/trust.json`,
   effective after a restart (pi prints the hint itself when it skips resources).
2. `pi-agent --approve` — one process only, nothing persisted.
3. `PIA_PROJECT_TRUST=ask` (native prompt) or `always` (trust every project) in
   `.env`.

Saved `/trust` decisions outrank `defaultProjectTrust`, so they keep working
whichever default is set.

## Permission rules

`assets/permission-rules.json` is the table; `assets/pi-permission.ts` enforces
it on pi's `tool_call` hook. Semantics come from the engine in the
`third-party/pi-permission-rules` submodule (MIT — the code this suite inherited
from `dsh-permission-rules`):

- `deny` outranks `ask` regardless of order; the first matching `ask` is
  returned.
- `tool` is a name, a list, or a whole-name glob (`*` only).
- `match` is one narrow surface: `command`, `path`, `url`, `args` or `any`, so a
  bash rule can never fire on a file path by accident.
- `scope: subcommand` splits a `&&`/`;`/`|` line, normalises quotes, leading
  `VAR=value`, wrappers (`sudo`, `timeout`, `nice`, `nohup`, `env`, `xargs`, …)
  and redirections; `bash -c` and `eval` are expanded and the inner command
  analysed. Only what it cannot model — `$(…)`, backticks, heredocs — is matched
  as the whole line, never assumed harmless. (Sharp edge: in that whole-line
  fallback the `no-rm` pattern also matches a word that merely ends in `rm`, so
  an unparseable line containing `…perform` is denied. Safe direction, accepted.)
- A matched surface larger than `maxSurfaceBytes` (64 KiB) denies rather than
  being truncated.

Shipped rules: `no-rm` (A2 — deletion goes through `bin/trash`), `no-powershell-delete`
(the same surface on Windows), `no-git-history` (commit/push/pull/merge/rebase/reset
belong to the human), `no-secret-read` (A4 — `.env*` except `.env.example`, keys,
`*.pem`, enforced for `read`/`write`/`edit`/`grep`), `no-pipe-to-shell`
(`curl … | sh`) and `ask-remote-copy` (`scp`/`rsync` to a remote).

`ask` uses pi's dialog; with no interactive UI (`--print`, `--mode json`) it is
refused instead of silently allowed. (RPC does have a UI — `ctx.hasUI` is true
there — so an `ask` becomes an `extension_ui_request` the client must answer.)
If the table or engine cannot be loaded, the extension **fails closed**: bash,
write, edit, powershell, read and grep are all refused, so the session can say
what is wrong but cannot touch the machine, and a broken policy never quietly
disappears. Read-only tools are blocked too because a rule table that is not
enforcing `no-secret-read` must not let `.env` be read into the transcript.

Switch it off with `PIA_PERMISSION=off`; move the paths with
`PIA_PERMISSION_RULES` / `PIA_PERMISSION_ENGINE`.

## Differences from dsh-agent

| dsh-agent | here | why |
|---|---|---|
| links + rebuilds a `dsh-pi-tui` checkout | none | pi's TUI ships inside pi; there is no profile to link |
| `wrong-cmd` PATH guard | none | deletion is a `deny` rule at the tool boundary; `bin/trash` is the named path |
| permission-rules **plugin** installed into a profile | **extension** + JSON table | pi has no plugin loader; `tool_call` is the only seam |
| preset takeover (`DSA_WEB_SEARCH`) | none | pi has no built-in `web_search`; Tavily MCP is the search surface |
| `dsh-home/<name>` | `pi-home/<name>` via `--agent-dir` | pi's own home switch |
| global `AGENTS.md` symlink | same | pi reads the same file name from the home |

## Testing

```sh
node test/smoke.mjs
```

No network, no TTY, no model call: it exercises the rule table through the
engine and checks prepare-home's files, idempotency, the two secret-free
invariants and the settings/mcp upsert boundaries. Scratch output lands in
`tmp/` (gitignored).

## Updating the rule engine

`third-party/pi-permission-rules` is a submodule of
[`darklinden/pi-permission-rules`](https://github.com/darklinden/pi-permission-rules).
A fresh clone needs it initialised:

```sh
git submodule update --init --recursive
```

`PROVENANCE.md` inside the submodule records the dsh commit it was renamed from
and what the rename changed. Its own suite runs without this repository:

```sh
cd third-party/pi-permission-rules && node --test
```

The one test that compares its fixture rules against `assets/permission-rules.json`
skips when the submodule is checked out on its own and runs here.
