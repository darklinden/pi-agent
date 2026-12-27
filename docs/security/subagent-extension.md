# Vendored subagent extension review

Review date: 2026-12-26. Scope: the shared `40-pi-subagent.ts` capability and
its bundled home files. This record is separate from
`docs/security/adapted-plugins.md`, whose tracked digest is pinned by the
migration audit and must not be edited.

- Source: the installed `@earendil-works/pi-coding-agent@1.12.0` npm artifact
  (`examples/extensions/subagent/`), MIT declared in its `package.json` with
  author Mario Zechner. The npm artifact ships no LICENSE file; `assets/subagent/LICENSE`
  holds the MIT text and `assets/subagent/NOTICE.md` records the provenance,
  upstream path and the byte-for-byte file list.
- Vendored files: `index.ts`, `agents.ts`, `agents/{planner,reviewer,scout,worker}.md`,
  `prompts/{implement,implement-and-review,scout-and-plan}.md` and `README.md`.
  The only content adaptation is dropping the upstream `model:` frontmatter line
  from each `agents/*.md` (`claude-haiku-4-5` / `claude-sonnet-4-5` are not part
  of a pi-agent `.env` route); children inherit the parent model through
  `--model <provider>/<model-id>`. Security-relevant adaptations in
  `index.ts`: (1) child working directories are confined to the parent session
  working directory via `realpath`, so `cwd` cannot move the child's
  pi-sandbox workspace root; (2) project-local agents are disabled — any
  `agentScope` other than `user` is refused, so neither `agentScope` nor
  `confirmProjectAgents` can load repo-controlled prompts without UI approval;
  (3) when the parent argv carries `--no-extensions`, the child receives the
  same `--agent-dir`, `--no-extensions`, `--extension` list and `--no-skills`,
  so unmanaged home extension files are never auto-discovered and
  `PIA_PERMISSION=off` / redteam skill scoping stay consistent; (4) the child
  environment sets `PI_SUBAGENT_DEPTH` and the extension registers nothing at
  depth 1 or deeper, so nested delegation is bounded to one level.
- Mount: `assets/home-extensions.mjs` registers the shared link
  `40-pi-subagent.ts` → `assets/subagent/index.ts` in every home and managed
  file links `<home>/agents/*.md` and `<home>/prompts/*.md`. Validation requires
  the extension source plus every runtime dependency (`agents.ts`, the four
  agent files, the three prompt files, LICENSE and NOTICE) before any mount, so
  a missing or partially copied tree fails launch before writing home state.
  Conflicts at managed names are backed up under `backups/agents/` or
  `backups/prompts/`, matching the existing extension and skill rules. The
  home directory is not committed; first launch creates these links through the
  shared launcher and every thin front, which all call the same manager.
- Behavior and residual risk: the extension registers a model-facing `subagent`
  tool and executes a separate `pi --mode json -p --no-session` child per task
  with `--append-system-prompt` and `--tools` restrictions from the selected
  agent definition. The child inherits `PI_CODING_AGENT_DIR` and the launcher
  environment, so it resolves the same home, model route and auto-discovered
  home extensions (permission deny/ask rules, plan mode, sandbox, token speed).
  Only home agents (`<home>/agents/*.md`) are discoverable; project
  `.pi/agents` are never read. As with every pi extension it runs with
  the user's OS permissions; `pi-sandbox` confines tool calls, not extension
  code. The child writes its temporary prompt file under `os.tmpdir()` as
  upstream does. No network fetch, install step or dependency beyond the host
  pi packages and `typebox` is introduced.
- Tests: `test/subagent-mount.test.mjs` covers every-home mount, idempotence,
  dry-run planning, user-file conflict backups and incomplete-tree refusal;
  `test/home-mount.test.mjs`, the front suites and
  `test/home-runtime-smoke.test.mjs` cover the shared argv order, mounted home
  links and real offline pi boot.
