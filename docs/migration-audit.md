# Migration audit: delivery and acceptance

`scripts/migration-audit.mjs` is a read-only audit with two separately named verdicts,
as decided in [ADR-0025](adr/0025-audit-delivery-is-not-full-migration-acceptance.md).
It collects mechanical evidence and honest runtime-evidence status; it does not change
issue status, accept residual risk or claim completion on behalf of maintainers. Full
migration acceptance remains strict. A complete audit can be delivered while it still
reports real gaps and unverified items.

## Conclusions

The report keeps schema `pi-agent.migration-audit.v1`. Its stable conclusion fields are:

```json
{
  "schema": "pi-agent.migration-audit.v1",
  "complete": false,
  "conclusions": {
    "fullMigrationAcceptance": "not-accepted",
    "auditDelivery": "delivered"
  }
}
```

`complete` is only the backward-compatible alias of
`conclusions.fullMigrationAcceptance === "accepted"`.

| Verdict | Machine values | Exact meaning |
| --- | --- | --- |
| Audit delivery complete | `conclusions.auditDelivery`: `delivered` / `not-delivered` | The complete prescribed audit domain was evaluated and accounted for honestly. `delivered` requires all 17 baseline checks once each with known statuses, all 29 reviewed reference entries once each with their reviewed classifications and known statuses, all 28 matrix cells with known states, and conclusions derived consistently from those accounts. Failure diagnostics cannot replace a missing baseline check. Unknown, duplicate or malformed entries and missing domains are `not-delivered`. Real gaps, unverified entries, rejected evidence and blocked security checks do not prevent honest delivery. |
| Full migration acceptance | `conclusions.fullMigrationAcceptance`: `accepted` / `not-accepted` | `accepted` only when the report is `delivered`, every required check passes, all 29 reference rows have status `pass`, matrix `evidenceAccepted` is `true`, and all 28 cells are `supported and tested`. Every other case is `not-accepted`, including any single blocked/unverified item, unsupported or unverified cell, rejected or stale evidence, or incomplete report. |

The exported pure function `deriveAuditConclusions({ checks, referenceSurface,
platformMatrix })` is the single derivation source used by `auditMigration()`. It never
mutates its input. `audit-delivery` is never migration completion, platform verification
or security acceptance. Accepted residual risk is not eliminated risk, and manifests,
static dry runs, pinned blobs and hermetic doubles cannot promote runtime cells.

## Running the audit

```sh
node scripts/migration-audit.mjs --help
node scripts/migration-audit.mjs
node scripts/migration-audit.mjs --json
node scripts/migration-audit.mjs --json \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
node scripts/migration-audit.mjs --gate audit-delivery --json \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
```

| Situation | Default / `--gate full-acceptance` | `--gate audit-delivery` |
| --- | --- | --- |
| `fullMigrationAcceptance: accepted` (which requires `delivered`) | exit `0` | exit `0` |
| Report `delivered` but `not-accepted`, including real gaps or stale/unverified items | exit `1` | exit `0` only for this explicit gate |
| Legal report with `auditDelivery: not-delivered` | exit `1` | exit `1` |
| Invalid arguments, unknown/missing gate value, unreadable or syntactically unparseable evidence, or a failure preventing report construction or rendering | exit `2`, empty stdout, one `migration-audit:` diagnostic line | same |
| `--help` / `-h` | exit `0` | exit `0` |

The default is strict. `--gate` accepts only `full-acceptance` or `audit-delivery`;
neither gate changes report contents, evidence or conclusions. Both gates emit the same
report for the same inspected tree. Option values may not start with `-`, so
`--gate --json` is a usage error rather than a gate value. `--root`, `--reference` and
`--runtime-evidence` select another inspected checkout, read-only reference checkout or
evidence document. JSON output is always the full schema above. Human text begins with
two explicit lines such as `audit delivery: DELIVERED` and
`full migration acceptance: NOT ACCEPTED`; it never labels both with one `COMPLETE`.
A readable JSON evidence file with a wrong schema, platform, subject or row shape is
not a usage error: it is rejected as a whole inside the normal report with
`evidenceAccepted: false`, promotes no cell, and is still eligible for honest
`delivered` under the explicit delivery gate.
An exception while producing or rendering a report is not a `not-delivered` report.
The CLI maps it to exit `2`, empty stdout and one stable `migration-audit:` stderr line
without stack frames; the original error message is kept on that line, including any
readable path. The exported `auditMigration` API may still throw. Normal reports with
`auditDelivery: not-delivered` or `fullMigrationAcceptance: not-accepted` are returned,
rendered and classified by the table instead of entering this error boundary.

The audit is read-only toward the inspected checkout and reference. Dry runs copy the
launchers, shipped assets and third-party dependencies into an isolated unique directory
under ignored `tmp/` with no links back to the inspected trees, use only disposable homes
and a synthetic loopback endpoint, then move that directory to the real OS trash with
`bin/trash`. Reported dry-run argv uses the stable `/audit-fixture` placeholder so random
temporary directory names do not change the report.

## Current snapshot: 2026-12-26 on macOS arm64

This is the observed result of the final implementation run against the code at the
original feature commit and the follow-up CLI error-boundary fix, with the same report
bytes, against the current tree and
the read-only reviewed reference checkout at
`981f45bfeea037580a66aedcadcc2b8ec6646a6e`. Node is `v26.15.0`. It is an honest
not-accepted report, not a completion claim or a new runtime-evidence collection.
Implementation commit `d560d0d3b00033c95ee854400bea478a873fa91d`, tree
`0e2b78f8dc840659d3860d250df8b418b90a28ce`. Ticket 25's Answer records the final
verification and its resolution only for audit-delivery scope; full migration acceptance
remains `not-accepted`. The final shipped-surface fingerprint is independent of these
documentation updates.
Follow-up fix commit `822a11e61ebfe67ae9ef48bdc738a15f6e2f2e2d`, tree
`29d1f821f1d54bfbd5fe91419c5715caed63a9eb`, adds the CLI error boundary without changing
the report, verdict derivation, evidence admission, or security logic.

```sh
node scripts/migration-audit.mjs --json \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1; stderr empty; schema pi-agent.migration-audit.v1; complete false
# conclusions.fullMigrationAcceptance = "not-accepted"
# conclusions.auditDelivery = "delivered"

node scripts/migration-audit.mjs --gate audit-delivery --json \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 0; stderr empty; parsed report is identical to the strict invocation above

node scripts/migration-audit.mjs \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1; first lines:
# audit delivery: DELIVERED
# full migration acceptance: NOT ACCEPTED
# 16/17 checks passed; 1 blocked; 5 unverified reference entries; 0/28 matrix cells verified
```

Observed summary: `passed: 16`, `blocked: 1`, `unverified: 0`, `total: 17`,
`verifiedMatrixCells: 0`, `unverifiedMatrixCells: 28`, `totalMatrixCells: 28`,
`unverifiedReferenceEntries: 5`. The two JSON invocations produced identical reports.
The stored evidence file stayed byte-identical at SHA-256
`06de409048a990abecdcd6f460d2190d47968336111cc97e0070bd9b84ad944d`; it was rejected,
not rewritten or re-signed.

### Passing mechanical evidence

| Check | Observed evidence |
| --- | --- |
| `isolation.shared-plumbing` | Permission, plan-mode and sandbox entries and installed runtime dependencies validate for all six homes. |
| `isolation.homes` | All six homes resolve to the three shared entries plus only approved owned capability/skill entries. |
| `isolation.runtime-references` | 135 shipped source files scanned, zero forbidden DSH imports, state paths or commands. Three reviewed non-runtime compatibility matches are pinned by normalized-line SHA-256: `assets/blender/gateway.mjs:446` (diagnostic guidance), `bin/ai-write:79` (help text) and `bin/ai-write:268` (legacy default output root overridden by `DSH_WRITE_OUT`). |
| `isolation.dry-run.<home>` | All six launchers emitted the expected ordered argv with no writes to the disposable root: three extensions for `pi-agent`, `pi-photocraft` and `pi-unity`; four for `pi-blender`, `pi-jailbreak` and `pi-sillytavern`; `pi-jailbreak` also emitted `--no-skills`. These are dry-run argument checks, not runtime smoke. |
| `manifests.redteam` | 64 unique implemented tools, 0 pending; 23 bundled skills match manifest bytes/SHA-256 and pinned upstream bytes; six purge/redteam license or notice files are present. |
| `manifests.blender` | Reviewed inventory totals 9 components, 212 file records, 36 families and 239 operations; hashes and declared sizes match reviewed pins; 208 delivered operations map one-to-one to same-operation fixtures and pending rows claim no delivered evidence. Reviewed pin digests for `manifest.json`, `op-coverage.json` and `op-fixtures.json` remain in force. |
| `security.reviewed-baseline` | Third-party review digest matches; reviewed sources, lockfiles and installed dependency trees match their pins. |
| `security.adapted-review` | Tracked `docs/security/adapted-plugins.md` matches its admitted auditor pin, SHA-256 `5587e9f3bdf066c5f66953bd2aff5d59a4e022fe5655ed767acb6bfe8178e095`. Acceptance of recorded residual risk is not a claim that it was eliminated. |
| `security.ticket-26` | Ticket 26's tracked resolved closure matches its admitted auditor pin, SHA-256 `9f2210e4a4b0eff377be64dd6f6af16bd0cb9f18f76c246ef96b56198950c6fb`. |
| `security.digest-coverage` | The admitted adapted review records exact basenames and SHA-256 values for `external-tools-baseline.json`, `requirements.lock` and `model-pins.json`. |
| `parity.reference-inventory` | All 29 reviewed reference entries are mapped: 12 copied helpers are executable and byte-identical to pinned Git blobs, seven pi-owned fronts exist, five explicit exclusions are absent, and all reviewed entries are accounted for. |

The five exclusions cite ADR-0008 (`dsh-stop`, `dsh-pi-tui-build`) or ADR-0010
(`wrong-cmd`, `wrong-cmd-subcmd`, `wrong-cmd.d`). The inventory check passing means its
reviewed classifications were evaluated; it does not turn the five unverified managed
artifacts below into verified ones. The reference working tree is never trusted for
copied-byte comparison.

### Runtime evidence and the matrix

The matrix has seven rows (`pi-agent`, `pi-blender`, `pi-jailbreak`, `pi-photocraft`,
`pi-sillytavern`, `pi-unity`, `pi-upgrade-and-delivery`) and four platforms (`macOS`,
`Linux`, `WSL2`, `Native Windows`), hence 28 cells. `supported and tested` is the only
passing state. Known non-passing states include `not yet verified` and `unsupported`;
unknown states make delivery fail closed. Current builder output for every non-verified
cell is `not yet verified` with an explanatory note.

Evidence uses `pi-agent.runtime-evidence.v1` with an accepted platform (`darwin` or
`linux`), a subject bound to the current `pi-agent.shipped-surface.v1` fingerprint, and
complete nonempty command/observation rows. A single evidence document contributes to
one platform only. `wsl2` and `win32` evidence is rejected as deferred/unsupported.
Unknown rows, wrong schema/platform/subject and incomplete supplied rows reject the whole
document without promoting any cell. Omitting a row leaves that cell unverified.

The stored [macOS evidence](audits/2026-12-26-macos-home-runtime-evidence.json) records a
past real offline smoke on 2026-12-26 for six home rows. Its subject is bound to
`sourceBase` `f882d8e282fa321dfa8244a059203acc72f7cfd1`, 370 shipped files and SHA-256
`8f670853af9089f8a69bfada0538ec617a3cc2a87b583fb421c6231ed39edf0d`. This invocation
recomputed the current shipped surface as 377 files with SHA-256
`fd8952d87a61b9160d3f40f025d25aeb77c256ae7b9839c60c7dc716455cc7f4`. The evidence was
therefore rejected as a whole:

```text
runtime evidence is not bound to the current shipped surface fd8952d87a61b9160d3f40f025d25aeb77c256ae7b9839c60c7dc716455cc7f4
```

`evidenceAccepted` is `false`; `evidenceSubject` reports the recomputed 377-file subject.
All 28 cells remain `not yet verified`, including all macOS cells and
`pi-upgrade-and-delivery`. The historical stored subject is not edited into a current
claim. New macOS cells require a fresh real offline smoke run on the current shipped
bytes with newly recorded evidence; static audits, synthetic API inputs, manifests,
hermetic doubles or hand-edited fingerprints cannot supply it. This task did not claim or
write such new platform evidence. Linux smoke is unavailable here; WSL2 and native
Windows remain deferred, and native Windows runtime/workspace confinement remains
unsupported/unverified. The experimental PowerShell launcher is outside the accepted
matrix.

### Unmet acceptance items and ownership

| Item | Current gap and next evidence |
| --- | --- |
| Blender operation coverage (`parity.blender-coverage`) | 31 of 239 operations pending, 208 delivered. Ownership: ticket 15 has 3 upstream-unimplemented QC bridge operations; tickets 29–35 own 4, 10, 8, 2, 2, 1 and 1 respectively. First pending names: `qc_align_rotate`, `qc_mask_auto`, `qc_metrics`, `qc_profile`. Each needs real fixture-backed delivery through its owning ticket. A passing Blender manifest only proves reviewed inventory integrity; it cannot close this gap or describe 239/239 coverage. |
| Managed artifacts (5 unverified reference rows) | Built `ai-bridge` and `ma`; downloaded `data`, `magpie` and `photocraft-cli`. 24 other reference rows pass. The five are honestly unverified because no real built/downloaded/exercised artifact is recorded here. Pinned source metadata, acquisition hashes or hermetic doubles do not promote them; real acquisition and verification belong to later authorized work. |
| Platform matrix (28 cells) | Zero `supported and tested`. macOS has stale rejected evidence; Linux has no recorded runtime evidence; WSL2 and Native Windows are deferred, with Windows workspace confinement unsupported. Every cell requires real accepted evidence for its own platform; current full acceptance stays unreachable under the existing accepted decisions. |
| Security controls | Current checked-in review and pins pass. A missing, untracked or digest-drifted adapted review makes `security.adapted-review` and `security.digest-coverage` blocked; a missing or stale ticket-26 closure makes `security.ticket-26` blocked; stale baseline evidence blocks its check. Such a report may still be honestly `delivered`, but `fullMigrationAcceptance` is `not-accepted`. Restoring acceptance requires the admitted tracked review/closure with exact pins, not prose-only edits. Recorded risk acceptance does not remove risk or override the other gaps. |

The audit's complete domain requires all baseline IDs even when a failure occurs:
`isolation.shared-plumbing`, `isolation.homes`, `isolation.runtime-references`, the six
`isolation.dry-run.<home>` checks, `manifests.redteam`, `manifests.blender`,
`parity.blender-coverage`, `security.reviewed-baseline`, `security.adapted-review`,
`security.ticket-26`, `security.digest-coverage` and `parity.reference-inventory`.
Failure diagnostics such as `isolation.inventory.*`, `isolation.skills.*`,
`isolation.dry-run.fixture` or `isolation.fixture-cleanup` do not replace them. A
structural early return that omits baseline domains yields `not-delivered`; the explicit
delivery gate remains non-zero.

### Runtime reference scanner boundary

The scanner reads tracked shipped source under `assets/` and `bin/` (or the same tree in
a synthetic fixture that is not a Git checkout). It ignores comments and prose
attribution while catching module imports/specifiers (including Python multi-module
imports and dynamic `importlib`/`__import__`/`runpy` loads), direct runtime process
launches (JavaScript child processes, Python subprocess/exec APIs and shell commands),
and `.dsh`/`dsh-home` state paths at quoting, whitespace or end-of-line boundaries. It
does not misclassify copied helpers' retained environment variables or protocol
constants as runtime dependencies. The three reviewed compatibility allowances are bound
to complete normalized-line SHA-256 values, not just filenames, line numbers or
substrings. Any new line, changed use or forbidden hit is reported; the compatibility
rules, scanner and pins were not changed by ADR-0025. The immutable bundled Python runtime
under `assets/blender/python/dsh_blender_runtime` is excluded from the text rule because
the Blender manifest digests cover its files.

## Regression coverage

`test/migration-audit.test.mjs` exercises the real checkout, synthetic pure conclusions
across positive and item-by-item negative inputs, old-evidence byte identity and whole
rejection, CLI gates/errors/human labels, security-review missing/stale/untracked
fixtures in disposable clones, coverage/external-artifact anti-promotion and structural
`not-delivered` behavior. The missing-root regression verifies that thrown audit failures
map to one stable prefixed diagnostic line and empty stdout under both gates and the strict
default, without turning normal reports into errors. Existing hostile scanner cases, matrix admission/rejection,
pinned Git-blob comparison and default CLI protections remain in place. Synthetic API
inputs exist only in memory or ignored `tmp/` fixtures and are never written to
`docs/audits/` as platform observations. The offline home-runtime smoke suite is separate
real-runtime evidence; passing it does not automatically refresh stored audit evidence.
Full verification commands and counts are recorded in ticket 25's Answer.
