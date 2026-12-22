# Image generation and editing

Type: research
Status: resolved
Blocked by: 08

## Scope

Select and integrate a reviewed GrsAI-compatible image capability after source, license, dependency, model mapping, data flow and platform review.

## Acceptance

Verify generation/editing behavior and missing-service states independently on all four platforms.

## Execution checklist

Start with [image candidates](../component-selection.md) and the reference image CLI's documented options. Record model IDs, supported parameters, limits, input and result format before choosing a package. A different provider's image demo is not GrsAI evidence. If no candidate fits, document the gap and propose a minimal reviewed provider adapter before integration.

- [x] Generation: synthetic prompt and model → inspect mocked request → validate a new image artifact. Reject unsupported model/size before sending. Preserve existing output.
- [x] Editing: use a distinct synthetic source and instruction; verify input mapping, output and unchanged original. Check invalid input, service failure, and cancellation without a false success.
- [x] Verify missing configuration only disables images, credentials stay out of logs, and the destination is trusted. Record authorization and data sent before any approved live test.
- [x] Target `node --test test/image-generation.test.mjs` on both hosts per [runbook](../README.md#offline-runbook). Limit edits to the selected image integration, registration, fixtures and selection record. Record two results, then select the next eligible sibling.

## Answer

**Delivered slice and entry:** a new repository-owned, zero-dependency GrsAI image adapter (`assets/grsai-images.mjs`) and pi extension (`assets/grsai-images.ts`) with `grsai_image_generate` and `grsai_image_edit`. The existing zsh launcher (`bin/pi-agent`) mounts the extension only for a configured, non-opt-out session and reports `off`, `unconfigured`, `unavailable` or `on` without printing the key. With `GRSAI_API_KEY` absent, the extension registers no image tools and other capabilities continue. The tools read credentials only at call time and never return them.

Generation sends `POST {base}/v1/api/generate` with the bearer key, `replyType: "async"`, `images: []`, prompt and mapped model controls, polls `GET {base}/v1/api/result?id=<id>` for running tasks, then downloads each result URL without `Authorization`. Editing preserves ordered references: local PNG/JPEG/WebP/GIF is content-detected and sent as a base64 data URL; allowed remote references are forwarded as URLs. Sources stay unchanged. API and artifact responses are structurally validated; all artifacts must pass before exclusive mode-`0600` workspace publication.

Unknown models and unsupported cross-family/parameter values are rejected before dispatch. The adapter limits API JSON to 4 MiB, results to 16, each download to 64 MiB and total download to 128 MiB, and local references to 16 files, 20 MiB each and 64 MiB total raw. Paths are confined to the process working directory's real path; escapes, pre-existing symlink components, missing parents, invalid/mismatched suffixes and existing targets are rejected. Existing files are never overwritten. Multiple results from `album.png` publish numbered names `album-01.png`, `album-02.png`, etc. Redirects, non-loopback plaintext, credentials in URLs, malformed payloads and invalid image artifacts are rejected; response bodies are never logged or echoed wholesale, and server-supplied task IDs, statuses, HTTP reasons, task error/message text and successful task ID details are redacted. A requested `output_format` must match each artifact even when `output_path` is omitted. Submission is fail-fast with no automatic retry.

**Reference task and reviewed source/version/license:** `darklinden/dsh-agent` at commit `de2ad34b402a2c0a2290fb5f326573ecbe273040` (2026-12-22), MIT per repository metadata. The reviewed 1,422-line Python `bin/gen-img-grsai` at that commit matched the reviewed copy by SHA-256 `fffd9cc067437a7e67b8e75ee14109005f9dc2f785b80af0208bc5385ade7aa1`. The public GrsAI Apifox docs for Nano Banana, GPT Image and async results confirmed the task protocol and model-family mappings. Full source/version/license/dependency/integrity review of rejected packages and the chosen behavior is in the [image selection record](../component-selection.md#image-capability-selection-record-ticket-09-2026-12-22). No third-party package was installed or approved for installation, and no DSH code/runtime was installed or invoked.

**Prerequisites and data sent:** existing `zsh`, `pi` >=1.7.0 and a modern Node with built-in TypeScript stripping. Images are optional: a non-blank `GRSAI_API_KEY` enables the two tools; optional `GRSAI_BASE_URL` defaults to `https://grsaiapi.com` and must be HTTPS (plaintext loopback allowed for tests). `PIA_GRSAI_IMAGES=off` disables mounting.

No live-service approval or real credential was available or used, so there is no live request to authorize or record. If the owner later explicitly approves a live test, a tool call will send the bearer key, prompt, model/options and edit references (local image bytes inline as base64, or remote URLs) to the configured GrsAI base. Artifact downloads go to service-returned URLs without the bearer key. Tests use only synthetic keys, fake image bytes, a recording mock transport and a fake `pi`; they send nothing externally.

**Exact commands and fixture setup:** the suite and its `after` hook create their own fixture under gitignored `tmp/` (synthetic PNG/GIF/SVG bytes, synthetic key, stub TypeBox for the direct extension import) and move it to the OS trash through `bin/trash`; no real `.env` is read by these focused runs.

macOS (Node v26.15.0, TypeScript 6.0.2):

```sh
node --check assets/grsai-images.mjs
node --test test/image-generation.test.mjs
tsc -p tmp/tsconfig.image.json --pretty false
```

The temporary strict no-emit config mapped the installed pi 1.7.0 and TypeBox 1.3.27 declarations and was removed after the check. Real installed TypeBox was also used for a separate runtime registration probe.

Docker Linux command (pre-created `tmp/image-linux/home`, image `node:22-bookworm`, digest `sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`, arm64, Node v22.24.0):

```sh
docker run --pull=never --network none --read-only -w /work \
  -e HOME=/work/tmp/home \
  -e XDG_DATA_HOME=/work/tmp/home/.local/share \
  -e XDG_CONFIG_HOME=/work/tmp/home/.config \
  -e XDG_CACHE_HOME=/work/tmp/home/.cache \
  -v "$PWD/test/image-generation.test.mjs:/work/test/image-generation.test.mjs:ro" \
  -v "$PWD/assets/grsai-images.mjs:/work/assets/grsai-images.mjs:ro" \
  -v "$PWD/assets/grsai-images.ts:/work/assets/grsai-images.ts:ro" \
  -v "$PWD/bin/trash:/work/bin/trash:ro" \
  -v "$PWD/tmp/image-linux:/work/tmp:rw" \
  node:22-bookworm node --test test/image-generation.test.mjs
```

The first Docker run exposed a real Node 22 portability bug: `AbortSignal.timeout()` did not keep a stalled mock request alive. The adapter was changed to an explicit abort controller/timer cleared in `finally`, then both runs were repeated. The test file was mounted read-only but is listed by its live working path, so both hosts exercised the same final assertions.

Independent Standards and Spec review of the staged slice found no hard standards violations and no material scope creep. The actionable Spec findings were fixed test-first: explicit `output_format` is now enforced when no path is supplied; JPEG/GIF/WebP validation walks actual container structure using real tiny fixtures plus fabricated/truncated negatives; echoed task IDs/statuses/HTTP reasons are redacted; editing has its own service-failure, cancellation and stalled-timeout evidence with the original preserved; sources/targets use `O_NOFOLLOW` handles where supported and cancellation is checked around publication. Both hosts were rerun after these changes.

**Platform results:**

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported with external prerequisite | Offline mocked/synthetic slice only: 24/24 passed, including isolated zsh launcher opt-out/configured cases and tool execution. Syntax and strict type checks passed. Real macOS Node v26.15.0. No live GrsAI call, billing/account or interactive TUI generation evidence. |
| Docker Linux | supported with external prerequisite | Offline mocked/synthetic slice only: 23 passed, 0 failed, 1 skipped. The skipped case is the isolated launcher because `node:22-bookworm` has no `zsh`; skipped is not passed. All 23 non-zsh adapter/extension cases passed on arm64 Node v22.24.0; actual pi/zsh launcher on Linux is unverified. No live GrsAI evidence. |
| WSL2 | not yet verified | deferred by maintainer; no WSL2 runtime evidence. |
| Native Windows | not yet verified | deferred by maintainer; `bin/pi-agent.ps1` is not wired to mount this extension and has no native Windows image runtime evidence. |

**Open gaps / approved exceptions and decision references:** the slice is experimental and does not claim full replacement or live-service acceptance. Deliberate differences from the reference CLI are the strict documented model allowlist (unknown same-family IDs are rejected), adapter byte/count caps not published as service guarantees, tighter exclusive workspace publishing, fail-fast behavior without transient retries, and tools rather than a general CLI. Structural image checks reject malformed containers but do not decode every pixel; path checks plus `O_NOFOLLOW` are not an OS sandbox against another process concurrently renaming parent directories; multi-result publication is sequential, so a later filesystem failure or cancellation can leave earlier new files (never a modified existing file or returned success). The official docs reviewed do not state general image-count or byte limits; `gpt-image-2-vip` pixel validation and model mapping come from the reviewed reference contract. The image entry currently covers the zsh route only. See the [selection record](../component-selection.md#image-capability-selection-record-ticket-09-2026-12-22).

**Next eligible ticket and remaining blockers:** ticket 09 has no downstream dependents. Numeric order selects [10 applications](10-app-integrations.md) next; [11 services](11-specialized-services.md) and [12 helpers](12-maintenance-helpers.md) remain independently eligible. WSL2 (04) and native Windows (05) remain deferred, their backfill for 06–12 stays open, and live GrsAI behavior still needs separate owner approval and evidence. Final full replacement is not claimed.
