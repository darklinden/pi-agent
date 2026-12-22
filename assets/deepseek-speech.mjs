import { spawn } from "node:child_process";
import { lstat, realpath, readFile, writeFile } from "node:fs/promises";
import { basename, extname, relative, resolve, sep } from "node:path";

const MAX_TTS_CHARACTERS = 10000;
const MAX_TTS_REQUEST_BYTES = 64 * 1024;
const MAX_ASR_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_ASR_DURATION_SECONDS = 120;
const MAX_AUDIO_RESPONSE_BYTES = 256 * 1024 * 1024;
const ASR_NORMALIZED_SAMPLE_RATE = 16000;
const MAX_ASR_NORMALIZED_BYTES = MAX_AUDIO_RESPONSE_BYTES - 44;
const TTS_FORMATS = new Set(["wav", "pcm", "mp3", "m4a", "flac", "ogg", "opus"]);
const TTS_CONVERTERS = {
	mp3: { contentType: "audio/mpeg", encoder: "libmp3lame", args: ["-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3"] },
	m4a: { contentType: "audio/mp4", encoder: "aac", args: ["-c:a", "aac", "-b:a", "128k", "-movflags", "frag_keyframe+empty_moov", "-f", "ipod"] },
	flac: { contentType: "audio/flac", encoder: "flac", args: ["-c:a", "flac", "-f", "flac"] },
	ogg: { contentType: "audio/ogg", encoder: "vorbis", args: ["-ac", "2", "-c:a", "vorbis", "-strict", "-2", "-q:a", "4", "-f", "ogg"] },
	opus: { contentType: "audio/ogg", encoder: "libopus", args: ["-c:a", "libopus", "-b:a", "64k", "-f", "opus"] },
};
const VERIFIED_CONVERTERS = new Map();
const CONVERTER_ENV_NAMES = [
	"PATH",
	"HOME",
	"TMPDIR",
	"TEMP",
	"TMP",
	"SystemRoot",
	"WINDIR",
	"PATHEXT",
	"COMSPEC",
	"LD_LIBRARY_PATH",
	"DYLD_LIBRARY_PATH",
	"DYLD_FALLBACK_LIBRARY_PATH",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"TZ",
];
const VALID_WAV_SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
const OGG_CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
	let value = index << 24;
	for (let bit = 0; bit < 8; bit++) value = (value & 0x80000000) !== 0 ? ((value << 1) ^ 0x04c11db7) >>> 0 : (value << 1) >>> 0;
	return value >>> 0;
});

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
	const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(hostname)) {
		throw new Error("DEEPSEEK_BASE_URL must use HTTPS or loopback HTTP");
	}
	const normalized = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
	const root = normalized.replace(/\/v1$/, "");
	return `${root}/v1/tools`;
}

function requireKey(apiKey) {
	if (typeof apiKey !== "string" || !apiKey.trim()) throw new Error("DEEPSEEK_API_KEY is not configured");
	if (/[\u0000-\u001f\u007f]/.test(apiKey)) throw new Error("DEEPSEEK_API_KEY contains invalid control characters");
	return apiKey.trim();
}

async function workspacePath(inputPath, output = false, workspaceRoot = process.cwd()) {
	if (typeof inputPath !== "string" || !inputPath) throw new Error("Speech tool path must not be empty");
	if (inputPath.includes("\0")) throw new Error("Speech tool path contains an invalid character");
	const root = await realpath(workspaceRoot);
	const requested = resolve(root, inputPath);
	const rel = relative(root, requested);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("Speech tool paths must name a file inside the current workspace");
	const components = rel.split(sep);
	let current = root;
	for (let index = 0; index < components.length; index++) {
		current = resolve(current, components[index]);
		let details;
		try {
			details = await lstat(current);
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") {
				if (output && index === components.length - 1) return requested;
				throw new Error(output ? "Output parent directory must exist" : "Audio input does not exist");
			}
			throw error;
		}
		if (details.isSymbolicLink()) throw new Error("Speech tool paths cannot include symbolic links");
		if (index < components.length - 1) {
			if (!details.isDirectory()) throw new Error(output ? "Output parent directory must exist" : "Audio input does not exist");
		} else if (output) {
			throw new Error("Output path already exists; choose a new path");
		} else if (!details.isFile()) {
			throw new Error("Audio input must be a regular file");
		}
	}
	return requested;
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

const HTTP_REASONS = new Map([
	[400, "Bad Request"],
	[401, "Unauthorized"],
	[403, "Forbidden"],
	[404, "Not Found"],
	[408, "Request Timeout"],
	[413, "Payload Too Large"],
	[429, "Too Many Requests"],
	[500, "Internal Server Error"],
	[503, "Service Unavailable"],
	[504, "Gateway Timeout"],
]);

function abortFailure(operation) {
	const error = new Error(`DeepSeek ${operation} was cancelled`);
	error.name = "AbortError";
	return error;
}

function throwIfAborted(signal, operation) {
	if (signal?.aborted) throw abortFailure(operation);
}

function requestFailure(response, operation) {
	const reason = HTTP_REASONS.get(response.status) || "Request Failed";
	return new Error(`DeepSeek ${operation} failed (${response.status} ${reason})`);
}

function rejectRedirect(response, operation) {
	const redirectStatuses = new Set([301, 302, 303, 307, 308]);
	if (response.type === "opaqueredirect" || response.redirected || redirectStatuses.has(response.status)) {
		throw new Error(`DeepSeek ${operation} redirects are not allowed`);
	}
}

function transportFailure(error, { signal, timeout, operation }) {
	if (signal?.aborted) return abortFailure(operation);
	if (timeout.aborted || error?.name === "TimeoutError" || error?.name === "AbortError") {
		const timedOut = new Error(`DeepSeek ${operation} timed out`);
		timedOut.name = "TimeoutError";
		return timedOut;
	}
	const hint = `${error?.message || ""} ${error?.cause?.message || ""}`;
	if (/redirect/i.test(hint)) return new Error(`DeepSeek ${operation} redirects are not allowed`);
	return new Error(`DeepSeek ${operation} request could not be completed`);
}

function oggCrc32(buffer, start, end, zeroStart = -1, zeroEnd = -1) {
	let crc = 0;
	for (let index = start; index < end; index++) {
		const byte = index >= zeroStart && index < zeroEnd ? 0 : buffer[index];
		crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
	}
	return crc >>> 0;
}

function inspectOpusHead(packet) {
	if (packet.length < 19 || packet.toString("ascii", 0, 8) !== "OpusHead") throw new Error("Ogg Opus stream has no valid OpusHead packet");
	if (packet[8] !== 1) throw new Error("Ogg Opus stream uses an unsupported OpusHead version");
	const channels = packet[9];
	if (![1, 2].includes(channels)) throw new Error("Ogg Opus stream must be mono or stereo");
	const mappingFamily = packet[18];
	if (mappingFamily !== 0 || packet.length !== 19) throw new Error("Ogg Opus stream uses unsupported channel mapping");
	return {
		channels,
		preSkip: packet.readUInt16LE(10),
		inputSampleRate: packet.readUInt32LE(12),
	};
}

function validateOpusTags(packet) {
	if (packet.length < 16 || packet.toString("ascii", 0, 8) !== "OpusTags") throw new Error("Ogg Opus stream has no valid OpusTags packet");
	let offset = 8;
	const vendorLength = packet.readUInt32LE(offset);
	offset += 4;
	if (vendorLength > packet.length - offset) throw new Error("Ogg Opus comment header is truncated");
	offset += vendorLength;
	if (offset + 4 > packet.length) throw new Error("Ogg Opus comment header is truncated");
	const count = packet.readUInt32LE(offset);
	offset += 4;
	if (count > Math.floor((packet.length - offset) / 4)) throw new Error("Ogg Opus comment header is malformed");
	for (let index = 0; index < count; index++) {
		if (offset + 4 > packet.length) throw new Error("Ogg Opus comment header is truncated");
		const length = packet.readUInt32LE(offset);
		offset += 4;
		if (length > packet.length - offset) throw new Error("Ogg Opus comment header is truncated");
		offset += length;
	}
}

function parseOggOpus(buffer) {
	if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
	if (buffer.length < 27 || buffer.toString("ascii", 0, 4) !== "OggS") throw new Error("Ogg Opus input must have an Ogg container header");
	const pages = [];
	const packets = [];
	let parts = [];
	let packetStartPage = -1;
	let offset = 0;
	let serial;
	let expectedSequence = 0;
	let lastGranule = -1n;
	let sawEos = false;
	while (offset < buffer.length) {
		if (sawEos) throw new Error("Ogg Opus input has trailing data after its end-of-stream page");
		if (buffer.length - offset < 27) throw new Error("Ogg Opus page header is truncated");
		if (buffer.toString("ascii", offset, offset + 4) !== "OggS") throw new Error("Ogg Opus input has an invalid Ogg page capture pattern");
		if (buffer[offset + 4] !== 0) throw new Error("Ogg Opus page uses an unsupported Ogg version");
		const headerType = buffer[offset + 5];
		const signedGranule = buffer.readBigInt64LE(offset + 6);
		const pageSerial = buffer.readUInt32LE(offset + 14);
		const sequence = buffer.readUInt32LE(offset + 18);
		const checksum = buffer.readUInt32LE(offset + 22);
		const segmentCount = buffer[offset + 26];
		const tableStart = offset + 27;
		const bodyStart = tableStart + segmentCount;
		if (bodyStart > buffer.length) throw new Error("Ogg Opus page segment table is truncated");
		const lacing = Array.from(buffer.subarray(tableStart, bodyStart));
		const bodyLength = lacing.reduce((total, value) => total + value, 0);
		const end = bodyStart + bodyLength;
		if (end > buffer.length) throw new Error("Ogg Opus page payload is truncated");
		if (oggCrc32(buffer, offset, end, offset + 22, offset + 26) !== checksum) throw new Error("Ogg Opus page checksum is corrupted");
		if (pages.length === 0) {
			if ((headerType & 2) === 0) throw new Error("Ogg Opus stream must begin with a beginning-of-stream page");
			if (sequence !== 0) throw new Error("Ogg Opus stream must begin with page sequence zero");
			serial = pageSerial;
		} else {
			if (pageSerial !== serial) throw new Error("Ogg Opus multiplexed or chained logical streams are not supported");
			if ((headerType & 2) !== 0) throw new Error("Ogg Opus stream has a duplicate beginning-of-stream page");
			if (sequence !== expectedSequence) throw new Error("Ogg Opus page sequence is incomplete");
		}
		expectedSequence = (sequence + 1) >>> 0;
		if ((headerType & 1) !== 0) {
			if (parts.length === 0) throw new Error("Ogg Opus page continues a packet that is missing");
		} else if (parts.length > 0) {
			throw new Error("Ogg Opus packet is truncated at a page boundary");
		}
		const granule = signedGranule < 0n ? null : signedGranule;
		if (granule !== null) {
			if (granule < lastGranule) throw new Error("Ogg Opus granule positions are not monotonic");
			lastGranule = granule;
		}
		let position = bodyStart;
		for (const length of lacing) {
			if (parts.length === 0) packetStartPage = pages.length;
			parts.push(buffer.subarray(position, position + length));
			position += length;
			if (length < 255) {
				packets.push({ data: Buffer.concat(parts), startPage: packetStartPage, endPage: pages.length });
				parts = [];
				packetStartPage = -1;
			}
		}
		pages.push({
			headerType,
			granule,
			serial: pageSerial,
			sequence,
			lacing,
			payload: buffer.subarray(bodyStart, end),
		});
		if ((headerType & 4) !== 0) sawEos = true;
		offset = end;
	}
	if (!sawEos) throw new Error("Ogg Opus stream is truncated before its end-of-stream page");
	if (parts.length > 0) throw new Error("Ogg Opus stream ends with a truncated packet");
	if (packets.length < 3) throw new Error("Ogg Opus stream contains no audio packets");
	const head = inspectOpusHead(packets[0].data);
	validateOpusTags(packets[1].data);
	const finalGranule = pages[pages.length - 1].granule;
	if (finalGranule === null || finalGranule <= BigInt(head.preSkip)) throw new Error("Ogg Opus stream has an invalid duration granule");
	const duration = Number(finalGranule - BigInt(head.preSkip)) / 48000;
	return { ...head, sampleRate: 48000, duration, finalGranule, pages, packets };
}

export function inspectOggOpus(buffer) {
	const parsed = parseOggOpus(buffer);
	return {
		channels: parsed.channels,
		sampleRate: parsed.sampleRate,
		inputSampleRate: parsed.inputSampleRate,
		preSkip: parsed.preSkip,
		duration: parsed.duration,
	};
}

function parseWav(buffer, enforceDuration) {
	if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
		throw new Error("WAV input must be a valid RIFF/WAVE file");
	}
	const riffEnd = buffer.readUInt32LE(4) + 8;
	if (riffEnd > buffer.length) throw new Error("WAV RIFF chunk is truncated");
	if (riffEnd < 12) throw new Error("WAV RIFF chunk is malformed");
	let offset = 12;
	let formatChunk;
	let dataChunk;
	while (offset < riffEnd) {
		if (riffEnd - offset < 8) throw new Error("WAV chunk header is truncated");
		const chunkId = buffer.toString("ascii", offset, offset + 4);
		const chunkSize = buffer.readUInt32LE(offset + 4);
		const start = offset + 8;
		const end = start + chunkSize;
		if (end > riffEnd || end > buffer.length) throw new Error("WAV chunk is truncated");
		if (chunkId === "fmt ") {
			if (chunkSize < 16) throw new Error("WAV fmt chunk is truncated or malformed");
			if (formatChunk) throw new Error("WAV input has duplicate fmt chunks");
			formatChunk = {
				format: buffer.readUInt16LE(start),
				channels: buffer.readUInt16LE(start + 2),
				sampleRate: buffer.readUInt32LE(start + 4),
				byteRate: buffer.readUInt32LE(start + 8),
				blockAlign: buffer.readUInt16LE(start + 12),
				bitsPerSample: buffer.readUInt16LE(start + 14),
			};
		}
		if (chunkId === "data") {
			if (dataChunk) throw new Error("WAV input has duplicate data chunks");
			dataChunk = { offset: start, size: chunkSize };
		}
		offset = end + (chunkSize % 2);
		if (offset > riffEnd) throw new Error("WAV chunk padding is truncated");
	}
	if (!formatChunk) throw new Error("WAV input has no fmt chunk");
	const { format, channels, sampleRate, byteRate, blockAlign, bitsPerSample } = formatChunk;
	if (format !== 1 || bitsPerSample !== 16) throw new Error("ASR WAV input must use 16-bit PCM");
	if (![1, 2].includes(channels)) throw new Error("ASR WAV input must be mono or stereo");
	if (!VALID_WAV_SAMPLE_RATES.has(sampleRate)) throw new Error("ASR WAV sample rate is not supported by DeepSeek");
	if (blockAlign !== channels * 2 || byteRate !== sampleRate * blockAlign) throw new Error("WAV fmt chunk has inconsistent PCM block alignment");
	if (!dataChunk) throw new Error("WAV input has no data chunk");
	if (dataChunk.size === 0) throw new Error("WAV input has no audio data");
	if (dataChunk.size % blockAlign !== 0) throw new Error("WAV PCM data is misaligned with its block size");
	const duration = dataChunk.size / (sampleRate * blockAlign);
	if (enforceDuration && duration > MAX_ASR_DURATION_SECONDS) throw new Error("ASR audio exceeds DeepSeek's 120-second limit");
	return {
		channels,
		sampleRate,
		blockAlign,
		duration,
		dataOffset: dataChunk.offset,
		dataSize: dataChunk.size,
	};
}

export function inspectWav(buffer) {
	const parsed = parseWav(buffer, true);
	return { channels: parsed.channels, sampleRate: parsed.sampleRate, duration: parsed.duration };
}

function encodeWav(pcm, sampleRate, channels) {
	const header = Buffer.alloc(44);
	const byteRate = sampleRate * channels * 2;
	const dataSize = pcm.length;
	header.write("RIFF", 0, "ascii");
	header.writeUInt32LE(36 + dataSize, 4);
	header.write("WAVE", 8, "ascii");
	header.write("fmt ", 12, "ascii");
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(channels, 22);
	header.writeUInt32LE(sampleRate, 24);
	header.writeUInt32LE(byteRate, 28);
	header.writeUInt16LE(channels * 2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36, "ascii");
	header.writeUInt32LE(dataSize, 40);
	return Buffer.concat([header, pcm]);
}

function wavChunks(audio, parsed) {
	const maxDurationFrames = parsed.sampleRate * MAX_ASR_DURATION_SECONDS;
	const maxSizeFrames = Math.floor((MAX_ASR_UPLOAD_BYTES - 44) / parsed.blockAlign);
	const framesPerChunk = Math.min(maxDurationFrames, maxSizeFrames);
	const totalFrames = parsed.dataSize / parsed.blockAlign;
	if (totalFrames <= framesPerChunk && audio.length <= MAX_ASR_UPLOAD_BYTES) return [audio];
	const chunks = [];
	const data = audio.subarray(parsed.dataOffset, parsed.dataOffset + parsed.dataSize);
	for (let startFrame = 0; startFrame < totalFrames; startFrame += framesPerChunk) {
		const endFrame = Math.min(totalFrames, startFrame + framesPerChunk);
		const pcm = data.subarray(startFrame * parsed.blockAlign, endFrame * parsed.blockAlign);
		chunks.push(encodeWav(pcm, parsed.sampleRate, parsed.channels));
	}
	return chunks;
}

function serializeOggPage({ headerType, granule, serial, sequence, lacing, payload }) {
	const header = Buffer.alloc(27);
	header.write("OggS", 0, "ascii");
	header[4] = 0;
	header[5] = headerType;
	header.writeBigInt64LE(granule, 6);
	header.writeUInt32LE(serial, 14);
	header.writeUInt32LE(sequence, 18);
	header.writeUInt32LE(0, 22);
	header[26] = lacing.length;
	const page = Buffer.concat([header, Buffer.from(lacing), payload]);
	page.writeUInt32LE(oggCrc32(page, 0, page.length, 22, 26), 22);
	return page;
}

function oggChunks(audio, parsed) {
	if (parsed.duration <= MAX_ASR_DURATION_SECONDS && audio.length <= MAX_ASR_UPLOAD_BYTES) return [audio];
	const headerEndPage = Math.max(parsed.packets[0].endPage, parsed.packets[1].endPage);
	if (parsed.packets[0].startPage !== 0 || parsed.packets[0].endPage !== 0 || parsed.packets[2].startPage <= headerEndPage) {
		throw new Error("Ogg Opus headers share a page with audio and cannot be split safely");
	}
	const headerPages = parsed.pages.slice(0, headerEndPage + 1);
	const audioPages = parsed.pages.slice(headerEndPage + 1);
	const headerSize = headerPages.reduce((total, page) => total + 27 + page.lacing.length + page.payload.length, 0);
	const buildHeaders = (preSkip) =>
		Buffer.concat(
			headerPages.map((page, sequence) => {
				let payload = page.payload;
				if (sequence === 0 && preSkip !== parsed.preSkip) {
					payload = Buffer.from(payload);
					payload.writeUInt16LE(preSkip, 10);
				}
				const headerType = sequence === 0 ? 2 : page.headerType & ~6;
				return serializeOggPage({
					headerType,
					granule: page.granule ?? 0n,
					serial: parsed.pages[0].serial,
					sequence,
					lacing: page.lacing,
					payload,
				});
			}),
		);
	const maxChunkSamples = BigInt(MAX_ASR_DURATION_SECONDS * 48000);
	const chunks = [];
	let start = 0;
	let baseline = 0n;
	let first = true;
	while (start < audioPages.length) {
		const chunkPreSkip = first ? BigInt(parsed.preSkip) : 0n;
		const header = buildHeaders(Number(chunkPreSkip));
		let selected = -1;
		let bytes = header.length;
		let lastGranule = baseline;
		for (let index = start; index < audioPages.length; index++) {
			const page = audioPages[index];
			const candidateSize = bytes + 27 + page.lacing.length + page.payload.length;
			if (candidateSize > MAX_ASR_UPLOAD_BYTES) break;
			if (page.granule !== null) {
				const samples = page.granule - baseline - chunkPreSkip;
				if (samples < 0n || samples > maxChunkSamples) break;
			}
			bytes = candidateSize;
			const endsPacket = page.lacing.length > 0 && page.lacing[page.lacing.length - 1] < 255;
			if (endsPacket && page.granule !== null) {
				selected = index;
				lastGranule = page.granule;
			}
		}
		if (selected < start) throw new Error("An Ogg Opus page cannot fit inside DeepSeek's upload limits");
		const chunkPages = [header];
		for (let index = start; index <= selected; index++) {
			const page = audioPages[index];
			const granule = page.granule === null ? -1n : page.granule - baseline;
			let headerType = page.headerType & ~6;
			if (index === selected) headerType |= 4;
			chunkPages.push(
				serializeOggPage({
					headerType,
					granule,
					serial: parsed.pages[0].serial,
					sequence: headerPages.length + (index - start),
					lacing: page.lacing,
					payload: page.payload,
				}),
			);
		}
		chunks.push(Buffer.concat(chunkPages));
		baseline = lastGranule;
		first = false;
		start = selected + 1;
	}
	return chunks;
}

function uploadName(path, index, total) {
	if (total === 1) return basename(path);
	const extension = extname(path);
	const stem = basename(path, extension);
	return `${stem}.part-${index + 1}-of-${total}${extension}`;
}

function converterMissing(purpose) {
	return new Error(`ffmpeg is required for ${purpose} but was not found; install ffmpeg or set PIA_FFMPEG to an explicitly prepared executable path`);
}

function converterEnvironment() {
	const environment = {};
	for (const name of CONVERTER_ENV_NAMES) {
		const value = process.env[name];
		if (value !== undefined) environment[name] = value;
	}
	return environment;
}

function probeConverter(executable, args, purpose) {
	return new Promise((resolveProbe, rejectProbe) => {
		let child;
		try {
			child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true, env: converterEnvironment() });
		} catch {
			rejectProbe(converterMissing(purpose));
			return;
		}
		let settled = false;
		let output = "";
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill();
			rejectProbe(new Error(`ffmpeg capability check timed out for ${purpose}; install ffmpeg or set PIA_FFMPEG`));
		}, 5000);
		timer.unref?.();
		const collect = (chunk) => {
			if (output.length < 262144) output += chunk.toString("utf8").slice(0, 262144 - output.length);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			rejectProbe(error?.code === "ENOENT" ? converterMissing(purpose) : new Error(`ffmpeg is not runnable for ${purpose}; install ffmpeg or set PIA_FFMPEG`));
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (code === 0) resolveProbe(output);
			else rejectProbe(new Error(`ffmpeg is not runnable for ${purpose}; install ffmpeg or set PIA_FFMPEG to an explicitly prepared executable path`));
		});
	});
}

async function ensureConverter(executable, purpose, encoder) {
	if (!executable || typeof executable !== "string") throw converterMissing(purpose);
	let capabilities = VERIFIED_CONVERTERS.get(executable);
	if (!capabilities) {
		const version = await probeConverter(executable, ["-hide_banner", "-version"], purpose);
		if (!/ffmpeg version/i.test(version)) throw new Error(`ffmpeg is not runnable for ${purpose}; install ffmpeg or set PIA_FFMPEG to an explicitly prepared executable path`);
		capabilities = { encoders: null };
		VERIFIED_CONVERTERS.set(executable, capabilities);
	}
	if (!encoder) return;
	if (!capabilities.encoders) {
		const listing = await probeConverter(executable, ["-hide_banner", "-encoders"], purpose);
		capabilities.encoders = new Set();
		for (const line of listing.split(/\r?\n/)) {
			const match = /^\s*[A-Z.]{3,6}\s+(\S+)/.exec(line);
			if (match) capabilities.encoders.add(match[1]);
		}
	}
	if (!capabilities.encoders.has(encoder)) {
		throw new Error(`ffmpeg is missing the ${encoder} encoder required for ${purpose}; use a prepared build that includes ${encoder} or set PIA_FFMPEG`);
	}
}

function runFfmpeg(executable, args, { purpose, operation, input, signal, maxOutput, outputTooLarge, failure }) {
	return new Promise((resolveConvert, rejectConvert) => {
		let child;
		try {
			child = spawn(executable, args, { stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"], shell: false, windowsHide: true, env: converterEnvironment() });
		} catch (error) {
			rejectConvert(error?.code === "ENOENT" ? converterMissing(purpose) : new Error(failure));
			return;
		}
		let settled = false;
		let onAbort;
		const chunks = [];
		let total = 0;
		const finish = (error, result) => {
			if (settled) return;
			settled = true;
			if (onAbort) signal.removeEventListener("abort", onAbort);
			if (error) rejectConvert(error);
			else resolveConvert(result);
		};
		if (signal) {
			onAbort = () => {
				child.kill();
				finish(abortFailure(operation));
			};
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener("abort", onAbort, { once: true });
		}
		child.on("error", (error) => finish(error?.code === "ENOENT" ? converterMissing(purpose) : new Error(failure)));
		child.stdout.on("data", (chunk) => {
			if (settled) return;
			total += chunk.length;
			if (total > maxOutput) {
				child.kill();
				finish(new Error(outputTooLarge));
				return;
			}
			chunks.push(chunk);
		});
		child.stderr.resume();
		child.on("close", (code) => {
			if (code === 0 && total > 0) finish(null, Buffer.concat(chunks, total));
			else finish(new Error(failure));
		});
		if (input !== null) {
			child.stdin.on("error", () => {});
			child.stdin.end(input);
		}
	});
}

async function convertPcm(pcm, format, executable, signal) {
	const converter = TTS_CONVERTERS[format];
	const args = ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "pipe:0", ...converter.args, "pipe:1"];
	return runFfmpeg(executable, args, {
		purpose: `${format} output`,
		operation: "TTS conversion",
		input: pcm,
		signal,
		maxOutput: MAX_AUDIO_RESPONSE_BYTES,
		outputTooLarge: `ffmpeg ${format} output exceeds the 256 MiB audio safety limit`,
		failure: `ffmpeg could not encode the DeepSeek ${format} response`,
	});
}

async function normalizeAsrMedia(path, label, executable, signal) {
	const purpose = `transcribing ${label} input`;
	await ensureConverter(executable, purpose);
	throwIfAborted(signal, "ASR input conversion");
	const pcm = await runFfmpeg(
		executable,
		[
			"-hide_banner",
			"-loglevel",
			"error",
			"-nostdin",
			"-i",
			path,
			"-map",
			"0:a:0",
			"-vn",
			"-sn",
			"-dn",
			"-ac",
			"1",
			"-ar",
			String(ASR_NORMALIZED_SAMPLE_RATE),
			"-c:a",
			"pcm_s16le",
			"-f",
			"s16le",
			"pipe:1",
		],
		{
			purpose,
			operation: "ASR input conversion",
			input: null,
			signal,
			maxOutput: MAX_ASR_NORMALIZED_BYTES,
			outputTooLarge: "ffmpeg ASR input exceeds the 256 MiB normalized audio safety limit",
			failure: `ffmpeg could not decode ${label} input as audio; the input may be corrupt, unsupported or have no audio track`,
		},
	);
	throwIfAborted(signal, "ASR input conversion");
	if (pcm.length % 2 !== 0) throw new Error("ffmpeg produced misaligned normalized audio");
	return encodeWav(pcm, ASR_NORMALIZED_SAMPLE_RATE, 1);
}

function hasOpusHeadPrefix(audio) {
	if (audio.length < 28 || audio.toString("ascii", 0, 4) !== "OggS") return false;
	const payloadStart = 27 + audio[26];
	return audio.length >= payloadStart + 8 && audio.toString("ascii", payloadStart, payloadStart + 8) === "OpusHead";
}

function isUnsupportedWavEncoding(error) {
	return (
		error instanceof Error &&
		[
			"ASR WAV input must use 16-bit PCM",
			"ASR WAV input must be mono or stereo",
			"ASR WAV sample rate is not supported by DeepSeek",
		].includes(error.message)
	);
}

function normalizedUploadPath(path, extension) {
	return extension ? `${path.slice(0, -extension.length)}.wav` : `${path}.wav`;
}

export async function transcribeAudio({
	filePath,
	apiKey,
	baseUrl,
	fetchImpl = fetch,
	signal,
	workspaceRoot,
	ffmpegPath = process.env.PIA_FFMPEG || "ffmpeg",
}) {
	const apiBase = resolveApi(baseUrl);
	const key = requireKey(apiKey);
	const operationBase = "ASR";
	throwIfAborted(signal, `${operationBase} request`);
	const path = await workspacePath(filePath, false, workspaceRoot);
	const extension = extname(path).toLowerCase();
	let audio;
	let type;
	let uploadPath = path;
	let chunks;
	if (extension === ".wav") {
		audio = await readFile(path);
		let parsed;
		try {
			parsed = parseWav(audio, false);
		} catch (error) {
			if (!isUnsupportedWavEncoding(error)) throw error;
		}
		if (parsed) {
			type = "audio/wav";
			chunks = wavChunks(audio, parsed);
		} else {
			audio = await normalizeAsrMedia(path, extension, ffmpegPath, signal);
			type = "audio/wav";
			uploadPath = normalizedUploadPath(path, extension);
			chunks = wavChunks(audio, parseWav(audio, false));
		}
	} else if (extension === ".ogg" || extension === ".opus") {
		audio = await readFile(path);
		if (extension === ".ogg" && audio.length >= 4 && audio.toString("ascii", 0, 4) === "OggS" && !hasOpusHeadPrefix(audio)) {
			audio = await normalizeAsrMedia(path, extension, ffmpegPath, signal);
			type = "audio/wav";
			uploadPath = normalizedUploadPath(path, extension);
			chunks = wavChunks(audio, parseWav(audio, false));
		} else {
			type = "audio/ogg";
			chunks = oggChunks(audio, parseOggOpus(audio));
		}
	} else {
		audio = await normalizeAsrMedia(path, extension || "media", ffmpegPath, signal);
		type = "audio/wav";
		uploadPath = normalizedUploadPath(path, extension);
		chunks = wavChunks(audio, parseWav(audio, false));
	}
	const results = [];
	for (let index = 0; index < chunks.length; index++) {
		const operation = `ASR chunk ${index + 1} of ${chunks.length}`;
		throwIfAborted(signal, operation);
		const form = new FormData();
		form.append("file", new Blob([chunks[index]], { type }), uploadName(uploadPath, index, chunks.length));
		const timeout = AbortSignal.timeout(300000);
		const requestAbort = signal ? AbortSignal.any([signal, timeout]) : timeout;
		let response;
		try {
			response = await fetchImpl(`${apiBase}/asr`, {
				method: "POST",
				headers: { Authorization: `Bearer ${key}` },
				body: form,
				signal: requestAbort,
				redirect: "error",
			});
		} catch (error) {
			throw transportFailure(error, { signal, timeout, operation });
		}
		throwIfAborted(signal, operation);
		rejectRedirect(response, operation);
		if (!response.ok) throw requestFailure(response, operation);
		let result;
		try {
			result = await response.json();
		} catch {
			throwIfAborted(signal, operation);
			throw new Error(`DeepSeek ${operation} returned an invalid JSON response`);
		}
		throwIfAborted(signal, operation);
		if (typeof result?.text !== "string") throw new Error(`DeepSeek ${operation} returned no transcript text`);
		results.push(result);
	}
	const text = results
		.map((result) => result.text)
		.filter((part) => part.length > 0)
		.join(" ");
	const durationMs =
		results.length === 1
			? results[0].duration_ms
			: results.reduce((total, result) => total + (typeof result.duration_ms === "number" && Number.isFinite(result.duration_ms) ? result.duration_ms : 0), 0);
	return { text, durationMs, requestId: results[results.length - 1].request_id };
}

export async function synthesizeSpeech({
	text,
	outputPath,
	voiceId = "stella",
	format = "wav",
	filterMarkdown = true,
	apiKey,
	baseUrl,
	fetchImpl = fetch,
	signal,
	workspaceRoot,
	ffmpegPath = process.env.PIA_FFMPEG || "ffmpeg",
}) {
	if (typeof text !== "string" || !text.trim()) throw new Error("TTS text must not be empty");
	if ([...text].length > MAX_TTS_CHARACTERS) throw new Error("TTS text exceeds DeepSeek's 10,000-character limit");
	if (!["stella", "tide"].includes(voiceId)) throw new Error("TTS voice_id must be stella or tide");
	if (!TTS_FORMATS.has(format)) throw new Error("TTS format must be wav, pcm, mp3, m4a, flac, ogg or opus");
	const converter = TTS_CONVERTERS[format];
	const payload = { text, voice_id: voiceId, format: converter ? "pcm" : format, filter_markdown: Boolean(filterMarkdown) };
	const requestBody = JSON.stringify(payload);
	if (Buffer.byteLength(requestBody, "utf8") > MAX_TTS_REQUEST_BYTES) throw new Error("TTS request exceeds DeepSeek's 64 KiB limit");
	const apiBase = resolveApi(baseUrl);
	const key = requireKey(apiKey);
	throwIfAborted(signal, "TTS request");
	const path = await workspacePath(outputPath || `deepseek-tts-${Date.now()}.${format}`, true, workspaceRoot);
	if (converter) await ensureConverter(ffmpegPath, `${format} output`, converter.encoder);
	const timeout = AbortSignal.timeout(300000);
	const requestAbort = signal ? AbortSignal.any([signal, timeout]) : timeout;
	let response;
	try {
		response = await fetchImpl(`${apiBase}/tts`, {
			method: "POST",
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
			body: requestBody,
			signal: requestAbort,
			redirect: "error",
		});
	} catch (error) {
		throw transportFailure(error, { signal, timeout, operation: "TTS request" });
	}
	throwIfAborted(signal, "TTS request");
	rejectRedirect(response, "TTS request");
	if (!response.ok) throw requestFailure(response, "TTS request");
	let upstreamAudio;
	try {
		upstreamAudio = await responseBytes(response);
	} catch (error) {
		if (signal?.aborted || timeout.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
			throw transportFailure(error, { signal, timeout, operation: "TTS request" });
		}
		throw error;
	}
	throwIfAborted(signal, "TTS request");
	const audio = converter ? await convertPcm(upstreamAudio, format, ffmpegPath, signal) : upstreamAudio;
	try {
		await writeFile(path, audio, { flag: "wx", mode: 0o600 });
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") throw new Error("Output path already exists; choose a new path");
		throw error;
	}
	return {
		path,
		bytes: audio.byteLength,
		contentType: converter ? converter.contentType : response.headers.get("content-type") || "application/octet-stream",
	};
}
