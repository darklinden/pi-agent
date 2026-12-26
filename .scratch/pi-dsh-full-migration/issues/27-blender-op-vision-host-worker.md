# Blender op vision host-local worker

Type: task
Status: resolved
Blocked by: 16

## Outcome

The eight `vision` catalog operations run through a real host-local vision worker and return honest, fixture-backed results through `blender_op`.

## Scope

- Deliver `vision_status`, `vision_analyze`, `vision_compare`, `vision_detect`, `vision_track`, `vision_pass`, `vision_selftest` and `vision_help` (8 ops).
- Assemble an installed host-local detection/analysis worker with its model and runtime prerequisites; Gateway must keep returning structured `vision_unavailable` when it is absent.
- Verify session/ownership gates, bounded image input, worker failures and deterministic fixture evidence. Do not treat a scripted worker or absent model as delivered vision behavior.

## Verification

Real worker status/selftest and representative analyze/compare/detect/track/pass receipts with local fixture images; negative coverage for missing worker/model. No real worker was assembled or captured for these eight ops during ticket 16.

## Answer

Delivered on macOS (Darwin arm64). All eight catalog operations (`vision_status`, `vision_analyze`, `vision_compare`, `vision_detect`, `vision_track`, `vision_pass`, `vision_selftest`, `vision_help`) are routed through the host-local runtime and counted as delivered: the catalog is now **201 fixture-backed delivered / 38 pending**. No scripted or fake worker is used for any vision receipt.

### Delivered

- **Real worker, pinned provenance.** `assets/blender/vision/worker/` is the unchanged BSD-3-Clause reference worker from pinned `third-party/dsh-blender-plugin/runtime/vision/worker` (`b56b892bdcc28e8e8798a30e985b9ecf8329ba6d`), with all 14 Python files, `requirements.lock` and `GPU-DIY.md` byte-verified against the reference and recorded in the asset manifest/NOTICE. The host-local `assets/blender/vision/*.mjs` adaptation keeps the worker protocol, argument validation, model gate, PNG/pass decoding and manager behavior; the Gateway spawns it directly with no DSH runtime or supervisor dependency.
- **Explicit prerequisite installer.** `assets/blender/vision/install.mjs --home pi-home/pi-blender/blender --python <GIL-enabled CPython 3.11-3.13>` validates the home and interpreter (rejecting free-threaded builds that do not match the pinned wheel tags), selects only matching wheels from the pinned lock, verifies download size and SHA-256, installs a private venv with `--require-hashes --no-deps --only-binary=:all:`, verifies the copied model before atomic publication, writes owned model metadata/licenses and records atomic install state. The installer is explicit only: Gateway startup and every `vision_*` op never download/install anything. Python wheels, onnxruntime and model weights are not committed.
- **Installed and exercised prerequisites on this host.** Private ignored state under `pi-home/pi-blender/blender/vision/` contains the managed venv and verified model. `status` and `selftest` report Python `3.11.15`, OpenCV headless `5.0.0` (`opencv-python-headless 5.0.0.93`, wheel SHA-256 `030ca5e0837a2963ab36ef896baa9767eb8d2b83353fb28af5a521e40dd8756f`), NumPy `2.4.6` (wheel SHA-256 `110f8b71aacb688ec69062bb7f6938a0f8acb01b7c1c4beb453c65b6d234584d`), no onnxruntime, and `yolov5n.onnx` (3,981,910 bytes, SHA-256 `04f0e55c26f58d17145b36045780fe1250d5bd2187543e11568e5141d05b3262`, GPL-3.0). Install state records `hashVerified:true`, `hashPolicy:"require-hashes"`, `backend:"opencv"`, `device:"cpu"` and the attribution/licenses for the worker, wheels and model.
- **Gateway translation and honest absence.** `vision_status`, `vision_help` and pure-JS `vision_pass` work without Python or a worker process. Status does not trust the install record alone: it re-verifies the pinned model hash and metadata presence, and probes the managed interpreter's real OpenCV/NumPy imports and versions before reporting an install ready; worker readiness performs the same import probe. The five worker-backed operations require the real runtime: without a launchable worker the outer response remains structured `vision_unavailable` (`stage:"vision"`, `retryable:false`, fix/evidence/fallback) and HTTP `503`; an absent/disabled/misconfigured model or DNN gate stays a structured config failure and never returns fabricated detections. Once running, unexpected worker exit is reported and the next request restarts it within the bounded manager budget.
- **Committed deterministic fixtures.** `test/fixtures/vision/` contains reproducible PNG scenes/motion frames, RGBA input and native gray16/rgb16 render-pass maps plus a manifest. Eight real receipts captured through the live loopback Gateway with `PIA_BLENDER_DNN=on` are recorded in `assets/blender/op-fixtures.json` and mapped in `op-coverage.json`; workspace prefixes and volatile preview prefixes are relative, while versions/hashes/durations are the observed values. No host-absolute path is committed.

### Real observed behavior

| Op | Observed through the real Gateway/runtime |
|---|---|
| `vision_status` | Managed venv/model verified as above; worker remained `stopped` with `pid:null` before any worker-backed call. |
| `vision_selftest` | Six real checks passed (`import`, `synthetic_ops`, `contours`, `ecc`, `flow`, `dnn`); `dnn` passed without loading ONNX, as designed. |
| `vision_analyze` | 160x120 RGB fixture: foreground bbox `[31,27,90,86]`, one contour area `2732`, Laplacian variance `770.07`. |
| `vision_compare` | Shifted/tinted fixture aligned by ECC; translation `[3.9989, 2.9984]`, IoU `1`, changed pixels `0%`; both real preview PNGs were written under the owning home. |
| `vision_track` | Four-frame fixture with explicit LK: 11 tracks, first displacement `[18,0]`, points `[[51,28],[57,28],[63,28],[69,28]]`; Farneback also exercised live. |
| `vision_detect` | Real OpenCV DNN CPU inference loaded the verified ONNX model and returned one NMS detection: class `32` (`sports ball`) at `[240,200,302,262]`, confidence `0.7993` (rounded), from 25,200 raw candidates to 21 above threshold to 1 after NMS. |
| `vision_pass` | Decoded the committed depth/normal/object-index/alpha maps into real summaries: depth mean `5.062351 m`, Cube `60` px / median `3.930014 m`, Sphere `55` px / median `6.309964 m`, alpha coverage `0.449219`. |
| `vision_help` | Published the host-local eight-op contract, `PIA_BLENDER_DNN=on` / `features.dnn=true` enablement, DNN/DIY boundaries and local docs pointer. |

### Verification

- New `test/blender-vision.test.mjs`: 9/9 pass on this host, including real HTTP Gateway round trips through the actual managed venv/ONNX model (not skipped), fixture determinism, provenance/model-byte checks, installer wheel selection, a full installer assembly into a fresh isolated home from verified caches and injected metadata-only responses, corruption detection for truncated model/cv2 artifacts, session-free operation with zero write-grant checks, no attached sessions/instances, worker SIGKILL recovery, normal disposal with no surviving worker PID, bounded URL/glob/missing-file/ROI/count/frame/model-id rejection, corrupt PNG and a header-only image exceeding the 64 MP ceiling returning `vision_image_too_large`, and isolated negative homes proving `vision_unavailable`, `dnn_no_model`, `dnn_disabled` and missing/unconfigured model behavior. The real-runtime cases self-skip only on a checkout without the explicitly installed ignored runtime and its verified cache.
- Affected suites `test/blender-op.test.mjs`, `test/blender-assets.test.mjs`, `test/blender-config.test.mjs`, `test/blender-gateway.test.mjs`, `test/blender-extension.test.mjs` and the new vision suite pass after updating old pending/absent-status expectations. Final full-suite totals and review are recorded in the delivery summary below.

### Limits

Verified only on macOS arm64 with the CPU OpenCV backend and Python 3.11. Linux/WSL2/native Windows install/runtime behavior, Python 3.12/3.13 environments, GPU/onnxruntime backends and a live Blender GUI are not claimed by this ticket. `vision_status`/`selftest` explicitly report `onnxruntime:null` / not installed; no live defensive/security capability is implied by synthetic detection fixtures. The installed venv/model are reproducible local state, not tracked release artifacts.

### Delivery summary

- **Read-only Standards review:** hard findings were the Gateway constructing its vision runtime before initializing the injected clock, this completion record claiming missing final evidence, installer help advertising only Python 3.11 while accepting 3.11-3.13, and the unavailable fix omitting the installer's required `--home`. All were fixed: the clock is initialized first, this summary records final evidence, help/README specify GIL-enabled 3.11-3.13, and the fix includes a complete command template. Actionable judgement calls were also reduced by reusing the manager's authoritative worker-op list and the shared default config/venv helpers and by giving the launch helpers accurate names.
- **Read-only Spec review:** findings were the lack of end-to-end installer coverage, status trusting stale install records/corrupt packages, non-atomic model publication, and free-threaded Python 3.13 being misclassified as ordinary cp313. All were fixed and regression-tested: a real fresh-home installer assembly runs in the suite from verified caches with injected metadata-only replies; status and readiness probe actual imports and verify the pinned model hash; model publication now verifies a temporary copy before rename; installer probes reject free-threaded interpreters. The original Outcome wording is clarified by the evidence above: three operations are pure host-local JS and the five worker-backed operations run through the real Python process. Inherited reference runtime-config branches beyond verified OpenCV CPU are not claimed as validated platform coverage.
- **Final validation:** macOS Darwin arm64, Node `v26.15.0`; `node --test test/*.test.mjs` passed **460 tests, 455 passed, 5 skipped for unavailable `pwsh`, 0 failed**. The new vision suite passed 9/9 without skips on this installed host. Syntax checks passed for the authored runtime/installer/Gateway/test modules and the comment audit found no comments in authored/edited code. An intermediate full run exposed the pre-existing timing-sensitive `concurrent stale-lock reclaimers elect exactly one owner...` test in untouched home-lock code; isolated reruns demonstrated the flake, and the final full run passed it and every other test. No `third-party/dsh-blender-plugin` source was modified; the unrelated untracked `assets/permission-modes.json`, `bin/pi-agent.ps1` and `test/windows-launcher.test.mjs` were preserved and are not part of this delivery.
