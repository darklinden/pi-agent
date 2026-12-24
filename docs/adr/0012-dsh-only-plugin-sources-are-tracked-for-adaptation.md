# 0012. DSH-only plugin sources are tracked for adaptation, not run as DSH plugins

- Status: accepted
- Date: 2026-12-24
- Relates to: [0008](0008-full-migration-scope.md), [0010](0010-reference-cli-tools-are-copied.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

The reference third-party plugins `dsh-purge-community`, `dsh-blender-plugin` and `dsh-sillytavern-presets` are DSH/Cordis plugins. None ships a pi plugin or pi extension entry. Similar pi packages are different products; `@ganziliang/pi-purge` ports only the prompt-injection and refusal-retry layers. Full migration still requires their user-visible behavior.

## Decision

pi-agent tracks these DSH-only plugin repositories under `third-party/` as reference sources for adaptation into pi extensions. They are never loaded as DSH plugins or runtime dependencies. The runtime-agnostic `ai-bridge` and `micro-agent` sources are also tracked and built into `bin/ai-bridge` and `bin/ma`.

## Consequences

The third-party folder handling and `pi-upgrade` cover these sources. Each plugin is adapted into a pi-owned extension with behavioral parity through pi-native interfaces, as decided in [ADR-0019](0019-dsh-only-plugins-are-adapted-with-behavioral-parity.md); the existing pi slices are not complete parity. DSH-only infrastructure such as `dsh-pi-tui` is not a runtime dependency. `pi-permission-rules` remains; `picc-permission-modes` is removed as a runtime dependency per [ADR-0014](0014-plan-and-workspace-write-from-third-party-extensions.md).
