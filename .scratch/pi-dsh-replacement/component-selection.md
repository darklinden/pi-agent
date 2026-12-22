# Component selection and provenance plan

Status: needs-info

This is a research shortlist, not an installation decision. Package-directory listings are not security audits. Review source, actual published tarball, license, complete dependency tree, platform behavior and secret/data flow before pinning or installing.

## Selection rules confirmed by the user

- Use pi-native functionality first.
- Darklinden-owned non-fork repositories may be migrated or adapted.
- For fork and third-party repositories, seek official or third-party equivalents first. Consider adapting the original only if no suitable equivalent exists.
- DSH-only capabilities may be covered by other plugins or tools; the replacement is a capability composition, not a submodule-copy exercise.
- Do not fork pi, install or invoke DSH at runtime, or migrate old DSH home data.
- Native Windows must be separately supported and tested; WSL2 is not a substitute.
- Binary downloads/updates occur only through explicit preparation/update steps with pinned versions and integrity verification, never silently during launcher startup.

## Candidate shortlist

| Capability | Candidate / provenance | Evidence found | Main fit gaps / risks | Next decision gate |
|---|---|---|---|---|
| DeepSeek TTS / ASR | `YogiLiu/pi-dstools` packages `@pi-dstools/tts` and `@pi-dstools/asr` (third-party BSD-3-Clause); retained direct official-API integration | pi package docs describe pi tools and official DeepSeek endpoints. Repository README says a working official DeepSeek connection is required and custom/self-hosted base URLs are not supported. Local extension implements official endpoints and restricts remote custom endpoints to HTTPS or explicit loopback. | Ticket 08 added strict WAV/Ogg Opus validation, ordered long-recording splitting, content-routed ASR ffmpeg normalization for other media, TTS MP3/M4A/FLAC/OGG/Opus conversion with encoder preflight and a credential-free converter environment, plus security and boundary regression tests. No third-party speech package was installed. Live API, WSL2 and native Windows behavior remain unverified; macOS conversion tests use separately prepared FFmpeg 9.1. | Direct integration remains the implementation of record on macOS and Linux/Node offline evidence, retained as experimental pending live and deferred-platform evidence. No package installation is approved by this shortlist. |
| Image generation/editing | `@abhishek944/pi-image-gen`; `oira666_pi-image-generation`; `@howaboua/pi-codex-imagegen` (third-party) | Pi package pages expose install commands, owners and licenses. `pi-image-gen` covers multiple providers; Codex imagegen covers Codex OAuth/OpenAI API; oira package covers GPT Image. | No candidate evidence yet for GrsAI's Nano Banana/GPT Image model list and parameter contract. Mostly no OS support matrix; dependencies and source not reviewed. | Prefer one integration only if it supports the user's GrsAI configuration and required model/input/output behaviors; otherwise assess a minimal official GrsAI API adapter. |
| Blender | `@luxuride-pi/blender` plus separate `@luxuride-pi/blender-bridge` | Pi package doc says npm install for extension; separate GPL-3.0-or-later Python bridge is required; extension package is MIT; flatpak support is mentioned. | Dual-license review required; requires a bridge checkout and Blender install; actual platform matrix and source/security review pending. | Review bridge licensing and supported OS/Blender versions. Compare with an MCP option only from its primary repository docs. |
| Unity | `@luxuride-pi/unity-vrchat`; `@aefree/pi-unity` | Pi package pages document Unity/VRChat-specific and CLI-based integration alternatives. | VRChat integration is deliberately limited to Unity 2022.3 LTS. Generic CLI integration has separate CLI/pipeline prerequisites. No evidence of parity with the reference Blender/Unity workflow on all targets. | First decide which user tasks from the existing Unity launcher are required, then compare each candidate and platform prerequisites. |
| SillyTavern | `2722550596/pi-sillytavern-bridge` (third-party) | GitHub README describes roleplay presets/worldbook and JSONL chat import with an install script. | Does not appear to implement the reference's specific AI Response Configuration JSON import/temperature/max-token behavior. License wording is not a conventional explicit grant and must be reviewed. | No selection until the exact AI preset JSON semantics are compared and license is clarified. |
| Purge / community tools | No pi-compatible official/third-party candidate verified yet | Reference source is `darklinden/dsh-purge-community` (darklinden-owned). | Need current repository source and package/protocol review; DSH plugin is not directly usable in pi. | Search pi-native/third-party alternatives before considering migration/adaptation of the original. |
| Model bridge | Reference source is `darklinden/ai-bridge` (darklinden-owned); reference executable was not source-inspected | Reference README calls it a local model bridge and says it serves configured context window. | Exact user-visible behavior, license, supported platforms and pi integration seam not yet verified. | Inspect only the bridge's README/config/build contract, then compare pi's existing provider support before deciding to migrate. |
| Tavily | Existing pi-agent `.env.example` and home generator declare optional Tavily MCP | Current project documents an optional Tavily server row and variable interpolation. | Actual service call, API behavior and platform operation not verified in this task. | Retain current implementation and verify only in later platform acceptance; no alternate package needed unless tests fail. |
| CCC and helpers | Reference `.env.example` declares CCC endpoint/model/token; helper tasks listed in reference README | Names and broad tasks are known; `ccc` was not source-inspected. | Exact stable contract and standalone-vs-agent role are not yet verified. | Read the narrow CLI help/source for each task before proposing a replacement. |

## Selection record required per integration

Before acquisition, compare the exact reference task against pi-native behavior and the shortlist. Use the reference README to locate only that tool's help or corresponding implementation; never source the reference environment, run its installers, or import its runtime. When the reference is missing, state which contract remains unknown. Recheck current sources instead of assuming a historical listing is accurate.

Append one dated decision per capability here: reference entry and observable example; candidate owner, original/fork status, upstream URL and revision; published artifact/version and integrity evidence; license and transitive dependencies including install scripts; platform prerequisites; permissions, outbound data, credential handling and logging; accepted and missing behaviors; alternatives rejected and why; approval reference or pending decision. Distinguish reviewed, approved to install, integrated and platform-tested. Stop before installation if any required decision is missing.

Photocraft currently has no verified selection here. Check the reference automation entry and supported authorization before proposing one. For commit, sync, comment removal and CCC, create separate decisions even though the shortlist groups them. Preserve human control over Git and filesystem effects.

## Source references

- [Pi DeepSeek TTS package](https://pi.dev/packages/@pi-dstools/tts)
- [Pi DeepSeek ASR package](https://www.npmjs.com/package/@pi-dstools/asr)
- [pi-dstools repository README](https://github.com/YogiLiu/pi-dstools/blob/main/README.md)
- [Pi image generation package](https://pi.dev/packages/@abhishek944/pi-image-gen)
- [Pi Codex image generation package](https://pi.dev/packages/@howaboua/pi-codex-imagegen)
- [Pi Blender package](https://pi.dev/packages/@luxuride-pi/blender)
- [Pi Unity VRChat package](https://pi.dev/packages/@luxuride-pi/unity-vrchat)
- [Pi Unity CLI integration](https://pi.dev/packages/@aefree/pi-unity)
- [SillyTavern pi bridge repository](https://github.com/2722550596/pi-sillytavern-bridge)
- [DeepSeek ASR API](https://api-docs.deepseek.com/guides/asr)
- [DeepSeek TTS API](https://api-docs.deepseek.com/guides/tts)

## Current integration status

The direct DeepSeek speech integration is the retained implementation. Ticket 08 addresses its earlier parity gaps with offline evidence on macOS and Docker Linux; those results do not establish live DeepSeek API behavior, WSL2 or native Windows runtime support. FFmpeg is an optional external prerequisite for compressed TTS output and arbitrary-media ASR, is never installed at startup, and the Node-only Linux test image lacks it. No other candidate has been installed.
