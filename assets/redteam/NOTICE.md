# Redteam library, mode and bundled skills attribution

This directory contains a pi-owned adaptation of the redteam SQLite store, schema, evidence ledger, scoring and reporting semantics from `dsh-purge-community` version `1.8.22` at commit `1ef536a6df80e09db1d488bc5b5dd37a0c36548c` (`lib/redteam/`). It also carries the pi-native orchestration runtime and, under [skills/](skills/), the 23 reference runbooks from that same pinned package and commit (`skills/redteam/`).

The adapted JavaScript modules were renamed to `.mjs`, stripped of explanatory comments, and separated from the DeepSeek Harness plugin loader, UI, platform tool discovery and environment/credential settings. The wrapper accepts only an existing canonical `pi-jailbreak` home, keeps state writes inside it and rejects linked or hardlinked targets. User-artifact deletions use the operating system trash through `bin/trash` or an injected trash function.

The skill documents are copied byte-for-byte; [skills-manifest.json](skills-manifest.json) records every name, file, byte count and SHA-256 at the same pinned upstream commit. They are dual-use instruction text and are not executed automatically. Importing the library, starting an ordinary session or selecting `standard` or `unrestricted` neither registers redteam tools nor creates a redteam home or copies these skills. Only explicit `redteam` mode activation registers the 64 catalog tools plus `redteam_delegate` and `redteam_children`, and synchronizes the skill files and this attribution set privately into the owning home. Active redteam mode still leaves pi-permission deny/ask, plan approval, pi-sandbox, OS permissions, retention rules and the tool-layer leaf delegation ban authoritative.

The adapted runtime and data files do not bundle target binaries, credentials or live targets. The 23 runbooks are upstream reference text only; preflight reports missing local tools, keys or external infrastructure rather than installing or invoking them, and no automated test contacts a live target, runs offensive tooling or executes the runbooks.

## Notices

- [LICENSE](LICENSE) is the MIT license of `dsh-purge-community`, Copyright (c) 2026 小杨, covering the adapted package material and the vendored reference skills.
- [UPSTREAM-LICENSE](UPSTREAM-LICENSE) is the MIT license and authorized-use notice of `dsh-redteam-mode`, Copyright (c) 2026 Jueze-2019.
- [DISCLOSURE](DISCLOSURE) is the dual-use declaration preserved from `dsh-redteam-mode`. Its product name, URLs and paths describe the upstream provenance; they are not runtime dependencies or links used by this implementation.

The notices do not imply endorsement by either upstream author. Use of any process or orchestration capability built on this data layer remains limited to systems for which the operator has explicit written authorization.

Archive locking may run a local read-only process-start check through `/bin/ps` or PowerShell to identify a stale owner of its own transient coordination files. It does not run target commands or traffic.
