# 0018. Unity, Photocraft and Tavily use native per-home MCP entries

- Status: accepted; the Plan-mode `/plan tools` detail is superseded by [ADR-0026](0026-plan-mode-uses-vendored-official-pi-example.md)
- Date: 2026-12-24
- Relates to: [0009](0009-home-owns-capability-set.md), [0014](0014-plan-and-workspace-write-from-third-party-extensions.md), [0017](0017-home-front-ends-prepare-locally-and-fail-loud.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

Pi reads MCP servers natively from each home's `mcp.json`, over stdio or streamable HTTP, and exposes their tools as `mcp__<server>__<tool>`. The reference Unity and Photocraft homes attach MCP rows, while current pi-agent only ships thin custom slices with three tools each.

## Decision

- Unity and Photocraft use pi native MCP through per-home `mcp.json` rows instead of custom tool slices. The old `assets/unity.ts` and `assets/photocraft.ts` tool wrappers leave the target surface.
- `pi-unity` owns only the `unityMCP` HTTP entry pointing at `http://localhost:18080/mcp`. It has no secret or environment lookup. Tools appear as `mcp__unityMCP__<tool>`; an Editor that is not running makes those tools unavailable without blocking boot.
- `pi-photocraft` owns only the stdio `photocraft` entry. Its command is `PHOTOCRAFT_CLI` when supplied, otherwise `<repo>/bin/photocraft-cli`; its arguments are `mcp --automation-read-root <root> --automation-write-root <root>`, where `<root>` is `DSP_MCP_ROOT` when set or the launch working directory. The reference launcher's executable and automation-root validation is retained. A missing or failing CLI loses those tools without blocking boot.
- Tavily keeps its native per-home behavior: `prepare-home.mjs` upserts the `tavily` row only when `TAVILY_API_KEY` is set and `PIA_TAVILY` is not `off`. `PIA_TAVILY=off` removes only that row from the selected home; other servers survive, and credentials remain `${TAVILY_API_KEY}` references.
- `prepare-home.mjs` writes only the entries belonging to the selected home and preserves other servers and user preferences.

## Consequences

Unity and Photocraft get full MCP tool coverage instead of the three-tool slice. Native MCP calls are outside the OS fence pi-sandbox places around built-in `bash`, `write` and `edit`. Under the retired plan-mode package, MCP tools required explicit `/plan tools` selection; the vendored official example does not provide that selector and instead preserves other active tools, so plan mode does not by itself restrict MCP tools. Both limitations are accepted tradeoffs.
