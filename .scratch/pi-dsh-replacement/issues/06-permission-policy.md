# Permission policy and fail-closed behavior

Type: task
Status: ready-for-agent
Blocked by: 03
Deferred testing: 04 (WSL2), 05 (native Windows); neither is waived.

## Scope

Verify deny, ask, unattended ask refusal, policy-load failure and the boundary between tool policy and OS isolation on all four platforms.

## Acceptance

Record one matrix state per platform with negative tests proving denied actions cannot proceed.
