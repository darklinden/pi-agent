# SillyTavern preset store and full lifecycle

Type: task
Status: needs-info
Blocked by: 02

## Outcome

The pi-owned SillyTavern extension imports, stores, edits, exports, archives/restores and confirms deletion of presets with reference fidelity.

## Scope

- Implement ST AI Response Configuration normalization: prompts/order groups, enabled/marker rules, sampling fields and original JSON; never character cards, worldbooks, chats or extensions.
- Home-local store `<agentDir>/sillytavern-presets/` with atomic temp + `.bak`; multiple presets, select/use, full edit/save/save-as, ST-compatible export/re-import, archive/restore and preview without model call.
- Global pause state, active-preset stop on archive/delete/pause; confirmed delete unavailable in app and files move to OS trash only. No DSH plugin-data or external store override.

## Verification

Synthetic harmless presets test round-trip unknown-field preservation, order/macro rules, save/export/re-import, archive/restore, pause and deletion semantics. No real user presets in tests.
