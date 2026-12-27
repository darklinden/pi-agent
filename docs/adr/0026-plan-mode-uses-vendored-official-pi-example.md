# 0026. Plan mode uses the vendored official Pi example

- Status: accepted
- Date: 2026-12-26
- Relates to: [0014](0014-plan-and-workspace-write-from-third-party-extensions.md), [0015](0015-third-party-pi-extensions-are-pinned-submodules.md), [0024](0024-third-party-plugins-require-pinned-security-review.md)
- Supersedes: the Plan-mode implementation choice in ADR-0014 and the `narumiruna-pi-extensions` runtime pin in ADR-0015

## Context

The maintainer directed Plan mode to switch from the third-party
`@narumitw/pi-plan-mode` package to the official example shipped with
`@earendil-works/pi-coding-agent`. The third-party checkout was introduced only
to provide Plan mode and its `@narumitw/pi-tui-kit` workspace dependency, which
required a pinned compiler preparation and carried a much larger source tree.

The official example is intentionally small and upstream classifies it as an
example, not a hardened security boundary. It enforces read-only planning by
removing Pi's built-in `edit` and `write` tools, rejecting `bash` commands that
do not match a read-only pattern allowlist, and prompting the model to produce
a numbered `Plan:` block. It preserves other active tools and has no OS
confinement of its own.

## Decision

- Vendor the unmodified upstream `plan-mode` example from
  `@earendil-works/pi-coding-agent` `1.12.0` under `assets/plan-mode/`, with
  its upstream README, repository MIT license and provenance notice.
- Mount `10-pi-plan-mode.ts` to `assets/plan-mode/index.ts` in every home in
  the existing shared permission-first order. Require its `utils.ts`, license
  and notice files at launch.
- Remove the `@narumitw/pi-plan-mode` and `@narumitw/pi-tui-kit` prepared
  runtime, the TypeScript compiler prerequisite, and the `pi-plan-mode`
  dependency installation from the accepted third-party baseline. Retain the
  pinned `narumiruna/pi-extensions` checkout only as retired reference
  history; it is never mounted as a runtime source.
- Stop creating `<home>/pi-plan-mode/drafts` and remove it from
  `extraWritableDirs`. Existing legacy directories are left untouched for
  user data safety but are not granted, read or cleaned by the launcher.
- Keep `@yandy0725/pi-sandbox`, the built-in permission rule table and their
  existing tests. They remain independent controls over the built-in tools
  they cover; the official example does not replace or widen them.
- Recognize the retired third-party plan-mode path only as a known previous
  managed symlink target so existing homes are atomically relinked to the
  official example on reconciliation. The old source is never mounted, and
  unknown or broken links still fail closed.

## Consequences

Plan mode needs no npm dependency, build step or generated runtime, and its
loaded source is the upstream example plus its small helper module. The full
third-party pin, its licenses and historical security findings remain recorded
in the third-party review and baseline as retired reference material.

This direction deliberately accepts weaker Plan-mode-specific enforcement than
the retired package: the `bash` allowlist is a heuristic over command text,
other active extension/MCP tools are not removed, and plan progress is
self-reported by the model. The permission table and OS sandbox still apply
where wired, but users must not treat Plan mode as a sandbox or rely on it with
untrusted tools or models. The review is recorded in
`docs/security/plan-mode-extension.md`; the pinned historical
`docs/security/adapted-plugins.md` digest is not rewritten.

## Amendment (2026-12-26)

The maintainer directed removal of the retired `narumiruna/pi-extensions`
reference checkout. Its working tree, package-local dependency trees and
module metadata were moved to the OS trash. Its gitlink, submodule definition
and retired baseline entry were removed, so no reference pin remains in
`assets/third-party-baseline.json`. The compatibility check for the retired
managed link path remains so existing homes are still relinked to the vendored
example; it reads no file from the removed checkout. This amends the retention
bullet and consequence above without changing the Plan-mode runtime choice.
