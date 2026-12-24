# 0011. pi-upgrade is the explicit preparation and update entry

- Status: accepted
- Date: 2026-12-24
- Relates to: [0010](0010-reference-cli-tools-are-copied.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

The reference `dsh-upgrade` refreshes submodules, builds local binaries, prepares external tools, upgrades global `dsh` and updates profiles. pi-agent needs the same explicit lifecycle entry, and the maintainer decided that it should also upgrade `pi`.

## Decision

`bin/pi-upgrade` is derived from `bin/dsh-upgrade` and is the explicit preparation and update entry for pi-agent. Its phases run in this order:

1. Initialize missing submodules and fast-forward every tracked submodule to its branch tip, including the pinned third-party pi extension sources.
2. Reinstall locked production dependencies for the third-party pi extensions.
3. Build `bin/ai-bridge` and `bin/ma` with `cargo build --release` (skippable when the commit stamp still matches).
4. Obtain and checksum-verify `photocraft-cli` (macOS only) and `magpie` (macOS/Linux only); maintain `bin/data -> ../pi-home/magpie` for magpie's portable config.
5. Upgrade global `pi` with `npm install -g @earendil-works/pi-coding-agent@latest`.
6. Reconcile each home's `extensions/` symlinks; back up non-symlink conflicts to `backups/` and report them.
7. Print the summary.

Steps fail independently: a failed step keeps the previous binaries and links, later independent steps still run, and the final exit is 1. A usage error exits 2; a completed run exits 0, as does a completed `--check`. No step uses sudo, edits shell configuration or rewrites git history.

Flags:

- `-n, --check`: report only; no fetch, pull, build or install. Reports installed/available global `pi`, submodule ahead/behind relative to the last fetch (no network fetch), third-party pi extension dependency state, `ai-bridge`/`ma` presence and stamp, `photocraft`/`magpie` install state, and home-link completeness.
- `--no-pi`: skip the global `pi` upgrade.
- `--no-submodules`: skip submodule init/update.
- `--no-build`: skip the Rust builds and third-party pi extension dependency install.
- `--no-photocraft`, `--no-magpie`, `--no-magpie-portable`: keep the reference meanings.
- `--no-home-links`: skip home extension-link reconciliation (replaces `--no-plugins`).
- Environment overrides `PHOTOCRAFT_CLI`, `PHOTOCRAFT_CLI_VERSION`, `MAGPIE_CLI_VERSION`, `MAGPIE_CLI_PORTABLE` keep their reference meanings.

The DSH TUI build and the pnpm-profile `--latest` logic are not carried over. Copied non-`dsh-*` CLI scripts are tracked repository files and are not refreshed from the network. Startup never downloads, builds or updates.

## Consequences

The upgrade script is adapted to pi's homes and extension links rather than DSH profiles and plugins. Magpie's portable data directory moves from the reference `dsh-home/magpie` to `pi-home/magpie`. Failure isolation and the report-only `--check` contract are part of the deliverable.
