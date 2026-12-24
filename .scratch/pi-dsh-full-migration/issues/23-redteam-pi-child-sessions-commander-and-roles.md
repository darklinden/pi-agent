# Redteam commander and leaf roles on pi child sessions

Type: task
Status: needs-info
Blocked by: 18, 22

## Outcome

The redteam commander dispatches the five reference execution roles as pi-native child sessions with role prompts, target inheritance and bounded concurrency.

## Scope

- Implement pi-owned child-session driver through SDK/RPC, no third-party subagent runtime. Roles recon/assess/vuln-scan/exploit/internal, resettable role prompts, commander direct-call boundaries.
- Max 3 concurrent execution slots per target; children leaf/no further delegation; root target-binding inherited; slot release on completion/abort/error; child home same, permission hook active and built-in workspace actions sandboxed. Extension code itself not OS-fenced; stay in home state/use sandboxed tools.
- Implement remaining process/orchestration `redteam_*` tools from coverage manifest, including preflight, slots, role prompt, delegation/query outputs, with fake driver boundary for tests.

## Verification

Injected fake child driver asserts role selection/prompt reset, max concurrency, leaf enforcement, target binding inheritance, cancellation cleanup and permission hook visibility. Real child smoke only synthetic/no network.
