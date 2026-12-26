# Pin third-party pi sources and install locked production dependencies

Type: task
Status: resolved
Blocked by: none

## Outcome

The repository tracks the approved third-party sources at pinned commits, has a recorded security review for the exact pinned baseline, and has a repeatable offline-testable way to install locked production dependencies for the pinned pi extensions.

## Scope

- Add/confirm submodule definitions for `third-party/narumiruna-pi-extensions`, `third-party/yandy-pi-packages`, `third-party/ai-bridge`, `third-party/micro-agent` and the three DSH reference plugins; retain `third-party/pi-permission-rules`.
- Exclude `picc-permission-modes`, DSH permission-rules, DSH sandbox-policy trash and dsh-pi-tui per ADR-0008/0012/0014/0015.
- Record source URL, pinned version/commit, license and notices for plan mode, sandbox and adapted-plugin inputs. No DSH code becomes a runtime import.
- Implement the dependency-resolution/install step in the third-party package directories using locked production versions, testable against a synthetic local fixture without touching the network in tests. No per-home `pi install npm:`.
- Before ticket 02 mounts them, perform the ADR-0024 review of the actual pinned pi packages, rule-engine code and built-source dependencies: resolved dependency tree and integrity, lifecycle/prebuild scripts, filesystem/network/process/native/dynamic-code behavior, env/secret access, hooks/permissions and telemetry/updates. Record exact commits/hashes, date, findings and residual risks in the tracked third-party security review file. Any install script is reviewed individually, never whitelisted by pin alone.

## Verification

Fixture install asserts exact lock/lifecycle boundary and missing-engine behavior; provenance table resolves every accepted package/version/license. Review record matches current SHAs/locks and has no unresolved blocking finding (unavoidable risk requires explicit recorded maintainer acceptance). Report missing/stale review as unverified; do not claim runtime or security acceptance before ticket 02 mounts reviewed code.

## Answer

### Delivered slice and entry

Ticket 01 is delivered and resolved for the reviewed pinned baseline and
dependency-readiness slice only. It records the pinned sources, versions,
licenses, provenance and locked production dependency installation/readiness
controls. It does not claim that the extensions boot, that any sandbox or other
runtime control enforces policy, that runtime or mount security passed, or that
the full migration is complete. The pinned artifacts were historically committed
at top-level commit `d485d96`; this completion record adds no commit and changes
only this issue, the map and the workstream README.

- `assets/third-party-baseline.json` (schema version 1, reviewed
  `2026-12-24`) is the machine-readable baseline. It pins
  `docs/security/third-party-plugins.md` as the review record
  (SHA-256 `07a04bf828f255657056608b4485db56e4accddf015fdde71e6e5e4aac321d25`),
  the eight source paths/commits, tracked lockfiles, exact artifact
  versions/resolved URLs/integrities/licenses/engines and installed-tree digests.
  The Cargo provenance inventory is
  `docs/security/third-party-cargo-inventory.md`. The review is a source and
  provenance review of the pinned inputs, not a penetration test or proof that
  opaque native binaries equal published C sources.
- `assets/pinned-dependencies.mjs` provides `install` and read-only `check`.
  It is a reviewed-baseline unpacker, not a package-manager resolver: it accepts
  only the artifacts in the baseline and the exact production closure in the
  reviewed lockfiles. It never invokes npm, pnpm, a package lifecycle, a build
  script or a prebuild installer. A failed preflight or download leaves prior
  installs untouched; a later multi-root swap failure restores earlier roots and
  reports incomplete rollback instead of claiming success.
- Fail-closed checks cover review and source drift (missing/stale review,
  changed commit, dirty pinned worktree, parent gitlink mismatch, changed
  lockfile), archive and cache integrity (SHA-512 SRI, missing or corrupted
  offline cache entry, archive links/special files or unsafe members), license
  metadata and reviewed license text hashes, missing/unsupported/mismatched Node
  engines, unsupported platforms or missing matching native variants, lifecycle
  non-execution, installed-tree SHA-256 digests (changed/missing/extra files,
  executable or metadata changes, symlink replacement) and exact relative
  workspace links. The fixture cases use synthetic offline inputs; the
  production-baseline and workspace-link assertions only read the tracked
  baseline and installed state.

### Reviewed pinned sources, versions and provenance

The review is dated 2026-12-24 (America/Los_Angeles). All eight paths below are
tracked submodules at the listed exact commit; no DSH plugin is installed,
imported, loaded or executed by this work. `picc-permission-modes` is excluded
and removed; DSH permission-rules, DSH sandbox-policy trash and dsh-pi-tui are
not tracked.

- `third-party/narumiruna-pi-extensions`
  (`https://github.com/narumiruna/pi-extensions.git`) at
  `3c2f0cbb8a3f53fe6e40c572883b503f93a199d4`: MIT, Copyright 2026 なるみ;
  `@narumitw/pi-plan-mode@0.68.0` and local workspace
  `@narumitw/pi-tui-kit@0.80.0`. Root and both accepted package LICENSE files
  are identical (SHA-256
  `d4b7cd04813140cfce12dc0a15d3bd0dbbfb3144ec71ff001b5218fc0c2b6708`);
  no separate NOTICE applies. Reviewed npm lockfile v3
  `package-lock.json` SHA-256
  `fc0d2b86e2ecb143dcc883b8b9aef8479f8b551e2aed3ef85c8486c7f81d102d`.
  The accepted registry closure is `diff@9.0.0` (BSD-3-Clause, Node `>=0.3.1`),
  `grok-mermaid@0.2.3` (Apache-2.0, Node `>=18`) and `highlight.js@11.13.0`
  (BSD-3-Clause, Node `>=20`), each with its own shipped LICENSE, plus the
  relative workspace link to `pi-tui-kit` MIT. Other monorepo packages, dev
  dependencies and host-provided pi peers are not installed.
- `third-party/yandy-pi-packages`
  (`https://github.com/yandy/pi-packages.git`) at
  `01176b6e412c6a75b4b344bed4a923f8eeed6ad3`: MIT, Copyright 2026 Michael
  Ding; `@yandy0725/pi-sandbox@2.2.0` and bundled workspace runtime
  `@yandy0725/pi-shared@0.0.0`. Root LICENSE SHA-256
  `8bdebc9c73d5a61328d50615ec67eae4af5438e2290f03ec0bd73e102b937cd9`;
  `pi-shared` declares MIT and has no separate LICENSE file, so the root
  license covers it. The unrelated `pi-coding-tools/NOTICE` is outside the
  accepted closure. Reviewed pnpm lockfile v9 `pnpm-lock.yaml` SHA-256
  `fc953e0e412876311e8617ef8103a2a87c846e8556090ff6d699ef19a6267960`.
  The accepted closure is the sandbox package, the `pi-shared` relative
  workspace link, `@deepseek-ai/node-addon-system@0.1.2` (Node `>=20`) and
  exactly one matching optional native platform package at `0.1.2`: darwin-arm64,
  darwin-x64, linux-arm64 or linux-x64. The base package declares
  BSD-3-Clause but ships an MIT LICENSE (P1); all four platform packages ship
  BSD-3-Clause. Other monorepo packages, dev tooling and host peers are not
  installed.
- `third-party/ai-bridge` (`https://github.com/darklinden/ai-bridge.git`) at
  `2873a11a714b7be5b136085ab683758cead29d85`: built-from-source CLI input
  `ai-bridge@0.1.0`, `Cargo.lock` SHA-256
  `ba8bfbb61b42ad025591b0b20a8838cbbeb55000b878844b7d4eda3e3cfe22e0`.
  No LICENSE file or package license metadata exists at the pin; provenance is
  recorded as `NOASSERTION`, not as an approved license. It is not installed
  into `node_modules`, built, run or mounted by this ticket.
- `third-party/micro-agent` (`https://github.com/darklinden/micro-agent.git`)
  at `342c524fca7bfaf9fa2ade3d666f70b377359ccf`: built-from-source CLI input
  `ma@0.1.0`, `Cargo.lock` SHA-256
  `435530968412a1416478a42197b4b8a2510a213eedafca97533b15d780d89f35`.
  No LICENSE file or package license metadata exists at the pin; provenance is
  recorded as `NOASSERTION`. It is not installed into `node_modules`, built,
  run or mounted by this ticket.
- `third-party/dsh-blender-plugin`
  (`https://github.com/sixtysevenlf/dsh-blender-plugin.git`) at
  `b56b892bdcc28e8e8798a30e985b9ecf8329ba6d`: DSH reference source only,
  `dsh-blender-plugin@3.1.0-alpha.2`; root BSD-3-Clause, Copyright 2026
  sixtyseven67. Bundled `blender/addon` is GPL-3.0-or-later with preserved
  NOTICE attribution; `skills/blender-modeling` is MIT with preserved upstream
  notices. `package-lock.json` SHA-256
  `1ce460df5c9be92062fa8cb3c52a5a5aa46597de44159efba45c7b989d27f876`
  is reference only and not installed.
- `third-party/dsh-sillytavern-presets`
  (`https://github.com/Xxsttb/dsh-sillytavern-presets.git`) at
  `ee6edd916c005c92b180531e7d406dd4aef0335f`: DSH reference source only,
  `dsh-sillytavern-presets@1.0.7`, MIT, Copyright 2026
  dsh-sillytavern-presets contributors; no lockfile at the pin and not
  installed.
- `third-party/dsh-purge-community`
  (`https://github.com/darklinden/dsh-purge-community.git`) at
  `1ef536a6df80e09db1d488bc5b5dd37a0c36548c`: DSH reference source only,
  `dsh-purge-community@1.8.22`, MIT, Copyright 2026 小杨 with preserved NOTICE
  attribution. Root `package-lock.json` SHA-256
  `d5eb95de89f376d85738bdfa5229e78732c2f553adb2f3dadc9dfbba14ed8f8c`
  and `market/package-lock.json` SHA-256
  `c2952045b35461ca140a3746980c8d49eb8e46b97b4d7a3f36ab97860373914f`
  are reference only and not installed.
- `third-party/pi-permission-rules`
  (`https://github.com/darklinden/pi-permission-rules`) at
  `380f3a3150025d60a682b75d26a6414ca92a86c9`: rule-engine source
  `@darklinden/pi-permission-rules@0.1.0`, MIT, Copyright 2026 darklinden,
  with PROVENANCE.md recording derivation from `dsh-permission-rules` at
  `a57fa8d`. It has no lockfile or runtime dependencies.

### Verification in this round

Evidence-runner ran both commands from the repository root
`/opt/home/Github/pi-agent` on macOS arm64 (Darwin 27.2.0 arm64) with Node
v26.15.0 at `/opt/homebrew/bin/node`, branch `main`, at HEAD
`ae3db1a5a490d8f11bae6942d27a90ee81bca6e0`. Raw output and exit codes are in
the ignored `tmp/work/ticket01-evidence/` directory.

```sh
node --test test/pinned-dependencies.test.mjs
node assets/pinned-dependencies.mjs check
```

- `node --test test/pinned-dependencies.test.mjs`: exit 0; **14 tests, 14 pass,
  0 fail, 0 skipped**. The synthetic offline fixtures cover exact locked
  extraction without lifecycle scripts, lock drift/missing lock entry/corrupted
  cache before replacement, missing/unsupported/archive-missing engines,
  reviewed license text mismatch, installed-tree tamper/extra files/symlink
  replacement, missing or stale review blocking installation, multi-root
  rollback, workspace links, matching platform native artifact selection, CLI
  install/check with machine-readable output, source commit drift blocking
  installation, the production baseline matching submodules/lockfiles/review,
  and production workspace-link resolution.
- `node assets/pinned-dependencies.mjs check`: exit 0; `ok review
  docs/security/third-party-plugins.md`, all eight sources `ok` at the commits
  listed above, `ready pi-plan-mode` and `ready pi-sandbox`. This is a read-only
  readiness result for the current checkout, not a runtime or security test.
- This round did **not** execute a production install or unpack, did not install
  packages and did not execute any lifecycle script. Both commands were run as
  recorded; only the fixture suite performs synthetic fixture installs under
  ignored repo-local `tmp/pinned-dependencies-*`. The real offline install
  recorded in `docs/security/third-party-plugins.md` under "Verification
  boundary" (seven expected package entries on this darwin-arm64 host, with
  package-local Node resolution) is historical review evidence, not a rerun in
  this round.
- Isolation and side effects: tests wrote only ignored repo-local
  `tmp/pinned-dependencies-*` fixtures; evidence logs live under ignored
  `tmp/work/ticket01-evidence/`, whose `runtime-tmp/` is empty. The
  `baseline-before.log` and `baseline-after.log` records show the same clean
  tracked worktree at HEAD `ae3db1a5a490d8f11bae6942d27a90ee81bca6e0`, all eight
  submodules unmodified at the same SHAs, and no entries from the recursive
  submodule status check. No system temporary directory was written. The three
  documentation files changed by this completion record are outside those
  before/after test logs.

### Prerequisites and data sent

- Approved runtime engine range for both extensions is Node `>=24`. The actual
  evidence host is Node v26.15.0. Installed artifact declarations are narrower
  (`diff` `>=0.3.1`, `grok-mermaid` `>=18`, `highlight.js` `>=20`, addon base
  and platform variants `>=20`) and are checked as well as each extension's
  range. Upstream plan mode records `.node-version` `26.15.1`; that patch-level
  toolchain preference is not enforced by this installer. Upstream pnpm's
  `packageManager` field is not used either.
- Actual install/unpack invokes system `tar` to inspect and extract pinned
  tarballs; an unavailable or failing `tar` fails closed. Offline installation
  (`--offline`) never accesses the network and requires every needed tarball to
  already be in the cache (default `<root>/tmp/pinned-dependencies-cache`) with
  integrity matching its pinned SHA-512 SRI; a missing or corrupted cached
  artifact fails closed. `check` only inspects review, source and installed
  state; it does not install, unpack, download or need that cache.
- Tests used only synthetic offline fixtures and no real credentials or
  external service. No secret is recorded here.

### Platform states

| Platform | State | Evidence and boundary |
|---|---|---|
| macOS arm64 | supported and tested | This round on macOS arm64 with Node v26.15.0: focused synthetic offline suite passed 14/14 (exit 0) and read-only baseline check exited 0 with review ok, eight sources ok and both installs ready. The prior real offline install recorded in `docs/security/third-party-plugins.md` is historical review evidence for darwin-arm64 dependency readiness only, not rerun here and not extension-boot or runtime-security evidence. |
| Linux | not yet verified | Linux optional native packages are pinned in the baseline but were not installed or executed here; no Linux host or container run was performed for this ticket. macOS fixture results are not Linux platform acceptance. |
| WSL2 | not yet verified | Deferred by the workstream platform policy; no WSL2 host was exercised. |
| Native Windows | not yet verified | No Windows run was performed. The pinned sandbox package has no Windows backend, the baseline's supported-platform check rejects Windows, and no approved Windows backend or exception is recorded. |

### Open gaps, accepted boundaries and release gates

This record makes no new risk acceptance. It distinguishes existing recorded
acceptance from open gates and is not legal advice.

- **P1/P2 licensing provenance is accepted only as current-baseline project
  residual risk.** P1 is the metadata/text inconsistency in
  `@deepseek-ai/node-addon-system@0.1.2`: declared BSD-3-Clause in the manifest
  versus shipped MIT LICENSE text, while its platform packages ship
  BSD-3-Clause. P2 is the missing LICENSE file and package license metadata for
  `ai-bridge@0.1.0` and `ma@0.1.0`, recorded as `NOASSERTION`. The later
  `docs/security/adapted-plugins.md` review (2026-12-26) and ticket 26's closure
  record the maintainer's explicit acceptance of unresolved licensing metadata
  discrepancies and missing declarations among the residual risks for the
  current reviewed baseline. That is a project risk decision for the current
  reviewed baseline and authorization for a future reviewed upgrade; no upgrade
  was performed and no pinned byte changed. It is not a legal ruling or opinion,
  not a waiver, not a redistribution license, and not permission for use outside
  this project.
  Redistribution or out-of-project use still requires its own legal assessment.
- **P3 generated runtime is outside this ticket.** The pinned plan-mode and
  tui-kit commit contains no generated `dist` outputs, and ticket 01 did not
  review them. This is not a ticket 01 install defect: generation, ownership
  and review of the resulting runtime artifact belong to ticket 02 and runtime
  verification. Resolving ticket 01 does not claim generated runtime review or
  runtime acceptance.
- **R1 (plan-mode policy).** Plan-mode "read-only" is a mutable hook plus a
  command allowlist, not OS confinement. Built-in allowed test runners can
  execute project code, write files/caches and use the network; opt-in tools
  widen capability and explicit `/plan export` can create an operator-selected
  file. ADR-0014 accepts only the reviewed built-in shell policy and managed
  drafts and forbids a custom `safeSubcommands` trust override; custom widening
  is outside this baseline and ordering/enforcement are integration checks, not
  kernel isolation guarantees.
- **R2 (tui-kit helper surfaces).** Tui-kit exports an external-editor helper
  that can spawn an environment/config-selected executable with inherited
  terminal/environment and terminate its process tree, and a secret-input
  helper returning plaintext to callers. Plan mode does not call either. ADR-0014
  accepts the plan package and locked kit dependency; generated runtime and
  tree-shaking remain P3, and any future caller requires review.
- **R3 (sandbox is filesystem-write confinement only).** All three backends
  permit network access and sandboxed bash inherits the full environment,
  including credentials. ADR-0014 accepts the shipped OS filesystem confinement
  and modes, not network or secret isolation; this must not be presented as
  network/credential confinement or as protecting inherited secrets from
  exfiltration.
- **R4 (writable roots and backend configuration).** `extraWritableDirs` that
  contains or equals the pi agent directory can permit persistent configuration
  changes; a custom `runner.bwrapCommand` is trusted, unprobed configuration;
  older Landlock ABI partial enforcement is accepted and Landlock cannot subtract
  an embedded project config directory inside the workspace. ADR-0014 limits
  extra roots to each home's exact managed drafts directory; the baseline
  configures no custom runner. Materialized settings and actual backend behavior
  remain per-host integration obligations, not ticket 01 claims.
- **R5 (opaque prebuilt native outputs).** The macOS arm64 addon is
  ad-hoc/linker-signed without a team identifier, proving at best on-disk
  integrity, not publisher identity; Linux launchers/addons are stripped/static
  or glibc/musl prebuilt outputs whose source/binary reproducibility and
  publisher identity were not established. Ticket 01 pins exact hashes but did
  not execute these binaries. ADR-0014 accepts
  `@deepseek-ai/node-addon-system` only as a transitive sandbox primitive and
  forbids direct pi-agent use. Missing non-macOS runtime evidence is recorded as
  accepted residual risk in the ticket 26 record, not as verified execution.
- **R6 (permission-rule heuristic).** Rules are heuristic and default-allow,
  do not canonicalize paths or expand ordinary variables, do not fully parse
  PowerShell, and regexes have no match timeout. Loading failure guards only
  selected tools. ADR-0014 accepts the existing rule table as the permission
  baseline and defense in depth alongside plan/sandbox, not a sandbox or
  guarantee against every shell spelling; rules and `PIA_PERMISSION_ENGINE` are
  trusted operator input.
- **R7 is not accepted and remains an independent hard gate.** The review
  records concrete release/use risks for `ai-bridge@0.1.0` and `ma@0.1.0`:
  `ai-bridge` request logs can persist full prompts, responses, tool data and
  media, its default loopback service has permissive CORS and no authentication
  unless configured, and configured startup key commands inherit the
  environment, have no timeout and can return stderr in errors. `ma` is an
  autonomous unsandboxed code-execution agent: bash/MCP/web_fetch bypass human
  approval (the optional gate is another model call), plan/edit modes are not
  read-only, and logs/stdout can contain secrets. Both have native C/assembly
  and proc-macro build risk through Cargo dependencies. ADR-0010/0012 accept
  them only as built-from-source reference-behavior CLI inputs, not pi
  extensions; ticket 01 neither installs nor builds nor mounts them. These
  high-impact risks require explicit maintainer acceptance or remediation before
  release/use, were not accepted by ticket 26, and are not lifted by ticket 01
  being resolved.
- **Reviewed-baseline limits and invariants.** Ticket 26's closure accepts the
  recorded current-baseline risk classes in `docs/security/adapted-plugins.md`,
  including the licensing discrepancies above, incomplete Blender local
  caller authentication (loopback binding is not caller authentication),
  Blender arbitrary-execution/output-boundary limits, and same-UID TOCTOU,
  plaintext-state and missing non-macOS evidence limitations in the owning
  components. That closure does not eliminate those risks or prove runtime or
  mount security; those controls remain bounded as recorded. Acceptance does
  not waive undisclosed telemetry, credential exfiltration or future drift.
  Any changed commit, lockfile, artifact, installed tree, license text,
  dependency pin or generated output makes the affected review stale and
  requires fresh review under ADR-0024. Cross-cutting runtime-security behavior
  is not established by this dependency-readiness record; unverified runtime
  and platform cells remain unverified, and no full-migration acceptance is
  claimed.

### Next eligible ticket and remaining blockers

No ticket is currently `ready-for-agent`. The issue records list tickets 25 and
29-35 as `needs-info`; maintainers must supply their missing planning or
evidence or explicitly select the next task. Resolving ticket 01 promotes no
later ticket and satisfies no gate by itself beyond its own recorded status.

## Follow-up correction addendum: R7 risk acceptance (2026-12-26)

The Answer above is preserved as the historical record of ticket 01's
completion round; its statements that R7 was not accepted describe the state
at that time. Subsequently, the maintainer received the complete R7
description, and on 2026-12-26 explicitly instructed: "R7 都接受" (accept all
of R7). The authoritative records are the [R7 follow-up section in
`docs/security/adapted-plugins.md`](../../../docs/security/adapted-plugins.md#follow-up-maintainer-risk-acceptance-r7-2026-12-26)
and the [ticket 26 R7 addendum](26-security-verification-and-adversarial-review.md#follow-up-r7-risk-acceptance-addendum-2026-12-26).

Under that acceptance, all listed R7 residual risks for the current reviewed
pins `ai-bridge@0.1.0` and `ma@0.1.0` are accepted as project residual risk,
and R7 is no longer an unaccepted release/use gate for these reviewed inputs.
This is risk acceptance only, not remediation or elimination, not a security
certification, not legal advice or a license waiver, and not authorization for
external redistribution or use outside this project. It does not waive
undisclosed telemetry or exfiltration or future drift; any changed commit,
version, lockfile, dependency, artifact or pin requires fresh ADR-0024 review.
Ticket 01 remains resolved only for its original reviewed-baseline and
dependency-readiness slice. This addendum adds no runtime, mount-security,
cross-cutting security, platform or full-migration acceptance and changes none
of the evidence, counts, dates or platform states above.
