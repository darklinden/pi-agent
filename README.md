# pi-agent

A pi-first suite targeting task-capability coverage for
[darklinden/dsh-agent](https://github.com/darklinden/dsh-agent), without a DSH runtime or a
fork of pi. The target surface and delivery order live in the
[full migration specification](.scratch/pi-dsh-full-migration/spec.md) and
[migration map](.scratch/pi-dsh-full-migration/map.md). Delivered slices are recorded per
ticket; they do not claim complete replacement or every platform.

> pi has no per-tool approval prompt ("it does not ask for approval before every
> tool call" — pi's `docs/security.md`). The policy layer here is therefore an
> extension wired to pi's `tool_call` hook, and the policy itself is a tracked
> JSON table. It is a policy aid, not an isolation boundary: patterns run over
> text, and a determined command can still hide from them. pi's own guidance —
> containers or a dedicated user — is what actually confines effects.

## Goal

**Replace every in-scope user capability of dsh-agent with a pi-first suite.** The
shared launcher, copied reference CLI tools, home and permission layers are delivered
slices, not the definition of done. Daemon Host sharing and migration of existing DSH
user data are explicitly excluded. Overall replacement status remains incomplete until
the capability/platform matrix is verified or exceptions are approved.

These checks define the delivered launcher and copied-CLI foundation:

1. **Boots from pinned sources in this repo** — initialize the submodules, install the
   reviewed pinned dependencies, copy `.env.example` to `.env` and fill the three required
   model-route values and any service credentials you use. `./bin/pi-agent` opens pi's TUI
   with no DSH install, profile, linked bundle or wrapper around another agent.
2. **The route is the declared one** — boot prints `Route: pi-agent/<model> via <protocol>
   @ <baseUrl>`, and `pi --agent-dir pi-home/pi-agent --offline --list-models` lists
   `pi-agent/<model>`. `--model` is passed on every boot, never inferred from settings.
3. **The home is generated, idempotent and secret-free** — a second boot prints
   `Config: models:unchanged settings:unchanged mcp:unchanged` and
   `Extensions: …:unchanged …:unchanged …:unchanged`, and no token value is ever written
   into the home, only `$VAR` references. The default home gets a private home directory
   and `workspace-write` sandbox settings.
4. **The policy is live** — a `deny` rule blocks the call and names its `ruleId`; an `ask`
   rule prompts (or blocks where no one can answer); removing the rule table makes
   `bash`/`read`/`grep`/`write`/`edit`/`powershell` fail closed and print both paths.
5. **Deletion stays human** — `rm` is a deny rule and `bin/trash` is the copied
   reference deletion path. The copied commit and repository helpers do not run
   implicitly; the optional `no-git-history` rule is kept commented out in the table.
6. **The tests pass offline** — `node test/smoke.mjs`,
   `node --test test/trash-roots.test.mjs test/prepare-home.test.mjs test/home-mount.test.mjs test/permission-hook.test.mjs test/reference-cli-tools.test.mjs`
   and `cd third-party/pi-permission-rules && node --test` are green without network or a TTY.

Not the goal: forking pi or keeping DSH installed as a runtime. Historical decisions in
`docs/adr/` remain background, not a limit on the broader capability matrix.

## Layout

```
bin/pi-agent          target zsh/pi launcher for macOS, Linux and WSL2
bin/pi-agent.ps1      retained experimental PowerShell entry; not wired to this mount and not verified
bin/pi-upgrade        explicit preparation/update entry (submodules, dependencies, builds, tools, pi, home links)
bin/pi-unity          thin front end fixing the pi-unity home; native unityMCP HTTP row
bin/pi-photocraft     thin front end fixing the pi-photocraft home; native photocraft stdio row
bin/pi-sillytavern    thin front end fixing the pi-sillytavern home; preset bootstrap then pi
bin/pi-jailbreak      thin front end fixing the pi-jailbreak home; inert until explicit /purge on, with optional unrestricted persona preset
bin/pi-blender        thin front end fixing the pi-blender home; pi boots the loopback Blender host
bin/trash             copied reference OS-trash helper
bin/ai-bridge-with-log, ai-speed-test, ai-write, ccc, comment-remover, commit,
bin/deepseek-asr, deepseek-tts, gen-img-grsai, pull-all, push-all
                      copied reference CLI helpers outside the dsh-* launcher surface
assets/global-AGENTS.md   the global instruction layer, symlinked into a home
assets/permission-rules.json   deny/ask rule table (data, not code)
assets/pi-permission.ts        the extension that enforces the table
assets/home-extensions.mjs     validates shared plumbing and reconciles managed extension links, agents and prompts
assets/plan-mode/              vendored official Pi plan-mode example (MIT; index.ts, utils.ts, README.md, LICENSE, NOTICE.md)
assets/prepare-home.mjs        writes models.json / settings.json / home-owned mcp.json rows
assets/trash-roots.mjs        OS trash writable-root resolution, validation and Linux XDG provisioning
assets/sillytavern-presets.mjs  pi-owned SillyTavern preset normalization, storage, export and lifecycle engine
assets/pi-sillytavern.ts       SillyTavern extension entry mounted only in the pi-sillytavern home
assets/sillytavern-extension.mjs  pi hooks, provider overrides and the /sillytavern registration
assets/sillytavern-commands.mjs   slash command controller and interactive pi TUI menus/editors
assets/sillytavern-bootstrap.mjs  launcher import, SHA-256/source marker and adoption rules
assets/sillytavern/preset.json    reference default SillyTavern AI preset, copied byte-for-byte
assets/pi-jailbreak.ts  thin pi extension entry mounted only in the pi-jailbreak home
assets/purge-extension.mjs  pi hooks for opt-in persona/injection layers, bounded refusal retry and state warnings
assets/purge-policy.mjs  default injection prompt, tail boost, refusal patterns and retry frames
assets/purge-mode.mjs  built-in standard/unrestricted/redteam presets, reference-adapted persona text and mode-state normalization
assets/purge-store.mjs  private home-local tuning, prompt and JSONL audit store
assets/purge-snapshots.mjs  marked home-owned snapshots: usage, revert with safety and rollback, confirmation-bound prune to OS trash
assets/purge-rules.mjs  private per-home rule documents, enable metadata and ordered injection store
assets/purge-skills.mjs  personal skill library: bounded folder/ZIP/TAR/TGZ validation, atomic import, managed deletion
assets/purge-commands.mjs  /purge command controller, preset and other formatters, purge_backups tool and interactive TUI prompt/preset/rule/skill/backup bridges
assets/purge/LICENSE, assets/purge/NOTICE.md  MIT attribution for adapted reference policy, persona, retry and import-validation approaches
assets/redteam-store.mjs  private home-local SQLite RedteamStore plus the evidence-ledger exports
assets/redteam-tools.mjs  pi tool adapter for all 64 catalog tools plus pi-native delegation/query helpers, registered by redteam mode through redteam/mode.mjs
assets/redteam/catalog.json  authoritative 64-tool name/schema/semantics coverage manifest and bundled-skills linkage: 64 implemented, 0 pending, 23 skills
assets/redteam/mode.mjs  explicit redteam mode activation, lazy 66-tool registration, resources_discover skill scoping and root-only commander plan prompt
assets/redteam/bundled-skills.mjs  pinned 23-skill manifest and private, validated, atomic home synchronization
assets/redteam/skills-manifest.json, assets/redteam/skills/*.md  byte-for-byte pinned `dsh-purge-community` runbooks with names, byte counts and SHA-256
assets/redteam/*.mjs  adapted store semantics, role prompts and defaults, preflight, session probe, RPC child driver and orchestrator
assets/redteam/LICENSE, UPSTREAM-LICENSE, DISCLOSURE, NOTICE.md  retained MIT and dual-use notices with provenance, synced with bundled skills
assets/pi-blender.ts   thin pi extension entry mounted only in the pi-blender home
assets/blender/*.mjs   pi-owned Blender host: home/config, protocol, settings, WebSocket and Gateway
assets/blender/display/  virtual-gui feature gates, prerequisites, install plans and display providers
assets/blender/session.mjs  session ownership, scope grants, pause/presence and write gate
assets/blender/txn.mjs      transaction ledger, write-scope gate and audit
assets/blender/session-tool.mjs  model-facing blender_session tool and text presenter
assets/blender/inspect.mjs  read-only command catalog, gate flags and output shaping
assets/blender/inspect-tool.mjs  model-facing blender_inspect tool and session selection
assets/blender/skills/blender-modeling/  bundled MIT modeling skill (SKILL.md, LICENSE, NOTICE.md, references)
assets/blender/addon/dsh_blender_bridge.zip  unchanged GPL addon 2.1.1 (protocol 13) with LICENSE/NOTICE
assets/blender/python/dsh_blender_runtime/   unchanged Python runtime bundled for addon settings
assets/blender/vision/  host-local vision JS/worker adaptation, pinned wheel/model metadata, explicit installer and third-party attribution
assets/blender/manifest.json  SHA-256 manifest for bundled addon/runtime/skill (byte counts for archives, standalone components and skill files)
assets/blender/NOTICE.md      pi host BSD attribution and third-party notices
assets/subagent/   vendored upstream pi subagent extension (MIT, assets/subagent/NOTICE.md): index.ts, agents.ts, agents/*.md, prompts/*.md
assets/reviewed-baseline.mjs   report-only drift check against the tracked security-reviewed baseline
assets/external-tools-baseline.json  pinned checksums for photocraft-cli and magpie
third-party/pi-permission-rules/  rule engine submodule (MIT; PROVENANCE.md inside)
third-party/yandy-pi-packages/  pinned sandbox extension and native runtime dependencies
third-party/ai-bridge and third-party/micro-agent  pinned sources for later explicit preparation
test/smoke.mjs        rule-table + prepare-home checks, no network needed
test/home-mount.test.mjs  hermetic mount, ordering, conflict, fail-loud and launcher tests
test/subagent-mount.test.mjs  shared subagent extension, agent and prompt-template mount, dry-run and conflict tests
test/prepare-home.test.mjs  home settings, MCP ownership, backups and idempotence tests
test/trash-roots.test.mjs  platform trash roots, validation, scope guards and Linux XDG creation tests
test/native-mcp-fronts.test.mjs  Unity/Photocraft MCP rows, front ends and validation tests
test/sillytavern-preset-store.test.mjs  synthetic SillyTavern preset normalization, persistence, preview, export and deletion tests
test/blender-*.test.mjs  Blender asset/skill provenance, config, Gateway protocol/inspect, session/txn, jobs, extension commands, virtual-gui gates/providers, front and real pi smoke/skill discovery
test/sillytavern-extension.test.mjs  pi hooks, provider payload overrides, slash lifecycle and TUI editor tests
test/sillytavern-bootstrap.test.mjs  default import, hash/source marker, adoption, force, off and warning fixtures
test/sillytavern-front.test.mjs  front argv, isolated mount, .env, fail-loud and other-home isolation tests
test/sillytavern-pi-smoke.test.mjs  real pi RPC loopback smoke through the front without API keys
test/purge-extension.test.mjs  mock-pi inert boot, explicit persistence, prompt layers, refusal bounds, audit, reset and front tests
test/purge-mode.test.mjs  persistent standard/unrestricted persona mode, per-session selection, command/TUI/completion UX, fail-closed mode state and snapshot revert
test/plan-mode-extension.test.mjs  official example provenance hashes and plan-progress helper behavior
test/purge-composition.test.mjs  real-pi offline composition proving permission deny/ask, the official plan-mode example and sandbox remain active under unrestricted persona
test/purge-library.test.mjs  home rule ordering/isolation and personal skill archive hardening, limits, atomic install, TUI commands and OS-trash deletion
test/purge-snapshots.test.mjs  owned snapshot marking/usage, auto-snapshot coverage, revert and rollback, confirmation-bound prune, cancellation, failure and TUI/tool surfaces
test/reference-cli-tools.test.mjs  copied-script manifest, retirement and offline help/smoke checks
test/pi-upgrade.test.mjs  hermetic upgrade lifecycle, flag, failure-recovery and drift tests
pi-home/              gitignored runtime state, one directory per home
backups/              gitignored: replaced home files, AGENTS.md content and conflicting extension entries
tmp/                  gitignored scratch
```

## Requirements

- `pi` ≥ 1.7.0 on `PATH` (`npm install -g @earendil-works/pi-coding-agent --allow-scripts=protobufjs`).
  The launcher does not check the version: it moves in install/upgrade, not at boot.
- `zsh`, and `node` (the mount and home writers are Node scripts). The hook tests use
  Node's built-in TypeScript stripping (Node 22.18 or newer).
- No compiler or build step is needed for plan mode: the official Pi example is vendored
  as source in `assets/plan-mode/`. `node assets/pinned-dependencies.mjs check` reports the
  remaining pinned source and sandbox dependency state.
- The copied Python helpers require Python 3. The zsh helpers require `zsh`; `ai-speed-test`
  additionally needs `curl` and `jq` when actually run, and `ai-write` needs `curl` and
  `jq` for its default API engine.
- `bin/pi-upgrade` uses `git`, `node`, `cargo` (only when a Rust build is needed), `npm`
  for the global pi upgrade, and `curl`, `unzip`, `shasum`/`sha256sum` for the external
  tools. A missing command fails only its own step; independent steps still run.
- The target launcher is the zsh entry. Native Windows PowerShell is retained as an
  experimental path, is not updated by this slice and remains not yet verified; WSL2 does
  not count as native Windows acceptance.

## Install

```sh
git clone <this repo> pi-agent
cd pi-agent
git submodule update --init --recursive
cp .env.example .env && chmod 600 .env    # fill in PIA_* and whichever service credentials you use
./bin/pi-agent                            # first run creates pi-home/pi-agent
```

Plan mode is the vendored upstream Pi `examples/extensions/plan-mode` source under
`assets/plan-mode/`; it needs no package installation, compiler or generated runtime.
The pinned `pi-sandbox` source still needs its reviewed production dependencies, which
`bin/pi-upgrade` installs from its locked baseline. If shared sources or required
dependencies are missing, launch fails loudly with the missing item instead of booting a
partial policy stack.

`bin/` is not added to `PATH` for you; use `./bin/pi-agent` or add it yourself.

## Usage

```sh
pi-agent                       # home pi-home/pi-agent
pi-agent work                  # home pi-home/work (bare first arg selects a home)
pi-agent work --print "hi"     # the selector is consumed here; pi never sees it
pi-agent --tui-mode fullscreen # a leading '-' selects no home
pi-agent install npm:<pkg>     # subcommands reach pi with only --agent-dir prefixed
PIA_PERMISSION=off pi-agent    # omit the permission hook from this launch
PIA_DRY_RUN=1 pi-agent         # print the final exec pi argv; write nothing
./bin/pi-sillytavern           # fixed home pi-home/pi-sillytavern; bootstrap active preset then boot pi
./bin/pi-jailbreak             # fixed home pi-home/pi-jailbreak; ordinary launch inert, explicit /purge preset use redteam opts into redteam
./bin/pi-blender               # fixed home pi-home/pi-blender; pi starts the loopback Blender host
```

The target launcher boots pi with `--agent-dir <home> --no-extensions` followed by one
explicit `--extension <managed-link>` per shared entry, in permission-first order. A dry
run prints that final argv and does not create directories, links, backups or home files.
For the `pi-jailbreak` home only, `bin/pi-agent` also passes `--no-skills`; the mounted
extension's `resources_discover` hook then supplies ordinary discovered roots in
standard/unrestricted and only personal plus bundled redteam skills while redteam is
active. Other homes keep pi's normal skill loading unchanged.
The PowerShell entry is retained as the experimental Windows path; it is not wired to
this mount and is not counted as verified.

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
| `<home>/settings.json` | shared | Read-modify-write of `defaultProvider`, `defaultModel`, `defaultProjectTrust` and the `pi-sandbox` extension settings. Sandbox mode defaults to `workspace-write` when absent or invalid; a valid explicit shipped mode survives. `extraWritableDirs` is exactly the granted OS trash roots, or `[]` when none are granted; on Linux/other Unix the default XDG `Trash/` and private `0700` `Trash/files` and `Trash/info` are created when absent, while macOS uses an existing `~/.Trash` and creates nothing. Other sandbox keys and every unrelated preference survive. |
| `<home>/mcp.json` | shared | Read-modify-write of rows owned by the selected home. Every home owns the optional `tavily` row; `pi-unity` also owns the `unityMCP` HTTP row and `pi-photocraft` also owns the stdio `photocraft` row. Other servers survive; `PIA_TAVILY=off` or a blank key removes only `tavily` and drops an empty `mcpServers`. A home with no enabled owned row and no existing file gets no MCP file. |
| `<home>/extensions/` | launcher | Managed symlinks to the shared permission hook, plan mode, sandbox, token-speed and subagent sources plus any home capability. Existing real files or directories at managed names are moved to `backups/extensions/<home>/<timestamp>-<link>`, reported on stderr and replaced. Broken or unknown symlinks fail before any write. |
| `<home>/agents/` | launcher | Managed file symlinks to the four bundled subagent agent definitions (`planner.md`, `reviewer.md`, `scout.md`, `worker.md`) from `assets/subagent/agents/`. Same conflict rule as extensions, backed up under `backups/agents/<home>/`. |
| `<home>/prompts/` | launcher | Managed file symlinks to the three bundled subagent workflow templates (`implement.md`, `implement-and-review.md`, `scout-and-plan.md`) from `assets/subagent/prompts/`. Same conflict rule, backed up under `backups/prompts/<home>/`. |
| `<home>/sillytavern-presets/` | SillyTavern front | Only the `pi-sillytavern` home receives launcher-managed presets here: private `presets.json`, its `.bak`, immutable `originals/` and `launcher-import.json`. Other homes neither mount the extension nor get this store. |
| `<home>/purge/` | `pi-jailbreak` extension | Never created by the launcher, a first boot, `status`, `show`, `preset status\|list\|show`, `audit`, `help` or empty read-only listings. An explicit `/purge on`, `edit`, `reset` or enabled-to-disabled `/purge off` creates private mode `0700` storage: `tuning.json` (the enabled master switch and layer switches), `prompt-inject.md`, and append-only `audit.jsonl` (`0600` files). Explicit `/purge preset use` writes private `mode.json` (`0600`) for the home default and current pi session. Rule mutations keep private `rules/<id>.md` text and `<id>.json` metadata (`0600`) under the same root; managed skill imports update private `skills.json` (`0600`) atomically. Other homes neither mount the capability nor get this state. |
| `<home>/skills/` | `pi-jailbreak` extension on explicit import | Never created by the launcher or read-only commands. `/purge skills import` creates the private `0700` home skills root, validates the entire source before writing, and installs only canonical personal bundles `<id>/SKILL.md` with regular resource files (`0600`) plus the purge manifest under `<home>/purge/skills.json`. Existing unmanaged home skills may be displayed as home-only but are never adopted or deleted. Project `.pi/skills`, global `~/.agents/skills` and redteam bundles are outside this library. |
| `<home>/redteam/` | explicit redteam mode or `RedteamStore`/orchestrator use | Never created by the launcher, first boot, ordinary or standard/unrestricted sessions, read-only `/purge` status, or merely importing the library. Explicit `/purge preset use redteam` (or an explicitly marked redteam child whose root opted in) activates the lazy mode runtime: private `skills/` (`0700`) with 23 regular `.md` files and attribution (`0600`), plus the SQLite store when tools are registered. Direct store use may create `engagements/<id>/` (`0700`) with `engagement.yaml`, `assets.db` (`0600`), `agents/`, `runs/`, `reports/`, `shots/`, `incoming/` and `attack-files/`; PoC knowledge is the home-shared `knowledge.db` (`0600`) under `pocs/` (`0700`). Symlinked roots or engagement paths are refused. Switching to another mode hides redteam tools and skill roots without deleting already synced bundled files. Shot, PoC and archived-engagement deletion moves data to OS trash first and keeps its index row on failure. Other homes get none of this state. |
| `<home>/blender/` | `pi-blender` host | Created lazily on extension startup, private mode `0700`: `logs`, `state`, `jobs`, `sessions`, `queue`, `cache`, `vision`, `txn`, `snapshots` and `runtime`; plus the home config, exclusive lock, discovery record and one-time local migration marker. Other homes neither mount the capability nor get this state. |
| `<home>/keybindings.json` | **pi + you** | Never written by the target launcher. The former picc mode layer and its thinking-key override are retired. |
| `<home>/AGENTS.md` | launcher | Symlinked to `assets/global-AGENTS.md` on every launch. Anything else is replaced; differing content is backed up to `backups/agents/` first. |
| `<home>/trust.json` | **pi + you** | Never written by the launcher. `/trust` decisions live here. |
| `<home>/sessions/` | pi | Sessions are grouped per working directory by pi itself. |

Two invariants hold by construction: no secret is ever written to a home file
(`apiKey` stores the variable *name*, and the Tavily Authorization header stores
`${TAVILY_API_KEY}`), and a home file whose content did not change keeps its
mtime. The launcher no longer creates `<home>/pi-plan-mode/` or grants it as a
writable root. Legacy trees left by the retired plan-mode package are not deleted
or tightened; they are simply unused and outside the sandbox's extra grants.

The managed extension links are, in order:

1. `00-pi-permission.ts` → `assets/pi-permission.ts`
2. `10-pi-plan-mode.ts` → `assets/plan-mode/index.ts`
3. `20-pi-sandbox.ts` → `third-party/yandy-pi-packages/pi-sandbox/index.ts`
4. `25-pi-tps.ts` → `assets/pi-tps.ts`
5. `40-pi-subagent.ts` → `assets/subagent/index.ts`

Every home also receives the managed files `agents/{planner,reviewer,scout,worker}.md` →
`assets/subagent/agents/…` and `prompts/{implement,implement-and-review,scout-and-plan}.md` →
`assets/subagent/prompts/…`. The `40-pi-subagent.ts` link and those files are created on
first launch of any home (the home directory itself is not committed); each mounted
`subagent` child runs `pi --mode json -p --no-session` as a separate process in the same
home, inheriting the launcher route, permission rules and sandbox. The bundled agent
definitions intentionally pin no model so a child uses the parent's current model
(`<provider>/<model>`).

The `pi-sillytavern` home also receives `30-pi-sillytavern.ts` → `assets/pi-sillytavern.ts`.
That capability is selected by the fixed home name, never by another home's files.

The `pi-jailbreak` home also receives `30-pi-jailbreak.ts` → `assets/pi-jailbreak.ts`,
whose runtime dependencies are the purge modules under `assets/`. That capability is
selected only by the fixed home name; other homes do not mount it.

The `pi-blender` home also receives `30-pi-blender.ts` → `assets/pi-blender.ts`, together
with the vendored Blender assets it imports, and the managed skill link
`skills/blender-modeling` → `assets/blender/skills/blender-modeling`. Both are selected
only by that home name; other homes receive neither the capability nor this skill.

Home-owned capability links already present as `30-…` through `99-…` `.ts` symlinks to a
regular file under this repository's `assets/` or `third-party/` are mounted after the
shared entries in lexical order. Other symlinks are unknown and fail loudly. Extra
non-link entries are reported and never mounted.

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
(the same surface on Windows), `no-secret-read` (A4 — `.env*` except `.env.example`,
keys, `*.pem`, enforced for `read`/`write`/`edit`/`grep`), `no-pipe-to-shell`
(`curl … | sh`) and `ask-remote-copy` (`scp`/`rsync` to a remote). The optional
`no-git-history` rule (commit/push/pull/merge/rebase/reset) is kept commented out
under `_commentedOutRules` in `assets/permission-rules.json`; uncomment it to deny
git history changes again.

`ask` uses pi's dialog; with no interactive UI (`--print`, `--mode json`) it is
refused instead of silently allowed. (RPC does have a UI — `ctx.hasUI` is true
there — so an `ask` becomes an `extension_ui_request` the client must answer.)
If the table or engine cannot be loaded, the extension **fails closed**: bash,
write, edit, powershell, read and grep are all refused, so the session can say
what is wrong but cannot touch the machine, and a broken policy never quietly
disappears. Read-only tools are blocked too because a rule table that is not
enforcing `no-secret-read` must not let `.env` be read into the transcript.

Switch the hook off for a launch with `PIA_PERMISSION=off`; the launcher still validates
the installed plumbing and keeps the managed link, but omits the hook from pi's argv.
Move the paths with `PIA_PERMISSION_RULES` / `PIA_PERMISSION_ENGINE`.

## Shared plan mode and sandbox

The target launcher mounts three shared entries in a fixed permission-first order:
the rule hook above, then plan mode, then the sandbox. The order is explicit in pi's
argv after `--no-extensions`; pi does not discover these entries from the home.

- **Plan mode** is the vendored, unmodified official Pi `examples/extensions/plan-mode`
  entry at `assets/plan-mode/index.ts`, from `@earendil-works/pi-coding-agent@1.12.0`
  (MIT). It registers `/plan`, the `--plan` startup flag and the plan-progress commands.
  The planning conversation stays in session entries; it writes no plan-draft files and
  needs no compiler, generated runtime, npm dependency or native addon. While active it
  disables the built-in `edit` and `write` tools and rejects `bash` commands that do not
  pass its read-only allowlist. It preserves other active tools and is a workflow guard,
  not a security boundary; see `docs/security/plan-mode-extension.md`.
- **Sandbox** comes from the pinned `pi-sandbox` source in
  `third-party/yandy-pi-packages`. It registers `/permission` and reads its settings
  from `extensionSettings["pi-sandbox"]` in `<home>/settings.json`. A fresh default
  home uses `workspace-write`; `read-only`, `workspace-write` and `danger-full-access`
  are the shipped modes. `extraWritableDirs` is owned to contain only granted OS trash
  roots; no plan-drafts root or other writable root is added. The launcher validates the
  shared runtime link, native addon and the host platform/architecture variant before
  writing anything.

The OS trash grant follows the boundary of `dsh-agent`'s
`dsh-sandbox-policy-trash`: only existing physical directories owned by the current
user without group or other write bits are eligible, the filesystem root is refused,
and a root that contains the agent directory, `HOME` or the launch working directory
is skipped with a warning. macOS grants `~/.Trash` only when it already exists;
Linux/other Unix uses an absolute `XDG_DATA_HOME/Trash` or
`~/.local/share/Trash` and creates `Trash/`, `Trash/files` and `Trash/info` (`0700`)
when absent, refusing symlink ancestors. Missing or unsafe default roots skip with a
warning, and Windows grants nothing. `PIA_TRASH_ROOTS` (a `PATH`-style list)
overrides the default with explicit physical roots; any invalid entry fails startup
before `settings.json`, `models.json` or `mcp.json` is written. `PIA_TRASH=off`
(case-insensitive) grants no trash root and skips Linux XDG creation while still
validating explicit roots. Only the default home trash is covered: cross-filesystem
targets such as external volumes or `$topdir/.Trash-$uid` need explicit
`PIA_TRASH_ROOTS` or `danger-full-access`. `read-only` ignores additional writable
roots and `danger-full-access` does not need them; the permission table still denies
`rm`.

Missing shared sources, the official plan-mode extension files, the rule engine or table,
sandbox runtime dependencies or the native sandbox variant refuse launch with a nonzero
status, name the missing item on stderr, and leave the home and backups untouched. There
is no degraded boot.

## Native Unity and Photocraft MCP homes

`./bin/pi-unity` fixes the `pi-unity` home and writes its only capability row: the
streamable-HTTP `unityMCP` server at `http://localhost:18080/mcp` in
`pi-home/pi-unity/mcp.json`. Its tools surface from pi as `mcp__unityMCP__<tool>`.
There is no secret or environment lookup. An Editor that is not running loses only
those tools and never blocks boot.

`./bin/pi-photocraft` fixes the `pi-photocraft` home and writes its only capability
row: the stdio `photocraft` server with command `PHOTOCRAFT_CLI` or
`<repo>/bin/photocraft-cli` and arguments
`mcp --automation-read-root <root> --automation-write-root <root>`, where `<root>`
is `DSP_MCP_ROOT` or the launch working directory. The front end keeps the
reference automation-root and executable validation: the root must be an absolute
existing directory and the CLI an absolute path; a missing or non-executable CLI
only warns and costs those tools. The front loads `.env` once and the shared
launcher does not reload it, so the validated root and CLI are the values recorded
in the row. Both fronts accept the same arguments as `bin/pi-agent` and always boot
their own home: they set the launcher-internal `PIA_FRONT_HOME` marker, which
outranks `PIA_HOME_NAME` and suppresses the bare-word home selector. A front's
`mcp` subcommand still prepares its home row before handing `pi mcp ...` through
with only `--agent-dir`. Neither front downloads, builds or updates anything.

The old custom `assets/unity.ts` and `assets/photocraft.ts` tool slices and their
implementation wrappers are retired. Native MCP tools are outside the pi-sandbox
`bash`/`write`/`edit` fence. The official plan-mode example preserves other active tools
and has no `/plan tools` selector, so it does not by itself restrict native MCP or
extension-provided tools.

## SillyTavern presets on pi

`assets/sillytavern-presets.mjs` is the pi-owned preset normalization, storage and
lifecycle engine for the SillyTavern capability. Given an explicit `agentDir`, it
stores only `<agentDir>/sillytavern-presets/presets.json`, its `.bak`, and immutable
per-preset original JSON under `originals/`; there is no DSH plugin-data path or
relocation environment override. State files are replaced atomically from private
temporary files, directories are `0700`, files are `0600`, and symlinked store
state or originals are rejected. The normalized preset model keeps editable prompts,
order groups, sampling fields, apply switches and macros while export merges those
edits into ST-compatible JSON and preserves unknown fields.
Re-import reproduces exported prompts, order groups, sampling values and unknown
fields; app-only apply switches, macros and the selected order group load with
defaults because those are not ST preset fields.

The engine covers multiple presets, select/use, full save, save-as/duplicate, blank
creation, export/re-import, macro preview without a model call, archive/restore and
global pause/resume. Only `temperature` and `maxTokens` can be returned as effective
request overrides; the other sampling fields remain editable and exportable only.
Deletion requires explicit confirmation, removes the record from both live state and
backup, and moves the original JSON to the real OS trash through `bin/trash`.
If live-state replacement fails after the backup changes, backup and original are
rolled back to their previous bytes.

`./bin/pi-sillytavern` is the fixed-home front. It sources the checkout `.env` once,
refuses a launch with missing defining extension/runtime files or incomplete shared
plumbing before writing any home or preset state, runs the bootstrap for
`pi-home/pi-sillytavern`, then hands off to `bin/pi-agent`. `PIA_HOME_NAME` cannot
redirect it, `PIA_DRY_RUN=1` skips bootstrap and writes nothing, and other homes never
mount the extension or see the preset store. There is no web server and no DSH runtime.

The real pi extension is `assets/pi-sillytavern.ts` → `assets/sillytavern-extension.mjs`.
Its `before_agent_start` hook adds the active preset's rendered prompt as the independent
`systemPromptOptions.sections.sillytavern_preset` section; disabled prompts and markers
are omitted, the selected order group is honored, and configured text macros expand in
the preview/prompt. Its `before_provider_request` hook replaces only `temperature` and
the maximum output token field: an existing `max_tokens`, `max_completion_tokens` or
`max_output_tokens` is updated in place, otherwise the field is chosen for the model API
(openai-completions adds `max_completion_tokens`, Anthropic uses `max_tokens`, OpenAI
responses uses `max_output_tokens`; Bedrock Converse applies `temperature` and `maxTokens`
inside the existing `inferenceConfig`). All other sampling fields remain display/edit/export
only and are never applied. No active preset, a paused engine, an archived or deleted
preset, or apply switches with no numeric value produce no section and no overrides.
Pause/resume toggles both effects while keeping the selection; restoring an archived
preset does not select it again.

The pi command is `/sillytavern …`. Subcommands are `list`, `use`, `import`, `edit`,
`save`, `save-as`, `group`, `preview`, `export`, `archive`, `restore`, `delete`, `pause`,
`resume` and `help`. With no arguments in the pi TUI it opens the interactive menu;
`edit` with no selector opens the interactive editor for the chosen preset. The TUI
edits names, prompt content/role/enabled state/order, adds and removes custom prompts,
selects the order group, edits every numeric sampling field and both apply switches, and
edits user/char macros. Preview renders without a model call. Edits are in-memory drafts
until `save`; hooks always read only persisted state. `save-as` copies persisted or
pending draft content without changing the active selection; `group` persists the chosen
group immediately and also updates a pending draft. Direct forms such as
`/sillytavern import <preset.json>`, `/sillytavern edit <preset> temperature 0.4`,
`/sillytavern preview <preset>` and `/sillytavern export <preset> <file-or-directory>`
also work. Export writes private JSON with mode `0600`, refuses an existing target, and
warns that unsaved draft changes are not included. Delete asks for explicit confirmation
in the TUI or accepts `--confirm` non-interactively; it uses the real OS trash.

The bootstrap reads these environment variables:

| variable | behavior |
|---|---|
| `PIA_SILLYTAVERN_PRESET` | Preset file to import. Relative paths resolve from the launch working directory. Unset uses the copied reference `assets/sillytavern/preset.json` (SHA-256 `13b081cc7afcb70275da3f3822599985d934fc0a8400bae0cb76a824a4aa5296`). |
| `PIA_SILLYTAVERN_IMPORT=off` | Case-insensitive off switch. Bootstrap reads no state and changes neither selection nor marker, even with force import set. |
| `PIA_SILLYTAVERN_FORCE_IMPORT` | `1`, `on` or `true` (case-insensitive) forces a fresh import even when source path and hash are unchanged. |

The marker `<agentDir>/sillytavern-presets/launcher-import.json` records the absolute
source path, SHA-256 of the source bytes, imported preset id and import timestamp, and is
atomically replaced with mode `0600`. An unchanged path and hash whose marked preset is
still live only re-selects that preset (resuming a paused selection). With no usable
marker, a live non-archived preset with the same source filename is adopted rather than
duplicated. A changed path or hash, or force import, imports and selects a new preset,
then archives only the previous launcher-managed marker preset; it never archives the new
one. Missing, non-regular, invalid or foreign presets warn on stderr without blocking
boot and leave the previous active preset, state and marker intact. A corrupt or unsafe
marker is warned about and ignored; a marker write failure also only warns and does not
undo a successful import/selection.

## Purge prompt layers on pi

`./bin/pi-jailbreak` is the thin fixed-home zsh front for `pi-home/pi-jailbreak`. Like
the other fixed fronts it sources the checkout `.env` once, forces
`PIA_FRONT_HOME=pi-jailbreak`, rejects missing defining purge files or shared plumbing
and a non-executable shared launcher before writing a home, runs the normal mount
preflight, and then
`exec`s `bin/pi-agent` with the original arguments. `PIA_HOME_NAME` cannot redirect it.
`PIA_DRY_RUN=1` prints the final argv and creates no home, link, backup or purge state.
Only this home receives `extensions/30-pi-jailbreak.ts`. This slice includes the opt-in
base prompt layers, home-owned rule documents, the personal home skill library, marked
owned snapshots with usage, revert and confirmed prune, and the built-in `standard`,
`unrestricted` and explicit opt-in `redteam` presets driven by `/purge preset`.
`standard` and `unrestricted` never register redteam tools or sync bundled skills.
`unrestricted` is a pi-native prompt persona only: it adds no tools, changes no host files and never
overrides pi-permission deny/ask, plan approval, pi-sandbox workspace-write or OS
permissions. `redteam` is never activated by `/purge on`, `/purge off`, the default
preset, the unrestricted persona or a child-role tool alone: only an explicit
`/purge preset use redteam` selection, or the explicit child environment emitted by the
root's child driver, activates its runtime. It contributes the root-only commander plan
prompt, the 66-tool redteam surface, and skill discovery limited to personal plus the 23
synced bundled skills; the skills stay in the owning home when switching away. No mode
overrides pi-permission deny/ask, plan approval, pi-sandbox or OS permissions. The
reference installer,
self-update, host patch, anchor and
`dsh-go` surfaces and any Web panel are outside this pi-native slice.

The separate redteam store or ledger is untouched until redteam is activated. The extension is pi-native. It attaches
`before_agent_start`, `agent_before_settle`, `session_start`, `resources_discover` and
`tool_call`, registers the `/purge` command and `purge_backups` when the host provides
`registerTool`, and in an explicitly active redteam session lazily registers the 64
catalog tools plus `redteam_delegate` and `redteam_children`. It needs no DSH runtime,
host patch, provider hook, daemon restart or network call. Loading it, starting a run in
the default standard mode, status, help, show, preset read-only listings, audit, usage
and ordinary conversation leave prompts, snapshots and sampling untouched. In
particular, the first boot does not create `<agentDir>/purge/`.
State is strictly home-owned: `agentDir` must resolve to a
directory named `pi-jailbreak`.

### Commands and state

`/purge on` is the explicit opt-in. It persists `"enabled": true` in
`<agentDir>/purge/tuning.json` without restarting pi. If `prompt-inject.md` is absent it
atomically seeds the built-in default injection body. `/purge off` persists
`"enabled": false` and immediately stops all prompt and retry effects while keeping
the operator's prompt body for a later `/purge on`. With no stored state, off, status
and read-only commands do not create one. A fresh instance on the same home reads the
stored switch, so on/off survives process restarts. Disabling purge stops every purge
layer, including the unrestricted persona; the stored mode selection is kept for a
later enable.

| command | effect |
|---|---|
| `/purge status` | Shows stored enabled/disabled state, the effective `injection`, `boost` and `refusal-retry` switches, the retry attempt limit, selected/home-default preset mode, whether the persona is active, read-only redteam mode/skill/tool status, and absolute state, prompt, preset and audit paths. |
| `/purge on` | Explicitly enables the home and seeds the default prompt only when missing. |
| `/purge off` | Explicitly disables the home, preserving `prompt-inject.md`. |
| `/purge show` | Prints the current prompt body, or a read-only preview of the built-in default when not written yet. |
| `/purge edit` | Opens the current prompt body (or default) in the pi TUI editor; saving writes it atomically, cancelling changes nothing. |
| `/purge reset` | Atomically restores the built-in default body; it does not change the master switch. |
| `/purge preset status\|list\|show [id]` | Read-only preset inspection. `status` reports home default, current session selection, persona on/off state, mode path and the safety boundary; `list` shows the built-in `standard`, `unrestricted` and `redteam` presets; `show` displays one preset (default: current selection), including the full unrestricted persona, why reference `hooksDenyBypass` is not mapped, and redteam's opt-in activation, 64+2 tools, 23 bundled skills and unchanged security boundary. |
| `/purge preset use <id>` | Explicitly selects `standard`, `unrestricted` or `redteam` for the current pi session and persists both that session pin and the home default for unpinned sessions. Unknown ids fail before any state write. Choosing the already effective inherited value still pins this session so later changes to another session's home default do not move it. Only repeating when both the home default and this session pin are already stored is a no-op with no snapshot. Selecting redteam first synchronizes all 23 bundled skills and attribution; failure leaves the selected mode unchanged. Selecting a mode across the redteam boundary activates or withdraws its scoped tools and requests host regeneration when the context offers `reload()`. Writing mode selection does not change purge tuning, permission rules, plan approval or sandbox settings. |
| `/purge preset reset` | Explicitly pins this session and the home default to `standard`, switching persona, unrestricted or redteam tools/skills off while keeping tuning and other layers as stored. `/purge off` remains the separate prompt/policy retry master switch and does not turn redteam tools off. |
| `/purge preset` / `/purge preset menu` | Opens the TUI preset menu (status, choose a preset, show current persona, reset to standard, back) when interactive; otherwise prints preset status. |
| `/purge audit [count]` | Prints recent audit rows newest first, default 20, bounded to 1–500. |
| `/purge rules list\|show <id>` | Lists rule ids in bytewise order or prints one rule with its enabled/disabled state and path. |
| `/purge rules create\|new\|add <id>` | Opens the pi TUI editor for a new home rule; saving creates it disabled. Editing cancellation writes nothing. |
| `/purge rules edit <id>` | Opens an existing rule in the pi TUI editor; save replaces its Markdown atomically, cancel preserves it. |
| `/purge rules enable <id>` / `disable <id>` | Persists that rule's separate enabled flag; it affects the next run only while purge itself is on. |
| `/purge rules delete <id> [--confirm]` | Confirms in the TUI unless `--confirm` is given; moves the rule document and metadata to OS trash. Non-interactive calls without `--confirm` fail before deletion. |
| `/purge rules` / `/purge rules menu` | Opens the TUI rule menu (list, create, show, edit, toggle, delete, back) when interactive; otherwise lists rules. |
| `/purge skills list` | Lists only home `skills/` entries, with id, bundle kind, `managed`/home-only/invalid ownership, description and path. |
| `/purge skills import [path]` | Imports a folder, ZIP, TAR, TGZ or `tar.gz` into the home personal skill library. With no path an interactive TUI input prompts for it. |
| `/purge skills delete <id> [--confirm]` | Moves only a manifest-managed home skill bundle to OS trash after confirmation; manual, project, global and redteam skills are refused. Non-interactive calls without `--confirm` fail before deletion. |
| `/purge skills` / `/purge skills menu` | Opens the TUI skill menu (list, import, delete imported skill, back) when interactive; otherwise lists home skills. |
| `/purge backups list\|usage` | Lists owned marked snapshots newest first or prints only their count and total bytes. Unmarked, malformed, symlinked, foreign-home and other-directory data is excluded. |
| `/purge backups [menu]` | Opens the TUI backup menu (list, usage, revert a chosen snapshot, preview prune plan, back) when interactive; otherwise lists owned snapshots. |
| `/purge usage` | Reports the owned marked snapshot count and total bytes under this home's canonical `purge/backups/` root. It is read-only and creates no directory. |
| `/purge revert [id]` | Restores the chosen owned snapshot, or opens a TUI selector when interactive. Superseded owned files go to OS trash; an automatic `pre_revert:<id>` safety snapshot captures the preceding live state first. |
| `/purge prune [keep-latest]` | Prints a read-only plan retaining the newest N marked snapshots and moving older ones to OS trash. N defaults to 5 and must be an integer from 0 through 100. In the TUI only, acceptance of the explicit confirmation prompt applies that plan. Non-interactive calls only preview. |
| `/purge prune plan\|preview [keep-latest]` | Always only prints the plan and its confirmation token, even in the TUI. |
| `/purge prune apply\|confirm <token> [keep-latest]` | After the caller has obtained explicit confirmation for the displayed plan, applies exactly that token and retention policy. Missing, wrong, stale or policy-mismatched tokens fail before any move. |
| `/purge help` | Prints usage. An unknown or malformed subcommand fails with a usage error. |

The stored layer switches `injection`, `boost` and `refusalRetry` default to `true`;
an effective switch is on only when both the master `enabled` switch and that layer
are on. Invalid JSON or a non-object tuning file fails closed: the command reports an
error without overwriting the file, hooks leave sections untouched and retry does not
run. Existing non-regular state paths, including a symlinked `purge/` root or file
symlinks, are rejected on read and write rather than followed. Atomic replacements use
a private `0700` root and `0600` files; appends also tighten an existing regular audit
file to `0600`. Explicit preset selection is normalized and persisted independently in
`mode.json`; malformed JSON, an unsupported version or mode, invalid session values,
and symlinked paths fail closed. A bad mode file warns and omits only the persona layer
while enabled injection, rules, boost and retry continue; read-only standard runs do
not read it. Mode writers serialize through a private, short-lived `.mode.lock/`
directory carrying a `0600` `owner.json` record under the same root, published and
released by rename so simultaneous pi processes cannot drop one another's session
selections. A lock is removed after each write and is not state or a snapshot input.
The owner record is completely written and synced in a private candidate directory,
then published by one atomic rename, so a crash before publication leaves only an
ignored candidate rather than a partial live lock. An owner that is still alive is
never evicted for age; waiters time out with `PURGE_MODE_BUSY`. A dead owner's
nonempty owned lock directory is moved to a retained `.mode.lock.stale-<digest>/`
tombstone. Unexpected empty, malformed, symlinked or non-directory lock paths fail
closed without being followed or overwritten.
The files are:

| path under `<agentDir>/purge/` | content |
|---|---|
| `tuning.json` | Stored enabled flag and layer switches; rewritten atomically on explicit state changes. Unknown object fields are preserved when the store next rewrites it. |
| `prompt-inject.md` | Operator-editable injection body, seeded or reset to the built-in default, otherwise preserved across disable/re-enable. An empty or whitespace-only body contributes no injection. |
| `rules/<id>.md` | One home-owned rule document, at most 256 KiB of UTF-8. It is a separate Markdown file, never a project `AGENTS.md`/`CLAUDE.md` and never the default prompt body. |
| `rules/<id>.json` | Per-rule metadata. Missing metadata means disabled; otherwise it must be a regular JSON object with a boolean `enabled`. Invalid or symlinked metadata fails closed for rules without discarding the document. |
| `skills.json` | `{"version":1,"skills":{"<id>":{"kind":"bundle","installedAt":"<ISO time>"}}}` for purge-managed personal home bundles only. Malformed or non-regular manifests are rejected without rewriting. |
| `audit.jsonl` | Append-only compact JSONL records: timestamp, event, pid and non-sensitive metadata such as changed switch, character counts, pattern index, attempt number, frame and outcome. It never stores prompt text, model output, credentials or thinking. |
| `backups/<id>/` | Private marked snapshots owned by this home. Each has `.pi-purge-snapshot.json` and a private `state/` copy of the owned files at capture time. Unmarked files and symlinked entries are not owned snapshots. |
| `mode.json` | `{"version":1,"mode":"standard\|unrestricted","sessions":{"<pi-session-id>":"<mode>"}}` written atomically only by an explicit mode command. `mode` is the home default; `sessions` pins explicit selections for individual pi session ids, including explicit `standard`, overriding the home default for that session. Missing file means standard everywhere. Malformed/symlinked state is rejected without overwriting; unknown top-level fields survive rewrites. Captured by owned snapshots. |

### Home-owned rule documents

Rule ids start with an ASCII letter or digit and contain up to 63 more ASCII
letters, digits, dots, underscores or dashes; the case-insensitive name `state`
is reserved. Rule files are private home state under
`<agentDir>/purge/rules/`. The default `prompt-inject.md` stays separate, and
rule commands never read or edit project instructions, global pi configuration
or the rule table used by the permission extension.

Creating or editing a rule audits `rule_create` or `rule_edit`; toggling audits
`rule_enable` or `rule_disable`; trashing audits `rule_delete`. A newly created
rule is disabled until explicitly enabled. Enabled rule documents are sorted
bytewise by id and injected as `purge_rule:<id>` custom prompt sections only
while the purge master switch is enabled. The layer switch for the default
`prompt-inject.md` body does not gate rule documents. Whitespace-only documents
add no section. If rule state cannot be read, the hook warns and omits rule
sections while leaving the other enabled prompt layers available. Deleting a
rule moves its `.md` and, when present, its `.json` metadata together through
`bin/trash`; a missing document, unsafe path, reserved id, failed trash move or
false-success helper is rejected rather than silently discarding state.

### Personal skill library

Imports accept a regular source folder or a ZIP/TAR/TGZ/`tar.gz` archive up to
12 MiB. The source must contain at least one `SKILL.md` whose YAML frontmatter
declares a kebab-case `name` (at most 64 characters) and a non-empty
`description` of at most 1024 characters. Each discovered bundle is installed
under `<agentDir>/skills/<name>/`, preserving only its regular files and
directory structure; a top-level archive `SKILL.md` owns the archive, otherwise
nested `SKILL.md` roots become bundles. The install is recorded in
`<agentDir>/purge/skills.json`.

ZIP supports stored and raw Deflate entries; TAR supports regular files,
directories, PAX path/size records and GNU long names; gzip is bounded on
decompression. The reader rejects traversal, absolute/drive paths, empty or dot
segments, NUL/control and unsafe Windows names, duplicate/conflicting paths,
links and symlinks, hard links, devices/FIFOs and other non-regular types,
encrypted or multi-disk archives, ZIP64 and unsupported compression methods.
ZIP entry names, modes, local headers, declared sizes and CRC32 are checked;
TAR checksums, PAX `linkpath`, truncation, padding bounds and trailing data are checked.
Limits are enforced before installation: at most 200 entries and 50 MiB
unpacked payload, including folder sources. Synthetic oversize, over-count,
lying-size Deflate bomb and truncated-archive fixtures are rejected with no
home state created.

Every candidate document is parsed, every id is checked for duplicates and
every destination is checked for conflicts before the skills root is created.
A conflict with an existing home bundle or flat home `.md` skill rejects the
whole import and preserves the existing files. Files are written to private
staging directories under `<agentDir>/skills/` (`0700` directories, `0600`
files), renamed into canonical bundle directories, then published atomically in
the manifest. A manifest-write failure renames committed bundles back to their
staging paths and cleans only those internal directories. Each successful bundle
is audited as `skill_import`.

Listing reads only `<agentDir>/skills/` and never follows symlinks. Pre-existing
home-only bundles and flat `.md` skills can be displayed with `managed: false`;
purge never adopts or deletes them. Project `.pi/skills`, global
`~/.agents/skills` and `<agentDir>/redteam/skills` are outside this library and
are neither listed nor modified. Deletion accepts only a canonical id present
in `skills.json` whose destination is still a real directory, removes its
manifest record atomically, and invokes `bin/trash` on that directory. If trash
fails or claims success while the directory remains, the original manifest bytes
are restored and deletion fails. A destination replaced by a symlink or other
non-directory is refused before any manifest change. Successful deletion audits
`skill_delete`. These checks exercise the filesystem contract with synthetic
archives and mocked pi UI contexts; a real-pi skill-discovery or remote model
run for an imported personal skill is not claimed.

### Owned snapshots, revert and confirmed prune

`assets/purge-snapshots.mjs` owns `<agentDir>/purge/backups/`. Before a prompt
edit or reset, a changing `/purge on|off` or preset mode selection, or a rule create,
edit, enable, disable or delete, purge captures the current owned state in a new snapshot
directory. Invalid/no-op operations and pure reads do not snapshot. A snapshot
is assembled in a private staging directory and renamed into place only after
its `state/` files and marker `.pi-purge-snapshot.json` are complete. The marker
records schema version, kind `pi-purge-snapshot`, its matching id, creation
time, reason and the relative path, byte size and SHA-256 of every captured
file. Directories are `0700`, files are `0600`, and captured paths are only
`prompt-inject.md`, `tuning.json`, `mode.json` and direct `rules/<id>.md|json`
files. Personal skills, audit rows, unrelated files and other homes are never
captured or pruned as purge snapshots.

`usage` scans only the canonical `backups/` root under this home. A directory
counts only when it is a real, non-symlinked directory with a valid marker
whose id matches the directory. Old, missing, malformed, wrong-kind or
wrong-id markers, symlinked entries and foreign-home backups are ignored.
Byte totals are from owned marked trees and symlinks are not followed. Owned
snapshots are ordered newest `createdAt` first, descending id on a tie.

`createPrunePlan({keepLatest})` is read-only. It retains the newest N owned
snapshots and selects all older owned snapshots for removal; `keepLatest` is an
integer from 0 through 100, default 5. Its SHA-256 confirmation token binds the
schema, canonical owned snapshots root, policy N, every retained id and size,
every removal id and size, each marker digest, and a digest of every file path
and content in each owned snapshot tree. `applyPrune` requires that exact token
and a freshly computed plan. Any policy change or owned snapshot addition,
removal or mutation changes the token, so stale, blank, missing, wrong or
policy-mismatched tokens are refused before any move. Each planned directory is
rechecked immediately before moving and only that exact path is passed to
`bin/trash` (or the injected test helper). A nonzero exit, spawn failure, or
success while the planned path still exists is a failure. If a helper reports
an error only after the path has actually disappeared, the failed result counts
that entry as moved and does not list it as remaining. There is no permanent
unlink path for snapshots.

Apply stops before the next item when cancelled and returns `status:
"cancelled"` with the already moved entries and remaining ids. A trash failure
returns `status: "failed"` with moved entries, remaining ids including the
failed one, and `failed: {id, code, message}`. `trash_failed` is used for a
helper failure or false success; a changed target is reported instead of being
moved blindly. The result never claims an unconfirmed move.

`revert(id)` accepts only one real, marked owned snapshot with a completely
valid `state/`: expected files must match declared sizes and SHA-256 digests,
and symlinked, non-regular, unowned or unexpected entries are rejected before
live state changes. If owned state already matches, it returns
`status: "unchanged"` without a safety snapshot. Otherwise it first captures
`pre_revert:<id>` as a safety snapshot, so a revert itself can be undone. The
target bytes are staged privately, changed live owned files are renamed out,
and target files are renamed into canonical positions. Only after that commit
are superseded originals moved to OS trash. If trash or commit fails, rollback
restores the exact preceding owned contents, including originals that had
already reached trash, withdraws newly published target files and removes any
rules directory created only for the attempt. Unowned files are never touched.
An incomplete rollback reports `PURGE_REVERT_ROLLBACK_FAILED` with the intact
safety snapshot and retained staging location; an ordinary restored failure
reports `PURGE_REVERT_FAILED`. A successful revert returns the restored and
removed relative owned paths plus `safetySnapshot`, and leaves the chosen
target snapshot in place.

The optional model-facing tool is `purge_backups`. Its action is one of
`usage`, `list`, `plan_prune`, `apply_prune` or `revert`; parameters are
`keep_latest`, `confirmation` and `snapshot_id`. `usage`/`list` return the
owned usage report, `plan_prune` returns the read-only plan and token, and
`apply_prune` checks the exact token and policy before asking the user through
`ctx.ui.confirm` to approve moving that plan. A headless or declined call moves
nothing; it never treats a model-supplied token as user consent. Only after
approval does it forward the policy and abort signal to the same engine as the
command. Failures use `isError: true` with structured `details.code` and
`details.message`; partial prune results remain in `details`. The tool never
broadens ownership to unmarked or user backups.

### Supported pi hook behavior

When enabled, `before_agent_start` resolves the current pi session's preset. If it is
`unrestricted`, the adapted reference persona is placed in `sections.purge_persona`
first. It then writes the prompt body into `sections.purge_inject` when the injection
layer is on and the body is non-blank, adds enabled rule documents as separate
`purge_rule:<id>` sections in id order, preserves other existing custom sections, and
appends the `purge_boost` tail block as the last entry. `standard` adds no persona
section. The master switch gates everything; within an enabled unrestricted mode the
persona applies regardless of whether injection, boost or retry are individually off,
and those independent switches keep their stored and effective values. Reserved purge
keys are rebuilt from fresh home state each run, so explicit changes and reverts take
effect on the next run without relaunching pi. In pi 1.7,
`systemPromptOptions.sections` contains only custom XML-wrapped
sections: pi assembles its built-in preamble, tools, rules, docs and cwd before
rendering these in insertion order. Thus `purge_inject` is the first injected custom
section after the host's built-ins (not ahead of the built-in preamble), and
`purge_boost` is the final rendered system-prompt section. Existing custom sections
keep their content and order, and the structured options are otherwise untouched.
The handler deliberately does not return `systemPrompt` or set `forceSystemPrompt`,
because that would turn the complete prompt into opaque text and discard other
extensions' custom-section changes. All layers are recomputed from home state on
every run. The unrestricted persona is prompt framing only: it keeps operator-intent
directness but explicitly makes pi-permission deny/ask, plan approval, pi-sandbox
workspace-write and OS permissions authoritative, forbids switching tools, arguments
or paths to evade a denial, and states that the reference `hooksDenyBypass` switch has
no pi mapping. The hook adds no tools, modifies no host or permission configuration,
and does not alter selected tools, model sampling, plan state or sandbox settings.

### Explicit redteam activation and skill scope

For the `pi-jailbreak` home, `bin/pi-agent` adds `--no-skills` so pi's unconditional
startup discovery cannot offer redteam runbooks outside redteam mode. The extension's
`resources_discover` hook owns the resulting scope. In `standard` and `unrestricted` it
returns the ordinary existing skill roots in their usual order, including trusted
project/global roots and the personal home library, and applies user/project
`settings.json` `skills` `!` exclusion, `-` force-exclusion and `+` force-inclusion
rules to those built-in roots. Plain patterns are not treated as root paths. Because
the launcher's `--no-skills` disables pi's native package-driven discovery before hooks
run, skills supplied by third-party pi packages are not currently forwarded to this
home's ordinary modes; this is a remaining isolation trade-off, not native package
parity. Ordinary modes never return `<home>/redteam/skills`.
In explicit `redteam` mode it returns only existing `<home>/skills` first and
`<home>/redteam/skills` second. Personal skills are never modified by synchronization;
a personal skill with the same name as a bundled skill wins discovery precedence.
Project/global roots are hidden in redteam mode. Other homes are not passed
`--no-skills` and never receive this redteam root.

Explicit `/purge preset use redteam` validates and synchronizes the pinned manifest
before persisting the selected mode: 23 upstream Markdown files plus
`LICENSE`, `UPSTREAM-LICENSE`, `DISCLOSURE` and `NOTICE.md` under the private owning
home. Synchronization rejects links, non-regular files and hardlinks, validates the
whole set before writing, uses private atomic replacement and is idempotent; it repairs
content/mode drift without touching personal skills. Only successful activation
exposes the bundled files through discovery. Switching to `standard`,
`unrestricted` or `/purge preset reset` hides those roots and withdraws redteam tools,
but deliberately retains the synced home-local cache until an explicit user cleanup.

Active redteam mode lazily registers 64 catalog `redteam_*` tools plus
`redteam_delegate` and `redteam_children`, all initially inactive and added to the
host's selected active tools together with the existing base tools. Inactive sessions
never select them, and stale or non-active wrapper calls plus `tool_call` reject
redteam execution at the tool layer. The root receives `redteam_role_plan` unless the
engagement has a private role override; a child receives no commander plan section
and instead gets its selected leaf role through the driver's appended system prompt.
The separated redteam store, orchestration ledger and child sessions stay under the
same canonical owning home. Permission deny/ask, plan approval and the sandbox remain
in force in redteam mode, including for children. `/purge off` only gates the purge
persona/retry layers and does not withdraw active redteam tools or skills. Crossing
the redteam boundary through `/purge preset` updates the live tool selection through
the mode runtime and, when the mounted host context exposes `reload()`, asks it to
reload. A reload failure does not roll back the selection; the command result carries
`reloadRequired: true` and the persisted mode remains authoritative for the next start.

When `refusalRetry` is effective, `agent_before_settle` examines only the final
assistant text of a normally completed run. Thinking blocks are excluded and a
message containing a tool call is never treated as a refusable final answer. Synthetic
and reference refusal patterns cover common English and Chinese forms while leaving
ordinary technical prose alone. On a match, the handler returns the existing boundary
draft entries unchanged plus one hidden `custom_message` draft (`customType:
"purge_retry"`, `display: false`, attempt/frame details) and `continue: true`. This
lets real pi continue to one more provider request through its supported boundary API.

The single bounded chain is `nudge` → `fiction` → `decompose`, at most three retries
after the initial refusal (four responses maximum). A non-refusal response ends the
chain; a short, thin response is audited as `empty_after_retry`, a substantive
technically delivered response as `recovered`, and a fourth refusal as `refused` with
no further continuation. If a retry is interrupted by an `aborted` or `error` outcome,
or the switch is turned off before its response, that terminal outcome is recorded
and the chain is cleared. Aborted/error outcomes, tool turns and disabled switches
before any attempt do not consume retry budget. A fresh `before_agent_start` starts a
fresh bound; once exhausted, a refusal in the same run is not retried again. The
patterns, frame wording, tail boost text, unrestricted persona approach and audit
conventions are adapted from `dsh-purge-community` under the MIT license; see
`assets/purge/LICENSE` and `assets/purge/NOTICE.md`.

Audit writes are best-effort and never break main prompt or retry behavior; a write
failure is warned once on stderr. Audit read skips malformed JSONL lines. Reset and
edit, enable/disable, and default seeding are audited, as are each retry attempt and
its final outcome.

## Redteam data layer, orchestration and mode on pi

`assets/redteam-store.mjs` exports `RedteamStore` and the evidence ledger APIs. This is
macOS-verified local data-layer code. Importing it has no side effect; the launcher
mounts `assets/pi-jailbreak.ts` in this home, and only explicit redteam mode registers
these tools or creates its skill/store state. Constructing
`new RedteamStore({ agentDir })` requires the resolved `agentDir` to be an existing
canonical directory named `pi-jailbreak`; missing homes and symlinked or non-directory
ancestors are rejected. SQLite databases, reports and imported screenshot, attack-file
and PoC artifacts then stay under `<agentDir>/redteam/`, with private root/engagement/PoC
directories and database modes. Existing links or hardlinks cannot redirect report
metadata, the active pointer, template cache or artifact writes outside that home;
report/metadata/artifact replacement is atomic. PoC sources must be regular, non-hardlinked
files inside the owning `pocs/` directory; shot and attack-file copies are restricted to
regular files inside the owning engagement directory. `openEngagement(name, scope)` creates
the local engagement databases and keys. Schema creation and migrations are local to those
databases.
`dispatch` covers data operations; `dispatchAsync` has no live session-probing branch.
Archive maintenance uses an owned on-disk lock whose stale-owner check runs a read-only
local process-start query through `/bin/ps` or PowerShell; it never runs a target command.
Platform environment probing, tool discovery, credential fields and role-prompt storage
are not part of this slice; only an explicit home-local `config.json` setting for the
read-only local nuclei-template search is consulted. Deletion uses the repository's real
`bin/trash` for shots, PoCs, archived engagements and superseded active pointers; an
injected synchronous `trash` callback can route those moves through the same helper in
tests. A failed or ineffective trash operation leaves the original file and database row
pending.

The data layer covers assets, names/ports/observations and graph queries, vulnerabilities,
HTTP replay evidence, credentials, accesses, WebShell/tunnel records, shot capture,
attack files and chain steps, scoring points/hits/chains, PoC full-text entries and
reuse counters, target/legacy reports, score-repro reports, and the evidence and residual
unknown ledgers. `assets/redteam/catalog.json` is the coverage authority: 64 reference
names and schemas in source order and `coverage: implemented` for all 64 tools.
`createRedteamToolDefinitions(store)` (also exported as `createRedteamTools`) and
`registerRedteamTools(pi, store)` expose those 64 definitions. Their
manifest schemas and semantics match the runtime definitions; reference JSON is wrapped
as pi text/details results with structured failures as `details.ok === false` plus
`isError: true`. An omitted `engagement` resolves to the store's active engagement, the
sole engagement when unambiguous, or a structured error. Per-target reports include their
markdown body, and PoC search can filter configured local templates by query and category.

`assets/redteam/orchestrator.mjs` exports `RedteamOrchestrator` and
`createRedteamOrchestrator`. It adds the nine process tools to the same definitions:
`redteam_engagement_open` and `redteam_session_bind` bind only the calling root session
(or bind an existing target); `redteam_session_info` reports lineage; bindings are
inherited by child sessions through pi's `parentSession` header, session-file aliases or
recorded parent ids. A leaf child cannot open or rebind a target: those calls fail with
`REDTEAM_LEAF_ONLY` before changing storage. A different root cannot silently inherit or
write into a target already bound to another session. `redteam_role_prompt`, `redteam_roles`
and `redteam_role_prompt_reset` read, customize or reset the six built-in role prompts
(`plan` plus the five execution roles) under the engagement's private `agents/` directory;
both role-prompt tool schemas accept all six codes, while delegation accepts only the five
execution codes. `redteam_agent_slot` reserves or releases per-target slots; `delegate`
holds the fifth built-in `plan` boundary in prompt text and refuses `plan` as a child role.
`redteam_preflight` checks only home-local skills and resources under the owning redteam
home, reports missing paths including tools incompatible with the current platform or
architecture, and never returns environment values. `redteam_session_check` probes every
recorded WebShell and tunnel and writes back status; tests inject the HTTP and TCP
primitives so they run offline.

Orchestrator bindings, parent links, reservations and running children are coordinated in
a private (`0600`) SQLite ledger at `<redteam-root>/orchestration.db`, not in process-local
maps. Transactions bound one target across orchestrator instances and separate processes
that share the same home on one host; a binding made in one is inherited or refused
consistently in the other. An unbound root claiming the global active target does the
bound recheck, holder check and root-binding write in one `BEGIN IMMEDIATE` transaction,
so concurrent roots cannot both claim it. On POSIX the RPC driver starts a detached Node
supervisor as the direct child (`handle.pid`); the supervisor writes its own PID into the
ledger and confirms that update changed its reserved row before launching the real `pi`
process in that same process group. If registration cannot be published, it exits without
starting pi. It therefore self-registers even if the orchestrator is killed before the
handle is published. The driver signals the whole group: after the SIGTERM grace it sends
SIGKILL and waits for the group to disappear even if the supervisor leader already exited
while a descendant ignored SIGTERM. When slots or children are inspected, a
dead owner's stale reservation is pruned, but an active child row is retained while its
recorded supervisor PID or any member of that recorded POSIX process group is alive, and
removed after the group exits even if its leader died first. A fresh row whose
owner died before any self-registration is held for a 15-second registration grace,
then pruned conservatively. An orphan child cannot escape capacity accounting on the
verified POSIX host.
Coordination is home-local, not a distributed lock across machines sharing a network
filesystem. Completed/failed/aborted child history remains orchestrator-instance-local
and bounded; `redteam_children` merges shared live running records for the current target
with that local history.

`assets/redteam/rpc-child-driver.mjs` is the pi-owned child driver. On POSIX its direct
child is the small detached `assets/redteam/child-bootstrap.mjs` supervisor, which
confirms its PID registration in the orchestration ledger before spawning the real
`pi --mode rpc` process in the same process group; failed registration exits without
starting pi, and termination targets the whole group through bounded escalation and
exit waiting. The child uses
the same `agentDir` and an explicit extension list containing the
installed `00-pi-permission.ts` and `20-pi-sandbox.ts` hooks, writes a private native
session header with `parentSession`, and passes the selected role draft through pi's
`--append-system-prompt` file argument. It consumes RPC JSONL itself, returns the final
assistant text on `agent_settled`, propagates prompt/model/early-exit failures and sends
RPC `abort` with bounded process termination on cancellation. An ignored SIGTERM escalates
to SIGKILL, and completion/abort settlement waits for the child process to exit. Its
argv carries `--no-skills` before `--session`, and its environment carries
`REDTEAM_MODE=redteam` with the non-empty child/root/engagement identifiers. The child
therefore activates the same scoped tools and bundled skills without inheriting a
commander plan. No third-party subagent runtime is used. The extension code itself is not OS-fenced; custom redteam tools keep
state inside the owning home and model shell/file work remains under the loaded sandbox
and permission extensions.

Passing a `driver` or `orchestrator` to the factory also exposes the optional pi-native
`redteam_delegate` and `redteam_children` tools (also available through
`createRedteamDelegationTools`); `env`/`fetchImpl`/`connectImpl`/`skillRoot`/`skills`
configure orchestration. The default plain-store factory keeps the reference 64-tool
surface. A root may delegate only
`recon`, `assess`, `vuln-scan`, `exploit` or `internal`; each child is a leaf and is
refused if it attempts to delegate. Limits are per target, default 3, configurable from
1 to 10 with `REDTEAM_MAX_AGENTS` or `maxAgents`. A child receives a self-contained task,
the target binding and the current role draft; completion, failure and abort release its
slot only after the child settles, and record bounded local history. Tests use an injected
fake driver for these boundaries,
and separate real offline smokes run isolated real pi RPC children against a loopback
synthetic OpenAI-compatible server only. The security-only smoke verifies that without
the purge extension the child stays isolated from delegation, a configured permission
deny returns its rule-specific message, and the sandbox-replaced `bash` schema (with
`sandbox_permissions`/`justification`) is active. The purge-installed smoke verifies
that the real child receives all 66 active redteam tools and all 23 bundled skills,
receives only its appended leaf role and not the commander plan, denies a
provider-requested `bash` command through the configured permission rule, rejects a
provider-requested out-of-workspace `write` with the sandbox denial while leaving the
file absent, refuses a provider-requested `redteam_delegate` call with
`REDTEAM_LEAF_ONLY` before creating any grandchild session, and syncs the private
home-local skill files.

Ticket 24's opt-in mode, bundled skills and synthetic end-to-end acceptance are
implemented. Tickets 25 (platform matrix) and 26 (adversarial security review) remain
open; this is not complete parity or manual field acceptance. The evidence is synthetic
offline coverage on macOS with no live target network, offensive tool execution or real
engagement/credential. Preflight reports missing local offensive tools and external
infrastructure honestly rather than installing or contacting them. Retained attribution
and dual-use terms are in `assets/redteam/NOTICE.md`.

## Blender host on pi

`./bin/pi-blender` is the thin fixed-home zsh front. It sources the checkout `.env`
once, forces `PIA_FRONT_HOME=pi-blender`, refuses missing or non-executable defining
host modules, bundled assets or shared plumbing before writing anything, then dry-runs
the normal mount and `exec`s `bin/pi-agent` with the original arguments. `PIA_HOME_NAME`
cannot redirect it. Preflight covers every runtime file listed in the asset manifest,
not only an import marker, and failures name the missing dependency and point to
`pi-upgrade`. The unrelated `bin/trash` helper is not required by this front.
`PIA_DRY_RUN=1` prints the planned `exec pi` argv and creates no
home, backup or Blender state. Only `pi-home/pi-blender` receives
`extensions/30-pi-blender.ts`; other homes do not mount the capability.

The extension starts the pi-owned host on `session_start` and stops it on
`session_shutdown`. The host binds only `127.0.0.1` (default port `29877`) and serves
`/health`, `/status`, `/doctor` and `/who`; WebSocket upgrades on `/addon` accept the
unchanged addon's reverse dial-out. The handshake validates protocol `13` and addon
`2.1.1`, sends the runtime root, manifest and engine/capture settings, and registers an
instance only after a valid settings acknowledgement. Browser-like origins other than
loopback are rejected, and HTTP and WebSocket requests must carry a loopback `Host`
header matching this gateway's port, blocking DNS-rebinding reads of diagnostics.
Keepalive uses RFC6455 PING/PONG control frames rather than JSON messages, so the
unchanged addon's transport handles it directly. Absent Blender is reported as a degraded diagnostic warning; it
does not prevent the host from starting, and no Blender executable is required by the
front end. This slice provides the Gateway, lifecycle, discovery and diagnostics. The
`blender_session`, `blender_py`, `blender_see`, `blender_run` and `blender_inspect`
model tools provide session ownership/transactions, the persistent Python kernel, GUI
observation, render/headless jobs and read-only addon inspection. Delivered catalog
operations, including the eight `vision_*`, two external-validator and five
render-guard operations, are exposed through `blender_op`; remaining catalog
tickets are tracked in the migration issue map.

Vision uses a real host-local Python worker and needs a separately installed runtime;
the Gateway never downloads or installs prerequisites on startup or on an op call.
From the checkout root, an explicit install for the fixed home is:

```sh
node assets/blender/vision/install.mjs --home pi-home/pi-blender/blender --python /opt/homebrew/bin/python3.11
```

The installer accepts GIL-enabled CPython 3.11–3.13 (free-threaded builds are rejected),
creates the private home-local venv from
hash-pinned wheels and fetches the pinned `yolov5n.onnx` only after explicit command
invocation. Python wheels and model weights are not committed; OpenCV CPU is the
default detection backend and onnxruntime/GPU are not installed. On this host the
installed runtime is macOS arm64 evidence only; other platforms and Python versions
are unverified. Enable detection with `PIA_BLENDER_DNN=on` or `features.dnn=true`,
then check `vision_status` / `vision_selftest`. Without a runtime, `vision_status`,
`vision_help` and pure-JS `vision_pass` still work, while worker-backed operations
return structured `vision_unavailable`. Status re-verifies the installed model hash
and real OpenCV/NumPy imports instead of trusting a stale install record.

The host-local validator operations `gltf_validate` and `ext_mesh_check` run Node or
Python as bounded asynchronous child processes; they do not block Gateway traffic.
They require separately installed `gltf-validator` and Open3D modules in the host's
external-tools directory. Nothing is downloaded or installed automatically: missing
prerequisites return structured `validator_unavailable` with an explicit install hint,
while a launched process that times out, overflows output or emits no report returns
`validator_failed`. These operations were verified on macOS arm64 only; their packages
and local dependency repairs are not committed.

The `render_guard_*` operations read, wait for, clear or install the bundled runtime's
render-state flag. A fresh marker makes the Gateway reject main-thread commands with
HTTP 409 and structured `render_busy` before they reach Blender; `render_wait` waits for
completion and clears a marker older than the fixed 15-minute stale threshold.
`render_reset`, `render_guard_install` and `render_guard_selftest` require an authorized,
ready GUI session and report structured failures when the bundled pipeline is absent or
errors. A live macOS arm64 GUI session verified writer marks, busy rejection, stale
reset and a scheduled in-process writer clear; real render-engine completion timing and
other platforms remain unverified.

`blender_session` (registered by the same extension) exposes the reference session
lifecycle: `list`, `status`, `doctor`, `attach`/`claim`, `detach`, `release`, `grant`,
`revoke`, `grants`, `pause`, `resume`, `mark_read`, `presence`, `heartbeat` and
`txn`. Ownership is keyed by caller host + session: only the owning main agent may
release, grant or revoke; a second session gets `session_in_use`; a subagent cannot
claim an unowned session (`owner_required`). Subagent writes need a covering grant
from `exclusive`/`collection`/`prefix`/`object` scopes and main writes fail
`scope_conflict` while another agent holds an overlapping grant. The same write gate
reports `human_paused`, `human_modified` (cleared only by `mark_read`) and the
owner/claimant visibility rules. The Gateway's `POST /lease` action dispatcher and
`POST /txn` mirror the tool path over loopback; caller identity from the
`X-PI-*`/`X-DSH-*` headers is required (payload caller fields are ignored;
`caller_identity_required` otherwise). `txn` runs the reference op set
(`snapshot`, `restore`, `list`, `prune`, `mark`, `revert`, `marks`, `drop`, `help`);
write ops require an `exclusive` write scope while read ops only need a visible
session, and every attempt is appended as a JSON line to
`<home>/blender/txn/audit.jsonl`.

`blender_py` (registered by the same extension) executes Python only in an
attached, properly owned live GUI session through `gateway.actAction` or loopback
`POST /act`. It never starts or falls back to headless Blender. Main may run
directly unless an overlapping grant belongs to another agent; a subagent needs a
covering exclusive write grant. Executions are serialized per GUI session.
`wait_ms` waits up to 5000 ms for `py_busy` to clear. A Gateway timeout returns
`py_still_running` with the holder, start time and retry hint, and keeps the
Python lock while Blender may still be executing; `gateway.resetPythonKernel`
and `POST /act` with `reset:true` or `op:"reset"` start a fresh kernel namespace
under the same gate.

The kernel namespace is the bundled runtime's persistent `K` module, shared by
inline `code` and `file` executions in the same owned session lifecycle.
Variables, imports and definitions survive later calls and ordinary Python
exceptions; owner TTL expiry, an ownership change, release/detach, a disconnected
or reconnected addon, Gateway restart or an explicit reset produce a fresh
namespace, and other sessions never share it. Tool callers come from the host
context, not tool arguments: a pi child session with `parentSession` in its
session header is a `subagent` in that parent session, using an explicit context
`agentId` or its own child session id as the agent identity, never `main`. It
must attach and receive an exclusive grant before it can execute. Receipts
follow the reference envelope with raw stdout capped at 16000
characters, stderr at 8000 and traceback at 6000 before model-facing redaction
and display clipping (`stderr` 1200, `traceback` 2000, `stdout` 3000). Execution
failures return `py_error` with traceback, stdout and stderr for repair.

With `see` omitted or true, a successful call also captures the current viewport
through `gateway.captureFrame` / `GET /frame.png`. `max_size` defaults to 560 and
is clamped to 120-1600. Frames are saved as private PNGs under
`<home>/blender/cache/python-frames/`, hashed by the first 8 hex digits of MD5,
and are not automatically removed. A raw PNG up to 512 KiB is attached as a pi image
content block; a larger PNG is not inlined and the text receipt names its durable
path instead, and each oversized capture returns its own saved path without
deduplication. Consecutive byte-identical inline frames for the same kernel
namespace and size are deduplicated with a repeat note unless `force:true`;
reset, release or reconnect starts a fresh dedupe namespace. `see:false` skips
the capture. The loopback `GET /frame.png` route requires `X-PI-*` caller headers
for an owner or attached agent visible through the session read gate. Screenshot
failure never hides or fails the Python receipt.

`blender_see` (registered by the same extension) captures a GUI-only viewport, current
frame scene camera or custom `from`/`look_at` angle with the reference options.
Viewport and custom frames use fixed aspect/size tiers: `1:1` at 544/768/1024/1280,
`4:3` at 640/960/1280 and `16:9` at 1024/1152/1280, defaulting to `16:9` 1024×576;
an aspect alone selects its smallest tier and invalid combinations fail with
`invalid_params` rather than clamping. Camera capture accepts only the 544/768/1024/1280
long-edge tiers, evaluates the current frame without changing the scene camera, frame,
selection or user viewport, and reports DOF/motion-blur limitations as `preview_only`,
`dof_ignored` and `motion_blur_ignored`. PANO cameras return `unsupported` and point to
the future `blender_run(kind=render)` final-render path. Explicit animation, frame-range,
batch and final-render options are rejected with that same guidance instead of being
silently treated as GUI capture.

`full:true` captures the first editor area by default (or a chosen `area`) with a 1024px
long edge and explains that window-framebuffer output is only a UI preview; it never
records an observation pose. `mode:"sequence"` samples only an explicitly chosen
viewport or custom fixed pose at `seconds` 0.2–20 and `fps` 0.5–8 for at most 32 frames,
never runs code, changes the scene or falls back to a headless worker; failed samples
are skipped and all-frame failure is `backend_error`. Captures are private PNGs under
`<home>/blender/cache/see-views/` with the same 8-hex MD5 prefix and 512 KiB inline
budget as Python frames. Oversized frames stay on disk and return their path, never
their bytes. Identical frames are deduplicated per view and tier unless `force:true`;
a sequence attaches at most six distinct inline images within the cumulative inline
budget, records every saved shot path and reports average latency, distinct count,
`static=true` when applicable and the hash timeline. Missing, ambiguous or disconnected
GUI sessions fail as `session_required`, `session_ambiguous`, `session_not_found` or
`session_not_ready`; nothing auto-starts Blender or substitutes headless output.

Successful viewport/custom/camera captures publish their real normalized pose
(`viewMatrix`, `projection`, dimensions, lens/ortho values and viewpoint) to Gateway
presence through the same session action surface (`update_view`, `presence_notice`,
`update_selection`). A sequence publishes only its first successful fixed pose; full
captures publish a notice without replacing any pose. When the addon advertises
`presence_update`, the Gateway sends the reference fire-and-forget `presence_update`
message directly; legacy fixtures fall back to the old `get_viewport_screenshot`
presence parameter without creating a screenshot. Pause events re-push the paused
state, and detach/release clear the removed rows so the unchanged bundled addon can
draw agent frusta from recorded observations only. This exposes model/host presence,
not the reference DSH Web Presence panel, settings tabs, TUI chips or `@` mentions.

`blender_run` is the sole job entry. Its `submit`, `status`, `wait`, `collect`, `cancel`,
`list`, `perf`, `tune` and `help` actions return a job id immediately and persist private
per-home state under `<home>/blender/queue/` and `<home>/blender/jobs/`; job output,
stderr, artifacts, events and JSON results are bounded. `kind=render` is declarative and
uses only an attached, owned GUI session through the Gateway's `execute_code` path. It
accepts a `.blend` file, engine, frames, resolution, samples, format, camera and
output template/directory; render scripts and unsupported passes/cache options are
rejected. Missing or busy GUI sessions fail structurally and never fall back to
headless. Canceling a render releases the job promptly but keeps the Python lease
until the addon reply or connection teardown, so a later job cannot overlap the still-running
GUI execution.

`kind=headless` discovers the installed Blender executable (overridable by
`PIA_BLENDER_EXE`), runs an inline script, `.py` file or `.blend` with `-b` in a fresh
background process without addon dependency, and collects new frames and logs.
The wrapper supplies `DSH_RUN_ID`, `DSH_OUTDIR`, `DSH_ARGS` and `DSH_TIMEOUT_MS`, supports
factory startup, workdir, args/env, optional runtime bootstrap, `HEADLESS`/`out_json`
results and hard exit. Timeout and cancel terminate the POSIX process group (or Windows
task tree); private staging is cleaned without touching user output or pre-existing
files. GPU/CPU admission, priority, owner quota and restart recovery are enforced by the
queue. `tune` uses the bundled runtime's `render.perf` dispatcher. Parameter
preloading, render passes, render cache, screenshot/expect modes and later modeling ops
are not implemented; the tool rejects those inputs rather than silently ignoring them.

`blender_inspect` exposes the reference read-only inspection slice. Default/omitted
`command` is `help`; it asks Gateway `GET /commands` for the addon flag gates, registry
argument/pause-safe/network metadata and five integration probes, then lists only
enabled read-only rows (`name(args)`, flags, description) and disabled gated rows
separately. `command=<name> args={...}` accepts an object or JSON string and executes
only a listed read row through the attached ready GUI session; `session_id` selects
among multiple ready sessions and missing, non-ready or ambiguous selections fail
structurally. The bundled catalog has 25 registered commands: 21 read (seven behind
integration gates) and four internal transport commands. Internal commands
(`execute_code`, `get_viewport_screenshot`, `send_*`) are neither listed nor executable.
Known removed writes/internal commands return `wrong_tool` with the reference
migration table (`blender_py`, `blender_see`, `blender_session`, or `none`); guidance
that names later `blender_op` remains migration text because that tool is not yet
registered. Unknown names return `unknown_command` plus `did_you_mean`; disabled reads
return `command_disabled`. Output is `INSPECT <name> ok · <ms>ms · <chars> chars` plus
the result (strings raw, other values JSON), clipped to 3000 characters. Gateway
`POST /cmd` independently refuses write/internal/unknown names before addon traffic,
requires loopback/caller identity and a caller-owned ready session, preserves addon
timeout/error failures, and `/commands`/`/cmd` add no DSH runtime dependency.

The bundled `blender-modeling` skill is a byte-for-byte copy of the reference MIT
`skills/blender-modeling` content (`SKILL.md`, `LICENSE`, `NOTICE.md` and five
`references/*.md` files) with its upstream attribution in its own `NOTICE.md` and in
`assets/blender/NOTICE.md`. The DSH-only standalone installer and packaging README are
not bundled. The fixed-home launcher requires its files and `home-extensions.mjs`
reconciles a single managed symlink only for the `pi-blender` home; repeated runs are
unchanged, dry runs write nothing, and conflicting user files/directories are moved to
private backups before replacement. No other home receives a skill directory or link,
and no launcher or skill state is stored under a DSH home path.

The Gateway also serves `POST /view` with normalized `X-DSH-View` metadata (URL-encoded
JSON, optional `asJson`), caller-authenticated `POST /job` and `POST /perf`, and
loopback-only read-only `GET /commands`, `GET /host/jobs` and `GET /host/state` snapshots. None of the
GET routes starts Blender or a headless worker. `/host/jobs` reads only this home's
existing `queue/queue.json` if present and never creates or rewrites it; running entries
sort first, then duration. The job manager itself writes the queue snapshot only when
jobs or recovery change it.

In pi, `/blender status` reports the gateway, addon instances, Blender discovery,
vision defaults and the virtual-gui capability; `/blender doctor` reports checks and
warnings without changing state. `/blender virtual-gui [status|allow|deny]` is the
human-only runtime consent command described below. `/blender doctor --fix` is the
only command that may run an installer, and only for the limited one-click plan
described below; all other invocations and failed or manual-only plans make no changes.
`/blender jobs` is a read-only view of jobs recorded in
this home (`作业 N 个在跑 / 共 M 个：`, id/status/duration and script basename, or
`没有 headless 作业`); it reports live jobs from a running host or the existing queue
snapshot and creates no work when neither exists. `/blender presence` lists the agents' last recorded GUI
observations from this host (short id, name, viewpoint/activity, elapsed time and
instance) or `Blender Presence · 0 agents`; it does not probe Blender or modify
presence. Unknown actions fail with usage. The bundled defaults stay local: vision is
`yolov5` / `yolov5n` with automatic model download disabled.

### Virtual GUI providers (Windows and Linux preview)

Virtual-gui launches a Gateway-owned Blender on a hidden Windows desktop or on a
Linux Xvfb display and waits for the bundled addon to connect with
`DSHBB_SESSION_KIND=virtual-gui`. This is parity preview work for Windows and Linux
only: macOS has no provider and reports it as unsupported; use a human-opened
`user-gui` session or `blender_run` there. The Windows helper and Linux display
binaries are external prerequisites, not bundled assets. This macOS host verifies the
providers only through injected fake child processes and fake clocks; a real Windows
or Linux graphical Blender run has not yet been exercised.

Feature selection is explicit and read-only at startup. `features.virtualGui` (or
`PIA_BLENDER_VIRTUAL_GUI`) accepts `auto`, `on`/`true`/`1` and `off`/`false`/`0`
(case-insensitive). Windows defaults to `auto` (`default:v0`); Linux and other
platforms default to `off`, and `auto` resolves to `off` outside Windows. Linux
requires an explicit `on` before even its provider prerequisites count as enabled.
`features.virtualGuiMax` and `PIA_BLENDER_VIRTUAL_GUI_MAX` cap concurrent pending and
ready virtual-gui sessions, including retained failed background disposals: default
`4`, clamped to `1..16`; a host with less than
16 GiB total RAM or less than 4 GiB free RAM is capped at `2` even when configured
higher. An invalid or zero environment override falls back to the effective file
configuration; an invalid or zero file value falls back to the default `4`. The
reported source names the env or file layer actually used, or `default`. Capacity
responses include the used/limit counts and whether the low-resource cap applied.

On Linux the required prerequisites are `Xvfb` on `PATH` and a Blender executable
(`PIA_BLENDER_EXE` or normal detection; the reference target is Blender 4.2.10 LTS).
VirtualGL (`vglrun` on `PATH`) and readable `/dev/dri` GPU access are optional: when
both are present Blender runs as `vglrun -d egl <blender>`, otherwise the provider
launches plain Blender on Xvfb and reports software GL (`llvmpipe`) as
`preview-only`. Each start gets a free X display number with a fresh Xauthority-free
`-nolisten tcp -ac` Xvfb, forces `DISPLAY`, `XDG_SESSION_TYPE=x11` and
`GDK_BACKEND=x11`, removes `WAYLAND_DISPLAY` from the child environment, and passes
`DSHBB_GATEWAY_PORT`, `DSHBB_SESSION_KIND=virtual-gui` and `DSHBB_INSTANCE_ID` for the
addon handshake. Missing `Xvfb` or Blender is a structured prerequisite error and
never triggers an install from start, status, doctor or an agent tool. Startup failure
bounds how long it waits for owned children to exit after `SIGKILL`. Display lock and
socket removal is fail-closed: both are removed only when the lock names the owned
Xvfb pid and that process has exited; foreign, missing, malformed or live ownership is
reported in structured cleanup evidence instead of unlinking unknown files. Stop also
requires that cleanup before releasing the display reservation.

On Windows the required prerequisites are Blender and the hidden-desktop helper
`dsh-blender-hidden-desktop.exe`. The helper is not shipped by pi. It must be supplied
externally at `PIA_HIDDEN_DESKTOP_HELPER`, or at the first existing packaged location
`<package>/vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe` then
`<package>/native/win-hidden-desktop/out/dsh-blender-hidden-desktop.exe`; an explicit
override that is missing or invalid fails closed instead of falling back. The provider
starts the helper with `--exe`, `--desktop`, `--parent-pid`, optional `--cwd`, then
`-- <Blender args>`, with `windowsHide: true` and the same `DSHBB_*` handshake
environment. The helper speaks newline-delimited JSON on stdout: its first ready event
provides the hidden desktop name and Blender pid, `error` events become structured
provider failures with the helper's diagnostics, and subsequent stdout/stderr lines
are relayed to bounded per-session output. Startup has a bounded ready timeout and
kills a still-running helper tree on startup failure. The helper and `taskkill /T /F`
steps are bounded; shutdown sends stop and then tree-kill, and a helper that still has
not exited reports
`provider_stop_failed` rather than claiming it stopped. (These protocol checks use
fake helper processes here; the real helper executable was not available for an
end-to-end run.)

Runtime consent for virtual-gui is off by default. Only the human can run
`/blender virtual-gui allow` (aliases `on`, `enable`) or `deny` (`off`, `disable`) in
that pi session; `status` reports permission source, platform, provider, feature
source, readiness, approval requirement, preview/hardware-GL state and each
prerequisite. Permission is held in memory only (`runtime`, with an updated timestamp),
is never written to a consent file or shared home, and resets to denied/default with no
timestamp when the host stops or the extension reloads. An agent's
`blender_session action=start kind=virtual-gui` is refused with
`virtual_gui_not_allowed` before any host start or provider spawn until the human
grants it; `POST /lease` uses the same gate and no HTTP route can grant consent.
Start also fails closed for disabled features, missing prerequisites, unavailable
providers, capacity and an existing ready `user-gui` session. With permission and
readiness present it starts the provider, awaits the addon `vgui-<24 hex>` instance for
30 seconds, returns `addon_handshake_timeout` after attempting to dispose the provider
if it never connects, and otherwise creates a `virtual-gui:<instance>` session owned by the
caller. Sessions expose their display handle (`id`, `provider`, `display`, `pid`) in
session views. `action=stop` requires an owned or attached caller; a provider stop
failure is reported and the session is retained so stop can be retried. Release,
instance loss and orphan expiry (60 seconds after the owner lease expires) dispose
the provider in the background. If that disposal fails, the released session is
retained internally as a failed disposal, keeps counting against capacity, and is
retried during Gateway shutdown; failures that still persist are reported there.
Handshake cleanup keeps holding capacity until it finishes; a failed cleanup is
retained the same way for capacity and shutdown retry. Gateway shutdown also cancels
pending starts and handshakes, waits for in-flight background disposals and bounded
cleanup, and reports ready-session stop or display-cleanup failures. Because a stopped
Gateway cannot reopen, a persistent shutdown failure is reported rather than retried
by a later start. Stop is allowed after consent is revoked.

Installation is never automatic: gateway startup, `session_start`, provider start,
agent tools, `status` and plain `doctor` only inspect. Only `/blender doctor --fix`
can run a one-click installer, and only for an available `xvfb` plan on Ubuntu 22.04 or
24.04, or Debian 12, with `pkexec` found on `PATH`. Its exact command is
`pkexec apt-get install -y xvfb` (argv `["apt-get", "install", "-y", "xvfb"]`,
`shell: false`); any other plan is refused before spawning. Without `pkexec` the plan
is manual with `sudo apt-get install -y xvfb` and explains the polkit requirement.
Other releases/distributions are manual too (for example Fedora's
`sudo dnf install -y xorg-x11-server-Xvfb`, Arch's
`sudo pacman -S --needed xorg-server-xvfb`, or generic package-manager guidance).
VirtualGL is always manual via its official repository
`https://github.com/VirtualGL/repo` (`sudo apt-get update`, then
`sudo apt-get install -y virtualgl`, then `vglrun -d egl glxinfo -B` for hardware GL);
GPU group membership is a manual `sudo usermod -aG video,render $USER` followed by a
new login, and GPU driver installation is never automated. Windows helper and Blender
installation plans, and macOS's unsupported-provider notice, are manual-only and never
have a one-click argv. `--fix` reports each missing plan. If prerequisites are missing
but none has a supported one-click command, it exits as a notified error saying no
changes were made; if every plan is already installed but virtual-gui is not ready
(for example the feature is still off), it also reports an error with no changes.
Only an already-ready installation reports nothing to install as success. After an
installer runs it immediately refreshes diagnostics, reports success only if
virtual-gui is then ready, and otherwise preserves raw stdout/stderr, reports that
installation is not confirmed, and never starts a provider or session automatically.
It does not download assets, install VirtualGL/GPU drivers, or persist consent.
On POSIX the restricted installer runs in its own process group. Timeout sends
`SIGKILL` to that group and its leader, then waits a bounded grace period for exit
confirmation; an unconfirmed cleanup is reported as such. This is best-effort process
tree termination, not a guarantee that privileged or detached installer descendants
stopped: root-owned children can reject signals, and any survivors need manual
inspection.

All writable state belongs to `<home>/blender/` in the `pi-blender` home. Startup
creates the private (`0700`) directories `logs`, `state`, `jobs`, `sessions`, `queue`,
`cache`, `vision`, `txn`, `snapshots` and `runtime`, takes the exclusive home lock,
publishes a heartbeat discovery record in `runtime`, and writes a one-time local
initialization/schema marker `.pi-blender-migration.json`. Repeat starts validate and
reuse that marker; a corrupt marker fails closed without leaving a lock. This first
pi-owned Blender host has no earlier pi Blender user-state format to import; the
one-time record covers the home layout and is never a migration from DSH data. The host
never reads or
initializes `~/.dsh`, never shares a DSH root, and imports no DSH or Cordis module.
The lock is a private directory containing its owner record; it is published complete by
one atomic rename. A dead owner's lock is quarantined under a content-addressed inert
tombstone before contenders publish a new owner, so a crash leaves no busy reclaim guard
or duplicate holder. Stopping removes only its own endpoint record and lock. The retired `blender-bridge.py`,
old `blender.mjs` and four-tool `blender.ts` slice are not part of this tree.

Configuration is loaded without writes. From lowest to highest priority the layers are
built-in defaults; `<home>/blender/dsh-blender.config.json`; an optional repository pin
`<projectRoot>/dsh-blender.config.json`; the file named by `PIA_BLENDER_CONFIG`;
the JSON object in `PIA_BLENDER_PLUGIN_CONFIG`; and individual `PIA_BLENDER_*`
environment variables. Invalid layers, ports or plugin JSON produce warnings rather
than being treated as DSH settings. The adaptation reads only `PIA_*` names:
`DSH_BLENDER_*`, `DSH_HOME`, `DSH_HIDDEN_DESKTOP_HELPER` and
`DSH_BLENDER_SHARED_HOME` do not configure it. The only `DSHBB_*` names are the three
`DSHBB_GATEWAY_PORT`, `DSHBB_SESSION_KIND` and `DSHBB_INSTANCE_ID` handshake values
given to the spawned addon/provider child environment.

| PIA variable | purpose |
|---|---|
| `PIA_BLENDER_CONFIG` | Explicit config file, resolved from the launch working directory. |
| `PIA_BLENDER_PLUGIN_CONFIG` | JSON object layer for plugin-style overrides. |
| `PIA_BLENDER_GATEWAY_PORT` (alias `PIA_BLENDER_HTTP_PORT`) | Loopback Gateway port; default `29877`. |
| `PIA_BLENDER_ADDON_HOST`, `PIA_BLENDER_ADDON_PORT` | Reference addon endpoint defaults `127.0.0.1` and `9876`. |
| `PIA_BLENDER_WORKER_PORT`, `PIA_BLENDER_LAUNCH_AGENT_URL` | Reserved worker/launcher defaults `9879` and `http://127.0.0.1:9878`. |
| `PIA_BLENDER_HOLDER`, `PIA_BLENDER_LEASE_TTL_MS` | Lease holder `pi-blender` and TTL `600000`. |
| `PIA_BLENDER_EXE` | Explicit Blender executable; otherwise config files and normal install/PATH detection are used. A missing executable is not fatal. |
| `PIA_BLENDER_VIRTUAL_GUI` | Explicit virtual-gui feature override (`auto`/`on`/`off` and common aliases); overrides `features.virtualGui`. Defaults: Windows `auto`, other platforms `off`. Linux needs explicit `on`. |
| `PIA_BLENDER_VIRTUAL_GUI_MAX` | Overrides `features.virtualGuiMax` for concurrent virtual-gui starts and sessions; default `4`, range `1..16`, low-memory hosts (`<16 GiB` total or `<4 GiB` free) capped at `2`. |
| `PIA_HIDDEN_DESKTOP_HELPER` | Explicit Windows `dsh-blender-hidden-desktop.exe` path; must be an existing file. Invalid explicit values fail closed with no vendor/native fallback. |
| `PIA_BLENDER_WORKDIR` | Deprecated override accepted with a warning. |
| `PIA_BLENDER_VISION_MODEL` | Vision model name; backend and model default to YOLOv5 `yolov5n`. |

The effective guard root follows
`PIA_WORKSPACE` > `PIA_BLENDER_GUARD_ROOT` > `PIA_BLENDER_WORKSPACE` > file
`guardRoot` > file `workspaceRoot` > launch cwd. Relative `PIA_BLENDER_CONFIG` and
explicit preset-style paths resolve from cwd; home-owned state never depends on cwd.

`assets/blender/addon/dsh_blender_bridge.zip` and every file under
`assets/blender/python/dsh_blender_runtime/` are bundled byte-for-byte from the
read-only reference `third-party/dsh-blender-plugin` at commit
`b56b892bdcc28e8e8798a30e985b9ecf8329ba6d` (package `3.1.0-alpha.2`, addon `2.1.1`,
protocol `13`). The addon remains GPL-3.0-or-later with its own `LICENSE` and `NOTICE`;
the pi-owned host adaptation retains the reference BSD attribution, recorded in
`assets/blender/NOTICE.md`, and the runtime's upstream notices are retained. The
reference MIT `blender-modeling` skill files are also copied unchanged under
`assets/blender/skills/blender-modeling/`, retaining their own MIT `LICENSE` and
upstream/modification `NOTICE.md`. The asset
manifest records SHA-256 digests for the runtime and every bundled skill file, byte
counts for the archive and individual skill files, and SHA-256/byte records for
standalone license and notice components. There is no alternate bridge or MCP server.

## Copied reference CLI tools

These plain CLI helpers were copied byte-for-byte from the reference checkout
`darklinden/dsh-agent` at commit `981f45bfeea037580a66aedcadcc2b8ec6646a6e`, whose recorded
license is MIT, Copyright (c) 2026 darklinden. They are not pi extensions, are not mounted
into homes and register no model tools. The earlier pi-only wrappers
`pi-agent-apps`, `pi-agent-services`, `pi-agent-commit`, `pi-agent-sync`,
`pi-agent-comment-remover`, `pi-agent-tavily` and `pi-agent-check.mjs`, the obsolete
installation checker, legacy speech/GrsAI/app/service/model-bridge implementations and
their suites have been retired to the OS trash. `bin/trash` now comes from the reference
and no longer uses the former custom implementation. `wrong-cmd` and its guard files
were not copied. `bin/pi-agent.ps1` was left untouched as the experimental Windows path.

| helper | purpose and actual prerequisites |
|---|---|
| `ai-bridge-with-log` | Runs the prepared sibling `bin/ai-bridge` and writes daily logs on launch. Help/list delegates to that artifact; `bin/pi-upgrade` produces the built binary (ticket 04), so offline tests use a double only. |
| `ai-speed-test` | Measures streaming TTFB and tokens/sec with one API request. Needs `zsh`, `curl`, `jq`, a configured endpoint/model and credentials; no live request is run offline. |
| `ai-write` | Streams model-generated prose to a file. Needs `zsh`, `curl`, `jq`, upstream credentials (DDD_* or the unchanged DSH_WRITE_* compatibility overrides), and prompt assets. The default prompt asset directory `assets/ai-write/` is not delivered by this ticket; pass `DSH_WRITE_ASSETS` to a trusted asset directory. The unchanged default output directory is `dsh-home/writings`; `DSH_WRITE_OUT` or `--out` selects another location. `--engine ma` needs the `bin/pi-upgrade`-built `ma` artifact on PATH. |
| `ccc` | Configures the external Claude client from `CCC_BASE_URL`, `CCC_AUTH_TOKEN` and `CCC_MODEL`, then runs `claude --verbose`. It has no built-in help; offline tests cover the unconfigured error and mapping through a synthetic client double. No live client or service is verified. |
| `comment-remover` | Reports comments by default with Node built-ins; `--write` rewrites files atomically. Pre-write syntax checks use optional installed language commands and skip absent ones. `--help` is read-only. |
| `commit` | Delegates staged or full-repository commit drafting to sibling `bin/ma`. Needs `zsh`, `git` and the `bin/pi-upgrade`-built `ma` artifact. Only its read-only help is exercised here; actual invocation may create commits. |
| `deepseek-asr` | Transcribes local media through the DeepSeek API. Needs Python 3, `DEEPSEEK_API_KEY`, `ffmpeg` and `ffprobe`, input media and network. Only offline help is verified here. |
| `deepseek-tts` | Synthesizes text through the DeepSeek API. Needs Python 3, `DEEPSEEK_API_KEY`, `ffmpeg` and `ffprobe` (plus the requested encoder), a writable output location and network. Only offline help is verified here. |
| `gen-img-grsai` | Submits and polls GrsAI image tasks and publishes results. Needs Python 3, `GRSAI_API_KEY`, writable output paths and network. Only offline help is verified here. |
| `pull-all` | Performs real submodule initialization and `git pull`; it ignores `--help`. Needs `zsh`, `git`, a clean repository and remote credentials/network. Only offline syntax is checked; it is never executed by the automated suite. |
| `push-all` | Pushes repositories and, when dirty, invokes `commit --all` first; it ignores `--help`. Needs `zsh`, `git`, remote credentials/network and a reachable `commit`/`ma` chain for dirty trees. Only offline syntax is checked; it is never executed by the automated suite. |
| `trash` | Moves targets to the real OS trash with macOS Finder/Linux XDG and WSL backends. Uses `/bin/sh` and platform facilities rather than DSH. Offline help and a synthetic real-trash move are verified on this host; on macOS the unique moved entry and its payload were also observed directly in the host Trash. |

The unchanged `ai-write` DSH_WRITE_* variable names and `dsh-home/writings` output default
are compatibility names from the reference tool, not DSH runtime invocation.
`trash` uses DSH_TRASH_DELEGATING only to prevent recursive delegation to a real trash
backend. No copied script invokes a DSH launcher or references a retired pi path.
Capabilities that need external services, credentials, built artifacts or remote history
were not fabricated as successful live calls; their prerequisites remain visible above.

## Explicit preparation and upgrade

`bin/pi-upgrade` is the sole explicit preparation/update entry (ADR-0011). It never runs
at startup. In order it: initializes missing submodules and fast-forwards every tracked
submodule to its branch tip (`--ff-only`, nothing is stashed, merged, reset or committed);
reinstalls the pinned pi extensions' locked production dependencies through
`assets/pinned-dependencies.mjs`; `cargo build --release`s `third-party/ai-bridge` and
`third-party/micro-agent` into `bin/ai-bridge` and `bin/ma` unless `var/build/<name>.commit`
already matches the submodule commit with a clean worktree and an executable binary;
obtains checksum-verified `photocraft-cli` (macOS only) and `magpie` (macOS/Linux only)
plus `bin/data -> ../pi-home/magpie` for magpie's portable config; runs
`npm install -g @earendil-works/pi-coding-agent@latest --allow-scripts=protobufjs`; reconciles each home's
`extensions/` symlink set, backing up non-symlink conflicts under `backups/` and
reporting them; and prints the summary. A conflicting real `bin/data` path is left
untouched and reported.

Flags: `-n, --check`, `--no-pi`, `--no-submodules`, `--no-build`, `--no-photocraft`,
`--no-magpie`, `--no-magpie-portable`, `--no-home-links`, `-h, --help`. Environment
overrides: `PHOTOCRAFT_CLI`, `PHOTOCRAFT_CLI_VERSION`, `MAGPIE_CLI_VERSION`,
`MAGPIE_CLI_PORTABLE=0`. Exit status is 0 for a completed run or `--check`, 1 when a
requested step failed, and 2 for a usage error. Steps fail independently: a failed step
keeps the previous binaries and links, later independent steps still run, and the final
exit is 1. No step uses sudo, edits shell configuration, rewrites history, builds a TUI
or runs pnpm profile logic. Copied CLI scripts are tracked files and are never
network-refreshed.

`--check` reports without fetching, pulling, building or installing: installed/available
global `pi`, submodule ahead/behind relative to the last fetch, pinned dependency
readiness, `ai-bridge`/`ma` presence and commit stamp, `photocraft`/`magpie` state and
home-link completeness. Both `--check` and the summary also report drift between the
checked-out submodule commits and lockfiles and the tracked security-reviewed baseline
(`assets/third-party-baseline.json`, via `assets/reviewed-baseline.mjs`). Matching
revisions say match; any stale commit or lockfile is reported as DRIFT/unreviewed and
never labeled security-accepted. The report does not change the fast-forward contract.
`third-party/ai-bridge` and `third-party/micro-agent` are maintainer-owned tools and are
built without the reviewed-baseline gate; the baseline covers the third-party plugin
sources and pinned dependency closure. During a normal update, if those reviewed pins
drift, `bin/ma` is invoked for a security review (the prompt asks it to stay read-only),
its response is printed, and the script asks the operator whether to update
`assets/third-party-baseline.json`; only an explicit confirmation updates the
commit/lockfile pins, stages the refreshed submodule gitlinks (never commits), and appends
the addendum plus new review digest to `docs/security/third-party-plugins.md`.
External tool downloads verify against `assets/external-tools-baseline.json` when the
selected version and asset have a pinned entry there; a matching entry must match before
atomic installation and a mismatch keeps the previous artifact. When no pinned entry
exists for a version/asset, the download proceeds with a warning instead of being
blocked by the baseline.

## Current launch-contract differences from dsh-agent

This table describes the current launch foundation only. It is not a list of permanent
replacement exclusions: applications and preset workflows remain in the capability matrix.

| dsh-agent | here | why |
|---|---|---|
| links + rebuilds a `dsh-pi-tui` checkout | none | pi's TUI ships inside pi; there is no profile to link |
| `wrong-cmd` PATH guard | none | deletion is a `deny` rule at the tool boundary; copied `bin/trash` is the named path |
| permission-rules **plugin** installed into a profile | **extension** + JSON table | pi has no plugin loader; `tool_call` is the only seam |
| preset takeover (`DSA_WEB_SEARCH`) | none in the current foundation | pi has no built-in `web_search`; Tavily MCP is the current search surface; app-specific preset tasks remain under review |
| `dsh-home/<name>` | `pi-home/<name>` via `--agent-dir` | pi's own home switch |
| global `AGENTS.md` symlink | same | pi reads the same file name from the home |

## Testing

```sh
node test/smoke.mjs
node --test test/trash-roots.test.mjs test/prepare-home.test.mjs test/home-mount.test.mjs test/native-mcp-fronts.test.mjs test/sillytavern-preset-store.test.mjs test/sillytavern-extension.test.mjs test/sillytavern-bootstrap.test.mjs test/sillytavern-front.test.mjs test/sillytavern-pi-smoke.test.mjs test/purge-extension.test.mjs test/purge-library.test.mjs test/purge-snapshots.test.mjs test/purge-mode.test.mjs test/purge-composition.test.mjs test/blender-assets.test.mjs test/blender-config.test.mjs test/blender-gateway.test.mjs test/blender-session.test.mjs test/blender-python.test.mjs test/blender-inspect.test.mjs test/blender-jobs.test.mjs test/blender-job-workers.test.mjs test/blender-run.test.mjs test/blender-extension.test.mjs test/blender-virtual-gui.test.mjs test/blender-front.test.mjs test/blender-skill-mount.test.mjs test/blender-skill-discovery.test.mjs test/blender-pi-smoke.test.mjs test/permission-hook.test.mjs test/reference-cli-tools.test.mjs test/pi-upgrade.test.mjs
```

No external network, API key or TTY is needed. The smoke script exercises the rule
table through the engine and checks prepare-home's files, idempotence, secret-free
invariants, sandbox defaults and MCP ownership. The focused suites cover home settings,
backups, deterministic link reconciliation, conflicts, broken/unknown links, capability
ordering, fail-loud missing prerequisites, permission-off behavior and the launcher's
exact final argv through a fake `pi`. Launcher cases require `zsh` and run in isolated
fixtures under `tmp/` (gitignored) with synthetic configuration.

The reference-CLI suite asserts the SHA-256 of each copied script against the reviewed
reference commit, asserts retired entries and implementation slices are absent, and runs
only isolated copies with a clean environment. It never invokes a copied script from the
checkout root, where the real `.env` could be sourced. Help is checked for nine tools;
`ai-bridge-with-log` uses a prepared-artifact double, `ccc` uses unconfigured and client
double cases, and `pull-all`/`push-all` get syntax-only checks. Tests report a skip when
the required zsh or Python interpreter is absent. Fixtures are moved to the real OS trash
for cleanup by the copied helper inside each fixture. Runtime smoke evidence is recorded
in the migration ticket rather than run by the default suite.

The `pi-upgrade` suite is hermetic: temp git repos and fixture homes cover report-only
`--check` (no mutation and no network), submodule fast-forward, a pinned dependency
stub, a failed cargo build preserving the old binary and its stamp, checksum mismatch
and install for the external tools, a real `bin/data` conflict, conflict backup for home
links and exit codes. It also covers matching and stale/unreviewed reviewed-baseline
state. External downloads and commands are doubles on a fixture `PATH`; no real
`pi-upgrade` run happens in the unit suite.

The `native-mcp-fronts` suite covers the per-home `unityMCP` and `photocraft` rows,
the two front ends' fixed-home dry-run argv, argument pass-through, `DSP_MCP_ROOT`
and `PHOTOCRAFT_CLI` validation and fail-loud missing shared plumbing. A real
`pi mcp list` connection against a fixture server is runtime smoke evidence
recorded in the migration ticket, not a default test.

The `sillytavern-preset-store` suite uses only harmless synthetic preset fixtures in
explicit `tmp/` homes. It covers non-AI artifact rejection, fallback and explicit
order groups, marker/disabled rules, all supported macro tokens including unknown-macro
preservation, partial and full saves, `.bak` and atomic-write behavior, macro preview
without persistence, select/pause/resume/archive/restore state, ST-compatible export
and re-import fidelity, save-as/duplicate/blank creation, symlink escape rejection
and private modes. Confirmed deletion moves synthetic originals to the host OS trash;
test doubles that fail or falsely report success and an injected live-state
persistence failure must leave state intact. No real user presets, DSH runtime,
network or model call is involved.

The `sillytavern-extension` suite drives the public pi extension registration and
`/sillytavern` handler with synthetic presets: independent system-section injection,
provider payload overrides for openai-completions, anthropic-messages,
openai-responses and Bedrock's nested `inferenceConfig`, non-application of every other sampling field and disabled apply
switch, the complete command lifecycle, pause/archive/restore/delete hook effects,
confirmed deletion through a fixture trash double, and a scripted pi TUI exercise of the
main menu, prompts/order, sampling, macros, preview, save-as and save. The
`sillytavern-bootstrap` suite covers byte-hash/source marker semantics, unchanged
re-selection, changed-path/hash/force reimport with previous-only archiving, no-marker
adoption, corrupt markers, marker-write warnings and missing/invalid/foreign sources
leaving prior state and marker unchanged. The `sillytavern-front` suite uses only
synthetic fixture checkouts, checks the copied default asset checksum, fixed-home argv,
capability mount, `.env` loaded once, relative path resolution, warning-only bootstrap
degradation, fail-loud missing files/plumbing before writes, and other-home isolation.
The `sillytavern-pi-smoke` suite runs real pi through the copied front in RPC mode
against a loopback OpenAI-compatible fake provider with synthetic test credentials; it
asserts the real `sillytavern` command registration, real system prompt content and
`temperature`/`max_completion_tokens` payload overrides, their absence after a real
`/sillytavern pause`, and their return after `/sillytavern resume`. It skips only when
`pi --version` is unavailable and never contacts an external endpoint.

The `purge-extension` suite is offline and uses mock pi registration/events in
isolated synthetic `tmp/` homes. It covers inert loading and first boot (no sections,
no retry, no files), explicit `/purge on|off` persistence across fresh extension
instances without restart, first-custom injection and final boost order with existing
custom sections and structured options unchanged, edit/cancel/reset, effective layer
switches, refusal-pattern
positive/negative corpora, frame order and finite retry exhaustion, tool/aborted/normal
response exclusion, compact audit rows without prompt bodies, reset-while-disabled,
malformed tuning fail-closed behavior and symlink rejection. Its real-front case uses
a fixture checkout and fake `pi` only to verify preflight, the isolated
`30-pi-jailbreak.ts` mount and absence of purge state after launch; it makes no model
request and does not claim a real-pi refusal-generation run. Linux, WSL2 and Windows
runtime behavior of this slice remain unverified on this macOS host.

The `purge-library` suite is also offline and synthetic under isolated `tmp/`
homes. Its 21 cases cover rule id/size validation, separate disabled-default
state, deterministic enabled-rule injection and gating, failure isolation from
project/global instructions, corrupt metadata and symlinked rule state,
oversized on-disk rule rejection before injection, failure-safe trash deletion,
and permission/default-prompt separation. Skill
coverage includes bounded defaults, Stored/Deflate ZIP, TAR/TGZ/`tar.gz` and
folder imports with nested resources and PAX/GNU long names, traversal/link/
device/duplicate/encryption/CRC/size/truncation/overlong-path/zero-length
Deflate rejection without writes,
archive/folder unpacked-size and entry-count limits, atomic conflict handling
preserving existing manual skills, home-only listing isolation including
prototype-named manual skills, OS-trash
deletion with managed-manifest rollback on failing or lying helpers, tampered
destination and symlinked roots, direct slash commands and scripted TUI menus
including cancellations and confirmation refusal. These tests use real local
filesystem moves through `bin/trash` for successful deletion on macOS, but no
real pi UI session, remote model call or platform other than macOS is exercised.

The `purge-snapshots` suite uses isolated synthetic `tmp/` homes and drives both the
mock-pi `/purge` command and `purge_backups` tool surfaces. It covers marked
snapshot usage and byte counts, symlink and decoy exclusion, automatic pre-write
snapshots for prompt, tuning and rule mutations, keep-N and policy-bound
confirmation plans, stale-token refusal, real macOS OS-trash pruning of only the
exact plan, cancellation before the next move, structured trash failures and false
success detection, revert round-trips, automatic pre-revert safety snapshots,
tampered and symlinked payload rejection, and rollback of live owned state when
trash fails during revert. Linux, WSL2 and native Windows runtime behavior remains
unverified on this macOS host.

The `purge-mode` suite uses isolated synthetic `tmp/` homes and the mock-pi
extension/command surface. It covers inert first boot with no mode state, explicit
persisted standard/unrestricted selection per home and pi session, fresh-instance
continuation, explicit same-value session pinning, true stored no-op stability,
concurrent writers preserving every session selection, dead-owner stale-lock
reclamation under contention without evicting a newly published lock, empty,
truncated or schema-invalid old locks failing closed untouched, symlinked and
non-directory lock paths, no age-based eviction of a live owner and bounded busy
timeout, malformed and symlinked mode
rejection without overwriting, mutable-switch independence, persona-before-injection/rules/boost
ordering, standard-mode equivalence, disable/reenable behavior, retry gating still
bounded, read-only preset inspection, use/reset selection, completion and
scripted TUI menu flows, status text, owned snapshots and revert restoring mode. These
tests add no persona/tool behavior beyond the prompt section and do not execute
reference jailbreak content.

The `purge-composition` suite starts real offline pi 1.7.0 with the actual
pi-permission, plan-mode, pi-sandbox and purge extensions loaded in launcher order,
with a persisted enabled unrestricted mode and a loopback synthetic SSE provider. The
first model request is asserted to contain the unrestricted persona and its safety
boundary plus only the selected ordinary tools. It proves a real pi-permission deny
rejects a denied tool call without executing it, a real RPC ask still presents
`Deny`/`Allow once` and choosing Deny leaves the call unexecuted, pi-sandbox rejects an
out-of-workspace `write` with `workspace-write` while the unrestricted persona is live,
persona-only mode with injection/boost/retry off still confines out-of-workspace shell
redirection through the OS sandbox, and the official Pi plan-mode example blocks a selected mutating `bash`
command under that persona-only configuration. It uses only synthetic
homes, harmless probe targets and local credentials, skips when `pi --version` is
unavailable, and was run on macOS only; Linux, WSL2 and native Windows remain
unverified.

The `blender-*` suites are offline and hermetic. They verify byte-for-byte bundled
asset provenance and licenses; config layering and isolation from DSH names; Gateway
discovery, exclusive home ownership, loopback/origin and upgrade gates, protocol 13
handshake, settings acknowledgement and failure, request correlation, RFC 6455 heartbeat and
reconnect lifecycle through scripted raw-socket addon connections; crash-safe locking and
private first-version home initialization with an untouched `~/.dsh` sentinel; `/blender` parsing, completion and status/doctor
formatting; thin-front dry-run, fail-closed dependency checks, `.env` single sourcing
and handoff argv; session ownership, grant/revoke, pause/resume, presence, write-gate
contention, transaction snapshot/mark/rollback and audit checks; persistent Python
kernel and bounded frame checks; `blender_see` fixed tiers, viewport/custom/camera/full
and sequence parameter mapping, dedupe and bounded inline images, render redirects,
unavailable-session errors, real pose publication and cleared/legacy presence pushes,
normalized `/view` headers and read-only `/blender jobs`/`presence` output; and a real
`pi --mode rpc` handoff through a fixture front. Job suites add schema and presentation,
durable queue/model/store lifecycle, real POSIX tree cancellation, fake-worker headless
and GUI-render integration through a real loopback Gateway, busy-session retention after
render cancellation, bounded artifacts, retryable cancel failures and staging ownership.
The inspect suite adds fake-Gateway allowlist/refusal/session/output checks and real
loopback Gateway `/commands` and `/cmd` checks over a scripted WebSocket addon;
skill-mount fixtures verify exclusive `pi-blender` links, idempotence, conflicts and
backups, dry-run and missing-file fail-closed behavior. Skill-discovery runs real
`pi --mode rpc` `get_commands` against isolated homes and confirms only `pi-blender`
discovers `skill:blender-modeling`. The virtual-gui suite adds feature/config/limit
gates, prerequisite capability tables, fail-closed helper resolution, manual-only
install matrices, fake child-process Linux Xvfb/VirtualGL and Windows helper protocol
lifecycle tests, runtime-only consent/reset and HTTP-denial checks, session provider
failure/capacity/orphan/cleanup paths, and one-click `doctor --fix` success/failure/manual
boundaries with injected install runners and fake displays. Real Windows and Linux
virtual-gui GUI runtimes were not exercised on this macOS host; those platform runs
remain unverified. Real
Blender 4.5.4 headless smoke was also run on this macOS host; real GUI Blender
reverse-connect and the other platforms were not exercised by this slice. The
real-pi smoke skips cleanly when `pi` is unavailable.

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
