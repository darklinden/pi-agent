# Read-only installation diagnostics and native Windows entry

Type: task
Status: ready-for-agent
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
