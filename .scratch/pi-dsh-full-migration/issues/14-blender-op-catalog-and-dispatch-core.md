# Blender op catalog and dispatch core

Type: task
Status: resolved
Blocked by: 09

## Outcome

`blender_op` supports reference `catalog`, family/op discovery and validated dispatch infrastructure for all 36 families/239 ops.

## Scope

- Port the authoritative reference catalog with stable family/op names, schemas, caps/write scope and catalog filtering/pagination.
- Implement action dispatch, ownership/session checks, errors, `loop`/`opt`/`preset` plumbing and generic result shaping.
- Seed the first vertical modeling family group and establish a coverage manifest so every one of the 239 ops is tracked to a delivering ticket without silently dropping any.

## Verification

Snapshot manifest asserts 36 families/239 ops names and schemas against reference; fake Gateway covers catalog/loop/opt/preset/error dispatch. No op can be marked delivered without behavioral fixture.

## Answer

Delivered on macOS: the `blender_op` catalog, filtering/pagination, action routing, ownership/session/write-scope gates, structured failures and receipt.v2 result shaping, plus the first fixture-backed vertical family (`fix`, four ops). The authoritative catalog is complete for discovery and coverage tracking; only those four ops are marked delivered. The other 235 ops remain pending under tickets 15/16 and are not claimed as behaviorally delivered.

### Delivered

- **Authoritative catalog (`assets/blender/op-catalog.mjs`, `assets/blender/contracts/`, `assets/blender/manifest.json`).** Four unmodified reference contracts (`catalog.json`, `tools.json`, `op-policy.json`, `dispatch.json`, revision `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d`, package `3.1.0-alpha.2`) are recorded by SHA-256 and byte count in the `op-contracts` manifest component (BSD-3-Clause). Runtime exports 36 families, 239 entries, 238 unique full names (`help` exists in both `contract` and `montage`), 25 `blender_op` parameters, policy sets, effective caps and globally ordered route matches. `ext_mesh_check` is correctly read-only/session-free; global route matching sends `help` to the contract fallback rather than inheriting the montage family route. Catalog supports family/op/query/capability/write-scope/requires-session/tool filters, `families`/`ops` views, `limit`/`offset` or `page`/`page_size` pagination, full detail and structured invalid-parameter errors with suggestions.
- **Tool and Gateway dispatch (`assets/blender/op-tool.mjs`, `assets/blender/op-gateway.mjs`, `assets/blender/extension.mjs`, `assets/blender/gateway.mjs`).** Registers `blender_op` with `help`, `plan` (default), `loop`, `opt` and `preset`; local argument/action validation precedes host access. Gateway exposes `POST /plan|/loop|/opt|/preset`, derives caller identity from headers, normalizes catalog/help locally and dispatches module calls through the bundled Python runtime and a correlated `LOOP` result. Read-only/session-read paths require a ready owned session; writes require authorization and the declared exclusive scope. Ambiguous multiple ready sessions fail with `session_ambiguous`; foreign, non-ready, paused, human-modified and scope-narrowing situations fail structurally without fallback. `dry_run` is explicitly local argument inspection with no session resolution, authorization or Blender dispatch. Host-local vision, orchestration, specialized route kinds and `loop target=session` return structured unavailable/unimplemented failures, never a success receipt. Logical addon failures mark the tool result as error while preserving the receipt verdict.
- **Response shaping and safety (`assets/blender/op-response.mjs`, `assets/blender/python-kernel.mjs`).** Normalizes JSON-shorthand args/spec/data and preset fields, emits receipt.v2 envelopes within the 2 KiB budget, clips plan text at 12,000 characters, reports verdicts/defects/next actions/provenance, and formats loop/opt/preset results. Image attachment reads only PNG signatures, honors explicit `attach_images`, defaults for the reference ops, caps inline images at two and the configured byte budget, and reports broken/over-budget files without claiming attachment. Recursive secret scrubbing covers displayed text, nested structured details, Gateway results and transport failures without truncating ordinary long results.
- **Coverage and the `fix` vertical (`assets/blender/op-coverage.json`, `assets/blender/op-fixtures.json`).** Coverage assigns all 239 entries to owner tickets: 4 delivered by ticket 14, 97 owned by ticket 15 and 138 by ticket 16 (235 pending, no fixture). Effective cap split is 100 read-only and 137 write. The delivered `fix` ops are `fix_repair`, `fix_decimate`, `fix_selftest` and `fix_help`, each linked to a fixture whose declared response was captured from real bundled `geometry.mesh_fix.dispatch` execution in macOS Blender 4.5.4 LTS (`--background --factory-startup`). Automated Gateway tests replay those captured responses through a scripted addon, verifying transport/route/gates/shaping, not a live GUI addon.

### Verification

| Check | Result |
|---|---|
| `node --test test/blender-op.test.mjs` | 14 passed, 0 failed: contract bytes/schema/policy/routes, coverage/fixture invariants, gate-mode matrix, catalog pagination/filter/errors, pure shaping/redaction/attachments, tool local validation, fake and real loopback Gateway dispatch, HTTP gates, logical failures, ambiguous sessions and narrow-grant bypass regression |
| Full `node --test test/*.test.mjs` | 268 tests: 263 passed, 5 skipped (existing PowerShell-only cases because `pwsh` is unavailable), 0 failed |
| `node test/smoke.mjs` | `ALL PASS` |
| Syntax and whitespace | `node --check` on changed/added JS modules and `git diff --check` passed |
| Real bundled runtime capture (macOS) | Blender 4.5.4 LTS headless, `--background --factory-startup`, invoked `geometry.mesh_fix` `help`/`selftest`/`repair`/`decimate`; observed JSON is recorded in `op-fixtures.json` |

### Platform and residual scope

- Real GUI Blender reverse-connect, GUI addon execution and interactive human pause/editing were not verified; the live Gateway tests use a protocol-13 scripted WebSocket addon, while the real-runtime capture above is headless.
- Linux, WSL2 and native Windows remain unverified; PowerShell-only repository tests are skipped on this macOS host.
- 235 catalog ops remain pending with explicit ticket ownership and no delivered claim. Vision/host-local handlers, host-orchestrated shape search, specialized montage/motion/render/view/deliver/qc-render routes and the persistent headless loop worker are intentionally unimplemented here and return structured non-success responses. Generic module dispatch plumbing exists for fixture-backed and future ops but does not substitute for their missing behavioral fixtures.

The read-only Standards/Spec reviews identified ambiguous multi-session selection, ineffective exclusive-scope enforcement for narrow grants, secret retention in structured details, misleading dry-run wording and synthetic fixtures; each was fixed with regression coverage and re-verified above.
