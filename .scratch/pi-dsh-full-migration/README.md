# pi-agent full DSH migration workstream

## Current state

Grilling is complete. On 2026-12-24 the maintainer confirmed the shared understanding recorded in [the specification](spec.md), [the map](map.md), [GLOSSARY.md](../../GLOSSARY.md) and accepted ADRs 0008-0023 (0007 and 0013 are superseded history). This workstream supersedes the scope of `.scratch/pi-dsh-replacement/`; the old effort, its spec, map and resolved tickets remain historical evidence and are not rewritten.

The specification and initial 26-ticket implementation plan are authored. Tickets 02-16 have since delivered the macOS implementation slices recorded in their issue answers and the map; this is not full-migration acceptance. Ticket 01's pinned artifacts remain committed while its issue record still says `ready-for-agent`, so that discrepancy is not treated as resolved. Tickets 18-21 have since delivered the pi-jailbreak purge base, rules and personal skills, owned snapshots/revert/prune, and standard/unrestricted presets with the complete `/purge` command/TUI surface on macOS. Ticket 22 has since delivered only the pi-native redteam data layer: a home-local SQLite store, evidence ledger and 64-name catalog with 55 implemented data/query/report tools and nine orchestration tools left pending ticket 23, verified by synthetic fixtures on macOS. Ticket 23 has since delivered the pi-owned redteam orchestration slice on macOS: six adapted role prompts with private per-engagement overrides and reset, commander-only delegation with tool-layer leaf refusal including target-open/rebind denial, a private home SQLite ledger sharing root bindings, reservations and active children across orchestrator instances/processes on one host, atomic fallback target claims, POSIX self-registering supervisor children with owner-crash process-group retention without moving the global pointer, atomic per-target slots held until completion or actual abort settlement, the RPC child driver with private native session files and explicit permission/sandbox hook loading, home-local preflight with explicit platform-mismatch reporting and no secret disclosure, complete session probes behind injected offline primitives, and all nine remaining catalog tools. Its twelve orchestration tests (fake/delayed drivers, real-process claim contention, orphan process-group retention and a supervised child surviving its owner's SIGKILL) and four RPC-driver tests (group escalation after leader exit, failed registration refusing to launch pi, and an isolated loopback synthetic-model real-`pi` child smoke) pass; the full suite passes 435 tests, 430 passed, 5 skipped because `pwsh` is unavailable, 0 failed. Ticket 24 has since delivered the pi-native redteam opt-in on macOS: lazy mode activation and tool gating for the complete 64 catalog tools plus two pi helpers, 23 byte-pinned bundled skills with private idempotent synchronization and attribution, deliberate ordinary/redteam/child skill scoping and precedence, complete `/purge` preset status/list/show/menu activation with reload-safe switching, repair reporting and synthetic end-to-end evidence/scoring/report acceptance. Ticket 24's model/store fixtures are synthetic and offline; its real pi root and child smokes use only isolated homes and a loopback synthetic model, and verify active redteam tools and skills alongside actual permission deny/ask, sandbox refusal and leaf delegation refusal. Live offensive/manual availability is not claimed, and third-party pi-package skills are not forwarded to the ordinary `pi-jailbreak` reconstruction under `--no-skills`. Final macOS full suite: 451 tests, 446 passed, 5 skipped for unavailable `pwsh`, 0 failed. Tickets 25-26 and ticket 16's 43 deliberately deferred or retracted catalog operations in tickets 27-35 remain `needs-info`; full-migration acceptance is not claimed. The existing pi-agent foundation and its tests are starting material, not migration acceptance; every platform cell and capability must still meet the review and completion rules below.

## Start here

1. Read [the specification](spec.md) for the confirmed homes, surface, capability ports, invariants and acceptance seams.
2. Read [the map](map.md) for the decision index, workstreams, blocker edges, coverage register and starting evidence ledger.
3. Read the relevant ADRs under [`docs/adr/`](../../docs/adr/) before changing behavior they govern.
4. Consult [GLOSSARY.md](../../GLOSSARY.md) for canonical terms and deliberately avoided names.
5. Read the frontier ticket under [`issues/`](issues/) completely, including comments. Each carries `Status:` and `Blocked by:` lines. Ticket 01 is ready; dependents stay blocked until their predecessors are resolved.

## Non-negotiable boundaries

- The reference checkout `../dsh-agent` is read-only. All writes belong to pi-agent.
- pi is the only agent runtime. No DSH installation, importing, linking, command invocation or fork is part of the product. Generic transitive libraries inside a pinned pi package are governed by ADR-0014.
- `pi-home/<home>` owns its state, extensions, skills, MCP rows and adapted-plugin data. Another home never exposes it. The default `pi-agent` home carries shared plumbing only.
- Startup prepares locally and never downloads, builds, installs or updates. Missing shared plumbing or a missing defining capability fails before launch. `pi-upgrade` is the only explicit update entry.
- Pinned third-party code is not trusted by default. Security review of exact commits, dependencies and lifecycle/runtime behavior precedes acceptance; adapted plugins are reviewed as pi-owned code at their trust boundaries.
- Deletions use the real OS trash; never hard-delete files or use a homemade trash directory.
- Pre-existing unrelated worktree edits are preserved. Do not revert permission-layer, PowerShell, tests or user state merely because this migration changes the surrounding design.

## What is being delivered

The target user-visible entries are `bin/pi-agent`, `pi-blender`, `pi-jailbreak`, `pi-photocraft`, `pi-sillytavern`, `pi-unity` and `pi-upgrade`, plus the copied reference CLI tools and the generated/downloaded binaries described in the spec. Every reference home capability is delivered: permission baseline, plan mode, OS sandbox, native Unity and Photocraft MCP, full Blender parity, full SillyTavern preset lifecycle and request overrides, full purge base behavior and the full redteam multi-agent suite.

## Review and completion rules

- Each ticket is implemented and verified against its user-visible outcome before `Status: resolved`.
- A passing unit or hermetic test is not runtime platform acceptance. Record macOS, Linux, WSL2 and native Windows independently.
- Report only `supported and tested`, `supported with external prerequisite`, `unsupported with approved exception`, or `not yet verified`. Missing tools, credentials, applications or skipped tests are `not yet verified`.
- A capability slice is never evidence of complete migration. The completion claim requires the whole matrix and the final parity audit against the reference checkout.
- Do not print environment values or secrets. Use synthetic configuration and repo-local `tmp/` fixtures for tests.
