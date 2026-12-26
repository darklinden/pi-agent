# Blender op vision host-local worker

Type: task
Status: needs-info
Blocked by: 16

## Outcome

The eight `vision` catalog operations run through a real host-local vision worker and return honest, fixture-backed results through `blender_op`.

## Scope

- Deliver `vision_status`, `vision_analyze`, `vision_compare`, `vision_detect`, `vision_track`, `vision_pass`, `vision_selftest` and `vision_help` (8 ops).
- Assemble an installed host-local detection/analysis worker with its model and runtime prerequisites; Gateway must keep returning structured `vision_unavailable` when it is absent.
- Verify session/ownership gates, bounded image input, worker failures and deterministic fixture evidence. Do not treat a scripted worker or absent model as delivered vision behavior.

## Verification

Real worker status/selftest and representative analyze/compare/detect/track/pass receipts with local fixture images; negative coverage for missing worker/model. No real worker was assembled or captured for these eight ops during ticket 16.
