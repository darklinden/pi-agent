# Purge unrestricted mode and complete slash/TUI surface

Type: task
Status: needs-info
Blocked by: 18, 19, 20

## Outcome

`unrestricted` selectable mode applies reference persona/prompt behavior while all pi safety baselines remain active, driven from `/purge` commands.

## Scope

- Implement unrestricted persona/prompt mode over enabled injection/boost/retry toggles; mode selection explicit and persisted per home/session as reference supports.
- Cannot disable pi-permission deny/ask, skip plan approval or bypass sandbox/OS permissions; no host edits/extra tools; do not map `hooksDenyBypass`.
- Complete `/purge status|on|off|show|edit|reset|rules|skills|preset|audit|backups|revert|usage|prune` commands/TUI dialogs; exclude installer/self-update/host patch/anchor/dsh-go/Web.

## Verification

Permission composition tests prove deny/ask and sandbox still hold under unrestricted; mode/persona/hook fixtures and command UX tests. No real jailbreak content execution required.
