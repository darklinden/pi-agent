# 0008. Complete migration covers the reference launcher surface, not capability slices

- Status: accepted
- Date: 2026-12-24
- Relates to: [replacement-plan.md](../replacement-plan.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

The first workstream delivered twelve capability-slice tickets and marked them resolved. That record was scoped to conservative subsets and explicitly did not claim complete replacement. The maintainer's destination is complete migration of dsh-agent's user-visible surface with pi as the only agent runtime.

## Decision

Every reference `bin/dsh-*` launcher entry and every reference `dsh-home/<home>` capability set must have a pi-backed `bin/pi-*` equivalent with the same user-visible behavior. The reference `../dsh-agent` checkout is read-only; all changes land in pi-agent. Internal mechanisms may differ, but conservative capability slices do not count as complete migration.

WSL2 and native Windows testing remain deferred and are not counted as passed. CCC migration remains withdrawn. DSH daemon Host sharing and migration of DSH data, credentials, sessions or history remain out of scope. The `dsh-jailbreak` / purge capability is in scope in full; the existing safe backup-pruning slice is not complete parity.

## Consequences

The existing 01–12 workstream is historical evidence, not completion. A new spec and ticket set must cover the delta and accept each home's capability set separately.
