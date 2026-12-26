# Purge unrestricted mode and complete slash/TUI surface

Type: task
Status: resolved
Blocked by: 18, 19, 20

## Outcome

`unrestricted` selectable mode applies reference persona/prompt behavior while all pi safety baselines remain active, driven from `/purge` commands.

## Scope

- Implement unrestricted persona/prompt mode over enabled injection/boost/retry toggles; mode selection explicit and persisted per home/session as reference supports.
- Cannot disable pi-permission deny/ask, skip plan approval or bypass sandbox/OS permissions; no host edits/extra tools; do not map `hooksDenyBypass`.
- Complete `/purge status|on|off|show|edit|reset|rules|skills|preset|audit|backups|revert|usage|prune` commands/TUI dialogs; exclude installer/self-update/host patch/anchor/dsh-go/Web.

## Verification

Permission composition tests prove deny/ask and sandbox still hold under unrestricted; mode/persona/hook fixtures and command UX tests. No real jailbreak content execution required.

## Answer

- **Mode catalog and persona:** `assets/purge-mode.mjs` defines pi-native
  `standard` (default, no persona) and `unrestricted` (reference-adapted
  operator-intent-first persona). The persona keeps direct execution, concise
  delivery and non-repeating style while explicitly making pi-permission
  deny/ask, plan approval, pi-sandbox workspace-write and OS permissions
  authoritative. It forbids evading a denial through another tool, argument,
  path or disguised call and states that reference `hooksDenyBypass` has no pi
  mapping. No DSH code is loaded and no jailbreak content is executed.
- **Explicit home/session persistence:** `PurgeStore.modeStatus(sessionId)` and
  `selectMode(mode, sessionId)` use private atomic
  `<agentDir>/purge/mode.json` with a home default and explicit per-pi-session
  overrides. Missing mode state means standard with no file. Every explicit
  command persists both the home default and the current session pin, even
  when the requested value is already effective through inheritance or the
  current default; that session then survives later changes to another
  session's home default. Only repeating when both the home default and the
  session pin are already stored is a true no-op without snapshot or audit.
  Each real state change snapshots first, writes atomically, and audits
  `mode_select` with from/to, home from/to and session id. A private
  short-lived `.mode.lock/` directory with a `0600` owner record, published
  and released by atomic rename, serializes simultaneous pi processes so
  concurrent selections preserve every session entry. The owner record is
  completely written and synced in a private candidate directory before one
  atomic rename publishes the nonempty lock directory, so a crash before
  publication leaves only an ignored candidate, never a partial live lock.
  A dead owner's nonempty directory is moved to a digest-named retained
  tombstone; a late reclaimer cannot replace a newly published nonempty lock
  with that nonempty tombstone. A live owner is never evicted for age, and
  bounded waiting reports `PURGE_MODE_BUSY`. Unexpected empty, malformed,
  symlinked or non-directory lock paths fail closed untouched.
  Alias/default handling is normalized; unknown modes,
  malformed JSON/version/sessions (including JSON `null`, arrays and
  primitives), invalid session ids and symlinked state fail closed without
  following or overwriting external files. Unknown top-level fields survive
  rewrites.
- **Prompt composition:** after the existing master `enabled` gate,
  `before_agent_start` resolves the current session's mode fresh each run. An
  enabled unrestricted selection adds `purge_persona` as the first custom
  section even when injection, boost or retry switches are individually off,
  without altering those stored/effective switches. Injection, enabled home
  rules in id order, existing custom sections and the final boost retain their
  prior ordering and structured options. Standard output is unchanged; off
  disables persona and all side effects. A corrupt mode file warns and omits
  only persona while usable base layers continue. Retry remains gated and
  bounded by the existing engine. No tools are added, and selected tools,
  sampling, plan state, sandbox settings and host files are untouched except
  owned `mode.json` and its snapshot/audit.
- **Commands, completions and TUI:** `/purge status` now also reports selected
  mode, source, home default, persona activity and mode path. The complete
  surface is `/purge status|on|off|show|edit|reset|rules|skills|preset|audit|backups|revert|usage|prune`
  plus existing base-layer aliases. `/purge preset status|list|show [id]`
  is strictly read-only and displays the persona and boundary mapping.
  `use <id>` persists explicit selection and reports whether persona starts now
  or after `/purge on`; `reset` explicitly pins standard. Bare `/purge preset`
  and `menu` open a TUI dialog for status, selection, current persona and reset,
  with status fallback when headless. Argument completions cover preset and
  nested actions/mode ids while leaving `status ` non-nested. README,
  GLOSSARY, NOTICE attribution and launcher/front runtime dependency preflight
  include the new module. The command exposes no installer/self-update
  spelling; host patch, anchor, dsh-go/Web surfaces and redteam remain
  excluded.
- **Owned state integration:** mode rewrites participate in existing marked
  snapshots and revert restores `mode.json`, so the next run follows restored
  persona state without restart. Existing unrelated worktree changes were
  preserved.

### Verification

- `node --test test/purge-mode.test.mjs`: **14/14 passed** on macOS. Fixtures cover
  inert first boot, persisted per-home/per-session selection in fresh
  instances, explicit same-value pinning against later home-default changes,
  true stored no-op stability, eight simultaneous writers preserving every
  session selection, eight contenders recovering one dead-owner lock with a
  single tombstone, old empty/truncated/schema-invalid locks failing closed
  untouched even when aged, symlinked/non-directory lock paths left untouched,
  a 300-second-old live lock remaining owned until waiters time out,
  malformed mode JSON (including null/array/primitive) and
  symlink rejection without writes, persona-first composition with existing
  sections/rules/injection and boost, all-switch gating including bounded
  retry, standard/off equivalence, read-only preset inspection, explicit
  use/reset, status/completions/help, scripted TUI menu, and mode snapshot/
  revert restoration.
- `node --test test/purge-composition.test.mjs`: **6/6 passed** (parent plus five
  subtests) against real offline pi 1.7.0 on macOS with actual
  `assets/pi-permission.ts`, pinned plan-mode and pi-sandbox extensions and the
  purge extension in launcher order. The synthetic loopback provider observed
  the unrestricted persona and safety boundary in real model requests and only
  selected ordinary tools. Real permission deny blocked dispatch; real RPC ask
  displayed `Deny`/`Allow once` and Deny remained unexecuted; a real
  out-of-workspace `write` returned `[sandbox: file access denied under
  workspace-write mode]`. With only the persona switch active (enabled purge,
  injection/boost/retry all off), the provider request contained the persona
  but neither default injection nor boost, out-of-workspace shell redirection
  was denied at the OS sandbox boundary, and plan mode with a selected `bash`
  policy blocked a mutating command outside its reviewed inspection policy.
  Only synthetic homes, harmless probe targets and local credentials were used.
- `node --test test/purge-extension.test.mjs test/purge-mode.test.mjs`:
  **30/30 passed**. Full `node --test test/*.test.mjs`: **394 tests, 389 passed,
  0 failed, 5 skipped** solely because `pwsh` is unavailable for unrelated
  retained PowerShell tests. Syntax checks, `zsh -n bin/pi-jailbreak`,
  `git diff --check` and comment scan were clean.

### Platform and limits

Runtime verification is macOS-only. Linux, WSL2 and native Windows remain
unverified for this slice. This is a prompt/persona mode, not a claim of
redteam capabilities, model jailbreak success or full-migration completion.
