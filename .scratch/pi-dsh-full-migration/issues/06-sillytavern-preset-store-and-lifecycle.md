# SillyTavern preset store and full lifecycle

Type: task
Status: resolved
Blocked by: 02

## Outcome

The pi-owned SillyTavern extension imports, stores, edits, exports, archives/restores and confirms deletion of presets with reference fidelity.

## Scope

- Implement ST AI Response Configuration normalization: prompts/order groups, enabled/marker rules, sampling fields and original JSON; never character cards, worldbooks, chats or extensions.
- Home-local store `<agentDir>/sillytavern-presets/` with atomic temp + `.bak`; multiple presets, select/use, full edit/save/save-as, ST-compatible export/re-import, archive/restore and preview without model call.
- Global pause state, active-preset stop on archive/delete/pause; confirmed delete unavailable in app and files move to OS trash only. No DSH plugin-data or external store override.

## Verification

Synthetic harmless presets test round-trip unknown-field preservation, order/macro rules, save/export/re-import, archive/restore, pause and deletion semantics. No real user presets in tests.

## Answer

### Delivered slice and public entry

`assets/sillytavern-presets.mjs` is the pi-owned SillyTavern preset normalization,
private home-local persistence and lifecycle engine for the next pi extension slice.
It exports `SillyTavernPresetStore`, `SillyTavernPresetError`,
`resolvePresetStorePaths`, `renderPresetPrompt`, `effectiveRequestOverrides` and
`exportPresetDocument`.

The store is constructed with an explicit `agentDir`. It reads no DSH path, uses no
relocation environment variable, and writes only `<agentDir>/sillytavern-presets/`:
`presets.json`, `presets.json.bak` and immutable original JSON per preset under
`originals/<id>.json`. Directories are tightened to `0700`, files use `0600`, and
symlinked store roots, state/backup files or originals directories fail with
`STORE_DIRECTORY_UNSAFE` or `STORE_FILE_UNSAFE` instead of escaping the home.

### Preset model and fidelity

- Import accepts plain SillyTavern AI Response Configuration JSON exposing a
  non-empty `prompts` or `prompt_order` array. Objects without either array reject
  extension-only, TavernHelper-shaped and other foreign JSON; explicit
  `chara_card…` specs, worldbook `entries`, chat `messages` with chat metadata and
  top-level `regex_scripts` reject even if a `prompts` array is added. Unknown plain
  fields beside a real preset payload remain preservable. Invalid JSON, oversized
  payloads and presets whose two recognized arrays are both empty reject before a
  write. An exported blank preset (`prompts: []` with one empty `prompt_order`
  group) remains importable for the save-as/blank round-trip.
- Normalization keeps prompts, unique identifiers, names, roles, contents, enabled
  and marker flags, system-prompt/injection fields, `prompt_order` groups and
  selected group index. With no `prompt_order`, one fallback group follows the
  original prompt order. Unknown identifiers, duplicate entries, invalid roles and
  out-of-range values are normalized deterministically.
- Sampling supports `temperature`, `maxTokens`/`openai_max_tokens` and the editable,
  export-only `openaiMaxContext`, `topP`, `topK`, `topA`, `minP`,
  `frequencyPenalty`, `presencePenalty`, `repetitionPenalty` and `seed`.
  `apply.temperature` and `apply.maxTokens` are separate switches.
  `effectiveRequestOverrides()` and `store.requestOverrides()` can return only those
  two fields; no other sampling value can become a request override.
- Configured `{{user}}` and `{{char}}` macros replace only when non-empty.
  `{{trim}}`, `{{//…}}`, `{{setvar::k::v}}`, `{{getvar::k}}`,
  `{{addvar::k::v}}` and `{{incvar::k}}` follow the reference three-pass scanner and
  variable-state semantics. `{{trim}}` and comments erase only their token, the
  final rendered block is trimmed, and `getvar` values expand recursively up to the
  reference depth; nested helper arguments are not recursively rewritten, matching
  the reference. Unknown macros remain verbatim. Marker, prompt-disabled,
  entry-disabled, whitespace-only and comment-only prompts inject nothing and do not
  count as effective prompts.
- Preview calls `renderPresetPrompt()` entirely locally. It accepts an optional
  unsaved patch, returns exact one-section System Prompt text, character count and
  effective prompt count, persists nothing and makes no model call.
- The stored editable model contains no `raw`. Export reads the immutable original,
  merges edited name, prompts, order groups and sampling fields, explicitly writes
  prompt `enabled`, regenerates `prompt_order` and deletes cleared recognized
  sampling keys while retaining unknown top-level and per-prompt fields, including
  unknown fields on duplicate identifiers that normalization renamed with `#2`.
  Re-import reproduces exported prompts, order groups, sampling values and unknown
  fields. `apply` switches, user/char macros and `selectedOrderIndex` are app state
  rather than ST fields: export does not write them, re-import recomputes `apply`
  defaults from the sampled values, resets macros to empty and selects the first
  order group.

### Store, lifecycle and deletion semantics

- `getState`, `getPreset`, `getActivePreset`, `requestOverrides` and `getState`
  summaries expose public data without raw JSON. `importPreset` adds presets without
  silently replacing the active selection; duplicate names receive deterministic
  suffixes.
- `savePreset` supports full or partial edits of name, prompts, order groups,
  selected group, all sampling fields, apply flags and macros. `saveAsPreset`,
  `duplicatePreset` and `createPreset` create independent records and original files
  without modifying the source or active selection.
- `selectPreset` activates a non-archived preset and resumes effects.
  `pause` keeps the selected id but makes `getActivePreset()` return `null` and
  `requestOverrides()` return `{}`; `resume` restores effects. `archivePreset`
  immediately clears an active selection and stops effects; `restorePreset` makes an
  archived preset selectable again without silently reselecting it. All state
  transitions survive reopening the store.
- State persistence writes unique temporary files with `fsync`, renames each
  atomically and maintains the previous state in `.bak`; a successful mutation
  leaves no temporary file. Before writing, it snapshots the previous live bytes and
  the previous backup. If replacement of live state fails after the backup was
  written, the previous backup is restored atomically and the previous live state is
  untouched. A new original from a failed import is sent to the OS trash, and a
  failed delete restores the original bytes after rolling back the backup.
  Cross-file updates are compensated rather than one filesystem-wide transaction;
  the compensation writes themselves could fail if storage stops accepting writes.
- `deletePreset(id, { confirm: true })` is the only deletion API. Missing, false or
  alternative confirmation values fail with `DELETE_CONFIRMATION_REQUIRED` before
  reads, trash calls or writes. A confirmed delete validates the regular original,
  moves it to the real OS trash using the repository `bin/trash`, clears active
  selection if it was active, and replaces backup and live state by atomic renames
  with rollback so both contain no deleted id/name. The app has no undelete path after deletion;
  `PRESET_NOT_FOUND` is returned for get/preview/export/select/restore/delete.
  If the trash helper fails or falsely reports success while the original remains,
  `TRASH_FAILED` is raised and the live state, backup and original stay intact.

### Verification

- `node --test test/sillytavern-preset-store.test.mjs`: **11 passed, 0 failed, 0
  skipped** on macOS. Cases use only synthetic harmless presets in explicit `tmp/`
  homes and cover: explicit-home import/ignore of `DSH_SILLYTAVERN_PRESETS_DIR`;
  non-AI artifact rejection including disguised artifact markers and mixed foreign
  payloads; fallback and explicit ordering; marker/disabled/comment
  filtering; all supported macros including unknown preservation; full/partial save
  and `.bak`; preview without persistence; select/pause/resume/archive/restore;
  two-field-only request overrides; export/re-import unknown-field fidelity
  including duplicate normalized identifiers;
  save-as/duplicate/blank creation; real OS-trash deletion; failing and false-success
  trash doubles preserving state; an injected live-state rename failure rolling back
  backup and original; symlink rejection and private modes.
- The real deletion case invoked the copied `bin/trash` on a synthetic original.
  The original disappeared from the store and its exact JSON bytes were observed in
  the host macOS Trash under a suffixed name derived from that UUID.
- `node --check assets/sillytavern-presets.mjs` and
  `node --check test/sillytavern-preset-store.test.mjs`: exited 0.
- `node --test test/*.test.mjs`: **128 tests, 123 passed, 0 failed, 5 skipped**
  (the five pre-existing PowerShell cases skip because `pwsh` is unavailable).
- `node test/smoke.mjs`: **ALL PASS**. Pinned rule engine `node --test`:
  **41 passed, 0 failed**.
- Reference source `third-party/dsh-sillytavern-presets` was inspected read-only at
  `ee6edd916c005c92b180531e7d406dd4aef0335f`; no DSH code was imported, linked or
  executed. All tests used synthetic data, no real user preset, credentials, model
  call, network or web server.

### Platform states

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64 host, Node v26.15.0. New suite 11/11 with real host OS-trash observation and injected persistence-failure rollback; full Node suite 123 passed / 0 failed / 5 PowerShell skips; smoke ALL PASS; rule engine 41/41; syntax checks passed. |
| Linux | not yet verified | No Linux host or container run was performed. Node-only macOS evidence is not Linux platform acceptance. |
| WSL2 | not yet verified | Deferred by platform policy; no WSL2 host was exercised. |
| Native Windows | not yet verified | No native Windows host was exercised; symlink tests were macOS-only. |

### Open gaps, approved exceptions and decision references

- This ticket delivers the store/lifecycle engine only. Actual pi
  `before_agent_start`/`before_provider_request` hook registration,
  `/sillytavern …` commands and TUI dialogs, `bin/pi-sillytavern`,
  `PIA_SILLYTAVERN_*` bootstrap, the copied default preset asset and
  `launcher-import.json` adoption marker remain ticket 07. No user-visible
  SillyTavern launch or live pi request injection is claimed here.
- Real user presets, filesystem platform acceptance beyond macOS, and runtime
  launcher integration remain unverified as recorded above.
- Pre-existing dirty `.env.example`, `.gitignore`, `assets/permission-modes.json`,
  `bin/pi-agent.ps1` and `test/windows-launcher.test.mjs` were left untouched and
  are not part of this ticket's commit.
- No exception metadata is needed: ticket 02 is resolved and its recorded evidence
  satisfies ticket 06's only listed blocker. No full-migration completion is
  claimed.

### Next eligible ticket and remaining blockers

Ticket 06 is resolved. Ticket 07's listed blocker 06 is now satisfied, so it is the
next numbered delivery candidate; its existing `needs-info` record is not promoted
here. Tickets 07-26 retain their records until separately claimed and delivered.
