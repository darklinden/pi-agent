import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { callerForContext, createBlenderExtension } from "../assets/blender/extension.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-extension-${label}-`));
	fixtures.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome };
}

function fakePi() {
	const handlers = new Map();
	const commands = new Map();
	const tools = new Map();
	return {
		handlers,
		commands,
		tools,
		on(event, handler) {
			handlers.set(event, handler);
		},
		registerCommand(name, options) {
			commands.set(name, options);
		},
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
	};
}

function extensionOptions(paths, extra = {}) {
	return {
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		...extra,
	};
}

async function waitFor(predicate, { timeout = 2500, interval = 10, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
	throw new Error(`timed out waiting for ${label}`);
}

test("extension factory is scoped to pi-blender and requires its agent dir", () => {
	const paths = fixture("scope");
	assert.throws(() => createBlenderExtension({ env: {} }), /PI_CODING_AGENT_DIR|pi-blender/);
	assert.throws(() => createBlenderExtension({ agentDir: join(paths.root, "pi-home/pi-agent") }), /pi-blender/);
	const pi = fakePi();
	createBlenderExtension(extensionOptions(paths))(pi);
	assert.deepEqual([...pi.handlers.keys()].sort(), ["session_shutdown", "session_start"]);
	assert.equal(pi.commands.has("blender"), true);
	assert.equal(pi.tools.has("blender_session"), true);
	assert.equal(pi.tools.has("blender_py"), true);
	assert.equal(pi.tools.has("blender_see"), true);
	assert.equal(pi.tools.has("blender_run"), true);
	assert.equal(pi.tools.has("blender_inspect"), true);
	assert.equal(pi.tools.has("blender_op"), true);
	assert.equal(pi.tools.get("blender_py").parameters.properties.code.type, "string");
	assert.equal(pi.tools.get("blender_see").parameters.properties.viewpoint.type, "string");
	assert.equal(pi.tools.get("blender_inspect").parameters.properties.command.type, "string");
	assert.equal(pi.tools.get("blender_inspect").parameters.additionalProperties, false);
	assert.deepEqual(pi.tools.get("blender_inspect").parameters.properties.args.oneOf, [{ type: "object" }, { type: "string" }]);
	assert.equal(pi.tools.get("blender_op").parameters.properties.args.oneOf.length, 2);
	assert.equal(pi.tools.get("blender_op").parameters.properties.op.type, "string");
	assert.equal(pi.tools.get("blender_op").parameters.properties.attach_images.type, "boolean");
	assert.equal(pi.tools.get("blender_op").parameters.additionalProperties, false);
	assert.deepEqual(pi.tools.get("blender_op").parameters.properties.action.enum, ["plan", "loop", "opt", "preset", "help"]);
	const command = pi.commands.get("blender");
	assert.match(command.description, /status/);
	assert.match(command.description, /doctor/);
	assert.deepEqual(command.getArgumentCompletions("d"), [{ value: "doctor", label: "doctor" }]);
	assert.deepEqual(command.getArgumentCompletions("").map((item) => item.value), ["status", "doctor", "jobs", "presence", "virtual-gui", "help"]);
	assert.equal(command.getArgumentCompletions("doctor "), null);
	assert.equal(existsSync(join(paths.agentDir, "blender")), false, "loading the extension must not touch home state before a session starts");
});

test("tool callers derive subagent role from child session lineage instead of claiming main", () => {
	const gateway = { paths: { hostId: "host-local" } };
	const main = callerForContext({ sessionManager: { getSessionId: () => "parent-session", getHeader: () => ({ type: "session", id: "parent-session" }) } }, gateway);
	assert.deepEqual(main, { hostId: "host-local", sessionId: "parent-session", agentId: "main", role: "main" });
	const child = callerForContext({ sessionManager: { getSessionId: () => "child-session", getHeader: () => ({ type: "session", id: "child-session", parentSession: "parent-session" }) } }, gateway);
	assert.deepEqual(child, { hostId: "host-local", sessionId: "parent-session", agentId: "child-session", role: "subagent" });
	const named = callerForContext({ agentId: "redteam-reviewer", sessionManager: { getSessionId: () => "child-named", getHeader: () => ({ parentSession: "parent-session" }) } }, gateway);
	assert.equal(named.sessionId, "parent-session");
	assert.equal(named.agentId, "redteam-reviewer");
	assert.equal(named.role, "subagent");
	assert.deepEqual(callerForContext({}, gateway), { hostId: "host-local", sessionId: "ephemeral", agentId: "main", role: "main" });
});

test("/blender status and doctor report gateway, addon instances, bundle and absent Blender without failing boot", async () => {
	const paths = fixture("command");
	const pi = fakePi();
	createBlenderExtension(extensionOptions(paths))(pi);
	const notifications = [];
	const ctx = { cwd: paths.root, ui: { notify: (message, type) => notifications.push({ message, type }) } };
	await pi.handlers.get("session_start")({ reason: "startup" }, ctx);
	const stateDir = join(paths.agentDir, "blender");
	const recordPath = join(stateDir, "runtime", readdirRuntime(stateDir)[0]);
	const record = JSON.parse(readFileSync(recordPath, "utf8"));
	assert.equal(record.port > 0, true);
	assert.equal(existsSync(join(stateDir, ".pi-blender.lock")), true);
	const command = pi.commands.get("blender");
	const statusResult = await command.handler(" status ", ctx);
	assert.equal(statusResult.ok, true);
	assert.equal(statusResult.command, "status");
	assert.equal(statusResult.status.gateway.state, "listening");
	assert.match(statusResult.text, /pi-blender status: waiting for addon/);
	assert.match(statusResult.text, new RegExp(`gateway: listening http://127\\.0\\.0\\.1:${record.port}`));
	assert.match(statusResult.text, /addon: waiting \(0 ready\) · protocol 13 · addon 2\.1\.1/);
	assert.match(statusResult.text, /Blender: not found \(not-found\)/);
	assert.match(statusResult.text, /vision: yolov5\/yolov5n \(automatic downloads disabled\)/);
	assert.equal(notifications.at(-1).type, "info");
	const absentDoctor = await command.handler("doctor", ctx);
	assert.equal(absentDoctor.ok, true);
	assert.equal(absentDoctor.kind, "degraded");
	assert.match(absentDoctor.text, /pi-blender doctor: degraded/);
	assert.match(absentDoctor.text, /\[ok\] gateway\.listening/);
	assert.match(absentDoctor.text, /\[fail\] addon\.ready/);
	assert.match(absentDoctor.text, /\[fail\] blender\.executable/);
	assert.match(absentDoctor.text, /\[ok\] bundle\.archive/);
	assert.equal(notifications.at(-1).type, "warning");
	const unknown = await command.handler("install-everything", ctx);
	assert.equal(unknown.ok, false);
	assert.equal(notifications.at(-1).type, "error");
	assert.match(unknown.text, /Usage: \/blender status\|doctor/);
	assert.match((await command.handler("help", ctx)).text, /\/blender status/);

	const ws = new WebSocket(`ws://127.0.0.1:${record.port}/addon`);
	const messages = [];
	ws.addEventListener("message", (event) => messages.push(JSON.parse(String(event.data))));
	ws.addEventListener("open", () => {
		ws.send(JSON.stringify({ type: "handshake", instanceId: "inst-synthetic", kind: "user-gui", version: "2.1.1", protocol: 13, project: "Synthetic Project", capabilities: ["scene.read"] }));
	});
	const ok = await waitFor(() => messages.find((message) => message.type === "handshake_ok"), { label: "handshake_ok" });
	const runtime = ok.settings.runtime;
	ws.send(JSON.stringify({
		type: "settings_ack",
		settings: {
			applied: ["runtime"],
			pending: [],
			failed: [],
			loaded_versions: runtime.versions,
			runtime: { root: runtime.root, form: runtime.form, manifest_mismatch: [], manifest_ms: runtime.manifest_ms, import_ms: 4 },
		},
	}));
	await waitFor(async () => {
		const response = await fetch(`http://127.0.0.1:${record.port}/status`);
		const status = await response.json();
		return status.addon.ready;
	}, { label: "addon ready through HTTP status" });
	const connectedStatus = await command.handler("status", ctx);
	assert.match(connectedStatus.text, /pi-blender status: ready/);
	assert.match(connectedStatus.text, /addon: ready \(1 instance\)/);
	assert.match(connectedStatus.text, /inst-synthetic \[user-gui\] 2\.1\.1 · project "Synthetic Project" · epoch 1/);
	assert.equal(connectedStatus.status.addon.instances[0].kind, "user-gui");
	const connectedDoctor = await command.handler("doctor", ctx);
	assert.equal(connectedDoctor.kind, "ok");
	assert.equal(notifications.at(-1).type, "info");
	assert.match(connectedDoctor.text, /\[ok\] addon\.ready/);
	assert.equal(connectedDoctor.doctor.vision.autoDownload, false);
	assert.equal(connectedDoctor.doctor.blender.available, false);
	assert.equal(existsSync(join(paths.operatorHome, ".dsh")), false);
	const fixed = await command.handler("doctor --fix", ctx);
	assert.equal(fixed.ok, false);
	assert.match(fixed.text, /no changes were made/i);
	assert.equal(fixed.doctor.vision.autoDownload, false);
	ws.close();
	await pi.handlers.get("session_shutdown")();
	assert.equal(existsSync(recordPath), false);
	assert.equal(existsSync(join(stateDir, ".pi-blender.lock")), false);
	assert.equal(notifications.some((item) => item.type === "error" && item.message.includes("doctor --fix")), true);
});

function readdirRuntime(stateDir) {
	return readdirSync(join(stateDir, "runtime")).filter((name) => /^host-[0-9a-f]{16}\.json$/.test(name));
}

test("a second live host for the same home fails loud in session_start and can start after shutdown", async () => {
	const paths = fixture("conflict");
	const firstPi = fakePi();
	const secondPi = fakePi();
	createBlenderExtension(extensionOptions(paths))(firstPi);
	createBlenderExtension(extensionOptions(paths))(secondPi);
	const firstNotifications = [];
	const secondNotifications = [];
	const firstCtx = { cwd: paths.root, ui: { notify: (message, type) => firstNotifications.push({ message, type }) } };
	const secondCtx = { cwd: paths.root, ui: { notify: (message, type) => secondNotifications.push({ message, type }) } };
	await firstPi.handlers.get("session_start")({ reason: "startup" }, firstCtx);
	await assert.rejects(secondPi.handlers.get("session_start")({ reason: "startup" }, secondCtx), (error) => error.code === "home_in_use");
	assert.equal(secondNotifications.at(-1).type, "error");
	assert.match(secondNotifications.at(-1).message, /pi-blender host failed to start/);
	assert.match(secondNotifications.at(-1).message, /already owned by pid/);
	const stillRunning = await fetch(`http://127.0.0.1:${JSON.parse(readFileSync(join(paths.agentDir, "blender/runtime", readdirRuntime(join(paths.agentDir, "blender"))[0]), "utf8")).port}/health`);
	assert.equal(stillRunning.status, 200);
	await firstPi.handlers.get("session_shutdown")();
	await secondPi.handlers.get("session_start")({ reason: "startup" }, secondCtx);
	assert.equal((await secondPi.commands.get("blender").handler("status", secondCtx)).ok, true);
	await secondPi.handlers.get("session_shutdown")();
});
