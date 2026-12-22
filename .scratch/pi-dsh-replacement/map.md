# Replacement workstream map

Status: implementation-ready

## Decision gate

The maintainer approved `spec.md` and the 12-ticket vertical plan. Tickets are published with explicit blocker edges.

## Frontier

The implementation frontier is ticket `04-wsl2-launcher.md`; later tickets remain blocked by their listed predecessors.

After formal spec approval and ticket review, work proceeds in this order:

1. `01-read-only-diagnostics.md` — resolved; six offline tests pass on the current macOS host.
2. `02-deepseek-speech-extension.md` — resolved for the implemented tool contract; four-platform parity remains in ticket 08.
3. `03-zsh-launcher-platforms.md` — resolved for offline macOS/Linux syntax and dry-run behavior; interactive pi runtime remains unverified.
4. `04-wsl2-launcher.md` — next, unblocked by 01.
5. `05`–`12` — platform launch, policy/trash, parity, integrations and helpers, each blocked by explicit predecessors.

## Blocker edges

Ticket 02 must not be treated as accepted merely because its offline tests pass; it needs explicit security and platform evidence. All tickets retain independent four-platform evidence requirements.

## Evidence ledger

| Item | State | Evidence |
|---|---|---|
| Formal specification | approved | `spec.md` |
| Component shortlist | research only | `component-selection.md` |
| Read-only diagnostic | resolved; macOS offline tests pass; other platforms unverified | issue 01 and repository tests |
| PowerShell launcher | experimental, native Windows unverified | issue 01 and `docs/windows-launcher.md` |
| DeepSeek speech tool contract | resolved on current macOS host with offline tests; live service and other platforms unverified; remaining parity is ticket 08 | issue 02, issue 08 and repository tests |
| zsh launcher contract | offline syntax and dry-run smoke pass on macOS and Linux; interactive pi runtime unverified | issue 03 and smoke test |
| Full replacement | incomplete | every matrix row remains unverified or partial |

## Next human action

Continue with ticket `04-wsl2-launcher.md`; do not claim full replacement until every matrix row is accepted or explicitly excepted.
