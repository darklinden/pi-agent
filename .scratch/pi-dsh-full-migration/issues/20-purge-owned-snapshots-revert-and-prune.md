# Purge owned snapshots, revert and confirmed prune

Type: task
Status: needs-info
Blocked by: 18

## Outcome

Purge snapshots every owned state rewrite, reverts chosen owned snapshots and reports/prunes only marked owned backups.

## Scope

- Marked snapshots under home before config/prompt/rules/mode rewrites; `/purge revert` restores chosen snapshot; error handling preserves current usable state.
- Usage counts only owned marked backups in `pi-home/pi-jailbreak`; plan/preview selects old snapshots beyond newest N; explicit confirmation token then moves exact planned snapshots to real OS trash, never unmarked/user/other-home/other-dir files.
- Fold existing `community_backups_usage/plan_prune/prune_apply` slice semantics into command/tool surface; exact naming settled and old conservative slice does not remain as sole parity.

## Verification

Fixture snapshots with decoys/unmarked links/symlinks assert usage, boundary keep-N, stale-token refusal, partial-cancel stops next move and trash routing only for exact plan.
