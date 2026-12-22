import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inspectWav, synthesizeSpeech, transcribeAudio } from "../assets/deepseek-speech.mjs";

function wav({ sampleRate = 16000, channels = 1, durationSeconds = 1, bits = 16, format = 1 } = {}) {
	const dataSize = sampleRate * channels * bits / 8 * durationSeconds;
	const buffer = Buffer.alloc(44 + dataSize);
	buffer.write("RIFF", 0);
	buffer.writeUInt32LE(36 + dataSize, 4);
	buffer.write("WAVE", 8);
	buffer.write("fmt ", 12);
	buffer.writeUInt32LE(16, 16);
	buffer.writeUInt16LE(format, 20);
	buffer.writeUInt16LE(channels, 22);
	buffer.writeUInt32LE(sampleRate, 24);
	buffer.writeUInt32LE(sampleRate * channels * bits / 8, 28);
	buffer.writeUInt16LE(channels * bits / 8, 32);
	buffer.writeUInt16LE(bits, 34);
	buffer.write("data", 36);
	buffer.writeUInt32LE(dataSize, 40);
	return buffer;
}

function temporaryDirectory() {
	return mkdtempSync(join(tmpdir(), "pi-agent-speech-"));
}

test("WAV inspection enforces PCM, channel, sample-rate and duration contract", () => {
	assert.equal(inspectWav(wav()).duration, 1);
	assert.throws(() => inspectWav(wav({ bits: 8 })), /16-bit PCM/);
	assert.throws(() => inspectWav(wav({ channels: 3 })), /mono or stereo/);
	assert.throws(() => inspectWav(wav({ sampleRate: 12345 })), /sample rate/);
	assert.throws(() => inspectWav(wav({ durationSeconds: 121 })), /120-second limit/);
});

test("ASR posts WAV as multipart and returns only validated transcript fields", async () => {
	const directory = temporaryDirectory();
	try {
		const path = join(directory, "recording.wav");
		writeFileSync(path, wav());
		let request;
		const result = await transcribeAudio({
			filePath: path,
			apiKey: "synthetic-key",
			baseUrl: "https://localhost:1234/v1/",
			workspaceRoot: directory,
			fetchImpl: async (url, options) => {
				request = { url: String(url), options };
				return Response.json({ text: "spoken words", request_id: "synthetic-id", duration_ms: 1000 });
			},
		});
		assert.equal(request.url, "https://localhost:1234/v1/tools/asr");
		assert.equal(request.options.headers.Authorization, "Bearer synthetic-key");
		assert.ok(request.options.body instanceof FormData);
		assert.equal(request.options.body.get("file").type, "audio/wav");
		assert.deepEqual(result, { text: "spoken words", durationMs: 1000, requestId: "synthetic-id" });
		assert.ok(!JSON.stringify(result).includes("synthetic-key"));
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("ASR rejects invalid extension, Ogg header, oversized input and missing key before network", async () => {
	const directory = temporaryDirectory();
	try {
		const path = join(directory, "recording.mp3");
		writeFileSync(path, Buffer.from("synthetic"));
		await assert.rejects(transcribeAudio({ filePath: path, apiKey: "k", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /WAV or Ogg Opus/);
		const ogg = join(directory, "recording.ogg");
		writeFileSync(ogg, Buffer.alloc(16));
		await assert.rejects(transcribeAudio({ filePath: ogg, apiKey: "k", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /Ogg container header/);
		writeFileSync(ogg, Buffer.alloc(8 * 1024 * 1024 + 1));
		await assert.rejects(transcribeAudio({ filePath: ogg, apiKey: "k", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /8 MiB limit/);
		writeFileSync(join(directory, "valid.wav"), wav());
		await assert.rejects(transcribeAudio({ filePath: join(directory, "valid.wav"), apiKey: "", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /not configured/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("TTS sends bearer auth, rejects overwrite and stores audio only in the requested new file", async () => {
	const directory = temporaryDirectory();
	try {
		const path = join(directory, "speech.wav");
		let request;
		const result = await synthesizeSpeech({
			text: "hello",
			outputPath: path,
			apiKey: "synthetic-key",
			baseUrl: "https://localhost:4321",
			workspaceRoot: directory,
			fetchImpl: async (url, options) => {
				request = { url: String(url), options };
				return new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } });
			},
		});
		assert.equal(request.url, "https://localhost:4321/v1/tools/tts");
		assert.equal(request.options.headers.Authorization, "Bearer synthetic-key");
		assert.deepEqual(JSON.parse(request.options.body), { text: "hello", voice_id: "stella", format: "wav", filter_markdown: true });
		assert.equal(readFileSync(path, "utf8"), "synthetic-wave");
		assert.equal(result.bytes, 14);
		await assert.rejects(synthesizeSpeech({ text: "hello", outputPath: path, apiKey: "synthetic-key", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /already exists/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("TTS rejects insecure remote HTTP endpoints and accepts loopback HTTP", async () => {
	await assert.rejects(synthesizeSpeech({ text: "", apiKey: "k" }), /must not be empty/);
	await assert.rejects(synthesizeSpeech({ text: "x", apiKey: "k", format: "mp3" }), /wav or pcm/);
	await assert.rejects(synthesizeSpeech({ text: "x".repeat(10001), apiKey: "k" }), /10,000-character limit/);
	await assert.rejects(synthesizeSpeech({ text: "hello", apiKey: "k", baseUrl: "file:///tmp" }), /HTTP\(S\) base URL/);
	await assert.rejects(synthesizeSpeech({ text: "hello", apiKey: "k", baseUrl: "http://example.test" }), /HTTPS or loopback HTTP/);
	const directory = temporaryDirectory();
	try {
		const result = await synthesizeSpeech({
			text: "hello",
			apiKey: "k",
			baseUrl: "http://127.0.0.1:4321",
			outputPath: join(directory, "speech.wav"),
			workspaceRoot: directory,
			fetchImpl: async () => new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } }),
		});
		assert.equal(result.bytes, 14);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
