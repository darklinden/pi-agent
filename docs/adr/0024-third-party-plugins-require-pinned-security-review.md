# 0024. Third-party plugins are accepted only after pinned security review

- Status: accepted
- Date: 2026-12-24
- Relates to: [0011](0011-pi-upgrade-is-the-explicit-update-entry.md), [0012](0012-dsh-only-plugin-sources-are-tracked-for-adaptation.md), [0015](0015-third-party-pi-extensions-are-pinned-submodules.md), [0019](0019-dsh-only-plugins-are-adapted-with-behavioral-parity.md), [0023](0023-redteam-is-a-pi-native-multi-agent-workstream.md)

## Context

pi loads an extension into the agent process with the user's privileges. pi-permission observes tool calls and pi-sandbox OS-fences built-in `bash`/`write`/`edit`; neither confines extension code, its dependencies or package lifecycle scripts. A pinned commit, lockfile, license and tests establish reproducibility and provenance, not trust. Adapted DSH plugins are pi-owned code, but their new tool, prompt, archive, snapshot and process boundaries still need security review. The reference DSH checkout is read-only source material and is never installed, loaded or executed as part of the product.

## Decision

- No third-party source, package, lifecycle script or binary is accepted into the runtime baseline merely because it is pinned, popular or passing functional tests. Review occurs before first mount and whenever a new commit, version, lockfile or resolved transitive dependency is proposed for acceptance.
- The durable tracked record identifies the exact reviewed commits/versions and integrity hashes, resolved dependency tree, license/notices, review date and findings. Review covers actual source plus install and runtime behavior: filesystem and network access, process spawning, native code, dynamic code loading, environment/credential/session access, telemetry, updates, and extension hooks/tools that affect permissions or loading. Pinning does not whitelist an install script.
- Only capabilities required for the documented feature are accepted. Undisclosed telemetry, credential/session exfiltration, unreviewed downloads or updates and unexplained access outside the owning home are blocking findings. An unavoidable risk must be recorded with impact and explicit maintainer acceptance before release; scanners and tests supplement source review and never replace it.
- Downloaded artifacts use pinned expected checksums or signatures from trusted release metadata; mismatch leaves prior binaries in place. `ai-bridge` and `ma` build from pinned tracked source. `pi-upgrade` may fast-forward submodules as already specified, but it reports drift between the checked-out reviewed baseline and current commits/lockfiles; only reviewed revisions count as security-accepted runtime.
- Adapted DSH plugins are reviewed as new pi code at their trust boundaries, not trusted because the reference was available. Intentional capabilities such as explicit persistent Blender Python, opt-in redteam actions or user-authored prompt/rule content remain documented, explicit-use features under pi's permission baseline; they are not described as confined extension code.
- Unresolved blocking findings stop acceptance and are fixed in the owning ticket or addressed by an explicit ADR exception. Rollback or unmount uses reviewed prior pins; remediation never auto-downloads at startup or patches the pi host.

## Consequences

Startup remains offline and launch behavior is unchanged. Each accepted third-party upgrade adds a focused security review and diff review cost. Tracked review records and the current pinned baseline are auditable; missing or stale review is reported as unverified, not silently passed. The current third-party sources have not yet passed this gate: ticket 01 performs the pre-mount review and ticket 26 performs cross-cutting security verification before completion.
