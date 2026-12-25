# pi-upgrade lifecycle, flags and failure recovery

Type: task
Status: resolved
Blocked by: 01, 02
Exception: delivered and verified under direct user instruction on 2026-12-25; predecessor 01 remains ready-for-agent and is not treated as resolved.

## Outcome

`bin/pi-upgrade` is the sole explicit preparation/update entry, with report-only `--check`, ordered steps and safe partial failure behavior.

## Scope

- Implement phases from ADR-0011: all submodule init/ff-only, locked production dependency install, commit-stamped cargo builds to `bin/ai-bridge` and `bin/ma`, checksum-verified external tools (`photocraft-cli` macOS only; `magpie` macOS/Linux only), global pi install, home link reconciliation, summary.
- Flags `-n/--check`, `--no-pi`, `--no-submodules`, `--no-build`, `--no-photocraft`, `--no-magpie`, `--no-magpie-portable`, `--no-home-links`; env overrides from ADR-0011; exit 0/1/2 rules.
- Maintain `bin/data -> ../pi-home/magpie` unless disabled; conflicting real data path is left untouched and reported. Preserve old binaries/links on failure; no sudo, shell-config edit, history rewrite, startup update or pnpm TUI logic.
- `--check` reports global pi installed/available, submodule drift from last fetch without fetching, dependency readiness, stamps/binaries, external tools and links.
- Report drift between checked-out submodule commits/lockfiles and the tracked security-reviewed baseline in `--check` and summary, without changing fast-forward behavior. Tests cover matching and stale/unreviewed states; drift is never labeled security-accepted.

## Verification

Hermetic temp-git/fixture tests for no-mutation check, successful update, independent failure continuation, old artifact preservation and conflict backup. Real pi-upgrade run only with explicit prerequisites, never in unit tests.

## Answer

### Delivered slice and entry

`bin/pi-upgrade` is the sole explicit preparation/update entry, adapted from the read-only
reference `bin/dsh-upgrade` (ADR-0011) to pi's homes and extension links. It runs in the ADR order:

1. `update_submodules`: `git submodule update --init --recursive` for missing checkouts, then a
   `--ff-only` fast-forward of every tracked submodule (including the pinned pi extension
   sources) to its branch tip. The branch comes from the `.gitmodules` `branch` value, or
   `.`, or the submodule's `origin/HEAD` default. Dirty, diverged, wrongly-branched or
   unfetchable submodules are reported and skipped; nothing is stashed, reset, merged or
   committed.
2. `install_dependencies`: `node assets/pinned-dependencies.mjs install --root <root>`
   reinstalls the locked production dependency closure for the pinned pi extensions.
3. `build_rust ai-bridge ai-bridge` and `build_rust micro-agent ma`: `cargo build --release`,
   install to `bin/ai-bridge` and `bin/ma`, then `cargo clean`. The skip stamp is
   `var/build/<name>.commit`; a build is skipped only when the stamp equals the submodule
   commit, the worktree is clean and the binary exists. A failed build keeps the old binary.
   The stamp is set to `unknown` before building.
4. `install_photocraft` (macOS only) and `install_magpie` (macOS/Linux only) resolve the
   latest release or honour `PHOTOCRAFT_CLI_VERSION`/`MAGPIE_CLI_VERSION`, verify the
   downloaded artifact's SHA-256 against the per-asset hash in
   `assets/external-tools-baseline.json` before unzip/install, and keep the previous
   artifact on a missing checksum or mismatch. `PHOTOCRAFT_CLI` installs a local executable
   as-is. `MAGPIE_CLI_PORTABLE` (default on; `--no-magpie-portable` or `0` disables)
   maintains `bin/data -> ../pi-home/magpie` (target `pi-home/magpie`); a conflicting real
   `bin/data` is left untouched and reported; a dangling link is repaired.
5. `upgrade_global_pi`: `npm install -g @earendil-works/pi-coding-agent@latest`, reporting
   before/after versions.
6. `reconcile_home_links`: for every home directory other than the magpie data directory,
   `assets/home-extensions.mjs --skip-validation` reconciles the managed `extensions/`
   symlinks; non-symlink conflicts are backed up under `backups/extensions/<home>/` and
   reported. The new optional `--skip-validation` option is the opt-in seam used by the
   upgrade: it skips shared-plumbing validation for this call while the default launcher
   path still validates.
7. Summary: per-step `SUMMARY` entries, global-pi before/after, homes root, the reviewed
   baseline line and the failed/skipped notes.

Flags: `-n/--check`, `--no-pi`, `--no-submodules`, `--no-build`, `--no-photocraft`,
`--no-magpie`, `--no-magpie-portable`, `--no-home-links`, `-h/--help`. `--no-build` skips
both the pinned dependency install and the Rust builds. Environment overrides:
`PHOTOCRAFT_CLI`, `PHOTOCRAFT_CLI_VERSION`, `MAGPIE_CLI_VERSION`, `MAGPIE_CLI_PORTABLE`.
Usage error exits 2 (including all steps disabled), a completed run or completed `--check`
exits 0, and any failed requested step exits 1. Steps fail independently: the helpers do
not `set -e` across phases; later independent steps still run and old binaries/links
survive a failure.

`--check` is report-only and makes no change and no network call: it reports installed
global pi and whether global npm install is available, submodule ahead/behind against the
last fetch (no fetch), `assets/pinned-dependencies.mjs check` readiness, rust binary
presence and commit stamp, photocraft/magpie installed state and the magpie portable-link
state, and home-link completeness (dry-run action plan). It does not call curl or npm.

`assets/reviewed-baseline.mjs` (new) compares checked-out submodule commits and lockfile
hashes with `assets/third-party-baseline.json` and is printed by `--check` and the summary.
It labels only exact matches; a changed commit or lockfile is `DRIFT` / `unreviewed` (and
never `security-accepted`). The report does not alter fast-forward behaviour: a submodule
can still fast-forward to an unreviewed commit. `assets/external-tools-baseline.json`
(new) records per-release-asset SHA-256 values from upstream release metadata, fetched
2026-12-25: the `photocraft-cli` 0.24.6 macOS universal zip
`5550efee...5bf530a` and the four `magpie` 0.1.7201 assets (darwin-arm64
`1249a587...da818479`, darwin-amd64, linux-arm64, linux-amd64); `source` stores the two
SHA256SUMS URLs. A version or asset with no recorded checksum refuses to install.

No sudo, shell-config edit, history rewrite, TUI build or pnpm `--latest` logic exists in
the script. Copied CLI scripts are untouched tracked files.

### Reference task and reviewed source/version/license

- Reference task: full-migration ticket 04; ADR-0011 (entry and ordered phases), ADR-0016
  (hermetic acceptance), ADR-0024 (checksum provenance).
- Reference implementation: `bin/dsh-upgrade` in the read-only `../dsh-agent` checkout at
  `981f45bfeea037580a66aedcadcc2b8ec6646a6e`; that checkout's LICENSE is MIT, Copyright (c)
  2026 darklinden (same reference record as ticket 03). The script was adapted to pi
  homes; no DSH runtime invocation remains.
- Reviewed baseline: existing `assets/third-party-baseline.json` read only. External
  release metadata: the SHA256SUMS URLs recorded in the new manifest (GitHub release
  metadata for `photocraft-cli` 0.24.6 and `magpie` 0.1.7201), fetched 2026-12-25.

### Prerequisites and data sent

No live model/API call, credential or secret was used. `node --test test/pi-upgrade.test.mjs`
and `node test/smoke.mjs` use no network: a fixture `PATH` puts the real `node` first with
executable doubles for `cargo`, `npm` and `curl`; the git origins are local file repos.
The clean fixture env sets `HOME`/`TMPDIR` inside the fixture, `GIT_CONFIG_GLOBAL=/dev/null`,
`GIT_CONFIG_NOSYSTEM=1` and `GIT_ALLOW_PROTOCOL=file`. All fixture data is synthetic under
`tmp/pi-upgrade-*`.

A real run additionally needs `git`, `zsh`, `node`, `cargo` (only when a Rust build is
needed), `npm`, `curl`, `unzip`, `shasum` or `sha256sum`, and network access for submodule
fetch, release downloads and the global npm install; `PHOTOCRAFT_CLI` can supply a local
binary. The only network used for this record was a read-only HTTPS GET of public GitHub
release metadata (`SHA256SUMS`/`SHA256SUMS.txt`) and the photocraft zip; no credentials,
request bodies or API calls.

### Exact commands and fixture setup

1. `zsh -n bin/pi-upgrade` passed; `node --check assets/reviewed-baseline.mjs` passed; `node --check test/pi-upgrade.test.mjs` passed.
2. `node --test test/pi-upgrade.test.mjs` -> 17 passed, 0 failed, 0 skipped. Fixtures are
   `tmp/pi-upgrade-<label>-XXXXXX` directories: copies of `bin/pi-upgrade`,
   `assets/reviewed-baseline.mjs`, `assets/home-extensions.mjs` and
   `assets/external-tools-baseline.json`, a Node stub for `assets/pinned-dependencies.mjs`,
   an empty reviewed baseline, synthetic home source files and fake commands on a fixture
   `PATH`. They cover help/usage exit 2; `--check` no mutation/no npm/curl call and a
   home-link dry-run; submodule behind state and ff-only update; reviewed-baseline
   match/drift for source and lockfile with no `security-accepted` label; baseline drift
   in check and summary while fast-forward still moves; pinned dependency install and
   continuation after its failure; failed cargo build preserving the old binary and
   invalidating the stamp; photocraft zip checksum mismatch keeping the old binary and a
   matching checksum installing; magpie checksum install and `bin/data -> ../pi-home/magpie`;
   conflicting real `bin/data` untouched and reported; home-link conflict backup and
   unknown-link failure preserving previous links; `--no-build` skipping both dependency
   and Rust steps; global pi npm invocation and version report.
3. `node --test test/*.test.mjs` -> 105 tests, 100 passed, 0 failed, 5 skipped (the
   PowerShell tests skip because `pwsh` is unavailable). `node test/smoke.mjs` -> `ALL PASS`.
4. `./bin/pi-upgrade --check` observed on this host: exit 0, no file change, reports
   `pi: installed 1.7.0`, global npm available, submodule state, dependency readiness,
   rust state, external-tool state, home-link state and `reviewed baseline: match (8/8
   sources, 4/4 lockfiles)`.
5. Release metadata check: the upstream photocraft 0.24.6 zip SHA-256 is
   `5550efeeae6c8998746de67816a5ad5d350a0ac9db20456f6da773810fbf530a`; its extracted
   `photocraft-cli` hashes to `0d0ce615...e4420564`, equal to the pre-existing local
   reference binary. The upstream magpie 0.1.7201 darwin-arm64 entry is `1249a587...da818479`.
6. `git diff --check` -> clean. Pre-existing unrelated changes (`.env.example`, `.gitignore`,
   untracked `assets/permission-modes.json`, `bin/pi-agent.ps1`,
   `test/windows-launcher.test.mjs`) were preserved and excluded from this ticket's staging.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64; Node v26.15.0, zsh 5.9. `pi-upgrade` suite 17/17, full tracked suite 105 tests / 100 passed / 0 failed / 5 PowerShell skips, smoke `ALL PASS`, `./bin/pi-upgrade --check` exit 0. Accepts only the hermetic lifecycle contract, report-only check and reviewed-baseline reporting; real fetch/build/npm/download path was not exercised. |
| Docker Linux | not yet verified | No Linux container run was performed; Linux asset hashes are pinned but no runtime smoke exists. Not inferred from macOS evidence. |
| WSL2 | not yet verified | deferred. |
| Native Windows | not yet verified | deferred; the zsh entry is not verified on native Windows. |

### Open gaps / approved exceptions and decision references

- Ticket 01's issue record is still `ready-for-agent` although its artifacts were committed
  earlier; this ticket did not reconcile or reclassify it. Ticket 04 was implemented on
  the user's explicit instruction (see Authorization below); its `Blocked by: 01, 02` line
  is historical for 01.
- The real end-to-end `pi-upgrade` path (network submodule fetch, cargo build, npm global
  install, live external downloads) was not performed: its external prerequisites are not
  present and the unit suite uses stubs. Hermetic tests and the `--check` report are the
  only macOS acceptance; Docker Linux, WSL2 and native Windows remain not yet verified.
- `assets/external-tools-baseline.json` is provenance from upstream release SHA256SUMS
  metadata (fetched 2026-12-25), not a fresh security review; only 0.24.6 and 0.1.7201
  assets are pinned and other versions refuse until a reviewed entry is added. No
  independent signature verification beyond HTTPS GitHub metadata was performed.
- ADR-0011's omitted TUI build/pnpm `--latest` and uncopied network updates remain
  intentionally out of scope; no exception is requested. Decision references: ADR-0011,
  ADR-0016, ADR-0024.

### Next eligible ticket and remaining blockers

Reconcile ticket 01's completion record with its committed artifacts. Ticket 04 is
resolved by direct user direction without changing 01's status. Ticket 05 lists 02 and 04
as its blockers; with this record its 04 edge is delivered, but tickets 06-26 remain
blocked on their listed predecessors and no full-migration completion is claimed.

### Authorization and status exception

On 2026-12-25 the user directly instructed implementation of this ticket in this session.
That direct instruction authorized delivering and verifying ticket 04 despite ticket 01's
unreconciled issue record. The `Exception:` metadata and this record make the override
explicit; they do not mark ticket 01 resolved, waive any requirement for later tickets, or
promote any later ticket. `Status: resolved` applies only to the delivered and verified
ticket 04 slice recorded above.
