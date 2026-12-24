# 0016. Acceptance seams are per-home, hermetic, and never claim untested platforms

- Status: accepted
- Date: 2026-12-24
- Relates to: [0008](0008-full-migration-scope.md), [0009](0009-home-owns-capability-set.md), [0011](0011-pi-upgrade-is-the-explicit-update-entry.md), [0014](0014-plan-and-workspace-write-from-third-party-extensions.md)

## Context

Acceptance is per home: a home only exposes its own capability set. Runtime tests must not depend on real API keys or network calls, and only macOS is available for direct runtime verification in this workspace.

## Decision

- Launcher and configuration tests use fixture homes and assert that each home's `extensions/` contains only shared plumbing plus its own capability extensions. The default `pi-agent` home contains only shared plumbing; old speech, images and model-bridge extensions are absent.
- `PIA_DRY_RUN=1` emits the final `pi --agent-dir ... --no-extensions --extension ...` argument list in deterministic sorted order without writing to the home. This dry-run argument assertion is the primary isolation seam.
- macOS runtime smoke exercises each home locally without network or credentials and confirms the permission hooks, plan mode and sandbox extension load.
- `pi-upgrade` is tested hermetically with temporary git repositories and fixture directories for `--check`, fast-forward, failure preservation and conflict backup behavior.
- Linux runtime smoke belongs in CI or a container when available; otherwise Linux is recorded as unverified, never as passed.
- WSL2 and native Windows tests remain deferred. Windows workspace confinement is currently unsupported because the chosen sandbox package has no Windows backend.

## Consequences

Platform status is reported honestly in the platform matrix. Passing hermetic and macOS tests does not imply Linux or Windows runtime verification.
