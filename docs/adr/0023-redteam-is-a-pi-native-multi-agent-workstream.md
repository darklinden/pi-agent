# 0023. Redteam is a full pi-native multi-agent workstream inside pi-jailbreak

- Status: accepted
- Date: 2026-12-24
- Relates to: [0019](0019-dsh-only-plugins-are-adapted-with-behavioral-parity.md), [0022](0022-purge-base-is-native-pi-with-explicit-enablement-and-owned-backups.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

The reference redteam preset is a complete multi-agent suite, not a small set of query tools: a commander and five execution roles, 64 `redteam_*` tools, role prompting, concurrency gates, session-bound targets inherited by children, a SQLite asset/evidence/score/report store and 23 bundled skills. It uses DSH's native `subagent` infrastructure. pi has no built-in subagent tool, but extensions can start child pi sessions through the SDK/RPC and can discover extension-provided skill paths. The maintainer confirmed the full redteam surface remains in migration scope.

## Decision

- Redteam stays in scope in full: the commander plus the `recon`, `assess`, `vuln-scan`, `exploit` and `internal` execution roles; the reference's 64 `redteam_*` tool names and semantics (including engagement/session binding, role prompts and reset, preflight, slots, asset/vulnerability/credential/WebShell/tunnel/PoC/evidence/attack-chain/score/report surfaces); at most three concurrent execution agents per target; leaf execution agents that cannot delegate further; a per-root-session target binding inherited by children; and the SQLite asset, evidence, scoring and reporting store.
- Implement the orchestration as a pi-owned capability using pi child sessions through its SDK/RPC. Do not add a third-party subagent runtime package. Child sessions share the owning home; every tool call remains subject to the built-in permission baseline, and built-in `bash`/`write`/`edit` actions run under pi-sandbox `workspace-write`. The sandbox does not OS-fence extension code itself, so custom `redteam_*` tools keep state mutations inside the owning home and use sandboxed pi tools for workspace shell/file actions. Commander and execution-role direct-call boundaries follow the reference.
- Store all redteam data inside `pi-home/pi-jailbreak`'s redteam store and state directories; never read or write global DSH paths. Preserve the upstream MIT LICENSE and dual-use DISCLOSURE in the tracked source and adapted code.
- The 23 bundled redteam skills are stored in the home's separate redteam skill directory and exposed only in redteam mode. Home personal skills rank ahead of bundled templates on same-name collisions; project/global external skills are hidden in redteam mode and bundled redteam skills are hidden outside it.
- Redteam is a distinct, large workstream split into multiple implementation tickets. Delivering only a subset is a capability slice and cannot be reported as complete purge parity.

## Consequences

The migration adds a substantial pi-native redteam runtime rather than a thin DSH bridge. Acceptance must cover role spawning and leaf limits, slot concurrency, target inheritance, store isolation, skill scoping and permission composition in addition to purge base behavior.
