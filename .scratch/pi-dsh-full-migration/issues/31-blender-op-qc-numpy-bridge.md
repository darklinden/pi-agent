# Blender op low-level QC numpy bridge

Type: task
Status: needs-info
Blocked by: 16

## Outcome

The low-level render QC operations accept their required numeric array inputs through an explicit, safe bridge and return verifiable measurements rather than JSON-list failures.

## Scope

- Deliver `qc_align_rotate`, `qc_mask_auto`, `qc_metrics`, `qc_profile`, `qc_profile_diff`, `qc_load`, `qc_crop` and `qc_mask` (8 ops).
- Define how arrays cross the host boundary, for example bounded encoded artifacts or a session-scoped loader, without silently guessing dtypes/shapes or weakening validation.
- Preserve structured errors for malformed arrays; the observed `AttributeError: 'list' object has no attribute 'shape'` crash paths are not successful behavior.

## Verification

Real captured receipts from synthetic arrays in headless Blender, covering rotation, masks, metrics, profiles, crop and load, plus malformed-input and size-bound refusals. The eight low-level ops remain pending with no fixture or delivered claim.
