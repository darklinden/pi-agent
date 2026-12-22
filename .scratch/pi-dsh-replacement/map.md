# Replacement workstream map

Status: implementation-ready

## Decision gate

The maintainer approved `spec.md` and the 12-ticket vertical plan. Tickets are published with explicit blocker edges.

## Frontier

The next ticket is `04-wsl2-launcher.md`, which is waiting for a real WSL2 runtime; ticket 05 can be investigated independently but native Windows acceptance also requires a Windows host.

After formal spec approval and ticket review, work proceeds in this order:

1. `01-read-only-diagnostics.md` — resolved; six offline tests pass on the current macOS host.
2. `02-deepseek-speech-extension.md` — resolved for the implemented tool contract; four-platform parity remains in ticket 08.
3. `03-zsh-launcher-platforms.md` — resolved for offline macOS/Linux syntax and dry-run behavior; interactive pi runtime remains unverified.
4. `04-wsl2-launcher.md` — needs-info; a Linux container is not WSL2 evidence.
5. `05-native-windows-launcher.md` — PowerShell 7 logic tests pass in a Linux container; native Windows remains needs-info.
6. `06`–`12` — continue only where prerequisites are available; platform-dependent acceptance remains blocked by its target host.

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
| WSL2 launcher | not yet verified; no WSL2 runtime on the current macOS host | issue 04 |
| PowerShell launcher logic | 5 tests pass on PowerShell 7/Linux; native Windows unverified | issue 05 and `test/windows-launcher.test.mjs` |
| Full replacement | incomplete | every matrix row remains unverified or partial |

## Next human action

Obtain WSL2 and native Windows runners for tickets 04 and 05; Linux container evidence cannot close either target. Continue independent policy/offline work without claiming cross-platform completion.
