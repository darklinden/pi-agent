# 0017. Home front ends prepare locally and fail loudly on missing defining capabilities

- Status: accepted
- Date: 2026-12-24
- Relates to: [0009](0009-home-owns-capability-set.md), [0014](0014-plan-and-workspace-write-from-third-party-extensions.md), [0016](0016-acceptance-seams-are-per-home-and-hermetic.md)

## Context

The reference thin front ends handle missing pieces differently: Blender gates on its build, Unity reports a missing profile, while SillyTavern and Jailbreak warn and continue without their feature. The migrated launcher has a stronger contract: a home is defined by its capability set, shared plumbing is the security baseline, and startup never downloads, builds or updates.

## Decision

- Every `bin/pi-*` front end fixes its own home, performs local offline preparation only, then hands over to the shared launcher with the same arguments.
- Local preparation may create or update the selected home's directories, default settings, extension symlinks and native MCP/tool configuration. It reads `.env` and existing user state, never downloads, builds, installs or updates.
- Launch fails loudly before starting when shared plumbing is missing for any home: the permission table or rule engine, the plan-mode package, the sandbox package, or their required installed dependencies. It must not silently boot without the permission baseline or workspace confinement.
- Launch fails loudly when a non-default front end's defining capability extension or required dependency is missing, naming the problem and pointing to `pi-upgrade`.
- An absent external runtime backend (Blender application, Unity Editor, Photocraft CLI) does not block boot; only its own tools or MCP server become unavailable.

## Consequences

The old degraded boot for missing shared plumbing is retired; extension-level fail-closed refusal remains defence in depth. The former `pi-agent-apps`, `pi-agent-services`, `pi-agent-commit`, `pi-agent-sync`, `pi-agent-comment-remover` and `pi-agent-tavily` helpers are not target entries. The obsolete `pi-agent-check.mjs` installation checker and its `assets/check-installation.mjs` base leave the target surface as well, because they report the removed speech and PowerShell foundation. `bin/pi-agent.ps1` remains the pre-existing experimental native Windows path, untouched and not counted as verified. The new `bin/pi-*` front ends and copied reference CLI tools are the target surface.
