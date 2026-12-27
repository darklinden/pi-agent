# Vendored official Pi plan-mode example

`assets/plan-mode/` is the upstream `plan-mode` example extension shipped by
`@earendil-works/pi-coding-agent` `1.12.0` under `MIT` (author Mario Zechner,
upstream `https://github.com/earendil-works/pi`, source path
`packages/coding-agent/examples/extensions/plan-mode/`).

The three example files are unchanged from the installed npm artifact:

- `index.ts` — extension entry; SHA-256 `89d73196ee20a71c1e43fd4a75f1e2fc4c3e1a5942e3cd2853977d411545e190`
- `utils.ts` — allowlist and plan-progress helpers; SHA-256 `142458bf1fce6848b248987a183d2311096291bc0a8ea6141e31ff3ca050e48e`
- `README.md` — upstream usage notes; SHA-256 `1ff8d611b8fbafef4ca1e3dbc72136fbcc166461b69f859b5e961b15147bff39`

The installed npm artifact does not ship a separate LICENSE file. `LICENSE`
is the upstream repository MIT text, Copyright (c) 2026 Earendil Inc.,
SHA-256 `4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7`,
copied from the official upstream repository at reviewed `main` commit
`295ba95efc37a1096fe9aea1f6ee518447968008`. The three installed example files
were byte-compared with that same upstream revision.

The extension is mounted as the shared installed-package asset
`assets/plan-mode/index.ts` through the managed link `10-pi-plan-mode.ts`.
It introduces no npm dependency, build step, native addon or generated runtime.
The repository-owned `pi-plan-mode` runtime preparation and its review record
are retained only as history and are no longer part of the launcher.
