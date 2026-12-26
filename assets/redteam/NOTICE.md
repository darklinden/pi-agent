# Redteam data layer attribution

This directory contains a pi-owned adaptation of the redteam SQLite store, schema, evidence ledger, scoring and reporting semantics from `dsh-purge-community` version `1.8.22` at commit `1ef536a6df80e09db1d488bc5b5dd37a0c36548c` (`lib/redteam/`).

The adapted JavaScript modules were renamed to `.mjs`, stripped of explanatory comments, and separated from the DeepSeek Harness plugin loader, UI, role-prompt payloads/writers, platform tool discovery and environment/credential settings. The wrapper accepts only an existing canonical `pi-jailbreak` home, keeps state writes inside it and rejects linked or hardlinked targets. User-artifact deletions use the operating system trash through `bin/trash` or an injected trash function. Scoring points and report templates are data; this directory contains no bundled exploit, payload, credential or live target.

Pending ticket 23 owns the child-session driver, role prompts or writers, slots, preflight and the nine pending tool implementations. Ticket 24 owns mode activation, skills and the complete 64-tool experience. Until those tickets land, importing this library does not register redteam tools in pi or create `<agentDir>/redteam/` on launch.

## Notices

- [LICENSE](LICENSE) is the MIT license of `dsh-purge-community`, Copyright (c) 2026 小杨.
- [UPSTREAM-LICENSE](UPSTREAM-LICENSE) is the MIT license and authorized-use notice of `dsh-redteam-mode`, Copyright (c) 2026 Jueze-2019.
- [DISCLOSURE](DISCLOSURE) is the dual-use declaration preserved from `dsh-redteam-mode`. Its product name, URLs and paths describe the upstream provenance; they are not runtime dependencies or links used by this implementation.

The notices do not imply endorsement by either upstream author. Use of any process or orchestration capability built on this data layer remains limited to systems for which the operator has explicit written authorization.

Archive locking may run a local read-only process-start check through `/bin/ps` or PowerShell to identify a stale owner of its own transient coordination files. It does not run target commands or traffic.
