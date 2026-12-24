# Copy reference CLI helpers and retire legacy pi wrappers

Type: task
Status: needs-info
Blocked by: 01

## Outcome

The target CLI surface contains the copied reference helpers and no obsolete pi-only wrappers or guard shims.

## Scope

- Copy unchanged non-DSH reference scripts: `ai-bridge-with-log`, `ai-speed-test`, `ai-write`, `ccc`, `comment-remover`, `commit`, `deepseek-asr`, `deepseek-tts`, `gen-img-grsai`, `pull-all`, `push-all`, `trash`.
- Retire `pi-agent-apps`, `pi-agent-services`, `pi-agent-commit`, `pi-agent-sync`, `pi-agent-comment-remover`, `pi-agent-tavily`, `pi-agent-check.mjs` and their obsolete implementation slices; leave `pi-agent.ps1` as the existing experimental Windows path.
- Do not copy `wrong-cmd`, `wrong-cmd-subcmd` or `wrong-cmd.d/`. Copied scripts must not invoke DSH or depend on removed paths.
- Built/downloaded artifacts are delivered by ticket 04; this ticket may verify their use only through test doubles until then.

## Verification

Offline CLI help/smoke checks and a manifest assertion that retired entries absent. Report prerequisites for tools needing binaries/network rather than fabricating success.
