# Replacement workstream map

Status: implementation-ready

## Decision gate

The maintainer approved `spec.md` and the 12-ticket vertical plan. Tickets are published with explicit blocker edges.

## Frontier

The implementation frontier is ticket `02-deepseek-speech-extension.md`; later tickets remain blocked by their listed predecessors.

After formal spec approval and ticket review, work proceeds in this order:

1. `01-read-only-diagnostics.md` — resolved; six offline tests pass on the current macOS host.
2. `02-deepseek-speech-extension.md` — next, unblocked by 01.
3. `03`–`12` — platform launch, policy/trash, parity, integrations and helpers, each blocked by explicit predecessors.

## Blocker edges

Ticket 02 must not be treated as accepted merely because its offline tests pass; it needs explicit security and platform evidence. All tickets retain independent four-platform evidence requirements.

## Evidence ledger

| Item | State | Evidence |
|---|---|---|
| Formal specification | approved | `spec.md` |
| Component shortlist | research only | `component-selection.md` |
| Read-only diagnostic | resolved; macOS offline tests pass; other platforms unverified | issue 01 and repository tests |
| PowerShell launcher | experimental, native Windows unverified | issue 01 and `docs/windows-launcher.md` |
| DeepSeek speech | experimental, offline protocol tests pass; live/platform behavior unverified | issue 02 and repository tests |
| Full replacement | incomplete | every matrix row remains unverified or partial |

## Next human action

Continue with ticket `02-deepseek-speech-extension.md`; do not claim full replacement until every matrix row is accepted or explicitly excepted.
