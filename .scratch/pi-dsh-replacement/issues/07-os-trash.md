# Cross-platform OS trash

Type: task
Status: resolved
Blocked by: 03, 06
Deferred testing: 04 (WSL2), 05 (native Windows); neither is waived.

## Scope

Verify recoverable deletion destinations and failure behavior through the supported trash path on each platform.

## Acceptance

Native Windows evidence must be native, not inferred from WSL2.

## Execution checklist

Inspect `bin/trash` and the platform branch it selects. Target `node --test test/os-trash.test.mjs` on both current hosts using the [runbook](../README.md#offline-runbook). Limit changes to the trash entry, adapter and tests. Never operate on a user file.

- [x] Use fresh synthetic files under repo `tmp/`, including spaces and Unicode. Inspect resolved paths and link types first. Test unsupported targets and unavailable backends using simulated adapters; errors must leave the source intact, with no permanent fallback.
- [x] Verify the policy directs recoverable operations to trash. On macOS verify a fixture in Finder Trash; on Linux verify the real desktop/XDG trash entry and original-path metadata. Verify recoverability, not just source disappearance. A simulated backend or container without a real trash service is not destination proof.
- [x] Keep WSL Linux files, WSL mounted Windows volumes and native Recycle Bin as distinct deferred checks. Record per-host backend, exact commands and evidence. Recheck 08 and 12 when resolved.

## Answer

Delivered slice and entry: recoverable deletion through `bin/trash`, with no changes to the permission rule table. `bin/trash` now resolves relative paths and symlinks before refusing any executable whose path is under `dsh-agent`; the same filtered resolver is used for `trash`, `osascript`, `gio`, `trash-put`, `wslpath` and `powershell.exe`. macOS tries Foundation's native `NSFileManager.trashItemAtURL:resultingItemURL:error:` through `osascript -l JavaScript` before the legacy Finder AppleEvent fallback. Added `test/os-trash.test.mjs`, which exercises the real OS destination and recovery round-trip for a directory, nested file, regular file and symlink whose names contain spaces and Unicode. It also verifies that `no-rm` and `no-powershell-delete` deny permanent deletion with a reason directing the user to the OS trash while `./bin/trash` is allowed.

Reference task and reviewed source/version/license: the approved `Recoverable deletion` row and testing decisions in `spec.md`, and ticket 07's existing trash entry, adapter and tests scope. The changed shell entry and new test are repository-owned; the existing `third-party/pi-permission-rules` engine is MIT and remained unchanged. No third-party source or dependency was added. The destination backends are OS-provided prerequisites, not vendored code: macOS `/usr/bin/trash` (Mach-O universal arm64e) and `/usr/bin/osascript` with Foundation; Docker Linux `gio` 2.74.6 from the pinned local image.

Prerequisites and data sent: macOS 27.2.0 arm64 with Node v26.15.0 and zsh; Docker Engine 29.8.2 arm64 with local `node:22-bookworm` image `sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63` (Node v22.24.0, `gio` 2.74.6, Linux aarch64). Tests create unique synthetic fixtures with spaces and Unicode under the gitignored repo `tmp/`; they inspect resolved paths and `lstat` types before invocation, then restore each entry from the real trash to confirm recoverability. No user file, real credential, real home configuration, network, external service, TUI or model call was used. Failure cases use executable stubs in the fixture `PATH`; those stubs are never counted as destination evidence.

Exact commands and fixture setup: run from the repository root.

```sh
node --test test/os-trash.test.mjs
```

The Docker Linux fixture directory is the only writable mount; the test creates its own unique child directory inside it.

```sh
mkdir -p tmp/os-trash-linux-fixture
docker run --pull=never --network none --read-only -w /work \
  -v "$PWD/test/os-trash.test.mjs:/work/test/os-trash.test.mjs:ro" \
  -v "$PWD/bin/trash:/work/bin/trash:ro" \
  -v "$PWD/assets/permission-rules.json:/work/assets/permission-rules.json:ro" \
  -v "$PWD/third-party/pi-permission-rules/lib:/work/third-party/pi-permission-rules/lib:ro" \
  -v "$PWD/third-party/pi-permission-rules/package.json:/work/third-party/pi-permission-rules/package.json:ro" \
  -v "$PWD/tmp/os-trash-linux-fixture:/work/tmp:rw" \
  node:22-bookworm node --test test/os-trash.test.mjs
```

### Recoverable deletion and policy

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS (Darwin arm64, Node v26.15.0) | supported and tested | 8 passed, 0 failed, 1 Linux-only case skipped. Real destination: test used the system `/usr/bin/trash` backend and placed a directory with nested file, a regular file with spaces/Unicode and a relative symlink in `~/.Trash`; payloads, link target and types were preserved, then each was moved back to its original path and restored to Trash. The forced native fallback (fake failing `trash` executable) wrapped the real `/usr/bin/osascript`, recorded exactly one invocation beginning `-l JavaScript` and none of the legacy Finder AppleEvent script, moved the synthetic file into `~/.Trash`, and was recovered. A relative `dsh-agent/bin` PATH entry, a symlink alias to its `trash`, and its `trash`/`gio`/`trash-put`/`osascript` helper stubs all remained unexecuted (marker absent) while the supported backend completed. Simulated unavailable adapters and exit-success/no-move adapters both exited 1 and left the source's device, inode, size and payload unchanged. `/`, `.`, a missing target and empty invocation were refused without calling a stub adapter. Policy returned deny `no-rm` and `no-powershell-delete` with the OS-trash reason, and no verdict for `./bin/trash`. |
| Docker Linux (linux/arm64, Node v22.24.0) | supported and tested | 8 passed, 0 failed, 1 macOS-only case skipped. Real destination: the image has no `trash` or `trash-put`; its real `/usr/bin/gio` 2.74.6 backend wrote the directory, file and symlink under the writable `XDG_DATA_HOME/Trash/files` and metadata under `XDG_DATA_HOME/Trash/info`. Each of the three `[Trash Info]` files decoded `Path=` back to its exact original absolute synthetic path and carried a well-formed `DeletionDate=`. Recovery used those decoded original paths, verified types and payloads, then returned the entries to XDG Trash. With all external adapters replaced by failing stubs, the built-in XDG fallback also wrote the real `files/` entry and original-path metadata and passed metadata-driven recovery. A relative `dsh-agent/bin` PATH entry, a symlink alias to its `trash`, and its helper stubs remained unexecuted while the supported backend completed. Unavailable/fake-success cases exited 1 with source device, inode, size and payload intact; refusals never called a stub. Policy checks matched the macOS results. This is Linux-container XDG evidence, not WSL2 or native Windows evidence. |
| WSL2 | not yet verified | Deferred by ticket 04; not run or waived. WSL Linux files via XDG Trash and `/mnt/<drive>` targets via `powershell.exe` Recycle Bin remain separate unverified adapter branches. Both WSL helper lookups now use the same filtered resolver by inspection, but no WSL execution evidence exists. |
| Native Windows | not yet verified | Deferred by ticket 05; not run or waived. The PowerShell `Remove-Item` deny rule was exercised only as synthetic policy input; native Recycle Bin destination, recovery and failure behavior remain unverified. |

Open gaps / approved exceptions and decision references: WSL2 Linux-file trash, WSL mounted Windows-volume Recycle Bin and native Windows Recycle Bin are distinct deferred checks; no platform exception was approved. The tests do not automate Finder/Explorer UI or prove desktop metadata beyond the actual OS/XDG trash entries and metadata observed here. The shell launcher's existing `powershell.exe` branch was not changed or accepted. On both current hosts, broader offline regressions also passed from an isolated copy with synthetic configuration: smoke `ALL PASS`; permission-hook 14/14; check-installation, Windows-launcher and real-pi-dispatch 13 passed with 5 `pwsh unavailable` skips; rule engine 41/41; DeepSeek speech 5/5 with its fixture cleanup redirected from permanent removal to `bin/trash` per AGENTS.md A2. The optional mode-layer `vitest` dependency was unavailable, so that separate worktree suite was not run. Full DSH replacement remains incomplete.

Next eligible ticket and remaining blockers: ticket 07 resolves the macOS/Docker Linux phase slice and unblocks 08 and 12; numeric order selects ticket 08 (speech parity) next. Tickets 09–11 remain blocked by 08. WSL2 (04), native Windows (05), final backfill of deferred per-platform evidence and overall suite acceptance remain open.
