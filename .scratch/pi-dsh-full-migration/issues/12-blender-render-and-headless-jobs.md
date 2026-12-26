# Blender render and headless background jobs

Type: task
Status: resolved
Blocked by: 08

## Outcome

`blender_run` is the sole job entry for GUI render jobs and addon-independent headless Blender jobs, collecting logs and rendered frames.

## Scope

- Implement submit/status/wait/collect/cancel/list/tune for kinds render/headless, immediate job id return, bounded output/log/artifact collection and cancellation process-tree behavior.
- Headless path discovers installed Blender executable, runs scripts against fresh background process without addon dependency, captures frames; GUI render uses Gateway session.
- Persist job state under home; one home's jobs never visible elsewhere. Handle timeouts/failure/cancel cleanup without losing user artifacts.

## Verification

Fake workers/Gateway test lifecycle, races, wait timeout, logs/frames, cancel and tune. Real Blender headless smoke only when installed; record prerequisite if absent.

## Answer

Delivered on macOS and verified through hermetic fake-worker/Gateway suites plus real Blender 4.5.4 LTS headless smoke. Real GUI addon execution, native Windows, Linux, and WSL2 remain unverified.

### Delivered

- **Model entry and presentation (`assets/blender/run-tool.mjs`, `assets/blender/extension.mjs`).** `blender_run` registers `submit/status/wait/collect/cancel/list/perf/tune/help`, returns a job id immediately from submit, validates parameters before host access, exposes the bounded job schema, formats structured failures/logs/artifacts, and forwards declarative render timeouts. Unimplemented preload, passes, cache, shot/expect and other non-contract inputs are rejected rather than silently ignored.
- **Durable per-home queue (`assets/blender/job-model.mjs`, `job-store.mjs`, `job-queue.mjs`, `process-supervisor.mjs`).** Schema-2 jobs stay private to `<home>/blender/`; corruption is quarantined, logs/artifacts/events/results are bounded and writes are atomic. Admission enforces pending 64, GPU 1, CPU 2 and owner quota 8 with priority/FIFO ordering. Wait timeout does not cancel; cancellation is idempotent; restart recovery marks interrupted work failed and resumes queued work. Private staging cleanup checks normalized real paths and every removal targets an owned staging directory, not user files. Failed termination keeps the job running with its staging and handle so cancel can be retried instead of freeing capacity for overlap.
- **Process and headless isolation (`assets/blender/job-executors.mjs`, `process-supervisor.mjs`, `job-args.mjs`).** Headless discovers Blender (or `PIA_BLENDER_EXE`), stages inputs privately, spawns a fresh detached background worker without the addon, supplies run/output/args/options environment and runtime bootstrap, supports script/file/outdir/args/env/timeout/out_json/hard exit, and records bounded stdout/stderr and new frames. Timeout/cancel signals the POSIX process group or Windows task tree; orphan reaping verifies the recorded executable identity before signaling and counts only successful terminations. Declarative `buildRenderPython` executes the selected scene, frames, engine, resolution, samples, format, camera and output template and emits `RENDER_DONE`.
- **GUI rendering (`assets/blender/gateway.mjs`, `job-executors.mjs`).** Render jobs go only through an attached, owned Gateway Python session, never headless. Session errors are structured and preserve the session code/stage/fix. A canceled/timed-out GUI job does not claim Blender stopped: the Python lease remains held until the addon replies or the connection closes, preventing another job from entering the same session concurrently. Artifacts preserve pre-existing user files by baseline and collect only new files; cancellation keeps logs and frames already on disk. HTTP `POST /job`, `POST /perf` and model tune use the same caller ownership and `render.perf` dispatch.

### Verification

| Check | Result |
|---|---|
| New job suites (`test/blender-jobs.test.mjs`, `test/blender-job-workers.test.mjs`, `test/blender-run.test.mjs`) | 32 passed, 0 failed: queue/model/store races, real POSIX process-tree cancel, bounded artifacts, retryable cancel failure, path ownership, Gateway/tool lifecycle, busy/GUI lease behavior, timeouts, isolation and tune |
| Full suite (`node --test test/*.test.mjs`) | 241 tests: 236 passed, 5 skipped (PowerShell unavailable), 0 failed |
| Real headless smoke on this macOS host | `/Applications/Blender.app/Contents/MacOS/Blender` 4.5.4 LTS: fresh detached worker imported the bundled runtime and staged inline script, received quoted args, `DSH_RUN_ID=job-real-smoke`, output dir and `dont_write_bytecode=True`, rendered a 48×32 PNG into requested outdir, exited 0 in ~7.4s, persisted stdout/stderr logs and collected the PNG artifact. A final post-fix startup smoke exited 0 in ~0.3s with no bundled bytecode cache writes. |
| Real declarative render Python | Generated code parsed by `python3 ast` and rendered in real Blender 4.5.4 with `--factory-startup`: `frame_0001.png` existed with PNG signature (1547 bytes) and `RENDER_DONE` reported the frame path. |

Review fixes added explicit regressions for unsafe camera literal interpolation, Blend-relative trailing-slash output directories, camel-case aliases, caller lease retention after GUI cancel, cancellation cleanup failure and lexical staging path traversal, orphan PID reuse verification, and README/map documentation drift. No GUI Blender window was started. Real GUI reverse-connect, actual addon-side final render and cross-platform headless verification remain prerequisites; render passes/cache/preload and screenshot/expect job modes remain outside this ticket's delivered contract.
