# Purge home-owned rules and personal skill library

Type: task
Status: resolved
Blocked by: 18

## Outcome

Purge manages multiple rule documents and safely imports/lists/deletes home personal skills without touching project/global context.

## Scope

- Rule store `<agentDir>/purge/rules/`, default prompt separate; create/list/enable/disable/delete; only enabled docs injected via hook. Never edits project AGENTS/CLAUDE or global pi state.
- Skill library imports folder/ZIP stored or Deflate/TAR/TGZ after path traversal/links/non-regular/size/count checks; install only into `<agentDir>/skills/`. List/delete only managed/displayed home skills; deletion OS trash.
- Commands/TUI dialogs for rule and skill operations; validate malformed archives without partial install. Red-team bundled skills excluded here.

## Verification

Synthetic rules and harmless archive fixtures: enable/disable ordering, traversal/symlink/oversize/entry-count rejection, atomic install, isolation from project/global dirs and trash deletion.

## Answer

Delivered the home-owned purge rule store and bounded personal skill library on
the pi-jailbreak capability, with slash-command and scripted TUI dialog
operations. The implementation is pi-native and standalone; it does not read or
edit project instructions, global pi configuration, global skills, the
permission rule table or bundled redteam skills.

### Delivered behavior

- **Rules:** `assets/purge-rules.mjs` owns private
  `<agentDir>/purge/rules/<id>.md` documents (256 KiB maximum) and separate
  `<id>.json` enable metadata. Creation is disabled by default; ids are bounded
  and reject the reserved name `state`; metadata, document and state-root
  symlinks or malformed metadata fail closed without following external
  targets or overwriting them. Reads recheck the size bound, not only writes.
  `assets/purge-extension.mjs` injects only enabled nonblank documents, sorted
  bytewise by id as `purge_rule:<id>` custom system-prompt sections while the
  master purge switch is on. `purge_inject` remains the first injected section
  when its layer is enabled and nonblank, existing custom sections survive,
  and `purge_boost` remains the final section. A rule-layer read failure warns
  and omits rules without disabling the independent base injection/boost.
  Rule creation, edits, toggles and deletion carry `rule_create`,
  `rule_edit`, `rule_enable`, `rule_disable` and `rule_delete` audit records.
  Deletion moves the document and present metadata together to OS trash.
- **Personal skills:** `assets/purge-skills.mjs` publishes frozen limits of
  12 MiB archive, 50 MiB unpacked payload and 200 entries. Imports accept a
  regular folder or ZIP/TAR/TGZ/`tar.gz` archive, validate all frontmatter
  (`kebab-case` name up to 64 characters and nonempty description up to 1024
  characters), duplicate ids and conflicts before creating home state, and
  install only regular files/directories into `<agentDir>/skills/<id>/` plus
  managed records in `<agentDir>/purge/skills.json`. A top-level `SKILL.md`
  owns its archive; otherwise validated nested bundle roots are installed.
  ZIP supports Stored and Deflate entries and checks path normalization/length,
  external modes, encryption/unsupported methods/ZIP64/multi-disk geometry,
  local headers, declared/actual sizes and CRC32, including invalid Deflate
  whose declared output is zero. TAR handles PAX path/size records and GNU long
  names while validating checksums, padding bounds, truncation and trailing data and
  rejecting links, PAX `linkpath`, devices, FIFOs and non-regular types.
  Folders reject root/child symlinks, bound depth/count/bytes and cannot
  overlap the home skills directory. Installation uses private staging under
  the `0700` home skills root, `0600` files, canonical renames and an atomic
  manifest update; rollback failures are reported rather than swallowed.
- **Listing and deletion:** listing reads only the home `skills/` root without
  following symlinks. Manual home bundles and flat `.md` skills can be shown
  as unmanaged/invalid and are never adopted or deleted, including a manual
  skill named `constructor`. Project `.pi/skills`, global `~/.agents/skills`
  and `<agentDir>/redteam/skills` are excluded. Deletion requires a valid
  canonical id in the manifest and a still-real directory at its canonical
  destination. The manifest is updated before invoking the repository
  `bin/trash`; nonzero exit, spawn failure, false success with the directory
  remaining, or a replaced/symlinked destination is refused. Failed trash
  restores the previous manifest bytes; a manifest restoration failure is
  reported as a compound rollback error. Successful deletion audits
  `skill_delete`; successful import audits `skill_import`.
- **Commands and TUI:** `/purge rules` exposes
  `list|show <id>|create|new|add <id>|edit <id>|enable <id>|disable <id>|delete <id> [--confirm]`;
  `/purge skills` exposes `list|import [path]|delete <id> [--confirm]`.
  Rule create/edit/delete and skill delete use pi TUI dialogs with
  cancellation/no-write semantics; no-argument calls open scripted-select
  menus when a UI is available and otherwise fall back to listing. Explicit
  destructive calls confirm interactively or require `--confirm` in
  non-interactive mode. Malformed input fails with command error guidance.
  Completion, help and status were extended without changing existing
  `/purge on|off|show|edit|reset|audit` behavior.
- **Packaging and docs:** `assets/home-extensions.mjs` and
  `bin/pi-jailbreak` preflight the new runtime modules. `README.md`,
  `GLOSSARY.md` and `assets/purge/NOTICE.md` document paths, commands, limits,
  ownership, ordering and adapted-reference attribution.

### Verification

- `node --test test/purge-library.test.mjs`: 21/21 pass. New synthetic tests
  cover rule validation, ordering and master/layer gating, project/global
  isolation, corrupt/symlinked/oversized state, real trash deletion and
  failing/lying trash helpers; stored/Deflate ZIP, TAR/TGZ/`tar.gz`/folder
  imports including nested resources, PAX and GNU long names; traversal,
  absolute/drive, duplicate, unsafe Windows names, overlong paths, links,
  devices/FIFOs, encryption, unsupported method, CRC/size/local-header
  mismatch, zero-length Deflate, truncation and malformed archive rejection
  without writes; custom size/count/bomb limits; atomic mixed/invalid imports
  and destination conflicts; manual/prototype-named/project/global/redteam
  isolation; real OS-trash deletion on macOS; tampered roots/destinations;
  restoration on failing/lying trash helpers; direct slash commands and
  scripted rule/skill TUI menus, cancellations and refusal without `--confirm`.
- `node --test test/purge-extension.test.mjs`: 16/16 pass, including the
  expanded real-front fixture checkout and preflight. It remains a mock-pi/fake
  launcher handoff, not a real-pi RPC run.
- Combined focused run `node --test test/purge-extension.test.mjs test/purge-library.test.mjs`:
  37/37 pass.
- Final `node --test test/*.test.mjs`: 359 tests, 354 pass, 5 skipped (existing
  PowerShell cases because `pwsh` is unavailable), 0 fail.
- `node --check` on the authored/changed modules and tests,
  `zsh -n bin/pi-jailbreak`, `git diff --check`, and
  `bin/comment-remover assets/purge-rules.mjs assets/purge-skills.mjs assets/purge-commands.mjs assets/purge-extension.mjs test/purge-library.test.mjs`
  (0 comments, no files changed) passed.
- Read-only Standards and Spec reviews were run in parallel. Actionable
  findings were fixed and re-tested before the final suite: prototype-named
  manual skills (`constructor`) could be misclassified as managed/deleted;
  zero-length declared Deflate skipped decompression validation; overlong path
  segments could create an empty skills root before staging failed; oversized
  on-disk rule documents were read/injected without the write cap; rule-create
  metadata failure cleaned a published document with unlink instead of OS
  trash; and skill install/delete rollback failures were silently swallowed.
  Internal unpublished staging/temp cleanup uses `unlink`/`rmdir`, consistent
  with the existing `purge-store.mjs` atomic-write convention; user-visible
  rule/skill deletion uses `bin/trash`.

### Honest boundaries

- Verified on macOS arm64 only with synthetic archives, isolated gitignored
  `tmp/` homes and mock pi UI/event contexts. Successful command/TUI tests use
  scripted selectors/editors/confirmations, not a live pi TUI or a model.
- Successful deletion tests move real home-local synthetic bundles through the
  repository `bin/trash` to the host OS trash on macOS. Native Windows,
  WSL2 and Linux runtime behavior of this slice remain not yet verified; the
  POSIX helper/trash semantics and mode bits were not exercised there.
- Imported bundle placement and manifest ownership are verified, but no
  real-pi skill-discovery/reload, real model invocation or tool execution using
  an imported personal skill was run. Redteam bundled-skill selection and
  redteam modes are out of scope and remain unverified/pending.
- Owned snapshots/revert/prune, unrestricted mode and the wider command surface
  remain pending tickets 20-26. This resolution is a capability slice, not
  complete migration.
