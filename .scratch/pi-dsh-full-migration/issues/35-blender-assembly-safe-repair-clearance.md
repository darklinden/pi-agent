# Blender assembly safe repair clearance delta

Type: task
Status: needs-info
Blocked by: 16

## Outcome

Safe assembly repair plans and applies a translation that actually delivers the declared clearance, not only removal of the initial overlap, and the repaired scene is verified by a fresh scan and gates.

## Scope

- Correct the bundled `assembly.assembly:repair` translation plan semantics. In the real captured dry-run, `required_mm` is 20.5 (20 mm overlap plus 0.5 mm clearance) and `why` claims a 20.5 mm translate, but `delta_units`/`delta_mm` are `[-20,0,0]`. The executor applies that delta, so the result has zero clearance rather than the promised 0.5 mm.
- Decide the correct contract: include clearance in delta and post-separation overlap checks, or remove the unsupported clearance promise and report the real resulting gap consistently. Preserve policy limits and declared-allow exemptions.
- Keep the bundle immutable for this workstream unless an approved host adapter can correct this faithfully; no host code currently alters the runtime delta. The observed `t16-asm-repair` response is excluded from the delivered fixture manifest; only the mismatch recorded here and in coverage exclusion notes is retained.

## Verification

Real headless Blender receipts for planning and applying a safe repair: plan delta/required fields agree, a fresh measurement confirms the promised clearance without new clashes, gates re-run honestly, and max-move/policy/allow-negative cases remain bounded. Until then `assembly_repair` remains pending and no safe-repair delivery is claimed.
