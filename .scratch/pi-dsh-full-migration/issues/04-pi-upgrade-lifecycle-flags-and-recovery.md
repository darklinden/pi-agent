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

Hermetic temp-git/fixture tests for no-mutation check, successful update, independent failure continuation, old artifact preservation and conflict backup. Real updater run only with explicit prerequisites, never in unit tests.

## Answer

### Delivered slice and entry

`bin/pi-upgrade` is the sole explicit preparation/update entry, adapted from the reference
`bin/dsh-upgrade` (ADR-0011) to pi's homes and extension links. It runs in the ADR order:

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
   downloaded artifact's SHA-256 against `assets/external-tools-baseline.json` before an
   atomic install, and keep the previous artifact on a checksum mismatch. `PHOTOCRAFT_CLI`
   installs a local executable as-is. `MAGPIE_CLI_PORTABLE` (default on; `--no-magpie-portable`
   or `0` disables) maintains `bin/data -> ../pi-home/magpie` (target `pi-home/magpie`); a
   conflicting real `bin/data` is left untouched and reported; a dangling link is repaired.
5. `upgrade_global_pi`: `npm install -g @earendil-works/pi-coding-agent@latest`, reporting
   before/after versions.
6. `reconcile_home_links`: for every home directory other than the magpie data directory,
   `assets/home-extensions.mjs --skip-validation` reconciles the managed `extensions/`
   symlinks; non-symlink conflicts are backed up under `backups/extensions/<home>/` and
   reported. The new optional `--skip-validation` flag is the upgrade-only path: it skips
   shared-plumbing validation because the dependency/build phases own that state.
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

`--check` is report-only and makes no change and no network call: it prints installed
global pi and its availability, submodule ahead/behind against the last fetch (no fetch),
`assets/pinned-dependencies.mjs check` readiness, rust binary presence and commit stamp,
photocraft/magpie installed state and the magpie portable-link state, and home-link
completeness (dry-run action plan). It does not call curl or npm.

`assets/reviewed-baseline.mjs` (new) compares checked-out submodule commits and lockfile
hashes with `assets/third-party-baseline.json` and is printed by `--check` and the summary.
It labels only exact matches; a changed commit or lockfile is `DRIFT` / `unreviewed` (and
never `security-accepted`). The report does not alter fast-forward behaviour: a submodule
can still fast-forward to an unreviewed commit. `assets/external-tools-baseline.json`
records the SHA-256 values for photocraft-cli 0.24.6 (`0d0ce615...`) and magpie 0.1.7201
(`1249a587...`), taken from the reference checkout's local artifacts; a version with no
recorded checksum refuses to install.

No sudo, shell-config edit, history rewrite, TUI build or pnpm `--latest` logic exists in
the script. Copied CLI scripts are untouched tracked files.

### Verification

- `node --test test/pi-upgrade.test.mjs` passed 16/16 on macOS (Darwin arm64), Node v26.15.0,
  zsh 5.9. Hermetic fixtures under `tmp/pi-upgrade-*` cover: help/usage exit 2; `--check`
  no mutation and no npm/curl invocation; submodule behind state and ff-only update;
  reviewed-baseline match/drift for source and lockfile with no `security-accepted` label;
  baseline drift in check and summary while fast-forward still moves; pinned dependency
  install invocation and continuation after failure; failed cargo build preserving the old
  binary and invalidating the stamp; photocraft checksum mismatch preserving the old
  binary and matching checksum installing; magpie checksum install and
  `bin/data -> ../pi-home/magpie`; conflicting real `bin/data` untouched and reported;
  home-link conflict backup and unknown-link failure preserving previous links; `--no-build`
  skipping both dependency and Rust steps; global pi npm invocation and version report.
  External commands/downloads are stubbed on a fixture `PATH`.
- `node --test test/*.test.mjs`: 104 tests, 99 passed, 0 failed, 5 skipped (PowerShell
  tests skip because `pwsh` is unavailable). `node test/smoke.mjs`: ALL PASS.
- `./bin/pi-upgrade --check` observed on this host: exit 0, no file change, reports pi
  installed 1.7.0, submodule ahead/behind, dependency readiness, rust stamps, external
  tool state, home-link state and `reviewed baseline: match (8/8 sources, 4/4 lockfiles)`.
- Real updater run (network/submodule fetch, cargo, npm global install, external
  downloads) was not performed: its prerequisites are not present in the unit suite and
  it is not claimed as runtime acceptance. macOS hermetic tests are the delivered
  evidence; Linux, WSL2 and native Windows remain not yet verified.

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
