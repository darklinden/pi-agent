import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import { DEFAULT_GRSAI_MODEL, GRSAI_MODELS, editImage, generateImage } from "../assets/grsai-images.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "image-generation-test-"));
const API_KEY = "synthetic-grsai-secret-marker";
const BASE_URL = "https://grsai.test";
const PASSWORD_MARKER = "fixture-password-marker";
const zshProbe = spawnSync("zsh", ["--version"], { encoding: "utf8" });
const zshAvailable = !zshProbe.error && zshProbe.status === 0;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF_ONE_PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) return;
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function crc32(buffer) {
	let crc = 0xffffffff;
	for (const byte of buffer) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const typeBytes = Buffer.from(type, "ascii");
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length, 0);
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
	return Buffer.concat([length, typeBytes, data, checksum]);
}

function makePng(rgb, width = 2, height = 2) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 2;
	header[10] = 0;
	header[11] = 0;
	header[12] = 0;
	const rows = [];
	for (let y = 0; y < height; y++) {
		const row = Buffer.alloc(1 + width * 3);
		for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
		rows.push(row);
	}
	return Buffer.concat([PNG_SIGNATURE, pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(Buffer.concat(rows))), pngChunk("IEND", Buffer.alloc(0))]);
}

const SOURCE_PNG = makePng([12, 34, 56]);
const SECOND_SOURCE_PNG = makePng([90, 80, 70]);
const RESULT_PNG = makePng([210, 160, 110]);
const SECOND_RESULT_PNG = makePng([10, 190, 120]);
const RESULT_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>', "utf8");
const REAL_JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAqADAAQAAAABAAAAAgAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAgACAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A5X7de/8APxJ/32f8aPt17/z8Sf8AfZ/xqrRX5OfLn//Z", "base64");
const REAL_WEBP = Buffer.from("UklGRiYAAABXRUJQVlA4TBoAAAAvAUAAAA9wFLwzIR9Fa/5jCQoBBEBBE9H/YA==", "base64");

function sha256(buffer) {
	return createHash("sha256").update(buffer).digest("hex");
}

const extensionCalls = [];

function responseBytes(label) {
	return new Response(Buffer.isBuffer(label) ? label : Buffer.from(label), { status: 200, headers: { "content-type": "application/octet-stream" } });
}

function runningTask(id = "task-1") {
	return Response.json({ id, status: "running" });
}

function succeededTask(id, urls) {
	return Response.json({ id, status: "succeeded", results: urls.map((url) => ({ url })), usage: { credits: 1 } });
}

function recordingFetch(handler) {
	const requests = [];
	const fetchImpl = async (input, init = {}) => {
		const request = {
			url: String(input),
			method: init.method || "GET",
			headers: new Headers(init.headers || {}),
			body: typeof init.body === "string" ? init.body : undefined,
			redirect: init.redirect,
			signal: init.signal,
		};
		requests.push(request);
		extensionCalls.push({ url: request.url, method: request.method });
		return handler(request, requests.length - 1);
	};
	return { requests, fetchImpl };
}

function baseOptions(overrides = {}) {
	return { apiKey: API_KEY, baseUrl: BASE_URL, pollIntervalMs: 1, timeoutMs: 5000, ...overrides };
}

function fixtureDirectory(name) {
	const directory = join(FIXTURE, name);
	mkdirSync(directory, { recursive: true });
	return directory;
}

function workspaceFile(directory, name, content) {
	const path = join(directory, name);
	writeFileSync(path, content);
	return path;
}

function assertNoSecret(error) {
	assert.ok(!String(error?.message || error).includes(API_KEY));
	assert.ok(!String(error?.message || error).includes(PASSWORD_MARKER));
}

const RESPONSE_COMPONENTS = ["Type.String", "Type.Boolean", "Type.Literal", "Type.Optional", "Type.Union", "Type.Object", "Type.Array"];
const TYPEBOX_STUB = join(FIXTURE, "typebox-stub.mjs");
writeFileSync(
	TYPEBOX_STUB,
	[
		"export const Type = {",
		...RESPONSE_COMPONENTS.map((entry) => `  ${entry.slice(5)}: (...args) => ({ kind: '${entry.slice(5)}', args }),`),
		"};",
		"",
	].join("\n"),
);
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "typebox") return { url: pathToFileURL(TYPEBOX_STUB).href, shortCircuit: true };
		return nextResolve(specifier, context);
	},
});

function property(schema, name) {
	const [properties] = schema.args;
	return properties[name];
}

function unionValues(schema) {
	return schema.args[0].map((option) => option.args[0]);
}

test("the reviewed model catalog contains exactly the documented Nano Banana and GPT Image ids", () => {
	assert.equal(DEFAULT_GRSAI_MODEL, "nano-banana-2");
	assert.deepEqual(GRSAI_MODELS, [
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
		"gpt-image-2",
		"gpt-image-2-vip",
		"gpt-image-2.5",
		"gpt-image-2.5-flare",
		"gpt-image-2.5-sunburst",
		"gpt-image-2.6",
		"gpt-image-2.6-flare",
		"gpt-image-2.6-sunburst",
	]);
});

test("generation submits the mocked asynchronous request and saves validated new PNG bytes", async () => {
	const directory = fixtureDirectory("generate");
	writeFileSync(join(directory, "keep.txt"), "unrelated\n");
	const { requests, fetchImpl } = recordingFetch((request) => {
		if (request.method === "POST") return runningTask("task-gen");
		if (request.url.includes("/v1/api/result")) {
			return succeededTask("task-gen", ["https://files.grsai.test/result.png"]);
		}
		return responseBytes(RESULT_PNG);
	});
	const result = await generateImage({
		...baseOptions(),
		prompt: "Synthetic sunrise above a glass sea",
		model: "nano-banana-2",
		aspectRatio: "16:9",
		imageSize: "2K",
		outputPath: "out.png",
		workspaceRoot: directory,
		fetchImpl,
	});
	assert.equal(requests.length, 3);
	assert.equal(requests[0].method, "POST");
	assert.equal(requests[0].url, "https://grsai.test/v1/api/generate");
	assert.equal(requests[0].headers.get("authorization"), `Bearer ${API_KEY}`);
	assert.equal(requests[0].headers.get("content-type"), "application/json");
	assert.equal(requests[0].headers.get("accept"), "application/json");
	assert.equal(requests[0].redirect, "manual");
	assert.deepEqual(JSON.parse(requests[0].body), {
		model: "nano-banana-2",
		prompt: "Synthetic sunrise above a glass sea",
		images: [],
		replyType: "async",
		aspectRatio: "16:9",
		imageSize: "2K",
	});
	assert.equal(requests[1].method, "GET");
	assert.equal(requests[1].url, "https://grsai.test/v1/api/result?id=task-gen");
	assert.equal(requests[1].headers.get("authorization"), `Bearer ${API_KEY}`);
	assert.equal(requests[2].method, "GET");
	assert.equal(requests[2].url, "https://files.grsai.test/result.png");
	assert.equal(requests[2].headers.get("authorization"), null);
	assert.deepEqual(result.paths, [join(directory, "out.png")]);
	assert.equal(result.taskId, "task-gen");
	assert.equal(result.artifacts[0].bytes, RESULT_PNG.length);
	assert.equal(result.artifacts[0].mimeType, "image/png");
	assert.equal(result.artifacts[0].width, 2);
	assert.equal(result.artifacts[0].height, 2);
	assert.deepEqual(readFileSync(join(directory, "out.png")), RESULT_PNG);
	assert.equal(statSync(join(directory, "out.png")).mode & 0o777, 0o600);
	assert.equal(readFileSync(join(directory, "keep.txt"), "utf8"), "unrelated\n");
	assert.deepEqual(readdirSync(directory).sort(), ["keep.txt", "out.png"]);
});

test("GPT Image generation maps GPT-only controls and accepts a validated SVG artifact", async () => {
	const directory = fixtureDirectory("gpt-svg");
	const { requests, fetchImpl } = recordingFetch((request) => {
		if (request.method === "POST") {
			return succeededTask("task-svg", ["https://files.grsai.test/diagram.svg"]);
		}
		return new Response(RESULT_SVG, { status: 200, headers: { "content-type": "image/svg+xml" } });
	});
	const result = await generateImage({
		...baseOptions(),
		prompt: "Synthetic teal square diagram",
		model: "gpt-image-2.6",
		aspectRatio: "1024x1024",
		quality: "auto",
		background: "transparent",
		outputFormat: "svg",
		outputPath: "diagram.svg",
		workspaceRoot: directory,
		fetchImpl,
	});
	assert.equal(requests.length, 2);
	assert.deepEqual(JSON.parse(requests[0].body), {
		model: "gpt-image-2.6",
		prompt: "Synthetic teal square diagram",
		images: [],
		replyType: "async",
		aspectRatio: "1024x1024",
		quality: "auto",
		background: "transparent",
		outputFormat: "svg",
	});
	assert.equal(requests[1].headers.get("authorization"), null);
	assert.deepEqual(readFileSync(join(directory, "diagram.svg")), RESULT_SVG);
	assert.equal(result.artifacts[0].mimeType, "image/svg+xml");
});

test("model-specific documented combinations are accepted and mapped without cross-family fields", async () => {
	const directory = fixtureDirectory("model-mappings");
	const cases = [
		{ model: "nano-banana-2", aspectRatio: "1:8", imageSize: "4K", expected: { aspectRatio: "1:8", imageSize: "4K" }, artifact: RESULT_PNG, extension: "png" },
		{ model: "nano-banana-2-cl", aspectRatio: "7:3", expected: { aspectRatio: "7:3" }, artifact: RESULT_PNG, extension: "png" },
		{ model: "gpt-image-2-vip", aspectRatio: "1536x768", quality: "high", expected: { aspectRatio: "1536x768", quality: "high" }, artifact: RESULT_PNG, extension: "png" },
		{ model: "gpt-image-2.5-sunburst", aspectRatio: "2048x2048", quality: "max", expected: { aspectRatio: "2048x2048", quality: "max" }, artifact: RESULT_PNG, extension: "png" },
		{ model: "gpt-image-2.6", aspectRatio: "16:9", quality: "xhigh", outputFormat: "gif", expected: { aspectRatio: "16:9", quality: "xhigh", outputFormat: "gif" }, artifact: GIF_ONE_PIXEL, extension: "gif" },
	];
	for (const [index, item] of cases.entries()) {
		const { model, expected, artifact, extension } = item;
		const { requests, fetchImpl } = recordingFetch((request) => {
			if (request.method === "POST") return succeededTask(`task-${index}`, [`https://files.grsai.test/case-${index}.${extension}`]);
			return responseBytes(artifact);
		});
		await generateImage({
			...baseOptions(),
			prompt: "Synthetic parameter mapping",
			model,
			aspectRatio: item.aspectRatio,
			imageSize: item.imageSize,
			quality: item.quality,
			outputFormat: item.outputFormat,
			outputPath: `case-${index}.${extension}`,
			workspaceRoot: directory,
			fetchImpl,
		});
		assert.deepEqual(JSON.parse(requests[0].body), { model, prompt: "Synthetic parameter mapping", images: [], replyType: "async", ...expected });
		assert.deepEqual(readFileSync(join(directory, `case-${index}.${extension}`)), artifact);
	}
});

test("unsupported models, sizes, ratios and cross-family parameters are rejected before dispatch", async () => {
	const directory = fixtureDirectory("reject-parameters");
	const invalid = [
		[{ model: "midjourney-v7", prompt: "x" }, /unsupported.*model/i],
		[{ model: "nano-banana-99", prompt: "x" }, /unsupported.*model/i],
		[{ model: "gpt-image-99", prompt: "x" }, /unsupported.*model/i],
		[{ model: "nano-banana-2", prompt: " " }, /prompt.*must not be empty/i],
		[{ model: "nano-banana-2", prompt: "x", imageSize: "8K" }, /imageSize/i],
		[{ model: "nano-banana-2", prompt: "x", imageSize: "2k" }, /imageSize/i],
		[{ model: "nano-banana-pro", prompt: "x", aspectRatio: "1:4" }, /aspectRatio/i],
		[{ model: "nano-banana-2", prompt: "x", aspectRatio: "1024x1024" }, /aspectRatio/i],
		[{ model: "nano-banana-2", prompt: "x", aspectRatio: "0:1" }, /aspectRatio/i],
		[{ model: "nano-banana-2", prompt: "x", quality: "high" }, /only.*GPT Image/i],
		[{ model: "nano-banana-2", prompt: "x", background: "transparent" }, /only.*GPT Image/i],
		[{ model: "nano-banana-2", prompt: "x", outputFormat: "png" }, /only.*GPT Image/i],
		[{ model: "gpt-image-2", prompt: "x", imageSize: "2K" }, /only.*Nano Banana/i],
		[{ model: "gpt-image-2", prompt: "x", aspectRatio: "1:4" }, /aspectRatio/i],
		[{ model: "gpt-image-2", prompt: "x", aspectRatio: "016:x" }, /aspectRatio/i],
		[{ model: "gpt-image-2", prompt: "x", quality: "high" }, /quality/i],
		[{ model: "gpt-image-2", prompt: "x", outputFormat: "gif" }, /outputFormat/i],
		[{ model: "gpt-image-2", prompt: "x", outputFormat: "webp" }, /outputFormat/i],
		[{ model: "gpt-image-2", prompt: "x", background: "opaque" }, /background/i],
		[{ model: "gpt-image-2-vip", prompt: "x", aspectRatio: "1:1" }, /aspectRatio/i],
		[{ model: "gpt-image-2-vip", prompt: "x", aspectRatio: "1000x1000" }, /aspectRatio/i],
		[{ model: "gpt-image-2-vip", prompt: "x", aspectRatio: "4096x4096" }, /aspectRatio/i],
		[{ model: "gpt-image-2-vip", prompt: "x", aspectRatio: "3840x1024" }, /aspectRatio/i],
		[{ model: "gpt-image-2-vip", prompt: "x", aspectRatio: "768x768" }, /aspectRatio/i],
		[{ model: "gpt-image-2.5-flare", prompt: "x", quality: "max" }, /quality/i],
		[{ model: "gpt-image-2.6-flare", prompt: "x", outputFormat: "svg" }, /outputFormat/i],
		[{ model: "gpt-image-2.6-sunburst", prompt: "x", quality: "xhigh" }, /quality/i],
		[{ model: "gpt-image-2.6", prompt: "x", quality: "ultra" }, /quality/i],
	];
	const { requests, fetchImpl } = recordingFetch(() => {
		throw new Error("network must not be called");
	});
	for (const [input, expected] of invalid) {
		await assert.rejects(
			() => generateImage({ ...baseOptions(), outputPath: "never.png", workspaceRoot: directory, fetchImpl, ...input }),
			(error) => {
				assert.match(error.message, expected, JSON.stringify(input));
				assertNoSecret(error);
				return true;
			},
		);
	}
	assert.equal(requests.length, 0);
	assert.equal(existsSync(join(directory, "never.png")), false);
});

test("generation preserves existing output and confines destinations inside the workspace before dispatch", async () => {
	const directory = fixtureDirectory("destinations");
	const outsideTarget = workspaceFile(FIXTURE, "symlink-target.png", Buffer.from("outside sentinel"));
	const existing = workspaceFile(directory, "existing.png", Buffer.from("existing sentinel"));
	mkdirSync(join(directory, "folder.png"));
	symlinkSync(outsideTarget, join(directory, "linked.png"));
	symlinkSync(FIXTURE, join(directory, "linked-parent"));
	const { requests, fetchImpl } = recordingFetch(() => {
		throw new Error("network must not be called");
	});
	const rejects = [
		["existing.png", {}, /already exists/i],
		["folder.png", {}, /already exists/i],
		["../escape.png", {}, /inside the current workspace/i],
		[join(FIXTURE, "outside-workspace.png"), {}, /inside the current workspace/i],
		["missing/out.png", {}, /output parent directory must exist/i],
		["out.bmp", {}, /must end in/i],
		["mismatch.png", { model: "gpt-image-2.6", outputFormat: "svg" }, /does not match outputFormat/i],
		["linked.png", {}, /symbolic links/i],
		["linked-parent/out.png", {}, /symbolic links/i],
	];
	for (const [outputPath, extra, expected] of rejects) {
		await assert.rejects(
			() => generateImage({ ...baseOptions(), prompt: "Synthetic", outputPath, workspaceRoot: directory, fetchImpl, ...extra }),
			(error) => {
				assert.match(error.message, expected, outputPath);
				assertNoSecret(error);
				return true;
			},
		);
	}
	assert.equal(requests.length, 0);
	assert.deepEqual(readFileSync(existing), Buffer.from("existing sentinel"));
	assert.deepEqual(readFileSync(outsideTarget), Buffer.from("outside sentinel"));
	assert.equal(existsSync(join(FIXTURE, "escape.png")), false);
	assert.equal(existsSync(join(FIXTURE, "outside-workspace.png")), false);
});

test("multiple results publish numbered artifacts and a derived collision is preserved before download", async () => {
	const directory = fixtureDirectory("multi-result");
	const { requests, fetchImpl } = recordingFetch((request) => {
		if (request.method === "POST") {
			return succeededTask("task-multi", ["https://files.grsai.test/one.png", "https://files.grsai.test/two.png"]);
		}
		return request.url.endsWith("/one.png") ? responseBytes(RESULT_PNG) : responseBytes(SECOND_RESULT_PNG);
	});
	const result = await generateImage({
		...baseOptions(),
		prompt: "Synthetic pair",
		outputPath: "album.png",
		workspaceRoot: directory,
		fetchImpl,
	});
	assert.equal(requests.length, 3);
	assert.deepEqual(result.paths, [join(directory, "album-01.png"), join(directory, "album-02.png")]);
	assert.deepEqual(readFileSync(join(directory, "album-01.png")), RESULT_PNG);
	assert.deepEqual(readFileSync(join(directory, "album-02.png")), SECOND_RESULT_PNG);
	assert.equal(existsSync(join(directory, "album.png")), false);

	const collisionDirectory = fixtureDirectory("multi-collision");
	const existing = workspaceFile(collisionDirectory, "album-02.png", Buffer.from("existing derived sentinel"));
	const collisionFetch = recordingFetch(() => succeededTask("task-collide", ["https://files.grsai.test/one.png", "https://files.grsai.test/two.png"]));
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic pair", outputPath: "album.png", workspaceRoot: collisionDirectory, fetchImpl: collisionFetch.fetchImpl }),
		/already exists/i,
	);
	assert.equal(collisionFetch.requests.length, 1);
	assert.equal(collisionFetch.requests[0].method, "POST");
	assert.deepEqual(readFileSync(existing), Buffer.from("existing derived sentinel"));
	assert.equal(existsSync(join(collisionDirectory, "album.png")), false);
	assert.equal(existsSync(join(collisionDirectory, "album-01.png")), false);
});

test("generation without output_path chooses a new workspace artifact with the detected extension", async () => {
	const directory = fixtureDirectory("auto-output");
	let stage = 0;
	const { fetchImpl } = recordingFetch(() => {
		stage++;
		if (stage === 1) return succeededTask("task-auto", ["https://files.grsai.test/auto.png"]);
		return responseBytes(RESULT_PNG);
	});
	const result = await generateImage({
		...baseOptions(),
		prompt: "Synthetic automatic destination",
		workspaceRoot: directory,
		fetchImpl,
	});
	assert.equal(result.paths.length, 1);
	assert.equal(dirname(result.paths[0]), directory);
	assert.match(basename(result.paths[0]), /^grsai-image-.*\.png$/);
	assert.deepEqual(readFileSync(result.paths[0]), RESULT_PNG);
});

test("explicit outputFormat is enforced without output_path and default names follow the requested artifact", async () => {
	const rejectedDirectory = fixtureDirectory("format-without-path-rejected");
	const rejected = recordingFetch((request) => {
		if (request.method === "POST") return succeededTask("task-wrong-format", ["https://files.grsai.test/actually-png.png"]);
		return responseBytes(RESULT_PNG);
	});
	await assert.rejects(
		() =>
			generateImage({
				...baseOptions(),
				prompt: "Synthetic format disagreement",
				model: "gpt-image-2.6",
				outputFormat: "gif",
				workspaceRoot: rejectedDirectory,
				fetchImpl: rejected.fetchImpl,
			}),
		/outputFormat gif was requested/i,
	);
	assert.equal(rejected.requests.length, 2);
	assert.deepEqual(readdirSync(rejectedDirectory), []);

	const acceptedDirectory = fixtureDirectory("format-without-path-accepted");
	const accepted = recordingFetch((request) => {
		if (request.method === "POST") return succeededTask("task-gif-format", ["https://files.grsai.test/animated.gif"]);
		return responseBytes(GIF_ONE_PIXEL);
	});
	const result = await generateImage({
		...baseOptions(),
		prompt: "Synthetic requested GIF",
		model: "gpt-image-2.6",
		outputFormat: "gif",
		workspaceRoot: acceptedDirectory,
		fetchImpl: accepted.fetchImpl,
	});
	assert.equal(accepted.requests.length, 2);
	assert.equal(result.artifacts[0].mimeType, "image/gif");
	assert.match(basename(result.paths[0]), /^grsai-image-.*\.gif$/);
	assert.deepEqual(readFileSync(result.paths[0]), GIF_ONE_PIXEL);
});

test("real JPEG and WebP artifacts pass structural validation and retain their bytes and inferred types", async () => {
	const cases = [
		{ name: "photo.jpg", bytes: REAL_JPEG, mimeType: "image/jpeg", format: "jpg", width: 2, height: 2 },
		{ name: "photo.webp", bytes: REAL_WEBP, mimeType: "image/webp", format: "webp" },
	];
	for (const item of cases) {
		const directory = fixtureDirectory(`real-artifact-${item.format}`);
		const { requests, fetchImpl } = recordingFetch((request) => {
			if (request.method === "POST") return succeededTask(`task-${item.format}`, [`https://files.grsai.test/${item.name}`]);
			return responseBytes(item.bytes);
		});
		const result = await generateImage({
			...baseOptions(),
			prompt: "Synthetic real artifact retention",
			outputPath: item.name,
			workspaceRoot: directory,
			fetchImpl,
		});
		assert.equal(requests.length, 2);
		assert.equal(requests[1].headers.get("authorization"), null);
		assert.equal(result.artifacts[0].mimeType, item.mimeType);
		assert.equal(result.artifacts[0].format, item.format);
		if (item.width) {
			assert.equal(result.artifacts[0].width, item.width);
			assert.equal(result.artifacts[0].height, item.height);
		}
		assert.deepEqual(readFileSync(join(directory, item.name)), item.bytes);
	}
});

test("fabricated or truncated JPEG, GIF and WebP payloads are rejected without publication", async () => {
	const invalidArtifacts = [
		{ name: "fabricated.jpg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0xff, 0xd9]) },
		{ name: "truncated.jpg", bytes: REAL_JPEG.subarray(0, REAL_JPEG.length - 24) },
		{ name: "fabricated.gif", bytes: Buffer.concat([Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0])]) },
		{ name: "truncated.gif", bytes: GIF_ONE_PIXEL.subarray(0, GIF_ONE_PIXEL.length - 1) },
		{ name: "fabricated.webp", bytes: Buffer.concat([Buffer.from("RIFF"), Buffer.from([12, 0, 0, 0]), Buffer.from("WEBPVP8X")]) },
		{ name: "truncated.webp", bytes: REAL_WEBP.subarray(0, REAL_WEBP.length - 2) },
	];
	for (const item of invalidArtifacts) {
		const directory = fixtureDirectory(`invalid-artifact-${item.name.replace(".", "-")}`);
		const { requests, fetchImpl } = recordingFetch((request) => {
			if (request.method === "POST") return succeededTask("task-invalid-artifact", [`https://files.grsai.test/${item.name}`]);
			return responseBytes(item.bytes);
		});
		await assert.rejects(
			() =>
				generateImage({
					...baseOptions(),
					prompt: "Synthetic invalid artifact rejection",
					outputPath: item.name,
					workspaceRoot: directory,
					fetchImpl,
				}),
			/not a recognized image artifact/i,
			item.name,
		);
		assert.equal(requests.length, 2, item.name);
		assert.equal(existsSync(join(directory, item.name)), false, item.name);
	}
});

test("editing maps a distinct synthetic local source and instruction to an upload while preserving the original", async () => {
	const directory = fixtureDirectory("edit");
	const sourcePath = workspaceFile(directory, "source.png", SOURCE_PNG);
	const originalHash = sha256(readFileSync(sourcePath));
	const { requests, fetchImpl } = recordingFetch((request) => {
		if (request.method === "POST") {
			return succeededTask("task-edit", ["https://files.grsai.test/edited.png"]);
		}
		return responseBytes(RESULT_PNG);
	});
	const result = await editImage({
		...baseOptions(),
		prompt: "Change only the synthetic background to teal",
		sourceImages: ["source.png"],
		outputPath: "edited.png",
		workspaceRoot: directory,
		fetchImpl,
	});
	assert.equal(requests.length, 2);
	assert.deepEqual(JSON.parse(requests[0].body), {
		model: DEFAULT_GRSAI_MODEL,
		prompt: "Change only the synthetic background to teal",
		images: [`data:image/png;base64,${SOURCE_PNG.toString("base64")}`],
		replyType: "async",
	});
	assert.equal(requests[1].headers.get("authorization"), null);
	assert.deepEqual(result.paths, [join(directory, "edited.png")]);
	assert.deepEqual(readFileSync(join(directory, "edited.png")), RESULT_PNG);
	assert.deepEqual(readFileSync(sourcePath), SOURCE_PNG);
	assert.equal(sha256(readFileSync(sourcePath)), originalHash);
	assert.notDeepEqual(readFileSync(join(directory, "edited.png")), readFileSync(sourcePath));
});

test("editing preserves reference order, detects image MIME by content and forwards allowed remote references", async () => {
	const directory = fixtureDirectory("edit-references");
	const firstPath = workspaceFile(directory, "first.txt", SOURCE_PNG);
	const secondPath = workspaceFile(directory, "second.dat", SECOND_SOURCE_PNG);
	const { requests, fetchImpl } = recordingFetch((request) => {
		if (request.method === "POST") {
			return succeededTask("task-refs", ["https://files.grsai.test/composed.png"]);
		}
		return responseBytes(RESULT_PNG);
	});
	await editImage({
		...baseOptions(),
		prompt: "Combine the ordered synthetic references",
		model: "gpt-image-2",
		aspectRatio: "16:9",
		sourceImages: ["first.txt", "./second.dat", "https://example.test/style.png?size=large"],
		outputPath: "composed.png",
		workspaceRoot: directory,
		fetchImpl,
	});
	assert.deepEqual(JSON.parse(requests[0].body), {
		model: "gpt-image-2",
		prompt: "Combine the ordered synthetic references",
		images: [
			`data:image/png;base64,${SOURCE_PNG.toString("base64")}`,
			`data:image/png;base64,${SECOND_SOURCE_PNG.toString("base64")}`,
			"https://example.test/style.png?size=large",
		],
		replyType: "async",
		aspectRatio: "16:9",
	});
	assert.deepEqual(readFileSync(firstPath), SOURCE_PNG);
	assert.deepEqual(readFileSync(secondPath), SECOND_SOURCE_PNG);
	assert.deepEqual(readFileSync(join(directory, "composed.png")), RESULT_PNG);
});

test("editing rejects invalid, unsafe or excessive inputs without dispatch and never overwrites a source", async () => {
	const directory = fixtureDirectory("invalid-edit");
	const sourcePath = workspaceFile(directory, "source.png", SOURCE_PNG);
	const outsidePath = workspaceFile(FIXTURE, "outside-edit-source.png", SOURCE_PNG);
	writeFileSync(join(directory, "empty.png"), "");
	writeFileSync(join(directory, "note.txt"), "not an image");
	truncateSync(workspaceFile(directory, "oversized.png", Buffer.alloc(0)), 20 * 1024 * 1024 + 1);
	mkdirSync(join(directory, "folder.png"));
	symlinkSync(sourcePath, join(directory, "linked.png"));
	const { requests, fetchImpl } = recordingFetch(() => {
		throw new Error("network must not be called");
	});
	const invalid = [
		[[], /at least one source image/i],
		["source.png", /source images must be/i],
		[[123], /source images must be/i],
		[[""], /source images must be/i],
		[["missing.png"], /source image does not exist/i],
		[["folder.png"], /regular file/i],
		[["empty.png"], /empty/i],
		[["oversized.png"], /20 MiB safety limit/i],
		[["note.txt"], /PNG, JPEG, WebP or GIF/i],
		[["linked.png"], /symbolic links/i],
		[["../outside-edit-source.png"], /inside the current workspace/i],
		[[outsidePath], /inside the current workspace/i],
		[["http://example.test/style.png"], /HTTPS or loopback HTTP/i],
		[["https://user:pass@example.test/style.png"], /credentials|credential/i],
		[Array(17).fill("source.png"), /at most 16 source images/i],
	];
	for (const [sourceImages, expected] of invalid) {
		await assert.rejects(
			() => editImage({ ...baseOptions(), prompt: "Synthetic edit", sourceImages, outputPath: "edited.png", workspaceRoot: directory, fetchImpl }),
			(error) => {
				assert.match(error.message, expected, JSON.stringify(sourceImages));
				assertNoSecret(error);
				return true;
			},
		);
	}
	await assert.rejects(
		() => editImage({ ...baseOptions(), prompt: "Synthetic same-file edit", sourceImages: ["source.png"], outputPath: "source.png", workspaceRoot: directory, fetchImpl }),
		/already exists/i,
	);
	assert.equal(requests.length, 0);
	assert.deepEqual(readFileSync(sourcePath), SOURCE_PNG);
	assert.deepEqual(readFileSync(outsidePath), SOURCE_PNG);
	assert.equal(existsSync(join(directory, "edited.png")), false);
});

test("editing service failure, cancellation and timeout preserve the original and never report success", async () => {
	const directory = fixtureDirectory("edit-failures");
	const sourcePath = workspaceFile(directory, "source.png", SOURCE_PNG);
	const sourceHash = sha256(SOURCE_PNG);
	const unchanged = (outputName) => {
		assert.deepEqual(readFileSync(sourcePath), SOURCE_PNG);
		assert.equal(sha256(readFileSync(sourcePath)), sourceHash);
		assert.equal(existsSync(join(directory, outputName)), false);
	};
	const failed = recordingFetch(() => Response.json({ id: "task-edit-failed", status: "failed", error: `synthetic upstream rejected ${API_KEY}` }));
	await assert.rejects(
		() => editImage({ ...baseOptions(), prompt: "Synthetic failing edit", sourceImages: ["source.png"], outputPath: "failed-edit.png", workspaceRoot: directory, fetchImpl: failed.fetchImpl }),
		(error) => {
			assert.match(error.message, /failed for task task-edit-failed \(failed\)/i);
			assert.ok(error.message.includes("[redacted]"));
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(failed.requests.length, 1);
	assert.ok(JSON.parse(failed.requests[0].body).images[0].startsWith("data:image/png;base64,"));
	unchanged("failed-edit.png");

	const pollAbort = new AbortController();
	const cancelled = recordingFetch((request) => {
		if (request.method === "POST") return runningTask("task-edit-cancel");
		pollAbort.abort();
		throw new DOMException("synthetic edit cancellation", "AbortError");
	});
	await assert.rejects(
		() =>
			editImage({
				...baseOptions(),
				prompt: "Synthetic cancelled edit",
				sourceImages: ["source.png"],
				outputPath: "cancelled-edit.png",
				workspaceRoot: directory,
				signal: pollAbort.signal,
				fetchImpl: cancelled.fetchImpl,
			}),
		(error) => {
			assert.equal(error.name, "AbortError");
			assert.match(error.message, /cancelled/i);
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(cancelled.requests.length, 2);
	unchanged("cancelled-edit.png");

	const stalled = recordingFetch((request) => {
		if (request.method === "POST") return succeededTask("task-edit-timeout", ["https://files.grsai.test/slow-edit.png"]);
		return new Promise((_resolve, reject) => {
			if (request.signal.aborted) {
				reject(request.signal.reason);
				return;
			}
			request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
		});
	});
	await assert.rejects(
		() =>
			editImage({
				...baseOptions({ timeoutMs: 25 }),
				prompt: "Synthetic stalled edit download",
				sourceImages: ["source.png"],
				outputPath: "timeout-edit.png",
				workspaceRoot: directory,
				fetchImpl: stalled.fetchImpl,
			}),
		(error) => {
			assert.equal(error.name, "TimeoutError");
			assert.match(error.message, /timed out/i);
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(stalled.requests.length, 2);
	unchanged("timeout-edit.png");
});

test("service failures, redirects, malformed payloads and invalid downloads fail closed without output or credential leaks", async () => {
	const scenarios = [
		{
			name: "http-500",
			handler: () => Response.json({ error: `upstream echoed ${API_KEY}` }, { status: 500 }),
			expected: /500|Internal Server Error/i,
			requests: 1,
		},
		{
			name: "failed-task",
			handler: () => Response.json({ id: "task-failed", status: "failed", error: `bad credential ${API_KEY}` }),
			expected: /failed for task task-failed/i,
			requests: 1,
		},
		{
			name: "poll-violation",
			handler: (request) =>
				request.method === "POST" ? runningTask("task-violation") : Response.json({ id: "task-violation", status: "violation", error: "synthetic policy refusal" }),
			expected: /violation.*synthetic policy refusal|synthetic policy refusal/i,
			requests: 2,
		},
		{
			name: "unknown-status",
			handler: () => Response.json({ id: "task-unknown", status: "queued" }),
			expected: /unknown status/i,
			requests: 1,
		},
		{
			name: "mismatched-poll-id",
			handler: (request) =>
				request.method === "POST" ? runningTask("task-a") : Response.json({ id: "task-b", status: "running" }),
			expected: /mismatched task id/i,
			requests: 2,
		},
		{
			name: "malformed-json",
			handler: () => new Response("{not valid json", { status: 200, headers: { "content-type": "application/json" } }),
			expected: /not valid JSON/i,
			requests: 1,
		},
		{
			name: "api-redirect",
			handler: () => new Response(null, { status: 302, headers: { location: "https://evil.test/steal" } }),
			expected: /redirects are not allowed/i,
			requests: 1,
		},
		{
			name: "html-download",
			handler: (request) =>
				request.method === "POST"
					? succeededTask("task-html", ["https://files.grsai.test/fake.png"])
					: responseBytes(`<html>${API_KEY}</html>`),
			expected: /not a recognized image artifact/i,
			requests: 2,
		},
		{
			name: "download-404",
			handler: (request) =>
				request.method === "POST"
					? succeededTask("task-404", ["https://files.grsai.test/missing.png"])
					: Response.json({ error: API_KEY }, { status: 404 }),
			expected: /image download failed.*404|404/i,
			requests: 2,
		},
		{
			name: "empty-results",
			handler: () => Response.json({ id: "task-empty", status: "succeeded", results: [], usage: { credits: 0 } }),
			expected: /non-empty results/i,
			requests: 1,
		},
		{
			name: "too-many-results",
			handler: () => Response.json({ id: "task-many", status: "succeeded", results: Array.from({ length: 17 }, (_, index) => ({ url: `https://files.grsai.test/${index}.png` })) }),
			expected: /more than 16 results/i,
			requests: 1,
		},
		{
			name: "remote-http-result",
			handler: () => succeededTask("task-http", ["http://files.example.test/insecure.png"]),
			expected: /HTTPS or loopback HTTP/i,
			requests: 1,
		},
		{
			name: "redirected-download",
			handler: (request) =>
				request.method === "POST"
					? succeededTask("task-redir", ["https://files.grsai.test/redir.png"])
					: new Response(null, { status: 302, headers: { location: "https://evil.test/file.png" } }),
			expected: /redirects are not allowed/i,
			requests: 2,
		},
		{
			name: "artifact-format-mismatch",
			handler: (request) =>
				request.method === "POST"
					? succeededTask("task-format", ["https://files.grsai.test/wrong.png"])
					: responseBytes(RESULT_SVG),
			outputFormat: "png",
			expected: /outputFormat png was requested/i,
			requests: 2,
		},
		{
			name: "extension-format-mismatch",
			handler: (request) =>
				request.method === "POST"
					? succeededTask("task-extension", ["https://files.grsai.test/raster.png"])
					: responseBytes(RESULT_PNG),
			outputPath: "wrong.webp",
			expected: /does not match output path extension \.webp/i,
			requests: 2,
		},
	];
	for (const scenario of scenarios) {
		const directory = fixtureDirectory(`failure-${scenario.name}`);
		const outputPath = scenario.outputPath ?? "result.png";
		const { requests, fetchImpl } = recordingFetch((request) => scenario.handler(request));
		await assert.rejects(
			() =>
				generateImage({
					...baseOptions(),
					prompt: "Synthetic failure case",
					model: "gpt-image-2.6",
					outputFormat: scenario.outputFormat,
					outputPath,
					workspaceRoot: directory,
					fetchImpl,
				}),
			(error) => {
				assert.match(error.message, scenario.expected, scenario.name);
				assertNoSecret(error);
				assert.equal(error.name === "AbortError", false);
				return true;
			},
		);
		assert.equal(requests.length, scenario.requests, scenario.name);
		assert.equal(existsSync(join(directory, outputPath)), false, scenario.name);
	}
});

test("server-supplied task ids, statuses and HTTP reasons cannot echo credentials in results or errors", async () => {
	const directory = fixtureDirectory("redaction");
	const successCall = recordingFetch((request) => {
		if (request.method === "POST") return runningTask(API_KEY);
		if (request.url.includes("/api/result")) return succeededTask(API_KEY, ["https://files.grsai.test/redacted.png"]);
		return responseBytes(RESULT_PNG);
	});
	const result = await generateImage({ ...baseOptions(), prompt: "Synthetic redacted success", outputPath: "redacted.png", workspaceRoot: directory, fetchImpl: successCall.fetchImpl });
	assert.equal(result.taskId, "[redacted]");
	assert.ok(!JSON.stringify(result).includes(API_KEY));
	assert.equal(successCall.requests.length, 3);
	assert.deepEqual(readFileSync(join(directory, "redacted.png")), RESULT_PNG);

	const failedCall = recordingFetch(() => Response.json({ id: API_KEY, status: "failed", error: `detail ${API_KEY}`, message: API_KEY }));
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic redacted failure", outputPath: "failed.png", workspaceRoot: directory, fetchImpl: failedCall.fetchImpl }),
		(error) => {
			assert.match(error.message, /failed for task \[redacted\] \(failed\)/i);
			assert.ok(error.message.includes("[redacted]"));
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(failedCall.requests.length, 1);
	assert.equal(existsSync(join(directory, "failed.png")), false);

	const unknownCall = recordingFetch(() => Response.json({ id: `task-${API_KEY}`, status: API_KEY }));
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic redacted status", outputPath: "unknown.png", workspaceRoot: directory, fetchImpl: unknownCall.fetchImpl }),
		(error) => {
			assert.match(error.message, /unknown status/i);
			assert.ok(error.message.includes("[redacted]"));
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(unknownCall.requests.length, 1);
	assert.equal(existsSync(join(directory, "unknown.png")), false);

	const reasonCall = recordingFetch(() => new Response("ignored", { status: 418, statusText: `upstream ${API_KEY}` }));
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic redacted HTTP reason", outputPath: "reason.png", workspaceRoot: directory, fetchImpl: reasonCall.fetchImpl }),
		(error) => {
			assert.match(error.message, /418/);
			assert.ok(error.message.includes("[redacted]"));
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(reasonCall.requests.length, 1);
	assert.equal(existsSync(join(directory, "reason.png")), false);
});

test("oversized API responses and streaming downloads are rejected without writing artifacts", async () => {
	const apiDirectory = fixtureDirectory("api-limit");
	const apiCall = recordingFetch(() => new Response(Buffer.alloc(4 * 1024 * 1024 + 1, 0x20), { status: 200, headers: { "content-type": "application/json" } }));
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic oversized API response", outputPath: "api.png", workspaceRoot: apiDirectory, fetchImpl: apiCall.fetchImpl }),
		/GrsAI image generation submission response exceeds the 4 MiB safety limit/i,
	);
	assert.equal(apiCall.requests.length, 1);
	assert.equal(existsSync(join(apiDirectory, "api.png")), false);

	const downloadDirectory = fixtureDirectory("download-limit");
	let remaining = 64 * 1024 * 1024 + 1;
	const oversized = new ReadableStream({
		pull(controller) {
			if (remaining <= 0) {
				controller.close();
				return;
			}
			const size = Math.min(1024 * 1024, remaining);
			remaining -= size;
			controller.enqueue(new Uint8Array(size));
		},
	});
	const downloadCall = recordingFetch((request) => {
		if (request.method === "POST") return succeededTask("task-huge", ["https://files.grsai.test/huge.png"]);
		return new Response(oversized, { status: 200, headers: { "content-type": "image/png" } });
	});
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic oversized download", outputPath: "huge.png", workspaceRoot: downloadDirectory, fetchImpl: downloadCall.fetchImpl }),
		/GrsAI image download exceeds the 64 MiB safety limit/i,
	);
	assert.equal(downloadCall.requests.length, 2);
	assert.equal(downloadCall.requests[1].headers.get("authorization"), null);
	assert.equal(existsSync(join(downloadDirectory, "huge.png")), false);
});

test("cancellation before, during polling and during download fails without output or success", async () => {
	const directory = fixtureDirectory("cancellation");
	const preAborted = new AbortController();
	preAborted.abort();
	const idle = recordingFetch(() => {
		throw new Error("network must not be called");
	});
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic cancellation", outputPath: "pre.png", workspaceRoot: directory, signal: preAborted.signal, fetchImpl: idle.fetchImpl }),
		(error) => {
			assert.equal(error.name, "AbortError");
			assert.match(error.message, /cancelled/i);
			return true;
		},
	);
	assert.equal(idle.requests.length, 0);

	const pollAbort = new AbortController();
	const polling = recordingFetch((request) => {
		if (request.method === "POST") return runningTask("task-cancel-poll");
		pollAbort.abort();
		throw new DOMException("synthetic abort", "AbortError");
	});
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic poll cancellation", outputPath: "poll.png", workspaceRoot: directory, signal: pollAbort.signal, fetchImpl: polling.fetchImpl }),
		(error) => {
			assert.equal(error.name, "AbortError");
			assert.match(error.message, /cancelled/i);
			return true;
		},
	);
	assert.equal(polling.requests.length, 2);
	assert.equal(existsSync(join(directory, "poll.png")), false);

	const downloadAbort = new AbortController();
	const downloading = recordingFetch((request) => {
		if (request.method === "POST") return succeededTask("task-cancel-download", ["https://files.grsai.test/cancel.png"]);
		downloadAbort.abort();
		throw new DOMException("synthetic abort", "AbortError");
	});
	await assert.rejects(
		() => generateImage({ ...baseOptions(), prompt: "Synthetic download cancellation", outputPath: "download.png", workspaceRoot: directory, signal: downloadAbort.signal, fetchImpl: downloading.fetchImpl }),
		(error) => {
			assert.equal(error.name, "AbortError");
			assert.match(error.message, /cancelled/i);
			return true;
		},
	);
	assert.equal(downloading.requests.length, 2);
	assert.equal(existsSync(join(directory, "download.png")), false);
});

test("the total timeout aborts a stalled request without creating output", async () => {
	const directory = fixtureDirectory("timeout");
	const stalled = recordingFetch((request) => {
		return new Promise((_resolve, reject) => {
			if (request.signal.aborted) {
				reject(request.signal.reason);
				return;
			}
			request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
		});
	});
	await assert.rejects(
		() => generateImage({ ...baseOptions(), timeoutMs: 25, prompt: "Synthetic timeout", outputPath: "timeout.png", workspaceRoot: directory, fetchImpl: stalled.fetchImpl }),
		(error) => {
			assert.equal(error.name, "TimeoutError");
			assert.match(error.message, /timed out/i);
			assertNoSecret(error);
			return true;
		},
	);
	assert.equal(stalled.requests.length, 1);
	assert.equal(existsSync(join(directory, "timeout.png")), false);
});

test("missing credentials or untrusted base URLs fail before dispatch; HTTPS and loopback bases normalize correctly", async () => {
	const directory = fixtureDirectory("configuration");
	writeFileSync(join(directory, "source.png"), SOURCE_PNG);
	const idle = recordingFetch(() => {
		throw new Error("network must not be called");
	});
	for (const apiKey of [undefined, "", "   "]) {
		await assert.rejects(
			() => generateImage({ ...baseOptions({ apiKey }), prompt: "Synthetic config", outputPath: "none.png", workspaceRoot: directory, fetchImpl: idle.fetchImpl }),
			/GRSAI_API_KEY is not configured/i,
		);
		await assert.rejects(
			() => editImage({ ...baseOptions({ apiKey }), prompt: "Synthetic config", sourceImages: ["source.png"], outputPath: "none.png", workspaceRoot: directory, fetchImpl: idle.fetchImpl }),
			/GRSAI_API_KEY is not configured/i,
		);
	}
	await assert.rejects(
		() => generateImage({ ...baseOptions({ apiKey: `${API_KEY}\nInjected: yes` }), prompt: "Synthetic config", outputPath: "none.png", workspaceRoot: directory, fetchImpl: idle.fetchImpl }),
		/invalid control characters/i,
	);
	for (const baseUrl of [
		"not a url",
		"ftp://grsai.test",
		"file:///etc/hosts",
		"https://user:fixture-password-marker@grsai.test",
		"https://grsai.test/?token=fixture-password-marker",
		"https://grsai.test/#fragment",
		"http://grsai.test",
		"http://192.168.1.20:8080",
	]) {
		await assert.rejects(
			() => generateImage({ ...baseOptions({ baseUrl }), prompt: "Synthetic config", outputPath: "none.png", workspaceRoot: directory, fetchImpl: idle.fetchImpl }),
			(error) => {
				assert.match(error.message, /GRSAI_BASE_URL/);
				assertNoSecret(error);
				return true;
			},
		);
	}
	assert.equal(idle.requests.length, 0);
	assert.equal(existsSync(join(directory, "none.png")), false);

	const validBases = [
		["http://127.0.0.1:4321/", "http://127.0.0.1:4321/v1/api/generate"],
		["http://[::1]:4321/v1", "http://[::1]:4321/v1/api/generate"],
		["https://gateway.example.test/prefix/v1/", "https://gateway.example.test/prefix/v1/api/generate"],
	];
	for (const [index, [baseUrl, expectedEndpoint]] of validBases.entries()) {
		const { requests, fetchImpl } = recordingFetch((request) => {
			if (request.method === "POST") return runningTask(`task-base-${index}`);
			if (request.url.includes("/api/result")) return succeededTask(`task-base-${index}`, ["https://files.grsai.test/base.png"]);
			return responseBytes(RESULT_PNG);
		});
		await generateImage({ ...baseOptions({ baseUrl }), prompt: "Synthetic base mapping", outputPath: `base-${index}.png`, workspaceRoot: directory, fetchImpl });
		assert.equal(requests[0].url, expectedEndpoint);
		assert.equal(requests[1].url, `${expectedEndpoint.replace(/\/generate$/, "/result")}?id=task-base-${index}`);
		assert.equal(requests[2].url, "https://files.grsai.test/base.png");
		assert.equal(requests[2].headers.get("authorization"), null);
		assert.deepEqual(readFileSync(join(directory, `base-${index}.png`)), RESULT_PNG);
	}
});

test("the pi extension disables images without GRSAI_API_KEY and registers both tools with reviewed parameters when configured", async () => {
	const previousKey = process.env.GRSAI_API_KEY;
	const previousBase = process.env.GRSAI_BASE_URL;
	try {
		delete process.env.GRSAI_API_KEY;
		delete process.env.GRSAI_BASE_URL;
		const moduleUrl = `${pathToFileURL(join(ROOT, "assets/grsai-images.ts")).href}?registration=${Date.now()}`;
		const extension = (await import(moduleUrl)).default;
		const withoutKey = new Map();
		extension({ registerTool(tool) { withoutKey.set(tool.name, tool); } });
		assert.equal(withoutKey.size, 0);

		process.env.GRSAI_API_KEY = API_KEY;
		process.env.GRSAI_BASE_URL = BASE_URL;
		const tools = new Map();
		extension({ registerTool(tool) { tools.set(tool.name, tool); } });
		assert.deepEqual([...tools.keys()].sort(), ["grsai_image_edit", "grsai_image_generate"]);
		const generate = tools.get("grsai_image_generate");
		const edit = tools.get("grsai_image_edit");
		assert.equal(typeof generate.execute, "function");
		assert.equal(typeof edit.execute, "function");
		assert.equal(generate.label, "GrsAI Image Generate");
		assert.equal(edit.label, "GrsAI Image Edit");
		assert.equal(property(generate.parameters, "prompt").kind, "String");
		assert.equal(property(generate.parameters, "source_images"), undefined);
		assert.equal(property(edit.parameters, "source_images").kind, "Array");
		assert.equal(property(edit.parameters, "source_images").args[1].minItems, 1);
		assert.equal(property(edit.parameters, "source_images").args[1].maxItems, 16);
		assert.deepEqual(unionValues(property(generate.parameters, "model").args[0]), GRSAI_MODELS);
		assert.deepEqual(unionValues(property(generate.parameters, "image_size").args[0]), ["1K", "2K", "4K"]);
		assert.deepEqual(unionValues(property(generate.parameters, "quality").args[0]), ["auto", "low", "medium", "high", "xhigh", "max"]);
		assert.deepEqual(unionValues(property(generate.parameters, "output_format").args[0]), ["png", "gif", "svg"]);
		assert.equal(property(generate.parameters, "background").args[0].args[0], "transparent");
	} finally {
		if (previousKey === undefined) delete process.env.GRSAI_API_KEY;
		else process.env.GRSAI_API_KEY = previousKey;
		if (previousBase === undefined) delete process.env.GRSAI_BASE_URL;
		else process.env.GRSAI_BASE_URL = previousBase;
	}
});

test("the pi tools execute generation and editing through the adapter and return sanitized failures without false success", async () => {
	const directory = fixtureDirectory("extension-execute");
	const sourcePath = workspaceFile(directory, "source.png", SOURCE_PNG);
	const generatedPath = join(directory, "tool-generated.png");
	const editedPath = join(directory, "tool-edited.png");
	const previousKey = process.env.GRSAI_API_KEY;
	const previousBase = process.env.GRSAI_BASE_URL;
	const previousFetch = globalThis.fetch;
	const logs = [];
	const capture = (...values) => logs.push(values.map(String).join(" "));
	const originalLog = console.log;
	const originalError = console.error;
	const originalWarn = console.warn;
	try {
		process.env.GRSAI_API_KEY = API_KEY;
		process.env.GRSAI_BASE_URL = BASE_URL;
		const moduleUrl = `${pathToFileURL(join(ROOT, "assets/grsai-images.ts")).href}?execute=${Date.now()}`;
		const extension = (await import(moduleUrl)).default;
		const tools = new Map();
		extension({ registerTool(tool) { tools.set(tool.name, tool); } });
		const generate = tools.get("grsai_image_generate");
		const edit = tools.get("grsai_image_edit");
		let mode = "success";
		const requests = [];
		globalThis.fetch = async (input, init) => {
			const request = {
				url: String(input),
				method: init?.method || "GET",
				headers: new Headers(init?.headers || {}),
				body: typeof init?.body === "string" ? init.body : undefined,
			};
			requests.push(request);
			if (mode === "http500") return Response.json({ error: `service echoed ${API_KEY}` }, { status: 500 });
			if (request.method === "POST") {
				const body = JSON.parse(request.body);
				const name = body.images.length ? "tool-edited.png" : "tool-generated.png";
				return succeededTask(`task-${name}`, [`https://files.grsai.test/${name}`]);
			}
			return request.url.endsWith("tool-edited.png") ? responseBytes(SECOND_RESULT_PNG) : responseBytes(RESULT_PNG);
		};
		console.log = capture;
		console.error = capture;
		console.warn = capture;
		const generated = await generate.execute("call-generate", { prompt: "Synthetic tool generation", model: "nano-banana-2", output_path: generatedPath }, undefined);
		assert.notEqual(generated.isError, true);
		assert.match(generated.content[0].text, /Image saved to/);
		assert.ok(generated.content[0].text.includes(generatedPath));
		assert.ok(!generated.content[0].text.includes(API_KEY));
		assert.deepEqual(generated.details.paths, [generatedPath]);
		assert.deepEqual(readFileSync(generatedPath), RESULT_PNG);

		const edited = await edit.execute("call-edit", { prompt: "Synthetic tool edit", model: "nano-banana-2", source_images: [sourcePath], output_path: editedPath }, undefined);
		assert.notEqual(edited.isError, true);
		assert.ok(edited.content[0].text.includes(editedPath));
		assert.ok(!edited.content[0].text.includes(API_KEY));
		assert.deepEqual(readFileSync(editedPath), SECOND_RESULT_PNG);
		assert.deepEqual(readFileSync(sourcePath), SOURCE_PNG);

		mode = "http500";
		const failed = await generate.execute("call-fail", { prompt: "Synthetic failure", model: "nano-banana-2", output_path: join(directory, "failed.png") }, undefined);
		assert.equal(failed.isError, true);
		assert.match(failed.content[0].text, /500|Internal Server Error/i);
		assert.ok(!failed.content[0].text.includes(API_KEY));
		assert.equal(existsSync(join(directory, "failed.png")), false);

		mode = "success";
		delete process.env.GRSAI_API_KEY;
		const before = requests.length;
		const uncalled = await generate.execute("call-missing", { prompt: "Synthetic missing", model: "nano-banana-2", output_path: join(directory, "missing.png") }, undefined);
		assert.equal(uncalled.isError, true);
		assert.match(uncalled.content[0].text, /GRSAI_API_KEY is not configured/);
		assert.equal(requests.length, before);
		assert.equal(existsSync(join(directory, "missing.png")), false);
		assert.deepEqual(logs, []);
	} finally {
		console.log = originalLog;
		console.error = originalError;
		console.warn = originalWarn;
		globalThis.fetch = previousFetch;
		if (previousKey === undefined) delete process.env.GRSAI_API_KEY;
		else process.env.GRSAI_API_KEY = previousKey;
		if (previousBase === undefined) delete process.env.GRSAI_BASE_URL;
		else process.env.GRSAI_BASE_URL = previousBase;
	}
});

test(
	"isolated launcher mounts GrsAI images only when configured and honors inherited and .env opt-out without printing the key",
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
		writeFileSync(join(assetsDir, "grsai-images.ts"), "export default function () {}\n");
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
			assert.ok(!result.stdout.includes(API_KEY));
			assert.ok(!result.stderr.includes(API_KEY));
			return result.stdout;
		};
		const unconfigured = runLauncher();
		assert.match(unconfigured, /GrsAI images: unconfigured/);
		assert.ok(!unconfigured.includes("grsai-images.ts"));
		assert.ok(unconfigured.includes("Route: pi-agent/synthetic-model"));
		assert.ok(!unconfigured.includes(join(ROOT, ".env")));

		const inherited = runLauncher({ GRSAI_API_KEY: API_KEY });
		assert.match(inherited, /GrsAI images: on/);
		assert.ok(inherited.includes(`--extension ${join(assetsDir, "grsai-images.ts")}`));
		assert.ok(!inherited.includes(API_KEY));

		writeFileSync(envPath, [...syntheticEnv.slice(0, 3), `GRSAI_API_KEY=${API_KEY}`, `GRSAI_BASE_URL=${BASE_URL}`, ""].join("\n"));
		const dotenvConfigured = runLauncher();
		assert.match(dotenvConfigured, /GrsAI images: on/);
		assert.ok(dotenvConfigured.includes(`--extension ${join(assetsDir, "grsai-images.ts")}`));
		assert.ok(!dotenvConfigured.includes(API_KEY));

		const inheritedOff = runLauncher({ GRSAI_API_KEY: API_KEY, PIA_GRSAI_IMAGES: "off" });
		assert.match(inheritedOff, /GrsAI images: off/);
		assert.ok(!inheritedOff.includes("grsai-images.ts"));

		writeFileSync(envPath, [...syntheticEnv.slice(0, 3), `GRSAI_API_KEY=${API_KEY}`, "PIA_GRSAI_IMAGES=off", ""].join("\n"));
		const dotenvOff = runLauncher();
		assert.match(dotenvOff, /GrsAI images: off/);
		assert.ok(!dotenvOff.includes("grsai-images.ts"));
	},
);
