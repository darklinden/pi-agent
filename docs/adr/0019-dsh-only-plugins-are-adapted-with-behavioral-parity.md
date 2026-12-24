# 0019. DSH-only plugins are adapted with behavioral parity through pi-native interfaces

- Status: accepted
- Date: 2026-12-24
- Relates to: [0009](0009-home-owns-capability-set.md), [0012](0012-dsh-only-plugin-sources-are-tracked-for-adaptation.md), [0017](0017-home-front-ends-prepare-locally-and-fail-loud.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

The three tracked DSH plugins have no drop-in pi equivalent. Similar pi packages are different products: `@luxuride-pi/blender` is a live-session manager with 39 tools and a GPL bridge, `pi-forge` and `pi-sillytavern-bridge` are different preset/roleplay systems, and `@ganziliang/pi-purge` ports only the prompt-injection and refusal-retry layers of `dsh-purge`. The current pi slices cover only small subsets.

## Decision

Each reference plugin is adapted into a pi-owned extension with behavioral parity: the same user-visible capabilities through supported pi extension and MCP interfaces, with pi-native state under the owning home. The unrelated third-party packages above are not runtime substitutes.

- **Blender (`pi-blender`)**: adapt `dsh-blender-plugin` itself, targeting parity for its six tools, op catalog, session/model/config and safety semantics. Retain config precedence through `PIA_BLENDER_CONFIG` (corresponding to `DSH_BLENDER_CONFIG`), the repository-root `dsh-blender.config.json` pin when present, and the package/global fallback. The guard-root setting maps to a pi-side variable with the generic variable taking precedence.
- **SillyTavern (`pi-sillytavern`)**: adapt `dsh-sillytavern-presets` for import of SillyTavern AI Response Configuration JSON, a persistent preset store, editing, choosing and activating a preset for the session, distinguishing applicable from display-only parameters, export, archive and delete. Preserve the launcher's first-run and idempotent import/selection of the configured preset. Storage lives under the owning home's agentDir. DSH web UI surfaces map to pi commands/TUI interactions; any surface with no pi analogue is decided item by item rather than silently dropped.
- **Purge (`pi-jailbreak`)**: adapt `dsh-purge-community` for prompt injection, refusal detection/boost and retry chain, audit, configuration backup/rollback, rule-set enable/disable/delete, skill import/list/delete into that home's pi skills, `unrestricted`/redteam presets with their bundled tools, skills and data store, and community backup maintenance/pruning. pi extension APIs provide injection and retry without patching pi or DSH host files. DSH-only installation, host-patch management and anchor-repair internals that exist only to patch the host are not carried over. `@ganziliang/pi-purge` is not added as a runtime dependency; MIT ideas may be reused with attribution.

## Consequences

All adapted-plugin state belongs to the selected home; no adapted plugin reads or writes global DSH or global pi state for another home. Exact op/skill/tool partitions and UI mappings are spec and ticket work.
