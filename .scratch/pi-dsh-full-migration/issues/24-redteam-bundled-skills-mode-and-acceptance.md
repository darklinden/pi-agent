# Redteam bundled skills, mode scoping and full acceptance

Type: task
Status: needs-info
Blocked by: 19, 20, 21, 22, 23

## Outcome

Redteam is an explicit opt-in mode of pi-jailbreak with the 23 bundled skills, complete 64-tool surface, reports and evidence-based acceptance; it never leaks into other homes or modes.

## Scope

- Ship/sync reference 23 skills into `<agentDir>/redteam/skills/` with upstream disclosure/license; expose them only redteam mode via pi skill discovery, personal `<agentDir>/skills` first on collision; hide project/global external skills in mode. Ordinary modes do not see bundled redteam skills.
- Complete mode activation/switch UI under `/purge`/TUI, status/preflight, scoring/report and remaining integration hooks. Confirm manifest covers all 64 tools and 23 skills with evidence.
- Ensure no baseline bypass; redteam tools only active on explicit mode. State stays home; no DSH/web/panel/updater.

## Verification

Synthetic child/store fixture end-to-end for a harmless toy engagement, manifest exact counts/names, skill scope/precedence tests, permission+sandbox composition. Live offensive scanning is never part of automated tests; manual availability recorded honestly.
