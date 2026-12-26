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

## Audit snapshot (2026-12-26, incomplete — status remains needs-info)

This is a delivered, repeatable audit gate and observed evidence record, not a completion
claim. The ticket remains `needs-info` and the migration map is not marked complete.

### Implemented evidence gate

- `scripts/migration-audit.mjs` exports the read-only `auditMigration()`,
  `scanRuntimeReferences()` and `buildPlatformMatrix()` APIs and provides a JSON/text
  CLI. It exits `0` only when all checks, reviewed reference entries and all 28 matrix
  cells are verified; the current checkout exits `1`. `--help` documents options.
- `test/migration-audit.test.mjs` covers the real checkout, hostile synthetic runtime
  imports/commands/state paths versus comments/attribution, exact reviewed compatibility
  allowances, reference classifications, tamper/coverage failures, pinned-Git-blob
  comparison against an equally modified reference worktree, evidence subject binding,
  deferred-platform rejection and real CLI exit contracts.
- `test/home-runtime-smoke.test.mjs` boots real pi 1.7.0 offline in RPC mode through
  each of the six real homes with synthetic loopback-only settings, isolated homes and a
  disposable fixture. It checks successful `get_commands`, exact shared/owned extension
  links, `/blender`, `/purge`, `/sillytavern` ownership, home-local initialization and
  absence of sibling-home or DSH state, then trashes each fixture with `bin/trash`.
- `docs/audits/2026-12-26-macos-home-runtime-evidence.json` records the six observed
  macOS rows in the accepted `pi-agent.runtime-evidence.v1` shape.
  `docs/migration-audit.md` explains gates, compatibility boundaries, commands and gaps.

### Exact commands and observed results

Environment: macOS arm64 (`darwin`), Node `v26.15.0`, pi `1.7.0`, zsh `5.9`,
Python `3.15.3`; read-only reference checkout `../dsh-agent` at
`981f45bfeea037580a66aedcadcc2b8ec6646a6e`. `pwsh` was unavailable. No live model,
DeepSeek credential/runtime, external tool download/build or real user home was used.

```sh
node scripts/migration-audit.mjs
# exit 1:
# migration audit: INCOMPLETE (needs-info)
# 13/17 checks passed; 4 blocked; 5 unverified reference entries; 0/28 matrix cells verified

node scripts/migration-audit.mjs \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1:
# migration audit: INCOMPLETE (needs-info)
# 13/17 checks passed; 4 blocked; 5 unverified reference entries; 6/28 matrix cells verified

node scripts/migration-audit.mjs --json \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
# exit 1; schema pi-agent.migration-audit.v1; complete false

PYTHONDONTWRITEBYTECODE=1 node --test test/migration-audit.test.mjs
# exit 0; 6 tests, 6 passed, 0 failed, 0 skipped

PYTHONDONTWRITEBYTECODE=1 node --test test/home-runtime-smoke.test.mjs
# exit 0; 6 tests, 6 passed, 0 failed, 0 skipped

PYTHONDONTWRITEBYTECODE=1 node --test test/*.test.mjs
# exit 0; 472 tests, 467 passed, 5 skipped solely because pwsh is unavailable, 0 failed
```

Passing checks: `isolation.shared-plumbing`, `isolation.homes`,
`isolation.runtime-references`, all six `isolation.dry-run.<home>` checks,
`manifests.redteam`, `manifests.blender`, `security.reviewed-baseline` and
`parity.reference-inventory`.

Observed inventories:

- Runtime scanner: 130 tracked shipped source files, zero forbidden DSH imports/state
  paths/commands; exactly three reviewed compatibility mentions whose allowances are
  pinned to line numbers plus exact normalized-line SHA-256 (any changed use, including
  turning the gateway diagnostic into an access on the same line, is forbidden):
  copied `bin/ai-write` line 79 help and line 268 legacy default root overridden by
  `DSH_WRITE_OUT`, plus `assets/blender/gateway.mjs` line 412 diagnostic guidance never
  used for filesystem access. The immutable bundled Python runtime payload is excluded
  from the text rule and covered by pinned Blender hashes. Python multi-module and
  dynamic imports, Python subprocess/exec, JavaScript child-process and shell launches,
  module specifiers and `.dsh`/`dsh-home` state paths at quoting/whitespace/EOL
  boundaries are forbidden.
- Redteam: 64 unique implemented catalog tools, 0 pending; 23 unique bundled skills
  match manifest bytes/SHA-256 and all 23 compare byte-for-byte to the pinned upstream;
  six purge/redteam license/notice files are present and nonempty.
- Blender manifest: reviewed inventory 9 components, 212 pinned file records (207 in
  file lists plus 5 standalone files), all SHA-256 and declared sizes match; 36
  families, 239 operations. `manifest.json`, `op-coverage.json` and `op-fixtures.json`
  are pinned to reviewed SHA-256 digests; delivered rows map one-to-one to same-operation
  fixtures and fixture inventory equals 201 delivered rows. Relabelling pending rows or
  resizing all manifests fails both Blender integrity and coverage parity until reviewed.
  This ticket does not amend the delivered/pending coverage.
- Reference inventory: all 29 entries in the read-only reference `bin/` are mapped.
  Twelve copied helpers are regular executable files matching the pinned Git blob bytes
  from commit `981f45b…` (not a mutable reference worktree); seven pi-owned fronts exist;
  five exclusions (`dsh-stop`, `dsh-pi-tui-build`, `wrong-cmd`, `wrong-cmd-subcmd`,
  `wrong-cmd.d`) cite ADR-0008/0010 and are absent.
- Reviewed third-party baseline: review SHA-256 and reviewed date match
  `docs/security/third-party-plugins.md`; 8/8 sources, 4/4 lockfiles, installed
  `pi-plan-mode` 4/4 and `pi-sandbox` 3/3 match.
- Runtime matrix: with recorded macOS evidence, the six home rows are `supported and
  tested`; `pi-upgrade-and-delivery` on macOS and all 21 Linux/WSL2/Native Windows
  cells remain `not yet verified`. Native Windows runtime and `pi-sandbox` confinement
  remain unsupported/unverified; WSL2/native Windows and Linux container/CI smokes were
  not run. Real `pi-upgrade` build/download/install remains unexercised.
  Evidence is bound to base `f882d8e282fa321dfa8244a059203acc72f7cfd1` and the
  `pi-agent.shipped-surface.v1` digest `8f670853af9089f8a69bfada0538ec617a3cc2a87b583fb421c6231ed39edf0d`
  over 370 tracked shipped files; a shipped-byte change stales it. `wsl2`/`win32`
  evidence is rejected as deferred, and only `darwin`/`linux` can be admitted.
- Unverified managed artifacts (five): built `ai-bridge`, `ma`; downloaded `data`,
  `magpie`, `photocraft-cli`. Pins and hermetic doubles do not promote them.

### Remaining exit blockers

1. `parity.blender-coverage`: 38/239 operations pending, 201 delivered. Ownership:
   ticket 15: 3; ticket 28: 7; 29: 4; 30: 10; 31: 8; 32: 2; 33: 2; 34: 1; 35: 1
   (sum 38). First pending names: `qc_align_rotate`, `qc_mask_auto`, `qc_metrics`,
   `qc_profile`. Pending rows have no fixture/delivered evidence; delivered rows name an
   existing fixture.
2. `security.adapted-review`: `docs/security/adapted-plugins.md` is absent. Existing
   baseline review covers pinned third-party sources before adaptation, not the shipped
   adapted Blender/SillyTavern/purge/redteam trust boundaries.
3. `security.ticket-26`: issue 26 is `needs-info`; cross-cutting adversarial security
   review and blocking-finding closure are not complete.
4. `security.digest-coverage`: no adapted review records exact basename plus SHA-256
   for `requirements.lock`, `model-pins.json` and `external-tools-baseline.json`.
   Adapted-review and issue-26 closure evidence must each be Git-tracked and match a
   digest admitted in the reviewed auditor source; those two pins are currently `null`,
   so a self-authored file or a status-field-only edit cannot promote either check.
5. Platform coverage: 22/28 cells remain `not yet verified`, including the
   `pi-upgrade-and-delivery` row and all non-macOS rows. Five managed reference
   artifacts remain unverified as listed above.

Close the four named checks with real evidence, verify real managed artifacts and
required platform smokes (or keep them explicitly unverified/unsupported), then rerun
the gate and full suite. Only if it exits `0` may this ticket be marked `resolved` and
the map updated with a final completion record.
