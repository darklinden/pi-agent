# 0014. Plan and workspace-write come from third-party pi extensions over the existing rule table

- Status: accepted; Plan-mode implementation superseded by [ADR-0026](0026-plan-mode-uses-vendored-official-pi-example.md), while `workspace-write` and the rule-table baseline remain in force
- Date: 2026-12-24
- Relates to: [0007](0007-mode-layer-on-top-of-the-table.md), [0012](0012-dsh-only-plugin-sources-are-tracked-for-adaptation.md), [0013](0013-two-mode-permission-layer.md), [GLOSSARY.md](../../GLOSSARY.md)
- Amended by: [0026](0026-plan-mode-uses-vendored-official-pi-example.md)
- Supersedes: [0013](0013-two-mode-permission-layer.md)

## Context

ADR-0013 chose a self-built two-mode permission layer plus a separate CC-format global permission file. The maintainer reviewed third-party pi extensions and chose dedicated implementations for the two modes. The existing `assets/permission-rules.json` is active and is sufficient as the permission baseline, so a second CC-format permissions file is not wanted.

## Decision

- **Plan mode** uses `@narumitw/pi-plan-mode` for the planning workflow, plan display, review and explicit approval.
- Plan mode uses the package's built-in reviewed read-only shell policy (`bash`/`powershell` limited to safe commands; no custom `safeSubcommands` trust override). Native `write`/`edit` may only change the managed Markdown draft under `<Pi agent directory>/pi-plan-mode/drafts/<workflow-uuid>/plan.md`; no project plan directory is added. Other mutations are denied until approval or a switch out of plan mode.
- Implementation starts only after the user approves the reviewed plan. It then runs in `workspace-write`.
- **`workspace-write`** is the default mode and uses `@yandy0725/pi-sandbox` for OS-level confinement: the workspace, session temp dir and configured extra roots are writable, everything else is read-only, and failure is fail-closed. The sandbox package's other shipped modes (`read-only`, `danger-full-access`), `/permission` switching and model-initiated one-shot escalation approval are accepted as shipped.
- The sandbox's `extensionSettings.pi-sandbox.extraWritableDirs` contains exactly each home's `<Pi agent directory>/pi-plan-mode/drafts` directory, created during home preparation, so managed plan draft writes succeed. The accepted tradeoff is that the sandbox also permits writes under that drafts root outside plan mode; the plan extension still permits only the active exact `plan.md` path while planning.
- `assets/permission-rules.json` remains the sole built-in deny/ask permission baseline. No CC-format global permission file, no CC-style wildcard layer and no per-home permission file symlink are added. `picc-permission-modes` stays removed as a runtime dependency.
- The old picc runtime surface is removed: the `third-party/picc-permission-modes` submodule definition and mount, `assets/permission-modes.json`, and the launcher environment switches `PIA_PERMISSION_MODES`, `PIA_PERMISSION_MODE` and `PIA_THINKING_CYCLE_KEY`. Existing directories in current homes are not auto-deleted; they are backed up/reported or ignored and never mounted.
- Both third-party extensions are shared plumbing mounted for every home from pinned submodules with locked dependencies, as decided in [ADR-0015](0015-third-party-pi-extensions-are-pinned-submodules.md).
- `@deepseek-ai/node-addon-system` is accepted only as a transitive dependency of the pi sandbox plugin, a generic Landlock/flock native primitive. pi-agent must not import or invoke it directly, and it is not a DSH runtime dependency.
- Current `@yandy0725/pi-sandbox` 2.2.0 has no Windows backend; Windows workspace confinement is recorded as unsupported/unverified, not passed.

## Consequences

The CC-format file and the self-built mode layer from ADR-0013 are dropped. The launcher mounts the two extensions explicitly in sorted home-symlink order; the exact command/flag mapping remains a spec detail. The built-in rule table continues to apply alongside the plan and sandbox layers; plan approval cannot override its deny/ask verdicts.
