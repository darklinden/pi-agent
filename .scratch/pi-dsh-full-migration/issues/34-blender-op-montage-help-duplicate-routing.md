# Blender op montage help duplicate-name routing

Type: task
Status: needs-info
Blocked by: 16

## Outcome

The montage family help is reachable through one unambiguous, documented invocation and returns the actual `render.montage` help response, without changing contract help behavior.

## Scope

- Resolve the authoritative catalog's duplicate plain `help` entry: both contract and montage `help` carry the `ext-contract` route to `workflow.contract`, so plain `help` and even `getOp("montage:help")` currently resolve to contract help.
- Add a host routing/selection contract only if it can preserve the authoritative catalog semantics and distinguish the two families. Do not fabricate montage help by relabeling the contract response.
- Gateway currently does not route `t16-help-montage` to the real captured `render.montage.help` receipt. That raw response is excluded evidence, not a delivered fixture; the delivered operation count excludes this entry.

## Verification

An end-to-end Gateway/tool receipt for the chosen unambiguous montage-help invocation matches the real `render.montage` help response and plain contract `help` remains unchanged; unknown or ambiguous invocations return structured errors. This one operation remains pending and unclaimed.
