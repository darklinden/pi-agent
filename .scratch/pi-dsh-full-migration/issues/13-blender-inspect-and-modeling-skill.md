# Blender read-only inspection and bundled modeling skill

Type: task
Status: needs-info
Blocked by: 08

## Outcome

`blender_inspect` lists/executes only read-only addon commands with reference old-write hints, and `pi-blender` exposes bundled `blender-modeling` guidance.

## Scope

- Adapt read-only command allowlist/catalog and output shaping through Gateway; removed write commands return `wrong_tool` guidance, never execute.
- Install/mount reference bundled MIT skill only in the owning home's skill discovery; retain LICENSE/NOTICE and avoid exposing it in other homes.
- Do not recreate DSH-only `blender-all` PTC preset or native selection chips.

## Verification

Fake Gateway asserts allowed reads and rejected mutations/unknown commands; skill discovery fixture confirms only pi-blender loads it. No DSH paths.
