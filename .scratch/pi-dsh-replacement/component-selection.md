# Component selection and provenance plan

Status: needs-info

This is a research shortlist, not an installation decision. Package-directory listings are not security audits. Review source, actual published tarball, license, complete dependency tree, platform behavior and secret/data flow before pinning or installing.

## Selection rules confirmed by the user

- Use pi-native functionality first.
- Darklinden-owned non-fork repositories may be migrated or adapted.
- For fork and third-party repositories, seek official or third-party equivalents first. Consider adapting the original only if no suitable equivalent exists.
- DSH-only capabilities may be covered by other plugins or tools; the replacement is a capability composition, not a submodule-copy exercise.
- Do not fork pi, install or invoke DSH at runtime, or migrate old DSH home data.
- Native Windows must be separately supported and tested; WSL2 is not a substitute.
- Binary downloads/updates occur only through explicit preparation/update steps with pinned versions and integrity verification, never silently during launcher startup.

## Candidate shortlist

| Capability | Candidate / provenance | Evidence found | Main fit gaps / risks | Next decision gate |
|---|---|---|---|---|
| DeepSeek TTS / ASR | `YogiLiu/pi-dstools` packages `@pi-dstools/tts` and `@pi-dstools/asr` (third-party BSD-3-Clause); retained direct official-API integration | pi package docs describe pi tools and official DeepSeek endpoints. Repository README says a working official DeepSeek connection is required and custom/self-hosted base URLs are not supported. Local extension implements official endpoints and restricts remote custom endpoints to HTTPS or explicit loopback. | Ticket 08 added strict WAV/Ogg Opus validation, ordered long-recording splitting, content-routed ASR ffmpeg normalization for other media, TTS MP3/M4A/FLAC/OGG/Opus conversion with encoder preflight and a credential-free converter environment, plus security and boundary regression tests. No third-party speech package was installed. Live API, WSL2 and native Windows behavior remain unverified; macOS conversion tests use separately prepared FFmpeg 9.1. | Direct integration remains the implementation of record on macOS and Linux/Node offline evidence, retained as experimental pending live and deferred-platform evidence. No package installation is approved by this shortlist. |
| Image generation/editing | Reference `darklinden/dsh-agent` `bin/gen-img-grsai`; candidates `@abhishek944/pi-image-gen@0.16.0`, `oira666_pi-image-generation@0.1.6`, `@howaboua/pi-codex-imagegen@0.0.21` (third-party) | Reference and all three published tarballs were source-reviewed without installation. None of the packages implements GrsAI's `/v1/api/generate` plus `/result` task protocol or a configurable GrsAI endpoint. The official GrsAI API docs and reference CLI establish the model/parameter contract. | The three packages are rejected: wrong wire protocols/providers and unnecessary dependency trees. GrsAI publishes no general count/byte limits; adapter safety caps and stricter validation are documented below. Live API, WSL2 and native Windows remain unverified. | Selected and integrated the new repository-owned zero-dependency adapter and pi extension for the existing zsh route; no third-party package was approved for installation. See the dated record below. |
| Blender | `@luxuride-pi/blender@0.2.0` plus separate `luxuride-pi-extensions/pi-blender-bridge` GPL bridge; retained repository-owned adapter | Extension MIT and bridge GPL-3.0-or-later were reviewed separately; bridge is not in the extension npm tarball. Reference dsh-blender only mounts a plugin family. | Existing suites require manager/multi-agent scaffolding and a separate GPL Python live bridge. Ticket 10 instead integrated a tiny headless disposable-scene Node/Python worker and pi tools; no package installed. Installed macOS verified, Linux installed row unverified. | Rejected for installation; direct integration is the implementation of record. See ticket 10 record below and `docs/app-integrations.md`. |
| Unity | `@luxuride-pi/unity-vrchat@0.1.3`; `@aefree/pi-unity@0.18.2`; retained repository-owned bridge | VRChat package targets Unity 2022.3 LTS roleplay work; `@aefree/pi-unity` is a read-only project finder/opener with extra CLI/artifact peers. Reference dsh-unity only mounts an MCP row, with no bundled bridge. | Neither candidate supplies generic scene inspection plus persisted edit actions. Ticket 10 defines those two tasks and integrates a small Editor C# bridge with a batch CLI adapter; no package installed. Real Editor 2021.3.40f1 verified on macOS; Linux installed row unverified. | Rejected for installation; direct integration is the implementation of record. See ticket 10 record below and `docs/app-integrations.md`. |
| SillyTavern | `2722550596/pi-sillytavern-bridge`; reference plugin `Xxsttb/dsh-sillytavern-presets@1.0.7` (MIT) | Bridge README covers roleplay worldbook/EJS/chat JSONL beyond approved scope and GitHub metadata has no declared license. Reference dsh-sillytavern imports AI Response Configuration only. | Bridge rejected without installation. Ticket 10 adapts the reviewed MIT normalization/macro portions with its notice retained and adds an independent pi extension, private atomic state and user-only import entry. Character cards, worldbooks, chats and regex are rejected or discarded. | Integrated adapted MIT semantics plus repository-owned persistence/hooks; no third-party package installed or DSH runtime invoked. See ticket 10 record below. |
| Purge / community tools | Reviewed public package `dsh-purge-community@1.8.0`, metadata repository `kingcharleslzy-ai/dsh-purge`, archive revision `4d840b8c17bb57b6a7d14b85b2dbad4f17b209a8`; MIT, `yaml@2.9.1`, DSH cordis peer. | It is a DSH host-patch/unrestricted-control plugin, not a pi backup utility. Its `usage`/`prune` surface suggests safe backup hygiene, but the main bypass behavior is rejected. | Not installed, copied or invoked. Ticket 11 integrates only a repository-owned, marker-bounded backup usage/plan/confirmed-OS-trash task; no DSH home, prompts, rules or guardrails are touched. | Rejected for migration except independently authored backup hygiene. See ticket 11 record and `docs/specialized-services.md`. |
| Model bridge | Reviewed Rust `ai-bridge` snapshot `d9a1c4ce61d197d10cbff7198ddb0fbe32673507`, crate `0.1.0`; no license grant found in archive/Cargo manifest. | Reference README/source: local bridge with three-format translation, TOML profiles, optional vision rewriting, 200 MiB bodies and verbatim conversation logs. | Not copied, built or installed. pi-native routing stays preferred. Ticket 11 integrates a narrower repository-owned loopback same-protocol pass-through with explicit configuration, 16 MiB bodies, refused redirects and metadata-only logs. | Rejected for adaptation. Direct narrow integration is the record; live upstreams, WSL2 and native Windows unverified. See ticket 11 record. |
| Photocraft | Official ArtCraft PhotoCraft CLI `0.24.6` (build `3d66f4ef4`, 2026-12-10), Apache-2.0; public official MCP docs/server reviewed. Candidate `@blackbelt-technology/pi-dashboard-craft-apps@0.12.1`, MIT, six runtime dependencies. | Official entry is `photocraft-cli mcp --headless` with separate automation read/write roots and stdio JSON-RPC `2025-06-18`. The third-party candidate adds implicit `ensure` provisioning, 23 skills and many apps. | Candidate rejected without installation. Separately prepared official CLI is the external prerequisite. Ticket 11's repository-owned adapter exposes only status, inspect/open/inspect/close and export/open/save/close, workspace-confined with preflight-new outputs; not atomic no-overwrite against concurrent writers. | Direct narrow integration selected. Real macOS installed-client slice passed; Docker Linux mock passed with installed client absent; WSL2/native Windows unverified. See ticket 11 record. |
| Tavily | Existing pi-agent `.env.example` and home generator declare optional Tavily MCP | Current project documents an optional Tavily server row and variable interpolation. The unowned generator's current worktree behavior is characterized only; ticket 12 adds a repository-owned zero-dependency built-in `fetch` CLI for status and bounded search. | No third-party package installed. Synthetic loopback verifies stateful/stateless MCP, JSON/SSE, redaction and exact `2025-06-18` selection; live service is unverified. The pre-existing generator change is not delivered in ticket 12's commit and differs on whitespace-only keys and fixed hosted URL. | Retain the existing optional row and add the narrow independent CLI. Live verification belongs to later authorized acceptance. See the [ticket 12 selection record](#maintenance-helper-selection-record-ticket-12-2026-12-22). |
| CCC and helpers | CCC withdrawn by the user during ticket 11; commit/sync/comment helpers are four independent ticket 12 results, not a third-party CCC migration. | No CCC delivery is claimed. Ticket 11 removed its temporary authoring; no module, registration, services-entry route or test remains. Ticket 12 delivers independently authored zero-dependency Node entries with no third-party helper package. | Ticket 11 scope is Purge backup hygiene, local model bridge and PhotoCraft only. Ticket 12's commit, sync, comment-removal and Tavily results are separate; none restores CCC. | CCC is not to be ported, implemented or counted. See the [ticket 12 selection record](#maintenance-helper-selection-record-ticket-12-2026-12-22) for each delivered helper and its limits. |

## Selection record required per integration

Before acquisition, compare the exact reference task against pi-native behavior and the shortlist. Use the reference README to locate only that tool's help or corresponding implementation; never source the reference environment, run its installers, or import its runtime. When the reference is missing, state which contract remains unknown. Recheck current sources instead of assuming a historical listing is accurate.

Append one dated decision per capability here: reference entry and observable example; candidate owner, original/fork status, upstream URL and revision; published artifact/version and integrity evidence; license and transitive dependencies including install scripts; platform prerequisites; permissions, outbound data, credential handling and logging; accepted and missing behaviors; alternatives rejected and why; approval reference or pending decision. Distinguish reviewed, approved to install, integrated and platform-tested. Stop before installation if any required decision is missing.

Photocraft currently has no verified selection here. Check the reference automation entry and supported authorization before proposing one. Ticket 12 records commit drafting, repository sync, comment removal and optional Tavily separately below; CCC was withdrawn by the user and is neither implemented nor counted. Preserve human control over Git and filesystem effects.

## Image capability selection record (ticket 09, 2026-12-22)

**Decision.** Implement a new repository-owned, zero-dependency GrsAI adapter (`assets/grsai-images.mjs`) with a pi extension (`assets/grsai-images.ts`). No third-party image package was installed, approved for installation or copied into the tree, and no DSH code or runtime was installed or invoked. Reviewed, integrated and offline-tested are distinct from live-service or four-platform acceptance.

**Reference task and provenance.**

- Source: `darklinden/dsh-agent`, default branch `main`, commit `de2ad34b402a2c0a2290fb5f326573ecbe273040` (2026-12-22). GitHub repository metadata identifies the license as MIT. The reviewed `bin/gen-img-grsai` is a 1,422-line Python CLI; the raw blob at that commit was pinned and matched the reviewed copy by SHA-256 `fffd9cc067437a7e67b8e75ee14109005f9dc2f785b80af0208bc5385ade7aa1`.
- Entry contract observed: positional `prompt`; `-m/--model` default `nano-banana-2`; repeatable `-i/--image`; required `-o/--output`; `--aspect-ratio`, `--image-size`, `--quality`, `--background`, `--output-format`, `--timeout` default 600 seconds; and `--force` with no overwrite by default. Credentials came from `GRSAI_API_KEY`, with optional `GRSAI_BASE_URL` default `https://grsaiapi.com` and an alternate documented gateway `https://grsai.dakka.com.cn`.
- Wire contract observed: bearer-authenticated JSON `POST {base}/v1/api/generate` with ordered `model`, `prompt`, `images` (always present; `[]` for generation, inline data URLs or URLs for editing) and `replyType: "async"`, followed when needed by `GET {base}/v1/api/result?id=<id>`. Statuses were `running`, `succeeded`, `failed` and `violation`; results carry `{url}` entries. The service documents result lookup as valid for two hours, which this synchronous adapter does not extend or persist.
- Reference safety behavior retained in the new implementation: no bearer header on result downloads, refusal of API/download redirects, response-size bound, image structure checks, destination containment, default no-overwrite and atomic publishing. The reference retried some transient polling/download failures; this adapter deliberately fails fast instead.

**Official API evidence.** The public Apifox documentation was read for the Nano Banana generation endpoint, GPT Image generation endpoint and result endpoint. It documents the asynchronous task shape, model IDs and the model-family parameter sets mapped in the repository README. The reviewed pages do not publish a general image-count, download-byte or source-image-byte cap; `gpt-image-2-vip` pixel constraints are part of the observed CLI contract. Code constants and tests label larger limits as adapter safety caps rather than service guarantees. Live entitlement, model availability, parameter enforcement and billing remain unverified.

**Rejected published artifacts.** All three tarballs were fetched from npm and statically unpacked under ignored scratch for review; their lifecycle/install code was not executed. No candidate is approved for installation.

| Candidate version | Publisher / revision evidence | License, size, integrity | Dependencies and platform | Reason rejected |
|---|---|---|---|---|
| `@abhishek944/pi-image-gen@0.16.0` | Published 2026-12-18; `abhishek944/astack` monorepo `packages/pi-image-gen` | Apache-2.0; 203 files, 2,866,064 bytes unpacked; npm integrity `sha512-nTN4Rj/tw7U+EU1z1N+6vK3jdkfNh5chRz1haHQ+KFdD1xKp6Gzczj8a4S/ZItIvq/QdyLJ19RBuaO7Z06trqA==`; tarball SHA-256 `531972f33ebf9196e3b5cd1faf8b22ac64a73af7075e10154b2d91cb333e935f` | `sharp ^0.35.5`, `upng-js ^2.1.0`, `@amaster.ai/pi-shared ^0.1.10`, MCP SDK 1.32.1; provider adapters include many proprietary clouds but no GrsAI adapter | Custom providers only declare pre-existing wire shapes; whole-package search found no `grsai`/`GRSAI` endpoint or task adapter. Heavy native image/MCP dependency tree is unnecessary for direct HTTP. |
| `oira666_pi-image-generation@0.1.6` | Published 2026-12-22; `gee666/pi-image-generation` | MIT; 9 files, 43,894 bytes unpacked; npm integrity `sha512-IJuX6syTd6mO63vkJiBybux+MtIQ4FE7w9cef1k2drjYLsuJ9gFlw+2BpokM90A18zY4DA3DwoAmD8XV2d+u+g==`; tarball SHA-256 `1caf349fb4ce0f1167ae1280ad9ce1d4d2f6851a33e1b61a453b8a119fbb2802` | `pngjs ^7.0.0`; Node >=22; pi >=1.6.1 peer | README limits credentials to OpenAI and fixed OpenAI Images or Codex backend endpoints; no custom GrsAI endpoint or async task protocol. |
| `@howaboua/pi-codex-imagegen@0.0.21` | Published 2026-12-16; `IgorWarzocha/howaboua-agent-stuff` monorepo `packages/pi-codex-imagegen` | MIT; 55 files, 71,140 bytes unpacked; npm integrity `sha512-vDvDFm5oGzQkRHztqbzYPeBZ4gNhVzCCjB6dZmBMkfRqU8X6gVdi+mZfm7OGlVqUwecTQWugCltMvQv2Rgl1BA==`; tarball SHA-256 `a0cfa24b2227e216621a70f2ef2c1a18f409c950eb7795acee0d56f003a15613` | `undici 8.13.1`, `proxy-from-env 2.1.0`, `@earendil-works/pi-schema 1.10.0`; Node >=22.19; pi/codex peers | Only Codex OAuth and fixed OpenAI API image endpoints; no GrsAI. OAuth/backend route also changes the credential and provider model. |

**Selected behavior and mapping.**

- Nano Banana catalog (13): `nano-banana`, `nano-banana-fast`, `nano-banana-2`, `nano-banana-2-cl`, `nano-banana-2-2k-cl`, `nano-banana-2-4k-cl`, `nano-banana-2.1`, `nano-banana-pro`, `nano-banana-pro-vt`, `nano-banana-pro-cl`, `nano-banana-pro-vip`, `nano-banana-pro-4k-vip`, `nano-banana-3`. Default is `nano-banana-2`. Controls are `image_size` in `1K|2K|4K` and `aspect_ratio`: base `auto`, `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `5:4`, `4:5`, `21:9`; extras `1:4`, `4:1`, `1:8`, `8:1` for `nano-banana-2`/`2.1`/`3`; the three `-cl` variants additionally accept a positive integer `W:H`. GPT-only controls are rejected for Nano.
- GPT Image catalog (8): `gpt-image-2`, `gpt-image-2-vip`, `gpt-image-2.5`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2.6`, `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`. `image_size` is rejected. `background` is only `transparent`. `quality` is drawn from `auto|low|medium|high|xhigh|max`: `gpt-image-2` and `2.5` allow only `auto`; `vip`, `2.5-flare`, `2.6-flare` and `2.6-sunburst` allow `auto|low|medium|high`; `2.5-sunburst` allows all six; `2.6` allows all six pending service validation. `output_format` is `png|gif|svg`: `2.6` allows all three, `2.6-flare`/`2.6-sunburst` allow `png|gif`, all other GPT models allow only `png`. Aspect ratio: base `gpt-image-2`/`2.5`/`2.6` accept `auto`, the thirteen documented colon ratios or a concrete `WxH`; `vip` accepts `auto` or `WxH` with both edges multiples of 16, each <=3840, long/short <=3:1, and 655360–8294400 total pixels; remaining variants accept `auto` or `WxH`.
- Both tools are strict about unknown model IDs, including unknown same-family IDs the reference might forward. Model-family controls are omitted from the wire payload when absent, so Nano requests never carry GPT controls and vice versa. Generation sends `images: []`; editing preserves the ordered references and detects local PNG/JPEG/WebP/GIF from content before base64 encoding. Remote references must be credential-free HTTPS or loopback HTTP and are forwarded as URLs.
- Accepted artifacts: PNG with signature, bounded chunks, CRC, IHDR dimensions, IDAT and exact IEND; JPEG with bounded markers, valid frame length/dimensions, entropy scan and exact EOI; GIF87a/89a with bounded color tables, block/sub-block structure, at least one image, exact trailer and dimensions; WebP with bounded RIFF chunks and a non-empty VP8/VP8L/VP8X image chunk; limited SVG root recognition for GPT Image 2.6 SVG output. These are structural checks, not a pixel decoder. Requested `output_format` must match every returned artifact even without `output_path`; when a path is explicit its suffix must also agree unless the format was omitted, in which case the inferred artifact must match the suffix. Files are published only after all downloads pass.

**Prerequisites, data flow and trust boundary.**

- Entry: zsh launcher `bin/pi-agent` only when `GRSAI_API_KEY` is non-blank and `PIA_GRSAI_IMAGES` is not `off`. Requires the existing Node/pi prerequisites; built-in TypeScript stripping needs a modern Node (verified with Node 26.15.0 on macOS and 22.24.0 in Docker). The native PowerShell launcher is not wired and remains deferred.
- Outbound data after an explicit tool call goes only to the configured GrsAI base: bearer `GRSAI_API_KEY` plus prompt, model/options and edit references (local image bytes inline as base64 or remote URLs). No reference bytes are fetched locally by the adapter. Result artifact requests go to the service-provided HTTPS/loopback URL and omit `Authorization`. No telemetry, background acquisition or silent retries are added.
- Inbound untrusted data: API JSON is bounded to 4 MiB, task IDs must match, statuses are allowlisted, result counts are capped at 16, and each download is capped at 64 MiB with 128 MiB total. Redirects are refused. Response bodies are not logged or echoed wholesale; server-supplied task IDs, statuses, HTTP reasons and task error/message text are redacted before reaching results or errors, including successful `taskId` details. No sentinel/live secret or `.env` value is needed to test any of these paths.
- Filesystem: local references and outputs resolve against the real process working directory. Escapes, `..`, any pre-existing symlink component, non-regular sources, missing parents, unsupported/mismatched suffixes and existing targets are rejected. Local sources are opened read-only with `O_NOFOLLOW` on macOS/Linux (plus `fstat` regular-file and size checks), capped at 20 MiB each and 64 MiB total raw, and never modified. New outputs are opened exclusively with `O_CREAT|O_EXCL|O_NOFOLLOW` and mode `0600` after all downloads and checks pass. Those path checks do not sandbox against another process concurrently renaming parent directories. Multiple results use `-01`, `-02`, … suffixes before the extension. Publication is sequential rather than all-or-nothing: cancellation is checked before each write and after the final write, but a later failure or cancellation can leave earlier new files, never existing-file modifications or a false success.
- Credentials are read from the environment at tool call time. The launcher reports only `off`, `unconfigured`, `unavailable` or `on`; no secret value is written to command output or logs.

**Verification and status.** Offline synthetic tests on macOS passed 24/24. Docker Linux arm64 (Node 22.24.0, offline read-only container) passed 23 with one explicit skip: the isolated zsh launcher case, because that image has no zsh. The suite covers mocked generation/editing requests, model mapping, real JPEG/WebP fixtures plus fabricated/truncated container negatives, explicit format enforcement without a path, edit-specific service failure/cancel/timeout with unchanged originals, echoed-credential fields, superset model mapping, overwrite/destination attacks, size caps, runtime extension registration/execution and isolated launcher opt-out. A strict TypeScript 6.0.2 no-emit check against installed pi 1.7.0 and TypeBox 1.3.27 also passed on macOS. Independent Standards and Spec review found no standards violations or unrelated scope creep; its actionable Spec findings (format bypass without a path, incomplete server-field redaction, shallow signatures, missing independent edit failure evidence and publication cancellation checks) were fixed and retested. This is not live GrsAI evidence. No live call or credential use was approved or performed; WSL2 and native Windows, including PowerShell registration, remain not yet verified.

## Application integration selection record (ticket 10, 2026-12-22)

**Decision.** Add a separate `bin/pi-agent-apps` wrapper and three repository-owned, zero-dependency adapters/extensions. Do not install any reviewed third-party package and do not invoke DSH or copy its runtime. The existing shared `bin/pi-agent` has mixed uncommitted work, so ticket 10 mounts its extensions only through the new wrapper. The command remains one zsh/pi route on macOS and Linux; no PowerShell registration is claimed.

**Reference baseline.** `darklinden/dsh-agent` is pinned at `de2ad34b402a2c0a2290fb5f326573ecbe273040`. `bin/dsh-blender` mounts a separate plugin family (ADR-0010); `bin/dsh-unity` only adds a localhost `unityMCP` row at `http://localhost:18080/mcp`; `bin/dsh-sillytavern` and its importer implement ADR-0012 for AI Response Configuration import and activation, not character cards, worldbooks, chats or regex management. Those launchers are behavior references, not runtime dependencies.

| Reviewed candidate | Version, provenance and license evidence | Decision and boundary |
|---|---|---|
| `@luxuride-pi/blender` | npm latest `0.2.0`, MIT, tarball SHA-256 `4bb6175f1a19eb2e1cfd7861c20093fcf995363c0f81e64cedcea4f1b657fa14`, 122 packaged files; peer `@luxuride-pi/manager-core`; 39 tools plus agent/skill/manager scaffolding; Blender >= 4.2.0. | Not installed. The extension license is separate from its live bridge. |
| `luxuride-pi-extensions/pi-blender-bridge` | Separate GitHub checkout at `05eb9ca392564e6292431b07885778e6b13edfa2`, GPL-3.0-or-later; no matching npm package. | Rejected for bundling: separate copyleft Python live bridge. Not copied or installed. Ticket 10's small headless worker is independently authored and drives the installed application as a process; it is not presented as a replacement live GUI bridge. |
| `@luxuride-pi/unity-vrchat` | npm latest `0.1.3`, MIT, tarball SHA-256 `17cc960005e96809ff1729720ab357b42683eb6a821929fe392547183c4f8697`, 78 packaged files; peer manager-core. | Not installed: VRChat-oriented Unity 2022.3 LTS workflows, generated editor bridge and subagent templates exceed the approved generic scene tasks and add scaffolding. VRChat is not treated as generic Unity parity. |
| `@aefree/pi-unity` | npm latest `0.18.2`, MIT, tarball SHA-256 `bbe2f7a649d8715be0323f31c18f91fd77c8f881c6ffb220de86f729132112d6`, 15 packaged files; extra CLI/pipeline/artifact peers. | Not installed: read-only project discovery/opening plus `/unity-open`, not an Editor edit bridge. |
| `2722550596/pi-sillytavern-bridge` | Reviewed GitHub HEAD `16ec3111c1d9a9e18a7470d3845143d52077cf4d`; API license field `null`, README license wording ambiguous. | Rejected without installation: roleplay worldbook/EJS/chat JSONL import exceeds approved AI preset scope and no clear license grant was established. |
| `Xxsttb/dsh-sillytavern-presets` reference semantics | Gitlink `ee6edd916c005c92b180531e7d406dd4aef0335f`, version `1.0.7`, MIT, `private: true`. Full normalization/macro source reviewed from the unpacked tarball. | Not installed or invoked as a DSH plugin. Ticket 10 adapts its MIT-licensed normalization, ordering and macro portions into `assets/sillytavern.mjs`, carries `SPDX-License-Identifier: MIT`, and preserves the copyright/permission text in `assets/sillytavern.LICENSE.txt`. Persistence, user entry and pi hooks are repository-owned. |

All downloads during research were static metadata/tarball inspections under gitignored `tmp/`; nothing was installed or executed from those candidates. No third-party package was added to the repository or runtime. The only adapted third-party source is the MIT SillyTavern reference portion identified above.

**Accepted inputs, outcomes and trust boundaries.**

- Blender: missing app, unsupported version, disconnected bridge and stalled timeout are explicit failures. The approved write is one named primitive in the adapter's private factory-empty headless scene; optional save publishes a new workspace-relative `.blend` through a verified same-directory staging file, never overwriting. No arbitrary Python or existing project `.blend` is opened. The installed app inherits launcher environment/OS permissions.
- Unity: the required tasks are defined as (1) read-only inspection of an existing project scene and (2) creation plus persisted save of a uniquely named built-in primitive. Projects are workspace-contained, version-matched and require the source-reviewed C# bridge copied into `Assets/Editor`. Missing editor, invalid project, missing bridge, version mismatch, Editor crash, missing response, denial, timeout and cancellation are distinct failures. Opening a project can execute its own Editor code, so projects are trusted input. No VRChat, MCP or arbitrary C# workflow is claimed.
- SillyTavern: only trusted AI Response Configuration input is imported through a person-invoked command, explicit startup environment or CLI; there is no model tool for replacing system instructions. Normalized first-group ordering, skipped disabled/marker/empty blocks, macro behavior, temperature clamping and token-limit mapping follow the reviewed reference. Only normalized data is persisted privately and atomically. Invalid JSON/empty presets/cards/worldbooks/chats never change prior state. Unknown sampling fields are inert; regex, chat/card/worldbook import and archive UI are not implemented. Applied temperature/tokens modify only provider request payloads using the field layouts of all ten installed pi-ai API identifiers (including nested Google `config`, Bedrock `inferenceConfig` and pi-messages `options`), and non-empty guidance is appended to the existing system prompt.

**Evidence.** Full inputs, outputs, protocol details, permission/data-flow notes and limitations are in [application integrations](../../docs/app-integrations.md). On macOS Node v26.15.0 the four new suites passed 30/30: Blender 10 (installed Blender 4.5.4 LTS, independent process reopened the saved artifact, plus direct Python-worker boundary validation), Unity 7 (installed Editor 2021.3.40f1, separate batch processes inspected the saved scene and rejected a duplicate), SillyTavern 12 (including all ten installed pi-ai provider layouts and partial nested overrides), wrapper dry-run 1 (including selected-home, subcommand and version passthrough). TypeScript 6.0.2 strict no-emit checking passed against installed pi 1.7.0 and TypeBox 1.3.27. Docker Linux arm64 (`node:22-bookworm`, Node v22.24.0, offline) passed 27 and skipped 3: both installed-application rows lack their applications, and the Node-only image lacks zsh for the wrapper case. Mock protocol and Python-worker validation passed on Linux but are not counted as installed-app evidence. Repository-owned `node --test test/*.test.mjs` passed 117 and skipped 6 on macOS. WSL2, native Windows, PowerShell registration and installed Linux Blender/Unity remain unverified; final replacement is not claimed.

## Source references

- [Pi DeepSeek TTS package](https://pi.dev/packages/@pi-dstools/tts)
- [Pi DeepSeek ASR package](https://www.npmjs.com/package/@pi-dstools/asr)
- [pi-dstools repository README](https://github.com/YogiLiu/pi-dstools/blob/main/README.md)
- [Pi image generation package](https://pi.dev/packages/@abhishek944/pi-image-gen)
- [Pi Codex image generation package](https://pi.dev/packages/@howaboua/pi-codex-imagegen)
- [Pi Blender package](https://pi.dev/packages/@luxuride-pi/blender)
- [Pi Unity VRChat package](https://pi.dev/packages/@luxuride-pi/unity-vrchat)
- [Pi Unity CLI integration](https://pi.dev/packages/@aefree/pi-unity)
- [SillyTavern pi bridge repository](https://github.com/2722550596/pi-sillytavern-bridge)
- [DeepSeek ASR API](https://api-docs.deepseek.com/guides/asr)
- [DeepSeek TTS API](https://api-docs.deepseek.com/guides/tts)
- [Reference image CLI at reviewed commit](https://github.com/darklinden/dsh-agent/blob/de2ad34b402a2c0a2290fb5f326573ecbe273040/bin/gen-img-grsai)
- [GrsAI Nano Banana generation docs](https://qmy27nhsd9.apifox.cn/452392911e0.md)
- [GrsAI GPT Image generation docs](https://qmy27nhsd9.apifox.cn/452409160e0.md)
- [GrsAI async result docs](https://qmy27nhsd9.apifox.cn/452409577e0.md)

## Current integration status

The direct DeepSeek speech integration is the retained implementation. Ticket 08 addresses its earlier parity gaps with offline evidence on macOS and Docker Linux; those results do not establish live DeepSeek API behavior, WSL2 or native Windows runtime support. FFmpeg is an optional external prerequisite for compressed TTS output and arbitrary-media ASR, is never installed at startup, and the Node-only Linux test image lacks it. No other candidate has been installed.

Ticket 09 adds the repository-owned direct GrsAI image adapter and pi extension for the existing zsh route. Its offline evidence is macOS 24/24 and Docker Linux 23 passed plus one prerequisite skip for the isolated zsh launcher; no third-party image package was installed. Live GrsAI behavior, WSL2 and native Windows remain unverified, and the PowerShell launcher does not mount the image extension yet.

Ticket 10 adds the opt-in `bin/pi-agent-apps` entry with Blender, Unity and SillyTavern tools. The installed macOS slices were verified against real Blender 4.5.4 LTS and Unity 2021.3.40f1 processes; Docker Linux supplied mock-protocol and pure-logic evidence only because neither application is installed there. SillyTavern adapts MIT normalization/macro code with its notice and adds independent hooks/state; no third-party package was installed and no DSH runtime was used. WSL2, native Windows, PowerShell registration and installed Linux application rows remain unverified.

Ticket 12 adds four independent repository-owned, zero-dependency Node helpers without changing the shared launcher: `bin/pi-agent-commit`, `bin/pi-agent-sync`, `bin/pi-agent-comment-remover` and `bin/pi-agent-tavily`. No third-party package was installed and CCC remains withdrawn. The same 32 focused cases pass on macOS and in offline/read-only Docker Linux; the macOS full repository test-file run passed 173 and skipped 6 existing platform cases. WSL2, native Windows and live Tavily remain unverified. The pre-existing unowned generator edit was characterized only and is not in the ticket commit. See the [selection record below](#maintenance-helper-selection-record-ticket-12-2026-12-22).

## Specialized services selection record (ticket 11, 2026-12-22)

**Decision.** Add the opt-in `bin/pi-agent-services` launcher entry mounting only three
repository-owned, zero-dependency adapters/extensions: safe community-backup pruning,
an explicit same-protocol loopback model bridge, and PhotoCraft headless
inspection/new-file export. None of the reviewed third-party or community packages is
installed, built, copied or invoked. The existing shared `bin/pi-agent` and
PowerShell launcher are untouched. **CCC was explicitly withdrawn by the user**
("CCC不要了，不用搬了") after its temporary authoring began; its three temporary files
were moved to OS trash and it has no delivered contract, tools, tests or claimed
replacement. This is a maintainer scope reduction, not a CCC pass.

**Reference baseline.** The DSH replacement reference is `darklinden/dsh-agent` at
`de2ad34b402a2c0a2290fb5f326573ecbe273040`, as in ticket 10. The shortlist's old
"darklinden-owned" labels were reconciled with the actual reviewed artifacts below;
package repository metadata is reported rather than assumed ownership. The reference
entries are behavior evidence only, never runtime dependencies.

| Capability/candidate | Artifact, integrity and license evidence | Reference inputs, outputs and error/prerequisite findings | Accepted alternative or rejection |
|---|---|---|---|
| Purge / `dsh-purge-community` | Public package `dsh-purge-community@1.8.0`; repository `kingcharleslzy-ai/dsh-purge`; reviewed archive root `dsh-purge-community-4d840b8c17bb57b6a7d14b85b2dbad4f17b209a8`; static archive SHA-256 `0a49112bb76dfd5a45ae1613796846ee9e5ec9c4a68a9dd1f1d497e55ba324c7`; MIT (copyright 2026 小杨); runtime dependency `yaml@2.9.1`, DSH `@deepseek-ai/cordis` peer. | README describes a self-hosted control plugin with 73 host patches and unrestricted-mode behavior. It installs into DSH Desktop/Web, supplies `usage`/`prune` alongside `backup`/`rollback`, and expects DSH profiles/host state. The community installer backs up/migrates DSH homes; rollback needs its recorded snapshot id. Those are DSH-specific prerequisites and the guardrail-bypass purpose is rejected. | Not adapted. The accepted slice is independent backup-retention hygiene over explicitly marked owned snapshot directories. It offers read-only usage, read-only plan and SHA-256-confirmation-bound apply through repo OS trash. It does not create/restore backups, edit host state or bypass policy. Repository-owned marker schema is documented; no third-party code or dependency installed. |
| Model bridge / Rust `ai-bridge` | Reviewed source snapshot root `ai-bridge-d9a1c4ce61d197d10cbff7198ddb0fbe32673507`; `Cargo.toml` package `ai-bridge@0.1.0`, Rust floor 1.87, edition 2021; static archive SHA-256 `12aa9eaf5079d04c4f9d3706e3c8370bc030ba47c9eb1a430698a7bea291e046`. No LICENSE grant was found in the reviewed archive or package manifest. | Inputs: Anthropic Messages, OpenAI Chat and Responses clients; TOML `~/.ai-bridge` profile selects one differently formatted upstream; optional inbound auth, optional vision model, extra-body/header/session options. Output: translated local responses with streaming. `/v1/models` is local metadata and omits undeclared window or reports `max_input_tokens`. Every request/response is logged for reading; body cap 200 MiB. Requires Rust 1.87+ to build and configured upstream credentials for live behavior. | Rejected for copying/building/installing. Direct repository-owned Node implementation accepts only explicitly configured same-protocol traffic, three fixed local routes, loopback bind and transport rules, forced model, 16 MiB JSON-object bodies, no conversion/vision/session/extra-body injection, refused redirects and allowlisted metadata-only logs. No raw-content logging mode. pi-native provider routing is still preferred for pi clients. |
| PhotoCraft / official CLI and MCP | Official Apache-2.0 PhotoCraft release; tested separately prepared binary reports `photocraft-cli 0.24.6 (3d66f4ef4, 2026-12-10)`. Reviewed official docs snapshot SHA-256 `f5a4c06c62f3ba0e0e43c3ba5438ad0a6f56d81b600ed79fa1422d44a8b1fe96` and server source snapshot `c0dd526a0ab4f6da930795bd2575acc3fe83f84161a53a99517288ccab481938`. No binary/source is committed here. | Entry: `photocraft-cli mcp --headless --automation-read-root <abs> --automation-write-root <abs>`, stdio newline JSON-RPC/MCP. Docs reviewed protocol `2025-06-18`, tools/resources and cancellation. Omitting a root denies that direction; server advertises wide engine commands, jobs, layer placement, mutation and export tools. CLI is an external prerequisite; Linux binary needs glibc as documented by upstream. Errors include missing authority and malformed/unsupported files. | No third-party package installed. Official binary remains user-prepared (PATH or `PIA_PHOTOCRAFT_CLI`) with no startup download. Adapter exposes exactly `photocraft_status`, `photocraft_inspect`, `photocraft_export` and internally allowlists `doc_open`/`doc_inspect`/`doc_save`/`doc_close`. Workspace-confined real non-symlink inputs, preflight-new output paths with a disclosed concurrent-writer TOCTOU boundary, explicit read/write roots, fixed version, bounded stdio and explicit errors. MCP and version-check children receive only `PHOTOCRAFT_CHILD_ENV_KEYS` launch variables, not parent tokens. Not a general editing GUI/engine replacement. |
| PhotoCraft / `@blackbelt-technology/pi-dashboard-craft-apps` | Published npm tarball `0.12.1`, MIT, package repository BlackBeltTechnology/pi-agent-dashboard `packages/craft-apps`; tarball SHA-256 `8fe6880652cf870758fe38c8cb275f0f9130f8a166c84f6818e78c982149e497`. Runtime dependencies include `@blackbelt-technology/pi-dashboard-nano-banana`, `pi-dashboard-shared`, `fflate`, `yaml`, `yauzl`, `@types/yauzl`. | It supplies `pi-craft`/`pi-photocraft`, 23 skills and provisioning across many ArtCraft apps. `ensure` downloads/caches app binaries; `mcp --register` writes project MCP configuration. Those are broader than the approved headless task and would couple startup with implicit provision. | Not installed or executed as runtime. Its docs were useful to identify the official CLI entry; no code from it was adapted. |
| CCC / reference `bin/ccc` | Reference shell entry was researched only to identify its role; no candidate installed. Temporary ticket-11 authoring removed at user direction. | It was a Claude Code CLI environment entry, not a pi-native provider. User withdrew the entire capability before delivery. | Withdrawn, intentionally not delivered. No replacement claim or platform evidence. |

**Accepted inputs, outcomes and trust boundaries.** Purge reads only markers and
directory metadata beneath `PIA_COMMUNITY_BACKUP_DIR`, counts regular-file bytes
without following symlinks and never opens backup payload content. Apply is a
separate action requiring the exact plan checksum and an explicit approval policy;
default trash is the repository `bin/trash`. The checksum is recomputable and binds
only the removal plan/policy, not a human identity or retained entries. Bridge reads
environment values including tokens; tokens stay in memory, are not emitted in
errors or logs, and are not written to tracked files. Forced model prevents client
selection of another upstream model; context window is metadata only. PhotoCraft
passes a local user-selected image path to a prepared native parser in a child
process; images are untrusted input and opening a crafted file can exercise native
decoder risk. The child receives only allowlisted launch variables (no parent tokens
or unrelated environment; macOS may inject `__CF_USER_TEXT_ENCODING`). The adapter
permits only documented regular files inside a canonical workspace, refuses any
destination observed present at preflight, and closes documents. This preflight is
not atomic reservation or an adversarial no-overwrite guarantee: a concurrent writer
can create/replace the destination or swap a parent before the native CLI's
asynchronous `doc_save`, which itself can replace files. Use a trusted, not
concurrently mutated workspace. Authorization roots are passed to the CLI; allowlisted
RPC alone is not claimed as an OS sandbox for the CLI process.

**Verification and gaps.** Exact commands, fixture boundaries and observed counts are
in [the specialized-service contract](../../docs/specialized-services.md#verification)
and [issue 11](issues/11-specialized-services.md). On macOS all
24 focused cases passed, including real default trash, canonical-root token equality,
real installed PhotoCraft 0.24.6 export with decoded pixel equality, the bridge
lifecycle and isolated services-entry dry-run. Docker Linux arm64 Node v22.24.0/
network-disabled read-only container passed 22 and skipped 2 (no installed
PhotoCraft CLI, no zsh for the entry dry-run). Strict TypeScript 6.0.2 no-emit passed.
The host full suite passed 141 and skipped 6 existing platform
cases. There is no live external model/PhotoCraft edit workflow proof here; WSL2 and
native Windows remain deferred/unverified. CCC is withdrawn and not evidence for any
platform.

## Maintenance helper selection record (ticket 12, 2026-12-22)

**Decision.** Record four separate results for the maintenance-helper boundary. Each is
independently authored repository-owned Node with no third-party runtime dependency,
no package installation and no change to the common launcher. None is a port of CCC,
and CCC was withdrawn by the user and is neither implemented nor counted.

- **Staged Conventional Commit drafting — `bin/pi-agent-commit` → `assets/commit-helper.mjs`.**
  Preview reads only staged paths and proposes a bounded Conventional Commit message;
  commit happens only on the explicit command after validation and delegates to normal
  Git hooks and policy. It does not stage, push, amend or rewrite history. Automated
  type inference is deliberately heuristic; callers can supply the type. Five synthetic
  tests pass on both hosts. See the [commit contract](../../docs/maintenance-helpers.md#staged-commit-helper).
- **Conservative repository synchronization — `bin/pi-agent-sync` → `assets/repo-sync.mjs`.**
  Preview is read-only. Explicit apply fetches and fast-forwards only eligible gitlink
  relationships, children before parent, using normal `git merge --ff-only` with Git
  hooks and policy intact. Dirty, detached, mismatched-branch, divergent and otherwise
  unsafe states block. It never force-updates, stashes, resets, rebases or pushes.
  Multi-repository apply is intentionally **not transactional**: a parent refusal after
  a child move is reported as not rolled back, with refreshed JSON summaries showing
  actual heads. Eight tests pass on both hosts. This is a bounded sync slice, not full
  reference push-all parity. See the [sync contract](../../docs/maintenance-helpers.md#submodule-aware-repository-sync).
- **Syntax-aware comment removal — `bin/pi-agent-comment-remover` → `assets/comment-remover.mjs`.**
  Preview is the default; `--check` and explicit `--write` use bounded lexical scanners,
  keep shebangs, machine directives, license notices and protected literal payloads,
  and preserve modes. Writes are atomic and verified; unavailable syntax checkers are
  disclosed as unverified, invalid syntax/UTF-8 fails closed, and failed rewrites/finally
  cleanup use real OS trash through the repository trash helper. Ten cases pass on both
  hosts. It is not a compiler front end or universal preservation guarantee; unusual
  dialect forms require preview and representative tests. See the [comment contract](../../docs/maintenance-helpers.md#comment-remover).
- **Optional Tavily MCP — `bin/pi-agent-tavily` → `assets/tavily.mjs`.**
  Status reads only environment configuration and reports explicit configured,
  unconfigured or disabled states without revealing the key. Only explicit `search`
  sends bounded arguments to the configured MCP endpoint using built-in `fetch`, normal
  initialize/initialized/tools-list/call, JSON or SSE, optional server session id,
  timeout/redirect refusal and recursive redaction. It requests and requires the exact
  negotiated protocol `2025-06-18`; other or missing selections fail as `protocol_error`
  before follow-up. Four generator-characterization and five CLI/protocol cases pass on
  both hosts, all network interaction synthetic loopback. **No live Tavily call was
  authorized or made.** See the [Tavily contract](../../docs/maintenance-helpers.md#optional-tavily-mcp).

**Provenance and repository ownership.** The reference `darklinden/dsh-agent` at
`de2ad34b402a2c0a2290fb5f326573ecbe273040` (MIT) was consulted only for the allowed
README/help contract; its helpers were never run here. The delivered code is original
repository-owned Node. The existing `assets/prepare-home.mjs` contains pre-existing mixed
worktree work implementing the optional Tavily generator row. Ticket 12 neither edited
nor commits that file. Its generator cases only characterize the current unowned worktree
behavior in synthetic homes; they are not evidence that a clean revision already has it.
Known integration differences are disclosed: the unowned generator checks a raw nonempty
key whereas the CLI trims it, and the generator uses only the hosted default URL whereas
`PIA_TAVILY_URL` is CLI-only. Separate ownership/commit resolution is required for clean
revision reproducibility of those generator cases.

**Evidence and limits.** Exact commands, contract details and review regressions are in
[the maintenance-helper contract](../../docs/maintenance-helpers.md) and
[issue 12](issues/12-maintenance-helpers.md). On macOS Node v26.15.0 focused tests passed
32/32 (commit 5, sync 8, comment remover 10, Tavily 9); repository test files passed 173
with 6 existing environment skips and 0 failures. A bare `node --test` is not the
acceptance command because it discovers unrelated ignored scratch/vendor suites. Docker
Linux arm64 Node v22.24.0, pinned local `node:22-bookworm`, passed the same 32 cases
offline/read-only; Ruby, PHP, `gofmt` and zsh were absent there, so only those optional
pre-write checker observations were skipped/unverified. Review found and regression tests
now cover temp cleanup, YAML block scalars including anchored/tagged forms, escaped SCSS
URLs, Ruby interpolation/`%=`/slash-regex/heredoc command and operator contexts, PHP/C# literals,
copyright-first versus bare-copyright license boundaries, submodule branch mismatch,
parent-refusal refreshed reporting, stateless protocol headers and exact version
validation. WSL2 (04), native Windows (05), live Tavily and the final full-platform matrix
remain incomplete; this record closes only ticket 12's delivered macOS and Docker Linux
slices.
