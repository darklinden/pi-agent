# Blender host adaptation, bundled addon and pi-blender front

Type: task
Status: needs-info
Blocked by: 02

## Outcome

`bin/pi-blender` boots the pi-owned Blender host which speaks the reference Gateway protocol with the unchanged bundled addon.

## Scope

- Track/bundle reference addon 2.1.1 unchanged with GPL LICENSE and notices; host adaptation retains BSD attribution, no alternate bridge/MCP.
- Implement loopback Gateway endpoint on port 29877 accepting addon dial-out, discovery/health/status/operator diagnostics and connection lifecycle. No DSH/Cordis import.
- Retire old `blender-bridge.py`, `blender.mjs`, four-tool `blender.ts` slice. All endpoints, lock, queue, jobs, snapshots, vision, config and one-time migration reside in `pi-home/pi-blender`; no shared root or `~/.dsh`.
- Add thin local-only front and `/blender status|doctor`; missing host extension/deps fails loud, absent Blender only makes tools unavailable. Env/config precedence per ADR-0020.

## Verification

Protocol fixtures/fake addon test discovery, auth/hello handshake and status; license/asset manifest; dry-run; real Blender+addon only if available else unverified prerequisite.
