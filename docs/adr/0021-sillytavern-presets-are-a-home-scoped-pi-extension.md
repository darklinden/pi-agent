# 0021. SillyTavern presets become a home-scoped pi extension with real request overrides

- Status: accepted
- Date: 2026-12-24
- Relates to: [0012](0012-dsh-only-plugin-sources-are-tracked-for-adaptation.md), [0017](0017-home-front-ends-prepare-locally-and-fail-loud.md), [0019](0019-dsh-only-plugins-are-adapted-with-behavioral-parity.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

`dsh-sillytavern-presets` imports SillyTavern AI Response Configuration presets, keeps a persistent editable preset library, injects the active preset as a System Prompt section and overrides `temperature` and max output tokens on requests. Its management UI is a DSH Web settings page. pi exposes `before_agent_start` for per-turn system-prompt changes and `before_provider_request` for inspecting or replacing the provider payload.

## Decision

- **Preset behavior**: implement import of `prompts`, `prompt_order`, sampling parameters and macro variables; coexistence of multiple presets; activation for the session; editing of name, prompt content, role, enabled state, ordering, prompt-order group, `temperature`, `maxTokens`, `{{user}}` and `{{char}}`; save and save-as; ST-compatible JSON export and re-import; archive and restore; preview of the exact System Prompt text and effective prompt count without a model call; and a global pause for both injection and sampling overrides.
- **Injection semantics**: the active preset is one independent System Prompt section. Use `before_agent_start` to inject it. `marker: true` placeholders and disabled prompts contribute no text. Support `{{trim}}`, comment removal, `setvar`/`getvar`/`addvar`/`incvar`, configured `{{user}}`/`{{char}}`; unknown macros are preserved verbatim. Original JSON is retained; export merges edited prompts, regenerates `prompt_order` and sampling fields, and preserves unrecognized fields.
- **Real sampling overrides**: when enabled on the active preset, apply `temperature` and the corresponding maximum output token field to the actual provider request through `before_provider_request`. Preserve, edit and export `top_p`, `top_k`, `top_a`, `min_p`, frequency/presence/repetition penalties, `openai_max_context` and `seed`, but never alter the request with them. When the active preset is archived, deleted or globally paused, its injection and overrides stop.
- **Interaction**: map the DSH Web settings page to a complete pi slash-command and TUI dialog/editor surface, with `/sillytavern …` as the primary entry for list/use/import/edit/save/save-as/group/preview/export/archive/restore/delete/pause/resume. Exact spellings are specified in the spec. No web server or DSH UI is added. The old `sillytavern-import` slice leaves the target surface.
- **Home-scoped storage**: store state under `<Pi agentDir>/sillytavern-presets/` as `presets.json`, the launcher marker `launcher-import.json`, `.bak` backups and atomic temporary files. Do not read or write DSH plugin-data, and do not carry an environment override that relocates storage outside the home.
- **Launcher bootstrap**: copy the reference default `assets/sillytavern/preset.json` asset. Environment variables map to `PIA_SILLYTAVERN_PRESET`, `PIA_SILLYTAVERN_IMPORT` and `PIA_SILLYTAVERN_FORCE_IMPORT`. The helper keeps a source-path and SHA-256 marker: an unchanged source only re-selects its still-present preset; a changed source imports a new preset, selects it, then archives the previous launcher-managed preset (never the new one); with no marker it adopts an existing non-archived import from the same source filename rather than duplicating. `IMPORT=off` never changes the active selection. Missing files or failed imports warn and preserve the previous usable preset; they do not block boot. Only missing shared plumbing or a missing defining extension is fail-loud.
- **Deletion**: deleting a preset requires explicit confirmation and removes it from the app permanently: the record and stored original JSON become unavailable, and deleting the active preset stops injection immediately. Files are moved to the real OS trash to honour the repository deletion invariant; the extension offers no undo for a deleted preset, while archive/restore remains the reversible path.

## Consequences

All preset state is private to `pi-home/pi-sillytavern`; no other home mounts the extension or sees its presets. The reference's DSH host routes are replaced by direct pi hooks and commands. Other SillyTavern artifacts (character cards, worldbooks, chats, regex scripts, TavernHelper and extensions) remain out of scope, as in the reference.
