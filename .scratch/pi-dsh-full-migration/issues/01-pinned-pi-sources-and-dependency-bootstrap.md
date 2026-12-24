# Pin third-party pi sources and install locked production dependencies

Type: task
Status: ready-for-agent
Blocked by: none

## Outcome

The repository tracks the approved third-party sources at pinned commits, has a recorded security review for the exact pinned baseline, and has a repeatable offline-testable way to install locked production dependencies for the pinned pi extensions.

## Scope

- Add/confirm submodule definitions for `third-party/narumiruna-pi-extensions`, `third-party/yandy-pi-packages`, `third-party/ai-bridge`, `third-party/micro-agent` and the three DSH reference plugins; retain `third-party/pi-permission-rules`.
- Exclude `picc-permission-modes`, DSH permission-rules, DSH sandbox-policy trash and dsh-pi-tui per ADR-0008/0012/0014/0015.
- Record source URL, pinned version/commit, license and notices for plan mode, sandbox and adapted-plugin inputs. No DSH code becomes a runtime import.
- Implement the dependency-resolution/install step in the third-party package directories using locked production versions, testable against a synthetic local fixture without touching the network in tests. No per-home `pi install npm:`.
- Before ticket 02 mounts them, perform the ADR-0024 review of the actual pinned pi packages, rule-engine code and built-source dependencies: resolved dependency tree and integrity, lifecycle/prebuild scripts, filesystem/network/process/native/dynamic-code behavior, env/secret access, hooks/permissions and telemetry/updates. Record exact commits/hashes, date, findings and residual risks in the tracked third-party security review file. Any install script is reviewed individually, never whitelisted by pin alone.

## Verification

Fixture install asserts exact lock/lifecycle boundary and missing-engine behavior; provenance table resolves every accepted package/version/license. Review record matches current SHAs/locks and has no unresolved blocking finding (unavoidable risk requires explicit recorded maintainer acceptance). Report missing/stale review as unverified; do not claim runtime or security acceptance before ticket 02 mounts reviewed code.
