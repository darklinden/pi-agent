# Blender GUI capture tool and presence frusta

Type: task
Status: needs-info
Blocked by: 09

## Outcome

`blender_see` captures viewport, camera and custom-angle frames with reference options, and addon presence frusta reflect real Gateway observations.

## Scope

- Implement capture modes/fixed aspect-size tiers, frame/sequence collection, image result budget and errors for unavailable GUI/session.
- Route animation/batch renders to `blender_run(kind=render)` instead of `see`.
- Preserve Gateway presence observations delivered to bundled addon so frusta drawing remains; do not recreate DSH Web Presence/settings tabs or TUI chips/@ mentions.
- Expose `/blender presence` and `/blender jobs` read-only checks from this home.

## Verification

Fake Gateway capture fixtures assert parameter mapping, bounded images, sequence handling, redirect to jobs and presence/status output. Real rendered frame optional visual smoke.
