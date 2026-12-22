import { lstat, realpath, readFile, writeFile } from "node:fs/promises";
import { basename, extname, relative, resolve, sep } from "node:path";

const MAX_TTS_CHARACTERS = 10000;
const MAX_TTS_REQUEST_BYTES = 64 * 1024;
const MAX_ASR_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_ASR_DURATION_SECONDS = 120;
const MAX_AUDIO_RESPONSE_BYTES = 256 * 1024 * 1024;
const VALID_WAV_SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);

function resolveApi(baseUrl) {
	const base = (baseUrl || "https://api.deepseek.com").trim().replace(/\/+$/, "");
	let url;
	try {
		url = new URL(base);
	} catch {
		throw new Error("DEEPSEEK_BASE_URL must be an absolute HTTP(S) URL");
	}
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new Error("DEEPSEEK_BASE_URL must be an HTTP(S) base URL without credentials, query or fragment");
	}
	if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname.toLowerCase())) {
		throw new Error("DEEPSEEK_BASE_URL must use HTTPS or loopback HTTP");
	}
	const root = base.replace(/\/v1$/, "");
	return `${root}/v1/tools`;
}

function requireKey(apiKey) {
	if (typeof apiKey !== "string" || !apiKey.trim()) throw new Error("DEEPSEEK_API_KEY is not configured");
	if (/[\u0000-\u001f\u007f]/.test(apiKey)) throw new Error("DEEPSEEK_API_KEY contains invalid control characters");
	return apiKey.trim();
}

function requestSignal(signal) {
	const timeout = AbortSignal.timeout(300000);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function workspacePath(path, output = false, workspaceRoot = process.cwd()) {
	const root = await realpath(workspaceRoot);
	const rawCandidate = resolve(path);
	let candidate;
	try {
		if (output) {
			const parent = await realpath(resolve(rawCandidate, ".."));
			candidate = resolve(parent, basename(rawCandidate));
		} else {
			candidate = await realpath(rawCandidate);
		}
	} catch {
		throw new Error(output ? "Output parent directory must exist" : "Audio input does not exist");
	}
	const rel = relative(root, candidate);
	if (rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("Speech tool paths must name a file inside the current workspace");
	const checkedRelative = relative(root, candidate);
	if (checkedRelative === ".." || checkedRelative.startsWith(`..${sep}`)) throw new Error("Speech tool paths must stay inside the current workspace");
	if (output) {
		try {
			const details = await lstat(candidate);
			if (details.isSymbolicLink()) throw new Error("Output path cannot be a symbolic link");
			throw new Error("Output path already exists; choose a new path");
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
		}
	}
	return candidate;
}

async function responseBytes(response) {
	if (!response.body) throw new Error("DeepSeek returned an empty audio response");
	const length = Number(response.headers.get("content-length") || 0);
	if (length > MAX_AUDIO_RESPONSE_BYTES) throw new Error("DeepSeek audio response exceeds the 256 MiB safety limit");
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > MAX_AUDIO_RESPONSE_BYTES) {
				await reader.cancel();
				throw new Error("DeepSeek audio response exceeds the 256 MiB safety limit");
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		reader.releaseLock();
	}
	if (total === 0) throw new Error("DeepSeek returned an empty audio response");
	return Buffer.concat(chunks, total);
}

async function errorMessage(response) {
	const text = (await response.text()).slice(0, 1200).replace(/[\r\n\t]+/g, " ");
	return `DeepSeek request failed (${response.status})${text ? `: ${text}` : ""}`;
}

export function inspectWav(buffer) {
	if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
		throw new Error("WAV input must be a valid RIFF/WAVE file");
	}
	let offset = 12;
	let format;
	let channels;
	let sampleRate;
	let bitsPerSample;
	let dataSize;
	while (offset + 8 <= buffer.length) {
		const chunkId = buffer.toString("ascii", offset, offset + 4);
		const chunkSize = buffer.readUInt32LE(offset + 4);
		const start = offset + 8;
		const end = start + chunkSize;
		if (end > buffer.length) throw new Error("WAV chunk is truncated");
		if (chunkId === "fmt " && chunkSize >= 16) {
			format = buffer.readUInt16LE(start);
			channels = buffer.readUInt16LE(start + 2);
			sampleRate = buffer.readUInt32LE(start + 4);
			bitsPerSample = buffer.readUInt16LE(start + 14);
		}
		if (chunkId === "data") dataSize = chunkSize;
		offset = end + (chunkSize % 2);
	}
	if (format !== 1 || bitsPerSample !== 16) throw new Error("ASR WAV input must use 16-bit PCM");
	if (![1, 2].includes(channels)) throw new Error("ASR WAV input must be mono or stereo");
	if (!VALID_WAV_SAMPLE_RATES.has(sampleRate)) throw new Error("ASR WAV sample rate is not supported by DeepSeek");
	if (dataSize === undefined) throw new Error("WAV input has no data chunk");
	const duration = dataSize / (sampleRate * channels * 2);
	if (duration > MAX_ASR_DURATION_SECONDS) throw new Error("ASR audio exceeds DeepSeek's 120-second limit");
	return { channels, sampleRate, duration };
}

export async function transcribeAudio({ filePath, apiKey, baseUrl, fetchImpl = fetch, signal, workspaceRoot }) {
	const path = await workspacePath(filePath, false, workspaceRoot);
	const extension = extname(path).toLowerCase();
	if (![".wav", ".ogg", ".opus"].includes(extension)) throw new Error("ASR input must be a WAV or Ogg Opus file");
	const audio = await readFile(path);
	if (audio.length > MAX_ASR_UPLOAD_BYTES) throw new Error("ASR audio exceeds DeepSeek's 8 MiB limit");
	if (extension === ".wav") inspectWav(audio);
	if (extension === ".ogg" && audio.toString("ascii", 0, 4) !== "OggS") throw new Error("Ogg Opus input must have an Ogg container header");
	const form = new FormData();
	const type = extension === ".wav" ? "audio/wav" : "audio/ogg";
	form.append("file", new Blob([audio], { type }), basename(path));
	const response = await fetchImpl(`${resolveApi(baseUrl)}/asr`, {
		method: "POST",
		headers: { Authorization: `Bearer ${requireKey(apiKey)}` },
		body: form,
		signal: requestSignal(signal),
		redirect: "error",
	});
	if (!response.ok) throw new Error(await errorMessage(response));
	const result = await response.json();
	if (typeof result.text !== "string") throw new Error("DeepSeek ASR response has no transcript text");
	return { text: result.text, durationMs: result.duration_ms, requestId: result.request_id };
}

export async function synthesizeSpeech({ text, outputPath, voiceId = "stella", format = "wav", filterMarkdown = true, apiKey, baseUrl, fetchImpl = fetch, signal, workspaceRoot }) {
	if (typeof text !== "string" || !text.trim()) throw new Error("TTS text must not be empty");
	if ([...text].length > MAX_TTS_CHARACTERS) throw new Error("TTS text exceeds DeepSeek's 10,000-character limit");
	if (!["stella", "tide"].includes(voiceId)) throw new Error("TTS voice_id must be stella or tide");
	if (!["wav", "pcm"].includes(format)) throw new Error("TTS format must be wav or pcm");
	const payload = { text, voice_id: voiceId, format, filter_markdown: Boolean(filterMarkdown) };
	if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_TTS_REQUEST_BYTES) throw new Error("TTS request exceeds DeepSeek's 64 KiB limit");
	const path = await workspacePath(outputPath || `deepseek-tts-${Date.now()}.${format}`, true, workspaceRoot);
	const response = await fetchImpl(`${resolveApi(baseUrl)}/tts`, {
		method: "POST",
		headers: { Authorization: `Bearer ${requireKey(apiKey)}`, "Content-Type": "application/json" },
		body: JSON.stringify(payload),
		signal: requestSignal(signal),
		redirect: "error",
	});
	if (!response.ok) throw new Error(await errorMessage(response));
	const audio = await responseBytes(response);
	await writeFile(path, audio, { flag: "wx", mode: 0o600 });
	return { path, bytes: audio.byteLength, contentType: response.headers.get("content-type") || "application/octet-stream" };
}
