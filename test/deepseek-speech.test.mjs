import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspectOggOpus, inspectWav, synthesizeSpeech, transcribeAudio } from "../assets/deepseek-speech.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "deepseek-speech-test-"));
const REAL_OPUS_OGG = readFileSync(join(ROOT, "test/fixtures/speech/real-opus.ogg"));
const FFMPEG = process.env.PIA_FFMPEG || "ffmpeg";
const ffmpegProbe = spawnSync(FFMPEG, ["-hide_banner", "-version"], { encoding: "utf8" });
const converterAvailable = !ffmpegProbe.error && ffmpegProbe.status === 0;
const zshProbe = spawnSync("zsh", ["--version"], { encoding: "utf8" });
const zshAvailable = !zshProbe.error && zshProbe.status === 0;

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) return;
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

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

function pcmSpeech(durationSeconds = 1.25) {
	const samples = Math.round(24000 * durationSeconds);
	const buffer = Buffer.alloc(samples * 2);
	for (let index = 0; index < samples; index++) {
		buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * index) / 24000) * 7000), index * 2);
	}
	return buffer;
}

function encodeAudioFixture(outputPath, args, pcm = pcmSpeech(1.25)) {
	const result = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "pipe:0", ...args, outputPath], {
		input: pcm,
		maxBuffer: 16 * 1024 * 1024,
	});
	assert.equal(result.status, 0, String(result.stderr));
}

function fixtureDirectory(name) {
	const directory = join(FIXTURE, name);
	mkdirSync(directory, { recursive: true });
	return directory;
}

function testOggCrc(buffer) {
	let crc = 0;
	for (const byte of buffer) {
		crc ^= byte << 24;
		for (let bit = 0; bit < 8; bit++) crc = (crc & 0x80000000) !== 0 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
	}
	return crc >>> 0;
}

function repageOgg(page, { headerType, granule, sequence }) {
	const header = Buffer.alloc(27);
	header.write("OggS", 0, "ascii");
	header[4] = 0;
	header[5] = headerType;
	header.writeBigInt64LE(BigInt(granule), 6);
	page.copy(header, 14, 14, 22);
	header.writeUInt32LE(sequence, 18);
	header.writeUInt32LE(0, 22);
	header[26] = page[26];
	const segmentTable = page.subarray(27, 27 + page[26]);
	const payload = page.subarray(27 + page[26]);
	const complete = Buffer.concat([header, segmentTable, payload]);
	complete.writeUInt32LE(testOggCrc(complete), 22);
	return complete;
}

function longOpusFixture(halfSeconds) {
	const firstPageLength = 27 + REAL_OPUS_OGG[26] + REAL_OPUS_OGG.subarray(27, 27 + REAL_OPUS_OGG[26]).reduce((total, value) => total + value, 0);
	const secondPageLength = 27 + REAL_OPUS_OGG[firstPageLength + 26] + REAL_OPUS_OGG.subarray(firstPageLength + 27, firstPageLength + 27 + REAL_OPUS_OGG[firstPageLength + 26]).reduce((total, value) => total + value, 0);
	const audioPage = REAL_OPUS_OGG.subarray(firstPageLength + secondPageLength);
	const pages = [REAL_OPUS_OGG.subarray(0, firstPageLength), REAL_OPUS_OGG.subarray(firstPageLength, firstPageLength + secondPageLength)];
	for (let index = 0; index < halfSeconds; index++) {
		pages.push(repageOgg(audioPage, { headerType: index === halfSeconds - 1 ? 4 : 0, granule: 24312n + 24000n * BigInt(index), sequence: index + 2 }));
	}
	return Buffer.concat(pages);
}

function opusPayloadForPageSize(size) {
	for (let quotient = 0; quotient <= 254; quotient++) {
		const low = 256 * quotient + 28;
		const high = low + 254;
		if (size >= low && size <= high) return 255 * quotient + (size - low);
	}
	return -1;
}

function sizedSyntheticOgg(targetBytes, granuleStep) {
	const firstPageLength = 27 + REAL_OPUS_OGG[26] + REAL_OPUS_OGG.subarray(27, 27 + REAL_OPUS_OGG[26]).reduce((total, value) => total + value, 0);
	const secondPageLength = 27 + REAL_OPUS_OGG[firstPageLength + 26] + REAL_OPUS_OGG.subarray(firstPageLength + 27, firstPageLength + 27 + REAL_OPUS_OGG[firstPageLength + 26]).reduce((total, value) => total + value, 0);
	const headers = [REAL_OPUS_OGG.subarray(0, firstPageLength), REAL_OPUS_OGG.subarray(firstPageLength, firstPageLength + secondPageLength)];
	let remaining = targetBytes - firstPageLength - secondPageLength;
	const sizes = [];
	while (remaining > 0) {
		let candidate = Math.min(65306, remaining);
		while (candidate >= 29 && opusPayloadForPageSize(candidate) < 0) candidate--;
		if (candidate < 29) throw new Error("cannot represent synthetic Ogg page size");
		if (remaining - candidate > 0 && remaining - candidate < 29) {
			candidate = remaining - 29;
			while (candidate >= 29 && opusPayloadForPageSize(candidate) < 0) candidate--;
			if (candidate < 29) throw new Error("cannot represent synthetic Ogg tail");
		}
		sizes.push(candidate);
		remaining -= candidate;
	}
	const serial = REAL_OPUS_OGG.readUInt32LE(14);
	const pages = [...headers];
	for (const [index, size] of sizes.entries()) {
		const payloadLength = opusPayloadForPageSize(size);
		const lacing = [...Array(Math.floor(payloadLength / 255)).fill(255), payloadLength % 255];
		const header = Buffer.alloc(27);
		header.write("OggS", 0, "ascii");
		header[4] = 0;
		header[5] = index === sizes.length - 1 ? 4 : 0;
		header.writeBigInt64LE(312n + BigInt(granuleStep) * BigInt(index + 1), 6);
		header.writeUInt32LE(serial, 14);
		header.writeUInt32LE(index + 2, 18);
		header.writeUInt32LE(0, 22);
		header[26] = lacing.length;
		const page = Buffer.concat([header, Buffer.from(lacing), Buffer.alloc(payloadLength, 0x5a)]);
		page.writeUInt32LE(testOggCrc(page), 22);
		pages.push(page);
	}
	return Buffer.concat(pages);
}

test("WAV inspection enforces PCM, channel, sample-rate and duration contract", () => {
	assert.equal(inspectWav(wav()).duration, 1);
	assert.throws(() => inspectWav(wav({ bits: 8 })), /16-bit PCM/);
	assert.throws(() => inspectWav(wav({ channels: 3 })), /mono or stereo/);
	assert.throws(() => inspectWav(wav({ sampleRate: 12345 })), /sample rate/);
	assert.throws(() => inspectWav(wav({ durationSeconds: 121 })), /120-second limit/);
});

test("ASR posts WAV as multipart and returns only validated transcript fields", async () => {
	const directory = fixtureDirectory("asr-wav");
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
});

test("ASR rejects non-media, malformed Ogg header and missing key before network", async () => {
	const directory = fixtureDirectory("asr-invalid");
	const path = join(directory, "recording.txt");
	writeFileSync(path, Buffer.from("synthetic"));
	await assert.rejects(
		transcribeAudio({ filePath: path, apiKey: "k", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }),
		/Ogg Opus|ffmpeg could not decode|ffmpeg is required/,
	);
	const ogg = join(directory, "recording.ogg");
	writeFileSync(ogg, Buffer.alloc(16));
	await assert.rejects(transcribeAudio({ filePath: ogg, apiKey: "k", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /Ogg container header/);
	writeFileSync(join(directory, "valid.wav"), wav());
	await assert.rejects(transcribeAudio({ filePath: join(directory, "valid.wav"), apiKey: "", workspaceRoot: directory, fetchImpl: () => assert.fail("network must not run") }), /not configured/);
});

test("TTS sends bearer auth, rejects overwrite and stores audio only in the requested new file", async () => {
	const directory = fixtureDirectory("tts-wav");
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
});

test("TTS rejects insecure remote HTTP endpoints and accepts loopback HTTP", async () => {
	await assert.rejects(synthesizeSpeech({ text: "", apiKey: "k" }), /must not be empty/);
	await assert.rejects(synthesizeSpeech({ text: "x", apiKey: "k", format: "wma" }), /format must be/i);
	await assert.rejects(synthesizeSpeech({ text: "x", apiKey: "k", voiceId: "nova" }), /stella or tide/);
	await assert.rejects(synthesizeSpeech({ text: "x".repeat(10001), apiKey: "k" }), /10,000-character limit/);
	await assert.rejects(synthesizeSpeech({ text: "hello", apiKey: "k", baseUrl: "file:///tmp" }), /HTTP\(S\) base URL/);
	await assert.rejects(synthesizeSpeech({ text: "hello", apiKey: "k", baseUrl: "http://example.test" }), /HTTPS or loopback HTTP/);
	const directory = fixtureDirectory("tts-loopback");
	const result = await synthesizeSpeech({
		text: "hello",
		apiKey: "k",
		baseUrl: "http://127.0.0.1:4321",
		outputPath: join(directory, "speech.wav"),
		workspaceRoot: directory,
		fetchImpl: async () => new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } }),
	});
	assert.equal(result.bytes, 14);
});

test("Ogg Opus inspection validates real Opus streams and their duration for both suffixes", async () => {
	const inspection = inspectOggOpus(REAL_OPUS_OGG);
	assert.equal(inspection.channels, 1);
	assert.equal(inspection.sampleRate, 48000);
	assert.ok(Math.abs(inspection.duration - 0.5) < 0.0001);
	const directory = fixtureDirectory("asr-opus-suffixes");
	for (const suffix of [".ogg", ".opus"]) {
		const path = join(directory, `recording${suffix}`);
		writeFileSync(path, REAL_OPUS_OGG);
		const forms = [];
		const result = await transcribeAudio({
			filePath: path,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			fetchImpl: async (_url, options) => {
				forms.push(options.body);
				return Response.json({ text: `transcribed ${suffix}`, request_id: "synthetic-id", duration_ms: 500 });
			},
		});
		assert.equal(result.text, `transcribed ${suffix}`);
		assert.equal(forms.length, 1);
		assert.equal(forms[0].get("file").type, "audio/ogg");
		assert.equal(forms[0].get("file").name, `recording${suffix}`);
	}
});

test("Ogg Opus inspection rejects malformed, truncated and corrupted pages before network", async () => {
	const directory = fixtureDirectory("asr-opus-invalid");
	const network = () => assert.fail("network must not run");
	const corrupted = Buffer.from(REAL_OPUS_OGG);
	corrupted[corrupted.length - 8] ^= 0xff;
	const cases = [
		["wrong-magic", Buffer.concat([Buffer.from("Nope"), REAL_OPUS_OGG.subarray(4)])],
		["truncated", REAL_OPUS_OGG.subarray(0, REAL_OPUS_OGG.length - 20)],
		["corrupted", corrupted],
		["missing-tags", REAL_OPUS_OGG.subarray(0, 67)],
	];
	for (const [name, bytes] of cases) {
		const path = join(directory, `${name}.opus`);
		writeFileSync(path, bytes);
		await assert.rejects(
			transcribeAudio({ filePath: path, apiKey: "synthetic-key", workspaceRoot: directory, fetchImpl: network }),
			/Ogg|Opus|truncat|corrupt|checksum|header/i,
			name,
		);
	}
});

test("WAV inspection rejects malformed headers, truncated payloads and misaligned PCM", () => {
	const valid = wav();
	const badFormat = Buffer.from(valid);
	badFormat.writeUInt16LE(3, 20);
	const badBlockAlign = Buffer.from(valid);
	badBlockAlign.writeUInt16LE(3, 32);
	const misaligned = Buffer.from(valid);
	misaligned.writeUInt32LE(valid.readUInt32LE(40) - 1, 40);
	misaligned.writeUInt32LE(misaligned.readUInt32LE(4) - 1, 4);
	const badRiffSize = Buffer.from(valid);
	badRiffSize.writeUInt32LE(valid.length, 4);
	for (const sample of [
		valid.subarray(0, 20),
		valid.subarray(0, 35),
		valid.subarray(0, valid.length - 2),
		badFormat,
		badBlockAlign,
		misaligned,
		badRiffSize,
	]) {
		assert.throws(() => inspectWav(sample), /WAV|RIFF|PCM|fmt|data|chunk|truncat|align/i);
	}
});

test("ASR accepts exact 120-second and 8 MiB single WAV uploads", async () => {
	const directory = fixtureDirectory("asr-wav-exact-limits");
	const durationBoundary = join(directory, "exactly-120s.wav");
	writeFileSync(durationBoundary, wav({ sampleRate: 8000, durationSeconds: 120 }));
	const sizeBoundaryFrames = Math.floor((8 * 1024 * 1024 - 44) / 4);
	const sizeBoundary = join(directory, "exactly-8mib.wav");
	const exact = wav({ sampleRate: 48000, channels: 2, durationSeconds: sizeBoundaryFrames / 48000 });
	assert.equal(exact.length, 8 * 1024 * 1024);
	writeFileSync(sizeBoundary, exact);
	for (const path of [durationBoundary, sizeBoundary]) {
		let uploads = 0;
		const result = await transcribeAudio({
			filePath: path,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			fetchImpl: async (_url, options) => {
				uploads++;
				const bytes = Buffer.from(await options.body.get("file").arrayBuffer());
				assert.ok(bytes.length <= 8 * 1024 * 1024);
				assert.ok(inspectWav(bytes).duration <= 120);
				return Response.json({ text: "boundary", request_id: "boundary-id", duration_ms: 120000 });
			},
		});
		assert.equal(uploads, 1);
		assert.equal(result.text, "boundary");
	}
});

test("ASR splits long WAV recordings in order and fits every upload inside both limits", async () => {
	const directory = fixtureDirectory("asr-wav-split");
	const original = wav({ sampleRate: 16000, durationSeconds: 250 });
	const path = join(directory, "long.wav");
	writeFileSync(path, original);
	const uploads = [];
	const result = await transcribeAudio({
		filePath: path,
		apiKey: "synthetic-key",
		baseUrl: "https://localhost:1234",
		workspaceRoot: directory,
		fetchImpl: async (_url, options) => {
			const file = options.body.get("file");
			const bytes = Buffer.from(await file.arrayBuffer());
			uploads.push({ name: file.name, bytes });
			return Response.json({ text: `part-${uploads.length}`, request_id: `request-${uploads.length}`, duration_ms: Math.round(inspectWav(bytes).duration * 1000) });
		},
	});
	assert.equal(uploads.length, 3);
	const durations = uploads.map((upload) => inspectWav(upload.bytes).duration);
	assert.deepEqual(durations, [120, 120, 10]);
	assert.equal(uploads[0].bytes.subarray(44).compare(original.subarray(44, 44 + uploads[0].bytes.length - 44)), 0);
	assert.notEqual(uploads[0].name, uploads[1].name);
	assert.equal(result.text, "part-1 part-2 part-3");
	assert.equal(result.durationMs, 250000);
	assert.equal(result.requestId, "request-3");
	assert.ok(uploads.every((upload) => upload.bytes.length <= 8 * 1024 * 1024 && inspectWav(upload.bytes).duration <= 120));
	const large = wav({ sampleRate: 48000, channels: 2, durationSeconds: 50 });
	const largePath = join(directory, "large.wav");
	writeFileSync(largePath, large);
	const chunks = [];
	await transcribeAudio({
		filePath: largePath,
		apiKey: "synthetic-key",
		workspaceRoot: directory,
		fetchImpl: async (_url, options) => {
			const bytes = Buffer.from(await options.body.get("file").arrayBuffer());
			chunks.push(bytes);
			return Response.json({ text: `chunk-${chunks.length}`, request_id: `large-${chunks.length}`, duration_ms: 1 });
		},
	});
	assert.equal(chunks.length, 2);
	assert.equal(chunks[0].length, 8 * 1024 * 1024);
	const reassembled = Buffer.concat(chunks.map((chunk) => chunk.subarray(44)));
	assert.equal(reassembled.compare(originalData(large)), 0);
});

function originalData(wavBuffer) {
	let offset = 12;
	while (offset + 8 <= wavBuffer.length) {
		const size = wavBuffer.readUInt32LE(offset + 4);
		if (wavBuffer.toString("ascii", offset, offset + 4) === "data") return wavBuffer.subarray(offset + 8, offset + 8 + size);
		offset += 8 + size + (size % 2);
	}
	throw new Error("fixture has no data chunk");
}

test("ASR splits a long real Ogg Opus stream into valid ordered chunks", async () => {
	const directory = fixtureDirectory("asr-opus-split");
	const longPath = join(directory, "long.opus");
	writeFileSync(longPath, longOpusFixture(242));
	const uploads = [];
	const result = await transcribeAudio({
		filePath: longPath,
		apiKey: "synthetic-key",
		workspaceRoot: directory,
		fetchImpl: async (_url, options) => {
			const file = options.body.get("file");
			const bytes = Buffer.from(await file.arrayBuffer());
			uploads.push({ name: file.name, type: file.type, bytes });
			const info = inspectOggOpus(bytes);
			return Response.json({ text: `opus-${uploads.length}`, request_id: `opus-id-${uploads.length}`, duration_ms: Math.round(info.duration * 1000) });
		},
	});
	assert.equal(uploads.length, 2);
	const durations = uploads.map((upload) => Math.round(inspectOggOpus(upload.bytes).duration * 1000));
	assert.deepEqual(durations, [120000, 1000]);
	assert.ok(uploads.every((upload) => upload.type === "audio/ogg" && upload.bytes.length <= 8 * 1024 * 1024));
	assert.equal(result.text, "opus-1 opus-2");
	assert.equal(result.durationMs, 121000);
	const ffprobe = spawnSync("ffprobe", ["-version"], { encoding: "utf8" });
	if (!ffprobe.error && ffprobe.status === 0) {
		for (const [index, upload] of uploads.entries()) {
			const chunkPath = join(directory, `chunk-${index}.opus`);
			writeFileSync(chunkPath, upload.bytes);
			const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name:stream=codec_name,duration", "-of", "json", chunkPath], { encoding: "utf8" });
			assert.equal(probe.status, 0, probe.stderr);
			const parsed = JSON.parse(probe.stdout);
			assert.equal(parsed.streams[0].codec_name, "opus");
			assert.equal(parsed.format.format_name, "ogg");
			assert.ok(Math.abs(Number(parsed.streams[0].duration) - durations[index] / 1000) < 0.05);
		}
	}
});

test("ASR fails closed on a later chunk failure without returning a partial transcript", async () => {
	const directory = fixtureDirectory("asr-chunk-failure");
	const path = join(directory, "two-chunks.wav");
	writeFileSync(path, wav({ sampleRate: 8000, durationSeconds: 125 }));
	let calls = 0;
	let caught;
	try {
		await transcribeAudio({
			filePath: path,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			fetchImpl: async () => {
				calls++;
				if (calls === 1) return Response.json({ text: "misleading partial transcript", request_id: "one", duration_ms: 120000 });
				return new Response("synthetic-key rejected by upstream secret body", { status: 429 });
			},
		});
	} catch (error) {
		caught = error;
	}
	assert.ok(caught instanceof Error);
	assert.equal(calls, 2);
	assert.match(caught.message, /chunk 2 of 2/);
	assert.match(caught.message, /429/);
	assert.ok(!caught.message.includes("misleading partial transcript"));
	assert.ok(!caught.message.includes("synthetic-key"));
	assert.ok(!caught.message.includes("upstream secret body"));
});

test("ASR cancellation stops before dispatch or between chunks and returns no partial transcript", async () => {
	const directory = fixtureDirectory("asr-cancel");
	const path = join(directory, "long.wav");
	writeFileSync(path, wav({ sampleRate: 8000, durationSeconds: 125 }));
	const preAborted = new AbortController();
	preAborted.abort();
	await assert.rejects(
		transcribeAudio({ filePath: path, apiKey: "synthetic-key", workspaceRoot: directory, signal: preAborted.signal, fetchImpl: () => assert.fail("network must not run") }),
		/cancel/i,
	);
	const controller = new AbortController();
	let calls = 0;
	let caught;
	try {
		await transcribeAudio({
			filePath: path,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			signal: controller.signal,
			fetchImpl: async (_url, options) => {
				calls++;
				assert.ok(options.signal instanceof AbortSignal);
				controller.abort();
				return Response.json({ text: "must not escape", request_id: `id-${calls}`, duration_ms: 120000 });
			},
		});
	} catch (error) {
		caught = error;
	}
	assert.ok(caught instanceof Error);
	assert.equal(calls, 1);
	assert.match(caught.message, /cancel/i);
	assert.ok(!caught.message.includes("must not escape"));
});

test("both speech tools reject invalid endpoints and missing keys before dispatch", async () => {
	const directory = fixtureDirectory("security-preflight");
	const input = join(directory, "recording.wav");
	writeFileSync(input, wav());
	const invalidEndpoints = [
		"not a url",
		"file:///tmp/speech",
		"ftp://example.test",
		"ws://example.test",
		"http://example.test",
		"http://localhost.evil",
		"http://127.0.0.1.evil",
		"http://127.0.0.2",
		"http://[::2]",
		"https://user:password@example.test",
		"https://example.test/path?token=synthetic-key",
		"https://example.test/#synthetic-key",
	];
	const noNetwork = () => assert.fail("network must not run");
	for (const [index, baseUrl] of invalidEndpoints.entries()) {
		await assert.rejects(
			transcribeAudio({ filePath: input, apiKey: "synthetic-key", baseUrl, workspaceRoot: directory, fetchImpl: noNetwork }),
			/DEEPSEEK_BASE_URL/,
			`ASR ${baseUrl}`,
		);
		await assert.rejects(
			synthesizeSpeech({
				text: "hello",
				apiKey: "synthetic-key",
				baseUrl,
				outputPath: join(directory, `invalid-${index}.wav`),
				workspaceRoot: directory,
				fetchImpl: noNetwork,
			}),
			/DEEPSEEK_BASE_URL/,
			`TTS ${baseUrl}`,
		);
	}
	for (const apiKey of ["", "   ", "synthetic\nkey"]) {
		await assert.rejects(transcribeAudio({ filePath: input, apiKey, workspaceRoot: directory, fetchImpl: noNetwork }), /DEEPSEEK_API_KEY/);
		await assert.rejects(
			synthesizeSpeech({ text: "hello", apiKey, outputPath: join(directory, "missing-key.wav"), workspaceRoot: directory, fetchImpl: noNetwork }),
			/DEEPSEEK_API_KEY/,
		);
	}
	assert.equal(existsSync(join(directory, "missing-key.wav")), false);
});

test("both speech tools accept HTTPS and explicit loopback endpoints including IPv6", async () => {
	const directory = fixtureDirectory("security-endpoints");
	const input = join(directory, "recording.wav");
	writeFileSync(input, wav());
	const endpoints = [
		["https://api.example.test/v1/", "https://api.example.test/v1/tools"],
		["https://localhost:4443/base/v1", "https://localhost:4443/base/v1/tools"],
		["http://localhost:4321", "http://localhost:4321/v1/tools"],
		["http://127.0.0.1:4321/", "http://127.0.0.1:4321/v1/tools"],
		["http://[::1]:4321/v1", "http://[::1]:4321/v1/tools"],
		["https://[0:0:0:0:0:0:0:1]:4443", "https://[::1]:4443/v1/tools"],
	];
	for (const [index, [baseUrl, expected]] of endpoints.entries()) {
		const asrUrls = [];
		await transcribeAudio({
			filePath: input,
			apiKey: "synthetic-key",
			baseUrl,
			workspaceRoot: directory,
			fetchImpl: async (url) => {
				asrUrls.push(String(url));
				return Response.json({ text: "ok", request_id: "id", duration_ms: 1000 });
			},
		});
		assert.deepEqual(asrUrls, [`${expected}/asr`], `ASR ${baseUrl}`);
		const ttsUrls = [];
		await synthesizeSpeech({
			text: "hello",
			apiKey: "synthetic-key",
			baseUrl,
			outputPath: join(directory, `endpoint-${index}.wav`),
			workspaceRoot: directory,
			fetchImpl: async (url) => {
				ttsUrls.push(String(url));
				return new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } });
			},
		});
		assert.deepEqual(ttsUrls, [`${expected}/tts`], `TTS ${baseUrl}`);
	}
});

test("both speech tools refuse redirects, sanitize transport and service errors, and honor cancellation", async () => {
	const directory = fixtureDirectory("security-errors");
	const input = join(directory, "recording.wav");
	writeFileSync(input, wav());
	const secretBody = "synthetic-key Bearer synthetic-key upstream private body";
	let ttsIndex = 0;
	for (const [label, call] of [
		[
			"ASR",
			(fetchImpl, extra = {}) =>
				transcribeAudio({ filePath: input, apiKey: "synthetic-key", workspaceRoot: directory, fetchImpl, ...extra }),
		],
		[
			"TTS",
			(fetchImpl, extra = {}) =>
				synthesizeSpeech({
					text: "hello",
					apiKey: "synthetic-key",
					outputPath: join(directory, `error-${++ttsIndex}.wav`),
					workspaceRoot: directory,
					fetchImpl,
					...extra,
				}),
		],
	]) {
		let requestOptions;
		await assert.rejects(
			call(async (_url, options) => {
				requestOptions = options;
				return Response.redirect("https://evil.example/collect?synthetic-key", 302);
			}),
			/redirect/i,
			`${label} redirect`,
		);
		assert.equal(requestOptions.redirect, "error");
		assert.ok(requestOptions.signal instanceof AbortSignal);
		let caught;
		try {
			await call(async () => new Response(secretBody, { status: 401 }));
		} catch (error) {
			caught = error;
		}
		assert.ok(caught instanceof Error, `${label} service error`);
		assert.match(caught.message, /401/);
		for (const fragment of ["synthetic-key", "Bearer", "upstream private body"]) assert.ok(!caught.message.includes(fragment), `${label} leaked ${fragment}`);
		caught = undefined;
		try {
			await call(async () => {
				throw new Error(secretBody);
			});
		} catch (error) {
			caught = error;
		}
		assert.ok(caught instanceof Error, `${label} transport error`);
		for (const fragment of ["synthetic-key", "Bearer", "upstream private body"]) assert.ok(!caught.message.includes(fragment), `${label} leaked ${fragment}`);
		let preDispatch = 0;
		const preAborted = new AbortController();
		preAborted.abort();
		await assert.rejects(
			call(
				async () => {
					preDispatch++;
					return Response.json({ text: "bad", request_id: "bad", duration_ms: 1 });
				},
				{ signal: preAborted.signal },
			),
			/cancel/i,
			`${label} pre-aborted`,
		);
		assert.equal(preDispatch, 0);
		const controller = new AbortController();
		caught = undefined;
		try {
			await call(
				async (_url, options) =>
					new Promise((_resolve, reject) => {
						options.signal.addEventListener("abort", () => reject(new DOMException("synthetic-key aborted", "AbortError")), { once: true });
						controller.abort();
					}),
				{ signal: controller.signal },
			);
		} catch (error) {
			caught = error;
		}
		assert.ok(caught instanceof Error, `${label} in-flight cancellation`);
		assert.match(caught.message, /cancel/i);
		assert.ok(!caught.message.includes("synthetic-key"));
	}
});

test("both speech tools reject workspace escapes, symbolic links and non-regular inputs before network", async () => {
	const outer = fixtureDirectory("workspace-boundaries");
	const workspace = join(outer, "workspace");
	const outsideDirectory = join(outer, "outside-dir");
	mkdirSync(workspace, { recursive: true });
	mkdirSync(outsideDirectory, { recursive: true });
	const outsideFile = join(outer, "outside.wav");
	const validFile = join(workspace, "valid.wav");
	const outsideAudio = join(outsideDirectory, "recording.wav");
	writeFileSync(outsideFile, wav());
	writeFileSync(validFile, wav());
	writeFileSync(outsideAudio, wav());
	symlinkSync("../outside.wav", join(workspace, "escape.wav"));
	symlinkSync("valid.wav", join(workspace, "inside-link.wav"));
	symlinkSync(outsideDirectory, join(workspace, "linked-dir"));
	symlinkSync("../outside-new.wav", join(workspace, "dangling.wav"));
	const noNetwork = () => assert.fail("network must not run");
	for (const filePath of [outsideFile, join(workspace, "..", "outside.wav"), "escape.wav", "inside-link.wav", "linked-dir/recording.wav", ".", workspace]) {
		await assert.rejects(
			transcribeAudio({ filePath, apiKey: "synthetic-key", workspaceRoot: workspace, fetchImpl: noNetwork }),
			/workspace|symbolic links|regular file|must not be empty/i,
			`ASR ${filePath}`,
		);
	}
	const accepted = await transcribeAudio({
		filePath: "valid.wav",
		apiKey: "synthetic-key",
		workspaceRoot: workspace,
		fetchImpl: async () => Response.json({ text: "relative input", request_id: "id", duration_ms: 1000 }),
	});
	assert.equal(accepted.text, "relative input");
	let outputIndex = 0;
	const output = (extra = {}) =>
		synthesizeSpeech({
			text: "hello",
			apiKey: "synthetic-key",
			workspaceRoot: workspace,
			outputPath: `fresh-${++outputIndex}.wav`,
			fetchImpl: async () => new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } }),
			...extra,
		});
	for (const outputPath of [outsideFile, "../outside-new.wav", "escape.wav", "inside-link.wav", "dangling.wav", "linked-dir/new.wav", "valid.wav", "missing-dir/new.wav"]) {
		await assert.rejects(output({ outputPath, fetchImpl: noNetwork }), /workspace|symbolic links|already exists|parent directory/i, `TTS ${outputPath}`);
	}
	const relativeOutput = await output({ outputPath: "fresh-relative.wav" });
	assert.equal(relativeOutput.path, join(workspace, "fresh-relative.wav"));
	assert.equal(readFileSync(relativeOutput.path, "utf8"), "synthetic-wave");
	const failedPath = join(workspace, "upstream-failed.wav");
	await assert.rejects(
		output({ outputPath: "upstream-failed.wav", fetchImpl: async () => new Response("synthetic-key failed", { status: 503 }) }),
		/503/,
	);
	assert.equal(existsSync(failedPath), false);
});

test("TTS validates voice, text length and request limits before dispatch", async () => {
	const directory = fixtureDirectory("tts-validation");
	const noNetwork = () => assert.fail("network must not run");
	for (const voiceId of ["", "nova", "Stella"]) {
		await assert.rejects(
			synthesizeSpeech({ text: "hello", voiceId, apiKey: "synthetic-key", workspaceRoot: directory, fetchImpl: noNetwork }),
			/stella or tide/,
		);
	}
	await assert.rejects(
		synthesizeSpeech({ text: "x".repeat(10001), apiKey: "synthetic-key", workspaceRoot: directory, fetchImpl: noNetwork }),
		/10,000-character limit/,
	);
	const requests = [];
	for (const voiceId of ["stella", "tide"]) {
		const result = await synthesizeSpeech({
			text: "x".repeat(10000),
			voiceId,
			filterMarkdown: false,
			outputPath: join(directory, `max-${voiceId}.wav`),
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			fetchImpl: async (_url, options) => {
				requests.push({ body: options.body, payload: JSON.parse(options.body) });
				return new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } });
			},
		});
		assert.equal(result.bytes, 14);
		const captured = requests[requests.length - 1];
		assert.equal(captured.payload.voice_id, voiceId);
		assert.equal(captured.payload.filter_markdown, false);
		assert.equal(captured.payload.text.length, 10000);
		assert.ok(Buffer.byteLength(captured.body, "utf8") <= 64 * 1024);
	}
	let worstCaseBody;
	const escapedText = "\u0000".repeat(10000);
	const escapedResult = await synthesizeSpeech({
		text: escapedText,
		outputPath: join(directory, "max-escaped.wav"),
		apiKey: "synthetic-key",
		workspaceRoot: directory,
		fetchImpl: async (_url, options) => {
			worstCaseBody = options.body;
			return new Response(Buffer.from("synthetic-wave"), { headers: { "Content-Type": "audio/wav" } });
		},
	});
	assert.equal(escapedResult.bytes, 14);
	assert.equal([...escapedText].length, 10000);
	assert.ok(Buffer.byteLength(worstCaseBody, "utf8") > 60000);
	assert.ok(Buffer.byteLength(worstCaseBody, "utf8") <= 64 * 1024);
});

test("TTS keeps WAV and raw PCM output exact at the API boundary", async () => {
	const directory = fixtureDirectory("tts-native-formats");
	const pcm = pcmSpeech(2);
	const wavAudio = wav({ sampleRate: 24000, durationSeconds: 2 });
	for (const [format, bytes] of [
		["pcm", pcm],
		["wav", wavAudio],
	]) {
		let payload;
		const outputPath = join(directory, `native.${format}`);
		const result = await synthesizeSpeech({
			text: "native format",
			format,
			outputPath,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			fetchImpl: async (_url, options) => {
				payload = JSON.parse(options.body);
				return new Response(bytes, { headers: { "Content-Type": format === "wav" ? "audio/wav" : "audio/pcm" } });
			},
		});
		assert.equal(payload.format, format);
		assert.equal(result.bytes, bytes.length);
		assert.deepEqual(readFileSync(outputPath), bytes);
		if (format === "wav") assert.equal(inspectWav(bytes).duration, 2);
		else assert.equal(readFileSync(outputPath).length / (24000 * 2), 2);
	}
});

test(
	"TTS converts API PCM into decoded MP3, M4A, FLAC, OGG and Opus audio with the requested duration",
	{ skip: converterAvailable ? false : "ffmpeg unavailable; TTS conversion not verified" },
	async () => {
		const directory = fixtureDirectory("tts-conversions");
		const pcm = pcmSpeech(1.25);
		const expected = {
			mp3: { codec: "mp3", container: "mp3", tolerance: 0.2 },
			m4a: { codec: "aac", container: "mp4", tolerance: 0.2 },
			flac: { codec: "flac", container: "flac", tolerance: 0.02 },
			ogg: { codec: "vorbis", container: "ogg", tolerance: 0.2 },
			opus: { codec: "opus", container: "ogg", tolerance: 0.2 },
		};
		for (const [format, specification] of Object.entries(expected)) {
			const outputPath = join(directory, `converted.${format}`);
			let request;
			const result = await synthesizeSpeech({
				text: `convert to ${format}`,
				format,
				voiceId: "tide",
				outputPath,
				apiKey: "synthetic-key",
				workspaceRoot: directory,
				ffmpegPath: FFMPEG,
				fetchImpl: async (url, options) => {
					request = { url: String(url), options, payload: JSON.parse(options.body) };
					return new Response(pcm, { headers: { "Content-Type": "audio/pcm" } });
				},
			});
			assert.equal(request.url, "https://api.deepseek.com/v1/tools/tts");
			assert.equal(request.options.headers.Authorization, "Bearer synthetic-key");
			assert.deepEqual(request.payload, { text: `convert to ${format}`, voice_id: "tide", format: "pcm", filter_markdown: true });
			const stored = readFileSync(outputPath);
			assert.equal(stored.length, result.bytes);
			assert.ok(stored.length > 100);
			const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name,duration:stream=codec_name,channels", "-of", "json", outputPath], { encoding: "utf8" });
			assert.equal(probe.status, 0, probe.stderr);
			const parsed = JSON.parse(probe.stdout);
			assert.equal(parsed.streams[0].codec_name, specification.codec, format);
			assert.ok(parsed.format.format_name.split(",").includes(specification.container), `${format} container ${parsed.format.format_name}`);
			const decoded = spawnSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-i", outputPath, "-f", "s16le", "-ac", "1", "-ar", "24000", "pipe:1"], { maxBuffer: 16 * 1024 * 1024 });
			assert.equal(decoded.status, 0, String(decoded.stderr));
			const decodedDuration = decoded.stdout.length / (24000 * 2);
			assert.ok(Math.abs(decodedDuration - 1.25) <= specification.tolerance, `${format} decoded duration ${decodedDuration}`);
			const probeDuration = Number(parsed.format.duration ?? parsed.streams[0].duration);
			if (Number.isFinite(probeDuration)) assert.ok(Math.abs(probeDuration - 1.25) <= specification.tolerance, `${format} probe duration ${probeDuration}`);
			assert.ok(result.contentType.startsWith("audio/"), format);
		}
		await assert.rejects(
			synthesizeSpeech({
				text: "overwrite attempt",
				format: "mp3",
				outputPath: join(directory, "converted.mp3"),
				apiKey: "synthetic-key",
				workspaceRoot: directory,
				ffmpegPath: FFMPEG,
				fetchImpl: async () => assert.fail("network must not run for an existing output"),
			}),
			/already exists/,
		);
		assert.ok(readFileSync(join(directory, "converted.mp3")).length > 100);
	},
);

test("TTS reports actionable missing-ffmpeg errors before dispatch and never leaves partial output", async () => {
	const directory = fixtureDirectory("tts-missing-ffmpeg");
	const missingConverter = join(directory, "missing-ffmpeg-executable");
	for (const format of ["mp3", "m4a", "flac", "ogg", "opus"]) {
		const outputPath = join(directory, `missing.${format}`);
		await assert.rejects(
			synthesizeSpeech({
				text: "no converter",
				format,
				outputPath,
				apiKey: "synthetic-key",
				workspaceRoot: directory,
				ffmpegPath: missingConverter,
				fetchImpl: async () => assert.fail("network must not run without the prepared converter"),
			}),
			(error) => /ffmpeg/i.test(error.message) && /install|not found|PIA_FFMPEG/i.test(error.message) && error.message.includes(format),
			format,
		);
		assert.equal(existsSync(outputPath), false);
	}
	const fakeConverter = join(directory, "failing-ffmpeg");
	writeFileSync(
		fakeConverter,
		[
			"#!/bin/sh",
			'if [ "$1" = "-hide_banner" ] && [ "$2" = "-version" ]; then',
			'  printf "ffmpeg version synthetic-fixture\\n"',
			"  exit 0",
			"fi",
			'if [ "$1" = "-hide_banner" ] && [ "$2" = "-encoders" ]; then',
			'  printf "Encoders:\\n A....D libmp3lame synthetic encoder\\n"',
			"  exit 0",
			"fi",
			"cat >/dev/null",
			'printf "synthetic encoder failure mentioning synthetic-key\\n" >&2',
			"exit 1",
			"",
		].join("\n"),
	);
	chmodSync(fakeConverter, 0o700);
	const failedPath = join(directory, "conversion-failed.mp3");
	let dispatched = 0;
	let caught;
	try {
		await synthesizeSpeech({
			text: "conversion failure",
			format: "mp3",
			outputPath: failedPath,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			ffmpegPath: fakeConverter,
			fetchImpl: async () => {
				dispatched++;
				return new Response(pcmSpeech(0.5), { headers: { "Content-Type": "audio/pcm" } });
			},
		});
	} catch (error) {
		caught = error;
	}
	assert.ok(caught instanceof Error);
	assert.match(caught.message, /ffmpeg/i);
	assert.match(caught.message, /mp3/);
	assert.ok(!caught.message.includes("synthetic-key"));
	assert.equal(dispatched, 1);
	assert.equal(existsSync(failedPath), false);
	const limitedConverter = join(directory, "limited-ffmpeg");
	writeFileSync(
		limitedConverter,
		[
			"#!/bin/sh",
			'if [ "$2" = "-version" ]; then',
			'  printf "ffmpeg version synthetic-limited\\n"',
			"  exit 0",
			"fi",
			'if [ "$2" = "-encoders" ]; then',
			'  printf "Encoders:\\n A....D aac synthetic encoder\\n"',
			"  exit 0",
			"fi",
			"exit 1",
			"",
		].join("\n"),
	);
	chmodSync(limitedConverter, 0o700);
	const missingEncoderPath = join(directory, "missing-encoder.mp3");
	await assert.rejects(
		synthesizeSpeech({
			text: "missing encoder",
			format: "mp3",
			outputPath: missingEncoderPath,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			ffmpegPath: limitedConverter,
			fetchImpl: async () => assert.fail("network must not run without the required encoder"),
		}),
		/ffmpeg is missing the libmp3lame encoder required for mp3 output.*PIA_FFMPEG/,
	);
	assert.equal(existsSync(missingEncoderPath), false);
});

test("pi extension registers the speech tools and exposes every supported TTS encoding", async () => {
	const directory = fixtureDirectory("extension-registration");
	const stubPath = join(directory, "typebox-stub.mjs");
	writeFileSync(
		stubPath,
		[
			"export const Type = {",
			"  String: (options) => ({ type: 'string', ...options }),",
			"  Boolean: () => ({ type: 'boolean' }),",
			"  Literal: (value) => ({ const: value }),",
			"  Optional: (schema) => schema,",
			"  Union: (options) => ({ anyOf: options }),",
			"  Object: (properties) => ({ type: 'object', properties }),",
			"};",
			"",
		].join("\n"),
	);
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "typebox") return { url: pathToFileURL(stubPath).href, shortCircuit: true };
			return nextResolve(specifier, context);
		},
	});
	const moduleUrl = `${pathToFileURL(join(ROOT, "assets/deepseek-speech.ts")).href}?registration=${Date.now()}`;
	const extension = (await import(moduleUrl)).default;
	const tools = new Map();
	extension({
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
	});
	assert.deepEqual([...tools.keys()].sort(), ["deepseek_asr", "deepseek_tts"]);
	const tts = tools.get("deepseek_tts");
	const asr = tools.get("deepseek_asr");
	assert.equal(typeof tts.execute, "function");
	assert.equal(typeof asr.execute, "function");
	const formats = tts.parameters.properties.format.anyOf.map((option) => option.const).sort();
	assert.deepEqual(formats, ["flac", "m4a", "mp3", "ogg", "opus", "pcm", "wav"]);
	assert.deepEqual(tts.parameters.properties.voice_id.anyOf.map((option) => option.const), ["stella", "tide"]);
	assert.equal(tts.parameters.properties.text.type, "string");
	assert.equal(asr.parameters.properties.file_path.type, "string");
});

test(
	"isolated launcher mounts speech tools by default and honors inherited and .env opt-out",
	{ skip: zshAvailable ? false : "zsh unavailable; isolated launcher verification not run" },
	async () => {
		const root = fixtureDirectory("isolated-launcher");
		const binDir = join(root, "bin");
		const assetsDir = join(root, "assets");
		const homeDir = join(root, "home");
		mkdirSync(binDir, { recursive: true });
		mkdirSync(assetsDir, { recursive: true });
		mkdirSync(homeDir, { recursive: true });
		const launcher = join(binDir, "pi-agent");
		copyFileSync(join(ROOT, "bin/pi-agent"), launcher);
		chmodSync(launcher, 0o700);
		const fakePi = join(binDir, "pi");
		writeFileSync(fakePi, "#!/bin/sh\nexit 0\n");
		chmodSync(fakePi, 0o700);
		writeFileSync(join(assetsDir, "deepseek-speech.ts"), "export default function () {}\n");
		const envPath = join(root, ".env");
		const syntheticEnv = [
			"PIA_BASE_URL=http://127.0.0.1:18650/v1",
			"PIA_AUTH_TOKEN=synthetic-token-value",
			"PIA_MODEL=synthetic-model",
			"",
		];
		writeFileSync(envPath, syntheticEnv.join("\n"));
		const cleanEnv = {
			PATH: `${binDir}:${dirname(process.execPath)}:${process.env.PATH || "/usr/bin:/bin"}`,
			HOME: homeDir,
			PIA_HOME_ROOT: join(root, "homes"),
			PIA_PERMISSION: "off",
			PIA_PERMISSION_MODES: "off",
			PIA_AGENTS_LINK: "off",
			PIA_DRY_RUN: "1",
		};
		const runLauncher = (extra = {}) => {
			const result = spawnSync("zsh", [launcher], { cwd: root, env: { ...cleanEnv, ...extra }, encoding: "utf8", timeout: 15000 });
			assert.equal(result.status, 0, result.stderr || result.error?.message);
			return result.stdout;
		};
		const mounted = runLauncher();
		assert.match(mounted, /DeepSeek speech: on/);
		assert.ok(mounted.includes(`--extension ${join(assetsDir, "deepseek-speech.ts")}`));
		assert.ok(mounted.includes(`Loading environment variables from ${envPath} ...`));
		assert.ok(!mounted.includes(join(ROOT, ".env")));
		assert.ok(mounted.includes("Route: pi-agent/synthetic-model"));
		const inheritedOff = runLauncher({ PIA_DEEPSEEK_SPEECH: "off" });
		assert.match(inheritedOff, /DeepSeek speech: off/);
		assert.ok(!inheritedOff.includes("deepseek-speech.ts"));
		writeFileSync(envPath, [...syntheticEnv.slice(0, 3), "PIA_DEEPSEEK_SPEECH=off", ""].join("\n"));
		const dotenvOff = runLauncher();
		assert.match(dotenvOff, /DeepSeek speech: off/);
		assert.ok(!dotenvOff.includes("deepseek-speech.ts"));
	},
);

test(
	"ASR normalizes MP3, M4A, FLAC, WebM, Ogg Vorbis, float WAV and content-detected unknown suffixes into upload-safe 16 kHz mono WAV",
	{ skip: converterAvailable ? false : "ffmpeg unavailable; ASR media normalization not verified" },
	async () => {
		const directory = fixtureDirectory("asr-normalized-media");
		const formats = [
			["mp3", ["-c:a", "libmp3lame", "-b:a", "64k"]],
			["m4a", ["-c:a", "aac", "-b:a", "64k"]],
			["flac", ["-c:a", "flac"]],
			["webm", ["-c:a", "libopus", "-b:a", "32k"]],
			["ogg", ["-ac", "2", "-c:a", "vorbis", "-strict", "-2", "-q:a", "4"]],
			["wav", ["-ar", "44100", "-ac", "2", "-c:a", "pcm_f32le"]],
			["mystery", ["-f", "mp3", "-c:a", "libmp3lame", "-b:a", "64k"]],
		];
		for (const [extension, args] of formats) {
			const fileName = `recording-${extension}`;
			const inputPath = join(directory, `${fileName}.${extension}`);
			encodeAudioFixture(inputPath, args);
			assert.ok(readFileSync(inputPath).length > 100);
			const uploads = [];
			const result = await transcribeAudio({
				filePath: inputPath,
				apiKey: "synthetic-key",
				workspaceRoot: directory,
				ffmpegPath: FFMPEG,
				fetchImpl: async (_url, options) => {
					const file = options.body.get("file");
					uploads.push({ name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
					return Response.json({ text: `transcribed ${extension}`, request_id: `id-${extension}`, duration_ms: 1250 });
				},
			});
			assert.deepEqual(result, { text: `transcribed ${extension}`, durationMs: 1250, requestId: `id-${extension}` });
			assert.equal(uploads.length, 1, extension);
			assert.equal(uploads[0].name, `${fileName}.wav`);
			assert.equal(uploads[0].type, "audio/wav");
			assert.ok(uploads[0].bytes.length <= 8 * 1024 * 1024);
			const decoded = inspectWav(uploads[0].bytes);
			assert.equal(decoded.channels, 1, extension);
			assert.equal(decoded.sampleRate, 16000, extension);
			assert.ok(Math.abs(decoded.duration - 1.25) <= 0.12, `${extension} normalized duration ${decoded.duration}`);
		}
	},
);

test(
	"ASR splits long normalized media in order across API-sized WAV chunks",
	{ skip: converterAvailable ? false : "ffmpeg unavailable; long ASR media normalization not verified" },
	async () => {
		const directory = fixtureDirectory("asr-normalized-long");
		const inputPath = join(directory, "long-speech.mp3");
		encodeAudioFixture(inputPath, ["-c:a", "libmp3lame", "-b:a", "32k"], pcmSpeech(125));
		const uploads = [];
		const result = await transcribeAudio({
			filePath: inputPath,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			ffmpegPath: FFMPEG,
			fetchImpl: async (_url, options) => {
				const file = options.body.get("file");
				const bytes = Buffer.from(await file.arrayBuffer());
				const decoded = inspectWav(bytes);
				uploads.push({ name: file.name, type: file.type, bytes, decoded });
				return Response.json({
					text: uploads.length === 1 ? "first part" : "second part",
					request_id: `long-part-${uploads.length}`,
					duration_ms: uploads.length === 1 ? 120000 : 5000,
				});
			},
		});
		assert.equal(uploads.length, 2);
		assert.deepEqual(
			uploads.map((upload) => upload.name),
			["long-speech.part-1-of-2.wav", "long-speech.part-2-of-2.wav"],
		);
		for (const upload of uploads) {
			assert.equal(upload.type, "audio/wav");
			assert.ok(upload.bytes.length <= 8 * 1024 * 1024);
			assert.ok(upload.decoded.duration <= 120);
			assert.equal(upload.decoded.channels, 1);
			assert.equal(upload.decoded.sampleRate, 16000);
		}
		assert.ok(Math.abs(uploads[0].decoded.duration - 120) < 0.001);
		assert.ok(Math.abs(uploads.reduce((total, upload) => total + upload.decoded.duration, 0) - 125) <= 0.12);
		assert.deepEqual(result, { text: "first part second part", durationMs: 125000, requestId: "long-part-2" });
	},
);

test("ASR requires an explicit ffmpeg for arbitrary media, rejects corrupt input, and cancels conversion", async () => {
	const directory = fixtureDirectory("asr-normalization-errors");
	const inputPath = join(directory, "recording.mp3");
	writeFileSync(inputPath, Buffer.from("synthetic non-audio input"));
	let dispatched = 0;
	const network = async () => {
		dispatched++;
		return Response.json({ text: "must not happen", request_id: "bad", duration_ms: 1 });
	};
	await assert.rejects(
		transcribeAudio({
			filePath: inputPath,
			apiKey: "synthetic-key",
			workspaceRoot: directory,
			ffmpegPath: join(directory, "missing-ffmpeg-executable"),
			fetchImpl: network,
		}),
		(error) => /ffmpeg/i.test(error.message) && /install|not found|PIA_FFMPEG/i.test(error.message) && error.message.includes(".mp3"),
	);
	assert.equal(dispatched, 0);
	const marker = join(directory, "slow-converter-started");
	const slowConverter = join(directory, "slow-ffmpeg");
	writeFileSync(
		slowConverter,
		[
			"#!/bin/sh",
			'if [ "$2" = "-version" ]; then',
			'  printf "ffmpeg version synthetic-slow\\n"',
			"  exit 0",
			"fi",
			`printf started > '${marker}'`,
			"exec sleep 30",
			"",
		].join("\n"),
	);
	chmodSync(slowConverter, 0o700);
	const controller = new AbortController();
	const pending = transcribeAudio({
		filePath: inputPath,
		apiKey: "synthetic-key",
		workspaceRoot: directory,
		ffmpegPath: slowConverter,
		signal: controller.signal,
		fetchImpl: network,
	});
	for (let attempt = 0; attempt < 200 && !existsSync(marker); attempt++) await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
	assert.ok(existsSync(marker), "the prepared converter did not start");
	controller.abort();
	await assert.rejects(pending, /ASR input conversion was cancelled/);
	assert.equal(dispatched, 0);
	if (converterAvailable) {
		const corrupt = join(directory, "corrupt.mp3");
		writeFileSync(corrupt, Buffer.from("synthetic-key is not an audio stream"));
		let caught;
		try {
			await transcribeAudio({ filePath: corrupt, apiKey: "synthetic-key", workspaceRoot: directory, ffmpegPath: FFMPEG, fetchImpl: network });
		} catch (error) {
			caught = error;
		}
		assert.ok(caught instanceof Error);
		assert.match(caught.message, /ffmpeg could not decode \.mp3 input as audio/);
		assert.ok(!caught.message.includes("synthetic-key"));
		assert.equal(dispatched, 0);
	}
});

test("speech converter processes receive an allowlisted environment without API credentials", async () => {
	const directory = fixtureDirectory("converter-environment");
	const marker = join(directory, "environment-result");
	const converter = join(directory, "environment-ffmpeg");
	writeFileSync(
		converter,
		[
			"#!/bin/sh",
			'if [ "$2" = "-version" ]; then',
			'  if [ -n "${DEEPSEEK_API_KEY+x}" ] || [ -n "${PIA_AUTH_TOKEN+x}" ] || [ -n "${UNRELATED_PRIVATE_VALUE+x}" ]; then',
			`    printf leaked > '${marker}'`,
			"  else",
			`    printf sanitized > '${marker}'`,
			"  fi",
			'  printf "ffmpeg version synthetic-environment\\n"',
			"  exit 0",
			"fi",
			"exit 1",
			"",
		].join("\n"),
	);
	chmodSync(converter, 0o700);
	const names = ["DEEPSEEK_API_KEY", "PIA_AUTH_TOKEN", "UNRELATED_PRIVATE_VALUE"];
	const added = [];
	for (const name of names) {
		if (!Object.hasOwn(process.env, name)) {
			process.env[name] = `synthetic-${name.toLowerCase()}`;
			added.push(name);
		}
	}
	const input = join(directory, "input.bin");
	writeFileSync(input, Buffer.from("synthetic media placeholder"));
	let dispatched = 0;
	try {
		await assert.rejects(
			transcribeAudio({
				filePath: input,
				apiKey: "synthetic-key",
				workspaceRoot: directory,
				ffmpegPath: converter,
				fetchImpl: async () => {
					dispatched++;
					return Response.json({ text: "must not happen", request_id: "bad", duration_ms: 1 });
				},
			}),
			/ffmpeg could not decode \.bin input as audio/,
		);
	} finally {
		for (const name of added) delete process.env[name];
	}
	assert.equal(dispatched, 0);
	assert.equal(existsSync(marker), true);
	assert.equal(readFileSync(marker, "utf8"), "sanitized");
});

test("ASR accepts an exact 8 MiB Ogg Opus upload and splits byte-oversized streams while preserving duration", async () => {
	const directory = fixtureDirectory("asr-opus-byte-limits");
	const limit = 8 * 1024 * 1024;
	const boundary = sizedSyntheticOgg(limit, 4800);
	assert.equal(boundary.length, limit);
	const boundaryParsed = inspectOggOpus(boundary);
	assert.ok(boundaryParsed.duration > 0 && boundaryParsed.duration <= 120);
	const boundaryPath = join(directory, "boundary.ogg");
	writeFileSync(boundaryPath, boundary);
	const boundaryUploads = [];
	const boundaryResult = await transcribeAudio({
		filePath: boundaryPath,
		apiKey: "synthetic-key",
		workspaceRoot: directory,
		fetchImpl: async (_url, options) => {
			const file = options.body.get("file");
			boundaryUploads.push({ name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
			return Response.json({ text: "exact boundary", request_id: "boundary-exact", duration_ms: 12800 });
		},
	});
	assert.equal(boundaryUploads.length, 1);
	assert.equal(boundaryUploads[0].name, "boundary.ogg");
	assert.equal(boundaryUploads[0].type, "audio/ogg");
	assert.deepEqual(boundaryUploads[0].bytes, boundary);
	assert.deepEqual(boundaryResult, { text: "exact boundary", durationMs: 12800, requestId: "boundary-exact" });
	const oversized = sizedSyntheticOgg(limit + 1, 4800);
	assert.equal(oversized.length, limit + 1);
	const oversizedParsed = inspectOggOpus(oversized);
	assert.ok(oversizedParsed.duration > 0 && oversizedParsed.duration <= 120);
	const oversizedPath = join(directory, "oversized.ogg");
	writeFileSync(oversizedPath, oversized);
	const uploads = [];
	const result = await transcribeAudio({
		filePath: oversizedPath,
		apiKey: "synthetic-key",
		workspaceRoot: directory,
		fetchImpl: async (_url, options) => {
			const file = options.body.get("file");
			const bytes = Buffer.from(await file.arrayBuffer());
			const parsed = inspectOggOpus(bytes);
			uploads.push({ name: file.name, type: file.type, bytes, duration: parsed.duration });
			return Response.json({ text: `ogg part ${uploads.length}`, request_id: `oversized-${uploads.length}`, duration_ms: 1000 });
		},
	});
	assert.ok(uploads.length >= 2);
	assert.deepEqual(
		uploads.map((upload) => upload.name),
		uploads.map((_upload, index) => `oversized.part-${index + 1}-of-${uploads.length}.ogg`),
	);
	for (const upload of uploads) {
		assert.equal(upload.type, "audio/ogg");
		assert.ok(upload.bytes.length <= limit);
		assert.ok(upload.duration > 0 && upload.duration <= 120);
	}
	const totalDuration = uploads.reduce((total, upload) => total + upload.duration, 0);
	assert.ok(Math.abs(totalDuration - oversizedParsed.duration) < 1e-6);
	assert.equal(result.text, uploads.map((_upload, index) => `ogg part ${index + 1}`).join(" "));
	assert.equal(result.requestId, `oversized-${uploads.length}`);
});
