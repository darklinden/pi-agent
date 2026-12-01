# 0003. Generate the home; own only three settings keys

- Status: accepted
- Date: 2026-11-30

## Context

pi reads one agent directory (`--agent-dir`, also `PI_CODING_AGENT_DIR`): `settings.json`,
`models.json`, `mcp.json`, `auth.json`, `AGENTS.md`, `sessions/`, `extensions/`. The route
must follow `.env`, but the home also holds state pi itself writes (session history, auth,
saved project-trust decisions). Rewriting the whole directory on every boot would destroy
that state; leaving it alone would let `.env` and the home drift apart.

## Decision

`assets/prepare-home.mjs` runs on every boot and splits the files by ownership:

- `models.json` is **regenerated whole** from `.env` (one provider, `pi-agent`, with
  `apiKey: "$PIA_AUTH_TOKEN"`, so only the variable name lands on disk). The previous file
  is backed up under `backups/models/`.
- `settings.json` gets **three keys upserted** — `defaultProvider`, `defaultModel`,
  `defaultProjectTrust` — and nothing else is touched.
- `mcp.json` gets **one row upserted** (tavily, with `Authorization: Bearer ${TAVILY_API_KEY}`),
  or that row removed when `PIA_TAVILY=off`.
- Everything else in the home belongs to pi and is never written.

Writes are atomic (temp file + rename), mode `0600`, and skipped when the content already
matches, so a boot is idempotent.

## Consequences

- A hand-edited `models.json` is lost on the next boot — by design, `.env` is the source of
  truth; the backup is the escape hatch.
- User additions to `mcp.json` survive, because only the row the launcher owns is touched.
- The secret-free invariant is structural: there is no code path that writes a token value
  into the home, only `$VAR` / `${VAR}` references that pi interpolates at read time.
