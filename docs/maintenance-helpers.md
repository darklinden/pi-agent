# Maintenance helpers: commit, sync, comment removal and Tavily

Ticket 12 delivers four independent repository-owned maintenance results. None changes the existing shared launcher, installs a package, invokes a DSH runtime or performs a remote write. Each entry is a portable Node ESM executable; the root description of the original zsh launcher is not a claim that these optional helpers replace it.

| Result | Entry | Implementation | Suite | Default effect |
|---|---|---|---|---|
| Staged commit drafting | `bin/pi-agent-commit` | `assets/commit-helper.mjs` | `test/commit-helper.test.mjs` | Prints a Conventional Commit draft from the index; changes nothing. |
| Submodule-aware sync | `bin/pi-agent-sync` | `assets/repo-sync.mjs` | `test/repo-sync.test.mjs` | Prints a fetch and fast-forward plan; does not fetch or move a branch. |
| Comment removal | `bin/pi-agent-comment-remover` | `assets/comment-remover.mjs` | `test/comment-remover.test.mjs` | Reports files that would change; writes nothing. |
| Optional Tavily MCP | `bin/pi-agent-tavily` | `assets/tavily.mjs` | `test/tavily.test.mjs` | `status` reports configuration; `search` is an explicit network call. |

All four use only Node built-ins. Node 22.24.0 and 26.15.0 were exercised. Git-backed helpers use the normal `git` on `PATH` and inherit its configuration, policy and hooks. There is no type-check step for these plain JavaScript files; `node --check` passes on all four modules.

## Staged commit helper

`pi-agent-commit [--staged | --dry-run] [options]` previews. `pi-agent-commit --commit [options]` is the only mode that creates a commit. `--write` is an alias for `--commit`; `-n/--dry-run`, `--preview` and `--staged` select preview. `-m/--message` or `--message=` supplies a message that must already pass validation. Combining explicit dry-run and commit flags, or using an unknown argument, is a usage error.

Preview reads `git diff --cached --name-status -z --no-renames`, so only staged additions, modifications, deletions, type changes and other index entries are considered. Untracked files, unrelated unstaged edits and worktree state outside the index do not enter the message or the commit. An empty index prints `nothing staged; the index is empty` and exits 1. The printout names the proposed subject and each staged path/status and states that HEAD and the index are unchanged.

| Staged paths | Draft behavior |
|---|---|
| Only tests | `test`; only docs | `docs`; only CI/config metadata | `ci`; only build manifests | `build`; other single categories follow their category. |
| Code present | All added code gives `feat`; any modified code gives `fix`; additions/deletions without modifications give `feat`/`chore`; a mix otherwise gives `refactor`. Non-code categories can change the combined type, for example tests without docs give `test`. |
| Scope | All staged paths share one non-file top-level directory gives that lowercase scope; a root file or multiple top-level directories gives no scope. |
| Subject | One path names its action and normalized stem; uniform actions count files, mixed actions say `update N files`. The subject is trimmed to the header budget. |

Automatic types cover `feat`, `fix`, `docs`, `test`, `build`, `ci`, `chore` and `refactor`. Validation accepts the broader Conventional Commits type set `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`, with optional lowercase `(scope)`, optional `!`, and a lowercase alphanumeric subject. The first line must not have leading/trailing whitespace, and no supplied line may end in spaces or tabs. Invalid `-m` input is rejected before Git can commit it.

`--commit` runs normal `git commit -m <message>` with the inherited environment and policy. It never stages, amends, reverts, pushes, changes identity or bypasses hooks. A refused or failed `git commit` preserves its raw nonzero exit status (or 1 when no status is available) and reports that the helper performed no rewrite. Help text otherwise groups Git failures under exit 1; successful preview or commit exits 0, usage errors exit 2.

Five synthetic-repository tests cover staged-only preview with an unrelated unstaged edit, empty-index refusal, validated explicit commit retaining unstaged edits, read-only preview commands plus a blocking Git guard, and help/exit behavior. No network or credentials are involved.

## Submodule-aware repository sync

`pi-agent-sync [--json]` previews. `pi-agent-sync --apply [--json]` explicitly executes a plan; `--write` is an alias, while `-n/--dry-run`, `--preview` select preview. Unknown flags or combining apply with an explicit dry-run exit 2. In apply mode `--json` emits one report object; human output is the default.

The helper discovers gitlink entries (`160000`) from the superproject index and recursively inspects initialized gitlink worktrees. `.gitmodules` supplies each child's name and optional branch. A child configured with `branch = main` uses `origin/main` only when `main` is actually checked out. A configured branch other than the checked-out branch is blocked as `branch_mismatch` before any fetch. `branch = .` is blocked as `unsupported_branch_config`. Without a configured submodule branch, the child uses its own `branch.<name>.remote` and `branch.<name>.merge`; the root likewise requires an explicit remote-tracking upstream. Detached HEAD and missing upstream are blocked issues.

Local preflight covers the root and every discovered child before any fetch or merge. It rejects missing/uninitialized submodules, missing HEAD, detached HEAD, missing or unsupported upstream configuration, dirty root or child worktrees (including untracked files), a child HEAD differing from the superproject index gitlink, and a staged gitlink change differing from the parent HEAD. Git status ignores nested submodule dirtiness because those nodes are inspected directly.

Preview reads local refs only and emits node states plus the proposed order for `--apply`. A planned apply fetches every node in postorder (children before the superproject), then validates the refreshed plan: each child target must equal the gitlink recorded by its parent's target tree, and each local HEAD must be equal to or an ancestor of its target. Only then does it fast-forward eligible nodes, again children before the superproject. It runs `git merge --ff-only --no-edit <target>` rather than hard-resetting; hooks and policy still apply.

Exit 0 means `planned` in preview or `synced` in apply. Exit 1 means `blocked` or `failed`; the report has structured `issues`, and apply reports have ordered `results`. The JSON object includes mode, status, root, superproject/submodule descriptions, planned steps and issues. Human failure output names the failure and any fast-forward already completed before it. After a fast-forward failure the helper re-inspects the worktrees before emitting, so the top-level summaries also show which children actually moved (for example, a completed child is `up-to-date` at its new head while the refused parent remains `fast-forward` from its old head).

The helper never commits, pushes, stashes, resets, rebases or force-updates. It uses an explicit `fetch --no-tags <remote> refs/heads/<branch>:refs/remotes/<remote>/<branch>` per node. Fetch therefore updates local remote-tracking refs and may leave those refs updated even if a later fetch, target validation or merge fails. Local branches move only through successful fast-forwards. No remote is contacted in preview.

Apply is deliberately **not a multi-repository transaction**. If a child fast-forward succeeds and the parent fast-forward is then refused by a hook, policy, lock or other Git error, the helper stops without rollback because rollback would require forbidden history changes. The synthetic parent-refusal test holds a parent `.git/index.lock`: the child branch reaches its target, the parent remains at its old commit, and both human and JSON output identify the completed child move as not rolled back. The test also asserts the refreshed JSON summary reports the child's actual new head and `up-to-date` state. Reconcile this state manually or with normal human Git control before retrying.

Eight tests use only disposable bare remotes, publisher repositories and clones beneath `tmp/`, with synthetic Git identity. They cover read-only preview and order, explicit child-first application without pushes or commits, dirty-child blocking before fetch, child/index mismatch, remote fetch failure stopping branch movement, configured/checked-out branch mismatch, the non-transactional parent refusal above, and help. This is a conservative fast-forward helper, not a claim of full parity with every reference sync/push-all mode. The exercised graph has one submodule level; the implementation's recursive inspection is not additional platform evidence.

## Comment remover

`pi-agent-comment-remover [options] <path>...` accepts files or directories. Directories are walked recursively and sorted; `--` makes following arguments literal paths. At least one path is required.

| Option | Effect |
|---|---|
| none, `-n/--dry-run` | Preview only: prints `would rewrite ...` and a summary, never writes. |
| `-w/--write` | Rewrites only files whose candidate differs, then prints `rewrote ...` and a summary. |
| `--check` | Writes nothing. Exits 1 if any file has removable comments, 0 when all scanned supported files are clean. |
| `--no-verify` | Skips the available pre-write syntax checker; it does not skip UTF-8 validation, mode preservation or atomic replace. |
| `--exclude a,b` / `--exclude=a,b` | Adds exact basename exclusions to the built-in set. |
| `--verbose` | Lists skipped paths/reasons, kept licenses/directives and whether an available checker was absent. |

`--write`, `--check` and explicit `--dry-run` are mutually exclusive. Exit 2 is a usage error. Exit 1 is a `--check` finding or any file/read/write/checker failure; preview and write otherwise exit 0 even when they find or remove comments. The summary distinguishes scanned files, rewritten files, files that would change, removable comments counted, preserved directives, unchanged files and failures. In check mode the `files would change` count includes findings; in write mode the `files would change` count includes rewritten files.

Discovery uses `lstat` and never follows symbolic links; a symlink encountered in a walk is skipped, and an explicitly named symlink also fails. Non-regular entries and unknown extensions are skipped. A file containing NUL is treated as binary and left unchanged. Invalid UTF-8 fails that file without rewriting it. Only the listed extensions are language-enabled:

`.js .mjs .cjs .ts .mts .cts .py .pyi .sh .bash .zsh .rb .pl .pm .php .go .rs .c .h .cc .cpp .cxx .hpp .hh .hxx .java .cs .kt .kts .swift .scala .dart .css .scss .sql .lua .yml .yaml .toml .ini .cfg .conf`.

Default excluded basenames are `.git`, `.hg`, `.svn`, `.cache`, `.mypy_cache`, `.next`, `.nuxt`, `.pytest_cache`, `.ruff_cache`, `.tox`, `.venv`, `__pycache__`, `backups`, `build`, `coverage`, `deps`, `dist`, `external`, `node_modules`, `out`, `target`, `third-party`, `third_party`, `tmp`, `var`, `vendor` and `venv`. An excluded directory is not descended into; an explicitly named default-excluded path is also skipped. The walker does not discover `.gitignore` rules.

### Preservation and write behavior

- Shebangs and recognized machine directives survive, including linter/formatter controls, type-check and test directives, Go build constraints, source maps, SQL/Lua optimizer hints and other per-language patterns in `DIRECTIVE_PATTERNS`. JSDoc blocks carrying an annotation such as `@type`, `@typedef`, `@template`, `@satisfies`, `@param` or `@returns` are treated as directives rather than ordinary prose; a plain explanatory `/** ... */` without an annotation is removable. `/*+` and `/*!` notices are kept.
- SPDX identifiers, copyright notices and recognized license text are kept. A contiguous block of line comments containing a recognized title or grant such as `MIT License`, `Apache License`, `Licensed under`, `Permission is hereby granted`, `Redistribution and use`, `This program is free software`, a GNU License title or a BSD title is preserved as a whole legal block from its first license-like line through every line separated only by a newline (including empty comment lines and paragraphs) until a blank source line or non-comment token. This also retains a copyright-first MIT/Apache/GPL/BSD-style header whose grant starts on a later paragraph. If no such opener occurs in the contiguous block, a bare copyright or SPDX line keeps only directly adjacent license-like, continuation-word, copyright/SPDX or blank-comment lines. Thus an ordinary explanation immediately after `// Copyright ...` or an SPDX tag is still removed when no later opening grant is present.
- Literal protection is lexical rather than a compiler parse. It covers quoted strings and escapes, template strings and regex literals in JavaScript/TypeScript, Python triple/raw forms, shell quotes and heredocs, JSON-style and TOML quoted/triple forms, Ruby quoted/percent literals, common `/.../` regex literals and heredocs, PHP quoted strings plus heredoc/nowdoc, Go raw strings, C++ raw strings, Rust raw strings and nested block comments, C# verbatim multiline strings with doubled quotes, SQL quoted/dollar-quoted strings and Lua long brackets. Protected content is not edited even when it contains comment markers.
- YAML block scalars introduced by `|` or `>` (including folding/chomping/indent indicators, comment-bearing headers and preceding anchors/tags such as `&cmd` or `!!str`) retain their indented payload, including lines beginning with `#`. SCSS unquoted `url(https://...)` content is protected from line-comment interpretation, including escaped delimiters such as `url(foo\)//bar)`. Ruby percent literals with quoted interpolation contents do not let an inner `}` end the outer literal, and modulo assignment `%=` is not mistaken for a percent literal. Heredoc handling preserves quoted command forms (`puts <<'EOS'`, `puts <<"EOS"`, `render <<'EOS'`), modifier forms (`<<~`, `<<-`), assignments (`x = <<text`), and plain command-style heredocs such as `puts <<TEXT` or `return <<TEXT`. A no-space append/shift after an operand remains code so its trailing explanations are removed instead of swallowing the rest of the file as a heredoc: a lowercase delimiter after an identifier is rejected when that identifier was tracked as a local binding (single or operator assignment, comma-separated parallel assignment, block or lambda parameters, or parenthesized method parameters) or when the candidate plain delimiter has no matching terminator line. Ruby-checked fixtures cover `letters <<foo`, `x<<y`, multiple-assignment operands (`first<<second`), block parameters and method parameters, including coincident standalone variable lines that resemble a terminator. Binding tracking ignores comments, quoted/percent literals, heredoc bodies and slash regex literals after strong expression-start punctuation or as command arguments; a regex such as `/puts = 1/` cannot register a false local and break a following heredoc. Operand forms are not command names: instance/class/global variables (`@count`, `@@count`, `$count`), tracked locals, literals and receiver closures stay division, so `@count /2 + format("%s", <<TEXT).length / 3` does not let a regex scan skip the same-line heredoc declaration. Receiver-qualified command calls such as `pattern.split /.../` and namespace calls such as `Formatter::scan /.../` still recognize regex arguments; only a single symbol-prefix colon is excluded, not the `::` namespace separator. The test fixtures also cover shebangs, encoding/type-check directives, vendor trees, additional exclusions, second-pass idempotence, preserved permissions, invalid syntax, invalid UTF-8 and missing paths.

These scanners are deliberately bounded heuristics, not certified parsers for every version of every language. Advanced or unusual grammar can fall outside the protected forms, especially Ruby slash regex forms outside recognized expression-start punctuation or command-argument contexts (the `%r` form and common `/.../` literals are covered), Perl quote-like/regex/substitution operators, interpolation/embedded-language constructs, complex YAML schemas or SCSS interpolation, preprocessor-dependent C/C++, and dialect-specific SQL/Lua procedural bodies. JavaScript template substitutions are protected as literal text rather than recursively parsed as embedded code. No universal losslessness claim is made for unsupported constructs. Use preview and representative fixtures for a new dialect; syntax checkers detect syntax errors, not semantic changes to a string, so their acceptance is not proof that an unsupported literal form was understood.

### Verification before replacing

Before `--write`, unless `--no-verify` is passed, the candidate is piped to an available checker: Node `--check` for JavaScript, `python3` AST parsing for Python, `bash -n` or `zsh -n` for shell, `ruby -c`, `perl -c`, `php -l`, or `gofmt -e` for Go. A nonzero checker result or checker error fails that file, reports the reason and preserves the original. An unavailable checker (ENOENT) is an explicit skipped/unverified state rather than a pass; verbose mode reports it. No checker is configured for the other supported languages. Checkers have a 15-second timeout. The unit fixtures are synthetic; this is not an installation step for any checker.

Writing uses a temporary sibling named with the process ID and a random UUID, created exclusively with the original permission bits, then chmodded and renamed over the original in the same directory. Only the changed file is replaced. Normal success leaves the original file's permission bits and no temporary sibling. If writing, chmodding or renaming fails, an actually created temporary is moved to the real OS trash through repository `bin/trash`; failure to do that is reported with the remaining temporary path, and the replace error is still surfaced. This is atomic replacement against ordinary readers/errors, not a durability guarantee: there is no `fsync`, crash-recovery journal or automatic backup. Concurrent external modifications between discovery and rename are outside the contract. Use version control or a separate backup when the file matters.

Ten tests pass for this result. Their fixtures cover JavaScript/TypeScript (including JSDoc `@type`, inline type directives, regex/template literals and full multi-line line-comment MIT header plus a bare-copyright boundary), Python, shell, slash-delimited families (Java, Kotlin, C++, Rust, Go, CSS, SCSS including escaped URL delimiters, C# verbatim), hash/semicolon families (Ruby percent/interpolated literals, `%=`, slash regex literals and command/operator-distinguished upper/lowercase heredocs, Perl, PHP heredoc, YAML bare/anchored/tagged block scalars, TOML, INI), SQL/Lua, bang notices, vendor/exclusion walking, fail-closed invalid syntax/UTF-8 and help. The same assertions pass on both tested hosts.

## Optional Tavily MCP

Tavily has two distinct surfaces. The existing home generator owns the `<home>/mcp.json` row read by pi. The new `pi-agent-tavily` entry is a bounded status/Search client for the same endpoint. Neither is required for pi to start; missing configuration or explicit disablement is a normal optional state.

### Existing home-generator characterization

**Provenance caveat:** `assets/prepare-home.mjs` is a pre-existing unowned mixed-worktree modification. Ticket 12 neither authored nor edited it, and its change is not part of this ticket's commit. The four generator-characterization cases exercise that current worktree implementation and therefore depend on this uncommitted change being present. They are evidence for the integration behavior observed here, not a claim that a clean revision already contains it. A clean checkout without that change must not be described as passing these Tavily generator cases.

With the observed generator, `TAVILY_API_KEY` nonempty by its raw `!== ""` check and `PIA_TAVILY !== "off"` enables the row. It writes the fixed URL `https://mcp.tavily.com/mcp/` and `headers: { Authorization: "Bearer ${TAVILY_API_KEY}" }`, plus a description. The header is a variable reference for pi to resolve; the bearer value itself is not stored or printed. Other servers, their headers/environment, unrelated top-level keys and `$schema` are preserved. A missing key or explicit off removes only the owned `tavily` row and keeps unrelated entries; an empty resulting server map is not persisted. Repeating preparation with the same key is byte-idempotent and leaves the `mcp.json` modification time unchanged. Synthetic sentinel checks cover generated files and command output.

The generator's truthiness checks are not identical to the new CLI's validation. In particular it enables for a whitespace-only raw key while the CLI trims and reports `unconfigured`. The generator uses the fixed hosted URL; `PIA_TAVILY_URL` is a CLI override only. These are disclosed integration gaps because the unowned generator was intentionally not changed. `PIA_TAVILY=off` is exact and lowercase for both surfaces' documented off switch.

### Status and bounded search client

`pi-agent-tavily status [--json]` reports `configured`, `unconfigured` or `disabled` and exits 0 in those normal configuration states. `search <query> [--max-results N] [--json]` requires a configured state. Usage errors exit 2. Disabled/unconfigured search, protocol, HTTP, timeout and network failures exit 1; JSON mode emits `{capability,state:"error",error:{code,message}}` on stdout, while human mode writes the error to stderr. A successful search exits 0.

Configuration comes only from the explicit process environment; the entry does not search for or load a `.env` file. `PIA_TAVILY=off` disables before inspecting a key. `TAVILY_API_KEY` is trimmed; missing or whitespace-only is unconfigured (`missing_key`). The key is required only for search and never appears in status, reports or errors. `PIA_TAVILY_URL` must be HTTPS, or HTTP only on `127.0.0.1`, `localhost`, `[::1]`/`::1`, without embedded username/password; invalid values report `invalid_url`. It defaults to `https://mcp.tavily.com/mcp/`. Search trims the query, requires 1–2000 characters, and optionally sends an integer `max_results` only when `--max-results` is 1–20. Extra positional query words are joined with spaces by the CLI.

Search sends only the bounded query arguments and authentication to the configured MCP endpoint. It performs MCP JSON-RPC over HTTP `POST` with `Accept: application/json, text/event-stream`, a 15-second timeout and redirect refusal. It requests protocol `2025-06-18` during initialization and accepts only an initialize result that selects exactly `2025-06-18`; a missing or different selected version is rejected as `protocol_error` before the initialized notification or tool calls. It then sends `notifications/initialized`, lists tools, selects exact `tavily_search` or a fallback tool name ending `_search`, and calls it with `{query}` plus optional `max_results`. Every POST carries `Authorization: Bearer <value from TAVILY_API_KEY>` and `mcp-protocol-version: 2025-06-18`, the one protocol version this client accepts and therefore the negotiated version for every permitted follow-up. An `Mcp-Session-Id` returned by the server is echoed on later requests; a compliant stateless response needs none and still receives the protocol header. Responses may be JSON or SSE. The client accepts structured content or JSON text content and returns sanitized search fields with `state:"ok"`, capability, selected tool and query; a plain-text result becomes the answer with an empty results array. The configured key is recursively redacted from returned data and error text.

Four generator-characterization cases and five CLI/protocol cases pass: configured row/idempotence/no-secret, missing-key removal/preservation, explicit off/no secret, explicit optional states with zero HTTP requests when unavailable, stateful mock initialize/streamed search, stateless mock follow-ups with the protocol header but no invented session, rejection of a different selected protocol version before follow-up calls, sanitized service errors, and help/usage. All HTTP is synthetic loopback using a fake sentinel value. **No live Tavily call was authorized or made. Live API behavior, account entitlement and hosted-service compatibility remain not yet verified.** WSL2 and native Windows are also not yet verified for any of the four results.

## Verification record

### macOS

Host: macOS, Node v26.15.0, git 2.56.1, Python 3.15.3, bash 5.3.15, Ruby 2.6.10, Perl 5.34.1, zsh 5.9 and gofmt on Homebrew PATH; `php` was unavailable. The checker's explicit unavailable/skipped state covers the absence of PHP syntax checking here; the PHP fixture still passed scanner assertions and was not PHP syntax-checked.

```sh
node --check assets/commit-helper.mjs
node --check assets/repo-sync.mjs
node --check assets/comment-remover.mjs
node --check assets/tavily.mjs
node --test test/commit-helper.test.mjs test/repo-sync.test.mjs test/comment-remover.test.mjs test/tavily.test.mjs
node --test test/*.test.mjs
```

The focused run passed **32 tests, 0 failures, 0 skips**: commit 5, sync 8, comment-remover 10, Tavily 9. All tests create their synthetic repositories, homes, files and loopback mocks under the repository's ignored `tmp/`; suites move their fixture roots to real OS trash in `after` cleanup and no fixture directories remained. The repository test-file run passed **173, skipped 6, failed 0** (179 total). The skips are the existing environments without `pwsh` and the macOS-inapplicable Linux XDG fallback, not ticket-12 skips.

A bare `node --test` is not the repository gate here: Node also discovered ignored scratch and vendored TypeScript/Vitest files under `tmp/` and `third-party/picc-permission-modes/`. That broad run reported 341 tests, 295 passed, 38 failed, 8 skipped; the failures are missing packages or unsupported strip-only syntax in those pre-existing unrelated files, not in the four suites. No scratch or vendored files were changed or cleaned to suppress that result.

### Docker Linux

Offline Linux evidence used Docker 29.8.2 on arm64 with pinned local image `node:22-bookworm`, image ID `sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`: Node v22.24.0, git 2.39.5, Python 3.11.2, bash 5.2.15, Perl present, `gio` present; `ruby`, `php`, `gofmt` and `zsh` were absent. The container was `--pull=never --network none --read-only --user 501:20`; only a fresh repo-local scratch was writable. Ruby/PHP/Go/zsh syntax-verification cases without those tools report checkers unavailable/skipped rather than passed; the JS/Python/bash/Perl checks exercised include Perl syntax checking, and all pure scanner assertions passed. Repository OS-trash fixtures used container `gio`.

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

The Docker Linux focused run passed **32 tests, 0 failures, 0 skips**. Afterward the scratch directory was moved to the host OS trash with repository `./bin/trash "$SCRATCH"`; suites had already moved individual fixture roots to trash. No real repository, real home, real credential or remote service was used by these tests.

### Review and open boundaries

The two read-only review passes were reconciled before delivery, including focused re-reviews of each fix. Actionable findings fixed and regression-tested were: exclusive cleanup of failed atomic-write temporaries; YAML block scalars (including anchored/tagged forms), SCSS URL literals (including escaped delimiters), Ruby percent/slash-regex literals and heredocs (including interpolated literals, `%=`, lowercase labels, quoted command forms, plain command versus no-space append/shift disambiguation after local bindings, and not registering bindings from regex literal bodies or mistaking division after an operand for a regex), PHP heredoc/nowdoc and multiline C# verbatim strings; JSDoc machine annotations and bang notices; complete contiguous line-comment legal headers including copyright-first blocks, without absorbing a bare copyright's following explanation when no opener is present; branch-mismatch blocking before sync fetch, explicit non-rollback reporting and refreshed JSON summaries after parent refusal; the MCP protocol header on stateless follow-up requests; and rejection of any selected protocol version other than the single supported `2025-06-18`. Accepted design choices are independent portable Node entries without altering the shared launcher, small local duplication between independent helpers, and conservative literal handling with the scanner limits above.

Remaining boundaries are explicit: sync apply is non-transactional across repositories and is not full reference sync parity; comment removal is heuristic outside its tested grammar; live Tavily is unverified and the generator's unowned pre-existing change has the whitespace/URL differences noted above; WSL2 and native Windows are deferred/not yet verified. Ticket resolution covers only the delivered macOS and Docker Linux slices. It does not complete the final capability matrix.
