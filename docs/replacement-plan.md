# DSH capability replacement plan

## Status

The spec and twelve tickets are approved. Implement and verify on macOS and Docker Linux first. WSL2 and native Windows testing is deferred, not waived. Start at the [workstream entry](../.scratch/pi-dsh-replacement/README.md) and select work from the map, not the historical delivery sequence.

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

The presence diagnostic does not install dependencies. PowerShell on Linux is not Windows acceptance. The speech adapter rejects remote plaintext HTTP and redirects; the configured HTTPS service still receives audio or text and authorization. Ticket 08 owns remaining media and transport verification. Check the [ledger](../.scratch/pi-dsh-replacement/map.md) before relying on worktree-only files.

## Delivery sequence

1. Review and approve the baseline, candidate shortlist and per-platform acceptance rules.
2. Set up explicit preparation, report-only check and controlled update flows.
3. Validate the launcher, route, permission ordering/fail-closed behavior, trash and home lifecycle per platform.
4. Close or explicitly accept the DeepSeek speech integration's security and functional parity gaps.
5. Select image, model bridge, purge/community, Blender, Unity and SillyTavern integrations after provenance, license, dependency, platform and data-flow review.
6. Add remaining helpers and repository maintenance tasks while preserving human control of destructive and Git history operations.
7. Run offline tests and platform-hosted acceptance; external API tests require explicit credentials and approval.

## Handoff gate

Follow the current issue's `Blocked by` line. A phase result is not suite acceptance. Track installation and update gaps separately from presence reporting; see the open coverage register in the map.
