# Blender read-only inspection and bundled modeling skill

Type: task
Status: resolved
Blocked by: 08

## Outcome

`blender_inspect` lists/executes only read-only addon commands with reference old-write hints, and `pi-blender` exposes bundled `blender-modeling` guidance.

## Scope

- Adapt read-only command allowlist/catalog and output shaping through Gateway; removed write commands return `wrong_tool` guidance, never execute.
- Install/mount reference bundled MIT skill only in the owning home's skill discovery; retain LICENSE/NOTICE and avoid exposing it in other homes.
- Do not recreate DSH-only `blender-all` PTC preset or native selection chips.

## Verification

Fake Gateway asserts allowed reads and rejected mutations/unknown commands; skill discovery fixture confirms only pi-blender loads it. No DSH paths.

## Answer

Delivered on macOS: `blender_inspect` adapts the reference read-only inspection slice, and the bundled MIT `blender-modeling` skill is mounted only in the `pi-blender` home. No DSH runtime/path, write command execution, standalone installer or DSH-only UI was added.

### Delivered

- **Read-only catalog and shaping (`assets/blender/inspect.mjs`, `assets/blender/inspect-tool.mjs`, `assets/blender/extension.mjs`).** `blender_inspect` exposes reference `help` and `command`/`args`/`session_id`; help lists enabled read rows and separately disabled gated rows from Gateway `/commands`. The unchanged catalog carries 25 registered commands: 21 read (seven behind integration gates) and four internal transport commands that are neither listed nor executable. Known removed writes and internals return the 17-entry reference `wrong_tool` guidance before addon traffic; typo candidates use `did_you_mean`; disabled reads return `command_disabled`. Allowed reads use only a caller-owned ready GUI session (selecting among multiple ready sessions explicitly), normalize object/JSON-string args, and render/clip the `INSPECT ...` result. Guidance naming later `blender_op` tools is retained migration text, not a claim those tools are registered.
- **Gateway boundary (`assets/blender/gateway.mjs`).** Loopback `GET /commands` derives gates from `dshbb_use_*` flags, registry `pause_safe`/`network`/argument metadata and five bounded integration probes. `POST /cmd` independently refuses write/internal/unknown names and fails closed on caller identity, foreign/unavailable/non-ready sessions; only catalogued reads reach the addon. Addon failures and timeouts remain structured errors.
- **Bundled skill and provenance (`assets/blender/skills/blender-modeling/`, `assets/blender/manifest.json`, `assets/blender/NOTICE.md`).** Eight MIT reference skill files (`SKILL.md`, `LICENSE`, `NOTICE.md`, five reference documents) are byte-for-byte copies from read-only `../dsh-agent/third-party/dsh-blender-plugin` at `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d` / package `3.1.0-alpha.2`. The manifest records each skill SHA-256 and byte count; LICENSE/NOTICE are retained. DSH-only `README.md` and `install.sh` are not copied. `.gitattributes` exempts two unchanged upstream Markdown files from Git whitespace-error checks only.
- **Exclusive home mounting (`assets/home-extensions.mjs`, `bin/pi-blender`).** Only `pi-blender` maps `blender-modeling` into `<agentDir>/skills/blender-modeling`. Reconciliation plans dry runs without writes, repeats unchanged, backs up conflicting files/directories to private `backups/skills/pi-blender/` locations before atomic symlinking, and never scans or alters other skills. Missing bundled skill assets fail before home or backup writes. Other five known homes receive no skill directory or link and no DSH state path.

### Verification

| Check | Result |
|---|---|
| New `test/blender-inspect.test.mjs` | 9 passed: help/catalog rows, allowed read output and clipping, all 17 write/internal refusals with zero execution, typo/disabled/session resolution, gateway/addon/caller failures; real loopback Gateway `/commands` and `/cmd` over scripted WebSocket addon with gate flags, integration timeout, caller ownership and zero addon traffic for refusals |
| New `test/blender-skill-mount.test.mjs` | 3 passed: exclusive links across all six known homes, idempotence, dry-run, conflicting user directory/file backups without data loss, missing asset fail-closed before writes |
| New `test/blender-skill-discovery.test.mjs` | 1 passed with real `pi` 1.7.0 `--mode rpc get_commands`: isolated `pi-blender` discovers `skill:blender-modeling` from its own home; `pi-agent`, `pi-jailbreak`, `pi-photocraft`, `pi-sillytavern` and `pi-unity` do not |
| Updated asset/extension/front/see tests | Byte-for-byte skill comparison against reference, manifest license/hash/bytes, NOTICE/provenance, five registered tools, launcher preflight failures for missing inspect and skill files before writes |
| Full suite `node --test test/*.test.mjs` | 254 tests: 249 passed, 5 skipped (existing PowerShell-only cases), 0 failed |
| `node test/smoke.mjs` | `ALL PASS` |

### Platform and prerequisites

| Surface | Result |
|---|---|
| macOS host | supported and tested for this slice through hermetic fake addon/Gateway and real pi RPC skill discovery |
| Linux, WSL2, native Windows | not yet verified |
| Real GUI Blender + unchanged addon command execution | not yet verified; command success was exercised with a scripted protocol-13 WebSocket addon, not a live Blender GUI |

The two-axis review found missing manifest byte counts for the new skill files and incomplete evidence across all non-owning homes; both were fixed and retested. Remaining baseline judgement notes (shared session-resolution shape, reference-table duplication and static dependency lists) were retained for parity/fail-closed clarity. Later Blender op/vision tools, real GUI reverse-connect and cross-platform runtime acceptance remain outside this ticket.
