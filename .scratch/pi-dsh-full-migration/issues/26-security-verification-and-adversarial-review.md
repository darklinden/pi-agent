# Security verification and adversarial review of adapted plugins

Type: task
Status: resolved
Blocked by: 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24

## Outcome

Independent security evidence covers the shipped third-party baseline, copied/built/downloaded tools and pi-owned adapted plugin code at their trust boundaries, with all blocking findings resolved before completion.

## Scope

- Verify ticket 01 review records match exact shipped commits/versions/integrity hashes, dependency locks, lifecycle scripts and licenses. Review any lock/dependency change since the baseline and prove downloaded artifacts use pinned trusted digests with prior-artifact preservation on mismatch. `pi-upgrade` drift status is not security approval.
- Threat-model Blender, SillyTavern, purge/redteam and native MCP boundaries: untrusted presets/rules/archives/model arguments, script/Python/job paths, filesystem scope and symlink/race handling for home state/snapshots/prune, SQLite/report inputs, child-session target inheritance/concurrency and skills scope. Confirm built-in permission/plan/sandbox invariants cannot be altered or bypassed by purge modes, extension registration or copied tools.
- Review shipped extension code and dependencies for unexpected network/telemetry, credential/session reads or logs, filesystem access outside owning home, host patching, subprocess/native/dynamic-code behavior and auto-update/install. Explicit user capabilities remain documented rather than misrepresented as sandbox-confined.
- Add sentinel-secret and fake-network/driver checks on boot/help/preview/denied operations: no unexpected outbound traffic or secret disclosure. Use harmless adversarial fixtures at boundaries, never live targets or destructive commands. Record findings, impact, owner ticket and residual risk; unresolved blocking risk halts acceptance, accepted residual risk needs explicit maintainer record per ADR-0024.

## Verification

Tracked security assessment references exact source versions and reproducible tests/observations. Re-test fixes for every blocking finding in the owning ticket; scanner output alone is insufficient. Final report distinguishes verified behavior, unverified runtime cells and accepted residual risk; update ticket 25 only when gate passes.

## Verification evidence and remaining blockers (2026-12-26)

`docs/security/adapted-plugins.md` records exact input digests, repaired controls,
regression files and residual boundaries. Repaired findings include hardened
archive/skill loading, bounded preset macros, capability provenance, private
home preparation, redteam replay/rebinding, full prepared-runtime tree pinning,
transactional vision installation, reviewed-baseline gating before Rust builds,
montage write authorization/JSON-guard containment and guarded executor output
paths.

Follow-up adversarial fixes on 2026-12-26 make root rebinding and child
reservation one ledger transaction, cover post-switch vision rollback and
preserve staging on incomplete restoration, validate the prepared-runtime root
directory itself, and reject dirty reviewed source worktrees. Focused
regressions pass. Launcher-wide runtime digest enforcement was subsequently
completed through the ordinary launcher validation path.

Installed NumPy wheel metadata was inspected during this follow-up: its
compound `License-Expression` does not equal the single `BSD-3-Clause` summary
in the byte-pinned vision lock. This discrepancy is recorded in
`docs/security/adapted-plugins.md`, not normalized or misrepresented.

## Closure and accepted residual risk (2026-12-26)

All repaired findings have focused regressions and the final full suite passes
493 tests: 488 pass, 0 fail and 5 skipped for unavailable platform tooling.
The adapted security review is tracked and digest-pinned.

After the maintainer received the remaining licensing discrepancies, Blender
local caller-authentication limit, Blender arbitrary-execution/output boundary,
same-UID and plaintext-state limitations, and missing non-macOS evidence, the
maintainer explicitly instructed: "接受风险，允许升级". This is the explicit
maintainer acceptance required by ADR-0024 for the current reviewed baseline,
and authorization for a future reviewed upgrade of bundled third-party
components. No upgrade was performed merely to claim findings fixed, and no
pinned third-party byte was changed. The accepted impact, scope and review
triggers are recorded in `docs/security/adapted-plugins.md`.

This resolves ticket 26 for security verification and adversarial review of
the reviewed baseline. It does not claim the accepted risks are eliminated,
does not replace legal advice, and does not resolve the independent migration
coverage/platform gaps or other tickets. The fail-closed audit still reports
those gaps separately.

## Follow-up R7 risk acceptance addendum (2026-12-26)

The closure above is preserved as the record of what was accepted at that
time. Subsequently, the maintainer received the complete R7 description
covering both reference CLIs, and on 2026-12-26 explicitly instructed:
"R7 都接受" (accept all of R7). The authoritative record of this project risk
acceptance is the [R7 follow-up section in
`docs/security/adapted-plugins.md`](../../../docs/security/adapted-plugins.md#follow-up-maintainer-risk-acceptance-r7-2026-12-26).
It accepts all disclosed R7 residual risks for the current reviewed pins
`ai-bridge@0.1.0` and `ma@0.1.0` as project residual risk. R7 is no longer an
unaccepted release/use gate for these reviewed inputs.

This is risk acceptance only. It is not remediation, not elimination, not a
security certification or legal opinion, and not a license waiver or
authorization for external redistribution or use outside this project. It
does not waive undisclosed telemetry or exfiltration or future drift; any
changed commit, version, lockfile, dependency, artifact or pin requires fresh
review under ADR-0024. It changes no pin, runtime or platform result, ticket
scope or migration completion claim. Ticket 26 remains resolved as recorded
above.
