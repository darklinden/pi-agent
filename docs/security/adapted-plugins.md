# Adapted plugin security review

Review date: 2026-12-26. Scope: the current `main` worktree. This evidence
record distinguishes verified controls from the maintainer's explicitly
accepted residual risks and does not claim overall migration completion.

## Reviewed inputs and provenance

- Upstream baseline: `assets/third-party-baseline.json` (SHA-256
  `e48945c47da5bb08c66575383bf89dc92e3da559b138f8c376b237289cb0a2e5`).
  The reviewed baseline covers the pinned checkouts and lockfiles checked by
  `assets/reviewed-baseline.mjs`; it does not approve drift.
- Downloaded tools: `assets/external-tools-baseline.json`, basename
  `external-tools-baseline.json`, exact SHA-256
  `9caae59a64164b225083c85ef34820a2462b9fcb9ca86f020ae096b998420b8f`.
- Blender vision dependencies: `assets/blender/vision/requirements.lock`,
  basename `requirements.lock`, exact SHA-256
  `4dd48158a82e3b7e5143fb14833ddadd2fa2189b772ccbcb9201e5a86f22b6ef`;
  models: `assets/blender/vision/model-pins.json`, basename `model-pins.json`,
  exact SHA-256
  `c6d35252da555067d2567b9000fc311282820cbe19f4d8f69e145af725b87418`.
- Prepared pi-tui runtime: `assets/extension-runtime-baseline.json` pins
  TypeScript 6.0.2 and a sorted SHA-256 tree digest of all 130 files (589778
  bytes) under the pinned `pi-tui-kit/dist`. Generation rejects a different
  compiler before compilation and validates the resulting tree. `--check`
  and ordinary launcher validation of `plan-mode` both use the same full-tree
  verification, rejecting changed bytes, count differences, extra/missing
  files, a non-directory or linked `dist` root, and links or hard links within
  it; mtime is not evidence. The pi-agent and front launchers fail loudly when
  the validator or baseline is absent. No network fetches or lifecycle scripts
  are added by this check.
- Blender inventory: `assets/blender/manifest.json` remains byte-matched to
  the pinned source assets (SHA-256
  `ac8b04c5ba95cb8b4be247f41ca826935f54c3a8e99f909b009a32d14c90fdb9`).
  The adapted capability policy is applied in `op-catalog.mjs` rather than
  modifying the pinned contract snapshot.

## Implemented controls and regression evidence

- `test/extension-runtime.test.mjs`: exact tree pin, byte tamper even without
  mtime changes, extra output, hard link, symlink, malformed counts and
  untrusted compiler version.
- `test/home-mount.test.mjs`: dry-run launcher validation rejects a copied
  runtime with tampered bytes before creating home or backup state.
- `test/blender-vision-transaction.test.mjs`: venv, locked wheels, copytree
  install and model copy run in a private staging directory; runtime probe and
  hash checks precede replacement. Injected pip failure, probe failure and
  model checksum mismatch preserve the previous venv, models, requirements and
  state; a forced failure after venv/output switching restores the old venv and
  output inodes. Incomplete rollback now preserves staging and reports aggregate
  errors instead of silently discarding recovery files. This is not a defense
  against an adversarial process with the same UID racing renames or against
  filesystem failure that also prevents restoration.
- `test/purge-library.test.mjs`, `test/sillytavern-preset-store.test.mjs`,
  `test/home-mount.test.mjs`, `test/prepare-home.test.mjs`: reject archive
  links and hard-linked skill sources, bound regex macro expansion, validate
  capability provenance and prevent preparation failures from touching an
  existing external link target.
- `test/report-replay.test.mjs` and
  `test/redteam-orchestration.test.mjs`: untrusted report fields are quoted for
  display only and never auto-executed; data uses `--data-raw` and cookies use
  an explicit header to avoid curl `@file` semantics; controls are rejected in
  replay transports; root rebinding and child reservation share one ledger
  transaction, so active children block rebinding and stale engagement slots
  cannot be reserved.
- `test/pi-upgrade.test.mjs`: Rust builds require a readable, non-empty,
  matching baseline with clean source worktrees before changing the stamp,
  invoking cargo or replacing a binary; cargo uses `--locked`. Checksum mismatch preservation is
  verified for downloaded tools. This gate is not a substitute for reviewing
  dependency or license changes.
- `test/blender-op.test.mjs` and `test/blender-assets.test.mjs`: montage is a
  write/exclusive operation and rejects escape and symlink outputs before addon
  dispatch; the pinned policy snapshot is restored and compared byte-for-byte.
- `test/blender-job-workers.test.mjs`: render and headless executors reject
  guarded output escapes, symlinked parents/targets and out_json escapes
  before spawning; private output writes use no-follow regular-file checks.

## Maintainer risk acceptance and residual risk

On 2026-12-26 the maintainer was presented with the four residual risk classes
below and their consequences and explicitly instructed: "接受风险，允许升级".
Under ADR-0024 this records the maintainer's informed acceptance of those
residual risks for the current reviewed baseline, and authorization to perform
a reviewed upgrade of bundled third-party components when needed. The
authorization does not itself change any pinned third-party byte; no upgrade
was required for this acceptance. This is a project risk decision, not a legal
opinion or a claim that the risks have been eliminated.

1. **Accepted licensing metadata risk.** The installed NumPy 2.4.6 wheel
   declares `License-Expression: BSD-3-Clause AND 0BSD AND MIT AND Zlib AND
   CC0-1.0`, whereas the byte-pinned `requirements.lock` summarizes it as only
   `BSD-3-Clause`; OpenCV 5.0.0.93 declares Apache 2.0 and its installed
   license text hashes to
   `09d719058e782ac7bc71ba21c944e1136cde2bb957c0e888121f0218d6b5f02c`.
   The lock cannot be silently rewritten while it is required to match the
   pinned upstream runtime bytes. The third-party review also records
   unresolved license metadata discrepancies and missing package metadata in
   the Node/Rust packages. The maintainer accepts those discrepancies and
   missing declarations as residual risk and permits a reviewed upgrade that
   corrects them. Redistribution or use outside this project still requires
   its own legal assessment.
2. **Accepted Blender local caller-authentication risk.** HTTP and WebSocket
   caller authentication remains incomplete.
   Loopback binding is not caller authentication. Montage path authorization
   does not authenticate other HTTP routes or browser-origin WebSocket
   traffic, and event handling before settings acknowledgement needs a
   protocol-compatible native-addon design.
3. **Accepted Blender execution-boundary risk.** Python generators and direct
   worker/addon writes are not confined
   to `guardRoot`. The gateway guard covers montage and executor output/job
   path entry points, not arbitrary code explicitly executed by Blender,
   generator read/write paths, environment inheritance or generated-file
   races. Python stdout/stderr/traceback redaction is not a confidentiality
   boundary.
4. **Accepted component residual risks and unverified cells.** Same-UID TOCTOU,
   SQLite/report/credential plaintext, global purge backup
   revert scope and explicit redteam opt-in capabilities remain trust-boundary
   limitations documented in their owning components. Platform evidence for
   Linux, WSL2 and native Windows is absent; no claim is made for untested
   platforms.

This acceptance does not waive undisclosed telemetry, credential exfiltration
or future drift outside the reviewed pins. Any changed commit, artifact or
dependency pin requires fresh review under ADR-0024. Ticket 26 records this
acceptance and is resolved for the reviewed baseline. The overall migration
audit remains independently incomplete while Blender coverage and platform
evidence gaps remain.
