# Native Unity and Photocraft MCP homes with thin front ends

Type: task
Status: resolved
Blocked by: 02, 04

## Outcome

`pi-unity` and `pi-photocraft` launch as isolated homes exposing native MCP tools via pi, without custom three-tool wrappers.

## Scope

- Upsert pure `unityMCP` HTTP entry `http://localhost:18080/mcp` only in `pi-home/pi-unity`; tool naming follows pi `mcp__unityMCP__<tool>`.
- Upsert `photocraft` stdio entry only in `pi-home/pi-photocraft` using `PHOTOCRAFT_CLI` or repo `bin/photocraft-cli` and paired automation read/write args from `DSP_MCP_ROOT` or cwd; retain reference executable/root validation.
- Retire old `assets/unity.ts`, `assets/photocraft.ts` slices and their implementation wrappers/mounts. Preserve unrelated mcp servers.
- Add `bin/pi-unity` and `bin/pi-photocraft` thin local-only fronts; missing shared plumbing fails loud; editor/CLI absent only loses tools.

## Verification

Fixture mcp rows and dry-run per-home argv; native MCP connection only with available fake/real servers; validate missing backend does not block boot. Record macOS/Linux runtime states separately.

## Answer

### Delivered slice and entry

`bin/pi-unity` and `bin/pi-photocraft` are executable thin zsh front ends. They
prepare locally and hand the original arguments to the shared `bin/pi-agent`,
without downloading, building, installing or updating anything. Each exports the
launcher-internal `PIA_FRONT_HOME` marker. `bin/pi-agent` gives that marker
precedence over `PIA_HOME_NAME` and suppresses the bare-word home selector while it
is set, so both ordinary launches and passthrough commands (`--help`, `--version`)
stay on the fixed home and user arguments cannot select another home.

`assets/prepare-home.mjs` now upserts native MCP rows by home ownership:

- Every home keeps its optional `tavily` row behavior unchanged.
- `pi-unity` is the only owner of `unityMCP`: exactly
  `{ "url": "http://localhost:18080/mcp" }`, with no secret or environment lookup.
- `pi-photocraft` is the only owner of `photocraft`: exactly
  `{ "command": "<PHOTOCRAFT_CLI or <repo>/bin/photocraft-cli>", "args": ["mcp",
  "--automation-read-root", "<root>", "--automation-write-root", "<root>"] }`, with
  both roots equal and taken from `DSP_MCP_ROOT` or the calling working directory.
- Other homes never gain either new capability row. Existing unrelated servers,
  user preferences and rows the selected home does not own are preserved. Writes
  retain atomic replacement, ownership backups and unchanged-mtime idempotence. The
  generator also rejects a non-absolute or missing automation root and a non-absolute
  `PHOTOCRAFT_CLI` before creating the home or writing any file, and its JSON summary
  reports `mcpRows` alongside the existing `tavily` field.

`bin/pi-photocraft` sources `.env` before validation and marks that file as already
loaded; the shared launcher prints the same loading lines but skips a second source,
so validated values cannot be cleared or replaced by a reload. It uses `DSP_MCP_ROOT`
(or the reference spelling `DSP_AUTOMATION_ROOT` when `DSP_MCP_ROOT` is absent), else
captures the logical launch `$PWD`, strips trailing slashes consistently with the
generator, requires an absolute existing directory, and carries the reference
warnings for non-canonical spellings, `/` and a `.env` inside the root.
`PHOTOCRAFT_CLI` defaults to `<repo>/bin/photocraft-cli`, must be absolute, and a
missing or non-executable file only warns and costs those tools. Both values are
exported so the recorded row matches the validated launch. `bin/pi-unity` has no
environment lookup and performs no connection at launch; an absent Editor only
leaves its tools unavailable. Missing shared plumbing still exits loudly through the
shared launcher before any home write.

For the `mcp` subcommand, a fixed front does not take the launcher's plain
passthrough shortcut: it runs the same local preparation (including its native MCP
row) and then executes `pi --agent-dir <fixed-home> mcp ...` without model or
extension flags. Other passthrough commands such as `--help` and `--version` keep
their existing no-write behavior. Plain `bin/pi-agent` passthrough behavior is
unchanged.

The old custom slices are retired: `assets/unity.ts`, `assets/unity.mjs`,
`assets/unity-bridge/PiAgentUnityBridge.cs`, `assets/photocraft.ts`,
`assets/photocraft.mjs`, `assets/photocraft.d.mts`, `test/unity.test.mjs` and
`test/photocraft.test.mjs` were moved to the OS trash with the legacy wrappers in
ticket 03 (commit `5e22438`), and the manifest and new front-end suites assert they
remain absent. No custom Unity/Photocraft extension link or mount remains.

### Reference task and reviewed source

- Full-migration ticket 05; ADR-0009 (home ownership), ADR-0016 (per-home hermetic
  acceptance), ADR-0017 (local-only fronts and fail-loud plumbing) and ADR-0018
  (native Unity/Photocraft MCP entries).
- Read-only reference `bin/dsh-unity` with `assets/dsh-unity.patch.yml` and
  `bin/dsh-photocraft` with `assets/dsh-photocraft.patch.yml` in `../dsh-agent` at
  `981f45bfeea037580a66aedcadcc2b8ec6646a6e` (MIT, Copyright (c) 2026 darklinden);
  reference validation wording and behavior retained, adapted to pi's
  `--agent-dir` homes and `mcp.json`.
- pi 1.7.0's installed MCP documentation and `@earendil-works/pi-mcp` naming code:
  `mcp__<server>__<tool>` becomes `mcp__unityMCP__<tool>` and
  `mcp__photocraft__<tool>`.

### Prerequisites and data sent

Observed host: macOS arm64 (Darwin arm64), Node v26.15.0, zsh 5.9, pi 1.7.0 at
`/opt/homebrew/bin/pi`. Tests used isolated fixtures under gitignored `tmp/` with
synthetic route values and a fake `pi` that captures argv. Runtime smoke used only
local fake MCP servers in `tmp/ticket05-smoke/`: a JSON-RPC stdio executable and a
loopback streamable-HTTP server on `127.0.0.1:18080`. No real credential, Unity
Editor, Photocraft CLI, model call or external network request was used.

### Exact commands and fixture setup

```sh
zsh -n bin/pi-agent bin/pi-unity bin/pi-photocraft
node --check assets/prepare-home.mjs test/native-mcp-fronts.test.mjs
node --test test/native-mcp-fronts.test.mjs
node --test test/prepare-home.test.mjs test/home-mount.test.mjs
node --test test/*.test.mjs
node test/smoke.mjs
(cd third-party/pi-permission-rules && node --test)
```

Observed results:

- Syntax checks exited 0 for the launcher, both fronts, the generator and the new
  suite.
- `node --test test/native-mcp-fronts.test.mjs`: **12 passed, 0 failed, 0 skipped**.
  It covers fixture `mcp.json` rows and ownership/preservation/idempotence, direct
  generator validation before any home directory exists, dry-run argv for both fixed
  homes, fake-pi apply argv and row, launch-cwd fallback,
  `DSP_MCP_ROOT`/`PHOTOCRAFT_CLI` pairing and trailing-slash trimming, a `.env` that
  clears `DSP_MCP_ROOT` while setting `DSP_AUTOMATION_ROOT` and `PIA_WORKSPACE`
  without overriding the validated root, `mcp list --json` preparation through both
  fronts, missing/non-executable CLI warning without blocking, relative/missing root
  and relative CLI refusal, missing shared-plumbing fail-loud for both fronts, and
  retired-slice absence.
- Focused prepare-home and home-mount suites: **31 passed, 0 failed, 0 skipped**.
- Full tracked Node suite: **117 tests, 112 passed, 0 failed, 5 skipped**; every skip
  is the pre-existing `pwsh unavailable; PowerShell execution not verified` case.
- `node test/smoke.mjs`: `ALL PASS`, exit 0.
- Pinned rule engine: **41 passed, 0 failed**.
- Dry-run/wrapper checks: `PIA_DRY_RUN=1 bin/pi-unity` printed
  `--agent-dir <fixture>/pi-home/pi-unity --no-extensions` plus the three shared
  extension paths in order and wrote no `pi-home` or backups, including with an
  inherited `PIA_HOME_NAME=pi-blender`. `bin/pi-unity --help`,
  `bin/pi-photocraft --version` and `--print hello` passthrough kept their fixed
  `--agent-dir` paths. The Photocraft dry-run also emitted its fixed-home exec line
  and wrote no `pi-home` or backups.
- Native stdio smoke through the real front: in a fixture copy with synthetic `.env`,
  `zsh <fixture>/bin/pi-photocraft mcp list --json` with `PHOTOCRAFT_CLI` pointing at
  the fake stdio executable exited 0. The front created the `photocraft` row with
  the launch-cwd root and paired read/write args; pi reported `state: "connected"`,
  `tools: ["photocraft_ping"]`, `errors: []` and empty stderr.
- Native HTTP smoke through the real front: with the fake loopback server listening,
  `zsh <fixture>/bin/pi-unity mcp list --json` exited 0. The front created the
  `unityMCP` row; pi reported `state: "connected"`, transport
  `http://localhost:18080/mcp`, `tools: ["unity_ping"]`, `errors: []` and empty
  stderr. pi's native prefix yields `mcp__unityMCP__unity_ping` and
  `mcp__photocraft__photocraft_ping`.
- Missing-backend real-pi startup: with no HTTP server listening, the real
  `bin/pi-unity --mode rpc --no-session` probe exited 0 with no stderr and a
  successful `get_state` response. With an absolute but missing `PHOTOCRAFT_CLI`, the
  real `bin/pi-photocraft --mode rpc --no-session` probe also exited 0 with a
  successful `get_state` response; stderr contained only the expected non-executable
  CLI warning. Both fronts therefore reached a live pi session without their backend.
  No real Unity Editor or real Photocraft binary was exercised, so real backend tool
  calls remain unverified.

### Platform states

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64 host above; Node v26.15.0, zsh 5.9, pi 1.7.0. New suite 12/12, focused suites 31/31, full suite 117 tests / 112 passed / 0 failed / 5 PowerShell skips, smoke `ALL PASS`, rule engine 41/41, native MCP connections through both fronts to local fake servers, and real-pi RPC startup with missing backends passed. Real Editor/CLI backends and external services were not used. |
| Linux | not yet verified | No Linux container run was possible: Docker CLI 29.8.2 is installed but its daemon socket is unavailable. All Node/zsh tests above ran on macOS only and are not Linux platform acceptance. |
| WSL2 | not yet verified | Deferred by the platform policy; no WSL2 host was exercised. |
| Native Windows | not yet verified | Deferred; the zsh fronts were not run on native Windows and pinned pi-sandbox has no Windows backend. |

### Open gaps, approved exceptions and decision references

- Native MCP tools are not fenced by pi-sandbox and are not loaded by default in plan
  mode; ADR-0018 accepts this and `/plan tools` selects them.
- Only fake loopback/stdio MCP servers were available; a real Unity Editor bridge and
  a real installed `photocraft-cli` were not run. Missing backends do not block the
  launcher path as verified by fixture runs and real-pi RPC startup, but real tool
  calls remain capability-specific runtime work outside this ticket's offline
  evidence.
- Pre-existing dirty `.env.example`, `.gitignore`, `assets/permission-modes.json`,
  `bin/pi-agent.ps1` and `test/windows-launcher.test.mjs` were left untouched and are
  not part of this ticket's commit.
- No exception metadata is needed: both listed blockers, tickets 02 and 04, are
  resolved with recorded evidence.

### Next eligible ticket and remaining blockers

Ticket 05 is resolved. With ticket 02 resolved, ticket 06's only listed blocker is
satisfied and it becomes the next numbered delivery candidate; tickets 07-26 retain
their existing `needs-info` records and are not promoted here. Ticket 01's committed
artifacts are still recorded as `ready-for-agent` and are not retroactively resolved
here. No full-migration completion is claimed.
