# Blender, Unity and SillyTavern integrations

Ticket 10 adds an opt-in application entry, `bin/pi-agent-apps`, and three
repository-owned integrations. It does not install Blender, Unity, a third-party pi
package, or any DSH code. The SillyTavern normalization and macro portions are adapted
from an MIT-licensed reference plugin; its notice is retained in
`assets/sillytavern.LICENSE.txt`.

The entry is a small POSIX `sh` wrapper. It preserves the shared launcher's leading
argument semantics while adding `--extension` arguments for Blender, Unity and
SillyTavern, in that order. A leading bare home name such as `work` stays first, so
the launcher selects that home and the extensions follow it in the remaining pi
arguments. With no arguments or with a leading session option, the extensions are
prepended and the caller's arguments follow in their original order. Leading
passthrough commands (`install`, `remove`, `uninstall`, `update`, `list`, `config`,
`auth`, `mcp`) and `-h`, `--help`, `-v`, `--version` are handed to the shared launcher
unchanged; as before, those invocations do not mount session extensions. Thus
`pi-agent-apps work --thinking high "prompt"` selects the `work` home rather than
sending `work` as part of the prompt. The shared launcher is not modified, and
`pi-agent` without the wrapper does not mount these tools.

| Integration | pi extension | Local implementation | External prerequisite |
|---|---|---|---|
| Blender | `assets/blender.ts` | `assets/blender.mjs`, `assets/blender-bridge.py` | Blender >= 4.2.0; verified with 4.5.4 LTS |
| Unity | `assets/unity.ts` | `assets/unity.mjs`, `assets/unity-bridge/PiAgentUnityBridge.cs` | Unity Editor 2021.3.x; verified with 2021.3.40f1 |
| SillyTavern | `assets/sillytavern.ts` | `assets/sillytavern.mjs` | None; a trusted AI Response Configuration JSON file |

Missing applications do not prevent the launcher or the other integrations from
starting. The affected tool returns `isError: true` with a structured code such as
`missing_app` or `missing_editor`. An unsupported installed version returns
`unsupported_version`. No prerequisite is downloaded or installed at startup.

## Blender

**Input and visible outcome.** The extension exposes four tools:

| Tool | Effect |
|---|---|
| `blender_status` | Starts the private background bridge and reports its Blender version. |
| `blender_scene_info` | Lists objects, types, locations, rotations and scales in the disposable scene. |
| `blender_create_primitive` | Creates one named `CUBE`, `SPHERE`, `CYLINDER`, `CONE` or `PLANE` at a finite bounded XYZ location and optional positive XYZ scale. |
| `blender_save_scene` | Saves that scene as a new workspace-relative `.blend` file and returns the verified artifact size and path. |

This is an isolated headless Blender session with its own factory-empty scene, not
an attachment to a running Blender window. It does not open an existing `.blend`, run
render jobs, execute user Python or edit arbitrary scene properties. Each bridge
process is disposable. A later pi session starts with a new empty scene; persist work
with `blender_save_scene`.

**Executable resolution.** `PIA_BLENDER_PATH` is authoritative when set; a missing
configured path fails with `missing_app`. Otherwise macOS checks
`/Applications/Blender.app/Contents/MacOS/Blender`, and all hosts search `PATH` for
`blender`. Flatpak is not invoked. Blender must report a version >= 4.2.0. Version
4.5.4 LTS is installed and exercised on the macOS host; other versions in the
supported range and Linux-installed Blender remain unverified.

**Protocol and confinement.** Node starts the executable directly without a shell as
`Blender --background --factory-startup --python assets/blender-bridge.py`. Requests
and marked response lines travel over stdin/stdout, so Blender's ordinary console
output is not treated as a response. Both Node and the Python worker enforce the
action allowlist, primitive allowlist, name syntax and numeric bounds. Duplicate
object names are rejected. There is no general Python or expression action.

`output_path` must be relative, contain no parent/current/empty segments, name a
visible `.blend` file, and have existing non-symlink parent directories whose real
path stays inside the process working directory. Every existing parent component is
inspected with `lstat`; a symlink is rejected even when it points to a directory
inside the workspace. Existing outputs, including symlinks, are never overwritten.
Blender saves to a random private staging file in that same directory;
after verifying a non-empty regular file, Node publishes the target with an exclusive
hard link and removes staging. A failure or timeout returns an error, not a successful
artifact. The default request timeout is 30 seconds. These checks protect against
ordinary path escapes and accidental overwrites; they are not an OS sandbox against a
different process concurrently renaming directories.

**Permissions and data flow.** Blender runs as the invoking user with that user's
filesystem permissions and inherits the launcher environment, including any provider
credentials present there. Install only a trusted Blender build. The adapter itself
makes no network request, adds no telemetry and reads no provider credential. Its
stdout parser accepts only marked JSON records and errors contain bounded status
messages, not environment contents.

**Failure evidence.** Tests cover a missing configured executable, an unsupported
version, a bridge that exits before handshake, a stalled bridge that times out, and
invalid inputs. A mock executable exercises the line protocol on both hosts; mock
success is not counted as installed-app evidence. On macOS the real installed Blender
created `PIA_Disposable_Cube` at `[1.25, -2, 3.5]` with scale `[1, 2, 3]`, saved a
non-empty `.blend`, and a separate Blender process opened that file and independently
read back the same mesh name and transform. This proves a persisted Blender result,
not merely bridge connectivity.

## Unity

**Required tasks and visible outcome.** The reviewed reference adds only an MCP row
for a localhost Unity server; it does not supply a bridge. The VRChat package is not
a generic replacement. Ticket 10 therefore defines two approved editor tasks and
implements one action for each:

| Required task | Tool / action | Effect |
|---|---|---|
| Inspect a project scene | `unity_scene_info` / `inspect_scene` | Launches a real isolated batch Editor, opens an existing `Assets/.../*.unity` scene and reports object names, coarse types, positions and scales. Read-only. |
| Create and persist a primitive | `unity_create_primitive` / `create_primitive` | Opens the target scene or creates a new empty scene at that path, creates one uniquely named built-in primitive, marks dirty and saves. Reports success only after `SaveScene` succeeds. |

`unity_project_status` checks prerequisites without launching the Editor: resolved
editor version, project structure, matching project version and installed bridge.
Primitives are `CUBE`, `SPHERE`, `CAPSULE`, `CYLINDER`, `PLANE` and `QUAD`. Position
must be a finite XYZ vector in `[-10000, 10000]`; optional scale must be positive and
at most `1000` per axis. Names follow the same 1–64 character allowlist as Blender.
Duplicate names in root or child objects return `object_exists`. There is no arbitrary
C# execution, component editing, build, test-runner, MCP or VRChat-specific action.

**Version and project prerequisites.** `PIA_UNITY_EDITOR`, then `UNITY_PATH`, selects
an executable explicitly. On macOS without either variable, supported 2021.3.x
entries under `/Applications/Unity/Hub/Editor` are considered; unsupported entries do
not mask a supported one. Other hosts search `PATH` for `unity-editor`, `Unity` or
`unity`. The tested host has Editor `2021.3.40f1`; other patches in the supported
series are accepted by the version check but unverified.

The project must be an existing real directory contained by the pi process working
directory. Containment is checked on the canonical `realpath`, so a workspace symlink
that resolves to an external project is rejected. It needs `Assets/`,
`ProjectSettings/`, `Packages/`, valid
`Packages/manifest.json` and an `m_EditorVersion` in
`ProjectSettings/ProjectVersion.txt`. A project version different from the resolved
editor returns `project_version_mismatch`; projects are never upgraded silently.
Scene paths must be normalized `Assets/.../*.unity` strings; traversal, absolute
paths, symlink scenes and missing parents are rejected. Inspection requires the scene
to exist; creation may create a missing scene file at an allowed path.

The reviewed C# bridge source is
`assets/unity-bridge/PiAgentUnityBridge.cs`. **Install it per project** by copying it
to `Assets/Editor/PiAgentUnityBridge.cs`; the adapter does not copy it automatically.
Without it, status and actions return `bridge_missing`. The bridge is repository
authored for this ticket, uses only Unity Editor APIs, and accepts only the two
actions above. It validates its inputs again inside the Editor, uses `JsonUtility` for
the bounded request/response, and writes a structured failure response for rejected
actions rather than reporting success.

**Invocation, permissions and data flow.** Node runs the selected Editor directly
without a shell: `-batchmode -quit -nographics -projectPath <root> -executeMethod
PiAgent.UnityBridge.Run -piAgentRequest <file> -piAgentResponse <file> -logFile <file>`.
Request, response and log live in a random run directory under
`<workspace>/tmp/pi-agent-unity/`; the adapter removes its known temporary files and
empty run directory on success and failure. The Editor still creates its normal
`Library/`, `Logs/`, `Temp/`, `UserSettings/` and possible package lock files inside
the project.

The Editor runs with the user's full filesystem/process permissions and inherits the
launcher environment. Opening a Unity project can compile and run project-provided
Editor scripts and package hooks, so use only trusted projects and Editors. The
adapter adds no network call or telemetry and sends no credential; Unity itself may
perform license or package-resolution behavior according to the installed Editor and
project configuration. Logs are deleted with the run rather than returned or
uploaded. The default action timeout is 180 seconds; a timeout, cancellation, spawn
error or missing response is reported as `editor_timeout`, `aborted`,
`missing_editor` or `editor_failed`.

**Installed-app evidence.** macOS ran the real Unity 2021.3.40f1 Editor in batch mode
with the bridge installed in a disposable project. One invocation created and saved
a cube at `[1.25, -2, 3.5]` with scale `[1, 2, 3]`; a separate Editor process reopened
the scene and read back the root object's name, `MESH` type and transforms. Another
invocation rejected the duplicate name with `object_exists`. This verifies actual
project persistence. Node-only Linux tests cover only mocked CLI protocol, validation
and failure classification because no Unity Editor is installed there.

## SillyTavern

**Approved document scope.** This integration imports a SillyTavern **AI Response
Configuration** JSON object: `prompts`, `prompt_order`, `temperature` and the output
token limit (`maxTokens` or `openai_max_tokens`). It is not a character-card,
worldbook, regex-script, group-chat or chat-history importer. Character Card V2,
worldbook/entry-map and chat-shaped documents are explicitly rejected; unrelated
fields in a valid AI preset are discarded during normalization and never written to
state. Malformed JSON, non-object roots, presets missing both recognized prompt
arrays, and presets with no prompts at all also fail before state is changed. A
non-empty `prompt_order` alone is insufficient when no normalized prompt exists, even
if the order contains entries or sampling values.

Normalization follows the reviewed reference plugin:

- Up to 2000 prompts are considered. Identifier falls back from a trimmed
  `identifier` to `name` to `prompt-<n>`; duplicates get `#2`, `#3`, and so on.
  Prompt names, roles, injection metadata and default-enabled flags are normalized;
  `marker` is true only for literal `true`. Content is text-bounded to 2,000,000
  characters.
- Up to 32 order groups and 2000 entries per group are accepted from `entries` or
  `order`. An entry is an identifier string or `{identifier, enabled}`. Unknown,
  empty and duplicate identifiers are dropped; `enabled` defaults to true. With no
  order groups, prompts retain source order and prompt-level `enabled` applies.
- Temperature accepts a finite number or numeric string and clamps to `0..2`; tokens
  use `maxTokens ?? openai_max_tokens`, truncate to an integer and clamp to
  `1..2,000,000`. Missing or invalid values remain unset. Other sampling fields are
  normalized only as inert metadata and are never applied.
- Macro expansion follows the reference's three passes and recursion bound: comments
  and `{{trim}}` are removed, `setvar`, `getvar`, `addvar`, `incvar`, `user` and
  `char` are recognized, and unknown macros remain visible. Imported `user` and
  `char` values are empty, so those macros normally remain unexpanded.

The active prompt is assembled from the first selected order group only. Disabled
entries, markers, empty content and duplicate entries are skipped. Each remaining
trimmed content block receives a `## <name or identifier>` heading. The complete text
is headed `# SillyTavern AI preset: <name>` and the fixed explanation that the
following is user-authored guidance imported from a SillyTavern AI preset. Other
character/order groups are not merged, prompts are not injected at arbitrary
conversation positions, and SillyTavern regex/range features are not emulated.

**Import entry points and state.** There is deliberately no model-callable tool that
edits system instructions. A person imports by any of these routes:

1. `/sillytavern-import <path>` inside a pi session using the extension.
2. `PIA_SILLYTAVERN_PRESET=<trusted.json>` in the environment when the extension
   loads. This automatic startup import can be disabled with
   `PIA_SILLYTAVERN_IMPORT=off`. A failed configured import logs a bounded warning and
   keeps any prior active preset.
3. `node assets/sillytavern.mjs import <path> [--force]` with the same state path
   environment as the pi session.

State path precedence is `PIA_SILLYTAVERN_STATE`, then
`PIA_AGENT_DIR/app-integrations/sillytavern.json`, then
`PI_CODING_AGENT_DIR/app-integrations/sillytavern.json`, otherwise
`~/.pi/agent/app-integrations/sillytavern.json`. The zsh launcher exports
`PI_CODING_AGENT_DIR` for its selected home, so normal launches keep state per home.

Only the normalized active preset is retained. It records name, source filename,
timestamps, normalized prompts/groups/parameters and the source path as supplied to
the importer plus its SHA-256 for idempotent re-import. Previous imports are not
archived or exposed as a history UI; a valid new import replaces the active set. Import is
validated completely before any write. State is written as private mode `0600` to a
random same-directory temporary file, flushed with `fsync`, then atomically renamed.
The directory is created with private mode when new. A failed read or corrupt state
fails closed to no active preset. Re-importing unchanged bytes from the same path is
a no-op unless `--force` is used. Concurrent imports from separate processes are
last-renamed-writer-wins; there is no cross-process lock.

An invalid import never replaces the file or the in-process hooks; tests compare the
state bytes and the resulting system/request settings before and after each rejected
document. Atomic rename protects visibility of a complete old or new file, but the
suite does not inject power loss or a filesystem-level rename failure.

**Runtime effects.** On `before_agent_start`, an enabled active preset with non-empty
assembled guidance appends `\n\n` plus that text to the existing system prompt. The
original system prompt is preserved. The imported prompts therefore become
user-authored system guidance for future turns until replaced or disabled; only
import a preset whose instructions you trust and are willing to give that authority.

On `before_provider_request`, an enabled active preset clones the provider payload
and applies only the normalized temperature and output token limit where each
installed pi-ai 1.7.0 API places them:

| Installed API identifier | Temperature field | Output token field |
|---|---|---|
| `anthropic-messages` | top-level `temperature` | top-level `max_tokens` |
| `openai-completions` | top-level `temperature` | existing `max_tokens` or `max_completion_tokens`; `max_completion_tokens` when absent |
| `openai-responses`, `azure-openai-responses`, `openai-codex-responses` | top-level `temperature` | top-level `max_output_tokens` |
| `mistral-conversations` | top-level `temperature` | top-level `maxTokens` |
| `google-generative-ai`, `google-vertex` | nested `config.temperature` | nested `config.maxOutputTokens` |
| `bedrock-converse-stream` | nested `inferenceConfig.temperature` | nested `inferenceConfig.maxTokens` |
| `pi-messages` | nested `options.temperature` | nested `options.maxTokens` |

For unrecognized custom API identifiers, an existing top-level `max_output_tokens`,
`max_completion_tokens`, `max_tokens` or `maxTokens` is updated; otherwise
`max_tokens` is used. Unknown payloads are not guessed deeper than that.

Only active overrides are applied. If only temperature is set, token limits remain
unchanged, and vice versa. Nested containers (`config`, `inferenceConfig`, `options`)
are shallow-cloned with their sibling fields preserved. Input payload, including
original nested objects, and shared model/session objects are not mutated. Other
fields such as `top_p`, penalties, context size and seed pass through unchanged from
pi's normal request. Unset values and an empty active state return no override. The preset's
documented numeric range is applied as imported; an individual provider may reject a
limit below its own minimum or above the selected model's capacity. The extension
re-reads state for hooks, so a successful external CLI import becomes visible on the
next hook call. Importing does not itself call a model or network service, and no
credential is read, stored or logged.

## Verification summary

All four new suites are offline and create disposable fixtures under gitignored
`tmp/`; their `after` hooks move fixtures to the OS trash using `bin/trash`. The
Blender test uses the real installed macOS application and a separately spawned
Blender verification process. The Unity test copies the reviewed bridge into a
disposable project and uses real batchmode Editor processes on macOS. Neither uses a
user's existing projects or GUI session. A separate Blender worker-boundary case runs
the Python module with a synthetic `bpy` module to confirm that the worker itself
rejects unknown actions, disallowed primitives/names and invalid bounds, independent
of Node's pre-dispatch validation. The SillyTavern suite uses a synthetic
preset, synthetic rejected cards/worldbooks/chats, a fake pi host and a CLI process.
The wrapper dry-run uses an isolated copy of the launcher and a fake `pi`.

```sh
node --test test/blender.test.mjs test/unity.test.mjs test/sillytavern.test.mjs test/pi-agent-apps.test.mjs
```

| Host | Blender | Unity | SillyTavern | Apps wrapper |
|---|---|---|---|---|
| macOS, Node v26.15.0 | 10/10 passed; installed Blender 4.5.4 LTS and independent read-back, plus Python worker boundary | 7/7 passed; installed Editor 2021.3.40f1 with real scene persistence | 12/12 passed | 1/1 passed; isolated zsh dry-run mounts, home selection and passthrough |
| Docker Linux arm64, `node:22-bookworm`, Node v22.24.0, network disabled | 9 passed, 1 skipped: installed Blender absent; mock protocol and Python worker boundary passed | 6 passed, 1 skipped: installed Editor absent; mock protocol passed | 12/12 passed | 1 skipped: image has no `zsh` |

The Docker run copied the repository into a writable container directory while the
host checkout was read-only; all tests ran as the same final sources. Mock protocol
success on Linux is recorded separately from installed-app success and does not
verify Blender or Unity on Linux. `bin/pi-agent-apps` was executed only on macOS.
Strict TypeScript 6.0.2 no-emit checking against installed pi 1.7.0 and TypeBox 1.3.27
passed on macOS. The repository-owned suite `node --test test/*.test.mjs` passed 117
and skipped 6 on macOS: five PowerShell cases remain unavailable and one existing
Linux XDG fallback is gated off on macOS. Those skips are not new passes.

WSL2 and native Windows are not verified. The experimental PowerShell launcher does
not mount these extensions. Final four-platform replacement acceptance is not claimed.
