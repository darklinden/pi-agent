# Specialized service integrations (experimental)

`bin/pi-agent-services` is an opt-in entry for the existing launcher. It mounts
three repository-owned pi extensions: safe community-backup pruning, an opt-in local
model bridge, and a PhotoCraft headless automation adapter. It preserves a leading
home selector and passes maintenance subcommands/help/version through without mounting
the extensions, like `bin/pi-agent-apps`. Plain `bin/pi-agent` and the experimental
PowerShell launcher are unchanged.

These are deliberately narrower, independently authored integrations, not ports of
DSH plugins. They use no DSH runtime, no Claude Code CLI, no third-party runtime
package and no extra process download. Node 22.18+ supplies TypeScript stripping for
the extensions; the underlying adapters are zero-dependency ESM. The Node-only
`.d.mts` declarations describe the adapter API for strict TypeScript consumers.

CCC is **not part** of this delivery: the maintainer withdrew it during ticket 11.
There is no CCC module, provider registration, services-entry route, command or
environment contract here, and none is claimed to replace the reference Claude Code
launcher.

```sh
bin/pi-agent-services                    # default home plus three extensions
bin/pi-agent-services work               # select the work home
bin/pi-agent-services work --print "hi"  # arguments after an optional home reach pi
bin/pi-agent-services --version          # maintenance passthrough, no extensions
```

The extensions register tools but do not start the bridge or PhotoCraft on load.
Missing configuration or a missing application produces structured tool errors and
leaves the launcher usable. All new variables are listed below; no credential belongs
in a tracked file. The launcher's existing `.env` source remains the way to supply
them to an interactive run.

## Community backup pruning (Purge)

**Reference task and decision.** The reviewed `dsh-purge-community@1.8.0` package
identifies itself as a self-hosted DSH control plugin with 73 host patches and
"unrestricted mode" behavior. It is an MIT-licensed community project, not a
pi-native capability, and its main effect is weakening host interaction guardrails.
That behavior was rejected: it is not ported, installed or invoked. Ticket 11 retains
only the narrow backup-hygiene task suggested by its `usage` / `prune` surface:
report disk usage of owned backups and move a confirmed set of old ones to the OS
trash. It does not create backups, restore them, change prompts, rules or presets,
inspect a DSH home, or remove any approval guardrail.

**Owned data and configuration.** Set `PIA_COMMUNITY_BACKUP_DIR` to an existing real
directory. A candidate is considered only when it is a direct, real (non-symlink)
child directory whose name matches `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` and which
contains a regular, non-symlink `.pia-community-backup.json` of at most 4096 bytes
with `schema: 1`, `id` equal to the directory name, and a parseable string
`createdAt`. Everything else is ignored as unrelated state, including files, links,
unmarked directories, corrupt/oversize markers and directories outside that root.
The marker is the ownership boundary for a backup producer; this adapter does not
write it. Byte totals exclude symlinks and follow no symlink outside an owned tree.

| Tool | Effect |
|---|---|
| `community_backups_usage` | Read-only list of owned snapshots and total bytes. |
| `community_backups_plan_prune` (`keep_latest?`) | Read-only usage plus a prune plan. Default retention is 5; an integer from 0 through 100 is accepted. Newest `createdAt` values are retained, with descending id as the tie-breaker. |
| `community_backups_prune_apply` (`confirmation`, `keep_latest?`) | Move only the planned expired owned directories to OS trash. Show the plan and obtain explicit user approval before calling it. |

The plan includes a SHA-256 confirmation token bound to the schema version, canonical
real root, retention policy and each entry selected for removal: its id, timestamp
and counted byte size. It does not bind retained entries. Apply rescans the root and
rejects a missing token (`confirmation_required`) or a changed removal plan or policy
(`confirmation_mismatch`) without moving anything. This token is a non-secret
checksum anyone can recompute, not a proof of human approval or an authorization
credential. It enforces an explicit two-step plan/apply argument and detects stale
plans. Showing the plan and obtaining the user's explicit approval before apply is a
required interaction policy in the tool description; the tool itself cannot
distinguish a user-approved call from a model calling plan then apply. A completed apply
reports `{status: "completed", removed, remaining: []}`. Cancellation is checked
before each item: an already-aborted call moves nothing, cancellation after one item
returns `status: "cancelled"` with the moved entries and untouched remaining ids, and
cancellation during a move waits for that move to finish. A failed move stops the
run and returns `status: "failed"` with moved entries, the failed id/code/message and
remaining ids; it does not pretend the batch was rolled back.

The production trash path is this repository's `bin/trash`, with no injected fake.
That uses real Finder/OS trash on macOS and Linux's available real backend or XDG
trash in the container. Injected recorders in tests are test seams only. Core errors
include `missing_backup_root`, `invalid_backup_root`, `invalid_policy`,
`confirmation_required`, `confirmation_mismatch` and `trash_failed`; the extension
returns `unconfigured` for an unset `PIA_COMMUNITY_BACKUP_DIR`. It never interprets
backup payload contents. This is neither a general-purpose file cleaner nor a full
backup manager.

## Local model bridge

**Reference task and decision.** `darklinden/ai-bridge` snapshot
`d9a1c4ce61d197d10cbff7198ddb0fbe32673507` is a Rust 1.87+ `0.1.0` HTTP gateway that
translates three client formats to a differently formatted upstream, supports TOML
profiles, vision preprocessing, extra bodies/header overrides, a 200 MiB request
limit and verbatim single-line request/response logs intended as a conversation
viewer. Its reviewed source/manifest had no license grant, and its broad conversion,
logging and profile surface is unnecessary for pi. It was not copied, built,
installed or executed. pi's own provider routing is the preferred path for pi
clients; this repository-owned bridge is only an explicit opt-in loopback service
for a local client that must speak the same wire format as the configured upstream.

**Configuration.** Missing required upstream settings yield `unconfigured`;
invalid values yield `invalid_configuration`, `unsupported_protocol` or
`insecure_endpoint` without echoing credential values.

| Variable | Contract |
|---|---|
| `PIA_BRIDGE_PROTOCOL` (fallback `PIA_PROTOCOL`) | `anthropic-messages` (default), `openai-completions` or `openai-responses`. Aliases `oai-chat` and `oai-responses` are accepted. |
| `PIA_BRIDGE_UPSTREAM_URL` | Optional complete upstream endpoint URL. It takes precedence and is used as given, apart from URL normalization. It must not contain credentials, query parameters or a fragment. |
| `PIA_BRIDGE_BASE_URL` (fallback `PIA_BASE_URL`) | Used when the complete URL is absent. A base path not ending in `/v1` gets `/v1`; then the protocol suffix `/messages`, `/chat/completions` or `/responses` is appended. |
| `PIA_BRIDGE_AUTH_TOKEN` (fallback `PIA_AUTH_TOKEN`) | Required upstream token. It is sent as `x-api-key` plus `anthropic-version` for Anthropic Messages (the inbound version header when supplied, otherwise `2023-06-01`), or as `Authorization: Bearer` for the OpenAI routes. |
| `PIA_BRIDGE_MODEL` (fallback `PIA_MODEL`) | Required single model identifier. Every forwarded POST has its top-level `model` forced to this value; a client cannot select another upstream model. |
| `PIA_BRIDGE_HOST` | Optional loopback host: `127.0.0.1` (default), `localhost` (normalized to `127.0.0.1`) or `::1`. No wildcard or remote bind. |
| `PIA_BRIDGE_PORT` | Optional integer 0–65535, default 18650. Zero requests an ephemeral port and the started status reports it. |
| `PIA_BRIDGE_CONTEXT_WINDOW` (fallback `PIA_CONTEXT_WINDOW` only when the bridge variable is undefined) | Optional positive safe integer tokens. Empty means undeclared. It is metadata only: never sent upstream or injected into a request body. An undeclared window is omitted rather than guessed. |
| `PIA_BRIDGE_CLIENT_TOKEN` | Optional inbound local-client credential. When set, GET and POST require it via `x-api-key` or `Authorization: Bearer` with timing-safe comparison. It is separate from the upstream token. |

Both upstream and listen hosts follow the same transport boundary: HTTPS may be used
for remote upstreams; plain HTTP upstreams are limited to explicit loopback hosts.
Inbound client authentication never replaces or leaks into upstream authentication.

**Routes, streaming and limits.** Only the configured protocol's POST route is
enabled: `/v1/messages`, `/v1/chat/completions` or `/v1/responses`. `GET /v1/models`
is answered locally with the configured model and optional `max_input_tokens`; it
calls no upstream. There is no cross-protocol conversion, model discovery, fallback
route, TOML/file configuration, CORS policy, vision augmentation, reasoning or
thinking injection, vendor header/session propagation or body rewriting other than
the forced model. JSON object request bodies are capped at 16 MiB. Upstream receives
`accept-encoding: identity`; the bridge streams status and body back with only safe
response headers (`content-type`, `cache-control`, request-id headers and
`retry-after`) and `connection: close`. Redirects are refused rather than followed.
A transport failure before an upstream response is mapped to a sanitized 502 with a
stable error code. Once upstream responds, its status and body stream through
unchanged, including upstream error responses; consumers must not expect those
bodies to be rewritten by the bridge.

**Lifecycle and logs.** `model_bridge_status`, `model_bridge_start` and
`model_bridge_stop` are registered; loading the extension never listens
automatically. Starting an already-listening bridge is idempotent. An occupied port
fails with `port_in_use` and leaves no half-listening server. Shutdown stops
accepting new connections, closes idle ones and waits for an already accepted
response to finish; session shutdown calls close idempotently. The metadata logger
is allowlisted to request id, method, route, model, status, byte counts, duration and
an optional error code, or a server error code. It never records headers, bodies,
tokens, prompts, responses or the complete upstream URL. There is deliberately no
raw-payload logging mode.

## PhotoCraft

**Reference task and decision.** PhotoCraft is a separate ArtCraft raster editor;
its official CLI is the automation entry. The reviewed official MCP documentation
and server source describe `photocraft-cli mcp --headless` with explicit automation
read/write roots. The reviewed binary is the official Apache-2.0 PhotoCraft release
`photocraft-cli 0.24.6 (3d66f4ef4, 2026-12-10)`; no PhotoCraft source was copied into
this repository. The third-party `@blackbelt-technology/pi-dashboard-craft-apps`
`0.12.1` candidate (MIT, six runtime dependencies, broad provisioning/router of 23
skills and many ArtCraft apps) was inspected but not installed: its implicit
`ensure` provisioning and multi-app surface are unnecessary and violate the rule
that downloads are explicit preparation, never launcher startup. Pi's extension
sdk is not a replacement for the native image engine.

**Prerequisite and discovery.** Separately prepare the official reviewed CLI on
`PATH`, or set `PIA_PHOTOCRAFT_CLI` to its absolute/relative executable path. An
explicit override never silently falls back to PATH. Windows path resolution also
checks `%LOCALAPPDATA%\Programs\ArtCraft\PhotoCraft\photocraft-cli.exe` and the
equivalent `ProgramFiles` / `ProgramW6432` locations. Nothing is installed or
downloaded by the adapter. `photocraft_status` resolves the binary and runs
`--version`; it accepts only semantic version `0.24.6`. Absent, unexecutable or
wrong-version clients yield `missing_client`, `client_failed`,
`invalid_client_version` or `unsupported_version`.

| Tool | Headless MCP sequence |
|---|---|
| `photocraft_status` | Resolve executable and verify the exact reviewed version; no MCP document is opened. |
| `photocraft_inspect` (`input_path`) | `doc_open` then `doc_inspect`, with `doc_close` in a finally block. No save. |
| `photocraft_export` (`input_path`, `output_path`) | `doc_open` then `doc_save`, with `doc_close` in a finally block. No edit command is issued. |

The extension uses the session workspace (`context.cwd`, or process cwd) as the
adapter's canonical real workspace root. Each call closes its adapter/client on
exit; a failed close destroys the reused client rather than leaving a questionable
document open. Input is a non-empty existing regular non-symlink file whose real path
remains inside the root. Supported input suffixes are `png`, `jpg`, `jpeg`, `webp`,
`tif`, `tiff`, `bmp`, `gif`, `psd`, `psb`, `pcraft` and `tga`. Output is only a new
`png`, `jpg`, `jpeg` or `webp` path; its existing real parent directory must resolve
inside the root, and any destination already present at preflight—including a dangling
symlink—is rejected with `output_exists`. Relative POSIX paths are sent to the client. Other
path, format and lifecycle failures are explicit (`invalid_path`, `input_not_found`,
`unsupported_format`, `invalid_workspace`, `cancelled`, `permission_denied`,
`client_exited`, `timeout`, `protocol_error`, `mcp_error`, `tool_error`, etc.).

The client starts only `photocraft-cli mcp --headless --automation-read-root <root>
--automation-write-root <root>` using newline-delimited JSON-RPC 2.0, protocol
version `2025-06-18`, with stderr discarded and stdout bounded. Both this MCP child
and the `--version` probe receive only the launch variables named by
`PHOTOCRAFT_CHILD_ENV_KEYS`: PATH spellings, HOME/USERPROFILE, temporary directories,
locale and Windows process-launch variables. They do not inherit the full parent
environment, so `PIA_AUTH_TOKEN`, `PIA_BRIDGE_AUTH_TOKEN`,
`PIA_COMMUNITY_BACKUP_DIR` and unrelated parent variables are not disclosed to the
native CLI. macOS may have its runtime add `__CF_USER_TEXT_ENCODING`. The underlying MCP
server advertises many wider tools (including arbitrary commands, batch jobs and
layer/place mutations); the adapter neither exposes nor dispatches them. Its fixed
allowlist is `doc_open`, `doc_inspect`, `doc_save`, `doc_close`; low-level attempts
to call `command_run` or another tool fail with `unsupported_tool` before anything is
sent. Read authority and write authority are explicit roots, and the real client
maps missing authority/MCP denial to `permission_denied`. Passing the root flags
authorizes the native client's own filesystem boundary; the CLI's own `doc_save` can
replace files, so this adapter refuses a destination already present during its
preflight check.

That refusal is **not atomic no-overwrite protection**. Preflight validates the
destination and its real parent, but the native CLI writes later in an asynchronous
child process. Another process with write permission to the workspace could create
or replace the destination, replace a parent symlink, or race a rename between the
check and `doc_save`; the CLI could then overwrite a file that was absent at preflight
or write via a newly substituted parent. The adapter has no reserved inode, OS
sandbox or write-after verification. Use it only in a trusted workspace that is not
concurrently mutated by another writer, and do not treat `output_exists` as an
adversarial atomic no-clobber guarantee. This is inspection and new-file export
intent only—not full raster editing, filters, layers, undo,
GIF/video encoding or a GUI bridge. Client input images are untrusted native-parser
input; only operate on files the user is willing to open in the prepared CLI.

## Verification

All suites run offline with synthetic fixtures under gitignored `tmp/`; their
`after` hooks move fixtures to real OS trash through `bin/trash` and fail rather than
silently leave fixtures if that repository executable is unavailable. The reference
installed binary is opened only through the opt-in variable below.

```sh
node --test test/purge.test.mjs test/model-bridge.test.mjs
PIA_PHOTOCRAFT_CLI=/path/to/prepared/photocraft-cli@0.24.6 node --test test/photocraft.test.mjs
node --test test/pi-agent-services.test.mjs
node --test test/*.test.mjs
```

The fixture for the last focused command is an isolated copy of the launcher with
synthetic assets and a fake `pi`, a clean allowlisted environment and no real home.
It needs `zsh`. The PhotoCraft suite's mock executable records its argv/JSON-RPC
requests and produces an independently decoded PNG; without a prepared CLI its six
mock/adapter/registration cases still run and only the installed-client case skips.

**macOS, Node v26.15.0, 2026-12-22.** All 24 focused cases passed: Purge 9/9
(including the default real trash path), model bridge 7/7 (including the real
registration lifecycle; synthetic loopback upstream only), PhotoCraft 7/7 (six mock
and the real installed `0.24.6` case), isolated services-entry dry-run 1/1. The real PhotoCraft case
performed its MCP handshake, rejected unprivileged `doc_open` without a read root,
and exported a synthetic 3×2 six-colour RGBA PNG whose 24 decoded pixel bytes equal
the source; original input bytes remained unchanged. No live external model endpoint
or GUI was used. Strict `tsc 6.0.2 --noEmit --strict --skipLibCheck --allowJs
--target es2022 --module nodenext --moduleResolution nodenext` passed for all three
extensions against installed pi 1.7.0, TypeBox 1.3.27 and @types/node declarations.
The full repository suite passed 141 and skipped 6: five existing PowerShell cases
(`pwsh` unavailable) and one existing Linux-XDG case gated off on macOS; no new
skips occurred on this host with the prepared CLI reachable.

**Docker Linux arm64, Node v22.24.0, 2026-12-22.** Image `node:22-bookworm`, digest
`sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`, Docker
29.8.2. The container ran `--pull=never --network none --read-only -w /work` with
only this ticket's test/asset/launcher files and `bin/trash` mounted read-only, and a
repo-local scratch directory mounted writable at `/work/tmp` with
`HOME=/work/tmp/docker-home`. `node --test` on the four focused files passed 22 and
skipped 2: the real installed PhotoCraft CLI is absent, and the image has no `zsh`
so the isolated services-entry dry-run skipped. Purge 9/9 included its real default XDG
trash move; bridge 7/7 and PhotoCraft mock/protocol/registration 6/6 passed. These
are Node-only mock/pure-logic/Linux-XDG results, not installed-PhotoCraft evidence.
The full repository suite was not rerun in Docker for this ticket.

**WSL2 and native Windows: not yet verified.** Both were deferred by the maintainer.
No Docker Linux result is native Linux desktop evidence for PhotoCraft. Windows path
resolution is exercised only as pure logic; the real CLI, native trash and PowerShell
wiring are unverified. `pwsh` is unavailable on this host. Final four-platform
replacement acceptance is not claimed.
