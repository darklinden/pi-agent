# Copy reference CLI helpers and retire legacy pi wrappers

Type: task
Status: resolved
Blocked by: 01
Exception: delivered and verified under direct user instruction on 2026-12-25; predecessor 01 remains ready-for-agent and is not treated as resolved.

## Outcome

The target CLI surface contains the copied reference helpers and no obsolete pi-only wrappers or guard shims.

## Scope

- Copy unchanged non-DSH reference scripts: `ai-bridge-with-log`, `ai-speed-test`, `ai-write`, `ccc`, `comment-remover`, `commit`, `deepseek-asr`, `deepseek-tts`, `gen-img-grsai`, `pull-all`, `push-all`, `trash`.
- Retire `pi-agent-apps`, `pi-agent-services`, `pi-agent-commit`, `pi-agent-sync`, `pi-agent-comment-remover`, `pi-agent-tavily`, `pi-agent-check.mjs` and their obsolete implementation slices; leave `pi-agent.ps1` as the existing experimental Windows path.
- Do not copy `wrong-cmd`, `wrong-cmd-subcmd` or `wrong-cmd.d/`. Copied scripts must not invoke DSH or depend on removed paths.
- Built/downloaded artifacts are delivered by ticket 04; this ticket may verify their use only through test doubles until then.

## Verification

Offline CLI help/smoke checks and a manifest assertion that retired entries absent. Report prerequisites for tools needing binaries/network rather than fabricating success.

## Answer

### Delivered slice and entry

`bin/` now contains the twelve unchanged reference helpers `ai-bridge-with-log`, `ai-speed-test`, `ai-write`, `ccc`, `comment-remover`, `commit`, `deepseek-asr`, `deepseek-tts`, `gen-img-grsai`, `pull-all`, `push-all` and `trash`. `bin/trash` was replaced by the reviewed reference blob; the former custom implementation is retired. The helpers are plain CLI entries, not pi extensions and not members of a home.

Retired to the real OS trash: `bin/pi-agent-apps`, `bin/pi-agent-services`, `bin/pi-agent-commit`, `bin/pi-agent-sync`, `bin/pi-agent-comment-remover`, `bin/pi-agent-tavily`, `bin/pi-agent-check.mjs`; their obsolete implementation slices in `assets/` (installation checker, maintenance helpers, legacy speech/GrsAI images, Blender/Unity/SillyTavern, purge/model-bridge/Photocraft and their declarations/license); their obsolete suites and speech fixture; and the retired product docs `docs/app-integrations.md`, `docs/installation-check.md`, `docs/maintenance-helpers.md` and `docs/specialized-services.md`. No `wrong-cmd`, `wrong-cmd-subcmd`, `wrong-cmd.d` or DSH executable was copied. `bin/pi-agent.ps1` was left untouched as the experimental Windows path and was not executed or modified; `docs/windows-launcher.md` was updated only to clarify that its optional legacy layers are not target features and that the entry remains unverified.

`test/reference-cli-tools.test.mjs` is the new offline acceptance seam. It checks the byte hash and executable mode of every copied script, asserts all retired entries/slices/docs are absent, statically checks that copied scripts invoke no DSH runtime or retired pi path, exercises safe help/delegation and `ccc`, syntax-checks the remote-history helpers, and moves a synthetic file through the copied OS-trash helper. The README and glossary now describe the copied CLI surface and visible prerequisites instead of the retired wrappers.

### Reference task and reviewed source/version/license

- Reference task: copy the non-DSH CLI helpers and retire the legacy pi wrappers (ADR-0010, ADR-0017; full-migration ticket 03).
- Source checkout: `../dsh-agent`, clean at HEAD `981f45bfeea037580a66aedcadcc2b8ec6646a6e`, dated 2026-12-23, commit `chore(third-party): bump 4 submodule pointers`. The checkout was read-only throughout.
- License: reference `LICENSE` is MIT, Copyright (c) 2026 darklinden.
- Exact copied SHA-256 values (also embedded as the test manifest):
  - `ai-bridge-with-log`: `13b1bff7a44723c4a3fa841d3181d3ab83d569f6a853c8a9e8cf19d675ad241f`
  - `ai-speed-test`: `fa5e8f7b90b05634dfcf743088c59df25e33d195b39c96f61a59604d24c6271e`
  - `ai-write`: `30b4a5689d0cf8baff6fcb890a0b2aa949a1a812e6afcea42ef810577c3bfff4`
  - `ccc`: `198cd066d76bd35a34dda73a8403392521140b5bf466a8f512e4de5fc408b21d`
  - `comment-remover`: `df446672e366ffd85360f3c3f5441873700035291e80e100e320c55c0ad10e58`
  - `commit`: `9534d4abc0ba1e3613f34f4d0b85d36bdc3fb65a15c97ab61f0f0adc67dde94a`
  - `deepseek-asr`: `7b1e7003e6289bedc793778935d0a2466d04d8f3850c4363ce40c73329bfd054`
  - `deepseek-tts`: `04e3850ef923cb8ab8240290025bbcad168b10fbce356a7a5e734e2ab8b52db2`
  - `gen-img-grsai`: `fffd9cc067437a7e67b8e75ee14109005f9dc2f785b80af0208bc5385ade7aa1`
  - `pull-all`: `03d4a022a34a80f92fa99d923ea44252fdec7eccdd284880a1702f355d110530`
  - `push-all`: `6abf2c00720191a321da0f690bb5a7a94d84a7e9aff20dde29ad458cf8321b82`
  - `trash`: `2acdd405711d34d7065e5bf8bae3689f0efda64056a23a918eafc5e64417bf18`

### Prerequisites and data sent

No live network call, model API call, Claude invocation or remote-history operation was made. Test data and credentials were synthetic only. The reference-CLI suite never executes a script from the real checkout: the checkout has a real `.env`, and two unchanged helpers source the repo-local `.env` before argument dispatch. Every execution used a fresh `tmp/reference-cli-tools-*` copy without `.env`, a clean allowlist environment (`HOME`/`TMPDIR` inside the fixture) and only the requested script.

- `ai-bridge-with-log`: zsh plus prepared sibling `bin/ai-bridge`; help/list is delegated to that artifact. Only a synthetic executable double was used; the real built artifact is ticket 04.
- `ai-speed-test`: zsh, `curl`, `jq`, endpoint/model/API-key configuration; a real run sends one streaming HTTP request. Only offline help was verified.
- `ai-write`: zsh, `curl`, `jq`, upstream URL/key/model (including unchanged `DSH_WRITE_*` compatibility overrides). A real default run sends prompt text and the bearer credential to the configured endpoint and writes prose/metadata. The reference prompt assets `assets/ai-write/` were not in this ticket's copy list and are absent here; use `DSH_WRITE_ASSETS` to a supplied trusted directory. Its unchanged default output is `<repo>/dsh-home/writings`, overridable with `DSH_WRITE_OUT`/`--out`; this is a compatibility data name, not DSH runtime invocation. Only offline help was verified. Optional `--engine ma` needs the ticket-04 `ma` artifact on `PATH`.
- `ccc`: zsh, `claude` on `PATH`, `CCC_BASE_URL`/`CCC_AUTH_TOKEN`/`CCC_MODEL`, then external client/network. It has no built-in help. Offline checks cover the missing-credential exit and synthetic argument/environment mapping through a `claude` double; the real client was unavailable and not invoked.
- `comment-remover`: Node built-ins; dry-run is the default and `--write` is explicit. Pre-write syntax checks may use installed node/python3/bash/zsh/ruby/php/perl/gofmt and skip absent ones. Only read-only help was exercised.
- `commit`: zsh, `git`, sibling `bin/ma` (ticket 04). Actual `--staged`/`--all` invocation delegates to `ma` and may create commits; only read-only help was exercised.
- `deepseek-asr`: Python 3, `DEEPSEEK_API_KEY`, `ffmpeg`/`ffprobe`, input media and network; a real run uploads audio and the bearer credential to DeepSeek. Only offline help was verified.
- `deepseek-tts`: Python 3, `DEEPSEEK_API_KEY`, `ffmpeg`/`ffprobe` plus the requested encoder for non-WAV, writable output and network; a real run sends text and the bearer credential to DeepSeek. Only offline help was verified.
- `gen-img-grsai`: Python 3 standard library, `GRSAI_API_KEY`, writable output and network; a real run sends the prompt/reference data and bearer credential to GrsAI and downloads results. Only offline help was verified.
- `pull-all`: zsh, git, clean worktree and remote/network credentials; ignores `--help` and performs real initialization/pulls. Only `zsh -n` syntax inspection was run; it was deliberately not executed.
- `push-all`: zsh, git, awk, remote/network credentials and a reachable `commit`/`ma` chain for dirty trees; ignores `--help`, can create commits and push. Only `zsh -n` syntax inspection was run; it was deliberately not executed.
- `trash`: `/bin/sh` plus platform OS-trash facilities. Offline help and one synthetic real move were verified; on macOS the unique entry was directly observed at `$HOME/.Trash/<unique synthetic name>` with its original payload after the source disappeared. The unchanged `DSH_TRASH_DELEGATING` name only prevents recursive delegation to the real trash backend.

Static audit found no DSH binary invocation or retired pi path in any copied blob. The only DSH-prefixed names are the compatibility/data names above in `ai-write` and `trash`'s recursion guard.

### Exact commands and fixture setup

1. Red run before copying/retiring: `node --test test/reference-cli-tools.test.mjs` observed missing copied tools and present retired entries.
2. Retirement used the then-existing OS-trash entry with explicit paths only; copied files were installed from `../dsh-agent/bin/<name>` with mode `0755`; no source checkout writes and no direct `rm`.
3. Final syntax check: `node --check test/reference-cli-tools.test.mjs` passed.
4. Reference CLI suite: `node --test test/reference-cli-tools.test.mjs` -> 17 passed, 0 failed, 0 skipped. Fixture cleanup and the trash smoke both execute the copied `bin/trash` inside the fixture; no copied script is executed from the checkout root.
5. Combined targeted tracked suites: `node --test test/home-mount.test.mjs test/permission-hook.test.mjs test/permission-pi-dispatch.test.mjs test/pinned-dependencies.test.mjs test/prepare-home.test.mjs test/reference-cli-tools.test.mjs` -> 83 passed, 0 failed, 0 skipped.
6. Smoke: `node test/smoke.mjs` -> `ALL PASS`.
7. Pinned rule engine: `cd third-party/pi-permission-rules && node --test` -> 41 passed, 0 failed, 0 skipped.
8. Retained experimental Windows suite: `node --test test/windows-launcher.test.mjs` -> 5 skipped, 0 passed, 0 failed, reason `pwsh unavailable; PowerShell execution not verified`.
9. `git diff --check` -> clean; `git status` confirmed no new `tmp/reference-cli-tools-*` fixture remnants. Pre-existing dirty `.env.example`, `.gitignore`, untracked `assets/permission-modes.json`, `bin/pi-agent.ps1` and `test/windows-launcher.test.mjs` were preserved untouched and excluded from this ticket's staging.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64; Node v26.15.0, zsh 5.9, Python 3.15.3, git 2.56.1. Copied-script manifest 12/12, reference suite 17/17 including direct observation of the synthetic entry in the host Trash, combined tracked suites 83/83, smoke `ALL PASS`, rule engine 41/41. This accepts the copied CLI surface, retirement manifest and listed offline checks only; live APIs, real remote history operations, actual `claude`, and PowerShell remain unverified. |
| Docker Linux | not yet verified | Docker CLI exists, but pinned `node:22-bookworm` image is absent locally and was not pulled; no Linux container suite was run. Not inferred from macOS evidence. |
| WSL2 | not yet verified | deferred. |
| Native Windows | not yet verified | deferred; retained PowerShell suite had 0 executed cases and 5 prerequisite skips because `pwsh` is unavailable. |

### Open gaps / approved exceptions and decision references

- Ticket 04 owns built/downloaded `ai-bridge`, `ma`, `magpie`, `photocraft-cli` and the `data` link. They were not fabricated. The double proves `ai-bridge-with-log` delegation only; `commit` actual behavior and `ai-write --engine ma` remain dependent on ticket 04. Ambient host binaries were deliberately not used as evidence.
- `ai-write` is unchanged reference code, so its prompt assets are not bundled here and its inherited output default is `dsh-home/writings`; real runs require supplied trusted assets via `DSH_WRITE_ASSETS` and optionally another output via `DSH_WRITE_OUT`/`--out`. Only help is verified for this helper.
- Live calls for `ai-speed-test`, `ai-write`, `deepseek-asr`, `deepseek-tts`, `gen-img-grsai` and `ccc`, plus real `pull-all`/`push-all`/`commit` operations, need operator credentials/tools/network or human-controlled history actions and were not run. Their help or unconfigured/syntax checks are not live acceptance.
- `bin/pi-agent.ps1` remains the pre-existing experimental Windows path; its legacy optional references are documented as retired, no change was made to the script, and no Windows acceptance is claimed.
- Ticket 01's issue record is still `ready-for-agent` although its artifacts were committed earlier; this ticket did not reconcile or reclassify it. Ticket 03 was implemented on the user's explicit instruction; ticket 04 still needs 01's bookkeeping reconciled before promotion.
- The approved specification's target list and this ticket both explicitly include `ccc`, while the old Out of Scope sentence still excluded CCC. That stale exclusion was removed from the specification; the copied `ccc` helper is unchanged and only its offline unconfigured/double cases are verified.
- The pre-existing unstaged `.env.example` additions `PIA_DEEPSEEK_SPEECH` and `PIA_GRSAI_IMAGES` are now dead switches for retired extensions: neither the target zsh launcher nor any copied CLI reads them. They were left untouched as pre-existing unrelated edits and should be cleaned up separately by their owner.

### Next eligible ticket and remaining blockers

Reconcile ticket 01's completion record with its committed artifacts. Then ticket 04 is the next numbered delivery candidate once its predecessor 01 is recorded resolved (02 is already resolved). Tickets 05-26 remain blocked on their listed predecessors, and no full-migration completion is claimed.

### Authorization and status exception

On 2026-12-25 the user directly instructed implementation of this ticket in this session. That direct instruction authorized delivering and verifying ticket 03 despite ticket 01's unreconciled issue record. The `Exception:` metadata and this record make the override explicit; they do not mark ticket 01 resolved, waive any requirement for ticket 04, or promote any later ticket. `Status: resolved` applies only to the delivered and verified ticket 03 slice recorded above.
