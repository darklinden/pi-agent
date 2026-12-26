# Blender op specialized validators and render-guard adapters

Type: task
Status: needs-info
Blocked by: 16

## Outcome

The ext validator operations and render-guard operations have real bundled-runtime or host integrations and are exercised with actual receipts instead of being claimed from catalog metadata.

## Scope

- Deliver `ext_gltf_validate` and `ext_ext_mesh_check` (2 ops), including the external validator/venv prerequisites the bundled runtime reports as missing.
- Deliver `render_guard_render_state`, `render_guard_render_wait`, `render_guard_render_reset`, `render_guard_render_guard_install` and `render_guard_render_guard_selftest` (5 ops) with the real live Gateway pipeline and flag-writer integration they require.
- Keep structured unavailable responses for missing validators or pipeline dependencies.

## Verification

Real validation receipts for valid and deliberately broken GLTF/mesh fixtures; guarded live render state transitions and install/selftest evidence against a disposable session. Seven ops remain pending and unclaimed.
