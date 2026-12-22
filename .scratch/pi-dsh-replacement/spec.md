# pi-agent DSH replacement specification

Status: ready-for-agent

## Problem Statement

Users need an integrated, pi-first suite that can perform the stable user-facing tasks currently documented by DSH without depending on the DSH runtime, forking pi, or migrating DSH homes, credentials, sessions, or history. The existing pi-agent foundation covers only part of that task set, and documentation alone is not evidence of working behavior.

The accepted evaluation seam is the **capability × platform matrix**. Each in-scope user task is evaluated independently on macOS, Linux, WSL2, and native Windows. WSL2 evidence never substitutes for native Windows evidence. A suite-level complete-replacement claim is allowed only when every in-scope matrix cell is accepted or has a specific user-approved exception.

## Solution

Deliver a phased suite with pi as the only agent runtime. Compose pi-native behavior, reviewed extensions, MCP integrations, standalone tools, and platform adapters where needed. Keep each capability discoverable from an integrated user entry point, expose missing external prerequisites as capability-specific unconfigured states, and perform binary acquisition only through explicit preparation or update operations.

### Capability scope and acceptance matrix

For every row below, assess macOS, Linux, WSL2, and native Windows independently using the states `supported and tested`, `supported with external prerequisite`, `unsupported with approved exception`, or `not yet verified`. `supported with external prerequisite` requires tested behavior when the prerequisite is available and a clear, capability-specific unconfigured state when it is not. A skipped test is `not yet verified`.

| Capability | Required user-visible task | Scope and acceptance evidence |
|---|---|---|
| Agent launch and model route | Start a context-specific pi session with configured endpoint, model, instructions, and permission controls. | Verify native launch and generated route/configuration on all four targets. Native Windows requires its own supported entry point and native execution evidence. |
| Persistent host and shared clients | Share a daemon host among clients and manage its lifecycle. | Explicitly excluded; no acceptance row. |
| Permission policy and modes | Apply deny/ask decisions at the tool boundary while retaining user approval and sandbox controls. | Verify deny cannot be overridden, non-interactive ask refuses, policy-load failure closes the designated tools, and policy is not represented as OS isolation. |
| Recoverable deletion | Send requested deletions to the platform OS trash and integrate with permission behavior. | Verify destination and failure behavior on each platform, including native Windows independently from WSL2. |
| Install, update, and diagnostics | Prepare the suite, inspect installation state, and explicitly update dependencies and binaries. | Preparation/update is explicit; diagnostics are report-only; versions and sources are pinned/reviewed and integrity-checked; partial failures are visible. |
| Photocraft workflow | Run the documented Photocraft automation task through an integrated entry point. | Verify the exact upstream task contract, authorization prerequisites, and platform support; do not infer support from a listing. |
| Purge/community workflow | Run the documented safe purge/community task. | Identify a pi-compatible implementation and verify its safety behavior and platform support before selection. |
| Blender workflow | Perform the documented Blender-assisted task. | Verify application and integration prerequisites, licensing, supported versions, and behavior separately per platform. |
| Unity workflow | Perform the documented Unity-assisted task. | Define the required task set before selecting a Unity integration; verify application/CLI prerequisites and behavior per platform. |
| SillyTavern AI preset | Import a supported AI Response Configuration and apply its documented prompt/model settings. | Verify the preset fields and resulting behavior. Character cards, worldbooks, and chat import are out of scope unless separately approved. |
| Image generation/editing | Generate or edit images using the configured GrsAI service and supported models. | Verify model/parameter mapping, input/output behavior, service prerequisites, and platform behavior with explicit user-provided authorization. |
| Audio transcription and speech | Transcribe supported audio and synthesize speech through the configured DeepSeek service. | Verify supported media, duration, encoding, output handling, and secret transport. Known parity gaps must be closed or approved as explicit exceptions. |
| Model bridge | Run the documented local model bridge behavior and connect it to the pi session where required. | Establish the reference task contract, licensing, platforms, and pi integration before selecting or implementing a bridge. |
| Commit helper | Create the documented conventional commit assistance while leaving Git history actions under human control. | Verify proposed content and guard interaction; no unapproved commit/push/history rewrite. |
| Repository synchronization | Synchronize the superproject and submodules with consistency checks. | Verify safe failure handling and preserve human control over history-changing operations. |
| Comment remover | Preview, apply, and check supported code-comment cleanup. | Verify language coverage, machine directives, dry-run/write/check semantics, and platform behavior. |
| Tavily MCP | Search through configured Tavily MCP from pi. | Verify configured service behavior and a clear optional/unconfigured state without exposing credentials. |
| CCC service | Perform the documented CCC endpoint/model task. | Establish exact user-visible contract and configuration mapping before selection; report missing service configuration as capability-specific. |

### External prerequisites

The reference configuration inventory includes DDD endpoint/auth/model/protocol/context-window settings, `TAVILY_API_KEY`, `DEEPSEEK_API_KEY` and optional base URL, `GRSAI_API_KEY` and optional base URL, and CCC endpoint/auth/model settings. Map these to suite-owned configuration names; compatibility with DSH variable names is not required unless separately approved. Never inspect or copy real secret values. Missing credentials, application authorization, or service availability affects only the dependent capability.

## User Stories

1. As a user, I can launch a pi session for a named context with a configured model route and instructions, so I can work without a DSH runtime.
2. As a user, I can use the supported launch path on macOS, Linux, WSL2, and native Windows, so a pass on one platform does not conceal a failure on another.
3. As a user, I can see the configured endpoint/model route and know which configuration is active before relying on it.
4. As a user, I can rely on deny/ask tool policy at the intended boundary, so denied actions cannot proceed and unattended asks fail safely.
5. As a user, I can distinguish policy enforcement from operating-system sandboxing, so I do not assume a stronger isolation guarantee than the suite provides.
6. As a user, I can delete through the OS trash and recover items where supported, so ordinary deletion is not silently permanent.
7. As a user, I can prepare and diagnose the suite without launch-time downloads or silent upgrades, so startup is reproducible and controlled.
8. As a user, I can explicitly update reviewed, pinned third-party binaries and see integrity or partial-update failures.
9. As a user, I can run the documented Photocraft task through an integrated entry point when its service and platform prerequisites are available.
10. As a user, I can run the documented purge/community task with its safety behavior visible and testable.
11. As a user, I can invoke the supported Blender workflow and see missing application or bridge prerequisites clearly.
12. As a user, I can invoke the supported Unity workflow and see which Unity/CLI prerequisites and task limitations apply.
13. As a user, I can import the supported SillyTavern AI preset and verify which settings become active without implying unrelated data import.
14. As a user, I can generate or edit images through my configured GrsAI service and understand unsupported models or parameters.
15. As a user, I can transcribe supported audio and synthesize supported speech through DeepSeek without leaking credentials or being misled about unsupported media, duration, or encodings.
16. As a user, I can use the documented model bridge task with pi and understand its local service prerequisites and data flow.
17. As a user, I can request conventional commit assistance while retaining control of whether a commit is created.
18. As a user, I can synchronize the repository and submodules with consistency checks and safe failure behavior.
19. As a user, I can preview, apply, and check comment removal while preserving machine directives and supported syntax.
20. As a user, I can use Tavily MCP when configured and receive a capability-specific unconfigured message when it is not.
21. As a user, I can use the documented CCC task when configured and see its exact prerequisite state otherwise.
22. As a maintainer, I can inspect an evidence ledger for every capability/platform cell, so documentation claims and skipped tests are never mistaken for acceptance.
23. As a maintainer, I can review component provenance, source, license, dependencies, platform claims, and credential/data flow before installation or migration.
24. As a maintainer, I can approve a precise matrix exception without making the suite appear fully equivalent beyond that exception.

## Implementation Decisions

- pi is the sole agent runtime; do not install, link, invoke, or depend on DSH at runtime, and do not fork pi.
- Do not migrate DSH homes, credentials, sessions, or history.
- Exclude persistent DSH daemon Host and shared-client semantics.
- Preserve user task capability rather than command/UI identity, with an integrated and discoverable entry point for each accepted task.
- Prefer pi-native functionality. Darklinden-owned non-fork repositories may be adapted after review. For forks and third-party projects, evaluate suitable official/third-party alternatives first; adapt the original only when no suitable equivalent exists.
- Candidate listings are research leads, not installation approval. Review the actual source and published artifact, license, dependency tree, platform behavior, and secret/data flow before pinning or installing.
- Acquire/update third-party binaries only in explicit preparation/update flows with pinned versions and integrity checks. Launcher startup never silently downloads or updates them.
- Keep external-service configuration suite-owned unless compatibility is separately approved. Missing configuration must not disable unrelated capabilities.
- Keep retained diagnostic, PowerShell launcher, and DeepSeek speech work experimental until their own scope, security, and platform evidence is accepted.
- Do not claim full replacement while any in-scope matrix cell remains unverified or unsupported without a specific user-approved exception.

## Testing Decisions

- Maintain one evidence record per capability × platform cell, independently for macOS, Linux, WSL2, and native Windows.
- Offline tests must verify deterministic behavior, configuration generation, report-only diagnostics, failure handling, and secret-safe handling without reading real credentials or calling external services.
- Platform acceptance must run on the target platform. WSL2 does not count as native Windows; missing `pwsh`, missing application software, missing credentials, or skipped tests are `not yet verified`.
- Test policy ordering, fail-closed behavior, unattended ask behavior, and the distinction between tool policy and OS isolation.
- Test OS trash destination and failure behavior on each platform.
- Test explicit preparation/update, pinning, integrity checks, and partial failures; verify launch performs no silent acquisition/update.
- External API smoke tests require user-provided credentials and explicit approval for the request. They are not ordinary offline tests; do not log secret values.
- For every component, record source/version, license, dependencies, supported platforms, prerequisites, and data/credential flow before acceptance.
- A passing unit/protocol test is not platform acceptance. A matrix cell passes only when its user-visible task is exercised on that platform with required prerequisites available and its result recorded.

## Out of Scope

- DSH daemon Host lifecycle and shared multi-client sessions.
- Migration or import of DSH home contents, credentials, sessions, or history.
- Forking pi or depending on DSH runtime components.
- SillyTavern character-card, worldbook, or chat import beyond the specifically scoped AI Response Configuration behavior.
- Silent startup downloads, upgrades, or unreviewed package installation.
- Claims of OS-level isolation based solely on a pi tool permission policy.
- External service credentials or authorization supplied by the project maintainer.
- Treating package listings, README claims, WSL2 results, skipped tests, or local offline mocks as proof of unsupported platform behavior.

## Further Notes

- The current capability and component documents remain the evidence sources for reference inventory and candidate provenance; they must be updated as implementation and platform evidence changes.
- Current component candidates are not selected or approved for installation. Candidate comparisons and unresolved license/contract questions remain explicit review work.
- Known DeepSeek speech gaps include arbitrary-media ffmpeg conversion, splitting audio longer than the documented request limit, and additional TTS encodings, plus complete Ogg Opus duration validation. The extension rejects non-loopback custom HTTP endpoints and requires HTTPS for remote endpoints; live endpoint and four-platform transport verification remain open.
- The retained PowerShell launcher has not been accepted on native Windows. Its tests being skipped where PowerShell is unavailable is not evidence of support.
- The user approved the acceptance seam, not every component, parity gap, platform claim, or future implementation ticket. Ticket granularity and blocker edges require a separate review before tickets are published.
