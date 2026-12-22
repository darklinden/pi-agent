# Replacement workstream map

Status: implementation-ready

## Decision gate

The maintainer approved `spec.md` and the 12-ticket vertical plan. Tickets are published with explicit blocker edges.

## Frontier

Start with 10 on macOS and Docker Linux, with 11 and 12 independently eligible. Ticket 09 delivered the reviewed GrsAI image generation/editing adapter and pi extension with mocked transport and synthetic fixtures on both current hosts, plus selection/provenance evidence; it has no downstream blocker dependents, so numeric order prefers 10. Ticket 08 delivered speech parity and security closure on both current hosts, including real macOS ffmpeg encoding/decoding and Node-only Linux offline evidence, unblocking 09–11. Ticket 07 delivered real OS trash destination/recovery, failure preservation and policy linkage on both current hosts. Ticket 06 delivered the permission hook, real pi print/RPC dispatch and failure closure on both current hosts. Tickets 01–03 delivered only the slices in the ledger. The maintainer deferred WSL2 (04) and native Windows (05) testing across all tickets. These two platforms remain not yet verified, not passed or exempted.

For 07–12, use the listed dependencies for the macOS/Linux phase. Record separate evidence for both current platforms and retain both deferred cells in each Answer. Phase resolution unblocks the next ticket, not final suite acceptance.

## Decisions-so-far

- **09 images resolved on macOS and Docker Linux offline slices:** reviewed all three published third-party candidates, rejected them on protocol/provider fit, and integrated a new repository-owned zero-dependency GrsAI adapter plus pi tools for generation/editing; strict model/parameter validation, inline or forwarded references, no-authorization artifact downloads, structural PNG/JPEG/GIF/WebP checks, explicit-format enforcement, exclusive mode-0600 publication, echoed-field redaction, cancellation/timeout and launcher opt-out are covered by the [image suite](../../test/image-generation.test.mjs). Independent Standards/Spec review found no standards violations or unrelated scope creep; its actionable findings were fixed and retested. macOS 24/24 passed; Docker Linux arm64 with Node v22.24.0 passed 23 and skipped the isolated zsh launcher case because that image lacks zsh. Multi-result publication is sequential, not transactional, and structural image checks are not a full decoder. Live GrsAI, WSL2 and native Windows are unverified; the PowerShell launcher is not wired, and images remain experimental. No third-party image package was installed. This selects 10 next; 11 and 12 remain independently eligible.
- **08 speech resolved on macOS and Docker Linux:** strict WAV/Ogg Opus validation, ordered long-recording splitting with fail-closed chunk failures/cancellation, content-routed ffmpeg normalization for other media, TTS MP3/M4A/FLAC/OGG/Opus conversion with encoder preflight, credential-free converter environment, sanitized endpoints/errors and isolated pi registration/opt-out; see [issue 08](issues/08-speech-parity.md) and the [speech suite](../../test/deepseek-speech.test.mjs). macOS 28/28 passed with prepared FFmpeg 9.1; Node-only Linux 24 passed and 4 prerequisite-dependent cases skipped, not passed. Speech remains marked experimental pending live and deferred-platform evidence. This unblocks 09, 10 and 11; numeric order selects 09 next.
- **07 OS trash resolved on macOS and Docker Linux:** real OS/XDG trash destinations with recovery round-trips, canonical rejection of `dsh-agent` executables/aliases/helpers, native macOS Foundation fallback, metadata-driven Linux recovery and source-preserving failure tests; see [issue 07](issues/07-os-trash.md) and the [os-trash suite](../../test/os-trash.test.mjs). This unblocks 08 and 12; numeric order selects 08 next.

## Blocker edges

| Ticket | Depends on | Next candidates after phase resolution |
|---|---|---|
| [06 policy](issues/06-permission-policy.md) | 03 | 07 |
| [07 trash](issues/07-os-trash.md) | 03, 06 | 08 and 12 |
| [08 speech](issues/08-speech-parity.md) | 02, 06, 07 | 09, 10, 11 |
| [09 images](issues/09-image-generation.md) | 08 | none |
| [10 applications](issues/10-app-integrations.md) | 08 | none |
| [11 services](issues/11-specialized-services.md) | 08 | none |
| [12 helpers](issues/12-maintenance-helpers.md) | 06, 07 | none |

Prefer numeric order among eligible tickets: 10 is next, while 11 and 12 can proceed independently. Do not add a dependency on 09–11. Use the [execution and evidence rules](README.md#run-one-ticket).

## Open coverage register

- **Installation and updates — unassigned, not delivered by 01.** Before final acceptance obtain approval for a follow-up slice. From a clean fixture demonstrate explicit prepare, repeat without changes, report-only check, explicit update, rejection of a bad checksum without replacing a working version, and partial failure reporting. Record source, pinned version and digest per platform. Prove startup makes no acquisition. Do not silently add scope to 06.
- **Reproducibility — 02/03/05.** Earlier launcher tests used worktree changes. Verify tracked launchers, mode configuration, dependencies, tests and extension mounting from a clean revision before counting them. Do not commit someone's pending changes to make a test pass. Earlier Linux dry-run used a stub and the launcher reported loading the checkout environment; it is not proof of isolated credentials, interactive pi, or a working provider.
- **Final review.** Reconcile every in-scope spec row with issue evidence, including the open items above and deferred platforms. Report missing evidence explicitly; a resolved ticket count is not a capability percentage.

Ticket 02's original offline slice was not accepted on its own; ticket 08 supplies the parity and security evidence on the current hosts. All tickets retain independent four-platform evidence requirements.

## Evidence ledger

| Item | State | Evidence |
|---|---|---|
| Formal specification | approved | `spec.md` |
| Component shortlist | research only | `component-selection.md` |
| Read-only diagnostic | resolved; macOS offline tests pass; other platforms unverified | issue 01 and repository tests |
| PowerShell launcher | experimental, native Windows unverified | issue 01 and `docs/windows-launcher.md` |
| DeepSeek speech tools | resolved on macOS and Docker Linux offline slices; macOS real ffmpeg conversions verified, Linux lacks ffmpeg/zsh so those cells are unverified; live service, WSL2 and native Windows unverified | [issue 08](issues/08-speech-parity.md), issue 02 and [speech suite](../../test/deepseek-speech.test.mjs) |
| GrsAI image generation/editing | resolved on macOS and Docker Linux offline slices; third-party candidates rejected and new zero-dependency adapter integrated for the zsh route; live service, WSL2 and native Windows unverified; Docker lacks zsh so isolated launcher cell skipped; PowerShell not wired | [issue 09](issues/09-image-generation.md), [image suite](../../test/image-generation.test.mjs) and [selection record](component-selection.md#image-capability-selection-record-ticket-09-2026-12-22) |
| zsh launcher contract | offline syntax and dry-run smoke pass on macOS and Linux; interactive pi runtime unverified | issue 03 and smoke test |
| WSL2 launcher | not yet verified; no WSL2 runtime on the current macOS host | issue 04 |
| PowerShell launcher logic | 5 tests pass on PowerShell 7/Linux; native Windows unverified | issue 05 and `test/windows-launcher.test.mjs` |
| Permission policy and fail-closed hook | resolved on macOS and Docker Linux; WSL2 and native Windows unverified; not OS isolation | issue 06, `test/permission-hook.test.mjs` and `test/permission-pi-dispatch.test.mjs` |
| Recoverable deletion / OS trash | resolved on macOS and Docker Linux; WSL2 Linux-file/mounted-volume and native Windows Recycle Bin unverified | [issue 07](issues/07-os-trash.md) and [os-trash suite](../../test/os-trash.test.mjs) |
| Full replacement | incomplete | every matrix row remains unverified or partial |

## Deferred acceptance

Resume 04 and 05 independently on their real hosts, then backfill the deferred evidence for 06–12. Docker Linux and PowerShell on Linux cannot close those cells.
