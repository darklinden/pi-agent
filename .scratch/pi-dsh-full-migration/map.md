# Full DSH migration map

Status: alignment complete; specification and 26-ticket implementation plan authored; implementation not started. Ticket 01 is the current frontier; all other tickets are blocked or waiting on predecessors.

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

## Frontier

`01-pinned-pi-sources-and-dependency-bootstrap` is unblocked and `ready-for-agent`. Nothing has been claimed or implemented. Tickets 02-25 are `needs-info` only because their listed blockers are unresolved; promote a dependent to `ready-for-agent` when every listed predecessor is resolved and no other information is missing.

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

Out of migration: `dsh-stop`, `dsh-pi-tui-build`, DSH daemon/Host sharing, importing DSH data or credentials, CCC, and the `wrong-cmd` hook family.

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
| Shared launcher, home selection, prepare-home, mount order | yes | ADR-0009, 0015, 0017, 0018 | not yet implemented or accepted |
| Built-in permission rules, plan mode, workspace-write | yes as shared plumbing | ADR-0014 | existing focused hook test is foundation evidence only; integration acceptance pending |
| Native Unity and Photocraft MCP, Tavily per-home row | yes | ADR-0018 | pending |
| Copied reference CLI helpers, `ai-bridge`, `magpie`, `photocraft-cli`, `ma` | yes | ADR-0010, 0011 | pending |
| `pi-upgrade` phases and flags | yes | ADR-0011 | pending |
| Blender six tools, 239 ops, addon, skill, jobs, virtual GUI | yes with explicit DSH-only UI exclusion | ADR-0020 | pending; Win/Linux virtual GUI unverified on this host |
| SillyTavern presets full lifecycle and sampling overrides | yes | ADR-0021 | pending |
| Purge prompt layers, rules, skills, owned snapshots, unrestricted | yes | ADR-0022 | pending |
| Redteam multi-agent suite | yes, full | ADR-0023 | pending; large independent workstream |
| Third-party and adapted-plugin security verification | yes, blocking review gate | ADR-0024 | pending; pinning/provenance recorded earlier is not security approval |
| Old pi apps/services/helper wrappers and installation checker | retired from target | ADR-0009, 0017 | removal pending |

## Evidence ledger

No full-migration acceptance evidence exists yet. Do not cite the historical replacement tickets as completion. When implementation starts, each resolved ticket records exact commands, fixture isolation, prerequisites, raw counts and per-platform state.

## Platform policy

| Platform | Policy |
|---|---|
| macOS | primary local runtime acceptance host; capabilities requiring unavailable apps or credentials stay capability-specific unconfigured states |
| Linux | supported target; runtime smoke runs only in available CI/container; otherwise `not yet verified`, never inferred from Node-only tests |
| WSL2 | deferred; `not yet verified` |
| Native Windows | deferred; `not yet verified`; current sandbox package has no Windows backend, so workspace confinement is unsupported/unverified |

## Next step

Cut implementation tickets from the specification, recording each ticket's outcome, verification and blockers in `issues/NN-<slug>.md`; then claim the lowest unblocked ready ticket.
