# DeepSeek speech tools for pi

Type: task
Status: resolved
Blocked by: 01

## Scope

Provide pi-native `deepseek_tts` and `deepseek_asr` tools using the DeepSeek official `/v1/tools/tts` and `/v1/tools/asr` APIs, with credentials supplied through `DEEPSEEK_API_KEY` and optional `DEEPSEEK_BASE_URL`. Mount the extension from both launchers unless `PIA_DEEPSEEK_SPEECH=off`.

## Implemented contract

- TTS accepts WAV or PCM output, `stella` or `tide`, text up to 10,000 characters and request JSON up to 64 KiB.
- ASR accepts local 16-bit PCM WAV with supported sample rate/channel/duration or an Ogg container signature up to 8 MiB; the API limit is 120 seconds. Ogg Opus stream validity and duration are not checked locally.
- TTS output is written as a new file under the current workspace, with no overwrite. Speech file paths are constrained to the workspace.
- The extension uses native Node fetch and no new package dependency. Network and filesystem behavior have synthetic offline tests.
- Custom endpoints must use HTTPS unless they resolve to `localhost`, `127.0.0.1`, or `::1`; redirects are rejected so the bearer token is not forwarded to a different endpoint.

## Known gaps versus reference CLI

- ASR does not transcode arbitrary audio/video through ffmpeg.
- ASR does not split recordings longer than 120 seconds or provide per-chunk behavior.
- TTS does not transcode WAV/PCM to MP3, M4A, FLAC, OGG or Opus.
- Ogg Opus duration is not parsed before request submission.
- The TTS response size limit is a local safety cap, not an upstream contract claim.
- Native Windows runtime, audio tool invocation and cross-platform workspace filesystem behavior remain unverified.
- The separately tracked ticket 08 owns remaining parity gaps and full security/platform closure; this ticket does not claim complete DSH speech equivalence.

## Verification

- `node --test test/deepseek-speech.test.mjs`
- `node test/smoke.mjs`
- Verify actual audio behavior only with user-provided credentials and explicit approval for API usage; no credentials or live requests are part of the current tests.

## Answer

Registered `deepseek_tts` and `deepseek_asr` pi tools using the official DeepSeek tool endpoints, with workspace-constrained local file handling and synthetic offline protocol tests. The extension is mounted by both launcher paths when enabled. Custom remote endpoints require HTTPS; plaintext HTTP is allowed only for loopback development endpoints. Redirects are refused.

Verification on the current macOS host:

- `node --test test/deepseek-speech.test.mjs` — 5 passed, 0 skipped.
- `node test/smoke.mjs` — all checks passed, including launcher extension order.
- Tests use synthetic credentials and mocked HTTP responses. No live API request or real credential was used.

Platform evidence:

- macOS: supported and tested for offline protocol behavior and launcher mount smoke test; live service/audio behavior not tested.
- Linux: not yet verified.
- WSL2: not yet verified.
- Native Windows: not yet verified; `pwsh` and native audio behavior are unavailable in this environment.

Ticket 08 remains responsible for media conversion, long-recording splitting, additional output encodings, Ogg Opus duration validation, and complete security/platform acceptance. Ticket 03 is the next ticket unblocked by ticket 01; ticket 08 remains blocked by this ticket, 06 and 07.

## Platform evidence

- macOS: offline protocol tests only; runtime and live API behavior not yet verified
- Linux: not yet verified in this issue
- WSL2: not yet verified in this issue
- Native Windows: not yet verified; `pwsh` and native audio behavior are unavailable in the current environment
