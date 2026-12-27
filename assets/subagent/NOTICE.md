# Vendored subagent extension and attribution

`assets/subagent/` is the upstream `subagent` example extension shipped inside
the installed `@earendil-works/pi-coding-agent` npm package, version `1.12.0`
(declared license `MIT`, author Mario Zechner; upstream repository
`https://github.com/earendil-works/pi`, directory `packages/coding-agent`,
source path `examples/extensions/subagent/`). The installed npm artifact ships
no separate LICENSE file, so `LICENSE` holds the MIT license text under the
author named in that package's `package.json`.

Files copied byte-for-byte from that path:

- `index.ts` — the extension entry (registers the `subagent` tool)
- `agents.ts` — user/project agent discovery and frontmatter parsing
- `agents/{scout,planner,reviewer,worker}.md` — default user-level agent definitions
- `prompts/{implement,implement-and-review,scout-and-plan}.md` — workflow prompt templates
- `README.md` — upstream usage documentation

Local adaptations (all other bytes are upstream):

- Each `agents/*.md` drops the upstream `model:` frontmatter line
  (`claude-haiku-4-5` / `claude-sonnet-4-5`). Those Anthropic models are not
  part of a pi-agent `.env` route; without the line the extension dispatches
  every child `pi` run with the parent session's current model
  (`<provider>/<model-id>`), which the launcher routes through `pi-agent`.
- `index.ts` confines every child working directory to the parent session
  working directory (real paths, must exist). The child `pi` derives its
  pi-sandbox workspace root from its cwd, so an unconfined `cwd` argument
  would widen the workspace-write boundary.
- `index.ts` disables project-local agents: `agentScope` values `project`
  and `both` are refused, and only `<home>/agents/*.md` are discovered.
  Upstream let the model toggle `confirmProjectAgents` and skipped the
  confirmation entirely without a UI, which conflicts with the launcher's
  `defaultProjectTrust: never` boundary.
- When the parent runs under the launcher's explicit mount (`--no-extensions`
  in argv), `index.ts` forwards the parent's `--agent-dir`, `--no-extensions`,
  every `--extension`, and `--no-skills` to the child, so the child loads the
  same managed extension set and no unmanaged home extension files.
- Nested delegation is bounded: the extension increments `PI_SUBAGENT_DEPTH`
  in the child environment and registers no tool at depth 1 or deeper.

Runtime notes owned by this repository:

- The extension is mounted as the managed shared link `40-pi-subagent.ts` in
  every home; the default agent definitions and prompt templates are mounted
  as managed symlinks under `<home>/agents/` and `<home>/prompts/`.
- Each child is a separate `pi --mode json -p --no-session` process that
  inherits `PI_CODING_AGENT_DIR` and the rest of the launcher environment, so
  it uses the same home, model route and managed extensions (permission deny
  rules, plan mode, sandbox, token speed) as the parent.
- The upstream README still describes the manual `~/.pi/agent` symlink install;
  in this repository the launcher owns those links.
