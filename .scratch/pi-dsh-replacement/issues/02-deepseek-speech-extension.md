# DeepSeek speech tools for pi

Type: task
Status: ready-for-agent
Blocked by: 01

## Scope

Provide pi-native `deepseek_tts` and `deepseek_asr` tools using the DeepSeek official `/v1/tools/tts` and `/v1/tools/asr` APIs, with credentials supplied through `DEEPSEEK_API_KEY` and optional `DEEPSEEK_BASE_URL`. Mount the extension from both launchers unless `PIA_DEEPSEEK_SPEECH=off`.

## Implemented contract

- TTS accepts WAV or PCM output, `stella` or `tide`, text up to 10,000 characters and request JSON up to 64 KiB.
- ASR accepts local 16-bit PCM WAV with supported sample rate/channel/duration or an Ogg container signature up to 8 MiB; the API limit is 120 seconds. Ogg Opus stream validity and duration are not checked locally.
- TTS output is written as a new file under the current workspace, with no overwrite. Speech file paths are constrained to the workspace.
- The extension uses native Node fetch and no new package dependency. Network and filesystem behavior have synthetic offline tests.

## Known gaps versus reference CLI

- ASR does not transcode arbitrary audio/video through ffmpeg.
- ASR does not split recordings longer than 120 seconds or provide per-chunk behavior.
- TTS does not transcode WAV/PCM to MP3, M4A, FLAC, OGG or Opus.
- Ogg Opus duration is not parsed before request submission.
- The TTS response size limit is a local safety cap, not an upstream contract claim.
- Native Windows runtime, audio tool invocation and cross-platform workspace filesystem behavior remain unverified.

## Verification

- `node --test test/deepseek-speech.test.mjs`
- `node test/smoke.mjs`
- Verify actual audio behavior only with user-provided credentials and explicit approval for API usage; no credentials or live requests are part of the current tests.

## Platform evidence

- macOS: offline protocol tests only; runtime and live API behavior not yet verified
- Linux: not yet verified in this issue
- WSL2: not yet verified in this issue
- Native Windows: not yet verified; `pwsh` and native audio behavior are unavailable in the current environment
