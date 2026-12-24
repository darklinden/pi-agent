# Deterministic per-home mount and default pi-agent home

Type: task
Status: needs-info
Blocked by: 01

## Outcome

`bin/pi-agent` boots the minimal default home with exactly the shared plumbing, explicit deterministic extension order, home-local settings and fail-loud behavior.

## Scope

- Add `--no-extensions` mounting from managed `pi-home/<home>/extensions/` links in permission-first order (permission hook, plan mode, sandbox, capability). Reconcile managed links; back up/report real conflicts; fail on broken/unknown links.
- Extend prepare-home to create the home's plan drafts root, set sandbox settings with only that root in `extensionSettings.pi-sandbox.extraWritableDirs`, default `workspace-write`, and upsert only home-owned MCP rows while preserving other state.
- Keep the default home free of Blender/Unity/Photocraft/SillyTavern/purge. No DSH path fallback. Missing shared plumbing or deps fails before launch.
- Make `PIA_DRY_RUN=1` expose the final ordered argv without writing any file; retain unrelated user settings and backup behavior.

## Verification

Synthetic home fixtures assert default membership, ordering, conflicts, broken links, fail-loud, prepare-home idempotence and no writes on dry-run. macOS offline boot smoke plus honest platform states.
