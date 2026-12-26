# Blender op interactive GUI view operations

Type: task
Status: needs-info
Blocked by: 16

## Outcome

The GUI-only `view` catalog operations are verified in a real interactive Blender interface, with their session restrictions and effects documented honestly.

## Scope

- Deliver `gui_frame`, `gui_shading`, `gui_open` and `gui_help` (4 ops) through the intended interactive GUI route.
- Verify that background/headless sessions cannot claim these operations succeed and that frame/shading/open side effects are observed, not inferred from planned code.
- Gateway currently returns structured `route_unimplemented` for this specialized route; do not count that refusal as delivery.

## Verification

Real GUI Blender session evidence for frame capture, shading changes and opening a fixture file, plus negative headless/unavailable-session tests. Headless Blender 4.5.4 captures did not verify these four interactive operations.
