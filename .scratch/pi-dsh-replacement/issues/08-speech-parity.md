# DeepSeek speech parity and security closure

Type: task
Status: resolved
Blocked by: 02, 06, 07

## Scope

Review secret transport, custom endpoints, media conversion, long-audio splitting, encodings and four-platform runtime behavior. Close gaps or record explicit exceptions.

## Acceptance

Live API checks require user credentials and explicit approval; offline tests never read real secrets.

## Execution checklist

Compare [02](02-deepseek-speech-extension.md) with the [speech sources](../component-selection.md). Work in `assets/deepseek-speech.mjs`, its pi entry and `test/deepseek-speech.test.mjs`. First replace system-temp/permanent cleanup in the test fixture with the [safe fixture rules](../README.md#offline-runbook). Then run `node --test test/deepseek-speech.test.mjs` on both current targets.

- [x] ASR: validate WAV and both Ogg suffixes with actual Opus stream and duration fixtures. Check malformed/truncated input, 8 MiB and 120-second boundaries, ordered splitting, per-chunk failure, cancellation and no misleading partial transcript.
- [x] TTS: validate voice, request size, WAV/PCM and required MP3, M4A, FLAC, OGG and Opus conversions. Verify decoded format and duration, no overwrite, and actionable missing-ffmpeg errors. Use only a reviewed, explicitly prepared converter.
- [x] Both tools: test workspace escape and link rejection, missing key, remote HTTP refusal before dispatch, HTTPS, explicit loopback including IPv6, redirect refusal and sanitized errors. Mock transport for every offline case, including invalid endpoints. Never echo service error bodies containing credentials.
- [x] Record ASR and TTS independently. Confirm pi registration and opt-out in isolated launchers. Live requests need separate approval; unresolved parity requires a specific exception or stays open. Next candidates 09–11.

## Answer

Delivered slice and entry: `assets/deepseek-speech.mjs` now provides the shared speech contract behind the registered `deepseek_tts` and `deepseek_asr` tools in `assets/deepseek-speech.ts`. The earlier fixture cleanup was replaced with repository `tmp/` fixtures moved to OS trash. No pre-existing mixed working-tree changes were used or included.

- **ASR:** Strict 16-bit PCM WAV and both `.ogg`/`.opus` Ogg Opus suffixes are parsed locally, including RIFF bounds, PCM alignment, page CRCs, lacing continuations, sequence/EOS rules and granule-derived duration. Every upload fits 8 MiB and 120 seconds. Long WAV is rebuilt in ordered PCM chunks; long Ogg Opus is repaged into self-contained Ogg streams with cloned headers and normalized granules. Every other input is routed to the configured external ffmpeg by content, without an extension whitelist: this includes non-baseline WAV encodings/rates/channels, `.ogg` streams whose first packet is not OpusHead, and media with an unknown suffix. ffmpeg decodes the first audio track to a safety-capped 16 kHz mono PCM WAV, then enters the same splitter. Malformed baseline WAV/Ogg Opus is rejected locally; corrupt or non-media content fails in conversion before network. A later-chunk failure or cancellation rejects the whole call; no partial transcript is returned.
- **TTS:** `stella`/`tide`, the 10,000-code-point and 64 KiB request checks, and formats `wav`, `pcm`, `mp3`, `m4a`, `flac`, `ogg`, `opus` are validated. The 64 KiB JSON guard is defense in depth: worst-case JSON escaping of 10,000 Unicode code points stays below it (10,000 escaped NULs produce a body over 60 KiB), verified against the encoded boundary. Direct WAV/PCM are stored byte-for-byte as returned. Compressed formats require the prepared converter's version and required encoder to pass preflight before dispatch, request raw PCM at the API boundary and are encoded only after the response arrives; output is written with exclusive creation only after successful encoding, so existing files and failed conversions never leave a partial or overwritten result. Converter stderr is not echoed.
- **Both tools:** missing/control-character keys and malformed, credential-bearing or insecure endpoints fail before dispatch. HTTPS is accepted; plaintext HTTP is allowed only for explicit `localhost`, `127.0.0.1` or IPv6 `[::1]` loopback. Fetch runs with redirect refusal, including redirect responses and transport redirect hints. Non-OK service bodies and raw transport errors are never echoed. Workspace escapes, relative/absolute traversal, symlink components, non-regular inputs and existing outputs are rejected locally. External cancellation is honored before dispatch, during fetch, between ASR chunks, during converter execution and during response handling. Converter children receive only a minimal environment allowlist and never inherit `DEEPSEEK_API_KEY` or launcher credentials.

Reference task and reviewed source/version/license: the approved speech row and four-platform evidence rules in `spec.md`, the originating issue 02 contract and this ticket. The implementation and tests are repository-owned; no third-party package, source or dependency was installed or vendored. FFmpeg 9.1 arm64 (Homebrew build reporting `--enable-gpl --enable-version3`, GPLv3) is an external executable prerequisite, invoked directly with an argument array and no shell. `ffprobe` 9.1 is only a test oracle. The converter is never downloaded, installed or resolved through a shell or package helper. The executable itself is a trusted operator prerequisite: `PIA_FFMPEG` can pin a reviewed absolute path; otherwise `ffmpeg` is resolved from the prepared `PATH`. Version, runnability and TTS encoder availability are preflighted, but this is not a binary integrity or license audit of arbitrary PATH contents.

Prerequisites and data sent: `DEEPSEEK_API_KEY` authenticates requests to `https://api.deepseek.com` (or an explicitly configured `DEEPSEEK_BASE_URL`); TTS sends the text and selected voice/format controls, and ASR sends the audio chunks. Compressed TTS and any ASR needing conversion additionally require a separately prepared `ffmpeg` on `PATH` or explicit `PIA_FFMPEG`; direct WAV/PCM TTS and baseline WAV/Ogg Opus ASR do not. Normalized ASR input and converted TTS output are capped at 256 MiB, and TTS responses at 256 MiB. All tests use synthetic credentials, synthetic text, generated or repository-owned audio and mocked HTTP transport. No live DeepSeek request, real credential, real home configuration or TUI/model call was used.

Exact commands and fixture setup: from the repository root on macOS, Node v26.15.0. The test creates a unique `tmp/deepseek-speech-test-*` fixture and its `after` hook moves it to the real OS trash through `bin/trash`.

```sh
node --test test/deepseek-speech.test.mjs
```

Docker run used Engine 29.8.2 arm64, local image `node:22-bookworm` (`sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63`, Node v22.24.0, linux/arm64), `--pull=never --network none --read-only`, UID/GID 501:20 and one fresh host fixture as the only writable mount. The fixture was moved to OS trash afterward; the container has no ffmpeg, ffprobe, zsh or pi.

```sh
fixture=$(mktemp -d "$PWD/tmp/docker-speech-XXXXXX")
docker run --pull=never --network none --read-only --user "$(id -u):$(id -g)" \
  -e HOME=/work/tmp -w /work \
  -v "$PWD/test/deepseek-speech.test.mjs:/work/test/deepseek-speech.test.mjs:ro" \
  -v "$PWD/assets/deepseek-speech.mjs:/work/assets/deepseek-speech.mjs:ro" \
  -v "$PWD/assets/deepseek-speech.ts:/work/assets/deepseek-speech.ts:ro" \
  -v "$PWD/test/fixtures/speech/real-opus.ogg:/work/test/fixtures/speech/real-opus.ogg:ro" \
  -v "$fixture:/work/tmp" \
  node:22-bookworm node --test test/deepseek-speech.test.mjs
./bin/trash "$fixture"
```

macOS: 28 tests, 28 passed, 0 failed, 0 skipped. Docker Linux: 28 tests, 24 passed, 0 failed, 4 skipped with explicit reasons (three real-ffmpeg/ffprobe media tests and the zsh isolated-launcher test). The missing-converter, encoder-preflight and environment-boundary tests still passed in Docker through fake/missing executables; they do not count as real conversion evidence.

Final macOS repository regression: `node --test test/*.test.mjs` ran 69 tests, 63 passed, 0 failed, 6 skipped (5 PowerShell cases with `pwsh` unavailable and 1 Linux-specific XDG adapter case); `node test/smoke.mjs` reported `ALL PASS`. These are offline current-host checks outside the speech counts above; they do not close deferred platform or live-evidence cells.

### ASR

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported with external prerequisite | Direct WAV/Ogg Opus validation, exact 120-second/8 MiB boundaries, 250-second WAV ordered 120/120/10-second splitting, 121-second real-Opus 120+1-second repaging and decoded duration, malformed/checksum tests, later-429 failure and pre/mid-response cancellation passed. CRC-valid synthetic Ogg pages at exactly 8 MiB stayed a single upload; the same container at 8 MiB+1 split into ordered valid Ogg chunks each within both limits with duration preserved (container-level evidence; the real Opus fixture supplies decoder-valid audio evidence). With the prepared FFmpeg, real MP3, M4A/AAC, FLAC, WebM/libopus, Ogg Vorbis, 44.1 kHz stereo float WAV and an MP3 carrying the unknown `.mystery` suffix normalized to valid 16 kHz mono WAV with duration within 0.12 seconds of the generated 1.25-second source; a 125-second MP3 became two ordered WAV uploads of 120 and about 5 seconds under both limits. Corrupt media failed before dispatch; missing ffmpeg gave an actionable error before dispatch; aborting a running converter cancelled with no request. Live ASR remains unverified. |
| Docker Linux | partially verified; ffmpeg-dependent normalization not yet verified | All direct WAV/Ogg parsing, the exact/oversized synthetic Ogg byte-boundary cases, boundaries, splitting, cancellation and security cases passed on Node v22.24.0. The real MP3/M4A/FLAC/WebM/Ogg Vorbis/float-WAV/unknown-suffix normalization and long normalized-media tests were skipped because the image lacks ffmpeg/ffprobe, so actual Linux decoding is missing proof and is not accepted as passed. Missing/slow fake converter behavior passed. Live ASR remains unverified. |
| WSL2 | not yet verified | Deferred by ticket 04; not run or waived. |
| Native Windows | not yet verified | Deferred by ticket 05; not run or waived. |

### TTS

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported with external prerequisite | Direct WAV and raw PCM stored exactly; both voices, 10,000-code-point acceptance, 10,001-code-point rejection and bounded request JSON checked before dispatch, including the NUL-escaped worst case over 60 KiB and under 64 KiB. With prepared FFmpeg 9.1, mocked API PCM converted to MP3 (codec mp3/container mp3), M4A (AAC/mp4-family), FLAC (flac), OGG (Vorbis/ogg) and Opus (opus/ogg); ffprobe identified each stream and FFmpeg decoded each to about 1.25 seconds within 0.2 seconds for lossy codecs and 0.02 seconds for FLAC. The existing output stayed present and was not re-fetched. Missing executable produced an actionable install/`PIA_FFMPEG` error before dispatch; a converter reporting a version but lacking libmp3lame was rejected by encoder preflight before dispatch with the encoder name and `PIA_FFMPEG` guidance. A converter advertising libmp3lame then failing at encode time was dispatched once, returned an actionable sanitized error, left no file and did not echo stderr. Live TTS remains unverified. |
| Docker Linux | partially verified; compressed-output conversion not yet verified | Direct WAV/PCM, validation, security, missing-converter, missing-encoder preflight and encode-failure preservation passed on Node v22.24.0. The real MP3/M4A/FLAC/OGG/Opus encode/decode test was skipped because the image lacks ffmpeg/ffprobe; actual Linux codec output is missing proof and is not accepted as passed. Live TTS remains unverified. |
| WSL2 | not yet verified | Deferred by ticket 04; not run or waived. |
| Native Windows | not yet verified | Deferred by ticket 05; not run or waived. |

### Shared security and pi integration

| Platform | State | Observed result, counts, missing proof |
|---|---|---|
| macOS | supported and tested | Both tools passed the same synthetic matrix: invalid URI schemes/credentials/query/fragment/deceptive hosts and missing keys before dispatch; HTTPS and IPv4/IPv6 loopback acceptance; mocked 302 redirect refusal with `redirect: "error"`; sanitized 401 bodies and thrown transport errors containing marker secrets; workspace/symlink/outside-file refusal; mid-flight abort. A converter probe under synthetic `DEEPSEEK_API_KEY`, `PIA_AUTH_TOKEN` and unrelated private variables observed none of them and received no API request. Registration was imported from the real TypeScript entry with a minimal `typebox` resolve hook and fake pi, asserting both tool names and the seven-format schema. The isolated copied launcher used zsh 5.9, a fake `pi`, synthetic `.env`, clean allowlisted environment and `PIA_DRY_RUN=1`; default mounted the fixture extension, inherited `PIA_DEEPSEEK_SPEECH=off` and `.env` opt-out both omitted it. Live endpoint/TLS behavior remains unverified. |
| Docker Linux | partially verified; zsh launcher not yet verified | The shared mocked security matrix, converter environment-isolation test, Node v22.24.0 registration/type-stripping hook and fake missing/limited/failing converter cases passed. The isolated launcher case was skipped because zsh is unavailable, so Linux launcher opt-out is missing proof and is not accepted as passed. This is container evidence, not WSL2 evidence. |
| WSL2 | not yet verified | Deferred by ticket 04; not run or waived. |
| Native Windows | not yet verified | Deferred by ticket 05; not run or waived. |

Open gaps / approved exceptions and decision references: no product-parity gap against the ticket remains unaddressed and no exception was requested or approved. Live DeepSeek service behavior is unverified because credentials and separate explicit approval were not supplied. Linux actual ffmpeg encoding/normalization and the Linux zsh launcher were not verified in the Node-only image; no prerequisite was installed or downloaded. WSL2 and native Windows remain deferred, not passed or waived. The known gaps listed by ticket 02 (arbitrary-media ASR, long-audio splitting, compressed TTS encodings and Ogg Opus duration validation) are closed in code and covered by macOS offline evidence; an arbitrary-media conversion still requires an operator-prepared ffmpeg build able to decode that codec. README keeps the tools marked experimental while the live and deferred-platform evidence is incomplete. The remaining uncertainty is platform/live-service evidence, not an approved parity exception.

Next eligible ticket and remaining blockers: ticket 08 resolves the macOS/Docker Linux phase slice and unblocks 09 image generation, 10 app integrations and 11 specialized services; 12 maintenance helpers is already eligible from 06/07. Numeric order selects 09 next. Deferred WSL2 (04), native Windows (05), final backfill and full-suite acceptance remain open; full DSH replacement is not claimed.
