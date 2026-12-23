import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	BLENDER_MIN_VERSION,
	BlenderAdapter,
	BlenderError,
	inspectSavedBlend,
	isBlenderVersionSupported,
	parseBlenderVersion,
	readBlenderVersion,
	resolveBlenderExecutable,
} from "../assets/blender.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "blender-test-"));
const MOCK_BLEND = "MOCK-BLENDER-PROTOCOL-ARTIFACT\n";
const TYPEBOX_STUB = join(FIXTURE, "typebox-stub.mjs");
writeFileSync(
	TYPEBOX_STUB,
	[
		"export const Type = {",
		...["Type.String", "Type.Optional", "Type.Array", "Type.Number", "Type.Union", "Type.Literal", "Type.Object"].map((entry) => `  ${entry.slice(5)}: (...args) => ({ kind: "${entry.slice(5)}", args }),`),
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

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) return;
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function writeFakeBlender(name) {
	const path = join(FIXTURE, name);
	const source = [
		"#!/usr/bin/env node",
		'if (process.argv.includes("--version")) {',
		'  process.stdout.write(process.env.PIA_FAKE_BLENDER_VERSION || "Blender 4.5.4 LTS\\nbuild synthetic\\n");',
		"  process.exit(0);",
		"}",
		'if (process.env.PIA_FAKE_BLENDER_DISCONNECT === "1") process.exit(7);',
		'if (process.env.PIA_FAKE_BLENDER_HANG === "1") setInterval(() => {}, 1000);',
		"else {",
		'  const readline = require("node:readline");',
		'  const fs = require("node:fs");',
		"  const objects = [];",
		'  const rl = readline.createInterface({ input: process.stdin });',
		'  rl.on("line", (line) => {',
		"    const request = JSON.parse(line);",
		"    const params = request.params || {};",
		"    let result;",
		'    if (request.action === "ping") result = { ready: true, version: "4.5.4", scene: "Scene" };',
		'    else if (request.action === "inspect_scene") result = { scene: "Scene", objects };',
		'    else if (request.action === "create_primitive") {',
		"      const object = { name: params.name, type: 'MESH', primitive: params.primitive, location: params.location, scale: params.scale || [1, 1, 1] };",
		"      objects.push(object);",
		"      result = { object };",
		'    } else if (request.action === "save_scene") {',
		'      fs.writeFileSync(params.filepath, "MOCK-BLENDER-PROTOCOL-ARTIFACT\\n");',
		"      result = { filepath: params.filepath, bytes: Buffer.byteLength('MOCK-BLENDER-PROTOCOL-ARTIFACT\\n') };",
		'    } else { process.stdout.write("PIA_BRIDGE_RESPONSE " + JSON.stringify({ id: request.id, ok: false, error: { code: "unknown_action", message: "unknown" } }) + "\\n"); return; }',
		'    process.stdout.write("PIA_BRIDGE_RESPONSE " + JSON.stringify({ id: request.id, ok: true, result }) + "\\n");',
		"  });",
		"}",
		"",
	].join("\n");
	writeFileSync(path, source);
	chmodSync(path, 0o700);
	return path;
}

const fakeBlender = writeFakeBlender("fake-blender.cjs");

let installed = null;
try {
	const executable = resolveBlenderExecutable({ env: {} });
	const version = readBlenderVersion(executable);
	if (isBlenderVersionSupported(version)) installed = { executable, version };
} catch {
	installed = null;
}

test("version parsing and the supported floor are explicit", () => {
	assert.equal(BLENDER_MIN_VERSION, "4.2.0");
	assert.equal(parseBlenderVersion("Blender 4.5.4 LTS\nbuild synthetic"), "4.5.4");
	assert.equal(parseBlenderVersion("not a blender banner"), null);
	assert.equal(isBlenderVersionSupported("4.2.0"), true);
	assert.equal(isBlenderVersionSupported("4.5.4"), true);
	assert.equal(isBlenderVersionSupported("4.1.9"), false);
	assert.equal(isBlenderVersionSupported("5.0.0"), true);
});

test("missing application and bad configured path fail before any bridge starts", async () => {
	const absent = join(FIXTURE, "absent-blender");
	assert.throws(
		() => resolveBlenderExecutable({ env: { PIA_BLENDER_PATH: absent }, platform: "darwin" }),
		(error) => error instanceof BlenderError && error.code === "missing_app",
	);
	const adapter = new BlenderAdapter({ executable: absent, workspaceRoot: FIXTURE });
	await assert.rejects(adapter.status(), (error) => error instanceof BlenderError && error.code === "missing_app");
	await adapter.close();
});

test("unsupported Blender versions are rejected before spawning a bridge", async () => {
	const previous = process.env.PIA_FAKE_BLENDER_VERSION;
	process.env.PIA_FAKE_BLENDER_VERSION = "Blender 4.1.1\n";
	try {
		const adapter = new BlenderAdapter({ executable: fakeBlender, workspaceRoot: FIXTURE });
		await assert.rejects(adapter.status(), (error) => error instanceof BlenderError && error.code === "unsupported_version");
		await adapter.close();
	} finally {
		if (previous === undefined) delete process.env.PIA_FAKE_BLENDER_VERSION;
		else process.env.PIA_FAKE_BLENDER_VERSION = previous;
	}
});

test("disconnected bridge never reports success", async () => {
	const previous = process.env.PIA_FAKE_BLENDER_DISCONNECT;
	process.env.PIA_FAKE_BLENDER_DISCONNECT = "1";
	try {
		const adapter = new BlenderAdapter({ executable: fakeBlender, workspaceRoot: FIXTURE, timeoutMs: 1000 });
		await assert.rejects(adapter.sceneInfo(), (error) => error instanceof BlenderError && error.code === "bridge_disconnected");
		await adapter.close();
	} finally {
		if (previous === undefined) delete process.env.PIA_FAKE_BLENDER_DISCONNECT;
		else process.env.PIA_FAKE_BLENDER_DISCONNECT = previous;
	}
});

test("a stalled mock bridge times out and is terminated without false success", async () => {
	const previous = process.env.PIA_FAKE_BLENDER_HANG;
	process.env.PIA_FAKE_BLENDER_HANG = "1";
	try {
		const adapter = new BlenderAdapter({ executable: fakeBlender, workspaceRoot: FIXTURE, timeoutMs: 180 });
		const started = Date.now();
		await assert.rejects(adapter.status(), (error) => error instanceof BlenderError && error.code === "bridge_timeout");
		assert.ok(Date.now() - started < 3000);
		await adapter.close();
	} finally {
		if (previous === undefined) delete process.env.PIA_FAKE_BLENDER_HANG;
		else process.env.PIA_FAKE_BLENDER_HANG = previous;
	}
});

test("mock bridge protocol exercises create, inspect and confined artifact publication", async () => {
	const workspace = mkdtempSync(join(FIXTURE, "mock-workspace-"));
	const adapter = new BlenderAdapter({ executable: fakeBlender, workspaceRoot: workspace, timeoutMs: 5000 });
	try {
		const status = await adapter.status();
		assert.equal(status.state, "ready");
		assert.equal(status.version, "4.5.4");
		assert.deepEqual((await adapter.sceneInfo()).objects, []);
		const created = await adapter.createPrimitive({ primitive: "CUBE", name: "Protocol_Cube", location: [1.25, -2, 3.5] });
		assert.equal(created.object.name, "Protocol_Cube");
		assert.equal(created.object.primitive, "CUBE");
		const inspected = await adapter.sceneInfo();
		assert.deepEqual(inspected.objects.map((object) => object.name), ["Protocol_Cube"]);
		assert.deepEqual(inspected.objects[0].location, [1.25, -2, 3.5]);
		const saved = await adapter.saveScene({ outputPath: "protocol.blend" });
		assert.equal(saved.path, join(workspace, "protocol.blend"));
		assert.equal(readFileSync(saved.path, "utf8"), MOCK_BLEND);
		assert.equal(saved.bytes, Buffer.byteLength(MOCK_BLEND));
		const original = "existing-bytes";
		writeFileSync(join(workspace, "existing.blend"), original);
		await assert.rejects(adapter.saveScene({ outputPath: "existing.blend" }), (error) => error instanceof BlenderError && error.code === "output_exists");
		mkdirSync(join(workspace, "real-output"));
		symlinkSync(join(workspace, "real-output"), join(workspace, "linked-output"), process.platform === "win32" ? "junction" : "dir");
		await assert.rejects(adapter.saveScene({ outputPath: "linked-output/scene.blend" }), (error) => error instanceof BlenderError && error.code === "invalid_output");
		assert.equal(existsSync(join(workspace, "real-output", "scene.blend")), false);
		for (const outputPath of ["../escape.blend", "/tmp/escape.blend", "scene.txt", "missing/scene.blend"]) {
			await assert.rejects(adapter.saveScene({ outputPath }), (error) => error instanceof BlenderError && error.code === "invalid_output", outputPath);
		}
		assert.equal(readFileSync(join(workspace, "existing.blend"), "utf8"), original);
	} finally {
		await adapter.close();
	}
});

test("input validation rejects unsupported primitives, names and transforms before dispatch", async () => {
	const adapter = new BlenderAdapter({ executable: fakeBlender, workspaceRoot: FIXTURE });
	const valid = { primitive: "CUBE", name: "Valid_Cube", location: [0, 0, 0] };
	const invalidCases = [
		{ ...valid, primitive: "TEAPOT" },
		{ ...valid, name: "" },
		{ ...valid, name: "name\nwith-control" },
		{ ...valid, location: [0, 0] },
		{ ...valid, location: [0, Number.NaN, 0] },
		{ ...valid, location: [0, 0, 100001] },
		{ ...valid, scale: [0, 1, 1] },
	];
	for (const input of invalidCases) {
		await assert.rejects(adapter.createPrimitive(input), (error) => error instanceof BlenderError && error.code === "invalid_input");
	}
	await adapter.close();
});

test("Blender Python worker independently rejects actions, primitives, names and bounds", (context) => {
	const script = [
		"import importlib.util, json, sys, types",
		"sys.dont_write_bytecode = True",
		'bpy = types.ModuleType("bpy")',
		"bpy.app = types.SimpleNamespace(version=(4, 5, 4))",
		'bpy.context = types.SimpleNamespace(scene=types.SimpleNamespace(name="Synthetic"))',
		'bpy.data = types.SimpleNamespace(filepath="", objects={})',
		'sys.modules["bpy"] = bpy',
		'spec = importlib.util.spec_from_file_location("pia_bridge", sys.argv[1])',
		"bridge = importlib.util.module_from_spec(spec)",
		"spec.loader.exec_module(bridge)",
		"cases = [",
		' ("execute_python", {}, "unknown_action"),',
		' ("create_primitive", {"primitive": "TORUS", "name": "Valid"}, "invalid_input"),',
		' ("create_primitive", {"primitive": "CUBE", "name": "../escape"}, "invalid_input"),',
		' ("create_primitive", {"primitive": "CUBE", "name": "Valid", "location": [float("nan"), 0, 0]}, "invalid_input"),',
		' ("create_primitive", {"primitive": "CUBE", "name": "Valid", "scale": [0, 1, 1]}, "invalid_input"),',
		' ("save_scene", {"filepath": "relative.blend"}, "invalid_output"),',
		"]",
		"results = []",
		"for action, params, expected in cases:",
		" try:",
		"  bridge.dispatch(action, params)",
		'  results.append({"expected": expected, "accepted": True})',
		" except bridge.ActionError as error:",
		'  results.append({"expected": expected, "code": error.code})',
		"print(json.dumps(results))",
	].join("\n");
	const result = spawnSync("python3", ["-c", script, join(ROOT, "assets", "blender-bridge.py")], { encoding: "utf8" });
	if (result.error?.code === "ENOENT") {
		context.skip("python3 unavailable for independent worker boundary check");
		return;
	}
	assert.equal(result.status, 0, result.stderr);
	const results = JSON.parse(result.stdout);
	assert.equal(results.length, 6);
	for (const entry of results) assert.equal(entry.code, entry.expected);
});

test(
	"installed Blender creates a disposable scene artifact and an independent Blender process verifies the persisted object",
	{ skip: installed ? false : "Blender >= 4.2 is not installed on this host; installed-app slice remains unverified" },
	async () => {
		const workspace = mkdtempSync(join(FIXTURE, "installed-workspace-"));
		const adapter = new BlenderAdapter({ executable: installed.executable, workspaceRoot: workspace, timeoutMs: 60000 });
		let saved;
		try {
			const status = await adapter.status();
			assert.equal(status.state, "ready");
			assert.equal(status.version, installed.version);
			assert.deepEqual((await adapter.sceneInfo()).objects, []);
			const created = await adapter.createPrimitive({ primitive: "CUBE", name: "PIA_Disposable_Cube", location: [1.25, -2, 3.5], scale: [1, 2, 3] });
			assert.equal(created.object.name, "PIA_Disposable_Cube");
			assert.equal(created.object.primitive, "CUBE");
			assert.equal(created.object.type, "MESH");
			const changed = await adapter.sceneInfo();
			assert.equal(changed.objects.length, 1);
			assert.equal(changed.objects[0].name, "PIA_Disposable_Cube");
			assert.deepEqual(changed.objects[0].location, [1.25, -2, 3.5]);
			assert.deepEqual(changed.objects[0].scale, [1, 2, 3]);
			saved = await adapter.saveScene({ outputPath: "disposable-scene.blend" });
			assert.equal(saved.path, join(workspace, "disposable-scene.blend"));
			assert.ok(statSync(saved.path).size > 10000);
		} finally {
			await adapter.close();
		}
		const verified = await inspectSavedBlend({ executable: installed.executable, filePath: saved.path, timeoutMs: 60000 });
		assert.equal(verified.version, installed.version);
		assert.equal(verified.objects.length, 1);
		const cube = verified.objects[0];
		assert.equal(cube.name, "PIA_Disposable_Cube");
		assert.equal(cube.type, "MESH");
		assert.deepEqual(cube.location, [1.25, -2, 3.5]);
		assert.deepEqual(cube.scale, [1, 2, 3]);
	},
);

test("pi extension registers Blender tools and exposes missing-app and executed-tool states", async () => {
	const previous = process.env.PIA_BLENDER_PATH;
	try {
		process.env.PIA_BLENDER_PATH = fakeBlender;
		const extension = (await import(pathToFileURL(join(ROOT, "assets", "blender.ts")).href)).default;
		const tools = new Map();
		const handlers = new Map();
		extension({
			registerTool(tool) {
				tools.set(tool.name, tool);
			},
			on(name, handler) {
				handlers.set(name, handler);
			},
		});
		assert.deepEqual([...tools.keys()].sort(), ["blender_create_primitive", "blender_save_scene", "blender_scene_info", "blender_status"]);
		const status = await tools.get("blender_status").execute("call-1", {}, undefined);
		assert.notEqual(status.isError, true);
		assert.equal(status.details.state, "ready");
		const created = await tools.get("blender_create_primitive").execute("call-2", { primitive: "CUBE", name: "Extension_Cube", location: [0, 0, 0] });
		assert.notEqual(created.isError, true);
		assert.equal(created.details.object.name, "Extension_Cube");
		const inspected = await tools.get("blender_scene_info").execute("call-3", {}, undefined);
		assert.match(inspected.content[0].text, /Extension_Cube/);
		await handlers.get("session_shutdown")?.({}, {});
		process.env.PIA_BLENDER_PATH = join(FIXTURE, "missing-for-extension");
		const missingTools = new Map();
		extension({
			registerTool(tool) {
				missingTools.set(tool.name, tool);
			},
			on() {},
		});
		const missing = await missingTools.get("blender_status").execute("call-4", {}, undefined);
		assert.equal(missing.isError, true);
		assert.equal(missing.details.code, "missing_app");
		assert.match(missing.content[0].text, /Blender/i);
		await handlers.get("session_shutdown")?.({}, {});
	} finally {
		if (previous === undefined) delete process.env.PIA_BLENDER_PATH;
		else process.env.PIA_BLENDER_PATH = previous;
	}
});
