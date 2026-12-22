# pi-agent

A zsh launcher that boots the `pi` coding agent with a self-contained home, a generated
model route and a deny/ask rule extension. Layout and behaviour: `README.md`.

## Goal

Replicate the [dsh-agent](https://github.com/darklinden/dsh-agent) launch contract on pi —
one command, endpoint declared in `.env`, one home per context, a deny/ask policy at the tool
boundary, pi's own TUI — with no DeepSeek Harness in the loop.

The definition of done is the numbered "usable" checklist under `## Goal` in `README.md`.
Treat it as the acceptance criteria for feature work here, and treat a DSH runtime dependency
(installing, linking, or invoking anything from `dsh-agent`) as a regression.

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.
For the DSH replacement workstream, start at `.scratch/pi-dsh-replacement/README.md`; it defines
the review gate, issue frontier, blocker edges and completion record before any implementation.

### Triage labels

The five canonical triage roles, each label string equal to its role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
