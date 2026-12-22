# DSH capability replacement plan

## Status

This is an active planning effort, not a completion claim. The launcher and permission layer are the existing pi-agent foundation. The broader replacement scope and platform matrix are being recorded and reviewed before further implementation work. The workstream entry point is `.scratch/pi-dsh-replacement/README.md`; read it before selecting an issue.

## Agreed boundaries

- pi is the only agent runtime; do not depend on or fork DSH.
- Do not migrate DSH homes, credentials, sessions or history.
- Do not reproduce DSH daemon Host sharing or multi-client semantics.
- Preserve integrated task capability, not identical command names or UI.
- Cover stable user-facing tools, app workflows, helpers and safety behavior documented by the reference, except the explicitly excluded daemon and data migration behavior.
- For darklinden-owned non-fork components, migration/adaptation may be considered. For forks and third-party components, seek suitable official or third-party equivalents first; migrate/adapt the original only when no suitable equivalent exists.
- Use user-configured external services and credentials. Missing configuration affects only the dependent capability and is reported as unconfigured.
- Obtain third-party binaries only during explicit preparation/update operations, with reviewed versions and integrity checks. Startup must not silently download or update them.
- Accept macOS, Linux, WSL2 and native Windows separately. Native Windows requires a native entry and cannot be accepted through WSL2 evidence.
- Do not claim complete replacement while any in-scope capability/platform pair is unverified, unless the user approves that exception.

## Review material

- [Capability baseline and platform matrix](../.scratch/pi-dsh-replacement/spec.md)
- [Component shortlist, provenance and selection gates](../.scratch/pi-dsh-replacement/component-selection.md)
- [Experimental read-only diagnostic and PowerShell entry issue](../.scratch/pi-dsh-replacement/issues/01-read-only-diagnostics.md)
- [Experimental DeepSeek speech issue and known parity gaps](../.scratch/pi-dsh-replacement/issues/02-deepseek-speech-extension.md)

The `.scratch` documents are the detailed, editable working spec. Candidate listings are research leads only; no listed package is approved for installation by appearing in the shortlist.

## Current experimental worktree additions

The working tree currently retains, at the user's request, a Node presence diagnostic, a PowerShell launcher, and a DeepSeek speech extension. They are not yet accepted as finished product capabilities. The PowerShell tests are skipped when `pwsh` is absent; native Windows runtime behavior is unverified. Speech parity gaps include arbitrary media transcoding, long-audio splitting, extra TTS encodings and complete Ogg Opus validation. The speech extension sends its configured API key to the configured base URL; non-loopback HTTP would expose it in plaintext and remains an outstanding security review item.

## Delivery sequence

1. Review and approve the baseline, candidate shortlist and per-platform acceptance rules.
2. Set up explicit preparation, report-only check and controlled update flows.
3. Validate the launcher, route, permission ordering/fail-closed behavior, trash and home lifecycle per platform.
4. Close or explicitly accept the DeepSeek speech integration's security and functional parity gaps.
5. Select image, model bridge, purge/community, Blender, Unity and SillyTavern integrations after provenance, license, dependency, platform and data-flow review.
6. Add remaining helpers and repository maintenance tasks while preserving human control of destructive and Git history operations.
7. Run offline tests and platform-hosted acceptance; external API tests require explicit credentials and approval.

## Handoff gate

The capability baseline is not the formal implementation spec. Before implementation, approve the capability × platform acceptance seam, publish the formal spec with user stories and testing decisions, then split it into vertical issues with explicit blockers. The issue map records the current closed frontier while that gate is open.
