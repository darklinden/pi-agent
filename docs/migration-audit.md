# Migration completion audit

`scripts/migration-audit.mjs` is the fail-closed completion gate for the DSH-to-pi
replacement. It collects mechanical evidence; it does not change issue status or claim
completion on behalf of the maintainers. The report is useful while the migration is
incomplete because it names every blocker and unverified item.

## Running the gate

```sh
node scripts/migration-audit.mjs
node scripts/migration-audit.mjs --json
node scripts/migration-audit.mjs \
  --runtime-evidence docs/audits/2026-12-26-macos-home-runtime-evidence.json
PYTHONDONTWRITEBYTECODE=1 node --test test/migration-audit.test.mjs
PYTHONDONTWRITEBYTECODE=1 node --test test/home-runtime-smoke.test.mjs
```

The CLI exits `0` only when every check passes, every reviewed reference entry is
verified or explicitly excluded, and every platform-matrix cell is `supported and tested`.
An incomplete migration exits `1`; invalid CLI usage or malformed evidence exits `2`,
and structurally invalid evidence is rejected without promoting any cell. `--help`
exits `0`. Option values may not start with `-`, so `--root --json` is a usage error
rather than a path. `--json` emits the machine-readable
`pi-agent.migration-audit.v1` report. `--root`, `--reference` and `--runtime-evidence`
select another inspected checkout, read-only reference checkout, or evidence document.

The audit is read-only toward the inspected checkout and reference. Dry runs copy the
launchers, shipped assets and third-party dependencies into an isolated unique directory
under `tmp/` with no links back to the inspected trees, use only disposable homes and a
synthetic loopback endpoint, then move that directory to the real OS trash with
`bin/trash`.

## Current snapshot: 2026-12-26, incomplete

The repository remains `needs-info`. This is the observed result of the commands above;
it is not a completion record or maintainer acceptance of residual risk.

```text
migration audit: INCOMPLETE (needs-info)
15/17 checks passed; 2 blocked; 5 unverified reference entries; 0/28 matrix cells verified
```

Without `--runtime-evidence`, no matrix cell is promoted: all 28 remain
`not yet verified`. With the recorded macOS evidence, six macOS home rows are
`supported and tested`; `pi-upgrade-and-delivery` and every Linux, WSL2 and Native
Windows cell remain `not yet verified`.

### Passing mechanical evidence

| Check | Observed evidence |
| --- | --- |
| `isolation.shared-plumbing` | Permission, plan-mode and sandbox entries and installed runtime dependencies validate for all six homes. |
| `isolation.homes` | All six homes resolve to the three shared entries plus only approved owned capability/skill entries. |
| `isolation.runtime-references` | 130 tracked shipped source files had no forbidden DSH import, state path or command. Three pinned non-runtime mentions (two in copied `bin/ai-write`, one diagnostic in `assets/blender/gateway.mjs`) are explicitly classified below. |
| `isolation.dry-run.<home>` | Six launchers emitted the exact ordered argv with 3 extensions for `pi-agent`, `pi-photocraft`, `pi-unity` and 4 for `pi-blender`, `pi-jailbreak`, `pi-sillytavern`; `pi-jailbreak` also emitted `--no-skills`; byte-level snapshots of the entire disposable root were identical before and after each launch, including the current home path itself remaining absent. |
| `manifests.redteam` | 64 unique implemented tools, 0 pending; 23 bundled skills match manifest byte sizes and SHA-256; all 23 compare byte-for-byte with the pinned upstream; six purge/redteam license and notice files are present and nonempty. |
| `manifests.blender` | Reviewed inventory totals 9 components, 212 file records, 36 families and 239 operations; declared byte sizes where present and every SHA-256 match; every delivered operation maps one-to-one to a fixture for the same operation, fixture inventory equals 201 delivered rows, and pending rows claim no delivered evidence. Reviewed SHA-256 pins cover `manifest.json`, `op-coverage.json` and `op-fixtures.json`: `ac8b04c5…0fdb9`, `6eeb8456…78fc` and `84a3f2eb…d1bfb`. A consistent shrink, growth or relabelled operation is inventory drift and fails both Blender integrity and coverage parity until reviewed. |
| `security.reviewed-baseline` | The third-party review digest matches `docs/security/third-party-plugins.md`; 8/8 sources, 4/4 lockfiles and installed trees `pi-plan-mode` 4/4 and `pi-sandbox` 3/3 match. |
| `security.adapted-review` | The tracked `docs/security/adapted-plugins.md` matches its auditor-pinned SHA-256. It records both verified controls and unresolved blocking risk; admission is not acceptance. |
| `security.digest-coverage` | The adapted review records the exact basenames and SHA-256 values for `external-tools-baseline.json`, `requirements.lock` and `model-pins.json`. |
| `parity.reference-inventory` | All 29 entries in the pinned reference `bin/` are mapped: 12 copied helpers are regular executable files byte-identical to their pinned Git blobs, seven pi-owned fronts exist, and five explicit exclusions do not exist in the migrated checkout. The reference working tree is never trusted for copied-byte comparison, so making it and the migrated target equally dirty cannot pass. |

The reference commit is pinned in the auditor to
`981f45bfeea037580a66aedcadcc2b8ec6646a6e`. The five exclusions cite ADR-0008
(`dsh-stop`, `dsh-pi-tui-build`) or ADR-0010 (`wrong-cmd`, `wrong-cmd-subcmd`,
`wrong-cmd.d`).

The two remaining blocked checks are `parity.blender-coverage` (38 pending
operations owned by tickets 15 and 28–35) and `security.ticket-26` (the ticket is
still `needs-info`; unresolved licensing, Blender authentication/generator path
boundaries and platform evidence are listed in `docs/security/adapted-plugins.md`).

Five managed artifacts remain `unverified`, not failed and not passed: built
`ai-bridge` and `ma`, plus downloaded `data`, `magpie` and `photocraft-cli`. Pinned
source/acquisition metadata and hermetic doubles are not evidence that a real artifact
was built, downloaded, upgraded or executed for this audit.

### Runtime reference scanner boundary

The scanner reads tracked shipped source under `assets/` and `bin/` (or the same tree in
a synthetic fixture that is not a Git checkout). It ignores comments and prose
attribution, while catching module imports/specifiers (including Python multi-module
imports and dynamic `importlib`/`__import__`/`runpy` loads), direct runtime process
launches (JavaScript child processes, Python subprocess/exec APIs and shell commands),
and `.dsh`/`dsh-home` state paths at quoting, whitespace or end-of-line boundaries. It
does not misclassify the copied helpers' retained environment variables or protocol
constants as runtime dependencies.

Three reviewed compatibility mentions are reported separately and each allowance is
pinned to the full normalized line's SHA-256 (not merely a filename, line number or
substring). The same line number retaining `~/.dsh` but changing from guidance into an
actual access expression is rejected.
In `bin/ai-write`, line 79 is help text and line 268 is the byte-identical reference
helper's legacy default output root, overridden by `DSH_WRITE_OUT`; the helper invokes
no DSH runtime or user DSH state. In `assets/blender/gateway.mjs`, line 412 is diagnostic
guidance telling the operator not to point pi at DSH state; the host never reads or
writes it. Any new line or changed use is reported as forbidden until reviewed. The
immutable bundled Python runtime under
`assets/blender/python/dsh_blender_runtime` is excluded from this text rule because it is
shipped third-party/runtime payload whose files are covered by the Blender manifest
digests.

### Blocking gaps

| Blocker | Current evidence and exit condition |
| --- | --- |
| `parity.blender-coverage` | 38 of 239 operations remain pending (201 delivered). Ownership: ticket 15 has 3 low-level QC bridge operations, and tickets 28–35 have 7, 4, 10, 8, 2, 2, 1 and 1. The first four pending names are `qc_align_rotate`, `qc_mask_auto`, `qc_metrics`, `qc_profile`. Close each with fixture-backed delivery evidence; do not mark them delivered from a manifest edit alone. |
| `security.adapted-review` | `docs/security/adapted-plugins.md` does not exist. The pre-mount third-party review does not cover the adapted Blender, SillyTavern, purge and redteam trust boundaries. An untracked or self-authored file alone cannot pass: an admitted record must be Git-tracked and match a pending digest pinned in the reviewed auditor baseline. |
| `security.ticket-26` | Issue 26 is `needs-info`. Cross-cutting security verification/adversarial review and closure of blocking findings have not happened. Editing its `Status:` alone cannot pass: the complete tracked closure must match its pinned digest in the reviewed auditor baseline. |
| `security.digest-coverage` | No admitted adapted review records the exact basename and SHA-256 of `requirements.lock`, `model-pins.json` and `external-tools-baseline.json`. Even admitted text with those mentions is insufficient unless its pinned record passes; changing any pinned file requires updated review evidence and invalidates stale evidence. |

A stale baseline digest, source pin, lockfile, installed tree, missing manifest file or
changed byte makes the corresponding mechanical check fail closed. The adapted-review
and issue-26 admitted digests are intentionally `null` now. After a real independent
review closes findings, the reviewed change must record the final tracked evidence and
pin its exact digest in `scripts/migration-audit.mjs`; editing prose, issue status or a
manifest without that reviewed pin cannot turn a red gate green.

## Platform matrix

Rows are the six homes plus `pi-upgrade-and-delivery`. Columns are macOS, Linux, WSL2 and
Native Windows. The matrix distinguishes `not yet verified`, `supported and tested` and
`unsupported`; current cells use `not yet verified` with a platform note. Native Windows
explicitly notes that native runtime and `pi-sandbox` workspace confinement are
unsupported/unverified; the experimental PowerShell launcher is outside this accepted
matrix.

Evidence uses schema `pi-agent.runtime-evidence.v1`, an accepted platform (`darwin` or
`linux`), a bound subject, and complete row observations with state `supported and
tested`, a nonempty command, and a nonempty observation. `wsl2` and `win32` evidence is
explicitly rejected as deferred/unsupported. The subject records `sourceBase` and the
current `pi-agent.shipped-surface.v1` SHA-256 over tracked `assets/` and `bin/` paths and
bytes. The recorded macOS evidence is bound to base
`f882d8e282fa321dfa8244a059203acc72f7cfd1`, 370 shipped files and digest
`8f670853af9089f8a69bfada0538ec617a3cc2a87b583fb421c6231ed39edf0d`; any shipped-byte
change makes that evidence stale and rejects it without promoting any cell. Unknown
rows, wrong schemas/platforms/subjects and incomplete supplied rows reject the whole
document. Omitting a row leaves that cell unverified; evidence for one platform never
promotes another.

`test/home-runtime-smoke.test.mjs` collected the macOS evidence on 2026-12-26 with Node
26.15.0, pi 1.7.0 and zsh 5.9. Each test boots real pi in offline RPC mode through the
actual front in a disposable fixture, receives a successful `get_commands` response,
checks that only the shared links and owned capability were mounted, checks command
ownership (`/blender`, `/purge`, `/sillytavern`) and home-scoped initialization, and
checks that no sibling home or DSH state directory was created. All six tests passed.
The structured observations and exact collection command are in
[the macOS evidence](audits/2026-12-26-macos-home-runtime-evidence.json).

No Linux container/CI smoke was available. WSL2 and native Windows were not run. The
macOS home smokes do not verify a real `pi-upgrade` build/download/install cycle, so
`pi-upgrade-and-delivery` and the five managed reference artifacts remain unverified.

## Regression coverage

- `test/migration-audit.test.mjs` exercises the real checked-out repository, tamper
  detection through synthetic hostile sources, reviewed compatibility allowances,
  reference classifications, pinned-blob comparison against an equally tampered
  reference-clone worktree, matrix subject/deferred-platform rejection rules and real
  CLI help/usage/incomplete exit codes.
- Existing home, front, purge, native MCP, Blender, redteam, SillyTavern and permission
  suites retain their focused hermetic coverage.
- The full suite is run before delivery; the final observed totals and command are
  appended to issue 25's audit snapshot.
