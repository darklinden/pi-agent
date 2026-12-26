# Blender op motion analysis and export families

Type: task
Status: needs-info
Blocked by: 16

## Outcome

The ten bundled motion operations are individually validated against Blender 4.5.4 headless or have explicit upstream/runtime fixes, with no fabricated rig, joint, or export evidence.

## Scope

- Deliver `motion_joints`, `motion_joint`, `motion_infer_axis`, `motion_measure`, `motion_export_urdf`, `motion_export_usda`, `motion_status`, `motion_reset`, `motion_selftest` and `motion_help` (10 ops).
- Investigate the observed bundled `motion_selftest` failure and the standalone measure/export paths before marking any operation implemented.
- Gateway leaves the specialized motion route unavailable until real fixture-backed results exist.

## Verification

Real headless receipts for every delivered motion operation, including valid and invalid-armature cases and parsed/validated URDF/USDA outputs where export is claimed. No motion operation was promoted to delivered in ticket 16.
