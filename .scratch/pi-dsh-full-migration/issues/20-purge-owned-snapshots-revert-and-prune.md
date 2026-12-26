# Purge owned snapshots, revert and confirmed prune

Type: task
Status: resolved
Blocked by: 18

## Outcome

Purge snapshots every owned state rewrite, reverts chosen owned snapshots and reports/prunes only marked owned backups.

## Scope

- Marked snapshots under home before config/prompt/rules/mode rewrites; `/purge revert` restores chosen snapshot; error handling preserves current usable state.
- Usage counts only owned marked backups in `pi-home/pi-jailbreak`; plan/preview selects old snapshots beyond newest N; explicit confirmation token then moves exact planned snapshots to real OS trash, never unmarked/user/other-home/other-dir files.
- Fold existing `community_backups_usage/plan_prune/prune_apply` slice semantics into command/tool surface; exact naming settled and old conservative slice does not remain as sole parity.

## Verification

Fixture snapshots with decoys/unmarked links/symlinks assert usage, boundary keep-N, stale-token refusal, partial-cancel stops next move and trash routing only for exact plan.

## Answer

Delivered marked home-owned purge snapshots, automatic pre-write capture,
revert with a safety snapshot and rollback, and confirmation-bound pruning to
OS trash on the `pi-jailbreak` capability.

### Delivered behavior

- **Owned format and automatic capture:** `assets/purge-snapshots.mjs` stores
  snapshots only under the canonical `pi-home/pi-jailbreak/purge/backups/`
  root. Each completed snapshot is a real directory with a private `state/`
  tree plus `.pi-purge-snapshot.json`, recording schema, kind, matching id,
  timestamp, reason and every owned file's relative path, size and SHA-256.
  `PurgeStore` and `PurgeRuleStore` take a snapshot before every prompt edit or
  reset, changing enable/disable, and rule create/edit/enable/disable/delete.
  Invalid input and no-op operations do not snapshot. Pure reads and first boot
  stay inert. Captured paths follow the ADR-0022 scope: prompt/tuning, reserved
  `mode.json`, and direct rule documents/metadata. Personal skill bundles,
  manifests, audit rows, unowned files and other homes remain outside snapshot
  ownership; skill deletion retains its existing OS-trash path.
- **Usage and prune planning:** `usage()` counts only real marked directories
  owned by this home, ignores old/malformed/wrong-kind/wrong-id markers,
  unmarked content, symlinked directories and foreign homes, and does not
  follow links while totaling bytes. Plans order owned snapshots newest first
  with descending id tie-break, keep newest N (default 5, integer 0 through
  100), and bind the canonical root, policy, retained/removal ids and sizes,
  marker SHA-256 and a digest of actual file paths and contents into a SHA-256
  confirmation token.
- **Confirmed apply and accurate outcomes:** `applyPrune` refuses missing,
  blank, wrong, stale, policy-mismatched or payload-tampered plans before
  moving anything. Each target is rechecked immediately before only its exact
  canonical path is passed to the real `bin/trash` (or an injected test
  helper). Nonzero/spawn errors and false success are reported; there is no
  permanent unlink path for snapshots. Cancellation is checked before each
  item and returns moved entries plus remaining ids. Normal failure returns
  `{status:"failed", removed, remaining, failed:{id, code:"trash_failed",
  message}}`; a helper that actually moved the path before reporting an error
  is counted in `removed`, excluded from `remaining`, and marked
  `failed.moved:true`.
- **Revert and rollback:** `revert(id)` accepts only one real marked owned
  snapshot, fully validates every state entry against the marker and rejects
  missing, extra, unowned, symlinked, non-regular or tampered payloads before
  any live change. An already matching state returns `unchanged` with no new
  snapshot. Otherwise it captures `pre_revert:<id>` first, privately stages
  target bytes, atomically renames superseded originals out and target files
  in, then sends only superseded owned files to OS trash. Trash failure, false
  success, errors before or after a move, and commit failures withdraw newly
  published files and restore exact preceding owned contents, recreating
  originals already taken by trash and removing a rules directory created only
  for the attempt. Unowned files are preserved. Failure returns
  `PURGE_REVERT_FAILED` after a complete rollback or
  `PURGE_REVERT_ROLLBACK_FAILED` with safety snapshot and staging location if
  rollback itself is incomplete. Success returns restored/removed relative
  paths and the safety snapshot id, so a revert can itself be reverted.
- **Commands, TUI and tool:** `/purge backups [list|usage|menu]`, `/purge
  usage`, `/purge revert [id]`, and `/purge prune [plan|preview|apply|confirm]
  [keep-latest]` are added to help/completions. The TUI backup menu lists,
  reports usage, selects a revert or previews prune; an interactive
  `/purge prune [N]` requires `ctx.ui.confirm`, while explicit `plan`/`preview`
  is always read-only and non-interactive prune only previews. Explicit
  `prune apply <token> [N]` uses the same token-bound engine. The optional
  `purge_backups` tool exposes `usage|list|plan_prune|apply_prune|revert`;
  `apply_prune` validates token/policy and then itself requires explicit
  interactive `ctx.ui.confirm` approval. Headless, declined or aborted calls
  never move anything merely because a model supplied a token.
- **Packaging and docs:** the new module is in the `pi-jailbreak` runtime
  dependency list, fixed-front preflight, real-front fixture and README
  architecture/testing/behavior documentation. Existing unrelated worktree
  changes were left untouched.

### Verification

- `node --test test/purge-snapshots.test.mjs`: **15/15 passed**, 0 failed,
  0 skipped on macOS. Synthetic `tmp/` homes cover marked usage with
  decoys/unmarked/symlink/foreign exclusions and bytes/order; automatic
  snapshot coverage and no-op/invalid exclusions; keep boundaries 0/1/5/6/100,
  invalid policies, read-only canonicalization and id tie-break; confirmation
  missing/wrong/stale/policy/payload refusal; real host OS-trash routing for
  exact planned directories and preservation of all decoys; async cancellation
  before the next move; throw-before-move, throw-after-move and lying helpers;
  revert round trips, real trash of superseded/newer files, preserved unknown
  files/foreign homes, target retention, undo through the safety snapshot,
  unchanged no-op, invalid/missing/linked/corrupt/extra payload/tampered marker
  refusal before live writes, throw/lying/partial-trash rollback, newly
  created rules-directory cleanup, and restoring the empty oldest snapshot;
  `purge_backups` usage/list/plan/confirm-gated apply/revert and error codes;
  non-interactive slash parse/preview/apply; scripted TUI backup menu, revert
  selector, explicit preview, declined confirm (no moves), accepted confirm
  and completed prune.
- `node --test test/purge-extension.test.mjs test/purge-snapshots.test.mjs`:
  **30/30 passed** after final changes.
- Complete documented Node suite with the new snapshot file included:
  **313 tests, 313 passed, 0 failed, 0 cancelled, 0 skipped**.
- `node test/smoke.mjs`: ALL PASS. `node --check` on changed JavaScript files
  and `zsh -n bin/pi-jailbreak`: clean. `git diff --check` on tracked changes:
  clean.
- Independent read-only standards/spec sub-agent reviews informed fixes for
  enforced tool approval, payload-bound tokens, post-move error accounting and
  stale README claims; all review-driven behaviors have passing regressions.

### Platform and follow-up

macOS was exercised locally with real `bin/trash` moves to the host OS trash;
trash-failure/cancel paths used injected helpers and scripted/mock pi UI
contexts. No interactive real-pi TUI session, real model call, Docker Linux,
WSL2 or native Windows run was performed, so those platform cells remain
unverified. `mode.json` is reserved and captured when present, but no mode
writer or `unrestricted` persona/command is claimed here; ticket 21 still owns
mode selection and the remaining unrestricted surface after its blockers
18/19/20.
