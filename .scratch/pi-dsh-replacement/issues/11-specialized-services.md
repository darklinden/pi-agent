# Purge model bridge and Photocraft

Type: research
Status: resolved
Blocked by: 08

## Scope

Establish exact contracts and provenance for purge/community, model bridge, Photocraft and CCC; prefer suitable alternatives before adapting darklinden-owned sources.

Maintainer scope reduction during execution: CCC was explicitly withdrawn ("CCC不要了，不用搬了"). It is intentionally not ported; no delivered behavior, test or replacement evidence is claimed for it. Resolution below covers only safe backup pruning, the local model bridge and PhotoCraft.

## Acceptance

Each capability must have its own prerequisite, data-flow and four-platform evidence record before acceptance.

## Execution checklist

First record the reference entry, input, output, error behavior and prerequisites for each row in the [selection record](../component-selection.md). Unknown semantics are a research question, not permission to invent a service. Edit only the selected adapter, its registration, tests and associated documentation.

- [x] Purge/community: establish the supported safe task and confirmation boundary. Demonstrate with synthetic data, including cancellation and preservation of unrelated state. Target `node --test test/purge.test.mjs`.
- [x] Model bridge: compare pi-native routing with the documented local bridge, context window and logged mode. Use a loopback fixture, verify route, shutdown, occupied port and secret-free logs. Target `node --test test/model-bridge.test.mjs`.
- [x] Photocraft: identify the actual automation entry, supported operations and authorization. Demonstrate a fixture request and expected artifact, missing client and denied authorization. Target `node --test test/photocraft.test.mjs`.
- Withdrawn by the user, not implemented or tested: CCC. Temporary authoring was moved to OS trash; the former CCC target is not a passing or skipped test suite.

Use the [runbook](../README.md#offline-runbook) on both current hosts. Record four results. A contract analysis alone does not deliver an integration. Select the next eligible sibling.

## Answer

Delivered slice and entry: new opt-in `bin/pi-agent-services` mounts only three repository-owned, zero-dependency extensions: `assets/purge.ts`/`.mjs`, `assets/model-bridge.ts`/`.mjs` and `assets/photocraft.ts`/`.mjs`, with `.d.mts` declarations for strict TypeScript. It preserves the leading home selector and maintenance passthrough. Plain `bin/pi-agent`, PowerShell, `.env.example` and prepared-home generation were not changed. No third-party runtime package, DSH runtime or Claude Code CLI is used. Exact contracts, data flow, permissions, unsupported behavior and prerequisites are documented in [the specialized-service contract](../../docs/specialized-services.md); provenance and rejected candidates are in the [ticket 11 selection record](../component-selection.md#specialized-services-selection-record-ticket-11-2026-12-22). CCC is withdrawn and has no entry in any of these artifacts.

### Community backup pruning

Delivered: two-step usage/plan/apply tools for explicitly marker-owned backup directories only. This is a new repository-owned safe backup-hygiene contract, not the unrestricted DSH control plugin and not a backup creator/restorer.

Reference task and reviewed source/version/license: reviewed public `dsh-purge-community@1.8.0`, repository metadata `kingcharleslzy-ai/dsh-purge`, archive root `dsh-purge-community-4d840b8c17bb57b6a7d14b85b2dbad4f17b209a8`, MIT, `yaml@2.9.1` dependency and DSH cordis peer. Its host-patch/unrestricted purpose was rejected; nothing was installed/copied.

Prerequisites and data sent: Node 22.18+; `PIA_COMMUNITY_BACKUP_DIR` points to an existing real owned directory. Only metadata/content of regular files inside matching marked children is counted locally. Marker must be `.pia-community-backup.json`, regular non-symlink, at most 4096 bytes, `schema: 1`, matching `id`, parseable `createdAt`; other state is ignored. No network or live credentials.

Confirmation boundary: the root is canonicalized with `realpath` after rejecting a root symlink or non-directory. The SHA-256 token binds schema version, canonical root, `keepLatest` and each expired entry selected for removal (id, `createdAt`, counted bytes); it does not bind retained entries. This non-secret checksum is recomputable by anyone: it enforces the explicit plan/apply argument and detects a changed removal plan or policy, not human identity or authorization. The tool description requires presenting the plan and obtaining explicit user approval before apply; that approval is an interaction policy the tool cannot technically verify, since a model can call plan then apply itself. No default permission-table ask rule was added in this ticket.

Exact command and fixture setup: `node --test test/purge.test.mjs`. The suite builds synthetic marked snapshots in a fresh `tmp/purge-test-*` fixture, includes malformed/unrelated entries and uses isolated injected trash recorders for failure/cancel cases. One real integration case injects no trash hook and moves only expired marked snapshots through repository `bin/trash`; its `after` hook also moves the fixture to real OS trash.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | 9/9 pass on Node v26.15.0; canonical-root token equality through a symlink ancestor, default real trash move, retention, confirmation mismatch, cancellation and failure preservation passed. |
| Docker Linux | supported and tested | 9/9 pass on arm64 Node v22.24.0 in read-only network-disabled `node:22-bookworm`; canonical-root plan and default Linux XDG trash path moved only expired marked fixture entries. |
| WSL2 | not yet verified | Deferred; no WSL2 runtime on the current macOS host. |
| Native Windows | not yet verified | Deferred; native trash and PowerShell wiring not tested. |

Open gaps: usage/plan/apply only; no creation, rollback/migration, preset/config editing, symlink traversal, DSH home inspection or guardrail bypass. Human approval remains an instruction/permission-layer responsibility rather than authenticated by the checksum. Marker ownership is a new producer contract, not a claim of byte-for-byte compatibility with DSH backups. WSL2/native Windows remain unverified.

### Local model bridge

Delivered: explicit env-configured loopback same-protocol proxy with `/v1/models`, three fixed routes, forced upstream model, optional local-client auth, bounded requests, sanitized transport failures, refused redirects, metadata-only logs and graceful shutdown; tools `model_bridge_status`, `model_bridge_start`, `model_bridge_stop`. pi-native provider routing remains preferred.

Reference task and reviewed source/version/license: inspected Rust `ai-bridge` revision `d9a1c4ce61d197d10cbff7198ddb0fbe32673507`, crate version `0.1.0`, Rust 1.87 floor; reviewed archive SHA-256 `12aa9eaf5079d04c4f9d3706e3c8370bc030ba47c9eb1a430698a7bea291e046`. No license grant was found in the archive or manifest; no code was copied/built/installed. Reference README source documents three-format translation, TOML profiles, optional vision rewriting, 200 MiB bodies, inbound auth, local context metadata and verbatim conversation logging. Those broad features and raw logs were rejected; pi's provider support was compared and preferred for pi clients.

Prerequisites and data sent: tests need only Node 22.18+ and local loopback mock servers. Running the bridge requires upstream URL/token/model via `PIA_BRIDGE_*` (with documented `PIA_*` fallbacks); `PIA_BRIDGE_CLIENT_TOKEN` optionally guards inbound traffic. Requests are forwarded only to the configured same-protocol upstream with token/model and forced `model`; `accept-encoding: identity`; max 16 MiB JSON object. Context window is only local metadata. Metadata logs contain no headers/bodies/tokens/prompts/responses/full upstream URL; no raw logging mode exists. HTTP upstream is loopback-only, remote requires HTTPS. No live external service call was made.

Exact command and fixture setup: `node --test test/model-bridge.test.mjs`. Two synthetic loopback peers record requests; sentinel secrets must not appear in logs/errors. The suite covers forced model/model-list metadata, missing/invalid config redaction, OpenAI chat and Anthropic Messages authentication/routing, redirect-to-sink refusal, occupied port, graceful in-flight shutdown, extension tools/lifecycle and unconfigured isolation.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | 7/7 pass on Node v26.15.0, including real extension start → local models → idempotent start → stop → rejected reconnect. |
| Docker Linux | supported and tested | 7/7 pass on arm64 Node v22.24.0 in the same network-disabled read-only container; mocked-loopback metadata/pass-through and lifecycle only. |
| WSL2 | not yet verified | Deferred; no WSL2 runtime. |
| Native Windows | not yet verified | Deferred; no native loopback process/lifecycle run. |

Open gaps: no live upstream/credential verification, cross-protocol conversion, model discovery, vision/reasoning injection, TOML profiles, file config, arbitrary headers/extra body/session hooks, raw logs, or Windows/WSL2 evidence. Upstream HTTP responses are streamed unchanged, so consumers must not expect upstream error bodies to be sanitized; only local transport failures/configured errors are stable sanitized responses.

### PhotoCraft

Delivered: `photocraft_status`, `photocraft_inspect` and `photocraft_export` over the official CLI's headless stdio MCP, lazily spawned and closed per tool call, allowlisted RPC, workspace-confined real inputs and preflight-new outputs only. Missing client/version/config failures are structured and do not break other extensions.

Reference task and reviewed source/version/license: official ArtCraft PhotoCraft automation entry `photocraft-cli mcp --headless` with explicit automation read/write roots; official releases under Apache-2.0. The separately prepared binary self-reported `photocraft-cli 0.24.6 (3d66f4ef4, 2026-12-10)` and `--version` was verified. Reviewed official docs snapshot SHA-256 `f5a4c06c62f3ba0e0e43c3ba5438ad0a6f56d81b600ed79fa1422d44a8b1fe96` and server source snapshot SHA-256 `c0dd526a0ab4f6da930795bd2575acc3fe83f84161a53a99517288ccab481938`; both remain only in temporary research until cleanup. Third-party `@blackbelt-technology/pi-dashboard-craft-apps@0.12.1`, MIT, tarball SHA-256 `8fe6880652cf870758fe38c8cb275f0f9130f8a166c84f6818e78c982149e497`, six runtime dependencies, 23-skill/multi-app provisioning was reviewed and rejected without installation. No PhotoCraft or craft-apps code is bundled.

Prerequisites and data sent: Node 22.18+; a separately user-prepared official `photocraft-cli` 0.24.6 on PATH or via `PIA_PHOTOCRAFT_CLI`. Explicit override does not silently fall back; no startup download/install. Windows path-candidate resolution is coded but only pure-logic tested; WSL2/native Windows runtime unverified. The adapter starts a local headless child with read/write roots equal to the real workspace and communicates newline JSON-RPC/MCP `2025-06-18`; input is a synthetic user-owned local image. The MCP child and `--version` probe inherit only `PHOTOCRAFT_CHILD_ENV_KEYS` launch variables (PATH, HOME/USERPROFILE, temp, locale, Windows launch names), not full `process.env`; parent tokens and unrelated variables are not disclosed (macOS may inject `__CF_USER_TEXT_ENCODING` at runtime). No external network used. Only `doc_open`, `doc_inspect`, `doc_save`, `doc_close` are allowlisted; wider advertised tools including `command_run`/jobs/mutations are never exposed or dispatched. Missing root authority maps to `permission_denied`. Output must name a new png/jpg/jpeg/webp path under an existing real parent inside the workspace; an existing destination/symlink observed at preflight is refused with `output_exists`. This is a preflight refusal, not atomic reservation or an adversarial no-overwrite guarantee: a concurrent writer could create/replace the target or swap a parent before native `doc_save` runs, and the CLI itself can replace files. The boundary is disclosed in the contract; use a trusted non-concurrently-mutated workspace.

Exact command and fixture setup: `PIA_PHOTOCRAFT_CLI=/path/to/prepared/photocraft-cli node --test test/photocraft.test.mjs` (the path must point to the separately prepared reviewed 0.24.6 executable; no repository path is configured). The mock Node executable reads synthetic configuration from allowlisted HOME, records argv/JSON-RPC and child environment key names, copies expected PNG bytes, and checks sequence/cleanup; the test asserts no parent credential/control keys reach the child. The real opt-in case uses a synthetic 3×2 six-colour RGBA PNG, checks unprivileged denial, exported MCP result and independently decodes RGBA rows; every pixel byte equals the source and input bytes stay unchanged. Fixtures use `tmp/photocraft-test-*`; after cleanup uses repository real OS trash. Services-entry command: `node --test test/pi-agent-services.test.mjs`.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported with external prerequisite | 7/7 pass on Node v26.15.0: six mock/adapter/registration cases and real prepared `photocraft-cli 0.24.6` headless handshake, denial and pixel-exact export. External prerequisite is the separately prepared official binary. |
| Docker Linux | not yet verified | Node v22.24.0 arm64 container: six mock/pure-logic/registration cases passed; installed-client case skipped because the official Linux CLI is not present. Mock success is not installed-app proof. |
| WSL2 | not yet verified | Deferred; no runtime and no installed CLI. |
| Native Windows | not yet verified | Deferred; only pure path-resolution logic, no installed CLI/native MCP process evidence. |

Open gaps: inspection and preflight-new export intent only. No claimed atomic no-overwrite or symlink-race guarantee: native `doc_save` is asynchronous after validation in a trusted workspace; use only when no concurrent writer mutates destinations/ancestors. No edits/filters, layers, crop/resize mutations, smart objects, undo, batch/job/video/GIF tooling, mcp registration file changes, GUI bridging, silent provisioning or GUI user control. Native parser security is the official CLI's boundary; only regular non-symlink workspace inputs are passed. Installed Linux, WSL2 and native Windows CLI rows remain unverified.

### CCC — withdrawn

Delivered: nothing. The user directed "CCC不要了，不用搬了" after temporary implementation began. The three temporary authored files were removed using repository `bin/trash`; no module/provider/tool/services-entry/docs API/tests remain, and no platform is marked supported or accepted. Scope is reduced for all four platform rows by direct maintainer decision; it is not a tested rejection or a completed replacement. The withdrawn former target `test/ccc.test.mjs` is not part of any command or evidence count below.

### Combined verification and next step

Exact host commands actually run (the installed CLI is passed only through an explicit path variable; no private home or credential value is recorded):

```sh
node --test test/purge.test.mjs test/model-bridge.test.mjs
PIA_PHOTOCRAFT_CLI=/path/to/prepared/photocraft-cli node --test test/photocraft.test.mjs
node --test test/pi-agent-services.test.mjs
node --test test/*.test.mjs
```

Strict no-emit `tsc 6.0.2` passed for the three extensions and declarations against installed pi 1.7.0, TypeBox 1.3.27 and Node annotations using `--noEmit --strict --skipLibCheck --allowJs --target es2022 --module nodenext --moduleResolution nodenext` in a gitignored temporary copy wired to those installed packages. macOS focused: 24/24 pass (Purge 9, bridge 7, PhotoCraft 7 including real CLI, services-entry dry-run 1). Docker Linux focused: 22 pass, 2 skips, 0 fail (Purge 9, bridge 7, PhotoCraft six mock plus one missing-client skip, services-entry one missing-zsh skip), using the local digest-pinned `node:22-bookworm` arm64 image with `--pull=never --network none --read-only` and only ticket files mounted read-only; the setup is detailed in the contract. Full macOS repository suite: 147 tests, 141 pass, 0 fail, 6 existing platform skips (five `pwsh unavailable`, one existing Linux XDG case gated off on macOS). Docker full suite was not rerun. WSL2 and native Windows remain `not yet verified`; final four-platform acceptance is not claimed.

Next eligible ticket and remaining blockers: `12-maintenance-helpers` remains independently eligible and is the next unstarted sibling by numeric order. Ticket 11 has no downstream dependents and unblocks no extra ticket. Tickets 04/05 remain deferred on their real hosts and the final full-replacement gate is still open; resolving this narrowed slice does not close it.
