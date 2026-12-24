# pi-agent

A pi-first suite targeting task-capability coverage for
[dsh-agent](https://github.com/darklinden/dsh-agent), without a DSH runtime or a
fork of pi. The approved scope, platform matrix and current component candidates
are tracked in [the replacement baseline](.scratch/pi-dsh-replacement/spec.md)
and [the component selection plan](.scratch/pi-dsh-replacement/component-selection.md).
Neither document claims that the full replacement or every platform is complete.

> pi has no per-tool approval prompt ("it does not ask for approval before every
> tool call" — pi's `docs/security.md`). The policy layer here is therefore an
> extension wired to pi's `tool_call` hook, and the policy itself is a tracked
> JSON table. It is a policy aid, not an isolation boundary: patterns run over
> text, and a determined command can still hide from them. pi's own guidance —
> containers or a dedicated user — is what actually confines effects.

## Goal

**Replace the in-scope user capabilities of dsh-agent with a pi-first suite.** The
launcher, home, endpoint and permission layer are the current foundation, not the
complete definition of done. Daemon Host sharing and migration of existing DSH
user data are explicitly excluded. Overall replacement status remains incomplete
until the capability/platform matrix is verified or exceptions are approved.

These checks define the delivered launcher foundation, not the complete DSH replacement:

1. **Boots from pinned sources in this repo** — initialize the submodules, prepare the
   pinned extension runtime once with `node assets/prepare-extension-runtime.mjs`, copy
   `.env.example` to `.env` and fill the three required model-route values and any service
   credentials you use. `./bin/pi-agent` opens pi's TUI with no DSH install, profile,
   linked bundle or wrapper around another agent.
2. **The route is the declared one** — boot prints `Route: pi-agent/<model> via <protocol>
   @ <baseUrl>`, and `pi --agent-dir pi-home/pi-agent --offline --list-models` lists
   `pi-agent/<model>`. `--model` is passed on every boot, never inferred from settings.
3. **The home is generated, idempotent and secret-free** — a second boot prints
   `Config: models:unchanged settings:unchanged mcp:unchanged` and
   `Extensions: …:unchanged …:unchanged …:unchanged`, and no token value is ever written
   into the home, only `$VAR` references. The default home gets a private drafts directory
   and `workspace-write` sandbox settings.
4. **The policy is live** — a `deny` rule blocks the call and names its `ruleId`; an `ask`
   rule prompts (or blocks where no one can answer); removing the rule table makes
   `bash`/`read`/`grep`/`write`/`edit`/`powershell` fail closed and print both paths.
5. **Deletion and history stay human** — `rm` is a deny rule, `bin/trash` is the only
   deletion path, and commits/pushes belong to the person who started the session.
6. **The tests pass offline** — `node test/smoke.mjs`,
   `node --test test/prepare-home.test.mjs test/home-mount.test.mjs test/permission-hook.test.mjs`
   and `cd third-party/pi-permission-rules && node --test` are green without network or a TTY.

Not the goal: forking pi or keeping DSH installed as a runtime. The remaining DSH references
in existing launch-contract decisions are historical, not a limit on the broader capability
matrix in [the replacement plan](docs/replacement-plan.md).

## Layout

```
bin/pi-agent          target zsh/pi launcher for macOS, Linux and WSL2
bin/pi-agent-apps     legacy experimental wrapper retained pending retirement
bin/pi-agent-services legacy experimental entry retained pending retirement
bin/pi-agent.ps1      legacy experimental PowerShell entry; not updated by this launcher slice
bin/pi-agent-check.mjs legacy presence diagnostic retained pending retirement
bin/trash             move files to the OS trash (AGENTS.md A2 names it)
assets/global-AGENTS.md   the global instruction layer, symlinked into a home
assets/deepseek-speech.ts      experimental DeepSeek ASR/TTS pi extension
assets/deepseek-speech.mjs     HTTP and audio validation shared implementation
assets/grsai-images.ts         experimental GrsAI image generation/editing pi extension
assets/grsai-images.mjs        zero-dependency GrsAI task, validation and publishing adapter
assets/blender.ts, assets/blender.mjs, assets/blender-bridge.py
                      isolated disposable-scene Blender tools and marked line-protocol worker
assets/unity.ts, assets/unity.mjs
                      Unity batch Editor adapter and pi tools
assets/unity-bridge/PiAgentUnityBridge.cs
                      reviewed Editor bridge to copy into a project's Assets/Editor
assets/sillytavern.ts, assets/sillytavern.mjs
                      AI preset importer, private state and system/request hooks
assets/sillytavern.LICENSE.txt  MIT notice for adapted reference normalization/macro code
assets/purge.ts, assets/purge.mjs
                      checksum-confirmed community-backup usage, plan and OS-trash pruning; approval stays interaction policy
assets/model-bridge.ts, assets/model-bridge.mjs
                      explicit loopback same-protocol proxy with metadata-only logs
assets/photocraft.ts, assets/photocraft.mjs
                      allowlisted PhotoCraft headless MCP inspection and new-file export
assets/*.d.mts        module-boundary TypeScript declarations for those three adapters
docs/app-integrations.md  exact inputs, ranges, data flow, evidence and limitations
docs/specialized-services.md  specialized-service contracts, prerequisites, evidence and gaps
assets/permission-rules.json   deny/ask rule table (data, not code)
assets/pi-permission.ts        the extension that enforces the table
assets/home-extensions.mjs     validates shared plumbing and reconciles managed extension links
assets/prepare-extension-runtime.mjs  offline compiler step for the pinned pi-tui-kit runtime
assets/prepare-home.mjs        writes models.json / settings.json / home-owned mcp.json rows
assets/permission-modes.json   legacy picc mode-layer config, no longer mounted by bin/pi-agent
third-party/pi-permission-rules/  rule engine submodule (MIT; PROVENANCE.md inside)
third-party/narumiruna-pi-extensions/  pinned plan-mode source and its workspace packages
third-party/yandy-pi-packages/  pinned sandbox extension and native runtime dependencies
third-party/picc-permission-modes/  legacy mode-layer submodule, no longer mounted
test/smoke.mjs        rule-table + prepare-home checks, no network needed
test/home-mount.test.mjs  hermetic mount, ordering, conflict, fail-loud and launcher tests
test/prepare-home.test.mjs  home settings, MCP ownership, backups and idempotence tests
pi-home/              gitignored runtime state, one directory per home
backups/              gitignored: replaced home files, AGENTS.md content and conflicting extension entries
tmp/                  gitignored scratch
```

## Requirements

- `pi` ≥ 1.7.0 on `PATH` (`npm install -g @earendil-works/pi-coding-agent`).
  The launcher does not check the version: it moves in install/upgrade, not at boot.
- `zsh`, and `node` (the mount and home writers are Node scripts). The hook tests use
  Node's built-in TypeScript stripping (Node 22.18 or newer).
- A TypeScript compiler on `PATH` for the one-time offline runtime preparation. The
  delivered preparation used `tsc` 6.0.2 with `--noCheck`; the compiler is not needed at
  boot once the pinned runtime output exists. `node assets/pinned-dependencies.mjs check`
  reports the pinned source and dependency state.
- The target launcher is the zsh entry. Native Windows PowerShell is not updated by this
  slice and remains not yet verified; WSL2 does not count as native Windows acceptance.

## Install

```sh
git clone <this repo> pi-agent
cd pi-agent
git submodule update --init --recursive
node assets/prepare-extension-runtime.mjs # offline: compile pinned pi-tui-kit into its ignored dist/
cp .env.example .env && chmod 600 .env    # fill in PIA_* and whichever service credentials you use
./bin/pi-agent                            # first run creates pi-home/pi-agent
```

The preparation script compiles only the pinned `@narumitw/pi-tui-kit` workspace package
from its checked-out TypeScript sources into the package's gitignored `dist/`. It uses no
network and runs no package lifecycle scripts. Plan mode is mounted from its tracked
`src/index.ts`; startup never builds anything. If the prepared runtime, shared sources or
required dependencies are missing, launch fails loudly with the missing item instead of
booting a partial policy stack; missing prepared runtime output also names the
preparation command.

`bin/` is not added to `PATH` for you; use `./bin/pi-agent` or add it yourself.

## Usage

```sh
pi-agent                       # home pi-home/pi-agent
pi-agent work                  # home pi-home/work (bare first arg selects a home)
pi-agent work --print "hi"     # the selector is consumed here; pi never sees it
pi-agent --tui-mode fullscreen # a leading '-' selects no home
pi-agent install npm:<pkg>     # subcommands reach pi with only --agent-dir prefixed
PIA_PERMISSION=off pi-agent    # omit the permission hook from this launch
PIA_DRY_RUN=1 pi-agent         # print the final exec pi argv; write nothing
```

The target launcher boots pi with `--agent-dir <home> --no-extensions` followed by one
explicit `--extension <managed-link>` per shared entry, in permission-first order. A dry
run prints that final argv and does not create directories, links, backups or home files.
The legacy PowerShell, apps and services entries are not wired to the new mount and are
retained only pending their retirement tickets.

An explicit `--model` / `--tui-mode` on the command line is a per-run override
and wins over `.env`; otherwise the launcher pins both.

Precedence: `.env` is sourced last, so a key it assigns wins over the ambient
environment (same rule as dsh-agent). Keep switches you want to override per run
commented out in `.env` — e.g. `PIA_PERMISSION=off ./bin/pi-agent` works while
`.env` leaves `PIA_PERMISSION` unset.

## What a launch writes

| file | ownership | behaviour |
|---|---|---|
| `<home>/models.json` | launcher | Regenerated whole on every start: one provider `pi-agent`, one model, `apiKey: "$PIA_AUTH_TOKEN"`. The previous file is copied to `backups/models/` first. |
| `<home>/settings.json` | shared | Read-modify-write of `defaultProvider`, `defaultModel`, `defaultProjectTrust` and the `pi-sandbox` extension settings. Sandbox mode defaults to `workspace-write` when absent or invalid; a valid explicit shipped mode survives. `extraWritableDirs` is exactly `[<home>/pi-plan-mode/drafts]`; other sandbox keys and every unrelated preference survive. |
| `<home>/mcp.json` | shared | Read-modify-write of rows owned by the selected home. Every home owns the optional `tavily` row; no other capability row is written by this slice. Other servers survive; `PIA_TAVILY=off` or a blank key removes only `tavily` and drops an empty `mcpServers`. A home with no enabled owned row and no existing file gets no MCP file. |
| `<home>/extensions/` | launcher | Managed symlinks to the shared permission hook, plan mode and sandbox sources. Existing real files or directories at managed names are moved to `backups/extensions/<home>/<timestamp>-<link>`, reported on stderr and replaced. Broken or unknown symlinks fail before any write. |
| `<home>/pi-plan-mode/drafts/` | launcher | Created with mode `0700` as the plan-mode drafts root and the only extra writable directory added to sandbox settings. |
| `<home>/keybindings.json` | **pi + you** | Never written by the target launcher. The legacy picc mode layer and its thinking-key override are no longer mounted. |
| `<home>/AGENTS.md` | launcher | Symlinked to `assets/global-AGENTS.md` on every launch. Anything else is replaced; differing content is backed up to `backups/agents/` first. |
| `<home>/trust.json` | **pi + you** | Never written by the launcher. `/trust` decisions live here. |
| `<home>/sessions/` | pi | Sessions are grouped per working directory by pi itself. |

Two invariants hold by construction: no secret is ever written to a home file
(`apiKey` stores the variable *name*, and the Tavily Authorization header stores
`${TAVILY_API_KEY}`), and a home file whose content did not change keeps its
mtime.

The managed extension links are, in order:

1. `00-pi-permission.ts` → `assets/pi-permission.ts`
2. `10-pi-plan-mode.ts` → `third-party/narumiruna-pi-extensions/packages/pi-plan-mode/src/index.ts`
3. `20-pi-sandbox.ts` → `third-party/yandy-pi-packages/pi-sandbox/index.ts`

Home-owned capability links already present as `30-…` through `99-…` `.ts` symlinks to a
regular file under this repository's `assets/` or `third-party/` are mounted after the
shared entries in lexical order. Other symlinks are unknown and fail loudly. Extra
non-link entries are reported and never mounted.

## Project trust

`defaultProjectTrust` defaults to `never`: a working directory cannot load
`.pi/settings.json`, `.pi/extensions`, `.pi/skills`, `.pi/mcp.json` or project
`.agents/skills` into a session it did not ask for, and no prompt appears at
boot. To load them when you do want that:

1. `/trust` inside the session — saves the decision in `<home>/trust.json`,
   effective after a restart (pi prints the hint itself when it skips resources).
2. `pi-agent --approve` — one process only, nothing persisted.
3. `PIA_PROJECT_TRUST=ask` (native prompt) or `always` (trust every project) in
   `.env`.

Saved `/trust` decisions outrank `defaultProjectTrust`, so they keep working
whichever default is set.

## Permission rules

`assets/permission-rules.json` is the table; `assets/pi-permission.ts` enforces
it on pi's `tool_call` hook. Semantics come from the engine in the
`third-party/pi-permission-rules` submodule (MIT — the code this suite inherited
from `dsh-permission-rules`):

- `deny` outranks `ask` regardless of order; the first matching `ask` is
  returned.
- `tool` is a name, a list, or a whole-name glob (`*` only).
- `match` is one narrow surface: `command`, `path`, `url`, `args` or `any`, so a
  bash rule can never fire on a file path by accident.
- `scope: subcommand` splits a `&&`/`;`/`|` line, normalises quotes, leading
  `VAR=value`, wrappers (`sudo`, `timeout`, `nice`, `nohup`, `env`, `xargs`, …)
  and redirections; `bash -c` and `eval` are expanded and the inner command
  analysed. Only what it cannot model — `$(…)`, backticks, heredocs — is matched
  as the whole line, never assumed harmless. (Sharp edge: in that whole-line
  fallback the `no-rm` pattern also matches a word that merely ends in `rm`, so
  an unparseable line containing `…perform` is denied. Safe direction, accepted.)
- A matched surface larger than `maxSurfaceBytes` (64 KiB) denies rather than
  being truncated.

Shipped rules: `no-rm` (A2 — deletion goes through `bin/trash`), `no-powershell-delete`
(the same surface on Windows), `no-git-history` (commit/push/pull/merge/rebase/reset
belong to the human), `no-secret-read` (A4 — `.env*` except `.env.example`, keys,
`*.pem`, enforced for `read`/`write`/`edit`/`grep`), `no-pipe-to-shell`
(`curl … | sh`) and `ask-remote-copy` (`scp`/`rsync` to a remote).

`ask` uses pi's dialog; with no interactive UI (`--print`, `--mode json`) it is
refused instead of silently allowed. (RPC does have a UI — `ctx.hasUI` is true
there — so an `ask` becomes an `extension_ui_request` the client must answer.)
If the table or engine cannot be loaded, the extension **fails closed**: bash,
write, edit, powershell, read and grep are all refused, so the session can say
what is wrong but cannot touch the machine, and a broken policy never quietly
disappears. Read-only tools are blocked too because a rule table that is not
enforcing `no-secret-read` must not let `.env` be read into the transcript.

Switch the hook off for a launch with `PIA_PERMISSION=off`; the launcher still validates
the installed plumbing and keeps the managed link, but omits the hook from pi's argv.
Move the paths with `PIA_PERMISSION_RULES` / `PIA_PERMISSION_ENGINE`.

## Shared plan mode and sandbox

The target launcher mounts three shared entries in a fixed permission-first order:
the rule hook above, then plan mode, then the sandbox. The order is explicit in pi's
argv after `--no-extensions`; pi does not discover these entries from the home.

- **Plan mode** comes from the pinned `pi-plan-mode` source in
  `third-party/narumiruna-pi-extensions`. It registers `/plan` and keeps drafts under
  `<home>/pi-plan-mode/drafts`. Its workspace dependency `@narumitw/pi-tui-kit` is
  compiled from the pinned checkout into that package's gitignored `dist/` by
  `node assets/prepare-extension-runtime.mjs`. The preparation is explicit, offline and
  never runs at startup; `--check` verifies regular output files and freshness against
  the pinned sources without compiling.
- **Sandbox** comes from the pinned `pi-sandbox` source in
  `third-party/yandy-pi-packages`. It registers `/permission` and reads its settings
  from `extensionSettings["pi-sandbox"]` in `<home>/settings.json`. A fresh default
  home uses `workspace-write`; `read-only`, `workspace-write` and `danger-full-access`
  are the shipped modes. `extraWritableDirs` is owned to contain only the plan drafts
  directory. The launcher validates the shared runtime link, native addon and the
  host platform/architecture variant before writing anything.

Missing shared sources, the rule engine or table, plan-mode workspace dependencies,
prepared runtime files, sandbox runtime dependencies or the native sandbox variant
refuse launch with a nonzero status, name the missing item on stderr, and leave the
home and backups untouched. There is no degraded boot.

The former picc permission-mode layer, its keybinding override, DeepSeek speech tools
and GrsAI image tools are not mounted by the target launcher. Their legacy source and
documentation below are retained only until the retirement ticket removes them; those
sections do not describe the delivered launch contract.

## DeepSeek speech tools (experimental)

The target launcher does not mount `assets/deepseek-speech.ts`. The notes below describe
the retained experimental slice and its standalone tests only. When that legacy slice was
mounted, `PIA_DEEPSEEK_SPEECH=off` disabled both tools. Both tools use `DEEPSEEK_API_KEY`;
`DEEPSEEK_BASE_URL` defaults to `https://api.deepseek.com`, and the extension calls the
official `/v1/tools/tts` and `/v1/tools/asr` APIs. Use only trusted endpoints: they receive
the API key and text or audio.

`deepseek_tts` accepts `stella` or `tide`, up to 10,000 characters and 64 KiB of request
JSON. It writes a new local file and never overwrites one. `wav` and raw `pcm` are passed
through from the API. `mp3`, `m4a`, `flac`, `ogg` and `opus` request raw PCM from the API
and convert it with a separately prepared `ffmpeg`; the converted output is written only
after encoding succeeds. Responses and converted output are capped at 256 MiB.

`deepseek_asr` validates local 16-bit PCM WAV and Ogg Opus containers, including Opus
duration and checksums. Each upload stays within 8 MiB and 120 seconds: longer recordings
are split into ordered, self-contained requests, and any chunk failure or cancellation
fails the whole transcription without returning a partial transcript. Baseline WAV and
Ogg Opus inputs go directly to the API and do not require `ffmpeg`. Other inputs that
need conversion are decoded locally through `ffmpeg` into 16 kHz mono PCM WAV before the
same splitting: this includes MP3, M4A, FLAC, WebM, Ogg Vorbis, non-baseline WAV
encodings or sample rates, and ffmpeg-detectable media with another suffix. Corrupt or
non-media input is rejected before any API request.

Compressed TTS formats and arbitrary-media ASR require `ffmpeg` on `PATH` or an explicit
`PIA_FFMPEG` executable path. The extension never downloads or installs a converter, and
a missing or non-runnable converter, or a TTS build lacking the required encoder, fails
before the API request with an actionable error. A runtime encoding failure after a TTS
response still leaves no output file. Converter processes receive a minimal environment
allowlist and never inherit `DEEPSEEK_API_KEY` or launcher credentials. The executable is
a trusted operator prerequisite; set `PIA_FFMPEG` explicitly to pin the reviewed path.
The separately prepared converter used for verification is FFmpeg 9.1 on macOS with
libmp3lame, AAC, FLAC, libopus and Vorbis encoders. Compressed ASR and TTS media were
verified there by decoding the result and checking its format and duration; the Linux
Node image has no ffmpeg, so those cells are not yet verified on Linux.

Speech paths are confined to the current workspace. Absolute or relative escapes,
symbolic-link components and non-regular inputs are rejected. Existing TTS outputs are
never overwritten. Remote endpoints require HTTPS; plaintext HTTP is allowed only for
explicit `localhost`, `127.0.0.1` or `[::1]` loopback. Redirects are refused and transport
or service errors are sanitized without echoing response bodies or credentials.

Offline tests on macOS and Docker Linux use synthetic credentials and mocked transport.
Live API calls require the owner's credentials and separate explicit approval and have not
been run. The isolated launcher was exercised only on macOS with a clean environment and
synthetic configuration; Docker Linux lacks `zsh`, so its launcher cell is skipped. WSL2
and native Windows speech runtime behavior remain unverified.

## GrsAI image generation and editing (experimental)

The repository-owned `assets/grsai-images.mjs` adapter has no third-party dependencies;
no third-party image package is installed. The target launcher does not mount
`assets/grsai-images.ts`. The notes below describe the retained experimental slice and
its standalone tests only. Its former launcher behavior mounted the extension only when
`GRSAI_API_KEY` was non-blank and `PIA_GRSAI_IMAGES=off` disabled it. The native
PowerShell entry never registered these tools.

The extension registers its two tools only when configured at launch and re-reads
`GRSAI_API_KEY` and `GRSAI_BASE_URL` for every call. The default base URL is
`https://grsaiapi.com`; an operator may set another trusted HTTPS gateway. Use only a
trusted endpoint: the configured base receives the bearer API key, prompt, model and
options, and either no references or the ordered references for an edit.

- `grsai_image_generate` submits a prompt and optional model controls.
- `grsai_image_edit` also requires `source_images`, an ordered list of 1–16 local or
  remote references. Local PNG, JPEG, WebP and GIF files are identified by magic bytes,
  not their suffix, and sent inline as base64 data URLs. Remote `http(s)` references
  must be HTTPS (loopback HTTP is allowed), credential-free, and are forwarded to GrsAI
  as URLs; the adapter does not fetch them.

The tools call GrsAI's asynchronous `POST {base}/v1/api/generate` with
`replyType: "async"` and the bearer key, then poll `GET {base}/v1/api/result?id=…` until
the task succeeds, fails or is rejected for a violation. Successful results are
downloaded from the returned URLs **without** the bearer key. Redirects are refused.
HTTP status errors, transport failures, malformed payloads and task errors are
redacted and sanitized. Server-supplied task IDs, statuses, HTTP reasons and task
error/message detail pass the same redaction, including in successful result details;
response bodies are never logged or echoed wholesale. Credentials are not logged or
returned by the adapter, launcher or tools. Submission is never retried; a transient
poll/download failure fails the whole call rather than returning a false success.

`nano-banana-2` is the default model. The strict catalog is the thirteen documented
Nano Banana IDs (`nano-banana`, `nano-banana-fast`, `nano-banana-2`, its `-cl`,
`-2k-cl`, `-4k-cl` variants, `nano-banana-2.1`, `nano-banana-pro`, its `-vt`, `-cl`,
`-vip`, `-4k-vip` variants and `nano-banana-3`) and eight GPT Image IDs (`gpt-image-2`,
`-vip`, `gpt-image-2.5`, `-flare`, `-sunburst`, `gpt-image-2.6`, `-flare`,
`-sunburst`). Unknown IDs, including unknown same-family models, are rejected before
dispatch; parameters are also validated before any request:

- Nano Banana accepts only `image_size` (`1K`, `2K`, `4K`) and `aspect_ratio`. Base
  ratios are `auto` and `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `5:4`, `4:5`,
  `21:9`; `1:4`, `4:1`, `1:8`, `8:1` are limited to `nano-banana-2`, `2.1` and `3`.
  The `-cl` variants also accept a positive integer `W:H`. Nano models reject
  `quality`, `background` and `output_format`.
- GPT Image models accept only `aspect_ratio`, `quality`, `background` and
  `output_format`, and reject `image_size`. `background` is limited to `transparent`.
  `gpt-image-2`, `2.5` and `2.6` accept `auto`, the thirteen documented colon ratios or
  a concrete `WxH`; `vip` accepts `auto` or `WxH`, with both edges multiples of 16, each
  at most 3840 pixels, a long-to-short ratio at most 3:1 and 655360–8294400 pixels;
  other GPT variants accept `auto` or `WxH`.
- GPT `quality` is `auto`, `low`, `medium`, `high`, `xhigh` or `max`. `gpt-image-2`
  and `2.5` allow only `auto`; `vip`, `2.5-flare`, `2.6-flare` and `2.6-sunburst`
  allow `auto` through `high`; `2.5-sunburst` allows all six; `2.6` accepts all six
  pending service validation. `output_format` is `png`, `gif` or `svg`: `2.6` accepts
  all three, `2.6-flare` and `2.6-sunburst` accept `png`/`gif`, and every other GPT
  model accepts only `png`.

Both tools confine paths to the real path of the process working directory.
Absolute or relative escapes, `..`, symlink components (including the target), missing
parents and non-regular inputs are rejected. Each local edit reference is a regular,
non-empty PNG, JPEG, WebP or GIF file of at most 20 MiB; at most 16 references and
64 MiB total raw references are accepted. Source files are never modified. Output names
must be new paths with a `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` or `.svg` suffix and an
existing parent; existing files, including sources, are preserved. An explicit
`output_format` must match the returned artifact even when `output_path` is omitted.
With an explicit `output_path`, the returned artifact must also match the suffix;
when `output_format` is omitted, the detected artifact must match that suffix.
Omitted `output_path` creates a new `grsai-image-*` or `grsai-edit-*` name using the
validated artifact's extension. Multiple results from an explicit
`album.png` become `album-01.png`, `album-02.png`, and so on.

The adapter validates a complete PNG structure and chunk checksums; JPEG marker,
length, frame and scan structure through exact EOI with nonzero dimensions; GIF
block, table and sub-block structure through its trailer with dimensions; bounded
WebP RIFF chunks with a non-empty VP8/VP8L/VP8X image chunk; and limited SVG root
recognition for GPT Image 2.6 SVG output. HTML, truncated or fabricated container
data is not accepted. These are structural checks, not a full pixel decoder. All
result downloads and format checks finish before any file is published. Each new
file is opened exclusively with mode `0600` and `O_NOFOLLOW` on macOS/Linux, and is
never overwritten. Sources are opened read-only with `O_NOFOLLOW`; path checks reject
pre-existing symlink components, but are not an OS sandbox against another process
concurrently swapping parent directories. Cancellation is checked before each write
and after the final write. Multi-result publication is sequential, not transactional:
a later filesystem failure or cancellation can leave earlier newly created files,
never a successful result or a modified existing file. These
are adapter safety caps, not published GrsAI service limits: 4 MiB per API JSON
response, 16 results per task, 64 MiB per downloaded artifact and 128 MiB total
download. The official API documents reviewed do not state image count or byte limits.

Known differences from the reference image CLI are deliberate: a strict documented
model allowlist, the adapter limits above, exclusive workspace publishing, fail-fast
submission with no automatic retry, and support for generation/editing only rather
than a general-purpose CLI. As with speech, the macOS/Linux zsh route is the only
implemented entry so far.

Offline verification uses synthetic prompts, credentials, image bytes and mocked
transport; it does not prove GrsAI availability, account entitlements, billing or
service-side parameter acceptance. No live API call has been made. macOS passed all
24 cases. Docker Linux (arm64, Node v22.24.0) passed 23 and skipped the isolated zsh
launcher case because that image has no `zsh`; skipped is not passed. WSL2 and native
Windows remain unverified, and the PowerShell launcher does not yet mount this
extension.

## Application integrations (experimental)

`bin/pi-agent-apps` is a legacy experimental wrapper retained pending retirement and is
not wired to the target mount. Historically it added three repository-owned pi
extensions for Blender, Unity and SillyTavern while preserving a leading home selector.
The target `bin/pi-agent` does not mount these legacy extensions. No third-party package
is installed, and the experimental PowerShell launcher is not wired to them. The notes
below describe the retained slice and its standalone tests. See
[the integration contract](docs/app-integrations.md) for exact inputs, ranges, state
layout, permissions, fixtures and limitations.

**Blender** requires a trusted installed Blender >= 4.2.0 (`PIA_BLENDER_PATH`,
the standard macOS application path or `blender` on `PATH`; verified with 4.5.4 LTS).
The four tools are `blender_status`, `blender_scene_info`,
`blender_create_primitive` and `blender_save_scene`. They drive a private headless
Blender process with an empty disposable scene, not an open GUI or an existing
project file. Only named built-in primitives with bounded transforms are accepted.
Saving publishes a new workspace-relative `.blend` after verifying the staged file;
existing files are never overwritten. Exit, disconnect and timeout are explicit
failures. The adapter adds no network call, but the installed application inherits
the launcher environment and runs with the user's OS permissions.

**Unity** requires a trusted Unity Editor on the supported 2021.3.x line
(`PIA_UNITY_EDITOR` or `UNITY_PATH`; macOS also searches Unity Hub; verified with
2021.3.40f1). Copy `assets/unity-bridge/PiAgentUnityBridge.cs` to the project's
`Assets/Editor/PiAgentUnityBridge.cs` yourself; without it calls return
`bridge_missing`. `unity_project_status` checks the editor/project version match and
bridge, `unity_scene_info` reads an existing `Assets/.../*.unity` scene, and
`unity_create_primitive` creates and saves one uniquely named built-in primitive in
an existing or new scene at an allowed path. Each action launches a real isolated
batch Editor; there is no arbitrary C#, VRChat, MCP or build action. Projects must
stay inside the process workspace. Opening a Unity project can execute its own
Editor scripts, so do not use untrusted projects; temporary request/response/log
files under workspace `tmp/pi-agent-unity/` are removed by the adapter.

**SillyTavern** imports only a trusted AI Response Configuration JSON preset; it
does not import character cards, worldbooks, chats or regex scripts. A person uses
`/sillytavern-import <path>`, sets `PIA_SILLYTAVERN_PRESET` for an automatic import
at extension load (`PIA_SILLYTAVERN_IMPORT=off` disables it), or runs
`node assets/sillytavern.mjs import <path>`. There is no model-callable import tool.
Normalized prompt order, disabled/marker/empty filtering, macros, temperature and
output token limits follow the reviewed reference test literals. State is stored
privately under the selected pi home (override with `PIA_SILLYTAVERN_STATE`) and
replaced atomically only after full validation. Invalid input preserves the old
active settings. Imported guidance is appended to the existing system prompt and is
user-authored instruction authority, so import only presets you trust. Temperature
and the output token limit override those two settings in the outgoing provider
request using the field layout of every installed pi-ai API (including nested
Google, Bedrock and pi-messages options); other sampling values are ignored. The
reviewed MIT normalization/macro code is attributed in
`assets/sillytavern.LICENSE.txt`.

Offline suites use disposable fixtures and synthetic presets; installed-app tests
use real background Blender/Unity processes on macOS and skip when an application is
absent. macOS evidence covers both installed applications; Docker Linux evidence is
mock/protocol and pure-logic only, leaving installed Linux app rows unverified. WSL2,
native Windows and interactive GUI attach are not verified.

## Current launch-contract differences from dsh-agent

This table describes the current launch foundation only. It is not a list of permanent
replacement exclusions: applications and preset workflows remain in the capability matrix.

| dsh-agent | here | why |
|---|---|---|
| links + rebuilds a `dsh-pi-tui` checkout | none | pi's TUI ships inside pi; there is no profile to link |
| `wrong-cmd` PATH guard | none | deletion is a `deny` rule at the tool boundary; `bin/trash` is the named path |
| permission-rules **plugin** installed into a profile | **extension** + JSON table | pi has no plugin loader; `tool_call` is the only seam |
| preset takeover (`DSA_WEB_SEARCH`) | none in the current foundation | pi has no built-in `web_search`; Tavily MCP is the current search surface; app-specific preset tasks remain under review |
| `dsh-home/<name>` | `pi-home/<name>` via `--agent-dir` | pi's own home switch |
| global `AGENTS.md` symlink | same | pi reads the same file name from the home |

## Testing

```sh
node test/smoke.mjs
node --test test/prepare-home.test.mjs test/home-mount.test.mjs test/permission-hook.test.mjs
```

No network, no TTY and no model call are needed. The smoke script exercises the rule
table through the engine and checks prepare-home's files, idempotence, secret-free
invariants, sandbox defaults and MCP ownership. The focused suites cover home settings,
backups, deterministic link reconciliation, conflicts, broken/unknown links, capability
ordering, fail-loud missing prerequisites, permission-off behavior and the launcher's
exact final argv through a fake `pi`. Launcher cases require `zsh` and run in isolated
fixtures under `tmp/` (gitignored) with synthetic configuration. The real-runtime smoke
is recorded in the migration ticket rather than run by the default suite.

The legacy speech, GrsAI, apps and services suites remain separate experimental
artifacts. They are not acceptance evidence for the target launcher and are scheduled
for retirement with their entries.

Application integration suites are offline as well:

```sh
node --test test/blender.test.mjs test/unity.test.mjs test/sillytavern.test.mjs test/pi-agent-apps.test.mjs
```

They use disposable fixtures under `tmp/`, synthetic presets and mock protocol peers.
The Blender and Unity cases that verify persisted application results require the
real installed application and report as skipped when it is absent; a skip or a mock
case is not installed-application evidence. The wrapper dry-run needs `zsh`. See
[the integration documentation](docs/app-integrations.md) for host results and exact
prerequisites.

## Specialized service integrations (experimental)

`bin/pi-agent-services` is another opt-in launcher entry; it mounts only three
repository-owned extensions for checksum-confirmed backup pruning (explicit human
approval remains interaction policy), an explicit same-protocol loopback model bridge
and allowlisted PhotoCraft headless inspection or export. It preserves home selection
and maintenance passthrough. CCC was withdrawn
from this delivery by the maintainer and is not implemented. Missing configuration
or a missing application remains an isolated structured error. See
[the specialized-service contract](docs/specialized-services.md) for exact
environment variables, authorization boundaries, data flow, fixtures, evidence and
remaining platform gaps.

```sh
node --test test/purge.test.mjs test/model-bridge.test.mjs test/photocraft.test.mjs test/pi-agent-services.test.mjs
```

The suites use synthetic fixtures under `tmp/` and real OS trash. The installed
PhotoCraft case needs separately prepared `photocraft-cli` 0.24.6 and reports as
skipped when absent; the isolated services-entry dry-run needs `zsh`. Neither the shared launcher nor
the experimental PowerShell entry mounts these tools.

The mode layer answers to its own suite as well:

```sh
cd third-party/picc-permission-modes && npm install --omit=dev --omit=peer && npx vitest run
```

## Updating the rule engine

`third-party/pi-permission-rules` is a submodule of
[`darklinden/pi-permission-rules`](https://github.com/darklinden/pi-permission-rules).
A fresh clone needs it initialised:

```sh
git submodule update --init --recursive
```

`PROVENANCE.md` inside the submodule records the dsh commit it was renamed from
and what the rename changed. Its own suite runs without this repository:

```sh
cd third-party/pi-permission-rules && node --test
```

The one test that compares its fixture rules against `assets/permission-rules.json`
skips when the submodule is checked out on its own and runs here.

`third-party/picc-permission-modes` is pinned the same way (gitlink, no branch
tracking). Updating it is `git -C third-party/picc-permission-modes fetch` +
checkout of the reviewed commit + a gitlink bump — review the diff before the
bump: that submodule carries 13k lines ported from Claude Code's BashTool
(`upstream/`), which the upstream MIT notice covers but Anthropic's licence may
not. It is a vendored dependency of a mode layer, not code this repository owns.
