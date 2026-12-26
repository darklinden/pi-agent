# Blender assembly, blockout/video and delivery-gate op families

Type: task
Status: resolved
Blocked by: 14

## Outcome

Reference assembly audit/repair, blockout/video-reference generation and visual acceptance/delivery gate families dispatch correctly.

## Scope

- Implement manifest validation, clash/hidden/contact/gap/floating/contained classification, safe repairs, gated GLB/FBX/OBJ export with manifest/merge ledger.
- Implement declarative low-poly blockout, orthographic/perspective references and turntable MP4 job handoff.
- Implement same-camera render/reference comparison, defect crops/measurements, defect-injection evaluation and delivery block on gate failure.
- Record remaining catalog ops not yet mapped and deliver them here or in explicit split tickets; all 239 must end assigned.

## Verification

Fake op/Gateway tests for classifications, safe repair gating, export ledger, turntable handoff and blocked delivery. Real outputs optional with installed Blender; never fabricate render evidence.

## Answer

Delivered on macOS. Of the 138 operations originally assigned to ticket 16, **95 are delivered with real captured receipts** and **43 are explicitly split into pending tickets 27-35**. Across the whole 239-op catalog, coverage is now **193 delivered / 46 pending**: the 95 here, 94 implemented ticket-15 ops, four ticket-14 fix ops, three upstream surface refusals still owned by ticket 15, and the 43 reassigned ops. Every one of the 239 catalog entries has an owner and a status; no pending operation has a fixture or a delivered claim. `assets/blender/python/dsh_blender_runtime/` and the reference checkout were not modified.

### Delivered

- **Real runtime receipts and behavioral fixtures (`assets/blender/op-fixtures.json`, `assets/blender/op-coverage.json`).** All 95 newly delivered operations have actual planned arguments and responses captured from the bundled runtime in Blender 4.5.4 LTS on macOS (`--background --factory-startup`). Workspace-root prefixes in captured values were normalized to relative paths; observed hashes, byte counts and timings are otherwise preserved. They span audit (14), qc (8), qc-render (3), pipe (7), assembly (7), blockout (6), eval (3), calib (3), visualreport (3), gate (6), animation (3), render (3), deliver (3), plan (8), contract (17) and montage (1). The 95 fixtures were added to the existing 98, giving exactly one fixture for each of the 193 delivered rows.
- **Assembly and contract evidence is measured, not simulated.** The real assembly scan covered 10 objects/45 pairs and returned `verdict:"fail"` with `clash:1, hidden_ok:1, contact:1, gap:1, float:5, contained:1, unresolved:0, gap_far:40, candidates:4, near_pairs:1, tested:5`. Merge planning returned `outputs.written:false` and `gate:"skipped_dry_run"`; the final real gated export passed all 6/6 enabled gates and wrote GLB/FBX/OBJ+MTL, manifest and ledger; the GLB, FBX and PNG files were inspected for their real file signatures. Contract `destructive_guard` preserves the intentional `ok:false, allowed:false, code:"Unsupported Destructive Merge"` refusal as a logical error. Contract verification/mate-check/interference evidence includes supported measured contact on touching 100 mm cubes, zero undeclared interference offenders, and a real Markdown report.
- **Other captured behavior.** Real headless EEVEE (`BLENDER_EEVEE_NEXT`) QC render produced a 96×96 PNG (5033 bytes) and JSONL receipt; real montage produced a 210×130 PNG (1005 bytes) from two views. Evaluation ran all 27 cases and captured 27/27 (`verdict:"pass"`). Visual report honestly returned `verdict:"fail"` for a cropped notch with IoU 0.8829, defect crop and overlay. Delivery exported and verified real OBJ artifacts (`passed:19, failed:0`). Animation reported real displacement of 1 m over 10 samples but `verdict:"degraded"` because no armature/joint evidence was present; it did not invent bones or joints. Pipeline storage/run/selftest and plan load/order/build/graph/status operated on real captured state.
- **Gateway routing and validation (`assets/blender/op-gateway.mjs`).** Runtime bootstrap now resolves the legacy `gate -> workflow.gate` alias alongside `vehicle` and `img`. Delivered `deliver_*` routes call the `export.deliver` alias dispatcher through the shared module-dispatch template (including nested `args.args` unwrapping where present); `render_*` routes use declared subaliases or the bundled dispatch table; `qc_render_*` calls `render.qc_render.dispatch`; montage is invoked directly with canonical keyword arguments. The exported `montageKwargs` validator returns a consistent `{ok:true, kwargs}` or structured `{ok:false, code:"invalid_params"}` result. It accepts `images` or `paths`, copies the list, and rejects unknown keys, non-array/empty/conflicting aliases, non-string or blank paths, and wrong option types/ranges (positive integer `cols`; integer `tile` 48-2048; nonempty string `out`; string-array `labels`; nonnegative integer `grid`; positive finite `scale_m`). Pending specialized motion/GUI routes remain structured `route_unimplemented` (501); vision/ext host-local unavailability is unchanged.
- **Long-job handoff only.** Only `qc_render_views` (not catalog/help calls) and `blockout_turntable` accept truthy `asJob` to submit a `headless` job to the Gateway queue and return `mode:"job"` with the accepted job ID and follow-up hint, never a completed render result. QC render submits `render_views` with `outdir`/default `eevee` (or the requested engine) and returns the expected JSONL path; turntable submits bundled `geometry.blockout.turntable`, removes control-only `asJob`/`file`/`timeoutMs` from script arguments and forwards a nonempty `file` plus timeout to the worker. Missing queues and queue rejections return structured, redacted failures rather than throwing or claiming acceptance.

### Explicitly deferred: 43 operations

| Ticket | Ops | Scope and observed prerequisite |
|---|---:|---|
| [27](27-blender-op-vision-host-worker.md) | 8 | `vision_*`: no assembled host-local worker/model; Gateway reports `vision_unavailable`. |
| [28](28-blender-op-ext-validators-render-guard.md) | 7 | `ext_gltf_validate`, `ext_ext_mesh_check` need missing validator/venv prerequisites; five `render_guard_*` ops need real live pipeline/flag-writer integration. |
| [29](29-blender-op-gui-view-operations.md) | 4 | `gui_frame`, `gui_shading`, `gui_open`, `gui_help`: require a real interactive GUI session and side-effect/capture verification. |
| [30](30-blender-op-motion-analysis-export.md) | 10 | Bundled `motion_*` analysis/export paths were not promoted; the shipped selftest was observed failing and standalone measure/export need individual real fixtures. |
| [31](31-blender-op-qc-numpy-bridge.md) | 8 | Low-level QC array ops (`align_rotate`, `mask_auto`, `metrics`, `profile`, `profile_diff`, `load`, `crop`, `mask`) expect numpy arrays; JSON lists fail outside the structured result path with `AttributeError: 'list' object has no attribute 'shape'`. An explicit safe array bridge is required. |
| [32](32-blender-contract-headless-evidence-ledger.md) | 2 | `contract_evidence` needs real OpenGL rendering: headless attempt failed with `RuntimeError: Error: Cannot use OpenGL render in background mode (no opengl context)`. Consequently `contract_ledger` cannot be populated with real captured evidence headlessly; the raw call with `evidence:[]` is not claimed delivered. |
| [33](33-blender-turntable-video-gate-deliver-blockers.md) | 2 | `blockout_turntable` MP4 hits missing `ImageFormatSettings.media_type` on Blender 4.5.4 and only degraded to real PNG frames (`ok:false, degraded:true, video:false`); `gate_deliver` reaches a passing gate but the bundled wrapper fails on undefined `K` in its `export.deliver` call (`ok:false, blocked:true`). Neither is fixture-backed or delivered. |
| [34](34-blender-op-montage-help-duplicate-routing.md) | 1 | The real `render.montage` help response was observed, but the authoritative catalog assigns both duplicate plain `help` entries the `workflow.contract` route. Plain `help` and `montage:help` therefore reach contract help rather than the observed montage help. Its response is not in the delivered fixture manifest; it remains unclaimed until unambiguous routing exists. |
| [35](35-blender-assembly-safe-repair-clearance.md) | 1 | A real `asm_repair` dry-run plan exposed a bundled-runtime defect: `required_mm` is 20.5 (including 0.5 clearance) and `why` promises that translation, but `delta_units`/`delta_mm` are `[-20,0,0]` and only remove overlap. The response is excluded from delivered fixtures and only the observed mismatch is recorded here and in ticket 35; safe clearance repair is not claimed until planning/applying and fresh verification are consistent. |

The delivered fixtures are real headless bundled-runtime captures; the two excluded candidates are documented only by their observed mismatch in tickets 34/35 and have no fixture response in the manifest. None establishes real interactive GUI addon execution, headless OpenGL evidence capture, MP4 output, or Linux/WSL2/native Windows behavior, and none of those are claimed here.

### Verification

| Check | Result |
|---|---|
| `node --test test/blender-op.test.mjs` | 26 passed, 0 failed. Includes updated 193-fixture/46-pending coverage invariants and owner totals, replay of all 193 delivered fixtures through the tool, live scripted-addon replay of all delivered dispatch rows including ticket-16 families, dedicated live Gateway tests for deliver/render/qc-render route shapes, strict montage alias/path/option normalization and logical invalids, qc-render catalog metadata never being queued by `asJob`, queued/unavailable/rejected jobs, pending motion/GUI 501 responses, and regression assertions over the real assembly/policy/render/evaluation/visual evidence. |
| Full `node --test test/*.test.mjs` | Exit 0: 280 tests, 275 passed, 0 failed, 5 skipped where `pwsh` is unavailable (PowerShell execution not verified). |
| Asset integrity | `test/blender-assets.test.mjs` passed after moving only task-generated bundled-runtime `__pycache__` directories to the real OS trash; bundled file lists/manifests remain unchanged. |
| Smoke and static checks | `node test/smoke.mjs` -> `ALL PASS`; `node --check` on `op-gateway.mjs` and `test/blender-op.test.mjs`; both coverage/fixture JSON files parse; `git diff --check` passed. |
| Independent read-only review | Both `code-review` axes were run on the uncommitted diff. Spec identified three issues: incomplete montage validation (fixed with path and typed/range checks plus consistent result envelopes), duplicate-help montage mislabeling (retracted to ticket 34), and unsafe repair clearance mismatch (retracted to ticket 35); assertions no longer endorse the bad delta. Standards found no hard violations; its false-job-handoff finding for `qc_render_catalog/help` with `asJob` was fixed and regressed, and helper duplication/unreachable fallback/unused parameter were removed. Follow-up verification is recorded in the final commit. |
