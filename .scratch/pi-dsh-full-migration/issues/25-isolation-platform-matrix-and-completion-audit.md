# Cross-home isolation, platform matrix and full parity audit

Type: task
Status: resolved
Blocked by: 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26

## Outcome

The current migration is independently and reproducibly audited against the reviewed reference, and the audit reports two distinct verdicts honestly: **audit delivery complete** says the prescribed audit domain was evaluated and accounted for; **full migration acceptance** says the strict acceptance predicate holds. This ticket is closed only for audit-delivery scope under ADR-0025. It does not claim full migration acceptance, completed delivery of tickets 29–35, verified platforms, newly acquired artifacts or removal of accepted residual risk.

## Scope

- Deliver a read-only, repeatable audit covering shared plumbing and six-home ownership, dry-run argv and no-write state, runtime-reference scanning, redteam and Blender manifests, Blender coverage, security pins/reviews, all reviewed reference entries, and the seven-row by four-platform runtime-evidence matrix.
- Preserve report schema `pi-agent.migration-audit.v1` and the legacy `complete` alias. Add `conclusions.fullMigrationAcceptance` (`accepted` / `not-accepted`) and `conclusions.auditDelivery` (`delivered` / `not-delivered`); `complete` is only an alias of full acceptance.
- Export pure `deriveAuditConclusions({ checks, referenceSurface, platformMatrix })` as the single verdict source. `delivered` requires all 17 baseline checks once with known statuses, all 29 reviewed reference entries once with reviewed classifications and known statuses, and all 28 cells with known states. Unknown, duplicated, malformed or missing accounts are `not-delivered`; legitimate failure diagnostics cannot replace baseline checks.
- `accepted` additionally requires a delivered report, every required check passing, every reference row passing, `evidenceAccepted: true` and every one of the 28 cells `supported and tested`. Real gaps, unverified references, rejected or stale runtime evidence, deferred cells, missing review or stale pins remain `not-accepted` even when the report was honestly delivered.
- Keep the default and explicit `--gate full-acceptance` strict. Only explicit `--gate audit-delivery` may exit `0` when the delivered report is not accepted. Both gates return the same report; human output names both verdicts. Invalid options or unreadable/syntactically invalid evidence exit `2` with empty stdout and `migration-audit:` stderr; help exits `0`; a legal `not-delivered` report is non-zero under both gates. A thrown failure that prevents constructing, rendering or writing a report is mapped at the CLI boundary to exit `2`, empty stdout and one stable trace-free `migration-audit:` line; the public API may still throw.
- Record the accepted clarification in ADR-0025 and align the specification, active migration guidance, glossary, tests and snapshot with observed output.

Non-goals: implementing tickets 29–35 or the three upstream-unimplemented ticket-15 operations; changing manifests, coverage, fixtures, pins, security reviews, accepted-risk decisions, scanner rules, platform allowlists, runtime-evidence schema/admission or existing evidence bytes; recollecting platform evidence or building/downloading real external artifacts. ADR-0025 clarifies ADR-0016 and ADR-0024 without relaxing them.

## Verification

- The migration-audit suite covers the real tree, pure positive and item-by-item negative verdict inputs, stale-evidence byte preservation and whole rejection, missing/stale/untracked security review, coverage/external-artifact anti-promotion, strict/delivery gates and errors, stable JSON and both human verdicts, structural `not-delivered`, and missing-root thrown failures across the default and both explicit gates.
- The feature implementation and follow-up CLI error-boundary fix were checked with the real audit, offline home-runtime smoke, the full root test set, the permission-rules submodule suite, smoke script and `git diff --check`. Exact commands and observed results are recorded below.

## Answer

**resolved only for audit-delivery scope; full migration acceptance remains not-accepted.**

### Final record identity and environment

- Date: 2026-12-26.
- Base before implementation: `7e57924cb38d67fa87fc407e1bbc6c1591901db4`.
- Feature implementation commit: `d560d0d3b00033c95ee854400bea478a873fa91d` (`feat(audit): separate delivery from full migration acceptance`), tree `0e2b78f8dc840659d3860d250df8b418b90a28ce`. Its scoped completion record and queue/glossary updates were committed as `8c270233e59ad0babc000d877fffd051350d5579`; those are historical identities, not the final code after review.
- Follow-up fix commit: `822a11e61ebfe67ae9ef48bdc738a15f6e2f2e2d` (`fix(audit): report CLI failures without stack traces`), tree `29d1f821f1d54bfbd5fe91419c5715caed63a9eb`. It adds the CLI top-level thrown-error boundary and T8 regression without changing report contents, verdict predicates, evidence admission or security logic. This updated completion record and the contract-doc notes are committed immediately afterward; the final code tree is the fix commit's tree, not `0e2b78f…`.
- Environment: macOS arm64 (`darwin`), Node `v26.15.0`; read-only reviewed reference checkout `../dsh-agent` at `981f45bfeea037580a66aedcadcc2b8ec6646a6e`.
- ADR-0025 is accepted by the maintainer for this clarification. No shipped asset or byte, existing runtime-evidence JSON byte, security review, pin, manifest, scanner rule or platform allowlist was changed by the implementation. Synthetic verdict fixtures exist only in memory; disposable clones/fixtures live under ignored `tmp/` and are moved to the OS trash.

### Exact commands and observed results

```sh
PYTHONDONTWRITEBYTECODE=1 node --test test/migration-audit.test.mjs
# exit 0; 13 tests, 13 passed, 0 failed, 0 cancelled, 0 skipped

PYTHONDONTWRITEBYTECODE=1 node --test test/home-runtime-smoke.test.mjs
# exit 0; 6 tests, 6 passed, 0 failed, 0 skipped; real offline pi through six real homes

PYTHONDONTWRITEBYTECODE=1 node --test test/*.test.mjs
# clean whole-suite rerun exit 0; 514 tests, 509 passed, 5 skipped, 0 failed
# the five skips are PowerShell cases because pwsh is unavailable, not platform passes

PYTHONDONTWRITEBYTECODE=1 node test/smoke.mjs
# exit 0; ALL PASS

cd third-party/pi-permission-rules && PYTHONDONTWRITEBYTECODE=1 node --test
# exit 0; 41 tests, 41 passed, 0 failed, 0 skipped

git diff --check
# exit 0; no output; final repository status clean after the documentation record
```

The T8 regression was observed RED before the fix: a guaranteed-absent root under ignored
`tmp/` made the CLI exit `1` with a Node ENOENT stack instead of `2`, under the default,
`full-acceptance` and `audit-delivery` gates. After the boundary-only fix, T8 passed:
all three gates exited `2`, stdout was empty, each stderr was the same single
`migration-audit: ENOENT: …` line retaining the absent root path, with no `at …` frames or
internal module paths. T7 separately kept a returned structural `not-delivered` report at
exit `1`. Whole-suite retries were honest: the first full attempt hit the pre-existing
unmodified Blender stale-lock concurrency test (one `home_lock_invalid` racer), and the
second hit the pre-existing unmodified Blender GUI render-cancellation test (`completed`
instead of `failed`); each isolated rerun passed, and the third whole-suite run was the
clean 514-test result above. Neither Blender implementation nor test was changed here.

The real audit was run with the stored evidence path (relative to the repository root):

```sh
node scripts/migration-audit.mjs --json --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1; empty stderr; 40324-byte JSON report

node scripts/migration-audit.mjs --gate audit-delivery --json --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 0; empty stderr; same 40324-byte JSON report

node scripts/migration-audit.mjs --gate full-acceptance --json --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1; same report; stdout SHA-256 of all three JSON invocations:
# f72957f46014617dd99014776c76e770a8b0379088c3c0182994afa11dc678fd

node scripts/migration-audit.mjs --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1; first lines: audit delivery: DELIVERED / full migration acceptance: NOT ACCEPTED

node scripts/migration-audit.mjs --gate audit-delivery --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 0; displays the same two verdicts plus real gaps/unverified cells

node scripts/migration-audit.mjs --help
# exit 0; documents default strict full-acceptance and explicit audit-delivery thresholds
```

### Observed report and honest gaps

- Schema `pi-agent.migration-audit.v1`; `complete: false`; `conclusions.fullMigrationAcceptance: "not-accepted"`; `conclusions.auditDelivery: "delivered"`.
- Checks: 16 pass, 1 blocked, 0 unverified, 17 total. All mechanical isolation/dry-run, manifest, security and reference-inventory checks pass; the only blocked check is `parity.blender-coverage`.
- Reference surface: 29 reviewed rows, 24 pass, 0 blocked, 5 unverified: built `ai-bridge` and `ma`; downloaded `data`, `magpie` and `photocraft-cli`. Executable placeholder targets in the synthetic T5 fixture do not promote them.
- Runtime matrix: 0 verified, 28 unverified, 28 total. Every cell remains `not yet verified`; `evidenceAccepted: false`. No new macOS evidence was recollected.
- Runtime scanner: 135 shipped source files scanned, 0 forbidden hits, with exactly three pinned compatibility matches (`assets/blender/gateway.mjs:446`, `bin/ai-write:79`, `bin/ai-write:268`). Blender manifest integrity passes while coverage remains incomplete.

#### Blender coverage gap and ownership

239 operations total: 208 delivered, 31 pending. `manifests.blender` passing does not promote `parity.blender-coverage` or imply 239/239.

| Owning ticket | Pending operations |
| --- | --- |
| 15 | 3 |
| 29 | 4 |
| 30 | 10 |
| 31 | 8 |
| 32 | 2 |
| 33 | 2 |
| 34 | 1 |
| 35 | 1 |
| Total | 31 |

The first pending names observed were `qc_align_rotate`, `qc_mask_auto`, `qc_metrics` and `qc_profile`. Tickets 29–35 remain undelivered and keep their own recorded statuses; closing this audit ticket grants them nothing.

#### Stale macOS evidence rejection

The stored [macOS evidence](../../../docs/audits/2026-12-26-macos-home-runtime-evidence.json) remained byte-identical at SHA-256 `06de409048a990abecdcd6f460d2190d47968336111cc97e0070bd9b84ad944d` before and after every run. It describes a past real offline run on 2026-12-26 for six home rows, but its subject is bound to `sourceBase` `f882d8e282fa321dfa8244a059203acc72f7cfd1`, 370 files and SHA-256 `8f670853af9089f8a69bfada0538ec617a3cc2a87b583fb421c6231ed39edf0d`.

The current shipped surface recomputed as `pi-agent.shipped-surface.v1`, 377 files and SHA-256 `fd8952d87a61b9160d3f40f025d25aeb77c256ae7b9839c60c7dc716455cc7f4`. The report rejected the whole document with:

```text
runtime evidence is not bound to the current shipped surface fd8952d87a61b9160d3f40f025d25aeb77c256ae7b9839c60c7dc716455cc7f4
```

The stored JSON was not edited or re-signed, and no cell was promoted. Fresh macOS cells would require a new real offline smoke on the current shipped bytes with newly recorded evidence; static/dry-run results, tests, manifests, hermetic doubles or hand-edited fingerprints cannot supply that. Linux container/CI runtime evidence was unavailable; WSL2 and native Windows remain deferred and unverified, with native Windows runtime/workspace confinement unsupported by the accepted sandbox path. The experimental PowerShell entry remains outside the accepted matrix.

#### Security and residual risk

`security.reviewed-baseline`, `security.adapted-review`, `security.ticket-26` and `security.digest-coverage` all pass on the current reviewed tracked records and admitted pins. Missing, stale or untracked adapted review still blocks adapted-review/digest checks and cannot yield full acceptance; the T4 fixture verified all three conditions without modifying the original records. The current pins and reviews were not rewritten. Recorded maintainer acceptance of residual R7 risk is not remediation or elimination, and does not erase any coverage, artifact or platform gap.

### What this scoped resolution means

The independent audit deliverable is complete and honestly reproducible: it reports `delivered`, while the only blocked coverage check, five unverified external artifacts, rejected macOS evidence/stale fingerprint, unverified matrix and remaining security/platform boundaries are explicit and owned. The strict default remains exit `1`; the explicit delivery gate's exit `0` is not a release, migration-completion, platform-verification or security-acceptance verdict. The migration map advances to 28 of 35 tickets resolved only at recorded scope level, leaving tickets 29–35 undelivered and full migration acceptance `not-accepted`.
