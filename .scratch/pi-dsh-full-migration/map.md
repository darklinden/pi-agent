# Full DSH migration map

Status: alignment complete; tickets 02, 03, 04, 05 and 06 are delivered and resolved. Ticket 01's pinned artifacts are committed at `d485d96`, but its issue record still says `ready-for-agent`; that bookkeeping discrepancy is not treated as a resolved ticket here. Tickets 03 and 04 were implemented under the user's direct instruction; their `Exception:` metadata and completion records explicitly document that authorized override without treating ticket 01 as resolved. Ticket 05 was delivered after its listed blockers 02 and 04 were resolved, with no exception needed. Ticket 06 was delivered under the user's direct instruction after its listed blocker 02 was satisfied; it adds the pi-owned preset store and lifecycle engine, while leaving pi hooks, commands/TUI, the thin front and launcher bootstrap to ticket 07. Tickets 07-26 retain their existing `needs-info` records; ticket 07 is the next numbered candidate whose listed blocker 06 is resolved.

## Decision gate

- Shared understanding confirmed by the maintainer on 2026-12-24 after twelve grilling rounds.
- Accepted decisions are ADR-0008 through ADR-0023 in `docs/adr/`; ADR-0007 and ADR-0013 are retained as superseded history.
- No ticket may silently weaken an accepted ADR. A changed decision needs a new or amended ADR first.

## Decisions-so-far

| Decision | Gist | Record |
|---|---|---|
| Full scope | Every reference launcher and home capability gets a pi-backed equivalent; pi is sole runtime; exclusions are explicit | ADR-0008 |
| Home ownership | Six renamed homes own state and capability sets; default stays minimal; old wrappers leave the surface | ADR-0009, ADR-0017 |
| Copied tools | Non-`dsh-*` CLI helpers are copied; `ai-bridge`/`ma` are built; `wrong-cmd` is replaced by the rule table | ADR-0010 |
| Explicit upgrade | `pi-upgrade` submodules, dependencies, builds, external tools, global pi, home links; report-only `--check`; partial failures visible | ADR-0011 |
| Third-party sources | DSH-only plugins are reference sources for adaptation; `picc-permission-modes` is removed | ADR-0012, ADR-0019 |
| Permission baseline | Existing rule table and hook are the sole built-in deny/ask baseline; no CC-format file or wildcard layer | ADR-0014 |
| Mixed permission modes | Plan mode and shipped sandbox come from pinned pi packages over the baseline; only plan drafts are extra writable | ADR-0014 |
| Pinned pi sources | Upstream monorepos tracked as submodules with installed production deps; per-home symlinks; explicit ordered loading | ADR-0015 |
| Hermetic acceptance | Per-home fixtures, dry-run argument seam, offline runtime smoke, honest platform matrix | ADR-0016 |
| Native MCP | Unity, Photocraft and Tavily use per-home native MCP rows; custom three-tool slices retire | ADR-0018 |
| Blender | Full six tools and 239 ops; reuse GPL addon; only pi-side host adapted; DSH-only UI/PTC shell scoped out; virtual GUI marked unverified | ADR-0020 |
| SillyTavern | Full preset lifecycle in pi; real prompt injection and temperature/max-token overrides; home storage and idempotent bootstrap | ADR-0021 |
| Purge base | pi-native prompt layers and owned backups; explicit first-use enablement; unrestricted never overrides permissions/plan/sandbox | ADR-0022 |
| Redteam | Full commander plus five leaf roles, 64 tools, SQLite ledger and 23 skills using pi child sessions; separate large workstream | ADR-0023 |
| Security verification | Commit-pinned review of third-party source, dependencies, install scripts and runtime behavior precedes acceptance; adapted plugins need adversarial review; pinning is not trust | ADR-0024 |
| Delivered preset lifecycle | Ticket 06 delivered the pi-owned SillyTavern preset store and lifecycle engine: normalized prompts/order/macros/sampling, private home-local atomic state with rollback, immutable originals, preview, export/re-import, archive/restore, pause and confirmed real-OS-trash deletion; actual pi hooks, commands/TUI, front and bootstrap remain ticket 07 | [issue 06](issues/06-sillytavern-preset-store-and-lifecycle.md#answer) |

## Frontier

`02-deterministic-home-mount-and-default-home` is `resolved` with the evidence recorded in its issue. Its delivered slice is the zsh launcher, deterministic shared mount, default `pi-agent` home preparation and offline runtime preparation on macOS; other platforms remain unverified as recorded there. `03-reference-cli-tools-and-legacy-retirement` is also `resolved` with the evidence recorded in its issue: the twelve reviewed reference CLI helpers are copied byte-for-byte, the obsolete pi wrappers/slices/docs are retired to the OS trash, and offline manifest/help/smoke checks pass on this host. `04-pi-upgrade-lifecycle-flags-and-recovery` is `resolved` with the evidence recorded in its issue: `bin/pi-upgrade` implements the ADR-0011 ordered phases, flags, report-only `--check`, independent failure recovery and reviewed-baseline drift reporting; its hermetic suite passes 17/17 on macOS. `05-unity-and-photocraft-native-mcp-fronts` is `resolved` with the evidence recorded in its issue: `bin/pi-unity` and `bin/pi-photocraft` are thin fixed-home fronts, `assets/prepare-home.mjs` owns the native `unityMCP` and `photocraft` rows only in their respective homes, the reference root/CLI validation is retained, and real pi 1.7.0 connected to local fake HTTP and stdio MCP servers through both fronts; its suite passes 12/12 on macOS. `06-sillytavern-preset-store-and-lifecycle` is `resolved` with the evidence recorded in its issue: `assets/sillytavern-presets.mjs` is the pi-owned normalization, home-local state store and lifecycle engine with preview, export/re-import, pause and confirmed OS-trash deletion; its synthetic suite passes 11/11 on macOS, including a real host-trash move and injected persistence-failure rollback. Ticket 06's listed blocker 02 is satisfied, and its completion does not claim the ticket 07 hooks, commands, TUI or front. Tickets 03 and 04 still list 01 as their historical blocker; the user directly directed their implementation, and 01's issue record remains unreconciled rather than being retroactively marked resolved here. Ticket 05's blockers 02 and 04 are satisfied by these records. Tickets 07-26 remain `needs-info` in their own records; ticket 07 is the next numbered candidate whose listed blocker 06 is resolved, and no later ticket is promoted here.

| Tickets | Workstream | Blocking summary |
|---|---|---|
| 01 | Pinned sources, locked deps, provenance and security review record | none |
| 02 | Deterministic mount, prepare-home, minimal default home | 01 |
| 03 | Copied reference CLI tools and legacy retirement | 01 |
| 04 | `pi-upgrade` phases, flags, recovery | 01, 02 |
| 05 | Unity and Photocraft native MCP fronts | 02, 04 |
| 06, 07 | SillyTavern store/lifecycle, then hooks/commands/front | 02; 07 after 06 |
| 08-17 | Blender host/Gateway, session, kernel, capture, jobs, inspect, ops, virtual GUI | 02; internal edges per issue |
| 18-21 | Purge base layer, rules/skills, owned snapshots, unrestricted/commands | 02; internal edges per issue |
| 22-24 | Redteam store/catalog, child-session roles, mode/skills/acceptance | 18; 22 -> 23 -> 24 plus base rules/snapshots |
| 26 | Cross-cutting security verification and adversarial review of adapted/shipped plugin code | every delivery ticket 01-24 |
| 25 | Cross-home audit, platform matrix, completion record | every delivery ticket 02-24 and security ticket 26 |

## Target homes and surfaces

| Target | Reference | Capability addition beyond shared plumbing |
|---|---|---|
| `bin/pi-agent` / `pi-home/pi-agent` | `dsh-agent` | none; optional per-home Tavily MCP row when key present and enabled |
| `bin/pi-blender` / `pi-home/pi-blender` | `dsh-blender` | adapted Blender host extension, Gateway/addon, six tools and bundled modeling skill |
| `bin/pi-jailbreak` / `pi-home/pi-jailbreak` | `dsh-jailbreak` | purge base extension and opt-in redteam mode with its tools, store and bundled skills |
| `bin/pi-photocraft` / `pi-home/pi-photocraft` | `dsh-photocraft` | native Photocraft stdio MCP entry |
| `bin/pi-sillytavern` / `pi-home/pi-sillytavern` | `dsh-sillytavern` | SillyTavern preset extension and home-local preset store |
| `bin/pi-unity` / `pi-home/pi-unity` | `dsh-unity` | native Unity HTTP MCP entry |
| `bin/pi-upgrade` | `dsh-upgrade` | explicit preparation and update lifecycle; no home of its own |

Out of migration: `dsh-stop`, `dsh-pi-tui-build`, DSH daemon/Host sharing, importing DSH data or credentials, and the `wrong-cmd` hook family. The approved full-migration specification and ticket 03 explicitly include `ccc` among the copied reference CLI helpers.

## Workstreams

| ID | Workstream | Primary records | Dependencies |
|---|---|---|---|
| W1 | Pinned pi sources, production dependency installation, provenance and license records | ADR-0012, 0015, 0020, 0021, 0023 | none |
| W2 | Shared launcher, deterministic symlink mounting, prepare-home settings/MCP rows, default `pi-agent` home, fail-loud and dry-run | ADR-0009, 0014, 0017, 0018 | W1 |
| W3 | Reference CLI copies, built/external binaries, retirement of legacy pi wrappers and checker | ADR-0010, 0017 | W1 for build inputs |
| W4 | `pi-upgrade` lifecycle, phases, flags, report-only check, independent failures and hermetic tests | ADR-0011, 0016 | W1, W2 |
| W5 | Native Unity and Photocraft MCP plus their thin fronts | ADR-0017, 0018 | W2, W3 for external binaries |
| W6 | SillyTavern preset store/lifecycle, pi prompt and request hooks, slash/TUI command surface, bootstrap asset | ADR-0021 | W2 |
| W7 | Blender host/Gateway/addon foundation, session, Python kernel, vision, jobs, inspect, op catalog and virtual GUI | ADR-0020 | W1 for submodule reference, W2 |
| W8 | Purge base prompt layers, explicit enablement, rules, skill library, owned backups, commands and unrestricted mode | ADR-0022 | W2 |
| W9 | Redteam store/tools, pi child-session orchestration, role prompts, slots, preflight, bundled skills, reports | ADR-0023 | W2, W8 for shared purge state/modes |
| W10 | Cross-home isolation, platform matrix, full parity audit and completion record | ADR-0016 plus all above | W2-W9 |

## Coverage register

| Reference surface | In scope | Governing decision | Evidence state |
|---|---|---|---|
| Shared launcher, home selection, prepare-home, mount order | yes | ADR-0009, 0015, 0017, 0018 | ticket 02 delivered: supported and tested on macOS for the default home, explicit order, reconciliation, dry-run and fail-loud; Linux, WSL2 and native Windows not yet verified |
| Built-in permission rules, plan mode, workspace-write | yes as shared plumbing | ADR-0014 | ticket 02: macOS offline real-pi smoke observed the rule hook deny a read, `/plan` and `/permission` extension commands loaded, and `workspace-write` settings prepared; other platforms not yet verified |
| Native Unity and Photocraft MCP, Tavily per-home row | yes | ADR-0018 | ticket 02 delivered the optional per-home Tavily row; ticket 05 delivered the native `unityMCP` row only in `pi-unity`, the native stdio `photocraft` row only in `pi-photocraft`, and their thin fixed-home fronts with reference root/CLI validation. Old custom slices are retired. macOS fake-server native MCP connections passed; real Unity Editor/Photocraft backends, Linux, WSL2 and native Windows are not yet verified |
| Twelve copied reference CLI helpers | yes | ADR-0010 | ticket 03 delivered: all twelve exact reviewed blobs present and executable; retired pi entries and slices absent; offline help/smoke and manifest checks pass on macOS; `ai-write` default prompt assets are absent so only its help is verified; Docker Linux, WSL2 and native Windows not yet verified |
| Built/downloaded `ai-bridge`, `ma`, `magpie`, `photocraft-cli`, `data` link | yes | ADR-0010, 0011 | ticket 04 delivered: commit-stamped cargo builds to `bin/ai-bridge`/`bin/ma`; checksum-verified `photocraft-cli` (macOS only) and `magpie` (macOS/Linux only) plus `bin/data -> ../pi-home/magpie`; hermetic fixture evidence only on macOS — real downloads/builds not run and other platforms not yet verified |
| `pi-upgrade` phases and flags | yes | ADR-0011 | ticket 04 delivered: all ordered phases, flags and env overrides, 0/1/2 exits, no-mutation `--check`, independent failure with old artifact preservation, conflict backup, reviewed-baseline drift, upstream-release-metadata checksum manifest; 17/17 hermetic tests on macOS — real pi-upgrade run and other platforms not yet verified |
| Blender six tools, 239 ops, addon, skill, jobs, virtual GUI | yes with explicit DSH-only UI exclusion | ADR-0020 | pending; Win/Linux virtual GUI unverified on this host |
| SillyTavern preset store and full lifecycle | yes | ADR-0021 | ticket 06 delivered the pi-owned normalization, private home-local store, editable multi-preset lifecycle, macro preview, ST-compatible export/re-import, pause and confirmed real-OS-trash deletion; 11/11 hermetic synthetic tests passed on macOS including a real host-trash move, duplicate-identifier unknown-field export, disguised-artifact rejection and injected persistence-failure rollback. Actual pi hooks, commands/TUI, thin front, default asset and bootstrap marker remain pending in ticket 07; Linux, WSL2 and native Windows not yet verified |
| Purge prompt layers, rules, skills, owned snapshots, unrestricted | yes | ADR-0022 | pending |
| Redteam multi-agent suite | yes, full | ADR-0023 | pending; large independent workstream |
| Third-party and adapted-plugin security verification | yes, blocking review gate | ADR-0024 | pending; pinning/provenance recorded earlier is not security approval |
| Old pi apps/services/helper wrappers, obsolete slices and installation checker | retired from target | ADR-0009, 0017 | ticket 03 retired the wrappers, implementation files, tests and obsolete product docs to OS trash; manifest asserts absence; experimental `bin/pi-agent.ps1` left untouched and unverified |

## Evidence ledger

No full-migration acceptance evidence exists yet. Do not cite the historical replacement tickets as completion. Each resolved ticket records exact commands, fixture isolation, prerequisites, raw counts and per-platform state.

- **Ticket 02, 2026-12-24:** macOS arm64, pi 1.7.0, Node v26.15.0, zsh 5.9, `tsc` 6.0.2. Focused mount/home/hook suites: 45 passed, 0 failed. Smoke: 46 checks passed, 0 failed. Rule engine: 41 passed. Related Tavily/pinned-dependency/dispatch suites: 30 passed. Real-pi offline smoke: RPC `get_commands` exposed `/plan` and `/permission` from the managed links; a loopback synthetic model probe observed `read` blocked with `[rule no-secret-read]`. Fixtures were isolated under `tmp/` with synthetic configuration and no real credentials. Docker Linux, WSL2 and native Windows were not run and remain not yet verified. Full details and gaps are in [issue 02](issues/02-deterministic-home-mount-and-default-home.md#answer).
- **Ticket 03, 2026-12-25:** macOS (Darwin arm64), Node v26.15.0, zsh 5.9, Python 3.15.3, git 2.56.1. Reference source was the clean read-only `../dsh-agent` checkout at `981f45bfeea037580a66aedcadcc2b8ec6646a6e`, MIT, Copyright (c) 2026 darklinden. The new reference-CLI suite passed 17/17: SHA-256 manifest 12/12, retired paths absent, no DSH runtime invocation or retired pi-path reference, nine safe offline help/help-delegation checks, `ccc` unconfigured and synthetic-double cases, `pull-all`/`push-all` syntax-only validation, and a copied-trash move of a synthetic file whose unique entry and original payload were directly observed in the host OS trash. Combined targeted tracked suites passed 83/83 with 0 skipped; smoke passed; pinned rule-engine suite passed 41/41; retained PowerShell suite skipped 5 due to absent `pwsh`. All copied-script executions, including fixture cleanup, used isolated no-`.env` copies under `tmp/` with synthetic configuration; fixtures were moved to OS trash by the fixture's copied helper. No live service, network, remote-history operation, built `ai-bridge`/`ma` artifact, or PowerShell runtime was claimed. Pinned Docker image `node:22-bookworm` was absent and not pulled; Docker Linux, WSL2 and native Windows remain not yet verified. Full details, prerequisites and gaps are in [issue 03](issues/03-reference-cli-tools-and-legacy-retirement.md#answer).
- **Ticket 04, 2026-12-25:** macOS (Darwin arm64), Node v26.15.0, zsh 5.9. `node --test test/pi-upgrade.test.mjs` passed 17/17 with 0 skipped: report-only `--check` no-mutation/no-network (including a home-link dry-run), submodule behind state and ff-only update, reviewed-baseline match/drift for source and lockfile, drift in check and summary while fast-forward still moves, pinned dependency stub and continuation after failure, failed cargo build preserving the old binary and stamp, photocraft zip checksum mismatch and matching install, magpie install plus `bin/data -> ../pi-home/magpie`, real `bin/data` conflict left untouched and reported, home-link conflict backup and unknown-link failure, `--no-build` skip, global pi npm invocation, checked-in external-tool baseline coverage. `node --test test/*.test.mjs` totals 105 tests, 100 passed, 0 failed, 5 skipped (PowerShell, `pwsh` unavailable); `node test/smoke.mjs` ALL PASS. `./bin/pi-upgrade --check` on this checkout exited 0 with no file change and `reviewed baseline: match (8/8 sources, 4/4 lockfiles)`. Upstream release SHA256SUMS metadata for photocraft-cli 0.24.6 and magpie 0.1.7201 was fetched 2026-12-25 and its values are in `assets/external-tools-baseline.json`; the downloaded photocraft zip matched `5550efee...fbf530a`. External downloads/commands were doubles on a fixture `PATH`; the real pi-upgrade run (network fetch, cargo, npm, external downloads) was not performed, and Linux, WSL2 and native Windows remain not yet verified. Full details in [issue 04](issues/04-pi-upgrade-lifecycle-flags-and-recovery.md#answer).
- **Ticket 05, 2026-12-25:** macOS (Darwin arm64), Node v26.15.0, zsh 5.9, pi 1.7.0. `node --test test/native-mcp-fronts.test.mjs` passed 12/12 with 0 skipped; focused prepare-home/home-mount suites passed 31/31; `node --test test/*.test.mjs` totals 117 tests, 112 passed, 0 failed, 5 skipped (PowerShell, `pwsh` unavailable); `node test/smoke.mjs` ALL PASS; pinned rule engine 41/41. Fixture tests covered per-home `unityMCP`/`photocraft` rows, preservation and idempotence, fixed-home dry-run/apply argv, `DSP_MCP_ROOT`/`PHOTOCRAFT_CLI` validation and warnings, `.env` validation surviving the shared launcher's single load, `mcp` subcommand preparation through both fronts, missing shared-plumbing fail-loud, and retired-slice absence. Real pi 1.7.0 `mcp list --json` through the real fronts connected to a local fake stdio CLI (`photocraft`, tool `photocraft_ping`) and a loopback fake HTTP server at `http://localhost:18080/mcp` (`unityMCP`, tool `unity_ping`), both `connected` with exit 0. Real-pi RPC `get_state` probes through both fronts also exited 0 with no HTTP server and with a missing Photocraft CLI. No real Unity Editor, real Photocraft binary, credentials or external network were used. Docker CLI 29.8.2 was present but its daemon socket was unavailable, so no Linux container run happened; Linux, WSL2 and native Windows remain not yet verified. Full details and gaps are in [issue 05](issues/05-unity-and-photocraft-native-mcp-fronts.md#answer).

- **Ticket 06, 2026-12-25:** macOS (Darwin arm64), Node v26.15.0. Reference source was read-only `third-party/dsh-sillytavern-presets` at `ee6edd916c005c92b180531e7d406dd4aef0335f`; its host code was adapted as pi-owned JavaScript, and no DSH code was imported or executed. `node --test test/sillytavern-preset-store.test.mjs` passed 11/11 with 0 skipped, covering synthetic AI-preset normalization and non-AI artifact rejection including disguised markers, order groups/marker/disabled rules, all supported macros plus unknown-macro preservation, full/partial save and atomic `.bak`, macro preview without persistence, select/pause/resume/archive/restore effective state and `temperature`/`maxTokens`-only overrides, unknown-field-preserving export/re-import including duplicate identifiers, save-as/duplicate/blank creation, symlink escape and private-mode checks, confirmed deletion through real `bin/trash` with original bytes observed in the host OS trash, failing/false-success trash doubles leaving state intact, and an injected live-state rename failure rolling back both original and backup. `node --check` passed for the module and suite. `node --test test/*.test.mjs` totals 128 tests, 123 passed, 0 failed, 5 skipped (PowerShell, `pwsh` unavailable); `node test/smoke.mjs` ALL PASS; pinned rule engine 41/41. All fixtures were synthetic and harmless under `tmp/`; no real user preset, model call, network, web server or DSH plugin-data was used. Linux, WSL2 and native Windows remain not yet verified. Full details and gaps are in [issue 06](issues/06-sillytavern-preset-store-and-lifecycle.md#answer).

## Platform policy

| Platform | Policy |
|---|---|
| macOS | primary local runtime acceptance host; capabilities requiring unavailable apps or credentials stay capability-specific unconfigured states |
| Linux | supported target; runtime smoke runs only in available CI/container; otherwise `not yet verified`, never inferred from Node-only tests |
| WSL2 | deferred; `not yet verified` |
| Native Windows | deferred; `not yet verified`; current sandbox package has no Windows backend, so workspace confinement is unsupported/unverified |

## Next step

Reconcile ticket 01's completion record with its already committed artifacts. Tickets 03 and 04 are resolved by direct user direction without changing 01's status; ticket 05 is resolved with both listed blockers satisfied. Ticket 06 is resolved with its listed blocker 02 satisfied and its store/lifecycle engine delivered; its scope does not include the ticket 07 hooks, commands/TUI, thin front or bootstrap. Ticket 07 is now the next numbered candidate with its listed blocker resolved, while tickets 07-26 keep their existing `needs-info` records until separately claimed and delivered. Continue recording each ticket's outcome, verification and blockers in `issues/NN-<slug>.md`.
