# Blender session lifecycle, ownership and transactions

Type: task
Status: resolved
Blocked by: 08

## Outcome

Model-facing `blender_session` provides reference session discovery, ownership, grant/revoke/pause, presence and transaction snapshot/mark/rollback semantics.

## Scope

- Implement actions list/status/doctor/attach/claim/release/revoke/grant/pause/presence and session ownership checks against Gateway records in the home.
- Implement single-writer home lock/queue semantics and `txn` snapshot, mark, rollback behavior across the reference supported ops with scope restrictions and audit output.
- Preserve config-controlled write scope and stale/disconnected session behavior; never attach to or modify a user GUI without explicit proper ownership.

## Verification

Fake Gateway sessions/transactions exercise all actions, lock contention, revoked grants, pause/resume, snapshot rollback and error states. Real GUI only if available.

## Answer

Delivered on macOS the model-facing `blender_session` tool, the pi-owned Gateway session registry/ownership slice and the audited transaction surface for ticket 09. Real GUI Blender attachment remains unverified; no real addon or scene operation is claimed.

### Delivered

- **Session registry and ownership (`assets/blender/session.mjs`).** A pure ESM `SessionRegistry` ports the reference scope grammar (`exclusive`, `collection:NAME`, `prefix:NAME`, `object:NAME`), caller keys (host + session + agent) and the actions `list`, `status`, `doctor`, `attach`, `claim`, `detach`, `release`, `grant`, `revoke`, `grants`, `pause`, `resume`, `mark_read`, `presence` and `heartbeat`, plus the reference read/write gate helpers. Only a host-injected `main` caller can claim an unowned session (`owner_required` otherwise); another session gets `session_in_use`; ownership is keyed by host + session with a 120 s owner TTL/heartbeat; claims and visibility cover owner, attached agents and past claimants; a disconnected or non-ready user-gui instance releases owner/agents/grants/pause and reports `starting` or `stopped`. Grants have a 30 s TTL with scope overlap/conflict (`scope_conflict`) and coverage checks (`scope_required`); a revoked or expired grant no longer covers a write. Human pause (`human_paused`), human edit conflicts (`human_modified` → `mark_read`) and `human_action_required` for agent pause/resume are preserved.
- **Write gate.** `authorizeWrite` (and its `evaluateWriteGate`, `authorizeMainWrite`, `coveringGrant` helpers) answers the reference outcomes: main writes are implicit but conflict with a live grant held by another agent (`scope_conflict`); subagent writes require a covering grant (`scope_required`); `txn` writes always ask for `exclusive` regardless of any narrower `writeScope` in the body. `readGate` enforces the non-grant read rule (no session → `session_unavailable`, foreign owner → `session_in_use`).
- **Gateway integration (`assets/blender/gateway.mjs`).** The Gateway owns a `SessionRegistry`; addon `pause` and `human_edit` events update it, and a dropped connection calls `handleInstanceGone` before the next prune. Loopback `POST /lease` is the reference session action dispatcher (caller identity from `X-PI-*`/`X-DSH-*` headers only, never from payload fields; missing → 400 `caller_identity_required`, with reference-like status mapping 400/404/409/503); `POST /release`, `POST /txn` and `GET /txn/audit` are added; `GET /who` now returns the caller's visible `sessions` (none without caller headers). `gateway.sessionAction()` and `gateway.txnAction()` are the tool-facing paths. Existing `/health`, `/status`, `/doctor` and loopback Host/Origin gates are unchanged. The ticket-08 single-writer home lock stays the process-level writer gate; session-level single-writer is the per-instance owner gate (`session_in_use`), and no separate job queue is added (jobs are ticket 12).
- **Transactions (`assets/blender/txn.mjs`).** `TransactionService` and `dispatchTxnAction` implement the reference txn op set: `snapshot`, `restore`, `list`, `prune`, `mark`, `revert`, `marks`, `drop`, `help` (plus edit ops). Read ops (`list`, `marks`, `help`, `edit_status`) need only a visible session; write ops go through the same write gate with an `exclusive` scope. Every attempt — allowed or denied — appends a JSON line to `<home>/blender/txn/audit.jsonl` (`seq`, `at`, `caller`, `sessionId`, `op`, `args`, `decision`, `code`) and the response carries an `audit` block; `gateway.txn.readAudit()` / `GET /txn/audit` read it back. `gateway.runAddonTxn` builds the reference `K.api("workflow.txn").dispatch` execute_code LOOP call for a real addon; tests inject a `txnExecute` fake executor for the fake-Gateway snapshot/restore path.
- **Model-facing tool (`assets/blender/session-tool.mjs`, `assets/blender/extension.mjs`).** `pi.registerTool` now registers `blender_session` with the reference action enum and argument schema (`session_id`, `instance_id`, `kind`, `scopes`, target fields, `grant_id`, `ttl_ms`, `op`, `label`, `note`, `objects`, `keep`, `into`, `backup`, `force`). It validates required `session_id`/`scopes`/`grant_id`, maps snake_case args to the Gateway payload, and renders text for list/status/doctor/grants/presence/grant/revoke/mark_read/txn and `SESSION <action> failed · code · message` failures. `start`/`stop` answer `virtual_gui_not_allowed` in this slice (virtual-gui is ticket 17); no DSH/Cordis import.
- **Docs/tests.** README Blender session section and the test command line list the new suite; `test/blender-assets.test.mjs` includes the three new modules in its top-level file assertion; the extension test fake pi captures `registerTool` and asserts `blender_session`.

### Verification

| Command/check | Final result on macOS |
|---|---|
| `node --test test/blender-session.test.mjs` | 14 passed: scope grammar/overlap/cover; attach/claim ownership, visibility, `session_in_use` and `owner_required`; grant/revoke/scope conflict and expiry; disconnected-instance prune; human pause/resume; human_edit → human_modified → mark_read; presence/readGate; detach vs release; HTTP `/lease` action matrix and error states; addon pause/human_edit events; `/txn` write gate, audit and fake-scene snapshot→change→restore rollback; `blender_session` tool text/details for all actions |
| `node --test test/blender-*.test.mjs` | 43 passed, 0 failed |
| `node --test test/*.test.mjs` | 191 tests: 186 passed, 0 failed, 5 skipped solely because `pwsh` is unavailable |
| `node --check assets/blender/*.mjs test/blender-*.test.mjs`; `git diff --check` | passed |

Independent read-only Standards and Spec reviews ran on the working diff; their substantive findings were fixed and rechecked (txn writes always ask for `exclusive` and ignore a narrower body `writeScope`, an unknown txn op returns its audit block, HTTP caller identity comes only from `X-PI-*`/`X-DSH-*` headers, the missing completion record/platform table and the wrong audit path were corrected, and all txn ops and lease actions now have assertions). Remaining notes are non-blocking boundary/smell judgement calls. One parallel full-suite run hit the pre-existing flaky stale-lock contender test once; its isolated rerun and the immediate full-suite rerun passed.

### Limits

No real GUI Blender is available on this host slice: no GUI Blender session was launched, so real addon reverse-connect, real session attach/presence and the real `workflow.txn` addon execution path remain unverified. The transaction path was exercised with a fake Gateway executor only (snapshot, mutate, restore). Linux, WSL2 and native Windows remain unverified, and no full-migration completion is claimed.

### Completion record

- **Delivered slice and entry:** the `blender_session` model tool plus Gateway `POST /lease`, `POST /release` and `POST /txn` session ownership/transaction slice; entry points are `pi.registerTool` in `assets/blender/extension.mjs`, `BlenderGateway.sessionAction`/`txnAction` in `assets/blender/gateway.mjs`, and the delivered modules `assets/blender/session.mjs`, `assets/blender/txn.mjs`, `assets/blender/session-tool.mjs`.
- **Reference task and reviewed source/version/license:** ticket 09; behavior ported from the read-only `third-party/dsh-blender-plugin` at commit `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d` (package `3.1.0-alpha.2`, addon `2.1.1`, protocol `13`, BSD-3-Clause). No reference file or bundled asset was changed.
- **Prerequisites and data sent:** Node v26.15.0 on macOS arm64; no credentials, network, external service or real Blender process. Fixtures are synthetic gateway/addon sessions under `tmp/` and are moved to OS trash by `bin/trash`.
- **Exact commands and fixture setup:** `node --test test/blender-session.test.mjs` (14 passed, local port 0 gateway plus scripted WebSocket addon); `node --test test/blender-*.test.mjs` (43 passed); `node --test test/*.test.mjs` (191 tests: 186 passed, 0 failed, 5 skipped because `pwsh` is unavailable); `node --check assets/blender/*.mjs test/blender-*.test.mjs`; `git diff --check`.

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Darwin arm64, Node v26.15.0: all 14 new session/txn tests pass, all 43 Blender tests pass, full suite 191/186 pass/5 skipped; real GUI Blender session not launched, so that prerequisite remains not yet verified |
| Docker Linux | not yet verified | not run |
| WSL2 | not yet verified | not run |
| Native Windows | not yet verified | not run |

- **Open gaps / approved exceptions and decision references:** no approved exception. Real GUI Blender reverse-connect, real addon `workflow.txn` execution and real scene rollback remain not yet verified; the transaction path used a fake Gateway executor. Linux, WSL2 and native Windows were not run. Ticket boundaries: virtual-gui is ticket 17, Python kernel ticket 10, see/presence frusta ticket 11, jobs ticket 12, op catalog 14-16.
- **Next eligible ticket and remaining blockers:** ticket 10 (`10-blender-python-kernel-and-frame-callback.md`) is the next numbered ticket whose listed blocker 09 is now satisfied; tickets 11, 12, 13, 14 and 17 also have satisfied blockers, while 15-16 wait on 14 and later tickets keep their listed blockers and `needs-info` records.
