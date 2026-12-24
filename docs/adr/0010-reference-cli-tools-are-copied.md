# 0010. Reference CLI tools outside the launcher surface are copied, not reimplemented

- Status: accepted
- Date: 2026-12-24
- Relates to: [0008](0008-full-migration-scope.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

The reference checkout carries user-facing CLI tools that are not `dsh-*` launchers and do not belong to a home capability set. The first workstream reimplemented several helpers as new pi-side `.mjs` tools, which changed their shape and left parity gaps. The maintainer's decision is that these tools and the reference third-party handling can be copied.

## Decision

Reference CLI tools outside the `dsh-*` launcher surface are copied into pi-agent rather than reimplemented as pi extensions or `pi-*` front ends. This includes the reference third-party folder handling, `ai-bridge` and `ma` built from their third-party sources, and the upgrade script derived from `dsh-upgrade`. They keep their reference behavior and remain plain CLI tools, so they do not register model tools or consume model context. The `wrong-cmd` PATH guard and its hook are not migrated; pi's permission rules cover that boundary.

## Consequences

The copied tools are not part of a home's extension set. The `dsh-*` launcher surface still maps to pi-backed `bin/pi-*` front ends, and home capability sets still follow the per-home model. Copied tools must be tracked with their provenance and any external prerequisites. `pi-upgrade` owns the explicit preparation and update of the third-party sources and built binaries.
