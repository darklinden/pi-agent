# Deterministic per-home mount and default pi-agent home

Type: task
Status: resolved
Blocked by: 01

## Outcome

`bin/pi-agent` boots the minimal default home with exactly the shared plumbing, explicit deterministic extension order, home-local settings and fail-loud behavior.

## Scope

- Add `--no-extensions` mounting from managed `pi-home/<home>/extensions/` links in permission-first order (permission hook, plan mode, sandbox, capability). Reconcile managed links; back up/report real conflicts; fail on broken/unknown links.
- Extend prepare-home to create the home's plan drafts root, set sandbox settings with only that root in `extensionSettings.pi-sandbox.extraWritableDirs`, default `workspace-write`, and upsert only home-owned MCP rows while preserving other state.
- Keep the default home free of Blender/Unity/Photocraft/SillyTavern/purge. No DSH path fallback. Missing shared plumbing or deps fails before launch.
- Make `PIA_DRY_RUN=1` expose the final ordered argv without writing any file; retain unrelated user settings and backup behavior.

## Verification

Synthetic home fixtures assert default membership, ordering, conflicts, broken links, fail-loud, prepare-home idempotence and no writes on dry-run. macOS offline boot smoke plus honest platform states.

## Answer

### Delivered slice and entry

`bin/pi-agent` is now the target zsh launcher for the minimal default home. It sources `.env`, validates the shared plumbing, reconciles managed links, prepares the home and execs pi with `--agent-dir <home> --no-extensions` followed by explicit `--extension <managed-link>` arguments in permission-first order. It no longer mounts picc permission modes, speech, GrsAI or the legacy app/service extensions and has no DSH fallback.

- `assets/home-extensions.mjs` owns the ordered shared entries and reconciliation. Shared order is `00-pi-permission.ts` → `10-pi-plan-mode.ts` → `20-pi-sandbox.ts`. Home-owned capability links already present as `30-…` through `99-…` `.ts` symlinks to a regular file under this checkout's `assets/` or `third-party/` follow in lexical order. The exported API also accepts explicit capability entries.
- Reconciliation is preflighted. Missing links are created atomically; recognized drifted managed links are updated in place; repeated runs report `unchanged` without touching link mtimes. Real files or directories at managed names are moved to `backups/extensions/<home>/<timestamp>-<link>`, reported on stderr and replaced. Extra non-link entries are reported and ignored. Broken or unknown symlinks fail before any write. `--permission-off` keeps managing the hook link but omits it from the mounted order.
- `assets/prepare-home.mjs` creates `<home>/pi-plan-mode` and its `drafts` child as real directories with mode `0700`, tightening existing directories to private mode so upstream plan-draft checks succeed. It defaults `extensionSettings.pi-sandbox.mode` to `workspace-write` when absent or invalid, preserves a valid explicit shipped mode and other sandbox/user keys, and sets `extraWritableDirs` to exactly `[<home>/pi-plan-mode/drafts]`. It no longer writes keybindings. Every home owns the optional `tavily` MCP row; no other capability row is written by this slice. Disabling Tavily or omitting its key removes only that row and drops an empty `mcpServers`; a home with no enabled owned row and no existing file gets no MCP file. Other servers and user preferences survive.
- `assets/prepare-extension-runtime.mjs` is the explicit offline preparation step. It compiles the pinned `@narumitw/pi-tui-kit` workspace sources into that package's gitignored `dist/` using the installed TypeScript compiler with `noCheck`, no network and no package lifecycle scripts. Plan mode is mounted from its tracked `src/index.ts`. Startup never builds; missing prepared output fails loudly and names this command. `--check` verifies the 24 exported targets are regular files and not older than the pinned sources, without compiling.
- `PIA_DRY_RUN=1` prints the final `exec pi …` argv and writes nothing: no directories, links, backups, settings, MCP or AGENTS changes. Missing shared sources, rule table/engine or its runtime modules, plan workspace dependency or its runtime entry modules, prepared runtime, sandbox shared runtime exports, addon JavaScript, native platform binary or supported platform variant refuses launch before home creation or exec.
- Tests added or updated: `test/home-mount.test.mjs`, `test/prepare-home.test.mjs`, `test/smoke.mjs`; target behavior is documented in `README.md` and `GLOSSARY.md`.

### Reference task and reviewed source/version/license

Reference task: deterministic per-home mount and default `pi-agent` home, ADR-0009/0014/0015/0017/0018. Pinned sources were delivered by ticket 01 at `d485d96`; this ticket did not change submodule gitlinks or install dependencies.

| Component | Pinned revision | Version | License |
|---|---|---|---|
| `@narumitw/pi-plan-mode` in `third-party/narumiruna-pi-extensions` | `3c2f0cbb8a3f53fe6e40c572883b503f93a199d4` | 0.68.0 | MIT |
| `@narumitw/pi-tui-kit` in the same checkout | same | 0.80.0 | MIT |
| `@yandy0725/pi-sandbox` in `third-party/yandy-pi-packages` | `01176b6e412c6a75b4b344bed4a923f8eeed6ad3` | 2.2.0 | MIT |
| `pi-permission-rules` in `third-party/pi-permission-rules` | `380f3a3150025d60a682b75d26a6414ca92a86c9` | pinned by ticket 01 | MIT |

### Prerequisites and data sent

Observed host: macOS arm64 (Darwin arm64), pi 1.7.0 at `/opt/homebrew/bin/pi`, Node v26.15.0, zsh 5.9, `tsc` 6.0.2. The compiler is an external preparation prerequisite, not pinned by this slice; it is not needed at boot once the ignored runtime output exists. `node assets/pinned-dependencies.mjs check` reports `ready` for both `pi-plan-mode` and `pi-sandbox`.

No real credentials, private homes or remote services were used. Launcher tests copy the target files into fresh fixtures under `tmp/`, use synthetic route values and a fake `pi` that records argv. The real-pi runtime smoke used an `env -i` allowlist, a fresh fixture home, a loopback synthetic OpenAI-compatible endpoint and a synthetic placeholder `.env`; no model or external network request was made. No secret value was written to a home file.

### Exact commands and fixture setup

```sh
node assets/prepare-extension-runtime.mjs --check
node assets/prepare-extension-runtime.mjs
node assets/pinned-dependencies.mjs check
node --test test/home-mount.test.mjs test/prepare-home.test.mjs test/permission-hook.test.mjs
node test/smoke.mjs
(cd third-party/pi-permission-rules && node --test)
node --test test/tavily.test.mjs test/pinned-dependencies.test.mjs test/permission-pi-dispatch.test.mjs
```

Observed results:

- Runtime preparation: exit 0; 24 exported kit targets present. Re-running the preparation also exited 0; the submodule working tree stayed clean because `dist/` is ignored.
- Runtime `--check` probes on copied fixtures: fresh output exited 0; a source newer than the output exited 1 with a stale-runtime diagnostic; an incomplete output exited 1 naming a missing target.
- Focused mount/home/hook suites: **45 passed, 0 failed, 0 skipped**. This includes 26 mount tests (including 12 fail-loud subtests), five prepare-home tests and 14 permission hook tests.
- `node test/smoke.mjs`: **46 checks passed, 0 failed**, exit 0. The expected stderr line about rebuilding a deliberately corrupt `mcp.json` is part of the test.
- Rule engine submodule: **41 passed, 0 failed**.
- Related Tavily, pinned-dependency and permission dispatch suites: **30 passed, 0 failed, 0 skipped**.
- Real-pi RPC smoke: launched the isolated fixture through the copied target launcher with `--mode rpc --no-session`, `PIA_OFFLINE=1`, synthetic route and `get_commands`/`get_state` input. Exit 0, empty stderr; `get_commands` returned `plan` from `<home>/extensions/10-pi-plan-mode.ts` and `permission` from `<home>/extensions/20-pi-sandbox.ts`, both `source: "extension"`. Plan-mode status/widget events were observed.
- Real-pi permission probe: a local fake model server on an ephemeral `127.0.0.1` port returned one `read` tool call for a synthetic fixture `.env` placeholder. Through the copied launcher in `--print --mode json --no-session`, pi made two local requests and the `tool_execution_end` event had `isError: true` with result text `pi-agent: secret material must not be read or written [rule no-secret-read]`. This confirms the real pi 1.7.0 runtime loaded and enforced the managed permission hook, not only that the files existed.

### Platform states

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | arm64 host above. All focused, smoke, rule-engine and related counts passed. Real-pi offline RPC and permission-hook probes passed. Runtime smoke is recorded here as manual evidence, not part of the default suite. |
| Docker Linux | not yet verified | No Docker/container runtime smoke was run for this ticket. Node/zsh fixture tests ran on macOS only; they are not Linux platform acceptance. |
| WSL2 | not yet verified | Deferred by the platform policy; no WSL2 host was exercised. |
| Native Windows | not yet verified | Deferred; the legacy PowerShell entry was not updated to this mount, and pinned pi-sandbox 2.2.0 has no Windows backend. |

### Open gaps, approved exceptions and decision references

- The prepared `pi-tui-kit/dist` output is intentionally ignored and not committed. A fresh checkout needs the explicit offline preparation command before launch; the validated compiler version is a host prerequisite rather than a locked artifact. Startup correctly refuses a missing runtime instead of building.
- Only the default `pi-agent` home is delivered here. The optional Tavily row is owned per home as ADR-0018 requires; Unity, Photocraft and other capability rows are not written until their capability tickets add them. Capability ordering is implemented and tested through explicit entries and recognized existing home-owned links; actual Blender/Unity/Photocraft/SillyTavern/purge capability front ends are not part of this ticket.
- ADR-0014 fixes the drafts root under the agent directory and accepts writes under that drafts root outside plan mode. Upstream pi-sandbox emits a configuration warning for this nested location because its conservative check flags any extra-writable path related to the agent directory. The warning was observed in the real-pi smoke; the prepared setting remains exactly the ADR-required drafts path and no upstream source was modified.
- Legacy picc/speech/GrsAI/apps/services source, wrappers and their suites remain in the worktree pending retirement ticket 03; the target launcher no longer mounts them. Their legacy suites were not used as acceptance evidence. Pre-existing dirty `.env.example`, `.gitignore`, `assets/permission-modes.json`, `bin/pi-agent.ps1` and `test/windows-launcher.test.mjs` were left untouched and are not part of this ticket's commit.

### Next eligible ticket and remaining blockers

Ticket 02 is resolved, so ticket 04's dependency on 02 is satisfied. Ticket 03 still depends only on 01; ticket 04 still depends on 01 and 02. Ticket 01's artifacts are committed at `d485d96`, but its issue record still says `ready-for-agent`, so this ticket does not mark 01 resolved or promote a dependent. Reconcile ticket 01's record, then claim ticket 03 or 04.
