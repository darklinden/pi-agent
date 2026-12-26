# Blender op specialized validators and render-guard adapters

Type: task
Status: resolved
Blocked by: 16

## Outcome

The ext validator operations and render-guard operations have real bundled-runtime or host integrations and are exercised with actual receipts instead of being claimed from catalog metadata.

## Scope

- Deliver `ext_gltf_validate` and `ext_ext_mesh_check` (2 ops), including the external validator/venv prerequisites the bundled runtime reports as missing.
- Deliver `render_guard_render_state`, `render_guard_render_wait`, `render_guard_render_reset`, `render_guard_render_guard_install` and `render_guard_render_guard_selftest` (5 ops) with the real live Gateway pipeline and flag-writer integration they require.
- Keep structured unavailable responses for missing validators or pipeline dependencies.

## Verification

Real validation receipts for valid and deliberately broken GLTF/mesh fixtures; guarded live render state transitions and install/selftest evidence against a disposable session. Seven ops remain pending and unclaimed.

## Answer

Delivered on macOS (Darwin arm64), Node v26.15.0, with real GUI Blender 4.5.4 LTS, bundled addon 2.1.1 / protocol 13 and CPython 3.11. The catalog now has **208 fixture-backed delivered / 31 pending** operations: the two `ext` and five `render_guard` operations are delivered with seven primary fixtures. This resolves the slice, not the full migration.

### Delivered

- **Host-local external validators.** `assets/blender/ext-check.mjs` and `ext/gltf-validate-runner.mjs` run `gltf_validate` through `gltf-validator` and `ext_mesh_check` through `open3d_check.py`. Commands are argument arrays with `shell: false`; Node/Python are spawned asynchronously with bounded combined output and the 120-second timeout so validation does not block Gateway heartbeats. Only a clean zero-status exit may supply a report; partial output followed by timeout, overflow, a fatal signal or abnormal exit is rejected. Timeout/overflow terminates the POSIX process group or the Windows process tree (`taskkill /T /F`) before returning. Native candidates precede the mapped WSL fallback. Native Windows uses `venv\Scripts\python.exe`; WSL receives mapped Linux interpreter, runner, input and extension-directory paths.
- **Honest prerequisite and failure boundaries.** Missing executables return structured `validator_unavailable` with `installed:false`, attempted commands and a directly runnable absolute extension-directory install hint. A validator process that did start but timed out, overflowed output or emitted no report returns `validator_failed` without a missing-dependency install claim. Reports that did start and reported a caught import failure remain `validator_unavailable`; malformed mesh input keeps the bundled script's explicit error without inventing an install failure. Nothing downloads or installs dependencies at startup or call time.
- **Real local prerequisites.** The ignored task-local runtime `ext` directory has `gltf-validator` (`2.0.0-dev.3.10`) and an Open3D `0.20.0` Python environment. The macOS arm64 Open3D wheel needed a local dependency repair: the official Homebrew core `libusb` 1.0.28 arm64 bottle dylib was copied into that environment, rewritten with `@loader_path` and re-signed ad hoc. This is confined to the ignored local environment, not a system installation or committed artifact. Real imports and validator runs succeeded.
- **Live render guard.** `assets/blender/render-guard.mjs` implements `render_state`, `render_wait`, `render_reset`, `render_guard_install` and `render_guard_selftest`. Flag reads reject links, malformed JSON and oversized state; the 15-minute stale threshold is fixed consistently on both host and bundled Python sides. `render_wait` actually clears a stale local marker and reports `stale_cleared` only when removal succeeded. The Gateway wires render guard to the bundled `render.render_guard` module through the authorized addon pipeline and requires a ready session for its write operations.
- **Fresh-render write gate.** Gateway main-thread commands now consult the host-visible fresh flag before sending and return structured `render_busy` with a `BUSY_RENDER` explanation and HTTP 409, without reaching Blender. A stale/absent flag allows the command. Reset/install/selftest normalize thrown, missing or non-object remote failures instead of top-level false success; reset preserves the local removal outcome alongside structured remote failure.
- **Fixtures, metadata and audit.** Seven real-response fixtures are pinned: `t28-ext-gltf-validate`, `t28-ext-ext-mesh-check`, and `t28-render-guard-{render-state,render-wait,render-reset,render-guard-install,render-guard-selftest}`. The five render fixtures came from real loopback `/plan` calls against GUI Blender and the bundled writer. The stale fixture's marker was aged by changing `since` and recomputing the matching `since_iso`; this is disclosed in observed metadata. Ticket 28 was removed from the stale pending split list. The manifest still records only bundled payload components; newly indexed shipped host modules are covered by the real offline smoke. Reviewed coverage/fixture pins, audit compatibility line and documentation were updated.

### Real observed behavior

- **External validators (five real host-local response sets).** Valid triangle glTF returned `ok:true`, zero errors/warnings/infos/hints and validator version `2.0.0-dev.3.10` as reported by that package. Deliberately unresolved-reference glTF returned `ok:false` with a genuine validator report (`UNRESOLVED_REFERENCE`, `NODE_EMPTY`) rather than unavailable. Closed cube OBJ returned Open3D `0.20.0`, eight vertices, twelve triangles, watertight and manifold/orientable; open cube returned ten triangles and `watertight:false`; no-triangle OBJ returned the bundled explicit triangle-read error with no `validator_unavailable` code.
- **Live guard integration.** The real authorized session observed an absent flag idle, then installed and passed bundled selftest evidence. A bundled writer mark became host-visible busy within milliseconds. While fresh, real HTTP `/plan` for a main-thread command returned HTTP 409 `ok:false`, `code:"render_busy"`, `stage:"render_guard"`, and no addon execution; `render_wait` with a 1-second cap timed out still busy after about 1.2 seconds. Authorized `render_reset` then recovered both local and remote state. The same error shape and busy guidance are preserved through `/act` Python calls by deterministic integration tests. Busy guidance names `render_wait`; it states that `kind="render"` still uses the GUI main thread and only suggests `kind="headless"` when a separate background process fits the task.
- **Asynchronous writer cleanup.** In a second mark, a timer registered inside the real Blender process invoked the bundled writer clear while the host flag was marked; real `render_wait` returned idle after about 804 ms, and a probe showed host and bundled state synchronized and idle with `cleared_by:"ticket28-live-complete"`. This is a real bundled writer callback, **not** a render-engine completion event or timed real render. Observed metadata counts six actual bundled writer dispatch calls: three explicit marks, the timer callback clear and two successful reset recoveries; timer registration and result receipts for the same clear are counted once.
- **Stale and authorization boundaries.** After aging the real marker consistently, state reported `stale:true`, `busy:false`, age about one hour; authorized reset cleared it and synchronized the bundled module. Missing session returned HTTP 503 `session_unavailable`; after stopping Blender, reset/selftest were refused at the Gateway session gate with HTTP 409 `session_in_use`. Direct missing-callback/throw/non-object remote failures are deterministic tests, not represented as real stopped-addon receipts.

### Verification

- `node --test test/blender-ext-render-guard.test.mjs`: **13 tests, 13 passed, 0 failed** (path routing, async process failures/timeouts including partial-report rejection and real descendant termination, real Python/Node runners, flag safety and render-guard failure semantics).
- `node --test test/blender-op.test.mjs`: **28 tests, 28 passed, 0 failed** (including real loopback Gateway routing, serialization/redaction, busy rejection and authorization gates).
- `node --test test/blender-assets.test.mjs`: **2 tests, 2 passed, 0 failed**; reviewed migration audit tests: **6 passed, 0 failed**.
- `node --test --test-name-pattern='real offline pi through bin/pi-blender' test/home-runtime-smoke.test.mjs`: **1 passed, 0 failed** after staging the new shipped modules. An initial full run failed this smoke because `git ls-files` staging did not yet include the untracked modules; adding them to the index fixed the packaging integration without changing the payload manifest.
- Final `node --test test/*.test.mjs`: **507 tests, 502 passed, 5 skipped for unavailable `pwsh`, 0 failed**, exit 0. The skip is the existing PowerShell-only verification boundary, not a new ticket-28 skip. A final focused read-only review found the partial-report, descendant-cleanup, `/act` error-shape and busy-guidance defects above; each was regression-tested and fixed before this suite run and receipt recapture.
- Migration audit remains honestly **incomplete**: 208 delivered / 31 pending, pending owners 29–35 plus the three separate surface operations; no platform-matrix cells are promoted by operation fixtures. The overall migration is not complete.

### Limits

- Real validator execution is observed only on macOS arm64. Native Windows, WSL2 and Linux execution were not run; their path mappings and missing-process fallbacks have deterministic tests only. POSIX process-group cleanup is exercised with real synthetic parent/descendant processes; the Windows `taskkill` branch is implemented but not executed on Windows.
- The real GUI integration covers the bundled module's mark/clear writer and scheduled in-process cleanup. Actual render-engine start/completion timing, a long-running GUI render and GPU/interactive viewport behavior remain unverified.
- Validator dependencies and the local Open3D dylib repair are ignored environment state, not delivered portable installers or committed binaries. Another host must install them explicitly; missing prerequisites still fail with actionable structured responses.
