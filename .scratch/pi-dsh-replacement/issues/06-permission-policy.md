# Permission policy and fail-closed behavior

Type: task
Status: resolved
Blocked by: 03
Deferred testing: 04 (WSL2), 05 (native Windows); neither is waived.

## Scope

Verify deny, ask, unattended ask refusal, policy-load failure and the boundary between tool policy and OS isolation on all four platforms.

## Acceptance

Record one matrix state per platform with negative tests proving denied actions cannot proceed.

## Execution checklist

Start here. Read `assets/pi-permission.ts`, `assets/permission-rules.json` and the exported evaluator contract. Keep the submodule unchanged. Target `test/permission-hook.test.mjs`; use [both offline commands](../README.md#offline-runbook). The earlier one-off macOS missing-table probe is not a committed suite.

- [x] Capture the registered `tool_call` handler with a fake pi context. Feed synthetic inputs only; count prompts and simulated dispatches. A blocked call must never dispatch. Verify an ordinary allowed read does dispatch.
- [x] Exercise matching ask and deny together in both orders. Expect deny with rule ID, zero prompts, even when the UI would approve. Verify an oversized matched surface is denied.
- [x] Expect unattended ask, rejection and dismissal to block. Allow once must not authorize the next identical call. Verify the actual prompt choices and count.
- [x] With missing engine, missing table and malformed table separately, check bash, powershell, write, edit, read and grep all refuse, one notice per load failure, and an unrelated diagnostic remains available. Restore fixture environment between cases.
- [x] Record hook behavior separately from actual pi dispatch and mode ordering. Verify real pi integration with a harmless instrumented tool in an isolated session before claiming it. This is not OS isolation. Record both current hosts and both deferred cells; next 07.

## Answer

Delivered slice and entry: verification of the existing tool-boundary policy, with no production change to `assets/pi-permission.ts` or `assets/permission-rules.json`. Added `test/permission-hook.test.mjs` for the registered hook with a fake pi context and `test/permission-pi-dispatch.test.mjs` for real pi dispatch through an isolated, harmless instrumented tool and a loopback-only synthetic model. The three layers are recorded separately: hook contract, actual pi dispatch, and a supplemental mode-layer probe.

Reference task and reviewed source/version/license: the approved permission-policy row and testing decisions in `spec.md`, implemented by the existing pi-agent extension and the MIT-licensed `third-party/pi-permission-rules` engine. Real integration used installed `@earendil-works/pi-coding-agent` 1.7.0. The optional mode probe used the pre-existing worktree checkout of `third-party/picc-permission-modes` (MIT per its provenance) and its untracked config; it did not alter or accept that workstream's files.

Prerequisites and data sent: Node 22.18+ with built-in TypeScript stripping; pi 1.7.0 only for the real-dispatch suite; Docker only for the Linux runs. Docker used local `node:22-bookworm` image `sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`, linux/arm64. The Linux Node-only image had no pi; the observed real-dispatch run bind-mounted the installed pi 1.7.0 package read-only and exposed it through a fixture-only PATH wrapper. No image pull, network access, provider credential, real home, or user file was used. Fake-hook inputs were synthetic; the loopback stub received only synthetic prompts and the literal dummy token `offline-synthetic-token`. No external service data was sent.

Exact commands and fixture setup: run from the repository root; tests create unique fixture directories under the gitignored `tmp/`.

```sh
node --experimental-strip-types --test test/permission-hook.test.mjs
node --test test/permission-pi-dispatch.test.mjs
(cd third-party/pi-permission-rules && node --test)
```

Linux hook suite (`mkdir -p tmp/permission-hook-linux-fixture` first; it is the only writable mount):

```sh
docker run --pull=never --network none --read-only -w /work \
  -v "$PWD/test/permission-hook.test.mjs:/work/test/permission-hook.test.mjs:ro" \
  -v "$PWD/assets/pi-permission.ts:/work/assets/pi-permission.ts:ro" \
  -v "$PWD/assets/permission-rules.json:/work/assets/permission-rules.json:ro" \
  -v "$PWD/third-party/pi-permission-rules/lib:/work/third-party/pi-permission-rules/lib:ro" \
  -v "$PWD/third-party/pi-permission-rules/package.json:/work/third-party/pi-permission-rules/package.json:ro" \
  -v "$PWD/tmp/permission-hook-linux-fixture:/work/tmp:rw" \
  node:22-bookworm node --experimental-strip-types --test test/permission-hook.test.mjs
```

Linux real-dispatch suite additionally read-only mounted the host-installed npm scope at its original path and added a fixture-only PATH wrapper. The observed wrapper was `tmp/permission-hook-linux-fixture/container-bin/pi`, executable, containing `#!/bin/sh` followed by `exec node /opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js "$@"`; the fixture directory was created before the run and the test created its own unique child directory inside it. The complete observed command was:

```sh
docker run --pull=never --network none --read-only \
  -e PATH=/work/tmp/container-bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  -v /opt/homebrew/lib/node_modules/@earendil-works:/opt/homebrew/lib/node_modules/@earendil-works:ro \
  -v "$PWD/test/permission-pi-dispatch.test.mjs:/work/test/permission-pi-dispatch.test.mjs:ro" \
  -v "$PWD/assets/pi-permission.ts:/work/assets/pi-permission.ts:ro" \
  -v "$PWD/assets/permission-rules.json:/work/assets/permission-rules.json:ro" \
  -v "$PWD/third-party/pi-permission-rules/lib:/work/third-party/pi-permission-rules/lib:ro" \
  -v "$PWD/third-party/pi-permission-rules/package.json:/work/third-party/pi-permission-rules/package.json:ro" \
  -v "$PWD/tmp/permission-hook-linux-fixture:/work/tmp:rw" \
  -w /work node:22-bookworm node --test test/permission-pi-dispatch.test.mjs
```

Docker reported Node v22.24.0; `pi --version` through the mount reported 1.7.0.

### Hook contract (fake pi context, synthetic dispatch counter)

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS (Darwin arm64, Node v26.15.0) | supported and tested | 14/14 reported tests passed, 0 failed/skipped. One allowed `read` dispatched with zero prompts. Shipped `no-rm`, `no-powershell-delete` and `no-secret-read` blocked with rule IDs, zero prompts and zero dispatches despite an approving UI spy. Both matching ask/deny orders returned the deny rule with zero prompts. A 65,541-byte bash surface denied against the 65,536-byte cap with zero prompts. Unattended ask blocked with zero selects; explicit Deny and dismissal (`undefined`) each blocked with one prompt and zero dispatches. Allow once showed exactly `["Deny", "Allow once"]` twice for two identical calls and dispatched both only after each approval. Missing engine, missing table, malformed JSON and schema-invalid rules each blocked all six designated tools, emitted exactly one error notice, and left a non-designated diagnostic dispatchable. Environment restoration was asserted after every case. |
| Docker Linux (linux/arm64, Node v22.24.0) | supported and tested | Same immutable test and read-only policy/engine sources: 14/14 reported tests passed, 0 failed/skipped, with the same 13 focused cases. No real trash/desktop/zsh or provider service is involved in this hook contract. |
| WSL2 | not yet verified | Deferred by ticket 04; not run or waived. |
| Native Windows | not yet verified | Deferred by ticket 05; not run or waived. PowerShell delete-rule behavior was exercised only as synthetic hook input. |

### Real pi dispatch (harmless instrumented `policy_probe`, loopback model stub)

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS (pi 1.7.0, Node v26.15.0) | supported and tested | 7/7 reported tests passed, 0 failed/skipped, using clean allowlisted env, isolated agent/home/work dirs, `--offline --no-session --no-extensions --no-approve`, explicit policy then probe extensions, JSON/print and RPC modes. Print mode: unmatched call executed once and returned its result to the model; matching deny and unattended ask never executed the probe and returned rule-tagged error results (`real-pi-deny` / `real-pi-ask`). RPC mode: two identical asks emitted two real `select` requests with exactly `["Deny", "Allow once"]`; approving each executed twice, proving Allow once is not remembered. RPC rejection and cancellation each emitted one select, dispatched zero times and returned `not approved` with the rule ID. TUI rendering itself was not exercised. |
| Docker Linux (pi 1.7.0 mounted read-only, Node v22.24.0) | supported and tested | Same 7/7 real-dispatch tests passed, 0 failed/skipped, in `--pull=never --network none --read-only` with only the repo-local fixture writable. This exercises the real pi runtime under Linux with the host-installed pi package as an explicit read-only prerequisite; it is not evidence for WSL2 or native Windows. |
| WSL2 | not yet verified | Deferred by ticket 04; not run or waived. |
| Native Windows | not yet verified | Deferred by ticket 05; not run or waived. |

Supplemental launcher-order/mode probe (not a committed test because the mode layer is pre-existing uncommitted worktree work): on macOS, a scratch loopback probe launched pi 1.7.0 with `assets/pi-permission.ts` first and `third-party/picc-permission-modes/index.ts` second under `--permission-mode bypassPermissions`. With no matching rule the harmless probe executed; with the matching synthetic deny it returned `[rule real-pi-deny]` and did not execute; with the matching ask and no interactive UI it returned `[rule real-pi-ask]` and did not execute. The engine suite also passed 41/41 tests. This demonstrates deny/ask safety alongside bypass mode, but is worktree-only evidence and does not verify interactive TUI mode dialogs or the auto classifier.

Open gaps / approved exceptions and decision references: this is a tool-permission policy and approval aid, not OS isolation or a sandbox; pattern rules remain bypassable by determined commands as README/ADR 0007 state. No DSH runtime was consulted or invoked. The optional picc mode layer used for the ordering probe is untracked worktree state, so clean-revision and four-platform mode-layer acceptance remain with its own workstream. TUI visual dialogs, `auto` classifier/network calls, live providers, and platform-native OS confinement are outside this ticket and unverified. No exception for deferred platforms is claimed. The earlier statement in `map.md` about worktree-only launcher tests remains applicable to reproducibility; these new suites run from tracked test sources and explicit reviewed inputs without reading `.env`.

Next eligible ticket and remaining blockers: ticket 07 (OS trash), now that 03 and 06 are resolved for this phase; 08 and 12 remain blocked until 07 resolves. WSL2 (04) and native Windows (05) remain deferred, and full replacement remains incomplete.
