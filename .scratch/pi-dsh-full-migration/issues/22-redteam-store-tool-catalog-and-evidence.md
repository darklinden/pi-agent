# Redteam home-local store, tool catalog and evidence ledger

Type: task
Status: resolved
Blocked by: 18

## Outcome

The pi-jailbreak redteam data layer provides a home-local SQLite store and the reference data/query/report portions of the 64-tool `redteam_*` catalog.

## Scope

- Port reference redteam schema/asset/vulnerability/credential/WebShell/tunnel/PoC/evidence/attack-chain/scoring/report semantics into `<agentDir>/redteam/`; initialization/migration is local, no DSH global path.
- Produce authoritative 64-tool name/schema/semantics coverage manifest. Implement store/query/evidence/report tools in this ticket; mark process/orchestration tools pending ticket 23 without dropping names.
- Preserve MIT LICENSE and dual-use DISCLOSURE; synthetic fixture data only. All store mutations inside owning home; OS trash for deletions.

## Verification

Temp SQLite fixtures assert schema, ownership/foreign-key/integrity behavior, report queries and manifest count/names vs reference. No live target network activity.

## Answer

Delivered on 2026-12-26 as a pi-owned data-layer library. This ticket does not activate redteam mode or claim the full 64-tool suite.

- `assets/redteam-store.mjs` exports `RedteamStore` and the evidence APIs. The wrapper accepts only an existing canonical directory named `pi-jailbreak` (missing homes, non-directories and symlinked ancestors are rejected), keeps persistent state under `<agentDir>/redteam/`, and applies private root/engagement/PoC modes and database file modes. Pre-existing symlinks or hardlinks cannot redirect database sidecars, metadata, the active pointer, template cache or artifact writes; metadata/pointer/artifact replacement is atomic and discarded temporary files go through trash. PoC sources are restricted to regular non-hardlinked files under `pocs/`; shot and attack-file sources are restricted to regular files under the engagement. The adapted schema and semantics cover assets/names/ports/observations/graph, vulnerabilities, HTTP replay evidence, credentials, access sessions, WebShells, tunnels, shots, attack files, chain steps, scoring points/hits/chains, PoCs with reuse counters, legacy/score-repro/target reports, and the evidence and residual-unknown ledgers with local migrations. Environment/tool/credential platform configuration and role-prompt writers were removed from this slice; configured local nuclei-template search reads only the explicit `nucleiTemplatesDir` from home-local `config.json` and filters by query/category.
- Shot, PoC, archived-engagement and superseded active-pointer deletion use the OS-trash seam (`bin/trash` by default, or an injected synchronous callback) before removing index rows. Throws and ineffective trash calls leave artifact files and rows intact and roll back archive state. Live WebShell/TCP session probing was removed; `dispatchAsync` has no probing branch. The archive maintenance lock's stale-owner check performs only a local read-only process-start lookup through `/bin/ps` or PowerShell; no target command is launched. The lock's own coordination files under `maintenance.guard` are transient protocol state, not user artifacts.
- `assets/redteam/catalog.json` records the authoritative reference order, pi JSON Schema and semantics for all **64** names. **55** store/query/evidence/report tools are implemented and exposed by `createRedteamToolDefinitions`/`createRedteamTools` and `registerRedteamTools`; their manifest schemas and descriptions match the runtime definitions exactly, including resolved role titles. The remaining **9** (`redteam_engagement_open`, `redteam_session_bind`, `redteam_session_info`, `redteam_preflight`, `redteam_agent_slot`, `redteam_role_prompt`, `redteam_roles`, `redteam_role_prompt_reset`, `redteam_session_check`) stay named in the manifest as pending ticket 23. Child-session driving, role-prompt payloads/writers, slots, preflight, mode activation, skills and the complete 64-tool experience belong to tickets 23/24 and are not claimed here.
- Per-target reports retain their markdown bodies through `redteam_report_targets`; report queries cover all stored evidence rather than clipping at the list defaults. PoC template lookup exposes category counts and combines query/category filters.
- MIT `LICENSE`, upstream `UPSTREAM-LICENSE` and the dual-use `DISCLOSURE` are retained beside `NOTICE.md`. No exploit payload, real credential or live target was used.

Verification: `node --test test/redteam-store.test.mjs test/redteam-evidence.test.mjs test/redteam-tools.test.mjs test/redteam-report.test.mjs` passes **25/25** tests on macOS with Node v26.15.0. The hermetic fixtures use only synthetic data under `tmp/`; injected trash callbacks route artifact moves to real OS trash, and fixture cleanup uses `bin/trash`. They assert:

- owning-home placement, existing canonical home requirement, private modes, symlink/hardlink/traversal/alias rejection for DB sidecars, pointer/cache/artifacts and import sources, atomic replacement, local SQLite schema tables/views and columns, idempotent reopening, `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, evidence foreign-key enforcement, malformed-row fail-closed behavior and legacy unknown-registry migration;
- full asset→vulnerability→sessions→HTTP evidence→attack chain/files→score hit→target/score-repro/legacy report queries, including confirmed/exploited severity filtering and replay requests, plus PoC add/search/get/update/use and local artifact paths;
- all 64 manifest names against the pinned `dsh-purge-community` `1.8.22` commit `1ef536a6df80e09db1d488bc5b5dd37a0c36548c`, schema/required-field preservation, exact manifest/runtime schema and semantics equality for 55 definitions, structured failures, and live evidence/unknown registry calls through the pi adapter;
- trash routing for shots, PoC directories and archived engagements, including throw/lying-helper preservation.

The complete repository suite (`node --test test/*.test.mjs`) also passes on macOS: 419 tests, 414 passed, 5 skipped because PowerShell is unavailable, 0 failed.

No live target network, real engagement, real credential, real pi child session or non-macOS runtime was exercised. Linux, WSL2, native Windows, UI/skills and adversarial security acceptance remain unverified for the later tickets.
