# 0006. Launch defaults: regular TUI, hard-passed model, no project trust

- Status: accepted
- Date: 2026-11-30

## Context

Every default here is a choice someone will want to change later, and the reason is not
visible from the code alone:

- pi's `--tui-mode fullscreen` draws in the alternate screen; the terminal scrollback is lost.
- `--model` can be omitted, in which case pi falls back to whatever the home's settings say —
  which is exactly the drift the launcher exists to prevent.
- pi asks about project trust on first boot in a directory; a session that blocks on a prompt
  is not a launcher.

## Decision

- **TUI**: `--tui-mode regular` is the default, so the transcript stays in scrollback.
  `PIA_TUI_MODE=fullscreen` opts in.
- **Model**: `--model pi-agent/<PIA_MODEL>` is passed on every boot, never inferred from
  settings. A stale `settings.json` cannot change the route.
- **Trust**: `defaultProjectTrust: never` is written to the home; `PIA_PROJECT_TRUST=ask` or
  `always` is the escape hatch, and saved `/trust` decisions still outrank the default.
- **Network**: `PI_OFFLINE=1` and `PI_SKIP_VERSION_CHECK=1` are exported by default. They are
  `unset`, never set to `0`, when turned off — pi treats a set value as "on".
- **Version**: no version check at boot. The pi version moves at install/upgrade time; the
  README states the requirement instead.

## Consequences

- `pi-agent foo --model bar` passes `bar` through, because the caller's flag is appended after
  the launcher's; the launcher's own value is the default, not a lock.
- Trust is never granted implicitly, so a repo with project-local settings needs an explicit
  `/trust` or `PIA_PROJECT_TRUST`.
- Booting a newer pi does not warn here; an incompatible flag fails at `exec` time with pi's
  own error.
