import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const GRSAI_NANO_MODELS = Object.freeze([
	"nano-banana",
	"nano-banana-fast",
	"nano-banana-2",
	"nano-banana-2-cl",
	"nano-banana-2-2k-cl",
	"nano-banana-2-4k-cl",
	"nano-banana-2.1",
	"nano-banana-pro",
	"nano-banana-pro-vt",
	"nano-banana-pro-cl",
	"nano-banana-pro-vip",
	"nano-banana-pro-4k-vip",
	"nano-banana-3",
]);
export const GRSAI_GPT_MODELS = Object.freeze([
	"gpt-image-2",
	"gpt-image-2-vip",
	"gpt-image-2.5",
	"gpt-image-2.5-flare",
	"gpt-image-2.5-sunburst",
	"gpt-image-2.6",
	"gpt-image-2.6-flare",
	"gpt-image-2.6-sunburst",
]);
export const GRSAI_MODELS = Object.freeze([...GRSAI_NANO_MODELS, ...GRSAI_GPT_MODELS]);
export const DEFAULT_GRSAI_MODEL = "nano-banana-2";
export const DEFAULT_GRSAI_BASE_URL = "https://grsaiapi.com";

const NANO_MODEL_SET = new Set(GRSAI_NANO_MODELS);
const GPT_MODEL_SET = new Set(GRSAI_GPT_MODELS);
const NANO_BASE_RATIOS = new Set(["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9"]);
const NANO_EXTRA_RATIOS = new Set(["1:4", "4:1", "1:8", "8:1"]);
const NANO_EXTRA_RATIO_MODELS = new Set(["nano-banana-2", "nano-banana-2.1", "nano-banana-3"]);
const NANO_VARIANT_RATIO_MODELS = new Set(["nano-banana-2-cl", "nano-banana-2-2k-cl", "nano-banana-2-4k-cl"]);
const NANO_IMAGE_SIZES = new Set(["1K", "2K", "4K"]);
const GPT_BASE_MODELS = new Set(["gpt-image-2", "gpt-image-2.5", "gpt-image-2.6"]);
const GPT_BASE_RATIOS = new Set(["auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9", "9:21", "1:2", "2:1"]);
const GPT_QUALITIES = new Set(["auto", "low", "medium", "high", "xhigh", "max"]);
const QUALITIES_BASIC = new Set(["auto", "low", "medium", "high"]);
const QUALITIES_EXTENDED = new Set(["auto", "low", "medium", "high", "xhigh", "max"]);
const QUALITIES_AUTO = new Set(["auto"]);
const GPT_QUALITY_BY_MODEL = new Map([
	["gpt-image-2", QUALITIES_AUTO],
	["gpt-image-2-vip", QUALITIES_BASIC],
	["gpt-image-2.5", QUALITIES_AUTO],
	["gpt-image-2.5-flare", QUALITIES_BASIC],
	["gpt-image-2.5-sunburst", QUALITIES_EXTENDED],
	["gpt-image-2.6", GPT_QUALITIES],
	["gpt-image-2.6-flare", QUALITIES_BASIC],
	["gpt-image-2.6-sunburst", QUALITIES_BASIC],
]);
const FORMATS_PNG = new Set(["png"]);
const FORMATS_PNG_GIF = new Set(["png", "gif"]);
const FORMATS_PNG_GIF_SVG = new Set(["png", "gif", "svg"]);
const GPT_OUTPUT_FORMATS_BY_MODEL = new Map([
	["gpt-image-2", FORMATS_PNG],
	["gpt-image-2-vip", FORMATS_PNG],
	["gpt-image-2.5", FORMATS_PNG],
	["gpt-image-2.5-flare", FORMATS_PNG],
	["gpt-image-2.5-sunburst", FORMATS_PNG],
	["gpt-image-2.6", FORMATS_PNG_GIF_SVG],
	["gpt-image-2.6-flare", FORMATS_PNG_GIF],
	["gpt-image-2.6-sunburst", FORMATS_PNG_GIF],
]);
const OUTPUT_EXTENSION_FORMATS = new Map([
	[".png", new Set(["png"])],
	[".jpg", new Set(["jpg"])],
	[".jpeg", new Set(["jpg"])],
	[".gif", new Set(["gif"])],
	[".webp", new Set(["webp"])],
	[".svg", new Set(["svg"])],
]);
const COLON_RATIO_PATTERN = /^[1-9][0-9]*:[1-9][0-9]*$/;
const PIXEL_VALUE_PATTERN = /^([1-9][0-9]*)x([1-9][0-9]*)$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const HTTP_REASONS = new Map([
	[400, "Bad Request"],
	[401, "Unauthorized"],
	[403, "Forbidden"],
	[404, "Not Found"],
	[408, "Request Timeout"],
	[413, "Payload Too Large"],
	[425, "Too Early"],
	[429, "Too Many Requests"],
	[500, "Internal Server Error"],
	[502, "Bad Gateway"],
	[503, "Service Unavailable"],
	[504, "Gateway Timeout"],
]);
const DEFAULT_TIMEOUT_MS = 600000;
const DEFAULT_POLL_INTERVAL_MS = 1000;
const MAX_POLL_DELAY_MS = 5000;
const MAX_API_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024;
const MAX_RESULT_IMAGES = 16;
const MAX_SOURCE_IMAGES = 16;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_SOURCE_BYTES = 64 * 1024 * 1024;
const USER_AGENT = "pi-agent-grsai-images/1.0";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SOURCE_OPEN_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
const CREATE_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);

function abortFailure(operation) {
	const error = new Error(`GrsAI ${operation} was cancelled`);
	error.name = "AbortError";
	return error;
}

function timeoutFailure(operation) {
	const error = new Error(`GrsAI ${operation} timed out`);
	error.name = "TimeoutError";
	return error;
}

function throwIfAborted(signal, timeout, operation) {
	if (signal?.aborted) throw abortFailure(operation);
	if (timeout?.aborted) throw timeoutFailure(operation);
}

function transportFailure(error, { signal, timeout, operation }) {
	if (signal?.aborted) return abortFailure(operation);
	if (timeout?.aborted) return timeoutFailure(operation);
	return new Error(`GrsAI ${operation} request could not be completed`);
}

function formatLimit(bytes) {
	const mib = bytes / (1024 * 1024);
	return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`;
}

function redact(text, apiKey) {
	let value = String(text).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
	if (apiKey) value = value.split(apiKey).join("[redacted]");
	if (value.length > 300) value = `${value.slice(0, 300)}...`;
	return value;
}

function requireKey(apiKey) {
	if (typeof apiKey !== "string") throw new Error("GRSAI_API_KEY is not configured");
	if (/[\u0000-\u001f\u007f]/.test(apiKey)) throw new Error("GRSAI_API_KEY contains invalid control characters");
	const trimmed = apiKey.trim();
	if (!trimmed) throw new Error("GRSAI_API_KEY is not configured");
	return trimmed;
}

function resolveApi(baseUrl) {
	const raw = typeof baseUrl === "string" ? baseUrl.trim() : "";
	let url;
	try {
		url = new URL(raw || DEFAULT_GRSAI_BASE_URL);
	} catch {
		throw new Error("GRSAI_BASE_URL must be an absolute HTTP(S) URL");
	}
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new Error("GRSAI_BASE_URL must be an HTTP(S) base URL without credentials, query or fragment");
	}
	const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(hostname)) {
		throw new Error("GRSAI_BASE_URL must use HTTPS or loopback HTTP");
	}
	const normalized = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
	const root = normalized.replace(/\/v1$/, "");
	return root;
}

function validateRemoteUrl(value, label) {
	if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty URL`);
	if (/[\u0000-\u001f\u007f\s]/.test(value)) throw new Error(`${label} must not contain whitespace or control characters`);
	let parsed;
	try {
		parsed = new URL(value);
	} catch {
		throw new Error(`${label} must be an absolute HTTP(S) URL`);
	}
	if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
		throw new Error(`${label} must be an absolute HTTP(S) URL`);
	}
	if (parsed.username || parsed.password) throw new Error(`${label} must not contain credentials`);
	const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (parsed.protocol === "http:" && !LOOPBACK_HOSTS.has(hostname)) {
		throw new Error(`${label} must use HTTPS or loopback HTTP`);
	}
	return value;
}

function validateVipPixel(ratio) {
	const match = PIXEL_VALUE_PATTERN.exec(ratio);
	if (!match) throw new Error("Invalid aspectRatio for gpt-image-2-vip: must be auto or a concrete WxH pixel size");
	const width = Number(match[1]);
	const height = Number(match[2]);
	if (width > 3840 || height > 3840) throw new Error("Invalid aspectRatio for gpt-image-2-vip: each edge must not exceed 3840 pixels");
	if (width % 16 !== 0 || height % 16 !== 0) throw new Error("Invalid aspectRatio for gpt-image-2-vip: both edges must be multiples of 16");
	if (Math.max(width, height) / Math.min(width, height) > 3) {
		throw new Error("Invalid aspectRatio for gpt-image-2-vip: long-to-short edge ratio must not exceed 3:1");
	}
	const pixels = width * height;
	if (pixels < 655360 || pixels > 8294400) {
		throw new Error("Invalid aspectRatio for gpt-image-2-vip: total pixels must be between 655360 and 8294400");
	}
}

function validateImageOptions({ prompt, model = DEFAULT_GRSAI_MODEL, aspectRatio, imageSize, quality, background, outputFormat }) {
	if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Image prompt must not be empty");
	if (typeof model !== "string" || (!NANO_MODEL_SET.has(model) && !GPT_MODEL_SET.has(model))) {
		throw new Error(`Unsupported GrsAI image model: ${String(model)}. Supported models: ${GRSAI_MODELS.join(", ")}`);
	}
	const normalized = { model };
	if (NANO_MODEL_SET.has(model)) {
		if (quality !== undefined || background !== undefined || outputFormat !== undefined) {
			throw new Error("quality, background and outputFormat are supported only for GPT Image models");
		}
		if (imageSize !== undefined) {
			if (typeof imageSize !== "string" || !NANO_IMAGE_SIZES.has(imageSize)) {
				throw new Error(`Unsupported imageSize for ${model}; allowed: 1K | 2K | 4K`);
			}
			normalized.imageSize = imageSize;
		}
		if (aspectRatio !== undefined) {
			if (typeof aspectRatio !== "string" || !aspectRatio.trim()) throw new Error(`Unsupported aspectRatio for ${model}`);
			const ratio = aspectRatio.trim();
			const basic = NANO_BASE_RATIOS.has(ratio);
			const extra = NANO_EXTRA_RATIO_MODELS.has(model) && NANO_EXTRA_RATIOS.has(ratio);
			const variant = NANO_VARIANT_RATIO_MODELS.has(model) && (ratio === "auto" || COLON_RATIO_PATTERN.test(ratio));
			if (!basic && !extra && !variant) throw new Error(`Unsupported aspectRatio for ${model}: ${ratio}`);
			normalized.aspectRatio = ratio;
		}
	} else {
		if (imageSize !== undefined) throw new Error("imageSize is supported only for Nano Banana models");
		if (background !== undefined) {
			if (background !== "transparent") throw new Error("Unsupported background; only transparent is supported");
			normalized.background = background;
		}
		if (quality !== undefined) {
			if (typeof quality !== "string" || !GPT_QUALITIES.has(quality) || !GPT_QUALITY_BY_MODEL.get(model).has(quality)) {
				throw new Error(`Unsupported quality for ${model}: ${String(quality)}`);
			}
			normalized.quality = quality;
		}
		if (outputFormat !== undefined) {
			if (typeof outputFormat !== "string" || !GPT_OUTPUT_FORMATS_BY_MODEL.get(model).has(outputFormat)) {
				throw new Error(`Unsupported outputFormat for ${model}: ${String(outputFormat)}`);
			}
			normalized.outputFormat = outputFormat;
		}
		if (aspectRatio !== undefined) {
			if (typeof aspectRatio !== "string" || !aspectRatio.trim()) throw new Error(`Unsupported aspectRatio for ${model}`);
			const ratio = aspectRatio.trim();
			if (GPT_BASE_MODELS.has(model)) {
				if (!GPT_BASE_RATIOS.has(ratio) && !PIXEL_VALUE_PATTERN.test(ratio)) throw new Error(`Unsupported aspectRatio for ${model}: ${ratio}`);
			} else if (model === "gpt-image-2-vip") {
				if (ratio !== "auto" && !PIXEL_VALUE_PATTERN.test(ratio)) {
					throw new Error("Invalid aspectRatio for gpt-image-2-vip: must be auto or a concrete WxH pixel size");
				}
				if (ratio !== "auto") validateVipPixel(ratio);
			} else if (ratio !== "auto" && !PIXEL_VALUE_PATTERN.test(ratio)) {
				throw new Error(`Unsupported aspectRatio for ${model}: ${ratio}`);
			}
			normalized.aspectRatio = ratio;
		}
	}
	return normalized;
}

async function workspaceRootPath(workspaceRoot) {
	const raw = workspaceRoot === undefined ? process.cwd() : workspaceRoot;
	try {
		return await realpath(raw);
	} catch {
		throw new Error("Workspace root is not accessible");
	}
}

async function workspaceFilePath(inputPath, { output, root, label }) {
	if (typeof inputPath !== "string") throw new Error(`${label} must be a string`);
	if (!inputPath.trim()) throw new Error(`${label} must not be empty`);
	if (inputPath.includes("\0")) throw new Error(`${label} contains an invalid character`);
	const requested = resolve(root, inputPath);
	const rel = relative(root, requested);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
		throw new Error("GrsAI image paths must stay inside the current workspace");
	}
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
				throw new Error(output ? "Output parent directory must exist" : `${label} does not exist`);
			}
			throw error;
		}
		if (details.isSymbolicLink()) throw new Error("GrsAI image paths cannot include symbolic links");
		if (index < components.length - 1) {
			if (!details.isDirectory()) throw new Error(output ? "Output parent directory must exist" : `${label} does not exist`);
		} else if (output) {
			throw new Error("Output path already exists; choose a new path");
		} else if (!details.isFile()) {
			throw new Error(`${label} must be a regular file`);
		}
	}
	return requested;
}

async function preflightOutputPath(outputPath, outputFormat, root) {
	if (outputPath === undefined) return null;
	const requested = await workspaceFilePath(outputPath, { output: true, root, label: "Output path" });
	const extension = extname(requested).toLowerCase();
	const allowed = OUTPUT_EXTENSION_FORMATS.get(extension);
	if (!allowed) throw new Error("Output path must end in .png, .jpg, .jpeg, .gif, .webp or .svg");
	if (outputFormat !== undefined && !allowed.has(outputFormat)) {
		throw new Error(`Output path extension does not match outputFormat ${outputFormat}`);
	}
	return requested;
}

function detectInputMime(bytes) {
	if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
	if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "image/gif";
	if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
	return null;
}

async function readSourceImage(path) {
	let handle;
	try {
		handle = await open(path, SOURCE_OPEN_FLAGS);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ELOOP") {
			throw new Error("GrsAI image paths cannot include symbolic links");
		}
		throw error;
	}
	try {
		const details = await handle.stat();
		if (!details.isFile()) throw new Error("Source image must be a regular file");
		if (details.size > MAX_SOURCE_BYTES) throw new Error(`Source image exceeds the ${formatLimit(MAX_SOURCE_BYTES)} safety limit`);
		const bytes = await handle.readFile();
		if (bytes.length > MAX_SOURCE_BYTES) throw new Error(`Source image exceeds the ${formatLimit(MAX_SOURCE_BYTES)} safety limit`);
		return bytes;
	} finally {
		await handle.close();
	}
}

async function encodeSourceImages(sourceImages, root, context) {
	if (sourceImages === undefined || (Array.isArray(sourceImages) && sourceImages.length === 0)) throw new Error("Edit requires at least one source image");
	if (!Array.isArray(sourceImages)) throw new Error("Source images must be an array of non-empty strings");
	if (sourceImages.length > MAX_SOURCE_IMAGES) throw new Error(`Edit accepts at most ${MAX_SOURCE_IMAGES} source images`);
	const encoded = [];
	let total = 0;
	for (let index = 0; index < sourceImages.length; index++) {
		throwIfAborted(context.signal, context.timeout, context.operation);
		const raw = sourceImages[index];
		if (typeof raw !== "string" || !raw.trim()) throw new Error("Source images must be non-empty strings");
		if (/^https?:\/\//i.test(raw)) {
			encoded.push(validateRemoteUrl(raw, `Source image ${index + 1} URL`));
			continue;
		}
		const path = await workspaceFilePath(raw, { output: false, root, label: "Source image" });
		const bytes = await readSourceImage(path);
		total += bytes.length;
		if (total > MAX_TOTAL_SOURCE_BYTES) throw new Error(`Source images exceed the ${formatLimit(MAX_TOTAL_SOURCE_BYTES)} total safety limit`);
		if (bytes.length === 0) throw new Error("Source image is empty");
		const mime = detectInputMime(bytes);
		if (!mime) throw new Error("Source image must be PNG, JPEG, WebP or GIF");
		encoded.push(`data:${mime};base64,${bytes.toString("base64")}`);
	}
	return encoded;
}

function buildPayload(normalized, prompt, sources) {
	const payload = {
		model: normalized.model,
		prompt,
		images: sources,
		replyType: "async",
	};
	if (normalized.aspectRatio !== undefined) payload.aspectRatio = normalized.aspectRatio;
	if (NANO_MODEL_SET.has(normalized.model)) {
		if (normalized.imageSize !== undefined) payload.imageSize = normalized.imageSize;
	} else {
		if (normalized.quality !== undefined) payload.quality = normalized.quality;
		if (normalized.background !== undefined) payload.background = normalized.background;
		if (normalized.outputFormat !== undefined) payload.outputFormat = normalized.outputFormat;
	}
	return payload;
}

async function fetchResponse(fetchImpl, url, init, context) {
	throwIfAborted(context.signal, context.timeout, context.operation);
	if (typeof fetchImpl !== "function") throw new Error("A fetch implementation is required");
	let response;
	try {
		response = await fetchImpl(url, { ...init, redirect: "manual", signal: context.requestSignal });
	} catch (error) {
		throw transportFailure(error, context);
	}
	throwIfAborted(context.signal, context.timeout, context.operation);
	if (!response || typeof response !== "object") throw new Error(`GrsAI ${context.operation} returned an invalid response`);
	return response;
}

function rejectRedirect(response, operation) {
	if (response.type === "opaqueredirect" || response.redirected || (response.status >= 300 && response.status < 400)) {
		throw new Error(`GrsAI ${operation} redirects are not allowed`);
	}
}

async function readResponseBytes(response, limit, label) {
	const length = Number(response.headers?.get?.("content-length") || 0);
	if (Number.isFinite(length) && length > limit) {
		if (typeof response.body?.cancel === "function") await response.body.cancel().catch(() => {});
		throw new Error(`GrsAI ${label} exceeds the ${formatLimit(limit)} safety limit`);
	}
	if (!response.body || typeof response.body.getReader !== "function") {
		const bytes = Buffer.from(await response.arrayBuffer());
		if (bytes.length > limit) throw new Error(`GrsAI ${label} exceeds the ${formatLimit(limit)} safety limit`);
		return bytes;
	}
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > limit) {
				await reader.cancel();
				throw new Error(`GrsAI ${label} exceeds the ${formatLimit(limit)} safety limit`);
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, total);
}

async function readBytesGuarded(response, limit, label, context) {
	try {
		return await readResponseBytes(response, limit, label);
	} catch (error) {
		if (context.signal?.aborted) throw abortFailure(context.operation);
		if (context.timeout?.aborted) throw timeoutFailure(context.operation);
		throw error;
	}
}

function responseReason(response) {
	return HTTP_REASONS.get(response.status) || response.statusText || "Request Failed";
}

async function requestJson(fetchImpl, url, init, context) {
	const response = await fetchResponse(fetchImpl, url, init, context);
	rejectRedirect(response, context.operation);
	if (response.status !== 200) {
		throw new Error(`GrsAI ${context.operation} failed (${response.status} ${redact(responseReason(response), context.apiKey)})`);
	}
	const raw = await readBytesGuarded(response, MAX_API_RESPONSE_BYTES, `${context.operation} response`, context);
	let text;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
	} catch {
		throw new Error(`GrsAI ${context.operation} response is not valid UTF-8 JSON`);
	}
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		throw new Error(`GrsAI ${context.operation} response is not valid JSON`);
	}
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		throw new Error(`GrsAI ${context.operation} response is not a JSON object`);
	}
	return payload;
}

function requireTaskId(payload) {
	if (typeof payload.id !== "string" || !payload.id.trim()) throw new Error("GrsAI response is missing a string task id");
	return payload.id.trim();
}

function normalizeStatus(payload, apiKey) {
	if (typeof payload.status !== "string" || !payload.status.trim()) throw new Error("GrsAI response is missing a string status");
	return redact(payload.status, apiKey).toLowerCase();
}

function taskErrorDetail(payload, apiKey) {
	for (const name of ["error", "message"]) {
		const value = payload[name];
		if (typeof value === "string") {
			const detail = redact(value, apiKey);
			if (detail) return detail;
		} else if (value && typeof value === "object") {
			const raw = typeof value.message === "string" ? value.message : typeof value.code === "string" ? value.code : "";
			const detail = redact(raw, apiKey);
			if (detail) return detail;
		} else if (value !== undefined && value !== null) {
			const detail = redact(String(value), apiKey);
			if (detail && !["[object Object]", "[object Array]"].includes(detail)) return detail;
		}
	}
	return "";
}

function taskFailure(label, taskId, status, payload, apiKey) {
	const base = `GrsAI ${label} failed for task ${taskId} (${status})`;
	const detail = taskErrorDetail(payload, apiKey);
	return new Error(detail ? `${base}: ${detail}` : base);
}

function extractResultUrls(payload) {
	if (!Array.isArray(payload.results) || payload.results.length === 0) {
		throw new Error("GrsAI task succeeded without a non-empty results list");
	}
	if (payload.results.length > MAX_RESULT_IMAGES) throw new Error(`GrsAI task returned more than ${MAX_RESULT_IMAGES} results`);
	return payload.results.map((item, index) => {
		if (!item || typeof item !== "object" || typeof item.url !== "string" || !item.url.trim()) {
			throw new Error(`GrsAI result ${index + 1} is missing a string URL`);
		}
		return validateRemoteUrl(item.url.trim(), `GrsAI result ${index + 1} URL`);
	});
}

async function waitBeforePoll(milliseconds, context) {
	try {
		await delay(milliseconds, undefined, { signal: context.requestSignal });
	} catch {
		throwIfAborted(context.signal, context.timeout, context.operation);
		throw abortFailure(context.operation);
	}
}

async function awaitTask(fetchImpl, submitted, rootUrl, apiKey, label, context, pollIntervalMs) {
	const rawTaskId = requireTaskId(submitted);
	const taskId = redact(rawTaskId, apiKey);
	let payload = submitted;
	let status = normalizeStatus(submitted, apiKey);
	let waitMs = pollIntervalMs;
	for (;;) {
		if (status === "succeeded") return { taskId, payload };
		if (status === "failed" || status === "violation") throw taskFailure(label, taskId, status, payload, apiKey);
		if (status !== "running") throw new Error(`GrsAI ${label} task ${taskId} returned unknown status: ${status}`);
		throwIfAborted(context.signal, context.timeout, context.operation);
		await waitBeforePoll(waitMs, context);
		waitMs = Math.min(waitMs * 2, MAX_POLL_DELAY_MS);
		const endpoint = new URL(`${rootUrl}/v1/api/result`);
		endpoint.searchParams.set("id", rawTaskId);
		const polled = await requestJson(
			fetchImpl,
			endpoint.toString(),
			{
				method: "GET",
				headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", "User-Agent": USER_AGENT },
			},
			{ ...context, operation: `${label} status check` },
		);
		const polledTaskId = requireTaskId(polled);
		if (polledTaskId !== rawTaskId) throw new Error("GrsAI status check returned a mismatched task id");
		payload = polled;
		status = normalizeStatus(polled, apiKey);
	}
}

function pngCrc32(bytes) {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function parsePng(bytes) {
	if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
	let offset = 8;
	let width = 0;
	let height = 0;
	let sawHeader = false;
	let sawData = false;
	while (offset + 12 <= bytes.length) {
		const length = bytes.readUInt32BE(offset);
		if (length > 0x7fffffff || offset + 12 + length > bytes.length) return null;
		const type = bytes.toString("ascii", offset + 4, offset + 8);
		const crc = bytes.readUInt32BE(offset + 8 + length);
		if (crc !== pngCrc32(bytes.subarray(offset + 4, offset + 8 + length))) return null;
		if (!sawHeader) {
			if (type !== "IHDR" || length !== 13) return null;
			width = bytes.readUInt32BE(offset + 8);
			height = bytes.readUInt32BE(offset + 12);
			if (!width || !height) return null;
			sawHeader = true;
		} else if (type === "IHDR") {
			return null;
		}
		if (type === "IDAT") sawData = true;
		offset += 12 + length;
		if (type === "IEND") {
			if (length !== 0 || !sawData || offset !== bytes.length) return null;
			return { width, height };
		}
	}
	return null;
}

const JPEG_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function parseJpeg(bytes) {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
	let offset = 2;
	let width = 0;
	let height = 0;
	let sawFrame = false;
	let sawScan = false;
	while (offset < bytes.length) {
		if (bytes[offset] !== 0xff) return null;
		while (offset < bytes.length && bytes[offset] === 0xff) offset++;
		if (offset >= bytes.length) return null;
		const marker = bytes[offset++];
		if (marker === 0xd9) {
			if (!sawFrame || !sawScan || offset !== bytes.length) return null;
			return { width, height };
		}
		if (marker === 0xd8 || marker === 0x00) return null;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (offset + 2 > bytes.length) return null;
		const length = bytes.readUInt16BE(offset);
		if (length < 2 || offset + length > bytes.length) return null;
		const payload = offset + 2;
		if (JPEG_FRAME_MARKERS.has(marker)) {
			if (length < 7) return null;
			const frameHeight = bytes.readUInt16BE(payload + 1);
			const frameWidth = bytes.readUInt16BE(payload + 3);
			const components = bytes[payload + 5];
			if (!frameWidth || !frameHeight || !components || length !== 8 + 3 * components) return null;
			if (sawFrame && (frameWidth !== width || frameHeight !== height)) return null;
			if (!sawFrame) {
				width = frameWidth;
				height = frameHeight;
			}
			sawFrame = true;
		}
		offset += length;
		if (marker === 0xda) {
			if (!sawFrame) return null;
			sawScan = true;
			for (;;) {
				if (offset >= bytes.length) return null;
				if (bytes[offset] !== 0xff) {
					offset++;
					continue;
				}
				let next = offset + 1;
				while (next < bytes.length && bytes[next] === 0xff) next++;
				if (next >= bytes.length) return null;
				const code = bytes[next];
				if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
					offset = next + 1;
					continue;
				}
				offset = next - 1;
				break;
			}
		}
	}
	return null;
}

function parseGif(bytes) {
	if (bytes.length < 14) return null;
	const signature = bytes.toString("ascii", 0, 6);
	if (signature !== "GIF87a" && signature !== "GIF89a") return null;
	const width = bytes.readUInt16LE(6);
	const height = bytes.readUInt16LE(8);
	if (!width || !height) return null;
	let offset = 13;
	if (bytes[10] & 0x80) {
		offset += 3 * (1 << ((bytes[10] & 0x07) + 1));
		if (offset > bytes.length) return null;
	}
	let sawImage = false;
	const skipSubBlocks = () => {
		for (;;) {
			if (offset >= bytes.length) return false;
			const length = bytes[offset++];
			if (length === 0) return true;
			if (offset + length > bytes.length) return false;
			offset += length;
		}
	};
	while (offset < bytes.length) {
		const introducer = bytes[offset++];
		if (introducer === 0x3b) return sawImage && offset === bytes.length ? { width, height } : null;
		if (introducer === 0x21) {
			if (offset >= bytes.length) return null;
			offset++;
			if (!skipSubBlocks()) return null;
			continue;
		}
		if (introducer !== 0x2c || offset + 9 > bytes.length) return null;
		const imageWidth = bytes.readUInt16LE(offset + 4);
		const imageHeight = bytes.readUInt16LE(offset + 6);
		const imageFlags = bytes[offset + 8];
		if (!imageWidth || !imageHeight) return null;
		offset += 9;
		if (imageFlags & 0x80) {
			offset += 3 * (1 << ((imageFlags & 0x07) + 1));
			if (offset > bytes.length) return null;
		}
		if (offset >= bytes.length) return null;
		offset++;
		if (!skipSubBlocks()) return null;
		sawImage = true;
	}
	return null;
}

function isWebp(bytes) {
	if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP") return false;
	if (bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
	let offset = 12;
	let sawImageChunk = false;
	while (offset + 8 <= bytes.length) {
		const fourcc = bytes.toString("ascii", offset, offset + 4);
		const size = bytes.readUInt32LE(offset + 4);
		const next = offset + 8 + size + (size & 1);
		if (next > bytes.length) return false;
		if (size > 0 && ["VP8 ", "VP8L", "VP8X"].includes(fourcc)) sawImageChunk = true;
		offset = next;
	}
	return sawImageChunk && offset === bytes.length;
}

function isSvg(bytes) {
	const head = bytes.toString("utf8").replace(/^\uFEFF/, "").trimStart().slice(0, 8192).toLowerCase();
	return head.startsWith("<svg") || ((head.startsWith("<?xml") || head.startsWith("<!--")) && head.includes("<svg"));
}

function detectImageFormat(bytes) {
	const png = parsePng(bytes);
	if (png) return { format: "png", mimeType: "image/png", extension: "png", width: png.width, height: png.height };
	const jpeg = parseJpeg(bytes);
	if (jpeg) return { format: "jpg", mimeType: "image/jpeg", extension: "jpg", width: jpeg.width, height: jpeg.height };
	const gif = parseGif(bytes);
	if (gif) return { format: "gif", mimeType: "image/gif", extension: "gif", width: gif.width, height: gif.height };
	if (isWebp(bytes)) return { format: "webp", mimeType: "image/webp", extension: "webp" };
	if (isSvg(bytes)) return { format: "svg", mimeType: "image/svg+xml", extension: "svg" };
	return null;
}

function deriveTargets(base, count) {
	if (count === 1) return [base];
	const extension = extname(base);
	const stem = base.slice(0, -extension.length);
	return Array.from({ length: count }, (_, index) => `${stem}-${String(index + 1).padStart(2, "0")}${extension}`);
}

function defaultTargets(root, operation, artifacts) {
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const random = randomBytes(8).toString("hex");
	const prefix = `${operation === "edit" ? "grsai-edit" : "grsai-image"}-${stamp}-${random}`;
	if (artifacts.length === 1) return [join(root, `${prefix}.${artifacts[0].extension}`)];
	return artifacts.map((artifact, index) => join(root, `${prefix}-${String(index + 1).padStart(2, "0")}.${artifact.extension}`));
}

async function publishNewArtifact(path, bytes) {
	let handle;
	try {
		handle = await open(path, CREATE_FLAGS, 0o600);
	} catch (error) {
		if (error instanceof Error && "code" in error) {
			if (error.code === "EEXIST") throw new Error("Output path already exists; choose a new path");
			if (error.code === "ELOOP") throw new Error("GrsAI image paths cannot include symbolic links");
		}
		throw error;
	}
	try {
		await handle.writeFile(bytes);
	} finally {
		await handle.close();
	}
}

async function executeImageTask(operation, options) {
	const label = operation === "edit" ? "image editing" : "image generation";
	if (!options || typeof options !== "object") throw new Error("Image options must be an object");
	const {
		prompt,
		model = DEFAULT_GRSAI_MODEL,
		aspectRatio,
		imageSize,
		quality,
		background,
		outputFormat,
		sourceImages,
		outputPath,
		workspaceRoot = process.cwd(),
		apiKey,
		baseUrl = DEFAULT_GRSAI_BASE_URL,
		fetchImpl = globalThis.fetch,
		timeoutMs = DEFAULT_TIMEOUT_MS,
		pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
		signal,
	} = options;
	const normalized = validateImageOptions({ prompt, model, aspectRatio, imageSize, quality, background, outputFormat });
	const key = requireKey(apiKey);
	const rootUrl = resolveApi(baseUrl);
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs must be a positive finite number");
	if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) throw new Error("pollIntervalMs must be a positive finite number");
	const root = await workspaceRootPath(workspaceRoot);
	const explicitTarget = await preflightOutputPath(outputPath, normalized.outputFormat, root);
	const timeoutController = new AbortController();
	const timeout = timeoutController.signal;
	const timeoutTimer = setTimeout(() => {
		timeoutController.abort(new DOMException("GrsAI image task timed out", "TimeoutError"));
	}, Math.ceil(timeoutMs));
	const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const context = { signal, timeout, requestSignal, operation: label, apiKey: key };
	try {
		throwIfAborted(signal, timeout, label);
		const sources = operation === "edit" ? await encodeSourceImages(sourceImages, root, context) : [];
		const payload = buildPayload(normalized, prompt, sources);
		const submitted = await requestJson(
			fetchImpl,
			`${rootUrl}/v1/api/generate`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${key}`,
					"Content-Type": "application/json",
					Accept: "application/json",
					"User-Agent": USER_AGENT,
				},
				body: JSON.stringify(payload),
			},
			{ ...context, operation: `${label} submission` },
		);
		const { taskId, payload: finalPayload } = await awaitTask(fetchImpl, submitted, rootUrl, key, label, context, pollIntervalMs);
		const urls = extractResultUrls(finalPayload);
		let targets = explicitTarget ? deriveTargets(explicitTarget, urls.length) : null;
		if (targets) {
			for (const target of targets) await workspaceFilePath(target, { output: true, root, label: "Output path" });
		}
		const artifacts = [];
		let totalBytes = 0;
		for (const url of urls) {
			throwIfAborted(signal, timeout, label);
			const remaining = Math.min(MAX_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES - totalBytes);
			if (remaining <= 0) throw new Error(`GrsAI image output exceeds the ${formatLimit(MAX_TOTAL_IMAGE_BYTES)} total safety limit`);
			const response = await fetchResponse(
				fetchImpl,
				url,
				{ method: "GET", headers: { Accept: "image/*,*/*;q=0.8", "User-Agent": USER_AGENT } },
				{ ...context, operation: "image download" },
			);
			rejectRedirect(response, "image download");
			if (!response.ok) throw new Error(`GrsAI image download failed (${response.status} ${redact(responseReason(response), key)})`);
			const bytes = await readBytesGuarded(response, remaining, "image download", { ...context, operation: "image download" });
			totalBytes += bytes.length;
			if (bytes.length === 0) throw new Error("GrsAI image download was empty");
			const detected = detectImageFormat(bytes);
			if (!detected) throw new Error("GrsAI image download is not a recognized image artifact");
			artifacts.push({ bytes, ...detected });
		}
		if (normalized.outputFormat !== undefined) {
			for (const artifact of artifacts) {
				if (artifact.format !== normalized.outputFormat) {
					throw new Error(`GrsAI returned ${artifact.mimeType} but outputFormat ${normalized.outputFormat} was requested`);
				}
			}
		}
		if (explicitTarget) {
			if (normalized.outputFormat === undefined) {
				for (let index = 0; index < artifacts.length; index++) {
					const artifact = artifacts[index];
					const extension = extname(targets[index]).toLowerCase();
					if (!OUTPUT_EXTENSION_FORMATS.get(extension)?.has(artifact.format)) {
						throw new Error(`GrsAI returned ${artifact.mimeType}, which does not match output path extension ${extension}`);
					}
				}
			}
		} else {
			targets = defaultTargets(root, operation, artifacts);
			for (const target of targets) await workspaceFilePath(target, { output: true, root, label: "Output path" });
		}
		throwIfAborted(signal, timeout, label);
		for (let index = 0; index < artifacts.length; index++) {
			throwIfAborted(signal, timeout, label);
			await workspaceFilePath(targets[index], { output: true, root, label: "Output path" });
			await publishNewArtifact(targets[index], artifacts[index].bytes);
		}
		throwIfAborted(signal, timeout, label);
		return {
			model: normalized.model,
			taskId,
			paths: targets,
			artifacts: artifacts.map((artifact, index) => ({
				path: targets[index],
				bytes: artifact.bytes.length,
				mimeType: artifact.mimeType,
				format: artifact.format,
				...(artifact.width ? { width: artifact.width, height: artifact.height } : {}),
			})),
		};
	} finally {
		clearTimeout(timeoutTimer);
	}
}

export async function generateImage(options = {}) {
	return executeImageTask("generate", options);
}

export async function editImage(options = {}) {
	return executeImageTask("edit", options);
}
