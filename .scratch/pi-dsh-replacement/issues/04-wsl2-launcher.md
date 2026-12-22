# WSL2 launcher and filesystem acceptance

Type: task
Status: needs-info
Blocked by: 01

## Scope

Verify launcher behavior, path handling, permissions and trash integration under WSL2 without treating it as native Windows evidence.

## Acceptance

Record WSL2-only evidence and explicit differences from Linux and native Windows.

## Current evidence

Docker Linux acceptance is recorded in ticket 03 and does not count as WSL2 evidence. The current runner is macOS; no WSL2 host or `wsl.exe` runtime is available. Launcher path, mounted-drive and OS-trash behavior under WSL2 therefore remain unverified.

## Next step

Run the launcher and trash checks inside a real WSL2 distribution, recording its distro/version and whether the workspace is on the Linux filesystem or a mounted Windows drive. Do not infer WSL2 support from the Linux container.
