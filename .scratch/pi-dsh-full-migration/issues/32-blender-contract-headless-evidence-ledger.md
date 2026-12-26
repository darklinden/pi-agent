# Blender contract headless evidence capture and ledger population

Type: task
Status: needs-info
Blocked by: 16

## Outcome

Contract evidence can be captured on a supported headless-safe path and the contract ledger records real, checkable evidence provenance instead of being delivered with an empty evidence list.

## Scope

- Deliver `contract_evidence` (1 op) by providing a headless-safe capture/evidence route or documenting and testing a real display/OpenGL prerequisite without pretending background mode works.
- Deliver `contract_ledger` (1 op) populated from verified evidence and actual drift/staleness checks, not a structurally successful call with `evidence: []`.
- Preserve explicit failures when capture is unsupported or stale.

## Verification

Real evidence artifact and ledger receipt in headless Blender 4.5.4 or in an explicitly supported GUI session; stale/missing evidence demotion tests. The observed bundled `render.view` call fails in background mode with `RuntimeError: Error: Cannot use OpenGL render in background mode (no opengl context)`, so these two ops remain pending.
