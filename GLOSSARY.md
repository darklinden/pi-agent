# Glossary

The vocabulary this repository uses in code, commits and issue titles. One row per term:
the meaning, and the words we deliberately avoid so the same thing is not named three ways.
A concept that is missing here is a signal to add it (via `/domain-modeling`) rather than to
invent a synonym.

## Launch and routing

| Term | Meaning | Don't call it |
|---|---|---|
| **launcher** | The shared platform entry that reads `.env`, validates shared plumbing, reconciles the selected home's managed extension links, prepares the home and starts `pi`: `bin/pi-agent` for the delivered zsh path. `bin/pi-agent.ps1` is a legacy experimental entry not yet updated to this mount. | wrapper, starter, bootstrap |
| **home** | The agent directory `pi-home/<name>` holding its state and owning that context's extension and tool set. Selected by the first bare argument or `PIA_HOME_NAME`; always repo-local. A home is a capability composition unit, not only a state directory. | profile, config dir, workspace |
| **home name** | The `<name>` in `pi-home/<name>`; the migrated homes are `pi-agent`, `pi-blender`, `pi-jailbreak`, `pi-photocraft`, `pi-sillytavern` and `pi-unity`. The default `pi-agent` maps the reference `dsh-agent` home. Validated (no `/`, no leading `-`) before any path is built. | profile name |
| **workspace** | `PIA_WORKSPACE` — the directory the launcher `cd`s into before writing anything and the cwd pi boots in. Not the home. | project dir |
| **model ref** | The `--model` value, always `pi-agent/<PIA_MODEL>`: provider id `pi-agent` from `models.json`, model id from `.env`. | model id |
| **route** | The resolved endpoint triple: protocol + base URL + model id, printed at boot as `Route: …`. | endpoint |
| **dry run** | `PIA_DRY_RUN=1`: prints the `exec pi …` line and writes no file. | debug mode |

## Migration

| Term | Meaning | Don't call it |
|---|---|---|
| **reference checkout** | The read-only `../dsh-agent` checkout whose `bin/dsh-*` entries and `dsh-home/<home>` capability sets define the migration target. Never modified by pi-agent work. | upstream, source repo |
| **complete migration** | The destination: every reference `bin/dsh-*` launcher entry and every reference home capability set has a pi-backed `bin/pi-*` equivalent with the same user-visible behavior; reference CLI tools outside that launcher surface are copied rather than reimplemented. Conservative capability slices do not count as complete. | full parity, capability replacement |
| **capability slice** | A delivered subset of a reference capability, accepted only for its recorded scope. A resolved slice ticket is not evidence of complete migration. | complete migration, parity |
| **front end** | A thin `bin/pi-*` launcher that fixes its home, performs local offline setup only (home state, extension links, tool/MCP config) and hands over to the shared launcher. It never downloads, builds or updates, and fails loudly before launch when shared plumbing or its defining capability is missing; an absent external backend only makes those tools unavailable. The reference `bin/dsh-*` front ends are not modified. | service, wrapper |
| **copied CLI tool** | A reference CLI tool outside the `dsh-*` launcher surface that is copied into pi-agent instead of being reimplemented as a pi extension or `pi-*` front end. Includes the twelve unchanged reference helpers, reference third-party handling, `ai-bridge`, `ma` and the upgrade script derived from `dsh-upgrade`; excludes the `wrong-cmd` guard. | port, rewrite |
| **pi-upgrade** | The sole explicit preparation and update entry: `bin/pi-upgrade` and its ADR-0011 ordered phases (submodules, locked dependencies, builds, external tools, global pi, home links, summary). Startup never prepares from the network; report-only `--check` changes nothing. | updater, bootstrap, installer |
| **reviewed baseline** | `assets/third-party-baseline.json`: the exact submodule commits, lockfile hashes and security review record accepted by ADR-0024. Drift is reported as unreviewed and is never security-accepted; a report does not change fast-forward behavior. | approved pin, security-accepted drift |
| **reference plugin source** | A DSH-only plugin repository tracked under `third-party/` for adaptation into a pi extension. It is never loaded as a DSH plugin at runtime. | pi plugin, runtime dependency |
| **pinned pi extension source** | A third-party pi extension repository tracked as a pinned git submodule under `third-party/`, with locked production dependencies installed during preparation or upgrade and its entry file symlinked into each owning home's `extensions/`. | copied CLI tool, DSH plugin source |
| **third-party security review** | A recorded source, dependency and behavior review before an exact pinned package, lifecycle script or artifact is accepted for execution. Pinning, license checks and functional tests alone are not approval, and pi-sandbox does not confine extension code. | sandbox, scanner report, provenance |
| **behavioral parity** | Reproducing a reference home's or plugin's user-visible capabilities through native pi extension and MCP interfaces, with pi-native state under the owning home. DSH patch mechanics, Cordis internals, host-file anchors and DSH storage layout are not part of parity. | host patch port, source parity |
| **home isolation** | The property that each home owns its state and capability set; tools mounted for one home do not appear in another. | home sandbox, OS isolation |

## Permission layer

| Term | Meaning | Don't call it |
|---|---|---|
| **rule table** | `assets/permission-rules.json` — the built-in deny/ask safety baseline and the sole tracked permission rule source: `maxSurfaceBytes` plus rows of `id/tool/match/scope/pattern/action/reason`. It is a pi-specific regex baseline, not a CC-format `permissions` file. | CC-format permissions, config |
| **plan mode** | The planning permission mode supplied by `@narumitw/pi-plan-mode`: read and search tools plus the package's reviewed read-only shell policy are allowed; native `write`/`edit` may only change the managed plan draft; every other mutation is denied until plan approval or a switch out of plan mode. | dry run, full access |
| **plan approval** | The user's explicit acceptance of the reviewed plan produced in plan mode. Implementation starts only after approval, under workspace-write. | auto-continue, plan completion |
| **managed plan draft** | The single Markdown plan file at `<Pi agent directory>/pi-plan-mode/drafts/<workflow-uuid>/plan.md` that plan mode may edit; it is not a project file. Its parent `pi-plan-mode/drafts` is the single extra writable root configured in the sandbox. | workspace plan directory |
| **workspace-write mode** | The default permission mode supplied by `@yandy0725/pi-sandbox`: the workspace, session temp dir and configured extra roots (the home's plan drafts directory) are writable and everything else is read-only, enforced at OS level; the built-in rule table still applies. The sandbox package's other modes and one-shot escalation approval remain available as shipped. | tool-boundary policy, full access |
| **plugin dependency boundary** | Third-party pi extensions may bring generic transitive libraries; `@deepseek-ai/node-addon-system` is accepted only as a transitive dependency of `@yandy0725/pi-sandbox` (prebuilt Landlock launcher and flock), never imported or invoked directly by pi-agent and not treated as a DSH runtime dependency. | DSH runtime dependency, direct dependency |
| **purge enablement** | The explicit, persisted master switch in `<agentDir>/purge/tuning.json` for the `pi-jailbreak` extension. The capability loads on first boot with it off and writes no prompt or state; `/purge on` opts in without a host patch or restart, `/purge off` stops prompt and retry effects while keeping `prompt-inject.md`. Each stored layer switch is effective only when both master and layer are on; enabling never changes the permission baseline. | auto-enabled purge, host patch |
| **purge rule** | A separate home-owned Markdown document at `<agentDir>/purge/rules/<id>.md` with its own `enabled` metadata. Enabled documents are injected as ordered custom prompt sections only while purge is on; they are not project instructions, the default prompt body, or permission rules. | permission rule, project AGENTS.md |
| **personal skill library** | The `pi-jailbreak` home's private `<agentDir>/skills/` directory and its `<agentDir>/purge/skills.json` managed-bundle manifest. Only fully validated folder or archive imports are installed; existing home-only skills may be listed but are never adopted or deleted, and project/global/redteam skills are excluded. Only manifest-managed bundles can be moved to OS trash. | global skills, project `.pi/skills`, redteam bundled skills |
| **purge mode** | A selectable behavior layer of the pi-jailbreak purge extension persisted in `<agentDir>/purge/mode.json`. The command noun in `/purge preset` (and the reference CLI's `preset` verb) names this same canonical concept; it is not an AI preset archive. The built-in `standard` default adds no purge persona; explicitly selected `unrestricted` adds the reference-adapted operator-intent-first persona prompt only when purge is enabled, over whichever injection/boost/retry layers are on, without adding tools or host patches. Explicit `redteam` additionally activates the scoped redteam tools and bundled skill discovery, without requiring `/purge on`; switching away withdraws them. No mode ever disables pi-permission deny/ask, plan approval, pi-sandbox or OS permissions, and `/purge off` does not override the redteam preset selection. | permission bypass, sandbox mode |
| **redteam mode** | The explicit opt-in mode exposing the root-only redteam commander plan, five leaf execution roles, all 64 catalog `redteam_*` tools plus `redteam_delegate` and `redteam_children`, the private home-local SQLite evidence/orchestration stores, and only home personal then the 23 privately synced bundled redteam skills as discovered skill roots. Project/global external skills are hidden, personal same-name skills take precedence, ordinary/standard/unrestricted modes never see the bundle, and child activation requires the explicit non-empty child environment supplied by the root driver. | unrestricted mode, always-on tools |
| **rule engine** | `third-party/pi-permission-rules` (submodule): `parseRules` / `evaluate` plus the shell analyzer and surface mapper. No I/O, no policy. | evaluator library, plugin |
| **extension** | A pi extension mounted explicitly with `--extension` from the selected home's sorted `extensions/` symlinks. Shared plumbing includes `assets/pi-permission.ts` (registering `pi.on("tool_call", …)`) and the pinned plan-mode and sandbox packages; capability extensions include the adapted Blender, SillyTavern and purge surfaces. | plugin |
| **verdict** | What `evaluate` returns for one call: `{action: 'deny' \| 'ask', ruleId, reason, code, oversize?}`; `undefined` means "no rule fired". | decision, result |
| **surface** | The narrow text a rule matches: `command`, `path`, `url`, `args` or `any`. One surface per rule, so a bash rule cannot fire on a file path. | input |
| **fail-closed** | When the table or engine cannot load, the tools in `FAIL_CLOSED` (`bash`, `read`, `grep`, `write`, `edit`, `powershell`) are refused with a reason naming the paths. Other tools still run. | lockdown, panic mode |
| **degraded** | Retired launcher state: it used to boot with the fail-closed set refused when the engine or table was missing. The target front ends fail loudly before launch instead ([ADR-0017](docs/adr/0017-home-front-ends-prepare-locally-and-fail-loud.md)); extension-level fail-closed refusal remains defence in depth. | broken, fallback |
| **off** | `PIA_PERMISSION=off`: the extension is not mounted at all. The documented way to boot unguarded. | disabled, bypass |

## Files and state

| Term | Meaning | Don't call it |
|---|---|---|
| **prepare-home** | `assets/prepare-home.mjs`, run on every boot: creates or tightens the private plan directories, rewrites `models.json` whole, upserts the route/trust keys and owned `pi-sandbox` settings in `settings.json`, and upserts only the selected home's native MCP rows while preserving other servers and user preferences. Every home owns the optional `tavily` row; `pi-unity` also owns `unityMCP` and `pi-photocraft` also owns `photocraft`. | generator, bootstrap script |
| **native MCP entry** | A per-home `mcp.json` row in `mcpServers` read by pi itself; its tools appear as `mcp__<server>__<tool>`. Unity is the HTTP `unityMCP` entry at `http://localhost:18080/mcp`; Photocraft is the stdio `photocraft` entry using the pinned CLI and automation root; Tavily is the per-home, opt-outable `tavily` entry. Native MCP tools are outside the pi-sandbox `bash`/`write`/`edit` fence and are not loaded by default in plan mode; `/plan tools` must select them explicitly. | custom tool slice, plugin |
| **owned keys** | The only `settings.json` keys the launcher may write: `defaultProvider`, `defaultModel`, `defaultProjectTrust`, and `extensionSettings.pi-sandbox.mode` / `extraWritableDirs`. Other `pi-sandbox` keys, other extension settings and every unrelated preference are left untouched. | managed keys |
| **secret-free home** | The invariant that generated files carry variable *names* (`$PIA_AUTH_TOKEN`, `${TAVILY_API_KEY}`), never values; `.env` stays 0600 and gitignored. | redaction |
| **backup** | The timestamped copy under `backups/` written before prepare-home replaces a changed shared home file, before the launcher replaces a real `AGENTS.md`, or before extension reconciliation moves a conflicting real file or directory out of a managed link path. | snapshot |
| **owned purge snapshot** | A marked snapshot created by purge inside `pi-home/pi-jailbreak` before it rewrites state it owns. Revert, usage and confirmed prune act only on these snapshots; deletion uses OS trash. | host patch backup, arbitrary user backup |
| **SillyTavern preset store** | The home-local `<agentDir>/sillytavern-presets/` state owned by the pi SillyTavern capability engine: private `presets.json` with atomic replacement and `.bak`, immutable per-preset originals under `originals/`, normalized editable preset models and lifecycle state. No DSH plugin-data or relocation environment override. Confirmed deletion moves the original JSON to real OS trash and removes the record from live state and backup; archive/restore is the reversible path. | DSH plugin-data, external preset directory |
| **trash** | `bin/trash` — the copied reference OS-trash helper and the only deletion path (AGENTS.md A2). A `deny` rule refuses `rm`/`Remove-Item` at the tool boundary instead of a PATH shim. | rm, delete |

## pi facts the repo leans on

| Term | Meaning | Don't call it |
|---|---|---|
| **agent-dir** | pi's `--agent-dir <dir>` / `PI_CODING_AGENT_DIR`: the whole home, inherited by child pi processes. Both are set so a nested pi sees the same home. | config root |
| **trust** | pi's `defaultProjectTrust` (`never` \| `ask` \| `always`), written by the launcher as `never`; saved `/trust` decisions in `<home>/trust.json` outrank it, and `--approve` is one-process only. | sandbox mode |
| **TUI mode** | `--tui-mode regular` (terminal scrollback, the default here) or `fullscreen` (alternate screen). | display mode |
| **offline / version check** | `PI_OFFLINE=1` and `PI_SKIP_VERSION_CHECK=1`, both exported by default; they are `unset` rather than set to `0` when turned off, because pi treats a set value as "on". | network mode |
