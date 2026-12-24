# Cross-home isolation, platform matrix and full parity audit

Type: task
Status: needs-info
Blocked by: 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26

## Outcome

The full migration is independently audited against reference entries/homes and honestly accepted or left unverified per platform.

## Scope

- Run complete fixture matrix for all six homes: only shared plumbing + owned capability; dry-run ordered argv; broken links/fail-loud; old state backup/no auto-delete; no DSH runtime imports/paths/commands anywhere in shipped target.
- Audit every reference `bin/dsh-*` entry, non-DSH copied/built/downloaded tool, every home capability and three plugin surfaces against evidence or explicit ADR exclusion. Confirm purge/redteam manifests counts and license notices; Blender manifest counts.
- Confirm security-review records cover the exact shipped commits, locks and downloaded digests and that all blocking findings from ticket 26 are fixed; stale/missing review or residual risk without explicit maintainer acceptance blocks completion.
- Offline macOS runtime smoke each home. Linux container/CI smoke only if available. Deferred WSL2/native Windows and Windows sandbox confinement stay unverified/unsupported. Record each matrix cell.
- Append final completion record with exact commands/results/gaps; only then set resolved and update map. No subset claim.

## Verification

Full hermetic suite, available runtime smokes, parity/security audit checklist and final `git diff --check`; record missing external prereqs as unverified cells.
