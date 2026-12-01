# 0002. `PIA_` is the environment-variable namespace

- Status: accepted
- Date: 2026-11-30

## Context

`dsh-agent` reads `DDD_*`. A blind rename to `PI_*` would collide with pi's own variables:
pi reads `PI_CODING_AGENT_DIR`, `PI_OFFLINE`, `PI_SKIP_VERSION_CHECK`, and any future `PI_*`
it introduces would silently change launcher behaviour. The launcher and pi share one
process, so the namespaces must not overlap.

## Decision

Everything the launcher owns is `PIA_*`: `PIA_BASE_URL`, `PIA_AUTH_TOKEN`, `PIA_MODEL`,
`PIA_PROTOCOL`, `PIA_CONTEXT_WINDOW`, `PIA_MAX_TOKENS`, `PIA_HOME_NAME`, `PIA_HOME_ROOT`,
`PIA_WORKSPACE`, `PIA_PERMISSION`, `PIA_PERMISSION_RULES`, `PIA_PERMISSION_ENGINE`,
`PIA_PROJECT_TRUST`, `PIA_TUI_MODE`, `PIA_TAVILY`, `PIA_AGENTS_LINK`, `PIA_OFFLINE`,
`PIA_SKIP_VERSION_CHECK`, `PIA_DRY_RUN`.

`PI_*` is written only as an output: the launcher exports `PI_OFFLINE`,
`PI_SKIP_VERSION_CHECK` and `PI_CODING_AGENT_DIR` for pi and child processes, and `unset`s
the first two when they are off.

## Consequences

- A pi upgrade cannot collide with a launcher variable by accident.
- `.env` is not portable between the two launchers; `DDD_*` names are not accepted here.
- The `.env` file wins over ambient environment, matching `dsh-agent`, so a shell export
  cannot quietly override the declared route.
