# Blender persistent Python kernel tool

Type: task
Status: needs-info
Blocked by: 09

## Outcome

`blender_py` executes Python in the persistent GUI session kernel and returns text plus a frame when `see=true`.

## Scope

- Adapt reference kernel lifecycle/reset/timeout/output handling and persistent namespace semantics over Gateway.
- Require a properly owned GUI session; reject headless fallback for `blender_py` consistent with reference.
- Return frame as pi-supported image content/path with bounded inline budget; preserve errors/truncation behavior.

## Verification

Fake addon/kernel fixtures assert state persistence across calls, isolation/reset, timeout/error handling, `see` frame callback and no GUI-session error. Real kernel optional.
