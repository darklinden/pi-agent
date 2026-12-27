# 0025. Audit delivery is not full migration acceptance

- Status: accepted
- Date: 2026-12-26
- Relates to: [0008](0008-full-migration-scope.md), [0016](0016-acceptance-seams-are-per-home-and-hermetic.md), [0024](0024-third-party-plugins-require-pinned-security-review.md)

## Context

The migration audit reports real unfinished work: pending Blender coverage, unverified managed artifacts and platform cells without accepted runtime evidence. ADR-0016 defers WSL2 and native Windows and requires honest per-home evidence; ADR-0024 makes missing or stale security review blocking. Those decisions correctly keep full migration acceptance unreachable today.

A single `complete` flag and a strict exit code described the acceptance verdict but did not name the separate question of whether the audit itself had produced a complete, honest report. Ticket 25 treated both questions as one, so real gaps made the delivery of their audit indistinct from migration acceptance.

## Decision

- **Full migration acceptance** is `accepted` only when `auditDelivery` is `delivered`, every required audit check passes, every one of the 29 reviewed reference entries has status `pass`, and the platform matrix has `evidenceAccepted: true` with all 28 cells in state `supported and tested`. Every other case is `not-accepted`.
- **Audit delivery complete** is `delivered` when all 17 baseline checks, all 29 reviewed reference entries with their reviewed classifications and states, and all 28 matrix cells were actually accounted for with known statuses and self-consistent conclusions. Extra failure diagnostics are allowed only for their defined purposes and cannot replace a missing baseline check. Missing domains, duplicate or malformed entries, or unknown states are `not-delivered`.
- Honest diagnosis of real gaps, unverified references, rejected or stale runtime evidence, or blocked security checks does not prevent `delivered`. It never counts toward `accepted`: accepted residual risk is not eliminated risk, and static, dry-run, manifest, pinned-blob or hermetic checks cannot promote runtime evidence.
- The report keeps schema `pi-agent.migration-audit.v1` and the `complete` legacy alias. `conclusions.fullMigrationAcceptance` and `conclusions.auditDelivery` are the two formal verdicts; `complete` is only an alias for `fullMigrationAcceptance === "accepted"`. The exported pure function `deriveAuditConclusions` is the single derivation source.
- The CLI keeps the default gate and `--gate full-acceptance` strict. Only explicit `--gate audit-delivery` may exit `0` for a delivered report, including one with gaps or unverified items. Both gates return the same report, and human output names both conclusions. Invalid arguments, unreadable or syntactically unparseable evidence, or a failure that prevents constructing or rendering the report exit `2` with empty stdout and one stable prefixed diagnostic instead of a stack; the public API may still throw. A normal report, including `not-delivered`, is classified by the gates rather than treated as a thrown failure. Structurally invalid but readable evidence is rejected inside the normal report and promotes no cell. `not-delivered` is non-zero under both gates.
- This decision clarifies ADR-0016 and ADR-0024 without relaxing either. It does not change platform allowlists, runtime-evidence schema or admission, reviewed security pins, raw evidence bytes, scanner rules, manifests or coverage. A ticket may be resolved only for its explicit audit-delivery scope when its independently reproduced report is delivered and its verification and governance obligations are met; that scoped closure neither resolves tickets 29–35 nor claims full migration acceptance.

## Consequences

A delivered report remains useful and reproducible while the migration is not accepted, and an explicit delivery gate can govern audit work without becoming a release gate. A delivered verdict must never be reported as migration completion, platform verification or security acceptance. Full acceptance remains deliberately unreachable while the recorded gaps, unverified artifacts, deferred platforms or rejected evidence stand.
