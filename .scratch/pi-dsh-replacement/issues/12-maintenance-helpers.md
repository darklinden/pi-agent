# Commit sync comment-remover and Tavily helpers

Type: task
Status: resolved
Blocked by: 06, 07

## Scope

Verify commit assistance, repository synchronization, comment-remover and optional Tavily MCP while preserving human control of Git history and destructive actions.

## Acceptance

Record dry-run/write/check behavior, safe failure handling, machine-directive preservation and optional-service states across all platforms.

## Execution checklist

Use the reference helpers' help/contract only; never run them against the working repository. Keep changes in helper entries, relevant config adapters and fixtures. Use the [offline runbook](../README.md#offline-runbook) for each suite on macOS and Docker Linux.

- [x] Commit helper: demonstrate staged-only preview, empty index and unrelated unstaged changes. Confirm Conventional Commits formatting. Preview must leave HEAD and index untouched. Target `node --test test/commit-helper.test.mjs`.
- [x] Sync: in a synthetic repository graph check superproject/submodule consistency, dirty child, mismatched pointer and remote failure. Verify proposed order and safe stop. Do not change real history, push or bypass Git policy. Target `node --test test/repo-sync.test.mjs`.
- [x] Comment remover: distinguish preview, explicit write and check exit status on supported fixture languages. Preserve strings, directives, licenses and vendor trees; second pass must be idempotent. Target `node --test test/comment-remover.test.mjs`.
- [x] Tavily: start with the existing home generator. Verify optional server configuration, unrelated entries, header variable references, missing key, explicit off and mock search response. Live search requires authorization. Target `node --test test/tavily.test.mjs`.

Record four results independently. Return to the [open coverage register](../map.md#open-coverage-register); finishing 12 does not close other siblings or the final matrix.

## Answer

Ticket 12 is resolved only for the delivered macOS and Docker Linux slices below. The four results are independent repository-owned Node entries; none changes the shared launcher, installs a third-party package, invokes a DSH runtime, pushes, or makes a live external search call. Full contracts, provenance caveats and limitations are in [the maintenance helper contract](../../../docs/maintenance-helpers.md).

**Reference task and reviewed source/version/license (all four).** The behavior reference is `darklinden/dsh-agent` at commit `de2ad34b402a2c0a2290fb5f326573ecbe273040`, MIT. Only its README/help contract was used; its helpers were never run against this repository and no reference code or runtime was installed, imported or copied. These are independently authored conservative helpers, not full reference parity claims. The existing root `AGENTS.md` description of the main zsh launcher is preserved: the new portable Node entries are optional maintenance commands and do not replace it.

**Shared exact commands and fixture setup.** All repositories, homes, source trees, JSON/SSE mock servers and synthetic sentinel credentials are created beneath ignored repository `tmp/` and moved to real OS trash by the owning test suite. No real home, repository history, network service or live credential is used.

```sh
node --check assets/commit-helper.mjs
node --check assets/repo-sync.mjs
node --check assets/comment-remover.mjs
node --check assets/tavily.mjs
node --test test/commit-helper.test.mjs test/repo-sync.test.mjs test/comment-remover.test.mjs test/tavily.test.mjs
node --test test/*.test.mjs
```

macOS Node v26.15.0: focused **32 passed, 0 failed, 0 skipped** (5+8+10+9); repository test-file run **173 passed, 6 skipped, 0 failed** (179 total). The six skips are existing unavailable `pwsh` and the Linux-XDG case on macOS. A bare `node --test` also auto-discovers unrelated ignored scratch and vendored Vitest TypeScript under `tmp/` and `third-party/` (341 total, 295 passed, 38 unrelated failures, 8 skipped), so it is not the repository acceptance command. Details and actual output scope are recorded in the contract.

Docker Linux exact command actually run (Docker 29.8.2, arm64, local pinned `node:22-bookworm` ID `sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`, Node v22.24.0):

```sh
SCRATCH="$PWD/tmp/ticket12-docker-final"
test ! -e "$SCRATCH"
mkdir -p "$SCRATCH"
docker run --pull=never --network none --read-only --user 501:20 -w /work \
  -e HOME=/work/tmp/home -e XDG_DATA_HOME=/work/tmp/xdg-data -e XDG_CACHE_HOME=/work/tmp/xdg-cache -e TMPDIR=/work/tmp \
  -v "$SCRATCH:/work/tmp" \
  -v "$PWD/test/commit-helper.test.mjs:/work/test/commit-helper.test.mjs:ro" \
  -v "$PWD/test/repo-sync.test.mjs:/work/test/repo-sync.test.mjs:ro" \
  -v "$PWD/test/comment-remover.test.mjs:/work/test/comment-remover.test.mjs:ro" \
  -v "$PWD/test/tavily.test.mjs:/work/test/tavily.test.mjs:ro" \
  -v "$PWD/bin/pi-agent-commit:/work/bin/pi-agent-commit:ro" \
  -v "$PWD/bin/pi-agent-sync:/work/bin/pi-agent-sync:ro" \
  -v "$PWD/bin/pi-agent-comment-remover:/work/bin/pi-agent-comment-remover:ro" \
  -v "$PWD/bin/pi-agent-tavily:/work/bin/pi-agent-tavily:ro" \
  -v "$PWD/bin/trash:/work/bin/trash:ro" \
  -v "$PWD/assets/commit-helper.mjs:/work/assets/commit-helper.mjs:ro" \
  -v "$PWD/assets/repo-sync.mjs:/work/assets/repo-sync.mjs:ro" \
  -v "$PWD/assets/comment-remover.mjs:/work/assets/comment-remover.mjs:ro" \
  -v "$PWD/assets/tavily.mjs:/work/assets/tavily.mjs:ro" \
  -v "$PWD/assets/prepare-home.mjs:/work/assets/prepare-home.mjs:ro" \
  sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63 \
  node --test test/commit-helper.test.mjs test/repo-sync.test.mjs test/comment-remover.test.mjs test/tavily.test.mjs
```

Docker result: **32 passed, 0 failed, 0 skipped**. git 2.39.5, Python 3.11.2, bash 5.2.15, Perl and `gio` were present; Ruby, PHP, `gofmt` and zsh were unavailable, so those pre-write checkers reported skipped/unverified rather than passed. The scratch was then moved to the real OS trash with `./bin/trash "$SCRATCH"`; no ticket fixture directories remained.

### Result 1 — staged Conventional Commit helper

**Delivered slice and entry.** `bin/pi-agent-commit` → `assets/commit-helper.mjs`, tested by `test/commit-helper.test.mjs` (5 cases). Preview is default and reads only the staged index, prints an automatic Conventional Commit draft and the staged paths, and changes nothing. Only explicit `--commit`/`--write` invokes normal `git commit -m`; no staging, amend, push or history rewrite. `-m/--message` is validated; empty index/invalid message fail. Automatic types are a documented subset; normal Git policy/hooks and a raw failing `git commit` exit code are respected. This is a repository-owned draft/commit boundary rather than an external package selection.

**Prerequisites and data sent.** Node 22+ and local git with an existing index; no network or credentials. Only index entries are read and the explicitly requested commit message is passed to git. Unstaged and untracked edits are outside preview/commit input and preserved.

**Exact command and fixture.** `node --test test/commit-helper.test.mjs`. Each case builds a synthetic temporary Git repository with synthetic author identity. Cases cover staged-only preview with unstaged edits, empty index, explicit commit keeping unstaged edits, read-only preview command trace plus blocking Git guard/policy, and help.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | 5/5 focused cases; local real git 2.56.1. |
| Docker Linux | supported and tested | 5/5 focused cases offline/read-only; local synthetic git 2.39.5. |
| WSL2 | not yet verified | deferred by maintainer; no WSL2 runtime. |
| Native Windows | not yet verified | deferred by maintainer; no native Git/Node runtime evidence. |

**Open gaps / decisions.** Drafting is intentionally heuristic by staged path/status, not semantic analysis; it only promises the documented automatic type subset. A failing `git commit` propagates its raw nonzero status, while generic help groups Git failures as 1 and usage as 2. Portable Node entry decision and review acceptance are in the [selection record](../component-selection.md#maintenance-helper-selection-record-ticket-12-2026-12-22).

### Result 2 — conservative submodule-aware sync

**Delivered slice and entry.** `bin/pi-agent-sync` → `assets/repo-sync.mjs`, tested by `test/repo-sync.test.mjs` (8 cases). Default preview inspects the superproject and gitlink/submodule worktrees without fetch or movement, then prints node state and fetch/child-before-parent order. Explicit `--apply` fetches children first then parent, validates child targets against parent target gitlinks and fast-forward ancestry, then fast-forwards children before parent using normal `git merge --ff-only`. Dirty trees, missing/detached/upstream issues, child/index mismatch, staged pointer changes, divergence, fetch failures, a configured submodule branch different from the checked-out branch, and unsupported `branch = .` stop safely. Human and `--json` reports are explicit; after a fast-forward failure the worktrees are re-inspected so top-level heads/states agree with the actual child move. Never commits, pushes, stashes, resets, rebases or force-updates.

**Prerequisites and data sent.** Node 22+ and local git; uses only synthetic/disposable local bare remotes and clones in tests, no network or credentials. Apply intentionally updates local remote-tracking refs via fetch and local branches via fast-forward, inheriting Git config/hooks/policy.

**Exact command and fixture.** `node --test test/repo-sync.test.mjs`. `makeGraph` constructs bare remotes, publisher repositories, a superproject recording a gitlink and a cloned worktree pair under `tmp/`; `advanceGraph` publishes a new child commit and parent pointer. Tests cover preview/no mutable refs and order, explicit apply without pushes/commits, dirty child before fetch, child/index mismatch, remote fetch refusal without local branch movement, mismatched checked-out/config branch blocking before fetch, parent refusal after child fast-forward with explicit no-rollback report, and help.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | 8/8 focused cases against synthetic graph; git 2.56.1. |
| Docker Linux | supported and tested | 8/8 focused cases offline/read-only against synthetic graph; git 2.39.5. |
| WSL2 | not yet verified | deferred; no WSL2 runtime. |
| Native Windows | not yet verified | deferred; no native runtime proof. |

**Open gaps / decisions.** Multi-repository apply is **not transactional**. A parent hook/lock/policy refusal after a successful child fast-forward leaves that child advanced and the parent unchanged; the helper stops, does not reset/roll back, names completed moves as not rolled back in both output modes, and the index-lock test proves this limitation and asserts the refreshed JSON summary reports the child's actual new head/`up-to-date` state. Fetch-updated remote-tracking refs may likewise remain after later failure. No automatic rollback or atomic cross-repo claim is made. This is not full reference sync/push-all mode coverage: no push, stash or history rewrite is offered; only one submodule level is exercised. The branch-mismatch and stale-JSON issues were found in review and fixed/retested.

### Result 3 — syntax-aware comment remover

**Delivered slice and entry.** `bin/pi-agent-comment-remover` → `assets/comment-remover.mjs`, tested by `test/comment-remover.test.mjs` (10 cases). Default preview and explicit dry-run write nothing; `--write` is required for in-place edits; `--check` writes nothing and exits 1 when cleanup is needed. `--no-verify`, `--exclude`, `--verbose`, literal `--` paths and the documented extension/default-exclusion sets are implemented. Strings/literals, shebangs, machine directives/JSDoc annotations/`/*!`, SPDX and full contiguous line-comment license blocks are preserved. Vendor/cache/build trees are skipped. Second pass is idempotent. Writes use exclusive same-directory temporary files, preserve original permission bits and rename; failed temporaries are moved to repo OS trash with a clear error if that cannot be done.

**Prerequisites and data sent.** Node 22+ only for the walker/scanners; optional local syntax tools when available: Node for JS, `python3`, bash/zsh, Ruby, Perl, PHP, `gofmt` for Go. No network, credentials or external data. `--write` changes only selected local regular files; no automatic backup and no fsync/durability guarantee. Missing checker means explicit skipped/unverified, not a pass.

**Exact command and fixture.** `node --test test/comment-remover.test.mjs`. Fixtures are in-memory strings written under `tmp/` covering JS/TS, Python, shell, Java/Kotlin/C++/Rust/Go/CSS/SCSS/C# verbatim, Ruby percent/heredoc, Perl, PHP heredoc, YAML block scalars, TOML/INI, SQL/Lua, multi-line MIT line-comment header, bang notice, directory exclusions/symlinks, invalid syntax/UTF-8 and help. macOS had Node, Python, bash, Ruby, Perl, zsh and gofmt; PHP was absent. Docker additionally lacked Ruby/gofmt/zsh (PHP also absent), so only available checkers ran and unavailable ones were skipped.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | 10/10 focused cases; real atomic writes/idempotence/mode preservation; available syntax checkers passed, PHP unavailable. |
| Docker Linux | supported and tested | 10/10 focused cases offline/read-only with repo `gio` trash; JS/Python/bash/Perl checks available; Ruby/PHP/Go/zsh checkers absent and not claimed passed. |
| WSL2 | not yet verified | deferred; no WSL2 runtime. |
| Native Windows | not yet verified | deferred; no native runtime or trash proof. |

**Open gaps / decisions.** This is a bounded syntax-aware lexical scanner, not a compiler front end and not a universal losslessness guarantee outside protected grammar. Known advanced limits are documented: Ruby slash regex forms outside recognized expression-start punctuation or command-argument contexts (percent `%r` and common `/.../` forms covered), Perl quote-like/regex/substitution forms, complex embedded/interpolated/preprocessor-dependent syntax, unusual YAML/SCSS and dialect-specific procedural bodies. Syntax checker acceptance cannot detect semantic change to an unsupported literal; preview on representative fixtures is required. No auto-backup/fsync. Review-found corruption cases for YAML block scalars (including anchored/tagged), SCSS URLs (including escaped delimiters), Ruby percent/slash-regex literals and heredocs (including quoted interpolation, `%=`, lowercase labels, quoted/plain command heredocs, no-space append/shift disambiguation for assigned, parallel-assignment, block-parameter, lambda-parameter and method-parameter operands including coincident standalone variable lines, ignoring regex literal bodies when tracking local bindings, and keeping division after instance/class/global variables and other operands distinct from command regex while retaining receiver and `::` namespace command calls), PHP heredoc, C# multiline verbatim strings and truncated or over-broad license/JSDoc preservation were fixed and covered by regressions; copyright-first blocks stay complete while a bare copyright's explanation is removed, and all 10 cases pass on both hosts.

### Result 4 — optional Tavily MCP configuration and bounded search client

**Delivered slice and entry.** New `bin/pi-agent-tavily` → `assets/tavily.mjs` supplies `status` and bounded `search`, tested alongside the existing generator by `test/tavily.test.mjs` (9 cases: 4 generator characterization + 5 CLI/protocol). The existing `assets/prepare-home.mjs` is **pre-existing unowned mixed worktree work** and is neither modified nor included in this ticket's commit. Tests exercise its current uncommitted Tavily row behavior in a synthetic home; a clean revision without that change is not claimed to pass generator cases. New CLI reads only environment variables, never `.env`, reports configured/unconfigured/disabled without revealing a key, and performs search only on explicit invocation. It uses built-in fetch, normal MCP initialize/notification/tools-list/tool-call sequence, JSON or SSE responses, `2025-06-18` protocol header on every POST, optional returned session id, timeout/redirect refusal and recursive key redaction. It accepts only an initialize result selecting exactly `2025-06-18`; a missing or different selected version is rejected as `protocol_error` before follow-up requests.

**Prerequisites and data sent.** Node 22+ built-in fetch; optional environment `TAVILY_API_KEY`, `PIA_TAVILY=off`, `PIA_TAVILY_URL`. Missing/whitespace key or disabled returns normal optional state with zero requests. Search sends query (1–2000 chars) and optional bounded `max_results` (1–20) to configured HTTPS or loopback-HTTP MCP endpoint, with runtime bearer key in `Authorization`; key is not written or emitted. Generator writes only the variable reference `Bearer ${TAVILY_API_KEY}` to its owned row, not the value. Tests use only a synthetic loopback mock and synthetic sentinel, never a real key or live service.

**Exact command and fixture.** `node --test test/tavily.test.mjs`. Generator cases create synthetic homes with stale `tavily` row, unrelated server/top-level keys and sentinel key; compare bytes/mtime and output redaction. CLI cases create loopback HTTP MCP servers returning JSON or SSE, stateful or stateless; assert method order, auth/protocol headers, sanitized result/error, mismatch rejection before follow-ups, and zero requests for unavailable states. macOS and Docker each passed 9/9; generator cases depend on the unowned current worktree generator described above. No live Tavily request was authorized or executed.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | 9/9 synthetic cases (4 generator characterization on unowned modification + 5 CLI/mock); live service unverified. |
| Docker Linux | supported and tested | 9/9 synthetic/loopback cases offline/read-only; live service unverified. |
| WSL2 | not yet verified | deferred; no WSL2 runtime or live proof. |
| Native Windows | not yet verified | deferred; no native runtime or live proof. |

**Open gaps / decisions.** Live hosted Tavily behavior, entitlement and real credential use remain **not yet verified** and require user authorization. The unowned generator checks raw nonempty key, so a whitespace-only key would enable its row while the new CLI trims it to unconfigured; generator also always uses the hosted default URL while `PIA_TAVILY_URL` is CLI-only. Those integration differences are disclosed rather than silently editing pre-existing work. The stateless protocol-header gap and hard-coded selected-version gap found in review were fixed with regression tests; unsupported server-selected versions now fail closed before follow-up. Existing generator change needs separate ownership/commit resolution before clean-revision reproducibility can be claimed.

**Next eligible ticket and remaining blockers.** Ticket 12 has no downstream dependent; all numbered phase tickets are now delivered for their stated current-host slices or explicitly withdrawn/deferred. There is no next eligible numbered phase ticket. The final capability matrix remains incomplete: resume deferred ticket 04 WSL2 and 05 native Windows on their real hosts, then backfill 06–12 platform cells; retain live Tavily/live-service and other capability-specific unverified cells, plus the explicit sync/lexical/generator boundaries above. Do not count this resolution as final acceptance.
