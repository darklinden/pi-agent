# Purge model bridge Photocraft and CCC

Type: research
Status: needs-info
Blocked by: 08

## Scope

Establish exact contracts and provenance for purge/community, model bridge, Photocraft and CCC; prefer suitable alternatives before adapting darklinden-owned sources.

## Acceptance

Each capability must have its own prerequisite, data-flow and four-platform evidence record before acceptance.

## Execution checklist

First record the reference entry, input, output, error behavior and prerequisites for each row in the [selection record](../component-selection.md). Unknown semantics are a research question, not permission to invent a service. Edit only the selected adapter, its registration, tests and associated documentation.

- [ ] Purge/community: establish the supported safe task and confirmation boundary. Demonstrate with synthetic data, including cancellation and preservation of unrelated state. Target `node --test test/purge.test.mjs`.
- [ ] Model bridge: compare pi-native routing with the documented local bridge, context window and logged mode. Use a loopback fixture, verify route, shutdown, occupied port and secret-free logs. Target `node --test test/model-bridge.test.mjs`.
- [ ] Photocraft: identify the actual automation entry, supported operations and authorization. Demonstrate a fixture request and expected artifact, missing client and denied authorization. Target `node --test test/photocraft.test.mjs`.
- [ ] CCC: establish the CLI versus agent role and endpoint/model mapping. Verify fixture response, wrong model, missing configuration and isolated failure. Target `node --test test/ccc.test.mjs`.

Use the [runbook](../README.md#offline-runbook) on both current hosts. Record four results. A contract analysis alone does not deliver an integration. Select the next eligible sibling.
