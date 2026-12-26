# Blender persistent Python kernel tool

Type: task
Status: resolved
Blocked by: 09

## Outcome

`blender_py` executes Python in the persistent GUI session kernel and returns text plus a frame when `see=true`.

## Scope

- Adapt reference kernel lifecycle/reset/timeout/output handling and persistent namespace semantics over Gateway.
- Require a properly owned GUI session; reject headless fallback for `blender_py` consistent with reference.
- Return frame as pi-supported image content/path with bounded inline budget; preserve errors/truncation behavior.

## Verification

Fake addon/kernel fixtures assert state persistence across calls, isolation/reset, timeout/error handling, `see` frame callback and no GUI-session error. Real kernel optional.

## Answer

Delivered on macOS the model-facing `blender_py` tool, its persistent GUI-only Python kernel over the existing Gateway and owned-session locks, and the bounded `see` viewport frame callback. A real GUI Blender session was not launched; the hermetic suite drives a fake WebSocket addon whose persistent Python child executes the generated wrapper against the real bundled boot/kernel runtime with stubbed `bpy`/`mathutils`.

### Delivered

- **Kernel protocol and receipts (`assets/blender/python-kernel.mjs`).** `buildPythonInvocation` generates a self-contained wrapper sent through the existing addon `execute_code` request. It imports the unchanged bundled `dsh_blender_runtime.kernel.boot`, stores user state in the live `K` module namespace, and uses the same namespace for inline `code` and `K.paths.run(file)` scripts. Variables, imports and definitions survive later calls and ordinary exceptions. `parseActOutput` handles `DSH_ACT_OK`/`DSH_ACT_ERR` receipts, nested or plain addon output, and `marker_missing`; stdout/stderr/traceback are bounded at 16000/8000/6000 characters. `formatActText`, `redactSecrets` and `sanitizeReceipt` provide the reference presentation, long-main-thread warning, secret scrubbing and display clipping without altering raw receipt structure used on success.
- **Persistent GUI-only execution (`assets/blender/python-tool.mjs`, `assets/blender/extension.mjs`).** `pi.registerTool` registers `blender_py` with `code`, `file`, `see`, `max_size`, `force`, `wait_ms` and `session_id`. Missing code/file returns `invalid_params`; no attached owned GUI session returns the session gate such as `session_unavailable`; there is no headless fallback. Execution failures return `py_error` with traceback/stdout/stderr and repair guidance. Real callers are host-derived: a child session with `parentSession` in its pi session header is a `subagent` in that parent session with its own distinct agent id, never `main`; integration coverage attaches the child, requires an exclusive grant, runs only after grant and denies again after revoke.
- **Lifecycle and isolation (`assets/blender/session.mjs`, `assets/blender/gateway.mjs`).** `SessionRegistry.beginPy`, `timeoutPy` and `endPy` implement bounded `wait_ms` acquisition (maximum 5000 ms), per-session exclusivity and timeout retention. `gateway.actAction` / `resetPythonKernel` generate namespace keys from Gateway identity, GUI session, kernel generation, addon connection epoch and reset revision. Reset recreates the persistent module namespace; owner TTL expiry increments generation, and ownership change, release/detach, disconnect/reconnect and Gateway restart isolate old variables. A timeout returns `py_still_running` with holder, started time and retry hint while retaining the lock until completion or authorized main release. Other addon failures return an error receipt and release the lock.
- **Frame callback (`assets/blender/gateway.mjs`, `assets/blender/python-tool.mjs`).** Successful calls with `see` omitted or true use `gateway.captureFrame` to request `get_viewport_screenshot` with `max_size` default 560 clamped to 120-1600. Each capture is saved as a private PNG under `<home>/blender/cache/python-frames/` and hashed (MD5 prefix, 8 hex digits); files are never automatically deleted. Raw PNG up to `MAX_INLINE_IMAGE_BYTES` (512 KiB) is returned as a pi image content block; larger frames are never inlined or cached for dedupe and every oversized receipt names its own saved path. Consecutive identical inline frames are deduplicated by kernel namespace, size and hash with the reference repeat note unless `force:true`; reset/release/reconnect cannot reuse stale cache state. Capture errors add `frame unavailable` without turning successful Python into an error. Loopback `GET /frame.png` serves PNG bytes only for caller headers passing the session read gate; `POST /act` uses the same identity and Python lock/reset path as the tool.
- **Docs/tests.** README documents the kernel, isolation, output bounds, lock/timeout behavior, frame budget/dedupe and registration. `test/blender-assets.test.mjs` includes the two new modules in the top-level whitelist; `test/blender-extension.test.mjs` asserts `blender_py` registration and child-lineage caller mapping; `test/blender-python.test.mjs` is the new eight-test hermetic suite. Fixtures live under `tmp/`, child Python runs with `-B -u`, and teardown moves fixture roots to the real OS trash via `bin/trash`.

### Verification

| Command/check | Final result on macOS |
|---|---|
| `node --test test/blender-python.test.mjs` | 8 passed: registry mutex/wait/timeout; parse/truncation/redaction; persistence across calls/inline/file/errors/secrets/reset/release/second instance; fresh owner after TTL expiry; real child attach→grant→execute→revoke; grants/mutex/wait/timeout retention/addon recovery; inline frame, dedupe, force, size clamps, `see:false`, repeated oversized path, capture failure isolation, gated HTTP frame; HTTP `/act` persistence and reset |
| `node --test test/blender-extension.test.mjs` | 5 passed including `blender_py` registration and derived subagent lineage |
| `node --test test/blender-*.test.mjs` | 52 passed, 0 failed |
| `node --test test/*.test.mjs` | 200 tests: 195 passed, 0 failed, 5 skipped solely because `pwsh` is unavailable |
| `node test/smoke.mjs`; `node --check assets/blender/*.mjs test/blender-*.test.mjs`; `git diff --check`; `bin/comment-remover` on new code/tests | ALL PASS; syntax and whitespace clean; 0 comments in authored code; bundled assets byte-identical |

Independent read-only Standards and Spec reviews ran on the working tree. Their actionable findings were fixed and rechecked: removed automatic frame-file deletion to comply with the OS-trash-only rule; stopped deduplicating oversized frames and scoped inline dedupe to the kernel lifecycle; incremented namespace generation on owner TTL expiry; derived real child-session callers as subagents in the parent session and covered attach/grant/revoke end to end; gated the HTTP frame route through caller identity/readGate. Both reviewers reported no remaining hard violations or spec blockers. One intermediate parallel Blender run hit the previously recorded flaky stale-lock contender test in `test/blender-gateway.test.mjs`; its immediate Blender-suite rerun and final full-suite runs passed.

### Limits

No real GUI Blender binary or addon was available on this host: reverse-connect of the bundled addon, its real `execute_code` main-thread behavior and real `get_viewport_screenshot` output remain not yet verified. The tests use a scripted WebSocket addon plus a real local Python process running the generated wrapper and actual bundled kernel with synthetic `bpy`/`mathutils` stubs. Docker Linux, WSL2, native Windows and real pi child-process delegation remain not yet verified. No headless fallback, advanced camera/frustum capture, jobs, op catalog or virtual GUI is claimed here.

### Completion record

- **Delivered slice and entry:** the `blender_py` pi tool, persistent per-owned-GUI-session Python kernel and viewport `see` frame callback; entry points are `pi.registerTool(createBlenderPythonTool(...))` in `assets/blender/extension.mjs`, `BlenderGateway.actAction` / `resetPythonKernel` / `captureFrame` and HTTP `/act` / `/frame.png` in `assets/blender/gateway.mjs`, and the delivered modules `assets/blender/python-kernel.mjs`, `assets/blender/python-tool.mjs`, with lock extensions in `assets/blender/session.mjs`.
- **Reference task and reviewed source/version/license:** ticket 10; behavior adapted from the read-only `third-party/dsh-blender-plugin` at the workstream's pinned commit `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d` (package `3.1.0-alpha.2`, bundled addon `2.1.1`, protocol `13`, BSD-3-Clause). No reference file or bundled addon/runtime byte was changed; the host-generated wrapper uses the bundled kernel without editing it.
- **Prerequisites and synthetic data:** macOS arm64, Node v26.15.0, Python 3.15.3. No credentials, network, external service, real Blender process or user state was used. Fixtures are synthetic repository, pi-blender home and caller identities under ignored `tmp/`, with real OS-trash cleanup through `bin/trash`. The child Python receives only synthetic `bpy`/`mathutils` stubs; loopback Gateways use port 0.
- **Exact commands and counts:** `node --test test/blender-python.test.mjs` (8 passed); `node --test test/blender-extension.test.mjs` (5 passed); `node --test test/blender-*.test.mjs` (52 passed); `node --test test/*.test.mjs` (200 tests: 195 passed, 0 failed, 5 skipped because `pwsh` is unavailable); `node test/smoke.mjs`; `node --check assets/blender/*.mjs test/blender-*.test.mjs`; `git diff --check`.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64, Node v26.15.0, Python 3.15.3: all 8 new kernel/frame tests and all 52 Blender tests pass; full suite 200 tests/195 passed/5 skipped. Hermetic fake addon plus real bundled Python boot/kernel only; real GUI Blender reverse-connect, addon execution and screenshot remain not yet verified. |
| Docker Linux | not yet verified | not run |
| WSL2 | not yet verified | not run |
| Native Windows | not yet verified | not run |

- **Open gaps / approved exceptions and decision references:** no approved exception. Real GUI Blender addon reverse-connect, main-thread `execute_code`, viewport capture and real pi child-process subagent delegation remain not yet verified; the kernel tests exercise real bundled Python with stubs and synthetic pi lineage. Linux, WSL2 and native Windows were not run. Ticket boundaries: advanced GUI capture and presence frusta are ticket 11, render/headless jobs ticket 12, inspection/modeling skill ticket 13, op catalog and ops tickets 14-16, virtual GUI ticket 17, redteam child roles ticket 23.
- **Next eligible ticket and remaining blockers:** ticket 11 (`11-blender-gui-capture-and-presence-frusta.md`) is the next numbered ticket whose listed blocker 09 is satisfied; tickets 12, 13, 14 and 17 also have satisfied listed blockers. Tickets that depend on undelivered work keep their existing `needs-info` records; no later capability is claimed by this completion.
