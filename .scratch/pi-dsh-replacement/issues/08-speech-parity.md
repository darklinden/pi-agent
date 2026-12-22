# DeepSeek speech parity and security closure

Type: task
Status: ready-for-agent
Blocked by: 02, 06, 07

## Scope

Review secret transport, custom endpoints, media conversion, long-audio splitting, encodings and four-platform runtime behavior. Close gaps or record explicit exceptions.

## Acceptance

Live API checks require user credentials and explicit approval; offline tests never read real secrets.

## Execution checklist

Compare [02](02-deepseek-speech-extension.md) with the [speech sources](../component-selection.md). Work in `assets/deepseek-speech.mjs`, its pi entry and `test/deepseek-speech.test.mjs`. First replace system-temp/permanent cleanup in the test fixture with the [safe fixture rules](../README.md#offline-runbook). Then run `node --test test/deepseek-speech.test.mjs` on both current targets.

- [ ] ASR: validate WAV and both Ogg suffixes with actual Opus stream and duration fixtures. Check malformed/truncated input, 8 MiB and 120-second boundaries, ordered splitting, per-chunk failure, cancellation and no misleading partial transcript.
- [ ] TTS: validate voice, request size, WAV/PCM and required MP3, M4A, FLAC, OGG and Opus conversions. Verify decoded format and duration, no overwrite, and actionable missing-ffmpeg errors. Use only a reviewed, explicitly prepared converter.
- [ ] Both tools: test workspace escape and link rejection, missing key, remote HTTP refusal before dispatch, HTTPS, explicit loopback including IPv6, redirect refusal and sanitized errors. Mock transport for every offline case, including invalid endpoints. Never echo service error bodies containing credentials.
- [ ] Record ASR and TTS independently. Confirm pi registration and opt-out in isolated launchers. Live requests need separate approval; unresolved parity requires a specific exception or stays open. Next candidates 09–11.
