# Blender render and headless background jobs

Type: task
Status: needs-info
Blocked by: 08

## Outcome

`blender_run` is the sole job entry for GUI render jobs and addon-independent headless Blender jobs, collecting logs and rendered frames.

## Scope

- Implement submit/status/wait/collect/cancel/list/tune for kinds render/headless, immediate job id return, bounded output/log/artifact collection and cancellation process-tree behavior.
- Headless path discovers installed Blender executable, runs scripts against fresh background process without addon dependency, captures frames; GUI render uses Gateway session.
- Persist job state under home; one home's jobs never visible elsewhere. Handle timeouts/failure/cancel cleanup without losing user artifacts.

## Verification

Fake workers/Gateway test lifecycle, races, wait timeout, logs/frames, cancel and tune. Real Blender headless smoke only when installed; record prerequisite if absent.
