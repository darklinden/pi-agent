# Blender session lifecycle, ownership and transactions

Type: task
Status: needs-info
Blocked by: 08

## Outcome

Model-facing `blender_session` provides reference session discovery, ownership, grant/revoke/pause, presence and transaction snapshot/mark/rollback semantics.

## Scope

- Implement actions list/status/doctor/attach/claim/release/revoke/grant/pause/presence and session ownership checks against Gateway records in the home.
- Implement single-writer home lock/queue semantics and `txn` snapshot, mark, rollback behavior across the reference supported ops with scope restrictions and audit output.
- Preserve config-controlled write scope and stale/disconnected session behavior; never attach to or modify a user GUI without explicit proper ownership.

## Verification

Fake Gateway sessions/transactions exercise all actions, lock contention, revoked grants, pause/resume, snapshot rollback and error states. Real GUI only if available.
