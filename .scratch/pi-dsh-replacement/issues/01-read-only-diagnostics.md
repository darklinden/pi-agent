# Read-only installation diagnostics and native Windows entry

Type: task
Status: resolved
Blocked by: none

## Scope

Provide a Node-based presence-check entry point that works without .env, a model request, dependency installation or configuration writes. Emit human-readable output or JSON and nonzero status for missing required components. Clearly distinguish presence from version compatibility and platform acceptance.

## Verification

- Run `node --test test/check-installation.test.mjs` offline.
- Run `node bin/pi-agent-check.mjs --json` against the current checkout.
- Do not interpret a passing report as native Windows launcher support, verified plugin dependencies, service connectivity or complete DSH replacement.

## Platform evidence

- macOS: not yet verified in this issue
- Linux: not yet verified in this issue
- WSL2: not yet verified in this issue
- Native Windows: not yet verified; `pwsh` is unavailable in the current environment

## Remaining work

Versions, dependency resolution, explicit setup/upgrade and four-platform runtime acceptance remain separate work. The native PowerShell launcher is present but not executed in this environment because PowerShell is unavailable.

## Answer

The read-only presence diagnostic is implemented as `node bin/pi-agent-check.mjs`, with JSON output available through `--json`. It does not read `.env`, resolve credentials, install dependencies, or write configuration. Missing required commands/files cause a nonzero exit; optional mode-layer files and the non-Windows PowerShell entry do not fail the core presence report. The report explicitly limits itself to presence and does not claim versions, runtime compatibility, service connectivity, or platform acceptance.

Verification on the current macOS host:

- `node --test test/check-installation.test.mjs` — 6 passed, 0 skipped.
- `node bin/pi-agent-check.mjs --json` — valid JSON, `ok: true` for the current checkout.
- No `.env` or real credentials were read; no external request was made.

Platform evidence for the diagnostic entry itself:

- macOS: supported and tested for offline presence reporting.
- Linux: not yet verified.
- WSL2: not yet verified.
- Native Windows: not yet verified; the PowerShell launcher/runtime remains untested here.

The diagnostic does not close dependency resolution, explicit preparation/update, launcher runtime, service connectivity, or other capability matrix rows. Ticket 02 is the next ticket unblocked by this diagnostic implementation.
