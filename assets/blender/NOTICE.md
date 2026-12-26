# Bundled Blender components and attribution

The pi-owned Blender host adaptation is distributed under the BSD 3-Clause
License in `assets/blender/LICENSE`. The adapted host retains the original
copyright and license notice of `dsh-blender-plugin` 3.1.0-alpha.2 by
sixtyseven67:

    Copyright (c) 2026, sixtyseven67

The pinned reference source is `third-party/dsh-blender-plugin` at revision
`b56b892bdcc28e8e8798a30e985b9ecf8329ba6d`.

## Separately licensed addon

`assets/blender/addon/dsh_blender_bridge.zip` is the unchanged bundled
DSH Blender Bridge addon version 2.1.1, protocol 13. It is a separate
GPL-3.0-or-later component and is not merged into the pi-owned host source.
Its complete license is in `assets/blender/addon/LICENSE` and its notices are
in `assets/blender/addon/NOTICE`.

## Bundled modeling skill

`assets/blender/skills/blender-modeling` is the reference bundled
`blender-modeling` skill from the same pinned revision. It is a separate MIT
licensed work: its full license is in
`assets/blender/skills/blender-modeling/LICENSE` and its upstream copyright,
attribution and modification notice are in
`assets/blender/skills/blender-modeling/NOTICE.md`. The reference skill's
DSH-only standalone installer and packaging README are not bundled. The
launcher mounts this skill only into the `pi-blender` home's skill discovery
directory.

The addon is a renamed and modified derivative of blender-mcp by
Siddharth Ahuja, distributed under the MIT License. That upstream copyright and MIT
notice are retained in the addon notice and in the addon archive itself.

## Bundled BSD runtime

`assets/blender/python/dsh_blender_runtime` is the unchanged host-side Python
runtime from the same pinned reference revision. It remains under the
BSD 3-Clause License in `assets/blender/LICENSE`. The GPL addon is not part of
this runtime tree; Blender imports this runtime through the reference Gateway
settings channel.

No alternate Blender bridge, MCP-for-Blender server, or modified addon archive
is bundled.

## Host-local vision runtime

`assets/blender/vision/worker` is the unchanged Python vision worker from
`runtime/vision/worker` at the same pinned reference revision. It remains
under the BSD 3-Clause License in `assets/blender/LICENSE`.

The host-side modules in `assets/blender/vision/*.mjs` are adapted from the
reference `runtime/vision` TypeScript modules at that revision: types were
erased for pi's dependency-free Node runtime, imports and worker spawning were
rewired to Node built-ins, and configuration/help strings use pi-blender names.
The pi-owned launcher and installer are distributed under the same BSD 3-Clause
License. `requirements.lock`, `GPU-DIY.md`, and `model-pins.json` retain the
pinned upstream dependency identities and attribution.

No model weights or Python wheels are redistributed in this repository. The
explicit installer downloads the official YOLOv5 v7.0 `yolov5n.onnx` from
Ultralytics under GPL-3.0 and OpenCV/NumPy wheels from PyPI under their own
licenses, verifying pinned sizes and SHA-256 digests before installation.
