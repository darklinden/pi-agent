# Blender op families for modeling, measurement and parametric surfaces

Type: task
Status: needs-info
Blocked by: 14

## Outcome

Reference modeling, reference-image measurement and parametric-surface operation families dispatch with faithful parameters and results.

## Scope

- Cover catalog ops for primitive/basic modeling, silhouette/hole/symmetry/feature/scale measurement with pixel units when scale unknown.
- Cover parametric loft/rail/profile/four-sided surfaces, continuity/curvature/self-intersection/thickness checks and reproducible `spec_hash`/GLB export behavior.
- Record per-op reference mapping and mark only implemented families in coverage manifest.

## Verification

Fake Gateway schema/result fixtures plus deterministic synthetic mesh/spec checks where pure computation is available; real Blender op samples optional when installed.
