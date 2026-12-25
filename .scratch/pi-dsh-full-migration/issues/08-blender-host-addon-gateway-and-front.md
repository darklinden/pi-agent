# Blender host adaptation, bundled addon and pi-blender front

Type: task
Status: resolved
Blocked by: 02

## Outcome

`bin/pi-blender` boots the pi-owned Blender host which speaks the reference Gateway protocol with the unchanged bundled addon.

## Scope

- Track/bundle reference addon 2.1.1 unchanged with GPL LICENSE and notices; host adaptation retains BSD attribution, no alternate bridge/MCP.
- Implement loopback Gateway endpoint on port 29877 accepting addon dial-out, discovery/health/status/operator diagnostics and connection lifecycle. No DSH/Cordis import.
- Retire old `blender-bridge.py`, `blender.mjs`, four-tool `blender.ts` slice. All endpoints, lock, queue, jobs, snapshots, vision, config and one-time migration reside in `pi-home/pi-blender`; no shared root or `~/.dsh`.
- Add thin local-only front and `/blender status|doctor`; missing host extension/deps fails loud, absent Blender only makes tools unavailable. Env/config precedence per ADR-0020.

## Verification

Protocol fixtures/fake addon test discovery, auth/hello handshake and status; license/asset manifest; dry-run; real Blender+addon only if available else unverified prerequisite.

## Answer

Delivered on macOS with a pi-owned Blender host, the unchanged reference addon and a thin `pi-blender` front. This is ticket 08's host/gateway/diagnostic slice; it is not full Blender tool parity.

### Delivered

- **Unchanged bundled addon and runtime.** `assets/blender/addon/dsh_blender_bridge.zip` (2.1.1, SHA-256 `3a617abf491b57d0bb041a1e25613964b18c86282c124fcc79ef808e2ce6611c`, 512441 bytes), its GPL license/notice, the host BSD license/notice and the extracted `assets/blender/python/dsh_blender_runtime/` tree are byte-identical to the read-only reference at `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d`. `assets/blender/manifest.json` lists the six components and all packed runtime files; `AUTHORS`/attribution is retained in `assets/blender/NOTICE.md`. No alternate bridge or old four-tool slice is present; the asset suite asserts the reviewed bundle and absence of legacy bridge files.
- **Loopback-only Gateway.** `assets/blender/gateway.mjs` serves `/health`, `/status`, `/doctor`, `/who` and WebSocket `/addon` on loopback (default port 29877). It speaks the reference protocol 13 hello/version-upgrade gate, verifies the runtime manifest, ships settings and waits for `settings_update_ack` before registering an addon, correlates requests/responses with timeouts, accepts events, supersedes a silent duplicate with a new epoch, and rejects live duplicates. Heartbeat uses real unmasked empty RFC 6455 PING frames and masked PONG liveness; a missing PONG closes with 1001. HTTP and Upgrade requests reject non-loopback Host values before routing or authentication; Origin and non-addon paths remain gated. `assets/blender/protocol.mjs`, `ws.mjs`, `settings.mjs` and `config.mjs` contain the pi-owned codec, handshake/settings validation and pure config loader; there is no DSH/Cordis import or DSH runtime dependency.
- **Home ownership, locking and crash recovery.** Everything is resolved below `pi-home/pi-blender/blender` (0700 private directories, 0600 records). The exclusive home lock is a private directory with an `owner.json`; acquisition atomically renames a fully written candidate directory into place, a live owner fails with `home_in_use`, and a dead owner is atomically moved to a content-addressed non-empty quarantine tombstone before a fresh owner competes for the path. Keeping the inert tombstone prevents a delayed contender from moving a newly acquired live lock. A crash before or after any rename therefore cannot leave a permanently busy reclaim guard or two owners; normal stop removes the live lock, and orphan candidate/quarantine directories do not block recovery. Endpoint discovery records have a 20 second TTL. If endpoint publication fails after listen, startup closes the listener, clears state and releases its lock and endpoint before reporting `gateway_endpoint_failed`. No stale-owner state is reclaimed from `~/.dsh`.
- **First-version home initialization.** On the first locked boot the gateway creates a private `.pi-blender-migration.json` marker with a home identity, layout version and initialized timestamp, creating the home-local layout atomically; later boots accept it idempotently, and corrupt or symlinked markers fail with `migration_invalid` after cleanup. This is honestly only first-version home initialization/schema marking: there was no earlier pi-owned Blender state format to import, and no `~/.dsh` config or data is read, copied or migrated.
- **Extension and diagnostics.** `assets/blender/extension.mjs` plus the thin `assets/pi-blender.ts` register the capability only for `pi-blender`, start the host lazily on `session_start`, stop only their own host on `session_shutdown`, and expose `/blender status`, `/blender doctor` and help/completions. Doctor reports bundle hashes, license, runtime integrity, Blender availability, lock/state/config ownership and a bounded remediation suggestion. Absent Blender or an absent addon is a degraded diagnostic, not a boot failure. `doctor --fix` is deliberately report-only and returns remediation guidance without changing files; automatic install/repair, `jobs`, `presence`, six tools and 239 operations are later tickets, not claimed here.
- **Configuration and front.** `assets/blender/config.mjs` applies ADR-0020 precedence from defaults through the home config (`<home>/blender/dsh-blender.config.json`), repository pin, explicit `PIA_BLENDER_CONFIG`, plugin JSON and `PIA_BLENDER_*`; DSH-named variables are ignored. Workspace guard root precedence is `PIA_WORKSPACE`, `PIA_BLENDER_GUARD_ROOT`, `PIA_BLENDER_WORKSPACE`, file `guardRoot`/`workspaceRoot`, then cwd. Loading config writes nothing. Executable `bin/pi-blender` is a fixed-home thin zsh front: it sources the checkout `.env` once, sets a dry-run plan that writes nothing, statically refuses missing defining assets/runtime before writing or exec, and otherwise hands the mounted capability to the existing pi launcher. The manifest-derived deep runtime check lives in `assets/home-extensions.mjs`; it is evaluated lazily only when `pi-blender` is selected, so missing or corrupt Blender assets cannot break other homes. Missing host assets/dependencies fail loud with a `pi-upgrade` remedy; unrelated helpers such as `bin/trash` are not launch prerequisites.

### Verification

| Command/check | Final result on macOS |
|---|---|
| `node --test test/blender-assets.test.mjs` | 2 passed; unchanged archive/runtime/license hashes, manifest completeness and no alternate bridge/legacy slice |
| `node --test test/blender-config.test.mjs` | 5 passed; pure precedence, DSH env ignored, guard-root order, legacy `~/.dsh` sentinel neither read nor written |
| `node --test test/blender-gateway.test.mjs` | 13 passed; lifecycle/discovery/diagnostics, live conflicts and port occupancy, real independent-process stale-lock contention, orphan crash recovery, endpoint publication rollback, Host/Origin/path/version gates, malformed hello, settings ack/version/request correlation/error/timeout, duplicates/reconnect, raw-socket RFC PING/PONG heartbeat, older ack compatibility, home-local initialization |
| `node --test test/blender-extension.test.mjs` | 3 passed; fixed-home registration, status/doctor degraded reports and exclusive live host fail-loud then restart |
| `node --test test/blender-front.test.mjs` | 5 passed; dry-run plan/no writes, no unrelated trash prerequisite, real front/fake pi handoff, missing archive/runtime asset fails before writes or even dry-run launch, `.env` loaded once and forwarded |
| `node --test test/blender-pi-smoke.test.mjs` | 1 passed; real pi RPC offline through a copied fixed-home front starts the mounted extension and its Gateway, discovery/health/status/doctor report the live process and degraded absent-Blender state, SIGTERM shuts down cleanly |
| `node --test test/home-mount.test.mjs` | 26 passed, including `pi-blender`'s mounted entries and missing-dependency isolation for other homes with no Blender manifest |
| `node --test test/*.test.mjs` | 177 tests: 172 passed, 0 failed, 5 skipped solely because `pwsh` is unavailable |
| `node test/smoke.mjs`; `(cd third-party/pi-permission-rules && node --test)` | `ALL PASS`; pinned rule engine 41/41 |
| `node --check assets/blender/*.mjs test/blender-*.test.mjs assets/home-extensions.mjs`; `zsh -n bin/pi-blender`; `git diff --check` | passed |

After reproducing a load-dependent stall in the earlier worker-thread test harness, the lock contention test was moved to eight independent Node child processes coordinated over IPC; all four simultaneous gateway-suite stress runs passed 13/13. No product lock hang was observed or waived. Independent read-only Standards and Spec reviews found real issues before delivery: an invented JSON heartbeat was replaced with RFC 6455 PING/PONG, stale-lock recovery was replaced with the crash-safe directory protocol above, endpoint startup cleanup and Host validation were added, older settings acknowledgements were handled, deep runtime preflight was made complete and then made lazy per home. Both reviewers rechecked the final fixes. All new task artifacts were isolated under `tmp/` or real OS trash via `bin/trash`; existing unrelated dirty checkout files were left untouched.

### Real Blender prerequisite and limits

The installed system Blender is 4.5.4 LTS at `/Applications/Blender.app`. A real probe against the actual Blender CLI installed the bundled 2.1.1 zip into isolated temporary Blender user directories (`BLENDER_USER_SCRIPTS`, `BLENDER_USER_EXTENSIONS`, `BLENDER_USER_CONFIG`, `HOME` all redirected under `tmp/`), enabled the addon and launched Blender headless with `--background --factory-startup`. The addon registered, then explicitly refused to serve in background mode (`cannot start in background mode (blender -b) - commands would never execute`) and stopped/unregistered; the pi Gateway started and stopped cleanly with no addon connection. A GUI Blender session was not launched. Therefore **real GUI Blender + unchanged addon reverse-connect, settings acknowledgement and heartbeat against the real addon process remain unverified**, and no real scene/tool operation is claimed. Gateway behavior is verified against the reference protocol/runtime sources, raw RFC 6455 fixture connections and real pi; compatibility still requires a later real GUI Blender probe. Linux, WSL2 and native Windows remain unverified, and no full-migration completion is claimed.
