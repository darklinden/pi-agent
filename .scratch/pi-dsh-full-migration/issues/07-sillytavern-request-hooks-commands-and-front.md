# SillyTavern pi hooks, command surface and launcher bootstrap

Type: task
Status: resolved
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

## Answer

### Delivered surface

Ticket 07 is delivered on top of ticket 06's store. Its listed blocker 06 is
resolved; no exception metadata is required. No complete-migration claim is made.

- `assets/pi-sillytavern.ts` is the thin pi extension entry and re-exports the
  pi-owned `assets/sillytavern-extension.mjs`. The extension registers
  `before_agent_start`, `before_provider_request` and the `sillytavern` command.
- `before_agent_start` reads only persisted store state and adds the rendered
  active preset as the independent `systemPromptOptions.sections.sillytavern_preset`
  section. Other prompt sections survive. Renderer rules omit markers, disabled
  prompts and disabled entries, honor the selected order group and expand supported
  macros; no active/usable preset removes only this extension's section.
- `before_provider_request` returns no rewrite when there are no effective numeric
  overrides. Otherwise it returns a new payload with only `temperature` and the
  maximum-output-token value changed. Existing `max_tokens`,
  `max_completion_tokens` or `max_output_tokens` is updated in place; absent fields
  map to `max_completion_tokens` for openai-completions, `max_tokens` for Anthropic,
  `max_output_tokens` for OpenAI Responses, and nested Bedrock Converse
  `inferenceConfig.temperature` / `inferenceConfig.maxTokens`. The input payload is
  not mutated. All other sampling values remain editable/exportable only and never
  appear as request changes. Disabled apply switches, absent values, pause,
  archive and delete stop the relevant effects; resume/restore do not invent a
  selection or values.
- `assets/sillytavern-commands.mjs` implements shared-store slash commands
  `list/use/import/edit/save/save-as/group/preview/export/archive/restore/delete/pause/resume`
  plus usage/help and first-token argument completion. It accepts exact ids, unique
  id prefixes and case-insensitive exact names, with pi UI pickers where needed.
  With no arguments the pi TUI opens the main menu; `edit` opens the interactive
  editor and sampling, macros, prompt and order-group dialogs. The TUI edits the
  preset name, prompt name/content/role/enabled state/order, adds and removes custom
  prompts, selects order groups, edits all sampling fields and both apply toggles,
  edits `{{user}}`/`{{char}}` macros, previews and saves drafts. Direct field and
  prompt edit forms are also available. Model calls are never used by commands,
  pickers or preview.
- Pending edits live only in per-controller memory, are never seen by hooks, and
  preview can render them without persistence. `save` persists a draft and clears
  it; `save-as` copies persisted or pending content into a new independent preset
  without selecting it or clearing the source draft. `group` persists immediately
  and synchronizes a pending draft. `preview` renders the exact system text with
  effective prompt count and character count through the pi editor API.
  `export` uses persisted content only, writes mode `0600`, refuses an existing
  target and warns when pending changes are not included. `archive`/`restore` use
  the store lifecycle. `delete` requires an explicit non-interactive `--confirm`
  or pi TUI confirmation and delegates permanent removal to the real OS-trash
  helper. Errors are reported through `ctx.ui.notify` without crashing pi.
- `assets/sillytavern/preset.json` is the reference default AI preset copied from
  read-only `../dsh-agent/assets/sillytavern/preset.json` at reference commit
  `981f45bfeea037580a66aedcadcc2b8ec6646a6e`: 79,214 bytes, SHA-256
  `13b081cc7afcb70275da3f3822599985d934fc0a8400bae0cb76a824a4aa5296`, unchanged.
- `assets/sillytavern-bootstrap.mjs` resolves
  `PIA_SILLYTAVERN_PRESET` (default reference asset; relative override from launch
  cwd), honors case-insensitive `PIA_SILLYTAVERN_IMPORT=off` without touching
  selection/state/marker, and accepts truthy `PIA_SILLYTAVERN_FORCE_IMPORT`.
  It computes SHA-256 over source bytes before store import and atomically records
  the absolute source, digest, preset id and epoch-ms timestamp in private
  `launcher-import.json`. A regular non-symlink marker for an unchanged source and
  still-live preset re-selects that preset and refreshes the timestamp. With no
  usable marker it adopts a non-archived preset with the same source filename; a
  stale marker whose preset is gone but whose source/hash still matches falls
  through to that same adoption path, as the reference does. Changed source,
  changed hash or force imports/selects a new preset and archives only the previous
  launcher-managed marker preset after successful selection; archive failure only
  warns and the new preset is never archived. Marker is written before selection,
  so a selection failure does not create duplicate imports on retry. Invalid,
  missing, non-regular or foreign sources warn and preserve prior state/marker.
  Corrupt or unsafe markers warn and are ignored; marker write failures only warn
  and do not undo a successful import/selection.
- `assets/home-extensions.mjs` assigns the `30-pi-sillytavern.ts` capability and its
  three runtime dependency checks only to the `pi-sillytavern` home. Other homes
  plan neither the link nor the store, and a pre-existing link in another home
  pointing at this home-scoped source is rejected as unknown rather than mounted.
- `bin/pi-sillytavern` is an executable zsh fixed-home front. It sources checkout
  `.env` once, forces `PIA_FRONT_HOME=pi-sillytavern`, refuses missing or
  non-executable defining files, shared plumbing, handoff launcher or trash helper
  before writes, and skips bootstrap under `PIA_DRY_RUN`. It dry-runs the shared
  mount first, runs bootstrap, warns but continues boot on bootstrap failure, then
  `exec`s `bin/pi-agent` with original arguments. Shared launcher, PowerShell entry
  and pre-existing dirty files were not modified. No web server, DSH runtime,
  external preset download or telemetry was added.

### Verification

Final verification ran on macOS Darwin arm64 with Node v26.15.0, pi 1.7.0, zsh 5.9.

| Check | Result |
|---|---|
| `node --test test/sillytavern-extension.test.mjs` | 5 passed |
| `node --test test/sillytavern-bootstrap.test.mjs` | 6 passed |
| `node --test test/sillytavern-front.test.mjs` | 8 passed |
| `node --test test/sillytavern-pi-smoke.test.mjs` | 1 passed, real pi RPC through fixture front |
| All new SillyTavern suites together | 20 passed, 0 failed, 0 skipped |
| `node --test test/*.test.mjs` | 148 tests: 143 passed, 0 failed, 5 skipped because `pwsh` is unavailable; exit 0 |
| `node test/smoke.mjs` | ALL PASS |
| `cd third-party/pi-permission-rules && node --test` | 41 passed, 0 failed |
| Syntax and whitespace | `node --check` new/changed modules and tests; `zsh -n bin/pi-sillytavern`; `git diff --check` passed |

The extension suite uses benign synthetic presets and a scripted pi-compatible UI.
It verifies hook registration, independent section injection, stable payload
overrides for openai-completions, anthropic-messages, openai-responses and Bedrock
Converse nested inferenceConfig, non-application and non-mutation of other
sampling/input fields, disabled switches, the complete slash lifecycle (including
quoted/relative import paths, export bytes/mode/non-overwrite, confirmation decline
and acceptance through a fixture OS-trash double, archive/restore/pause/resume),
and the full scripted TUI editor/draft/save-as workflow. The bootstrap suite
verifies synthetic default import, marker bytes/mode/timestamp refresh, unchanged
re-selection and resume, changed hash/path/force import with previous-only archive,
off-switch byte preservation even with force, missing/directory/bad JSON/foreign/
empty sources with prior state preserved, missing/corrupt marker adoption,
archived-only replacement and marker-write warning without rollback of imported
state. The front suite verifies vendored bytes, dry-run no-writes, fixed-home argv
and isolated mount, synthetic default content imported through the actual copied
front, single `.env` load with relative path from launch cwd, idempotent reuse,
warning-only missing/invalid/off presets, fail-loud absent/non-executable files and
shared plumbing before home/backups/writes, and other-home non-mount including an
injected pre-existing link. Tests move their synthetic fixtures to the real OS
trash through `bin/trash`.

The real smoke is the only model-wire test: it copies the actual launcher scripts
and assets into a synthetic `tmp/` fixture checkout, excludes the repository root
`.env`, supplies only literal synthetic offline settings and points pi at a
loopback fake OpenAI-compatible SSE provider on `127.0.0.1`. No external endpoint,
API key, real preset or real pi home is used. Through that copied
`bin/pi-sillytavern --mode rpc`, real pi reported the registered `sillytavern`
extension command; `/sillytavern list` was handled and notified one active preset
without a model call. The first real model request carried the preset's synthetic
system guidance/style and `sillytavern_preset` section, `temperature: 0.65`, and
`max_completion_tokens: 640`, with no non-applied preset sampling fields.
`/sillytavern pause` was handled; the next real request had no preset section and
restored `max_completion_tokens: 2048` with temperature no longer `0.65`.
`/sillytavern resume` was handled; the third request again injected the guidance
and applied `temperature: 0.65` / `max_completion_tokens: 640`. The launcher
imported the synthetic preset and created all four extension links before pi ran
and exited 0. The smoke skips only when `pi --version` is unavailable.

### Review record and adjudications

The final implementation was reviewed read-only along Standards and Spec axes by
parallel subagents. Both rechecked the revised worktree and reported no remaining
hard standard violation or blocking spec defect. Fixed findings: unused command
constants and misleading helper name removed, selected order-group lookup
deduplicated, front preflight extended to handoff/trash dependencies and
executable checks, injected cross-home SillyTavern links rejected, Bedrock
overrides moved to real pinned-pi `inferenceConfig`, and all new front/smoke
fixtures switched to real `bin/trash` cleanup. Two initial spec observations on
marker fallback and launcher resume were withdrawn after comparing the actual
reference bootstrap and plugin: `(!marker || sameContent)` adoption and
`select()` re-enabling a paused managed preset on an unchanged relaunch are the
recorded reference behavior; the extension itself stops both effects whenever
globally paused.

### Open gaps, platform matrix and ownership

| Platform | Status |
|---|---|
| macOS arm64 | Verified: synthetic extension/bootstrap/front suites and real pi 1.7.0 RPC loopback smoke passed |
| Linux | Not yet verified for these new hooks/front/bootstrap; Node tests ran only on macOS |
| WSL2 | Not yet verified |
| Native Windows / PowerShell | Not yet verified for SillyTavern; existing experimental PowerShell entry was untouched |

No real user preset, external provider call, Linux/WSL2/Windows runtime, Docker
environment or full cross-platform completion was tested or claimed. Deletion
through the real host trash was exercised by the existing store suite; the new
command suite uses a fixture trash double and the front preflights the real helper.
Pre-existing dirty `.env.example`, `.gitignore`, `assets/permission-modes.json`,
`bin/pi-agent.ps1` and `test/windows-launcher.test.mjs` were untouched and are not
part of this ticket's commit. No full-migration completion is claimed; later
tickets retain their own status.
