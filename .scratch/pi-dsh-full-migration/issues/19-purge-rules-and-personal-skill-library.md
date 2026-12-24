# Purge home-owned rules and personal skill library

Type: task
Status: needs-info
Blocked by: 18

## Outcome

Purge manages multiple rule documents and safely imports/lists/deletes home personal skills without touching project/global context.

## Scope

- Rule store `<agentDir>/purge/rules/`, default prompt separate; create/list/enable/disable/delete; only enabled docs injected via hook. Never edits project AGENTS/CLAUDE or global pi state.
- Skill library imports folder/ZIP stored or Deflate/TAR/TGZ after path traversal/links/non-regular/size/count checks; install only into `<agentDir>/skills/`. List/delete only managed/displayed home skills; deletion OS trash.
- Commands/TUI dialogs for rule and skill operations; validate malformed archives without partial install. Red-team bundled skills excluded here.

## Verification

Synthetic rules and harmless archive fixtures: enable/disable ordering, traversal/symlink/oversize/entry-count rejection, atomic install, isolation from project/global dirs and trash deletion.
