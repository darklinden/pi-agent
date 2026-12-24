# Blender virtual GUI for Windows and Linux

Type: task
Status: needs-info
Blocked by: 08

## Outcome

The reference virtual-gui behavior is available as a human-opted runtime feature on supported Windows/Linux hosts without automatic startup installation.

## Scope

- Implement human runtime-only opt-in, agent-start default denial, platform gates and reference plans/instructions.
- Explicit `/blender doctor --fix` only may perform documented limited xvfb/pkexec install on allowed distributions; VirtualGL/GPU drivers remain manual. Startup and agent actions never auto-install/download.
- Report platform-specific prerequisites clearly; no macOS claim.

## Verification

Unit fixtures for platform gate/consent/plan generation and no-startup-write. Runtime proof requires supported Linux/Windows environment; on this host record `not yet verified`, never pass.
