import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import {
	PHOTOCRAFT_VERSION,
	PHOTOCRAFT_CHILD_ENV_KEYS,
	PhotocraftAdapter,
	PhotocraftClient,
	PhotocraftError,
	checkPhotocraftVersion,
	parsePhotocraftVersion,
	resolvePhotocraftExecutable,
} from "../assets/photocraft.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "photocraft-test-"));
const TYPEBOX_STUB = join(FIXTURE, "typebox-stub.mjs");
writeFileSync(TYPEBOX_STUB, "export const Type = new Proxy({}, { get: (_, key) => (...args) => ({ kind: String(key), args }) });\n");
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "typebox") return { url: pathToFileURL(TYPEBOX_STUB).href, shortCircuit: true };
		return nextResolve(specifier, context);
	},
});

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
	let value = index;
	for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
	return value >>> 0;
});

function crc32(buffer) {
	let crc = 0xffffffff;
	for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const name = Buffer.from(type, "ascii");
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
	return Buffer.concat([length, name, data, checksum]);
}

function encodeRgbaPng(width, height, pixels) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 6;
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let row = 0; row < height; row += 1) {
		const offset = row * (width * 4 + 1);
		raw[offset] = 0;
		Buffer.from(pixels).copy(raw, offset + 1, row * width * 4, (row + 1) * width * 4);
	}
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk("IHDR", header),
		pngChunk("IDAT", deflateSync(raw)),
		pngChunk("IEND", Buffer.alloc(0)),
	]);
}

function paeth(left, up, upperLeft) {
	const estimate = left + up - upperLeft;
	const leftDistance = Math.abs(estimate - left);
	const upDistance = Math.abs(estimate - up);
	const cornerDistance = Math.abs(estimate - upperLeft);
	if (leftDistance <= upDistance && leftDistance <= cornerDistance) return left;
	if (upDistance <= cornerDistance) return up;
	return upperLeft;
}

function decodePng(bytes) {
	assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
	let offset = 8;
	let width;
	let height;
	let colorType;
	const data = [];
	while (offset < bytes.length) {
		const length = bytes.readUInt32BE(offset);
		const type = bytes.toString("ascii", offset + 4, offset + 8);
		const payload = bytes.subarray(offset + 8, offset + 8 + length);
		if (type === "IHDR") {
			width = payload.readUInt32BE(0);
			height = payload.readUInt32BE(4);
			assert.equal(payload[8], 8);
			colorType = payload[9];
			assert.ok(colorType === 2 || colorType === 6);
		}
		if (type === "IDAT") data.push(payload);
		offset += length + 12;
	}
	const channels = colorType === 6 ? 4 : 3;
	const stride = width * channels;
	const raw = inflateSync(Buffer.concat(data));
	let previous = Buffer.alloc(stride);
	const rgba = Buffer.alloc(width * height * 4);
	for (let row = 0; row < height; row += 1) {
		const filter = raw[row * (stride + 1)];
		const source = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
		const current = Buffer.alloc(stride);
		for (let index = 0; index < stride; index += 1) {
			const left = index >= channels ? current[index - channels] : 0;
			const up = previous[index];
			const upperLeft = index >= channels ? previous[index - channels] : 0;
			let prediction = 0;
			if (filter === 1) prediction = left;
			else if (filter === 2) prediction = up;
			else if (filter === 3) prediction = Math.floor((left + up) / 2);
			else if (filter === 4) prediction = paeth(left, up, upperLeft);
			current[index] = (source[index] + prediction) & 255;
		}
		for (let column = 0; column < width; column += 1) {
			const target = (row * width + column) * 4;
			rgba[target] = current[column * channels];
			rgba[target + 1] = current[column * channels + 1];
			rgba[target + 2] = current[column * channels + 2];
			rgba[target + 3] = channels === 4 ? current[column * channels + 3] : 255;
		}
		previous = current;
	}
	return { width, height, colorType, pixels: rgba.toString("hex") };
}

const INPUT_PIXELS = [
	255, 0, 0, 255, 0, 200, 80, 255, 0, 0, 255, 255,
	255, 255, 0, 255, 180, 0, 255, 255, 0, 220, 220, 255,
];
const EXPECTED_PIXELS = [
	20, 40, 60, 255, 240, 180, 30, 255, 10, 100, 200, 255,
	200, 20, 90, 255, 90, 200, 40, 255, 250, 250, 245, 255,
];
const INPUT_PNG = encodeRgbaPng(3, 2, INPUT_PIXELS);
const EXPECTED_PNG = encodeRgbaPng(3, 2, EXPECTED_PIXELS);
const EXPECTED_PATH = join(FIXTURE, "expected-artifact.png");
writeFileSync(EXPECTED_PATH, EXPECTED_PNG);
const MOCK_HOME = join(FIXTURE, "mock-home");
mkdirSync(MOCK_HOME);
const MOCK_CONFIG = join(MOCK_HOME, ".photocraft-mock.json");

const MOCK_SOURCE = String.raw`#!/usr/bin/env node
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
let config = {};
try { config = JSON.parse(readFileSync(resolve(process.env.HOME, '.photocraft-mock.json'), 'utf8')); } catch {}
const log = (entry) => { if (config.logPath) appendFileSync(config.logPath, JSON.stringify(entry) + '\n'); };
const version = config.version || '0.24.6';
if (process.argv.includes('--version')) {
	process.stdout.write('photocraft-cli ' + version + ' (mockbuild, 2026-12-10)\n');
	process.exit(0);
}
const args = process.argv.slice(2);
log({ kind: 'spawn', args, envKeys: Object.keys(process.env).sort() });
if (args[0] !== 'mcp' || !args.includes('--headless')) process.exit(2);
const flagValue = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] ?? null : null; };
const readRoot = flagValue('--automation-read-root');
const writeRoot = flagValue('--automation-write-root');
let active = null;
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
	if (!line.trim()) return;
	const message = JSON.parse(line);
	if (message.id === undefined) return;
	if (message.method === 'initialize') {
		reply(message.id, { protocolVersion: '2025-06-18', capabilities: { resources: {}, tools: {} }, serverInfo: { name: 'photocraft', version } });
		return;
	}
	if (message.method === 'tools/list') {
		reply(message.id, { tools: [] });
		return;
	}
	if (message.method !== 'tools/call') {
		process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'method not found' } }) + '\n');
		return;
	}
	const name = message.params?.name;
	const input = message.params?.arguments ?? {};
	log({ kind: 'call', name, args: input });
	const denied = (text) => ({ content: [{ type: 'text', text: JSON.stringify({ error: text }) }], isError: true });
	const ok = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });
	if (name === 'doc_open') {
		if (!readRoot) return reply(message.id, denied('automation filesystem access is not granted: read authority is absent'));
		const root = resolve(readRoot);
		const target = resolve(root, input.path);
		if (!target.startsWith(root + '/')) return reply(message.id, denied('path escapes read root'));
		if (!existsSync(target)) return reply(message.id, denied('file not found: ' + input.path));
		active = { index: 0, path: input.path, bytes: readFileSync(target) };
		return reply(message.id, ok({ index: 0, width: 3, height: 2, layers: 1, name: input.path, warnings: [] }));
	}
	if (name === 'doc_inspect') {
		if (!active) return reply(message.id, denied('no active document'));
		return reply(message.id, ok({ index: active.index, name: active.path, width: 3, height: 2, dirty: false, layers: [{ name: 'Synthetic layer' }] }));
	}
	if (name === 'doc_save') {
		if (!writeRoot) return reply(message.id, denied('automation filesystem access is not granted: write authority is absent'));
		if (!active) return reply(message.id, denied('no active document'));
		const root = resolve(writeRoot);
		const target = resolve(root, input.path);
		if (!target.startsWith(root + '/')) return reply(message.id, denied('path escapes write root'));
		const artifact = config.artifact;
		if (artifact && existsSync(artifact)) copyFileSync(artifact, target);
		else writeFileSync(target, active.bytes);
		return reply(message.id, ok({ path: input.path, bytes: readFileSync(target).length, warnings: [] }));
	}
	if (name === 'doc_close') {
		active = null;
		return reply(message.id, ok({ closed: true }));
	}
	return reply(message.id, denied('tool not available in fixture: ' + name));
});
lines.on('close', () => process.exit(0));
`;
const MOCK = join(FIXTURE, "photocraft-cli-mock");
writeFileSync(MOCK, MOCK_SOURCE);
chmodSync(MOCK, 0o755);

function makeWorkspace(label) {
	return mkdtempSync(join(FIXTURE, `${label}-`));
}

function mockLogPath(label) {
	return join(FIXTURE, `${label}-requests.jsonl`);
}

function readMockLog(path) {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function configureMock({ logPath, version = "0.24.6", artifact = EXPECTED_PATH } = {}) {
	writeFileSync(MOCK_CONFIG, JSON.stringify({ logPath, version, artifact }));
}

function mockEnv(logPath, options = {}) {
	configureMock({ logPath, ...options });
	return {
		...process.env,
		HOME: MOCK_HOME,
		PIA_PHOTOCRAFT_CLI: MOCK,
		PIA_AUTH_TOKEN: "synthetic-parent-token-must-not-reach-child",
		PIA_BRIDGE_AUTH_TOKEN: "synthetic-bridge-token-must-not-reach-child",
		PIA_COMMUNITY_BACKUP_DIR: "/synthetic/parent/state/must-not-reach-child",
		UNRELATED_SENTINEL_SECRET: "synthetic-unrelated-secret-must-not-reach-child",
	};
}

test("executable discovery is explicit or PATH-based and never downloads a missing client", () => {
	assert.throws(
		() => resolvePhotocraftExecutable({ env: { PATH: "/opt/empty:/opt/tools" }, platform: "darwin", exists: () => false }),
		(error) => error instanceof PhotocraftError && error.code === "missing_client" && /Nothing was downloaded/.test(error.message),
	);
	assert.equal(
		resolvePhotocraftExecutable({ env: { PATH: "/opt/empty:/opt/tools", PIA_PHOTOCRAFT_CLI: "/opt/explicit/cli" }, platform: "darwin", exists: (path) => path === "/opt/explicit/cli" }),
		"/opt/explicit/cli",
	);
	assert.throws(
		() => resolvePhotocraftExecutable({ env: { PATH: "/opt/tools", PIA_PHOTOCRAFT_CLI: "/opt/explicit/missing" }, platform: "darwin", exists: (path) => path === "/opt/tools/photocraft-cli" }),
		(error) => error instanceof PhotocraftError && error.code === "missing_client",
	);
	assert.equal(
		resolvePhotocraftExecutable({ env: { PATH: "/opt/empty:/opt/tools" }, platform: "linux", exists: (path) => path === "/opt/tools/photocraft-cli" }),
		"/opt/tools/photocraft-cli",
	);
	assert.equal(
		resolvePhotocraftExecutable({ env: { PATH: "C:\\Tools;C:\\Other" }, platform: "win32", exists: (path) => path === "C:\\Tools\\photocraft-cli.exe" }),
		"C:\\Tools\\photocraft-cli.exe",
	);
	assert.equal(
		resolvePhotocraftExecutable({
			env: { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
			platform: "win32",
			exists: (path) => path === "C:\\Users\\tester\\AppData\\Local\\Programs\\ArtCraft\\PhotoCraft\\photocraft-cli.exe",
		}),
		"C:\\Users\\tester\\AppData\\Local\\Programs\\ArtCraft\\PhotoCraft\\photocraft-cli.exe",
	);
});

test("only the reviewed client version is accepted and unavailable clients return missing_client", () => {
	assert.equal(PHOTOCRAFT_VERSION, "0.24.6");
	assert.equal(parsePhotocraftVersion("photocraft-cli 0.24.6 (3d66f4ef4, 2026-12-10)\n"), "0.24.6");
	assert.equal(parsePhotocraftVersion("not a version"), null);
	const versionLog = join(FIXTURE, "version-log.jsonl");
	const env = mockEnv(versionLog);
	const checked = checkPhotocraftVersion(MOCK, { env });
	assert.deepEqual(checked, { executable: MOCK, version: "0.24.6" });
	configureMock({ logPath: versionLog, version: "0.25.0" });
	assert.throws(
		() => checkPhotocraftVersion(MOCK, { env }),
		(error) => error instanceof PhotocraftError && error.code === "unsupported_version" && error.message.includes("0.24.6") && error.message.includes("0.25.0"),
	);
	const root = makeWorkspace("missing-client");
	const adapter = new PhotocraftAdapter({ workspaceRoot: root, env: { PATH: join(root, "empty-bin"), HOME: root } });
	assert.throws(
		() => adapter.status(),
		(error) => error instanceof PhotocraftError && error.code === "missing_client",
	);
});

test("mock MCP fixture proves the authorised request sequence and writes the expected image artifact", async () => {
	const root = makeWorkspace("mock-artifact");
	const aliasParent = join(FIXTURE, "mock-artifact-alias");
	symlinkSync(FIXTURE, aliasParent, "dir");
	const workspace = join(aliasParent, basename(root));
	const logPath = mockLogPath("mock-artifact");
	const inputPath = join(root, "input.png");
	writeFileSync(inputPath, INPUT_PNG);
	mkdirSync(join(root, "artifacts"));
	const env = mockEnv(logPath);
	const adapter = new PhotocraftAdapter({ workspaceRoot: workspace, env });
	try {
		const status = adapter.status();
		assert.equal(status.available, true);
		assert.equal(status.version, "0.24.6");
		assert.deepEqual(status.operations, ["inspect", "export"]);
		const exported = await adapter.exportImage({ inputPath: "input.png", outputPath: "artifacts/result.png" });
		assert.equal(exported.input, "input.png");
		assert.equal(exported.output, "artifacts/result.png");
		assert.deepEqual(exported.opened, { index: 0, width: 3, height: 2, layers: 1, name: "input.png", warnings: [] });
		assert.equal(exported.saved.warnings.length, 0);
		const artifact = readFileSync(join(root, "artifacts/result.png"));
		assert.deepEqual(artifact, EXPECTED_PNG);
		assert.equal(decodePng(artifact).pixels, Buffer.from(EXPECTED_PIXELS).toString("hex"));
		assert.deepEqual(readFileSync(inputPath), INPUT_PNG);
		const inspected = await adapter.inspect({ inputPath: "input.png" });
		assert.equal(inspected.input, "input.png");
		assert.equal(inspected.inspection.width, 3);
		assert.equal(inspected.inspection.height, 2);
		const log = readMockLog(logPath);
		const spawns = log.filter((entry) => entry.kind === "spawn");
		assert.equal(spawns.length, 1);
		assert.notEqual(workspace, root);
		assert.deepEqual(spawns[0].args, ["mcp", "--headless", "--automation-read-root", root, "--automation-write-root", root]);
		assert.deepEqual(spawns[0].envKeys.filter((key) => !PHOTOCRAFT_CHILD_ENV_KEYS.includes(key) && key !== "__CF_USER_TEXT_ENCODING"), []);
		for (const forbidden of ["PIA_AUTH_TOKEN", "PIA_BRIDGE_AUTH_TOKEN", "PIA_COMMUNITY_BACKUP_DIR", "UNRELATED_SENTINEL_SECRET", "PIA_PHOTOCRAFT_CLI"]) {
			assert.equal(spawns[0].envKeys.includes(forbidden), false, forbidden);
		}
		assert.deepEqual(
			log.filter((entry) => entry.kind === "call").map((entry) => [entry.name, entry.args]),
			[
				["doc_open", { path: "input.png" }],
				["doc_save", { path: "artifacts/result.png" }],
				["doc_close", {}],
				["doc_open", { path: "input.png" }],
				["doc_inspect", {}],
				["doc_close", {}],
			],
		);
	} finally {
		await adapter.close();
	}
});

test("paths, formats and cancellation are validated before any client spawn or overwrite", async () => {
	const root = makeWorkspace("mock-validation");
	const outside = makeWorkspace("outside");
	const logPath = mockLogPath("mock-validation");
	writeFileSync(join(root, "input.png"), INPUT_PNG);
	writeFileSync(join(root, "occupied.png"), "KEEP_EXISTING_ARTIFACT");
	writeFileSync(join(outside, "secret.png"), INPUT_PNG);
	symlinkSync(join(outside, "secret.png"), join(root, "linked.png"));
	const adapter = new PhotocraftAdapter({ workspaceRoot: root, env: mockEnv(logPath) });
	const expectInvalid = async (operation, code) => {
		await assert.rejects(operation, (error) => error instanceof PhotocraftError && error.code === code);
	};
	try {
		await expectInvalid(() => adapter.exportImage({ inputPath: "occupied.png", outputPath: "occupied.png" }), "output_exists");
		await expectInvalid(() => adapter.exportImage({ inputPath: "../outside/secret.png", outputPath: "fresh.png" }), "invalid_path");
		await expectInvalid(() => adapter.exportImage({ inputPath: join(outside, "secret.png"), outputPath: "fresh.png" }), "invalid_path");
		await expectInvalid(() => adapter.exportImage({ inputPath: "linked.png", outputPath: "fresh.png" }), "invalid_path");
		await expectInvalid(() => adapter.exportImage({ inputPath: "input.png", outputPath: "../escape.png" }), "invalid_path");
		await expectInvalid(() => adapter.exportImage({ inputPath: "input.png", outputPath: join(outside, "escape.png") }), "invalid_path");
		await expectInvalid(() => adapter.exportImage({ inputPath: "input.png", outputPath: "payload.exe" }), "unsupported_format");
		const controller = new AbortController();
		controller.abort();
		await expectInvalid(() => adapter.exportImage({ inputPath: "input.png", outputPath: "fresh.png", signal: controller.signal }), "cancelled");
		assert.deepEqual(readMockLog(logPath), []);
		assert.equal(readFileSync(join(root, "occupied.png"), "utf8"), "KEEP_EXISTING_ARTIFACT");
		assert.equal(existsSync(join(root, "fresh.png")), false);
		assert.equal(existsSync(join(outside, "escape.png")), false);
	} finally {
		await adapter.close();
	}
});

test("MCP denial maps to permission_denied and arbitrary engine commands are never dispatched", async () => {
	const root = makeWorkspace("mock-denied");
	writeFileSync(join(root, "input.png"), INPUT_PNG);
	const logPath = mockLogPath("mock-denied");
	const env = mockEnv(logPath);
	const noAuthority = new PhotocraftClient({ executable: MOCK, readRoot: null, writeRoot: null, cwd: root, env });
	try {
		const initialized = await noAuthority.start();
		assert.equal(initialized.serverInfo.name, "photocraft");
		await assert.rejects(
			noAuthority.callTool("doc_open", { path: "input.png" }),
			(error) => error instanceof PhotocraftError && error.code === "permission_denied" && /read authority is absent/.test(error.message),
		);
		await assert.rejects(
			noAuthority.callTool("command_run", { id: "anything" }),
			(error) => error instanceof PhotocraftError && error.code === "unsupported_tool",
		);
	} finally {
		await noAuthority.close();
	}
	const readOnly = new PhotocraftClient({ executable: MOCK, readRoot: root, writeRoot: null, cwd: root, env });
	try {
		await readOnly.start();
		assert.equal((await readOnly.callTool("doc_open", { path: "input.png" })).index, 0);
		await assert.rejects(
			readOnly.callTool("doc_save", { path: "denied.png" }),
			(error) => error instanceof PhotocraftError && error.code === "permission_denied" && /write authority is absent/.test(error.message),
		);
		assert.equal(existsSync(join(root, "denied.png")), false);
	} finally {
		await readOnly.close();
	}
	const log = readMockLog(logPath);
	assert.equal(log.some((entry) => entry.name === "command_run"), false);
	const spawns = log.filter((entry) => entry.kind === "spawn");
	assert.deepEqual(spawns[0].args, ["mcp", "--headless"]);
	assert.deepEqual(spawns[1].args, ["mcp", "--headless", "--automation-read-root", root]);
});

test("pi registration returns missing_client without spawning and wires status, export and inspect through the headless adapter", async () => {
	const { default: register } = await import("../assets/photocraft.ts");
	const tools = new Map();
	register({
		registerTool(definition) {
			tools.set(definition.name, definition);
		},
	});
	assert.deepEqual([...tools.keys()], ["photocraft_status", "photocraft_inspect", "photocraft_export"]);
	const keys = ["PIA_PHOTOCRAFT_CLI", "PATH", "HOME"];
	const previous = new Map(keys.map((key) => [key, process.env[key]]));
	try {
		delete process.env.PIA_PHOTOCRAFT_CLI;
		process.env.HOME = MOCK_HOME;
		const empty = makeWorkspace("extension-missing");
		process.env.PATH = join(empty, "empty-bin");
		const missing = await tools.get("photocraft_status").execute("tool-status-missing", {}, undefined, undefined, { cwd: empty });
		assert.equal(missing.isError, true);
		assert.equal(missing.details.code, "missing_client");
		assert.deepEqual(readMockLog(mockLogPath("extension-missing")), []);
		process.env.PATH = previous.get("PATH");

		const root = makeWorkspace("extension-ready");
		writeFileSync(join(root, "input.png"), INPUT_PNG);
		const logPath = mockLogPath("extension-ready");
		process.env.PIA_PHOTOCRAFT_CLI = MOCK;
		configureMock({ logPath });
		const context = { cwd: root };
		const status = await tools.get("photocraft_status").execute("tool-status", {}, undefined, undefined, context);
		assert.equal(status.isError, undefined);
		assert.equal(status.details.version, "0.24.6");
		assert.equal(status.details.executable, MOCK);
		const exported = await tools.get("photocraft_export").execute("tool-export", { input_path: "input.png", output_path: "tool-export.png" }, undefined, undefined, context);
		assert.equal(exported.isError, undefined);
		assert.equal(exported.details.output, "tool-export.png");
		assert.deepEqual(readFileSync(join(root, "tool-export.png")), EXPECTED_PNG);
		const inspected = await tools.get("photocraft_inspect").execute("tool-inspect", { input_path: "input.png" }, undefined, undefined, context);
		assert.equal(inspected.isError, undefined);
		assert.equal(inspected.details.inspection.width, 3);
		assert.equal(inspected.details.inspection.layers[0].name, "Synthetic layer");
		const calls = readMockLog(logPath).filter((entry) => entry.kind === "call");
		assert.deepEqual(calls.map((entry) => entry.name), ["doc_open", "doc_save", "doc_close", "doc_open", "doc_inspect", "doc_close"]);
		const rejected = await tools.get("photocraft_export").execute("tool-export-existing", { input_path: "input.png", output_path: "tool-export.png" }, undefined, undefined, context);
		assert.equal(rejected.isError, true);
		assert.equal(rejected.details.code, "output_exists");
		assert.equal(readMockLog(logPath).filter((entry) => entry.kind === "call").length, calls.length);
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});

let installedCli;
try {
	installedCli = resolvePhotocraftExecutable({ env: process.env });
} catch {
	installedCli = undefined;
}

test("installed photocraft-cli exports pixels through real MCP and rejects unprivileged access", { skip: installedCli ? false : "photocraft-cli not available on PATH or through PIA_PHOTOCRAFT_CLI" }, async () => {
	const root = makeWorkspace("installed-real");
	const home = join(FIXTURE, "installed-home");
	mkdirSync(home);
	writeFileSync(join(root, "input.png"), INPUT_PNG);
	const env = { ...process.env, HOME: home, PIA_PHOTOCRAFT_CLI: installedCli };
	const adapter = new PhotocraftAdapter({ workspaceRoot: root, env });
	let deniedClient;
	try {
		const status = adapter.status();
		assert.equal(status.available, true);
		assert.equal(status.version, "0.24.6");
		deniedClient = new PhotocraftClient({ executable: installedCli, readRoot: null, writeRoot: null, cwd: root, env });
		const initialized = await deniedClient.start();
		assert.equal(initialized.serverInfo.name, "photocraft");
		await assert.rejects(
			deniedClient.callTool("doc_open", { path: "input.png" }),
			(error) => error instanceof PhotocraftError && error.code === "permission_denied" && /read authority is absent/.test(error.message),
		);
		await deniedClient.close();
		deniedClient = undefined;
		const exported = await adapter.exportImage({ inputPath: "input.png", outputPath: "exported.png" });
		assert.equal(exported.input, "input.png");
		assert.equal(exported.output, "exported.png");
		assert.equal(exported.opened.width, 3);
		assert.equal(exported.opened.height, 2);
		assert.equal(exported.opened.name, "input.png");
		assert.equal(exported.opened.layers, 1);
		assert.deepEqual(exported.saved, { path: "exported.png", warnings: [] });
		const artifact = readFileSync(join(root, "exported.png"));
		const decoded = decodePng(artifact);
		assert.equal(decoded.width, 3);
		assert.equal(decoded.height, 2);
		assert.equal(decoded.pixels, Buffer.from(INPUT_PIXELS).toString("hex"));
		assert.deepEqual(readFileSync(join(root, "input.png")), INPUT_PNG);
	} finally {
		await deniedClient?.close();
		await adapter.close();
	}
});
