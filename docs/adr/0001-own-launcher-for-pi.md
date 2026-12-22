# 0001. Launch pi with an own launcher, not a fork of dsh-agent

- Status: accepted
- Date: 2026-11-30

This ADR records the original launch-contract boundary only. The broader user-capability
replacement scope is defined by [the replacement plan](../replacement-plan.md); this ADR's
initial non-goals (including preset takeover) do not exclude capabilities in that matrix.

## Context

`dsh-agent` boots the DeepSeek Harness TUI with its own home, endpoint route, PATH guard and
permission-rule plugin. We wanted the same launch contract for pi
(`@earendil-works/pi-coding-agent`): one command, one declared endpoint, one home per
context, one reviewable policy. Two shapes were possible — reuse `dsh-agent` and teach it a
pi mode, or write a launcher whose files are all its own and only borrow the structure.

## Decision

A self-contained launcher in this repository. It reuses `dsh-agent`'s *shape* (env file →
home files → mounted policy → `exec`), not its code paths: every file in the original
launch foundation was independently written or adapted, installable nowhere else and
depending on nothing from the `dsh-agent` runtime. This statement does not characterize
components added after this ADR.

Deliberately not carried over:

- the `dsh-pi-tui` link/rebuild — pi's TUI ships inside pi, there is no profile to link;
- the `wrong-cmd` PATH guard — deletion is a `deny` rule at the tool boundary, and `bin/trash`
  is the named deletion path;
- preset takeover — pi has no agent preset; `--model` / `--thinking` are the knobs.

## Consequences

- The two launchers can drift without breaking each other; there is no shared library to
  version.
- Fixes in `dsh-agent` do not arrive here automatically; the README's current
  launch-contract difference table and the broader capability replacement plan
  must be maintained separately.
- The permission layer had to be re-expressed for pi's seams (ADR-0004) instead of copied.
