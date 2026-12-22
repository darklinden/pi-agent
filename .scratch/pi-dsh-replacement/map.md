# Replacement workstream map

Status: implementation-ready

## Decision gate

The maintainer approved `spec.md` and the 12-ticket vertical plan. Tickets are published with explicit blocker edges.

## Frontier

Start with 06 on macOS and Docker Linux. Tickets 01–03 delivered only the slices in the ledger. The maintainer deferred WSL2 (04) and native Windows (05) testing across all tickets. These two platforms remain not yet verified, not passed or exempted.

For 06–12, use the listed dependencies for the macOS/Linux phase. Record separate evidence for both current platforms and retain both deferred cells in each Answer. Phase resolution unblocks the next ticket, not final suite acceptance.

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

## Deferred acceptance

Resume 04 and 05 independently on their real hosts, then backfill the deferred evidence for 06–12. Docker Linux and PowerShell on Linux cannot close those cells.
