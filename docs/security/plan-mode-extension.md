# Vendored official Pi plan-mode example review

Review date: 2026-12-26. Scope: `assets/plan-mode/` and the shared
`10-pi-plan-mode.ts` mount. The maintainer explicitly directed this replacement
for `@narumitw/pi-plan-mode`. This record covers the replacement and does not
rewrite the pinned historical records in `adapted-plugins.md` or
`third-party-plugins.md`; the retirement addendum in the latter records what
is no longer installed.

## Source and integrity

- Upstream: `@earendil-works/pi-coding-agent` `1.12.0`, npm `MIT`, author Mario
  Zechner, repository `https://github.com/earendil-works/pi`, directory
  `packages/coding-agent`, path `examples/extensions/plan-mode/`. The npm
  registry document for that exact version reports integrity
  `sha512-DI7YaoRnLoudJD1Foj+eN1aqTuXowMkM8Biix+IAstlSNPOMSdcESqQO8/YGLenf/JZOBzt5Cgc4FZs+ZANtXQ==`
  and SLSA provenance attestations.
- Installed artifact: the three example files were copied byte-for-byte from
  the installed `@earendil-works/pi-coding-agent@1.12.0` package and compared
  byte-for-byte with official upstream `main` commit
  `295ba95efc37a1096fe9aea1f6ee518447968008`.
- SHA-256 and byte counts: `index.ts` `89d73196ee20a71c1e43fd4a75f1e2fc4c3e1a5942e3cd2853977d411545e190`
  (13,203 bytes); `utils.ts` `142458bf1fce6848b248987a183d2311096291bc0a8ea6141e31ff3ca050e48e`
  (5,549 bytes); `README.md` `1ff8d611b8fbafef4ca1e3dbc72136fbcc166461b69f859b5e961b15147bff39`
  (2,009 bytes).
- The npm package does not ship a separate license file. `assets/plan-mode/LICENSE`
  is the upstream repository MIT text, Copyright (c) 2026 Earendil Inc.,
  SHA-256 `4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7`.
  `assets/plan-mode/NOTICE.md` records provenance. No upstream code, prompt or
  README text was edited locally.

## Behavior and controls

- The extension is a Pi factory registering the `/plan` and `/todos`
  commands, `Ctrl+Alt+P`, the `--plan` startup flag and `--plan` state
  persistence. It adds no npm dependency, lifecycle script, compiler step,
  generated bundle, native binary, network request, telemetry, external update
  or credential access of its own.
- On entry it saves the active Pi tool names, removes built-in `edit` and
  `write`, and requests its wider list of read/search tools. It keeps all
  other currently active tools. In the real offline `purge-composition`
  fixture the provider received `bash`, `find`, `grep`, `ls`, `purge_backups`
  and `read`, with no `edit` or `write`. `questionnaire` was requested by the
  example but is not an active tool in the verified Pi `1.12.0` runtime, so
  the example's questionnaire guidance may fall back to prose.
- Its only hard hook on mutating commands is a `tool_call` check for the
  `bash` tool. `isSafeCommand()` in `utils.ts` combines a word/pattern
  denylist with a first-command allowlist. A non-matching command is blocked
  with `Plan mode: command blocked (not allowlisted)`.
- Planning is a conversation workflow: hidden context asks for numbered steps
  under `Plan:` and forbids mutations. The extension parses those steps for a
  review menu and progress widget. Choosing execution restores tool access;
  `[DONE:n]`, completion phrases and progress are model-reported coordination,
  not verification or an authorization system.
- State is persisted in session custom entries through the public Pi API.
  The extension writes no files under the home. No `pi-plan-mode/drafts` root
  is created, and no plan-specific writable root is passed to `pi-sandbox`.
- Existing `<home>/extensions/10-pi-plan-mode.ts` symlinks whose target is the
  retired `packages/pi-plan-mode/src/index.ts` are recognized only as old
  managed sources. Reconciliation atomically replaces that link with the
  vendored official example; the retired target is never mounted. Unknown or
  broken links still fail closed before any home write.

## Residual risk and accepted limits

- This is an upstream example, not a hardened permission system. The bash
  allowlist is a heuristic over command text: allowed general-purpose tools
  can have mutating, network or file-writing options that a denylist does not
  fully model. It is not equivalent to the retired package's reviewed read
  policy and must not be presented as a security boundary.
- Removing only built-in `edit` and `write` does **not** remove extension,
  MCP, custom or other active tools. A custom mutating tool, an allowed bash
  side effect, or a model ignoring the planning prompt remains outside the
  example's hard guard. `pi-permission` and `pi-sandbox` protect only the
  surfaces they cover and do not confine extension code.
- The extension is model and prompt behavior influence, not an OS sandbox.
  It should be used with the built-in rule table and `workspace-write`
  sandbox for trusted workflows; do not give it untrusted tools or treat
  plan mode as isolation.
- No dynamic adversarial bypass campaign, property-based shell parser audit
  or cross-platform matrix was performed. The static source review and
  ordinary offline functional tests below do not prove absence of bypasses.

## Verification and retirement

- `test/plan-mode-extension.test.mjs` pins all four upstream hashes and byte
  counts and exercises the official allowlist, plan extraction and progress
  helpers.
- `test/home-mount.test.mjs` verifies the shared symlink target, deterministic
  order and fail-loud refusal when `index.ts`, `utils.ts`, `LICENSE` or
  `NOTICE.md` is missing. It also reproduces an existing home with the retired
  third-party plan-mode symlink in dry-run and apply modes, requiring the
  planned/actual update to the official example while leaving backups untouched.
- `test/prepare-home.test.mjs`, `test/smoke.mjs` and the front suites verify
  fresh homes get no plan directory or drafts write grant, while legacy plan
  directories remain untouched and outside `extraWritableDirs`.
- `test/home-runtime-smoke.test.mjs` boots all six real offline Pi homes with
  the official entry mounted and asserts `/plan` and `/todos` come from it.
  `test/purge-composition.test.mjs` verifies the
  active official prompt/tool set and that a mutating bash command is blocked
  under unrestricted persona with the permission hook and sandbox mounted.
- Retired from the launcher: `assets/prepare-extension-runtime.mjs`,
  `assets/extension-runtime-baseline.json`, `test/extension-runtime.test.mjs`
  and the `pi-plan-mode` install closure in `assets/third-party-baseline.json`.
  The retired `third-party/narumiruna-pi-extensions` checkout, including its
  package-local dependency trees, and its module metadata were moved to the OS
  trash. It is no longer tracked, pinned by the reviewed baseline, read, or
  mounted. The launcher retains only the path string needed to recognize and
  replace legacy managed links in existing homes.
