# 0005. The rule engine is a submodule of its own repository

- Status: accepted
- Date: 2026-12-01 (supersedes the vendored copy recorded in `PROVENANCE.md`)

## Context

The evaluator (`parseRules` / `evaluate`, the shell analyzer, the surface mapper) comes from
`dsh-permission-rules`. The upstream repository is private, so the first delivery copied
`lib/`, `test/`, `package.json`, `README.md` and `LICENSE` into `third-party/permission-rules`
and wrote a `PROVENANCE.md` by hand.

That copy later became a public repository of its own,
`github.com/darklinden/pi-permission-rules`, with the naming moved from `dsh-` to `pi-` and
the README repointed at the `tool_call` seam. Two copies with the same code and different
names is the failure mode this ADR removes.

## Decision

Consume the engine as a git submodule at `third-party/pi-permission-rules`
(`.gitmodules`, https URL). The launcher and the extension default to
`third-party/pi-permission-rules/lib/rules.js`; `PIA_PERMISSION_ENGINE` still overrides it.

Inside that repository:

- `lib/index.js` — the original cordis plugin — is kept but marked `@deprecated` and exported
  as `@darklinden/pi-permission-rules/legacy`; pi does not load it.
- `PROVENANCE.md` there records the dsh commit it was renamed from, not a copy operation.
- Its `test/shipped-rules.test.mjs` compares its fixture against this repo's
  `assets/permission-rules.json`, so the two tables cannot drift silently. The test skips
  when the submodule is checked out on its own.

## Consequences

- A fresh clone must run `git submodule update --init`; without it the launcher reports the
  engine as missing and the extension fails closed on the effectful tools.
- Updating the engine is `git -C third-party/pi-permission-rules pull` plus a gitlink bump,
  not re-copying files.
- The split is asymmetric on purpose: the engine stays policy-free, and the six rules that
  constitute the policy live in this repository.
