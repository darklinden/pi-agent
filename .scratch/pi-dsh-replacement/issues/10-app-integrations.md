# Blender Unity and SillyTavern integrations

Type: research
Status: needs-info
Blocked by: 08

## Scope

Evaluate and integrate the selected Blender, Unity and SillyTavern vertical slices, keeping application prerequisites and preset semantics explicit.

## Acceptance

Record separate platform evidence and do not imply character-card/worldbook/chat import beyond the approved AI preset scope.

## Execution checklist

Work one row at a time. Use [candidate comparisons](../component-selection.md), then the corresponding reference launcher's documented workflow. Write down the exact input, visible outcome, required version and permissions before selecting each adapter. Limit edits to that integration, registration and tests.

- [ ] Blender: review extension and bridge licenses separately. Test missing app, disconnected bridge and successful action in a disposable scene. Verify the resulting scene change in Blender, not merely bridge connectivity. Target `node --test test/blender.test.mjs`.
- [ ] Unity: identify required editor tasks and supported versions. Do not assume a VRChat-only workflow is equivalent. Exercise one approved action per required task in a fixture project, invalid project and missing CLI/editor. Verify project result. Target `node --test test/unity.test.mjs`.
- [ ] SillyTavern: import synthetic AI Response Configuration. Compare active prompt ordering, temperature and token limit against reference semantics. Invalid presets must leave active settings unchanged. No unrelated imports. Target `node --test test/sillytavern.test.mjs`.

Run each suite on both current hosts using the [runbook](../README.md#offline-runbook). Record three separate results and distinguish mock protocol from installed-app execution. A missing app leaves that row unverified. Next: lowest eligible sibling.
