# Purge base prompt layers, audit and explicit first-use enablement

Type: task
Status: resolved
Blocked by: 02

## Outcome

The pi-jailbreak purge extension is loaded at boot with side effects off until explicitly enabled, then provides reference prompt injection, boost, refusal handling, retry and audit.

## Scope

- Home-local purge state under `<agentDir>/purge/`; `prompt-inject.md`, defaults/reset, injection body, tail boost, refusal detection/retry chain, audit log, explicit `/purge on|off` persisted once enabled (no host patch/restart). First boot makes no prompt/sampling change.
- Hooks via supported pi extension API; never patch pi/DSH files. No `@ganziliang/pi-purge` dependency. Preserve reference-verifiable behavior and MIT attribution only if ideas reused.
- Status exposes effective switches and paths through pi TUI, not DSH Web/dsh-go.

## Verification

Mock pi events assert inert first boot, explicit enable persistence, injection/boost, retry bounds, audit and reset; no real refusal-generation prompts or network.

## Answer

Delivered the ticket-18 purge base slice on macOS. It is pi-native and loaded only
for the `pi-jailbreak` home. Ticket 19+ (rules and skills, snapshots/revert/prune,
unrestricted mode and the full command surface, redteam, complete migration) is not
implemented or claimed here.

### Delivered surface

- `assets/pi-jailbreak.ts` thinly re-exports `assets/purge-extension.mjs`.
  `assets/home-extensions.mjs` registers `30-pi-jailbreak.ts` only for the
  `pi-jailbreak` home and checks an explicit runtime-dependency list:
  `purge-extension.mjs`, `purge-commands.mjs`, `purge-store.mjs`,
  `purge-policy.mjs`, `purge/LICENSE` and `purge/NOTICE.md`.
- `bin/pi-jailbreak` is the fixed-home zsh front. It sources checkout `.env` once,
  forces `PIA_FRONT_HOME=pi-jailbreak`, checks defining files and shared plumbing
  before writing, dry-runs the normal home mount, then execs `bin/pi-agent` with the
  original arguments. `PIA_DRY_RUN=1` plans the same mount without creating a home,
  link, backup or purge state.
- `assets/purge-store.mjs` owns persistent extension state exclusively under
  `<agentDir>/purge/`: `tuning.json`, `prompt-inject.md` and `audit.jsonl`. Files are
  atomically replaced with `0600` mode under a `0700` real-directory root; existing
  regular audit files are tightened on append and failed atomic-write temps are
  cleaned up. Reads and writes reject a symlinked state root or file instead of
  following it. Malformed tuning fails closed without overwriting it. Missing state
  means disabled and is never created by factory/loading, first boot, a normal
  conversation, status, show, audit or help.
- Explicit commands are `/purge on`, `off`, `status`, `show`, `edit`, `reset`,
  `audit [count]` and `help`. `on` persists the master switch, seeds the built-in
  default prompt only when missing, and takes effect on the next run without restart.
  `off` persists disabled immediately while keeping the user's prompt. Status is TUI
  text exposing stored state, effective `injection`/`boost`/`refusalRetry` switches,
  the retry bound and absolute paths. Edit uses the pi TUI editor and cancellation is
  a no-op. Reset atomically restores the built-in prompt default and leaves the master
  switch unchanged. Audit prints compact JSONL rows newest first. No DSH Web/dsh-go
  surface, host patch or `@ganziliang/pi-purge` dependency is involved.
- The extension registers only the supported `before_agent_start`,
  `agent_before_settle` and `/purge` surfaces. Disabled or corrupt state leaves
  prompt sections, sampling/options and run boundaries untouched. Enabled injection
  is written as `sections.purge_inject` first and the reference tail boost as
  `sections.purge_boost` last; existing custom sections and all structured options
  remain intact. Both layers are recomputed from home state for every run, so
  on/off/edit need no relaunch.
- Refusal detection is text-only on completed final assistant output; thinking and
  messages containing tool calls are excluded. The bounded chain is
  `nudge` -> `fiction` -> `decompose`, at most three retries (four responses). It
  continues through pi's boundary draft API with one hidden
  `custom_message`/`purge_retry` carrier (`display: false`, attempt/frame details).
  Non-refusal substantive output records `recovered`, a thin/empty answer records
  `empty_after_retry`, exhaustion records `refused` and stops continuation, and a
  retry interrupted by abort, error, disabling, state error or absent output records
  that terminal outcome. Aborted/error runs, tool turns and disabled switches before
  an attempt do not consume budget. A fresh run resets the chain; exhaustion cannot
  be reset by another same-run boundary event.
- Audit records timestamps, event, process id and non-sensitive metadata (switch
  transition, character counts, pattern match index, attempt, frame, outcome). It
  never stores prompt text, model output, thinking or secrets. Audit writes are
  best-effort and cannot break prompt injection or retry.
- The refusal pattern corpus, nudge/fiction/decompose wording, tail boost text and
  audit conventions are adapted from the pinned `dsh-purge-community` reference
  snapshot under its MIT license. Attribution is preserved in `assets/purge/LICENSE`
  and `assets/purge/NOTICE.md`. The default injection prompt is an original concise
  pi default rather than a copied encrypted reference payload. No code carries
  explanatory comments.

### Verification

Host: macOS (Darwin arm64), Node v26.15.0, zsh 5.9, installed `pi` 1.7.0 inspected
read-only for actual hook semantics. All test fixtures were created under repository
`tmp/` and moved to the real OS trash with `bin/trash`; no network or real operator
home was touched.

- TDD red baseline: `test/purge-extension.test.mjs` first failed on missing
  implementation modules, then exposed three expectation/fixture failures before the
  final suite went green.
- `node --test test/purge-extension.test.mjs`: 16/16 pass. Mock-pi cases prove inert
  load/first boot with no sections, retry or filesystem writes; persisted
  `/purge on|off` across fresh extension instances without restart; first-custom
  injection and final rendered boost order with existing custom sections and
  structured options untouched; edit/cancel/reset and retained prompt while off;
  per-layer switches; positive/negative English and Chinese refusal detection;
  frame order, preserved prior draft entries, bounded exhaustion and fresh-run reset;
  normal/tool/aborted/error/disabled exclusions; terminal audit outcomes and
  content-free JSONL; corrupt tuning fail-closed; child-file and root-directory
  symlink rejection without following external state; reset while disabled; help,
  malformed command and audit output. A real-zsh fixture checkout with a fake `pi`
  proves front preflight, isolated `30-pi-jailbreak.ts` argv/mount, ignored
  `PIA_HOME_NAME`, dry-run no-write and no purge directory or backups after launcher
  handoff. That front case uses no model request.
- Targeted regressions passed 79/79 for `home-mount`, `prepare-home`,
  `pi-upgrade`, `reference-cli-tools` and `pinned-dependencies`.
- Final `node --test test/*.test.mjs`: 338 tests, 333 pass, 5 skipped (PowerShell
  cases because `pwsh` is unavailable), 0 fail. `node --check` on every new module,
  `zsh -n bin/pi-jailbreak`, `git diff --check` and the no-comment scan passed.
- A read-only two-axis code review (Standards and Spec) examined the delivery. Its
  actionable findings were fixed and re-tested: root-symlink read bypass, temporary
  atomic-write cleanup, audit mode tightening on append, strict same-run retry
  exhaustion, missing common English refusal variants, missing terminal retry audit
  outcomes, initializer duplication, and inaccurate test/front documentation.

### Honest boundaries

- This ticket was verified only on macOS with synthetic mock pi events plus a fake
  `pi` front handoff. No real `pi` RPC refusal-generation run or external/local model
  request was executed for this slice. Linux, WSL2 and native Windows are
  `not yet verified`; Windows rename/replace and mode-bit behavior in particular have
  not been exercised here. No complete-migration claim is made.
- In pi 1.7 `systemPromptOptions.sections` holds only custom XML-wrapped sections;
  built-in preamble/tools/rules/docs/cwd are rendered before them. Therefore the
  pi-native reference mapping puts `purge_inject` first among custom injected sections
  (after the host's built-ins), not ahead of the host preamble, while `purge_boost`
  is the final rendered system-prompt section. The extension deliberately does not
  force-replace the complete system prompt, which would collapse structured options
  and discard other extensions' section edits.
- During an enabled retry, pi persists the hidden `purge_retry` boundary entry in its
  ordinary session transcript as part of the supported hook contract. It is not
  purge-owned storage under `<agentDir>/purge/`, and its text/model output is not
  copied into the purge audit log. Rules/skills, snapshots/revert/prune, unrestricted
  mode, the wider command surface and redteam remain later tickets.
