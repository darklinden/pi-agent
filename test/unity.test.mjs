import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, relative } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	BRIDGE_SOURCE,
	UNITY_TESTED_VERSION,
	UnityError,
	createUnityPrimitive,
	inspectUnityScene,
	isUnityVersionSupported,
	readUnityVersion,
	resolveUnityEditor,
	runUnityAction,
	unityProjectStatus,
	validateUnityProject,
} from "../assets/unity.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "unity-test-"));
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

const fakeUnity = join(FIXTURE, "fake-unity.cjs");
writeFileSync(
	fakeUnity,
	[
		"#!/usr/bin/env node",
		'if (process.argv.includes("-version")) {',
		'  process.stdout.write(process.env.PIA_FAKE_UNITY_VERSION || "2021.3.40f1\\n");',
		"  process.exit(0);",
		"}",
		'const fs = require("node:fs");',
		"const args = process.argv.slice(2);",
		"if (process.env.PIA_FAKE_UNITY_LOG) fs.appendFileSync(process.env.PIA_FAKE_UNITY_LOG, JSON.stringify(args) + '\\n');",
		'if (process.env.PIA_FAKE_UNITY_CRASH === "1") process.exit(3);',
		'if (process.env.PIA_FAKE_UNITY_HANG === "1") { setInterval(() => {}, 1000); }',
		"else {",
		"  const value = (flag) => args[args.indexOf(flag) + 1];",
		"  const request = JSON.parse(fs.readFileSync(value('-piAgentRequest'), 'utf8'));",
		"  let response;",
		'  if (process.env.PIA_FAKE_UNITY_DENY === "1") response = { ok: false, code: "object_exists", message: "synthetic duplicate" };',
		'  else if (process.env.PIA_FAKE_UNITY_MODE === "no-response") process.exit(0);',
		'  else if (request.action === "inspect_scene") response = { ok: true, action: request.action, scene: request.scene, objects: [] };',
		"  else response = { ok: true, action: request.action, scene: request.scene, objectName: request.name, objectType: request.primitive, position: request.position, scale: request.scale };",
		"  fs.writeFileSync(value('-piAgentResponse'), JSON.stringify(response));",
		"  process.exit(0);",
		"}",
		"",
	].join("\n"),
);
chmodSync(fakeUnity, 0o700);

function makeMockProject(parent, name = "Project", { version = "2021.3.40f1", bridge = true, manifest = true } = {}) {
	const directory = join(parent, name);
	for (const path of ["Assets/Editor", "Assets/Scenes", "ProjectSettings", "Packages"]) mkdirSync(join(directory, path), { recursive: true });
	writeFileSync(join(directory, "ProjectSettings", "ProjectVersion.txt"), `m_EditorVersion: ${version}\n`);
	if (manifest) writeFileSync(join(directory, "Packages", "manifest.json"), "{}\n");
	if (bridge) writeFileSync(join(directory, "Assets", "Editor", "PiAgentUnityBridge.cs"), "mock editor bridge\n");
	writeFileSync(join(directory, "Assets", "Scenes", "Fixture.unity"), "mock scene\n");
	return directory;
}

async function withEnvironment(values, callback) {
	const previous = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
	try {
		for (const [key, value] of Object.entries(values)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		return await callback();
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function assertActionRejects(operation, code) {
	return assert.rejects(async () => await operation(), (error) => error instanceof UnityError && error.code === code);
}

let installed = null;
try {
	const editor = resolveUnityEditor({ env: {} });
	const version = readUnityVersion(editor);
	if (isUnityVersionSupported(version)) installed = { editor, version };
} catch {
	installed = null;
}

test("reviewed Unity version and missing-editor behavior are explicit", async () => {
	assert.equal(UNITY_TESTED_VERSION, "2021.3.40f1");
	assert.equal(isUnityVersionSupported("2021.3.40f1"), true);
	assert.equal(isUnityVersionSupported("2021.3.45f1"), true);
	assert.equal(isUnityVersionSupported("2022.3.1f1"), false);
	assert.equal(isUnityVersionSupported("not-a-version"), false);
	const hubEditor = resolveUnityEditor({
		env: {},
		platform: "darwin",
		list: () => ["2022.3.1f1", "2021.3.40f1"],
		exists: (path) => path.includes("/Applications/Unity/Hub/Editor/"),
	});
	assert.match(hubEditor, /\/2021\.3\.40f1\/Unity\.app\/Contents\/MacOS\/Unity$/);
	const missing = join(FIXTURE, "absent-editor");
	assert.throws(
		() => resolveUnityEditor({ env: { PIA_UNITY_EDITOR: missing }, platform: "darwin" }),
		(error) => error instanceof UnityError && error.code === "missing_editor",
	);
	await assertActionRejects(() => unityProjectStatus({ env: { PIA_UNITY_EDITOR: missing, PATH: "" }, platform: "darwin", workspaceRoot: FIXTURE, projectPath: "." }), "missing_editor");
});

test("mock Unity CLI protocol validates project, invokes only batch bridge and cleans transient files", async () => {
	const workspace = mkdtempSync(join(FIXTURE, "mock-workspace-"));
	const project = makeMockProject(workspace);
	const log = join(FIXTURE, "mock-unity-args.log");
	await withEnvironment({ PIA_UNITY_EDITOR: fakeUnity, PIA_FAKE_UNITY_LOG: log, PIA_FAKE_UNITY_VERSION: undefined, PIA_FAKE_UNITY_CRASH: undefined, PIA_FAKE_UNITY_HANG: undefined, PIA_FAKE_UNITY_DENY: undefined, PIA_FAKE_UNITY_MODE: undefined }, async () => {
		const status = unityProjectStatus({ workspaceRoot: workspace, projectPath: "Project" });
		assert.equal(status.state, "ready");
		assert.equal(status.editorVersion, "2021.3.40f1");
		assert.equal(status.projectPath, realpathSync(project));
		assert.equal(existsSync(log), false);
		const inspected = await inspectUnityScene({ workspaceRoot: workspace, projectPath: "Project", scenePath: "Assets/Scenes/Fixture.unity" });
		assert.equal(inspected.ok, true);
		assert.equal(inspected.action, "inspect_scene");
		assert.deepEqual(inspected.objects, []);
		const created = await createUnityPrimitive({ workspaceRoot: workspace, projectPath: "Project", scenePath: "Assets/Scenes/Fixture.unity", primitive: "CUBE", name: "Mock_Cube", position: [1, 2, 3], scale: [1, 2, 3] });
		assert.equal(created.ok, true);
		assert.equal(created.objectName, "Mock_Cube");
		assert.equal(created.objectType, "CUBE");
		assert.deepEqual(created.position, [1, 2, 3]);
		const invocations = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
		assert.equal(invocations.length, 2);
		for (const args of invocations) {
			for (const flag of ["-batchmode", "-quit", "-nographics"]) assert.ok(args.includes(flag), flag);
			assert.equal(args[args.indexOf("-projectPath") + 1], realpathSync(project));
			assert.equal(args[args.indexOf("-executeMethod") + 1], "PiAgent.UnityBridge.Run");
			assert.ok(args[args.indexOf("-piAgentRequest") + 1].startsWith(join(workspace, "tmp", "pi-agent-unity")));
			assert.ok(args[args.indexOf("-piAgentResponse") + 1].startsWith(join(workspace, "tmp", "pi-agent-unity")));
			assert.ok(args[args.indexOf("-logFile") + 1].startsWith(join(workspace, "tmp", "pi-agent-unity")));
		}
		assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
	});
});

test("invalid actions, scenes, names and transforms are rejected before launching the Editor", async () => {
	const workspace = mkdtempSync(join(FIXTURE, "validation-workspace-"));
	makeMockProject(workspace);
	const marker = join(FIXTURE, "validation-launches.log");
	await withEnvironment({ PIA_UNITY_EDITOR: fakeUnity, PIA_FAKE_UNITY_LOG: marker, PIA_FAKE_UNITY_VERSION: undefined }, async () => {
		const base = { workspaceRoot: workspace, projectPath: "Project" };
		await assertActionRejects(() => runUnityAction({ ...base, action: "execute_script" }), "invalid_action");
		for (const scenePath of ["../ProjectSettings/ProjectVersion.txt", "Assets/../ProjectSettings/x.unity", "/tmp/x.unity", "Assets/Scenes/Missing.unity", "Packages/manifest.json", "Assets/Scenes/../Scenes/Fixture.unity"]) {
			await assertActionRejects(() => inspectUnityScene({ ...base, scenePath }), "invalid_scene");
		}
		const validCreate = { ...base, scenePath: "Assets/Scenes/Fixture.unity", primitive: "CUBE", name: "Valid_Name", position: [0, 0, 0] };
		for (const input of [
			{ ...validCreate, primitive: "TEAPOT" },
			{ ...validCreate, name: "" },
			{ ...validCreate, name: "bad\nname" },
			{ ...validCreate, position: [0, 0] },
			{ ...validCreate, position: [0, Number.NaN, 0] },
			{ ...validCreate, position: [0, 0, 10001] },
			{ ...validCreate, scale: [0, 1, 1] },
		]) {
			await assertActionRejects(() => createUnityPrimitive(input), "invalid_input");
		}
		await assertActionRejects(() => createUnityPrimitive({ ...validCreate, scenePath: "Packages/manifest.json" }), "invalid_scene");
		assert.equal(existsSync(marker), false);
	});
});

test("invalid projects, bridge absence, version mismatch and unsupported editors never launch batchmode", async () => {
	const workspace = mkdtempSync(join(FIXTURE, "project-errors-"));
	mkdirSync(join(workspace, "Empty"), { recursive: true });
	makeMockProject(workspace, "Mismatch", { version: "2022.3.12f1" });
	makeMockProject(workspace, "NoBridge", { bridge: false });
	makeMockProject(workspace, "NoManifest", { manifest: false });
	makeMockProject(workspace, "Valid");
	const outsideProject = makeMockProject(FIXTURE, "outside-project");
	symlinkSync(outsideProject, join(workspace, "Linked"), process.platform === "win32" ? "junction" : "dir");
	const marker = join(FIXTURE, "project-errors-launches.log");
	await withEnvironment({ PIA_UNITY_EDITOR: fakeUnity, PIA_FAKE_UNITY_LOG: marker, PIA_FAKE_UNITY_VERSION: undefined }, async () => {
		await assertActionRejects(() => unityProjectStatus({ workspaceRoot: workspace, projectPath: "Empty" }), "invalid_project");
		await assertActionRejects(() => runUnityAction({ workspaceRoot: workspace, projectPath: "NoManifest", action: "inspect_scene", params: { scene_path: "Assets/Scenes/Fixture.unity" } }), "invalid_project");
		await assertActionRejects(() => inspectUnityScene({ workspaceRoot: workspace, projectPath: "Mismatch", scenePath: "Assets/Scenes/Fixture.unity" }), "project_version_mismatch");
		await assertActionRejects(() => unityProjectStatus({ workspaceRoot: workspace, projectPath: "NoBridge" }), "bridge_missing");
		await assertActionRejects(() => unityProjectStatus({ workspaceRoot: FIXTURE, projectPath: "../Escaped" }), "invalid_project");
		await assertActionRejects(() => unityProjectStatus({ workspaceRoot: workspace, projectPath: "Linked" }), "invalid_project");
		assert.throws(
			() => validateUnityProject({ projectPath: join(workspace, "Empty"), editorVersion: "2021.3.40f1" }),
			(error) => error instanceof UnityError && error.code === "invalid_project",
		);
		assert.equal(existsSync(marker), false);
		process.env.PIA_FAKE_UNITY_VERSION = "2022.3.1f1";
		try {
			await assertActionRejects(() => unityProjectStatus({ workspaceRoot: workspace, projectPath: "Valid" }), "unsupported_version");
		} finally {
			delete process.env.PIA_FAKE_UNITY_VERSION;
		}
		assert.equal(existsSync(marker), false);
	});
});

test("Editor crash, missing response, denial and timeout are explicit failures with cleanup", async () => {
	const workspace = mkdtempSync(join(FIXTURE, "editor-errors-"));
	makeMockProject(workspace);
	const base = { workspaceRoot: workspace, projectPath: "Project", action: "inspect_scene", params: { scene_path: "Assets/Scenes/Fixture.unity" } };
	await withEnvironment({ PIA_UNITY_EDITOR: fakeUnity, PIA_FAKE_UNITY_VERSION: undefined, PIA_FAKE_UNITY_LOG: undefined }, async () => {
		process.env.PIA_FAKE_UNITY_CRASH = "1";
		try {
			await assertActionRejects(() => runUnityAction(base), "editor_failed");
			assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
		} finally {
			delete process.env.PIA_FAKE_UNITY_CRASH;
		}
		process.env.PIA_FAKE_UNITY_MODE = "no-response";
		try {
			await assertActionRejects(() => runUnityAction(base), "editor_failed");
			assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
		} finally {
			delete process.env.PIA_FAKE_UNITY_MODE;
		}
		process.env.PIA_FAKE_UNITY_DENY = "1";
		try {
			await assertActionRejects(() => runUnityAction(base), "object_exists");
			assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
		} finally {
			delete process.env.PIA_FAKE_UNITY_DENY;
		}
		process.env.PIA_FAKE_UNITY_HANG = "1";
		try {
			const cancelled = new AbortController();
			cancelled.abort();
			await assertActionRejects(() => runUnityAction({ ...base, signal: cancelled.signal }), "aborted");
			assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
			const inFlight = new AbortController();
			const cancelTimer = setTimeout(() => inFlight.abort(), 80);
			try {
				await assertActionRejects(() => runUnityAction({ ...base, signal: inFlight.signal }), "aborted");
			} finally {
				clearTimeout(cancelTimer);
			}
			assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
			const started = Date.now();
			await assertActionRejects(() => runUnityAction({ ...base, timeoutMs: 240 }), "editor_timeout");
			assert.ok(Date.now() - started < 5000);
			assert.equal(existsSync(join(workspace, "tmp", "pi-agent-unity")), false);
		} finally {
			delete process.env.PIA_FAKE_UNITY_HANG;
		}
	});
});

test("pi extension registers Unity tools and returns structured success and missing-editor failures", async () => {
	const workspace = mkdtempSync(join(FIXTURE, "extension-workspace-"));
	makeMockProject(workspace);
	await withEnvironment({ PIA_UNITY_EDITOR: fakeUnity, PIA_FAKE_UNITY_VERSION: undefined, PIA_FAKE_UNITY_LOG: undefined }, async () => {
		const extension = (await import(pathToFileURL(join(ROOT, "assets", "unity.ts")).href)).default;
		const tools = new Map();
		extension({
			registerTool(tool) {
				tools.set(tool.name, tool);
			},
			on() {},
		});
		assert.deepEqual([...tools.keys()].sort(), ["unity_create_primitive", "unity_project_status", "unity_scene_info"]);
		const projectPath = relative(ROOT, join(workspace, "Project"));
		const status = await tools.get("unity_project_status").execute("call-1", { project_path: projectPath }, undefined);
		assert.notEqual(status.isError, true);
		assert.equal(status.details.state, "ready");
		const inspected = await tools.get("unity_scene_info").execute("call-2", { project_path: projectPath, scene_path: "Assets/Scenes/Fixture.unity" }, undefined);
		assert.notEqual(inspected.isError, true);
		assert.equal(inspected.details.action, "inspect_scene");
		const created = await tools.get("unity_create_primitive").execute("call-3", { project_path: projectPath, scene_path: "Assets/Scenes/Fixture.unity", primitive: "CUBE", name: "Extension_Cube", position: [0, 1, 0] }, undefined);
		assert.notEqual(created.isError, true);
		assert.equal(created.details.objectName, "Extension_Cube");
		assert.match(created.content[0].text, /saved the scene/);
		process.env.PIA_UNITY_EDITOR = join(FIXTURE, "missing-for-extension");
		try {
			const missing = await tools.get("unity_project_status").execute("call-4", { project_path: projectPath }, undefined);
			assert.equal(missing.isError, true);
			assert.equal(missing.details.code, "missing_editor");
			assert.match(missing.content[0].text, /Unity Editor/i);
		} finally {
			process.env.PIA_UNITY_EDITOR = fakeUnity;
		}
	});
});

test(
	"installed Unity Editor creates and saves a disposable project scene, then independent batch processes inspect it and reject duplicates",
	{ skip: installed ? false : "Unity 2021.3.x Editor is not installed on this host; installed-app slice remains unverified" },
	async () => {
		const project = mkdtempSync(join(FIXTURE, "installed-project-"));
		for (const path of ["Assets/Editor", "Assets/Scenes", "ProjectSettings", "Packages"]) mkdirSync(join(project, path), { recursive: true });
		copyFileSync(BRIDGE_SOURCE, join(project, "Assets", "Editor", "PiAgentUnityBridge.cs"));
		writeFileSync(join(project, "ProjectSettings", "ProjectVersion.txt"), `m_EditorVersion: ${installed.version}\n`);
		writeFileSync(join(project, "Packages", "manifest.json"), "{}\n");
		const options = { workspaceRoot: FIXTURE, projectPath: relative(FIXTURE, project) };
		const status = unityProjectStatus(options);
		assert.equal(status.state, "ready");
		assert.equal(status.editorVersion, installed.version);
		assert.equal(status.projectVersion, installed.version);
		const created = await createUnityPrimitive({
			...options,
			scenePath: "Assets/Scenes/Fixture.unity",
			primitive: "CUBE",
			name: "PIA_Disposable_Cube",
			position: [1.25, -2, 3.5],
			scale: [1, 2, 3],
		});
		assert.equal(created.ok, true);
		assert.equal(created.objectName, "PIA_Disposable_Cube");
		assert.equal(created.objectType, "CUBE");
		assert.deepEqual(created.position, [1.25, -2, 3.5]);
		const sceneFile = join(project, "Assets", "Scenes", "Fixture.unity");
		assert.ok(statSync(sceneFile).size > 100);
		const inspected = await inspectUnityScene({ ...options, scenePath: "Assets/Scenes/Fixture.unity" });
		assert.equal(inspected.ok, true);
		assert.equal(inspected.scene, "Assets/Scenes/Fixture.unity");
		assert.equal(inspected.objects.length, 1);
		const cube = inspected.objects[0];
		assert.equal(cube.name, "PIA_Disposable_Cube");
		assert.equal(cube.type, "MESH");
		assert.deepEqual(cube.position, [1.25, -2, 3.5]);
		assert.deepEqual(cube.scale, [1, 2, 3]);
		await assertActionRejects(
			() => createUnityPrimitive({ ...options, scenePath: "Assets/Scenes/Fixture.unity", primitive: "CUBE", name: "PIA_Disposable_Cube", position: [0, 0, 0] }),
			"object_exists",
		);
	},
);
