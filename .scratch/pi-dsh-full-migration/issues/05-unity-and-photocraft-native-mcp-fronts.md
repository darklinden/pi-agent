# Native Unity and Photocraft MCP homes with thin front ends

Type: task
Status: needs-info
Blocked by: 02, 04

## Outcome

`pi-unity` and `pi-photocraft` launch as isolated homes exposing native MCP tools via pi, without custom three-tool wrappers.

## Scope

- Upsert pure `unityMCP` HTTP entry `http://localhost:18080/mcp` only in `pi-home/pi-unity`; tool naming follows pi `mcp__unityMCP__<tool>`.
- Upsert `photocraft` stdio entry only in `pi-home/pi-photocraft` using `PHOTOCRAFT_CLI` or repo `bin/photocraft-cli` and paired automation read/write args from `DSP_MCP_ROOT` or cwd; retain reference executable/root validation.
- Retire old `assets/unity.ts`, `assets/photocraft.ts` slices and their implementation wrappers/mounts. Preserve unrelated mcp servers.
- Add `bin/pi-unity` and `bin/pi-photocraft` thin local-only fronts; missing shared plumbing fails loud; editor/CLI absent only loses tools.

## Verification

Fixture mcp rows and dry-run per-home argv; native MCP connection only with available fake/real servers; validate missing backend does not block boot. Record macOS/Linux runtime states separately.
