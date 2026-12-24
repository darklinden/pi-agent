# pi-upgrade lifecycle, flags and failure recovery

Type: task
Status: needs-info
Blocked by: 01, 02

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
