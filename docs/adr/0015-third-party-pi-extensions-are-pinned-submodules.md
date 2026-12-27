# 0015. Third-party pi extensions are pinned submodules with locked dependencies

- Status: accepted for `yandy/pi-packages`; the `narumiruna/pi-extensions` runtime pin is superseded by [ADR-0026](0026-plan-mode-uses-vendored-official-pi-example.md)
- Date: 2026-12-24
- Relates to: [0011](0011-pi-upgrade-is-the-explicit-update-entry.md), [0012](0012-dsh-only-plugin-sources-are-tracked-for-adaptation.md), [0014](0014-plan-and-workspace-write-from-third-party-extensions.md), [GLOSSARY.md](../../GLOSSARY.md)
- Amended by: [0026](0026-plan-mode-uses-vendored-official-pi-example.md)

## Context

Plan mode and the OS sandbox come from `@narumitw/pi-plan-mode` 0.68.0 (the `packages/pi-plan-mode` package in `narumiruna/pi-extensions`) and `@yandy0725/pi-sandbox` 2.2.0 (the `pi-sandbox` package in `yandy/pi-packages`). Both have runtime dependencies, and pi homes are gitignored while their extension sets are materialized as symlinks.

## Decision

- Track the upstream repositories as pinned git submodules under `third-party/narumiruna-pi-extensions` and `third-party/yandy-pi-packages`.
- Lock and install production dependencies in those third-party source directories during preparation or upgrade; never run `pi install npm:` separately per home.
- Each home's `extensions/` directory contains symlinks to the extension entry files of the packages it owns, shared plumbing included. The launcher uses explicit `--extension` arguments in deterministic sorted symlink order.
- `bin/pi-upgrade` initializes and fast-forwards all tracked submodules, including these two, reinstalls their locked production dependencies and reruns smoke checks. `--check` only reports. Startup never downloads, builds or updates.

## Consequences

Version, provenance, locked dependencies and per-home capability membership are auditable from the repository. The exact lockfile workflow, smoke checks and command-line flags remain spec and ticket details.
