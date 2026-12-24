# Blender op catalog and dispatch core

Type: task
Status: needs-info
Blocked by: 09

## Outcome

`blender_op` supports reference `catalog`, family/op discovery and validated dispatch infrastructure for all 36 families/239 ops.

## Scope

- Port the authoritative reference catalog with stable family/op names, schemas, caps/write scope and catalog filtering/pagination.
- Implement action dispatch, ownership/session checks, errors, `loop`/`opt`/`preset` plumbing and generic result shaping.
- Seed the first vertical modeling family group and establish a coverage manifest so every one of the 239 ops is tracked to a delivering ticket without silently dropping any.

## Verification

Snapshot manifest asserts 36 families/239 ops names and schemas against reference; fake Gateway covers catalog/loop/opt/preset/error dispatch. No op can be marked delivered without behavioral fixture.
