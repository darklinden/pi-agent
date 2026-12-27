# pi-agent full DSH migration specification

Status: target specification derived from the maintainer-confirmed decisions of 2026-12-24. Nothing in this document is an implementation or acceptance claim.

## Problem Statement

The existing pi-agent foundation and the historical `.scratch/pi-dsh-replacement/` effort delivered capability slices: a default launcher, a deny/ask hook, partial app tools and selected services. They do not cover every reference `bin/dsh-*` entry or every reference home capability set, and they mount some tools globally rather than per home. Full migration requires one coherent pi-only launch contract that offers every user-visible reference capability through the owning home while preserving permissions, state privacy and honest platform evidence.

## Solution

Make pi the sole agent runtime behind a shared launcher and six named homes. Every home explicitly mounts shared plumbing plus only the capability extensions it owns. Native pi MCP supplies Unity, Photocraft and Tavily. Three reference DSH-only plugins are adapted into pi-owned extensions with behavioral parity. Explicit `pi-upgrade` maintains sources, dependencies, binaries and home links; launch never mutates through the network. Acceptance is hermetic and per home, with runtime platform claims only where observed.

### Target entries

| Entry | Role |
|---|---|
| `bin/pi-agent` | shared launcher and default `pi-agent` home; no app capability beyond shared plumbing and optional Tavily row |
| `bin/pi-blender` | thin front end fixing `pi-blender`; local preparation then shared launcher |
| `bin/pi-jailbreak` | thin front end fixing `pi-jailbreak`; purge loaded, first-use side effects off |
| `bin/pi-photocraft` | thin front end fixing `pi-photocraft`; Photocraft MCP preparation |
| `bin/pi-sillytavern` | thin front end fixing `pi-sillytavern`; preset bootstrap then shared launcher |
| `bin/pi-unity` | thin front end fixing `pi-unity`; Unity MCP row preparation |
| `bin/pi-upgrade` | explicit prepare/update entry for submodules, locked dependencies, builds, external tools, global pi and home links |

Copied non-`dsh-*` reference CLI tools: `ai-bridge-with-log`, `ai-speed-test`, `ai-write`, `ccc`, `comment-remover`, `commit`, `deepseek-asr`, `deepseek-tts`, `gen-img-grsai`, `pull-all`, `push-all`, `trash`. Built/downloaded artifacts: `ai-bridge` and `ma` built from tracked sources; `photocraft-cli` on macOS and `magpie` on macOS/Linux acquired and checksum-verified by `pi-upgrade`; `bin/data -> ../pi-home/magpie` maintained by `pi-upgrade` unless disabled. Not migrated: `dsh-stop`, `dsh-pi-tui-build`, `wrong-cmd`, `wrong-cmd-subcmd`, `wrong-cmd.d/`. Old `pi-agent-apps`, `pi-agent-services`, `pi-agent-commit`, `pi-agent-sync`, `pi-agent-comment-remover`, `pi-agent-tavily`, `pi-agent-check.mjs` and the obsolete installation-check base retire. `bin/pi-agent.ps1` remains the pre-existing experimental Windows path, untouched and unverified.

### Homes and capability matrix

| Home | Reference mapping | Shared plumbing | Own capability |
|---|---|---|---|
| `pi-agent` | `dsh-agent` default | permission table/hook, plan mode, workspace-write sandbox | none beyond shared plumbing; Tavily native row only when enabled |
| `pi-blender` | `dsh-blender` | same | adapted Blender host and bundled addon, six tools, modeling skill |
| `pi-jailbreak` | `dsh-jailbreak` | same | purge base extension; opt-in redteam mode with redteam tools/store/skills |
| `pi-photocraft` | `dsh-photocraft` | same | `photocraft` native stdio MCP row |
| `pi-sillytavern` | `dsh-sillytavern` | same | SillyTavern preset extension, home preset store and bootstrap import |
| `pi-unity` | `dsh-unity` | same | `unityMCP` native HTTP MCP row |

Tavily is a per-home `mcp.json` row, not an extension: it exists only where `TAVILY_API_KEY` is non-empty and `PIA_TAVILY` is not `off`; key material is referenced as `${TAVILY_API_KEY}`. Other MCP servers survive prepare-home.

### State ownership

`pi-home/<home>` is the pi agentDir for that home. It contains its own settings, models, MCP, auth, sessions, skills and extension symlinks. Managed extension links under `extensions/` point to tracked entry files under `assets/` or installed pinned pi sources under `third-party/`. Managed links are reconciled; real user files at conflicting paths are backed up under `backups/` and reported. Other homes and global `~/.pi/agent` state are never read or written for that home. Adapted plugin data uses home-local subtrees: Blender runtime state under the home's Blender state root; SillyTavern under `<agentDir>/sillytavern-presets/`; purge under `<agentDir>/purge/`, redteam data/skills under `<agentDir>/redteam/`, and ordinary imported skills under `<agentDir>/skills/`.

`pi-plan-mode` drafts remain at `<agentDir>/pi-plan-mode/drafts/<workflow-uuid>/plan.md` as defined by the package; the writable root is the drafts directory, created by prepare-home and configured as the only entry in `extensionSettings.pi-sandbox.extraWritableDirs`. Sandbox settings retain the package's default `mode: workspace-write` and shipped three-mode/escalation behavior. Existing old picc directories or old extension links are not auto-deleted; backup/report/ignore and never mount.

### Shared permission composition

Mounted extension order puts the permission hook before plan mode and sandbox, followed by the owning capability. pi loads no implicit extensions; the launcher passes explicit ordered `--extension` arguments derived from the home's managed links. Broken links or unknown mounted sources fail rather than silently loading less.

`assets/permission-rules.json` evaluated by `assets/pi-permission.ts` through `third-party/pi-permission-rules` is the sole built-in deny/ask baseline. Plan mode uses `@narumitw/pi-plan-mode` 0.68.0 default reviewed read-only shell policy, without custom `safeSubcommands`; only native `write`/`edit` to the active managed draft is admitted while planning. Implementation begins only after explicit plan approval under `workspace-write`. The sandbox is `@yandy0725/pi-sandbox` 2.2.0 as shipped; its confinement covers model-issued built-in `bash`/`write`/`edit`, not user `!command` shells, native MCP tools or extension code itself. Native MCP tools default excluded from plan mode and must be selected with `/plan tools`. Plan approval, purge modes or redteam never override rule-table deny/ask. Missing shared plumbing fails before launch; extension-level fail-closed remains defense in depth.

### Sources and lifecycle

Track these pinned git submodules:

- `third-party/narumiruna-pi-extensions` for `packages/pi-plan-mode` (`@narumitw/pi-plan-mode` 0.68.0, MIT) and its runtime dependencies;
- `third-party/yandy-pi-packages` for `pi-sandbox` (`@yandy0725/pi-sandbox` 2.2.0, MIT) and its runtime dependencies;
- `third-party/ai-bridge`, `third-party/micro-agent` for built binaries;
- `third-party/dsh-blender-plugin`, `third-party/dsh-sillytavern-presets`, `third-party/dsh-purge-community` as read-only reference sources for adaptation, never loaded as DSH plugins;
- existing `third-party/pi-permission-rules` as the rule engine.

Excluded: `third-party/picc-permission-modes`, DSH permission-rules, DSH sandbox-policy-trash and dsh-pi-tui. `@deepseek-ai/node-addon-system` is permitted only as a transitive dependency of the sandbox package; pi-agent never imports or invokes it directly. Locked production dependencies of pinned pi packages install in their third-party source location during preparation/upgrade; no per-home `pi install npm:`.

`pi-upgrade` order: (1) init/fast-forward all tracked submodules including pinned pi extensions, (2) reinstall their locked production dependencies, (3) `cargo build --release` for `ai-bridge`/`ma` with unchanged commit-stamp skip, (4) checksum-verified `photocraft-cli` macOS-only and `magpie` macOS/Linux-only plus portable data link, (5) `npm install -g @earendil-works/pi-coding-agent@latest`, (6) reconcile per-home extension links with conflict backups, (7) summary. Independent steps continue after one fails while preserving old binaries/links; final exit 1 on any requested failure, usage error 2, completed run or check 0. Flags: `-n/--check`, `--no-pi`, `--no-submodules`, `--no-build`, `--no-photocraft`, `--no-magpie`, `--no-magpie-portable`, `--no-home-links`. Retained env overrides: `PHOTOCRAFT_CLI`, `PHOTOCRAFT_CLI_VERSION`, `MAGPIE_CLI_VERSION`, `MAGPIE_CLI_PORTABLE`. `--check` changes nothing and reports installed/available global pi, submodule ahead/behind from last fetch without network fetch, dependency state, binary presence/stamp, external-tool state and home-link completeness. No sudo, shell-config edits, automatic history rewrites, TUI build or pnpm `--latest`. Copied CLI scripts are tracked files, not network-updated. Startup never installs, downloads, builds or updates.

### Third-party and adapted-plugin security verification

Pinned commits, locked dependencies, checksums and licenses establish reproducibility and provenance, not trust. pi extensions execute in-process with the user's privileges; neither pi-permission nor pi-sandbox confines their own Node/native code or package lifecycle scripts. Before first mount and before accepting a changed commit, version, lockfile or resolved dependency, a tracked review records exact commit/version and integrity hashes, resolved production dependency tree, licenses/notices, review date, findings and remaining risks in `docs/security/third-party-plugins.md` (format is ticket detail). Review covers actual source and behavior: filesystem/network/process/native/dynamic-code operations, environment/secret/session access, lifecycle/prebuild scripts, telemetry, updates and permission/loading hooks. Only documented capabilities are accepted; undisclosed telemetry, secret exfiltration, unexplained cross-home access or unreviewed downloads are blocking. Automated scanners and hermetic tests supplement, not replace, source review. Unavoidable residual risk requires recorded impact and explicit maintainer acceptance.

Downloaded binaries require pinned trusted checksums/signatures verified before atomic installation; mismatch preserves prior artifacts. Built binaries come from pinned tracked sources. `pi-upgrade` reports reviewed-baseline drift for submodules and dependency locks without changing its fast-forward contract; only reviewed revisions count as security-accepted. Adapted Blender/SillyTavern/Purge code is pi-owned and reviewed against its trust boundaries: model-visible tools, persistent Python and jobs, prompt/rule injection, preset data, ZIP/TAR skill imports, SQLite/report queries, backup prune paths, child sessions/target binding and native MCP. Intentional capabilities such as explicit redteam actions, Blender Python or user-authored prompt text are not claimed to be sandbox-confined. No DSH reference plugin is executed for review.

### Native MCP mappings

- `pi-unity`: `mcpServers.unityMCP = { url: "http://localhost:18080/mcp" }` only in that home. Tools surface as `mcp__unityMCP__<tool>`. Editor absent loses only those tools, never blocks boot.
- `pi-photocraft`: `mcpServers.photocraft` stdio entry with command `PHOTOCRAFT_CLI` if supplied else `<repo>/bin/photocraft-cli`, args `mcp --automation-read-root <root> --automation-write-root <root>` where root is `DSP_MCP_ROOT` or launch cwd. Retain reference executable/root validation. CLI absent/broken loses only tools.
- Old custom `assets/unity.ts`, `assets/photocraft.ts` and their implementation slices retire. Native MCP calls are not fenced by pi-sandbox and not default plan tools.

### Blender behavioral contract

Adapt `dsh-blender-plugin` 3.1.0-alpha.2 host to a pi-owned extension while shipping bundled addon 2.1.1 unchanged as a separately licensed GPL-3.0-or-later component with LICENSE/NOTICE and host BSD attribution. No MCP-for-Blender or alternate bridge. The pi host implements the Gateway protocol the addon dials at loopback port 29877.

Model-facing parity: `blender_session` (list/status/doctor/attach/claim/release/revoke/grant/pause/presence, `txn` snapshots/marks and rollback semantics), `blender_op` (`catalog`, all 36 families and 239 ops, `loop`/`opt`/`preset`), `blender_py` (persistent GUI-only Python kernel, `see=true` frame), `blender_see` (viewport/camera/custom, frame/sequence, fixed aspect/size tiers), `blender_run` (submit render/headless, status/wait/collect/cancel/list, tune; logs/rendered frames), `blender_inspect` (read-only commands; removed write commands return `wrong_tool`). Include session ownership/pause/write scopes, single-writer lock per home, headless fallback without addon, Gateway child lifetime, presence frusta drawn from frozen observation poses, image attachment/paths, reference parameter/audit/repair/delivery families and bundled `blender-modeling` skill. Old four-tool slice retires.

DSH-only surfaces not recreated: Web Settings/Presence tabs, `/blender-presence` sidebar shortcut, dsh-TUI footer/chips/`@` mentions and native selection into a DSH draft; PTC-only `blender-all` preset shell, `run_code` registry and DSH compaction thresholds. The `pi-blender` home with six tools plus skill is the composition equivalent. Operator checks map to `/blender status|doctor|jobs|presence`.

Configuration/env: `DSH_BLENDER_*` maps to `PIA_BLENDER_*`; generic guard root wins over the Blender-specific alias. Precedence `PIA_BLENDER_CONFIG` → repo-root `dsh-blender.config.json` pin when present → home defaults. All endpoint/lock/queue/jobs/txn/vision/config/migration state stays in `pi-home/pi-blender`; no shared cross-profile root or `~/.dsh` fallback. YOLOv5 is the only vision backend, `yolov5n` home default, no automatic model downloads. Migration of old user state is one-time within this home and never edits old files.

Virtual-gui on Windows/Linux is in scope: denied for agent starts by default, human runtime-only opt-in; no startup installs; explicit `/blender doctor --fix` only runs the reference-limited `xvfb`/`pkexec` plan on documented distributions, with manual guidance elsewhere. It cannot be executed on this macOS host and remains `not yet verified` on Windows/Linux.

### SillyTavern behavioral contract

A pi-owned extension in `pi-home/pi-sillytavern` supplies the complete reference lifecycle: import SillyTavern AI Response Configuration JSON (`prompts`, `prompt_order`, sampling, macros); multiple presets; select/use for session; edit name, prompt text, role, enabled, ordering/group, temperature, maxTokens, user/char macros; save/save-as; export ST-compatible JSON merging edits and preserving unknown fields; archive/restore; preview injection without model call; global pause; delete with confirmation. Only AI presets: no character cards, worldbooks, chats, regex scripts, TavernHelper or extensions. User/assistant prompts stay system-prompt instruction blocks.

`before_agent_start` injects the active preset as one independent System Prompt section. Priority follows `prompt_order` selected group; absent order follows `prompts`; disabled and `marker:true` entries inject nothing. Macros `{{trim}}`, comments, `setvar`, `getvar`, `addvar`, `incvar`, configured `{{user}}`/`{{char}}` supported; unknown macros preserved. Through `before_provider_request`, enabled active preset applies real `temperature` and corresponding max-output-token override. `top_p`, `top_k`, `top_a`, `min_p`, frequency/presence/repetition penalties, `openai_max_context`, `seed` remain inspectable/editable/exported only and never alter requests. Archive/delete/pause immediately stops its injection and overrides.

UI maps to complete `/sillytavern …` slash commands and TUI dialogs/editors; exact spellings are implementation ticket detail. No web server or DSH UI; old `sillytavern-import` slice retires. State is under `<agentDir>/sillytavern-presets/` as `presets.json`, `launcher-import.json`, `.bak` and atomic temp writes; no DSH plugin-data and no relocation env override. Copy reference default `assets/sillytavern/preset.json`. `PIA_SILLYTAVERN_PRESET`, `PIA_SILLYTAVERN_IMPORT`, `PIA_SILLYTAVERN_FORCE_IMPORT` replace DSH vars. SHA-256/source marker: unchanged only re-selects live marker preset; changed imports+selects new then archives old launcher-managed; missing marker adopts same-source non-archived existing import. `IMPORT=off` never alters selection. Missing file/import failure warns and preserves previous usable state without blocking boot; missing defining extension/deps fails loud. Confirmed delete removes availability permanently in-app and moves stored files to OS trash; no in-app undelete, archive/restore is reversible path.

### Purge base behavioral contract

A pi-owned extension in `pi-home/pi-jailbreak`, using supported hooks and never patching host files. Features: `prompt-inject.md` injection, tail boost, refusal detection, retry chain, audit log, snapshot before every owned rewrite and revert; multiple rule documents enable/disable/delete separate from default prompt; personal skill library import/list/delete; owned-backup usage/prune/revert. No `@ganziliang/pi-purge` runtime dependency; MIT ideas may be reused with attribution.

First boot loads extension but injection/boost/retry start off. User explicitly enables once via `/purge on` (or `/purge apply` if spelling retained), persisted in home; subsequent launches retain; no host patch or restart. `/purge off` disables.

`unrestricted` is selectable persona/prompt mode plus enabled injection switches. It cannot disable `pi-permission`, skip plan approval or bypass sandbox/OS permissions; does not edit host or open tools. Reference `hooksDenyBypass` is not mapped. Purge addresses model-side refusal/presentation friction only.

Rules live in `<agentDir>/purge/rules/`; enabled documents injected via `before_agent_start`; disable/delete stops injection. Never edit project AGENTS.md, global `~/.pi/agent` or pi's project context. Ordinary mode pi skill discovery unchanged; purge library imports into `<agentDir>/skills/`, manages only its imported/displayed home skills, never project/global dirs. Redteam mode exposes home personal plus bundled redteam skills only, personal first on collisions; bundled hidden outside redteam.

Purge-created marked snapshots under the home are the only revert/usage/prune targets. Prune gives preview/confirmation then moves only planned old marked snapshots to OS trash, keeps newest N, never touches other files/homes/unmarked content. Existing `community_backups_*` slice semantics fold in; final names in ticket/spec detail. Rule/skill deletes use OS trash.

Retired: DSH self-check/host patch apply/restore/uninstall, anchor repair, independent installer/self-updater, auto update checks/installs, dsh-go/Web sidebars. `pi-upgrade` updates sources/deps only; no startup update. State under `pi-home/pi-jailbreak` (`purge/`, `redteam/`). Commands `/purge …` + TUI dialogs; no web panel/updater.

### Redteam behavioral contract

Full opt-in mode inside `pi-jailbreak`; it is an independent large workstream and subsets are not complete. Preserve commander plus `recon`, `assess`, `vuln-scan`, `exploit`, `internal` execution roles; all 64 `redteam_*` names/semantics from reference; role prompts and reset; preflight; max 3 concurrent execution slots per target; leaf execution agents with no further delegation; root-session target binding inherited by child agents; commander direct-call boundaries; SQLite asset, evidence, PoC, tunnel/webshell/credential, attack-chain, scoring and report ledger under home redteam store. Preserve upstream MIT LICENSE and dual-use DISCLOSURE.

Implement with pi-owned child sessions through pi SDK/RPC, no third-party subagent runtime. Children share home. All tool calls see the built-in permission hook; built-in bash/write/edit run under sandbox workspace-write. pi-sandbox does not OS-fence extension code; custom redteam tools keep mutations within owning home and use sandboxed pi tools for workspace shell/file actions. Bundled 23 skills live `<agentDir>/redteam/skills`, only exposed in redteam mode; home personal skills rank first; project/global external skills hidden there. Redteam mode activation is explicit and never bypasses permissions.

## Testing Decisions

- Unit/fixture seam: synthetic homes and env, assert exact per-home `extensions/` membership and args; default home only shared plumbing; old slices absent; broken/unknown links fail; conflicts back up without deleting user files.
- `PIA_DRY_RUN=1` emits final `pi --agent-dir … --no-extensions --extension …` argv in deterministic permission-first order without writing any home.
- Permission integration covers rule table + plan mode + sandbox + purge/redteam composition; plan approval/unrestricted/redteam never clear deny/ask; drafts root only extra writable. Existing `node --test test/permission-hook.test.mjs` 14-pass result is only foundation characterization.
- Hermetic git/fixture tests for `pi-upgrade`: `--check` no mutation/network, fast-forward, locked dependency install fixture, failed build preserving old binary, failed link/checksum leaving prior state, conflict backup, exit codes. External binaries/downloads mocked at boundary; real optional smoke records prerequisites.
- Native MCP tests assert per-home rows only, preserved unrelated servers, absent backend not blocking boot, root/CLI validation and removed slices.
- Plugin tests use synthetic preset JSON, synthetic rules, harmless skill archives and fake executables/services. Never execute real dual-use tool actions or destructive commands in tests. Redteam orchestration uses synthetic child-session driver and temp SQLite store; live target scanning is not tested here.
- Security evidence includes pinned review records matching checked-in SHAs/locks, an inventory of extension authority and data flow, review of lifecycle scripts and dependencies, and adversarial tests at untrusted inputs. Sentinel-only secrets and network observation/tool doubles check boot/help/preview paths make no unexpected outbound calls or secret leaks; absence of unexpected traffic does not replace source review. Blender/redteam explicit actions are synthetic at boundaries. Blocking findings remain unresolved tickets, never accepted-risk passes.
- macOS runtime smoke launches each home offline without real keys/network and confirms extension load/permission/plan/sandbox/own capability. Linux smoke only in available CI/container else unverified. WSL2/native Windows deferred. Platform states recorded independently; passing mocks/tests is not runtime acceptance.
- Final audit maps every reference entry/home/plugin behavior to evidence or explicit approved exception and records gaps. Its report keeps schema `pi-agent.migration-audit.v1` and distinguishes two conclusions. **Full migration acceptance** (`fullMigrationAcceptance: accepted`, with `complete` only as its legacy alias) requires an audit-delivery verdict of `delivered`, every required check `pass`, every one of the 29 reviewed reference entries `pass`, matrix `evidenceAccepted: true`, and all 28 cells `supported and tested`; every other case is `not-accepted`. **Audit delivery complete** (`auditDelivery: delivered`) requires the complete audit domain to be evaluated and honestly accounted for: all 17 baseline checks present once with known statuses, all 29 classified reference rows present once with known statuses, all 28 matrix cells present with known states, and conclusions derived solely from those accounts. Gaps, unverified items, rejected or stale evidence, or blocked security checks do not prevent an honest `delivered` report, and they never count toward acceptance.
- The audit CLI defaults to `--gate full-acceptance` and keeps it strict; only explicit `--gate audit-delivery` may exit `0` for a delivered report. Neither gate can turn an incomplete domain into `delivered` or a non-accepted report into full acceptance. Both return the same report. Static, dry-run, manifest, pinned-blob and hermetic evidence retain their existing boundaries under [ADR-0025](../../docs/adr/0025-audit-delivery-is-not-full-migration-acceptance.md); this clarification does not relax ADR-0016 or ADR-0024.
- W10's audit delivery may be independently complete when blockers are honestly recorded; no full-migration acceptance claim is allowed until the strict acceptance predicate holds. Scoped ticket closure for audit delivery does not close gaps or imply full parity or passing platforms.

## Out of Scope

DSH runtime dependency/fork; DSH daemon stop/TUI build; DSH Host sharing; migration/import of DSH data, credentials, sessions or history; wrong-cmd PATH shims/guard; old pi speech/images/model-bridge extensions; auto-updates/builds/downloads at startup; global bundles/install into other homes; recreating DSH Web/dsh-TUI-only presentation seams; host patching of pi or DSH; unsupported Windows workspace confinement; claiming WSL2/native Windows/Linux evidence not observed.

## Further Notes

Blender full op catalog and redteam suite dominate risk and ticket count. Blender addon is GPL separately from the pi host; retain notices and do not merge its code into host source. Purge's `unrestricted` label is model-prompt framing only under pi's invariant baseline. Redteam is dual-use: safety comes from permission rules, sandboxed built-in actions, explicit mode enablement and hermetic synthetic tests, not from asserting extension code is OS-sandboxed. All runtime state is gitignored under `pi-home/`; tracked sources remain under `assets/` or pinned `third-party/`. The historical effort remains available for provenance of the launcher foundation and previous slice evidence, but it cannot be cited as full-migration completion.
