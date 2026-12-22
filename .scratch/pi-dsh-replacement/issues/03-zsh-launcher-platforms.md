# Zsh launcher platform acceptance

Type: task
Status: resolved
Blocked by: 01

## Scope

Verify the zsh launcher, model route, home lifecycle, instructions, permissions and startup failure behavior on macOS and Linux.

## Acceptance

Record independent macOS and Linux evidence, exact offline commands, external prerequisites, and known gaps. Startup must not download or update binaries.

## Answer

The zsh launch contract, route/configuration assembly and permission/extension ordering passed offline syntax and dry-run smoke checks on macOS and Linux. The Linux run used Docker image `node:22-bookworm`, installed zsh in the disposable container, and used a stub `pi` executable for dry-run checks. No real model request or interactive pi session was run. The check did not trigger binary acquisition or updates.

Verification evidence:

- macOS (Darwin arm64): `zsh -n bin/pi-agent` and `node test/smoke.mjs` passed.
- Linux (Docker `node:22-bookworm`): `zsh -n bin/pi-agent` and `node test/smoke.mjs` passed with a temporary `pi` stub on PATH.
- Linux prerequisite: Docker daemon and the Node 22 Bookworm image; zsh was installed inside the disposable container for the run.
- The container log reported loading the checkout environment. Credential isolation was not established. Repeat in a synthetic checkout before relying on that property. No live provider behavior was verified.

The checks cover syntax, generated route/configuration behavior and dry-run argument/extension ordering only. A real pi TUI launch, live provider route, and interactive session lifecycle remain unverified and must not be inferred from this ticket. WSL2 and native Windows are separate tickets.
