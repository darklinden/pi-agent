# Purge base prompt layers, audit and explicit first-use enablement

Type: task
Status: needs-info
Blocked by: 02

## Outcome

The pi-jailbreak purge extension is loaded at boot with side effects off until explicitly enabled, then provides reference prompt injection, boost, refusal handling, retry and audit.

## Scope

- Home-local purge state under `<agentDir>/purge/`; `prompt-inject.md`, defaults/reset, injection body, tail boost, refusal detection/retry chain, audit log, explicit `/purge on|off` persisted once enabled (no host patch/restart). First boot makes no prompt/sampling change.
- Hooks via supported pi extension API; never patch pi/DSH files. No `@ganziliang/pi-purge` dependency. Preserve reference-verifiable behavior and MIT attribution only if ideas reused.
- Status exposes effective switches and paths through pi TUI, not DSH Web/dsh-go.

## Verification

Mock pi events assert inert first boot, explicit enable persistence, injection/boost, retry bounds, audit and reset; no real refusal-generation prompts or network.
