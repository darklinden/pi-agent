# 0009. Each pi home owns its capability set

- Status: accepted
- Date: 2026-12-24
- Relates to: [0008](0008-full-migration-scope.md), [GLOSSARY.md](../../GLOSSARY.md)

## Context

dsh-agent's `dsh-home/<home>` is a capability composition unit: each home carries its own profile plugins and home-layer patch rows, so tools appear only in the home that owns them. The current pi-agent launcher keeps state in `pi-home/<name>` but mounts speech, images and other extensions globally, which loses that context isolation.

## Decision

A pi home owns both its state and its extension and tool set. The migrated homes are `pi-agent`, `pi-blender`, `pi-jailbreak`, `pi-photocraft`, `pi-sillytavern` and `pi-unity`; the default `pi-agent` maps the reference `dsh-agent` home. The shared launcher mounts only the extensions belonging to the selected home; a thin `bin/pi-*` front end selects its home and performs local, offline tool-specific setup only. A home's extension set is materialized as symlinks under `pi-home/<home>/extensions/` pointing at tracked files under `assets/` or pinned third-party pi packages; `pi-home/` stays gitignored. The default home stays minimal. The former speech, images and model-bridge pi extensions are removed; their copied CLI tools provide the reference parity surface.

## Consequences

Home selection is a capability boundary, not just a state path. Acceptance is per home: launching one must expose only its intended tools and behavior. The former global wrappers `pi-agent-apps` and `pi-agent-services` are removed, and the old `pi-agent-commit`, `pi-agent-sync`, `pi-agent-comment-remover` and `pi-agent-tavily` helpers leave the target surface; copied reference CLI tools, pull/push helpers and native MCP take their places. The legacy `pi-agent-check.mjs` installation checker also retires with the foundation it reports. `pi-home/` is runtime state, not tracked configuration; the tracked source of each extension remains under `assets/` or a pinned third-party source.
