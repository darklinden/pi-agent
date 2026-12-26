# Blender GUI capture tool and presence frusta

Type: task
Status: resolved
Blocked by: 09

## Outcome

`blender_see` captures viewport, camera and custom-angle frames with reference options, and addon presence frusta reflect real Gateway observations.

## Scope

- Implement capture modes/fixed aspect-size tiers, frame/sequence collection, image result budget and errors for unavailable GUI/session.
- Route animation/batch renders to `blender_run(kind=render)` instead of `see`.
- Preserve Gateway presence observations delivered to bundled addon so frusta drawing remains; do not recreate DSH Web Presence/settings tabs or TUI chips/@ mentions.
- Expose `/blender presence` and `/blender jobs` read-only checks from this home.

## Verification

Fake Gateway capture fixtures assert parameter mapping, bounded images, sequence handling, redirect to jobs and presence/status output. Real rendered frame optional visual smoke.

## Answer

Delivered on macOS the `blender_see` GUI-only capture tool, real observation publication to the unchanged bundled addon's presence frusta, and read-only `/blender presence` / `/blender jobs` checks for this pi-blender home. Tests use a real loopback Gateway with a scripted WebSocket addon and synthetic `tmp/` homes; no real GUI Blender session or rendered image is claimed.

### Delivered

- **Reference capture contract (`assets/blender/see-tool.mjs`, `assets/blender/extension.mjs`).** `blender_see` is registered by the Blender extension with the reference viewport/camera/custom arguments and explicit prompt guidance. Validation rejects invalid modes/options before touching a host. Viewport/custom frames use the exact fixed tiers (`1:1` 544/768/1024/1280, `4:3` 640/960/1280, `16:9` 1024/1152/1280; default 16:9 1024×576; aspect alone takes its smallest tier), fail `invalid_params` instead of clamping, and map `current` or offscreen `viewport` requests with fixed dimensions. Camera admission accepts only 544/768/1024/1280 long-edge tiers, maps a name or default scene camera to `{mode:"camera",camera,max_size}`, reports `preview_only`/`dof_ignored`/`motion_blur_ignored`, and maps PANO/unsupported failures to `unsupported` with `blender_run(kind=render)` guidance. Animation modes, explicit frame/range/batch/final-render options and camera sequences are rejected with the same future-render routing; no code execution, scene write, Blender auto-start or headless fallback exists in `blender_see`.
- **Frames, bounded images and sequences (`assets/blender/see-tool.mjs`).** `full:true` maps the reference default first editor (`area:0`) or explicit area to the Gateway's pause-safe screenshot channel at 1024px with the reference window-framebuffer preview text. It publishes `SEE full · 整窗口截图，未记录观察位姿` without recording a pose. Viewport/custom/camera/sequence captures are saved as private PNGs under `<home>/blender/cache/see-views/`, validated, and hashed by the first eight MD5 hex digits. A raw frame over the 512 KiB inline budget (overridable for tests, including zero) is never embedded or cached for dedupe and returns its own disk path and budget note. Identical frames dedupe per view/tier/area with the reference repeat note and `force:true` override. A sequence samples one explicitly chosen viewport/custom pose with `seconds` 0.2–20, `fps` 0.5–8 and `round(seconds*fps)` in 1–32, never sends diagnostics/force/area/full or executes code, skips individual failed samples, and returns `backend_error` without fallback when all fail. Its successful shots report latency/hash/timeline/distinct count/`static=true`, attach at most six distinct frames within the cumulative inline budget, and record every shot's durable path, inline/duplicate status and skip reason.
- **Unavailable GUI/session errors (`assets/blender/see-tool.mjs`).** Validation runs before host access. Missing/unready/ambiguous/absent-ID sessions produce `session_required`, `session_ambiguous`, `session_not_found` or `session_not_ready` with attach/list/Connect guidance; unavailable host and caller identity produce `gateway_unreachable` and `caller_identity_required`. Explicit ready `session_id` selects only that instance. No path creates a headless worker or launches Blender.
- **Real Gateway capture and normalized observations (`assets/blender/gateway.mjs`).** `gateway.captureView(spec,{instanceId,timeoutMs})` sends the addon's read-only `get_viewport_screenshot` `spec` payload, enforces a host-chosen PNG path, parses runtime JSON metadata, validates the written PNG and normalizes matrices/dimensions/camera/frame/lens/ortho/regional/warning data. `captureFrame` retains its Python-compatible parameters and maps full captures to the addon's `window` or numeric editor area with an optional timeout. Loopback `POST /view` requires caller headers and the session read gate, serves PNG bytes or `asJson`, and exposes URL-encoded normalized `X-DSH-View` JSON consistent with the reference runtime view header.
- **Presence publication and lifecycle (`assets/blender/gateway.mjs`, `assets/blender/session.mjs`).** The registry now exposes internal `update_view`, `presence_notice` and `update_selection` actions. A successful viewport/custom/camera capture records the real normalized pose with `updatedAt`, `followUser:false`, viewpoint and matrices/dimensions and pushes it; a sequence publishes only its first successful fixed pose; full publishes a notice. With the bundled addon's `presence_update` capability the Gateway sends the reference fire-and-forget `{type:"presence_update",params:{presence}}` with no `requestId`; otherwise it retains the reference `get_viewport_screenshot({presence: JSON-string})` legacy wire fallback without taking a screenshot. The unchanged bundled addon advertises `presence_update` and applies payloads on its main thread for frustum drawing. Human pause events republish the paused state with current rows; non-owner detach removes that agent's rows; owner release sends an empty row set before clearing. Delivery is best-effort and never turns a successful capture into an error. The workspace `/blender presence` command formats only these host-recorded rows; no DSH Web Presence panel, settings tab, TUI chips or `@` mentions were added.
- **Read-only checks (`assets/blender/gateway.mjs`, `assets/blender/extension.mjs`).** `/blender presence` and `/blender jobs` start the normal pi-owned host lazily and read only. Presence lists agent short id/name, viewpoint/activity, elapsed time and instance, or the exact empty message `Blender Presence · 0 agents`. Jobs reads only this home's existing `queue/queue.json` reference schema-2 snapshot if present, never creates/rewrites it, maps persisted records into bounded legacy rows, sorts running first then duration, clamps `limit` 1–100, and prints `作业 N 个在跑 / 共 M 个：` with id/status/duration/script basename or `没有 headless 作业`. No job engine, submission or render tool is implemented here; until ticket 12 persists jobs the real list is empty. `/host/jobs` and `/host/state` are loopback-only GET snapshots; host state reports actual listening/pending counts, human pause map, real session/agent observations, queue counts and gateway uptime instead of fabricated lease/render state.

### Verification

| Command/check | Final result on macOS |
|---|---|
| `node --test test/blender-see.test.mjs` | 9 passed: validation/tier/render redirects; viewport/custom/camera mapping, normalized format, real pose presence, duplicate/force and warnings/PANO mapping; oversized and zero-budget inlining; full window/editor mapping, notice and HTTP areas; fixed-view sequence timing, first-pose push, six-distinct limit, static/partial/all-fail and cumulative budget; missing/ambiguous/not-ready/unreachable/caller errors; direct `presence_update`, notice/selection/pause, detach/release clear and legacy wire fallback; HTTP `/view` binary/asJson/header/errors, truthful host state; extension registration, commands, empty and synthetic persisted queue read-only parsing |
| `node --test test/blender-assets.test.mjs` | 2 passed, including the updated host-module inventory with `see-tool.mjs`; bundled addon/runtime bytes unchanged |
| `node --test test/blender-extension.test.mjs` | 4 passed; updated tool registration and command completions |
| `node --test test/blender-python.test.mjs` | 8 passed; existing persistent kernel and frame callback unchanged |
| `node --test test/blender-*.test.mjs` | first run 61 tests: 60 passed, 1 failed only on the previously recorded flaky `concurrent stale-lock reclaimers` contender; isolated rerun passed and immediate Blender-suite rerun passed 61/61 |
| `node --test test/*.test.mjs` | first run 209 tests: 203 passed, 1 failed only on that known stale-lock contender, 5 skipped solely because `pwsh` is unavailable; immediate full-suite rerun passed 204, 0 failed, 5 skipped |
| `node test/smoke.mjs`; `node --check assets/blender/*.mjs test/blender-*.test.mjs`; `git diff --check`; `bin/comment-remover` on authored modules/tests | ALL PASS; syntax/whitespace clean; 0 comments in authored code; bundled assets unchanged |

Two independent read-only sub-agent reviews ran on the authored diff. Standards reported no documented-standard hard violations, only non-blocking duplication/naming judgement calls. Spec reported three Low findings: the legacy presence fallback was retained because the reference `runtime/gateway/presence-push.ts` explicitly preserves it for addons without `presence_update` (the actual bundled addon always advertises and uses the direct path); the read-only jobs snapshot was retained because reference `JobStore` uses this same home `queue/queue.json` schema 2 and ticket 12 will be its writer; the fabricated host-state fields were removed and replaced with actual registry/pending/pause/uptime observations with a regression assertion. Fixtures are synthetic under ignored `tmp/` and moved to real OS trash by `bin/trash`; unrelated dirty files were untouched.

### Limits and completion record

- **Delivered slice and entry:** `pi.registerTool(createBlenderSeeTool(...))` and `/blender` commands in `assets/blender/extension.mjs`; `BlenderGateway.captureView` / `captureFrame` / `pushPresence` / `hostJobs` / `hostState` and HTTP `/view`, `/frame.png`, `/host/*` in `assets/blender/gateway.mjs`; registry observation/publisher methods in `assets/blender/session.mjs`; delivered modules are `assets/blender/see-tool.mjs` and `test/blender-see.test.mjs`.
- **Reference and prerequisites:** behavior adapted from read-only `third-party/dsh-blender-plugin` pinned at `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d` (package `3.1.0-alpha.2`, addon `2.1.1`, protocol `13`, BSD-3-Clause). macOS arm64, Node v26.15.0; no credentials, network, external service, user state or real GUI Blender process. Gateways use port 0; all homes and fake PNGs are synthetic under `tmp/`.
- **Open gaps / approved exceptions:** no approved exception. Real GUI Blender reverse-connect, actual addon view capture and visual frusta drawing remain unverified external prerequisites; the fake PNG test frames do not prove real rendering. `/blender jobs` has no live writer until ticket 12, so only empty and synthetic persisted-snapshot behavior is proven. No Web Presence/settings tabs/TUI chips/@ mentions, render/headless engine, inspect/op catalog, modeling skill, vision or virtual GUI is claimed.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64, Node v26.15.0: 9/9 new feature tests, final Blender suite 61/61, full suite 204 passed/0 failed/5 skipped (pwsh unavailable), smoke ALL PASS. Hermetic loopback Gateway + scripted addon only; real GUI Blender capture/frusta visually unverified. |
| Docker Linux | not yet verified | not run |
| WSL2 | not yet verified | not run |
| Native Windows | not yet verified | not run |

- **Next eligible ticket and remaining blockers:** ticket 11's listed blocker 09 is satisfied and is now resolved. Ticket 12 (`12-blender-render-and-headless-jobs.md`) is the next numbered candidate whose listed blocker 08 is satisfied; it and later tickets retain their existing records until separately delivered. Linux, WSL2, native Windows and full-migration acceptance remain unverified.
