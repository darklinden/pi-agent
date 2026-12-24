# Pin third-party pi sources and install locked production dependencies

Type: task
Status: ready-for-agent
Blocked by: none

## Outcome

The repository tracks the approved third-party sources at pinned commits and has a repeatable offline-testable way to install locked production dependencies for the pinned pi extensions.

## Scope

- Add/confirm submodule definitions for `third-party/narumiruna-pi-extensions`, `third-party/yandy-pi-packages`, `third-party/ai-bridge`, `third-party/micro-agent` and the three DSH reference plugins; retain `third-party/pi-permission-rules`.
- Exclude `picc-permission-modes`, DSH permission-rules, DSH sandbox-policy trash and dsh-pi-tui per ADR-0008/0012/0014/0015.
- Record source URL, pinned version/commit, license and notices for plan mode, sandbox and adapted-plugin inputs. No DSH code becomes a runtime import.
- Implement the dependency-resolution/install step in the third-party package directories using locked production versions, testable against a synthetic local fixture without touching the network in tests. No per-home `pi install npm:`.

## Verification

Fixture install asserts exact lock/lifecycle boundary and missing-engine behavior; provenance table resolves every accepted package/version/license. Do not claim runtime acceptance before ticket 02 mounts them.
