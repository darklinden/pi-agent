# Blender turntable MP4 and gate deliver runtime blockers

Type: task
Status: needs-info
Blocked by: 16

## Outcome

Turntable video output really produces a valid MP4 when requested, and delivery-gate execution reaches the real exporter rather than crashing inside the bundled wrapper.

## Scope

- Resolve the Blender 4.5.4 incompatibility in the bundled `geometry.blockout.present` path where `ImageFormatSettings.media_type` is unavailable. The observed PNG frame sequence fallback is real but returns `ok:false, degraded:true, video:false`; it is not delivered MP4 evidence for `blockout_turntable`.
- Resolve the bundled `workflow.gate.api` delivery path that references undefined `K` when calling `export.deliver`. The observed gate `verdict:"pass"` with delivery `ok:false, blocked:true` is not successful delivery for `gate_deliver`.
- Fix through an approved host compatibility layer or upstream runtime change; `third-party/` and bundled runtime bytes/manifests remain read-only for this workstream.

## Verification

Real headless Blender receipt with an MP4-demuxable video artifact for turntable and a real gated delivery receipt/exported artifact through the Gateway route; structured failure tests must remain when prerequisites fail. Both ops stay pending and fixture-free.
