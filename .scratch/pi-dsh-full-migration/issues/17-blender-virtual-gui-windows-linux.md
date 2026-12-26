# Blender virtual GUI for Windows and Linux

Type: task
Status: resolved
Blocked by: 08

## Outcome

The reference virtual-gui behavior is available as a human-opted runtime feature on supported Windows/Linux hosts without automatic startup installation.

## Scope

- Implement human runtime-only opt-in, agent-start default denial, platform gates and reference plans/instructions.
- Explicit `/blender doctor --fix` only may perform documented limited xvfb/pkexec install on allowed distributions; VirtualGL/GPU drivers remain manual. Startup and agent actions never auto-install/download.
- Report platform-specific prerequisites clearly; no macOS claim.

## Verification

Unit fixtures for platform gate/consent/plan generation and no-startup-write. Runtime proof requires supported Linux/Windows environment; on this host record `not yet verified`, never pass.

## Answer

Delivered the human-opted virtual-gui parity slice on macOS through hermetic provider, fake-clock, fake-Gateway and injected-install fixtures. **Real Windows and Linux graphical Blender execution is not yet verified**: no real Windows hidden desktop/helper run, Linux Xvfb/VirtualGL run, polkit installation or interactive GUI addon handshake was exercised on this host. Those runtime checks remain `not yet verified` and are not counted as passed.

### Delivered

- **Opt-in and platform truth (`assets/blender/virtual-gui-permission.mjs`, `virtual-gui.mjs`, `display/feature.mjs`, `display/limits.mjs`, `display/prerequisites.mjs`, `display/provider.mjs`).** Permission defaults denied, is held in memory only with no consent file or HTTP grant route, and resets to denied/default at Gateway shutdown. Agents receive `virtual_gui_not_allowed` before a start or spawn. `features.virtualGui`/`PIA_BLENDER_VIRTUAL_GUI`, prerequisite tables, capacity and low-resource ceilings follow the reference windows/Linux gates; macOS reports the provider unsupported. `features.virtualGuiMax` metadata and effective limits honor the PIA config/environment override.
- **Provider lifecycle and child environment (`display/linux-xvfb-virtualgl.mjs`, `display/win-hidden-desktop.mjs`, `display/helper-path.mjs`).** Linux launches an owned fresh `-nolisten tcp -ac` Xvfb per start and forces X11 Blender, using `vglrun -d egl` only with a readable GPU and otherwise declaring preview-only software GL. Windows uses the externally supplied helper's newline-delimited JSON ready/error protocol with bounded output. Child environments inherit no Gateway identity and receive only `DSHBB_GATEWAY_PORT`, `DSHBB_SESSION_KIND=virtual-gui` and requested `DSHBB_INSTANCE_ID`; DSH environment aliases and `DSH_HIDDEN_DESKTOP_HELPER` are ignored. A signal exit is reported as exited, and asynchronous spawn/process errors become structured `provider_spawn_failed` failures rather than uncaught events. Linux startup failure kills and waits boundedly for owned children, then removes the display lock/socket only when the lock names the exited owned Xvfb pid; foreign, missing, malformed or still-live ownership is left untouched and reported as cleanup evidence. Windows stop and injected tree-kill are bounded; already-exited helpers are not tree-killed.
- **Restricted installation and diagnostics (`display/install.mjs`, `virtual-gui-doctor.mjs`, `assets/blender/extension.mjs`, `session-tool.mjs`, `gateway.mjs`, `config.mjs`).** Startup, status, plain doctor and agent actions only inspect. `/blender doctor --fix` can execute only the exact Linux `xvfb` one-click plan `pkexec apt-get install -y xvfb` with `shell:false`; forged plans, other installs, VirtualGL and GPU drivers never spawn. The installer output is bounded to the final 8192 characters per stream. On POSIX timeout sends `SIGKILL` to the detached installer process group and leader, then waits a bounded grace period and explicitly reports if exit was not confirmed. The doctor does not claim installation success unless refreshed readiness passes.
- **Gateway-owned sessions (`assets/blender/virtual-gui.mjs`, `assets/blender/session.mjs`, `assets/blender/gateway.mjs`).** Pending starts, cleanup in progress and ready sessions count against capacity. A 30-second addon handshake timeout keeps its pending slot while cleanup is suspended; a failed cleanup becomes a retained disposal that continues to count against capacity. Explicit stop failures retain the session for retry. Background disposal failures after release also retain the session internally as a failed disposal, keep counting against capacity and are retried at shutdown. Shutdown closes the lifecycle first: it cancels pending handshakes, drains in-flight provider starts and background disposals, retries retained disposals, stops ready virtual sessions and reports cleanup/stop failures instead of claiming they stopped.

### Verification

| Check | Result |
|---|---|
| `node --test --test-force-exit --test-timeout=15000 test/blender-virtual-gui.test.mjs` | 42 passed, 0 failed: feature/config/env limits and invalid fallbacks, platform/prerequisite/helper gates, install matrix and real POSIX process-group timeout fixture, Linux/Windows startup/error/stop/cleanup fixtures, selection and permission denial, capacity/handshake/ownership/release/orphan paths, suspended/failed cleanup retention, background-disposal retention and shutdown races, doctor `--fix` ready/not-ready cases, HTTP denial and extension lifecycle |
| `node --test test/*.test.mjs` | Exit 0: 322 tests, 317 passed, 5 skipped (`pwsh` unavailable, PowerShell execution not verified), 0 failed, duration about 16.0 s |
| `node test/smoke.mjs` | `ALL PASS` |
| Static checks | `node --check` on changed/new modules and suite; `bin/comment-remover` found 0 comments in new display/virtual-gui modules; production DSH environment references are limited to the three permitted `DSHBB_*` child variables; `git diff --check` |

An independent read-only review of the completed slice found one shutdown race and three contract gaps: an in-flight background disposal could outlive Gateway shutdown; handshake-timeout cleanup released pending capacity before cleanup settled and did not retain a failed cleanup; `doctor --fix` treated an already-installed but not-ready feature as success; and invalid environment limit metadata named the invalid override. All four were fixed with regression coverage. Follow-up read-only review confirmed the fixes and identified only two README precision issues (invalid file-layer fallback and already-ready `--fix`); the documentation was tightened to match the tested behavior.

### Not yet verified and residual limits

- Real Linux Xvfb/VirtualGL and native Windows hidden-desktop graphical Blender runs, actual reverse handshake/capture, the external Windows helper executable and real `pkexec` installation were not available or exercised; provider tests inject fake child processes and clocks. The Windows helper is not bundled by pi and must be supplied externally. macOS is explicitly unsupported for these providers.
- POSIX installer tree termination is best-effort: privileged, newly detached or OS-protected descendants can survive or refuse signals. An unconfirmed cleanup is reported; survivors require manual inspection and are not claimed stopped.
- A foreign or unreadable display lock is deliberately never unlinked. Linux display files whose ownership cannot be verified remain on disk with the display number reserved for this Gateway process lifetime and a structured cleanup failure reported; an operator must inspect them. A persistent background-disposal failure is reported by shutdown, but a stopped Gateway cannot be reopened to retry it.
