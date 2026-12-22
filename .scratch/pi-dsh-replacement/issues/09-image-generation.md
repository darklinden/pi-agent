# Image generation and editing

Type: research
Status: needs-info
Blocked by: 08

## Scope

Select and integrate a reviewed GrsAI-compatible image capability after source, license, dependency, model mapping, data flow and platform review.

## Acceptance

Verify generation/editing behavior and missing-service states independently on all four platforms.

## Execution checklist

Start with [image candidates](../component-selection.md) and the reference image CLI's documented options. Record model IDs, supported parameters, limits, input and result format before choosing a package. A different provider's image demo is not GrsAI evidence. If no candidate fits, document the gap and propose a minimal reviewed provider adapter before integration.

- [ ] Generation: synthetic prompt and model → inspect mocked request → validate a new image artifact. Reject unsupported model/size before sending. Preserve existing output.
- [ ] Editing: use a distinct synthetic source and instruction; verify input mapping, output and unchanged original. Check invalid input, service failure, and cancellation without a false success.
- [ ] Verify missing configuration only disables images, credentials stay out of logs, and the destination is trusted. Record authorization and data sent before any approved live test.
- [ ] Target `node --test test/image-generation.test.mjs` on both hosts per [runbook](../README.md#offline-runbook). Limit edits to the selected image integration, registration, fixtures and selection record. Record two results, then select the next eligible sibling.
