# SillyTavern pi hooks, command surface and launcher bootstrap

Type: task
Status: needs-info
Blocked by: 06

## Outcome

`bin/pi-sillytavern` prepares its home and the active preset really shapes pi prompts/requests through supported hooks, operable entirely from pi TUI.

## Scope

- Register `before_agent_start` independent System Prompt section from active preset; `before_provider_request` applies enabled temperature and maximum-output-token override only. All other sampling fields display/edit/export only. Archive/delete/pause stops effects.
- Implement complete `/sillytavern …` command/TUI editor surface for list/use/import/edit/save/save-as/group/preview/export/archive/restore/delete/pause/resume. Retire old `sillytavern-import` slice. No web server.
- Copy reference default `assets/sillytavern/preset.json`; implement `PIA_SILLYTAVERN_PRESET`, `IMPORT`, `FORCE_IMPORT` and SHA-256/source marker bootstrap semantics from ADR-0021; missing/invalid preset warns without losing prior state, `IMPORT=off` leaves selection untouched.
- Thin front prepares local state only; missing defining extension/deps fails loud. Other homes never mount it or see store.

## Verification

Mock provider request payload assertions for both real overrides and non-application of others; bootstrap hash/adoption/error fixtures; command/TUI tests and macOS smoke without API keys.
