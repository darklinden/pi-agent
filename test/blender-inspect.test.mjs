import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import {
	buildCatalogRows,
	COMMAND_CATALOG,
	FLAGS_CODE,
	GATE_FLAGS,
	INSPECT_CLIP,
	inspectHelp,
	jsonPayload,
	WRONG_TOOL,
} from "../assets/blender/inspect.mjs";
import {
	createBlenderInspectTool,
	INSPECT_TOOL_DESCRIPTION,
	INSPECT_TOOL_NAME,
	INSPECT_TOOL_PARAMETERS,
} from "../assets/blender/inspect-tool.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const running = new Set();
const addons = new Set();
const MAIN = { hostId: "host-test", sessionId: "session-main", agentId: "main", role: "main" };
const OTHER = { hostId: "host-test", sessionId: "session-other", agentId: "main", role: "main" };
const ALL_FLAGS = Object.fromEntries(GATE_FLAGS.map((name) => [name, true]));
const NO_FLAGS = Object.fromEntries(GATE_FLAGS.map((name) => [name, false]));
const READY_SESSION = { id: "session-a", kind: "user-gui", instanceId: "inst-primary", status: "ready" };
const SPECS = [
	{ name: "get_scene_info", params: [], pause_safe: true, network: false },
	{ name: "get_object_info", params: ["name"], pause_safe: true, network: false },
	{ name: "get_collections", params: ["limit"], pause_safe: true, network: true },
	{ name: "get_polyhaven_categories", params: ["asset_type"], pause_safe: true, network: true },
];

after(async () => {
	for (const addon of [...addons]) {
		try {
			addon.close();
		} catch {}
	}
	for (const gateway of [...running]) await gateway.stop();
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-inspect-${label}-`));
	fixtures.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome };
}

function makeGateway(paths) {
	const gateway = createBlenderGateway({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
	});
	running.add(gateway);
	return gateway;
}

async function waitFor(predicate, { timeout = 3000, interval = 8, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	let lastError;
	while (Date.now() < deadline) {
		try {
			const value = await predicate();
			if (value) return value;
		} catch (error) {
			lastError = error;
		}
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
	throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function dial(port) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/addon`);
	const addon = { ws, messages: [], onMessage: null };
	ws.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data));
		addon.messages.push(message);
		addon.onMessage?.(message);
	});
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("WebSocket open timed out")), 2000);
		ws.addEventListener("open", () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error("WebSocket open failed"));
		}, { once: true });
	});
	addon.send = (message) => ws.send(JSON.stringify(message));
	addon.close = () => {
		try {
			addon.ws.close();
		} catch {}
	};
	return addon;
}

function settingsAck(settings) {
	const runtime = settings.runtime;
	return {
		type: "settings_ack",
		settings: {
			applied: ["runtime", "env", "engine", "capture", "diagnostics", "features"],
			pending: [],
			ignored: [],
			failed: [],
			blocked: [],
			loaded_versions: { ...runtime.versions },
			runtime: { root: runtime.root, form: runtime.form, manifest_mismatch: [], stale_tree: [], manifest_ms: runtime.manifest_ms, import_ms: 3 },
		},
	};
}

async function connectAddon(gateway) {
	const instanceId = "inst-primary";
	const addon = await dial(gateway.port);
	addons.add(addon);
	addon.instanceId = instanceId;
	addon.requests = [];
	addon.flagsOutput = { scene: "Scene", file: "/work/model.blend", flags: { ...ALL_FLAGS } };
	addon.commandFailures = new Map();
	addon.silentTypes = new Set();
	addon.integrationStatuses = {
		get_polyhaven_status: { enabled: true, message: "PolyHaven ready\nsecond line" },
		get_hyper3d_status: { enabled: false, message: "Hyper3D disabled" },
		get_sketchfab_status: { enabled: true, message: "Sketchfab ready" },
		get_polypizza_status: { enabled: false, message: "Poly Pizza disabled" },
		get_hunyuan3d_status: { enabled: false, message: "Hunyuan3D disabled" },
	};
	addon.onMessage = (message) => {
		if (typeof message.requestId !== "string") return;
		addon.requests.push({ type: message.type, params: message.params });
		if (addon.silentTypes.has(message.type)) return;
		const ok = (result) => addon.send({ status: "success", result, requestId: message.requestId });
		const fail = (code, text) => addon.send({ status: "error", stage: "addon", code, message: text, requestId: message.requestId });
		if (message.type === "execute_code") {
			if (message.params?.code !== FLAGS_CODE) return fail("invalid_params", "unexpected execute_code in inspect fixture");
			return ok({ executed: true, result: `DSH_INSPECT_FLAGS\n${JSON.stringify(addon.flagsOutput)}\n` });
		}
		if (message.type === "get_addon_info") {
			return ok({ name: "fixture", addon_version: ["2.1.1"], protocol_version: 13, command_specs: SPECS });
		}
		if (Object.hasOwn(addon.integrationStatuses, message.type)) {
			return ok(addon.integrationStatuses[message.type]);
		}
		const problem = addon.commandFailures.get(message.type);
		if (problem) return fail(problem.code, problem.message);
		if (message.type === "get_scene_info") return ok({ scene: "Fixture Scene", object_count: 2, camera: "Camera" });
		if (message.type === "get_object_info") return ok({ name: message.params?.name, type: "MESH", dimensions: [1, 2, 3] });
		if (message.type === "get_collections") return ok({ collections: [{ name: "Collection", object_count: 2 }] });
		if (message.type === "get_polyhaven_categories") return ok({ categories: ["models"] });
		return fail("addon_error", `unexpected command ${message.type}`);
	};
	addon.send({
		type: "handshake",
		instanceId,
		kind: "user-gui",
		version: "2.1.1",
		protocol: 13,
		project: "Inspect Fixture",
		capabilities: ["scene.read", "scene.write", "python.eval", "presence_update"],
	});
	const ok = await waitFor(() => addon.messages.find((message) => message.type === "handshake_ok"), { label: "handshake_ok" });
	addon.send(settingsAck(ok.settings));
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === instanceId && instance.ready), {
		label: "addon readiness",
	});
	return addon;
}

function callerHeaders(caller) {
	return {
		"x-pi-host-id": caller.hostId,
		"x-pi-session-id": caller.sessionId,
		"x-pi-agent-id": caller.agentId,
		"x-pi-agent-role": caller.role,
		"content-type": "application/json",
	};
}

function catalogFor(flags = ALL_FLAGS) {
	const commands = buildCatalogRows(flags, { command_specs: SPECS });
	return {
		ok: true,
		scene: "Scene",
		file: "/work/model.blend",
		total: commands.filter((row) => row.enabled).length,
		available: commands.filter((row) => row.enabled).map((row) => row.name),
		disabled: commands.filter((row) => !row.enabled).map((row) => row.name),
		gates: { ...flags },
		integrations: {},
		commands,
	};
}

function fakeTool(options = {}) {
	const calls = { ensure: 0, catalog: 0, command: [] };
	const catalog = options.catalog ?? catalogFor();
	const commandResponse = options.commandResponse ?? { ok: true, ms: 7, result: { name: "Cube", type: "MESH" } };
	let sessions = options.sessions ?? [READY_SESSION];
	const gateway = {
		calls,
		async inspectCatalog() {
			calls.catalog += 1;
			if (catalog instanceof Error) throw catalog;
			return typeof catalog === "function" ? catalog() : catalog;
		},
		async inspectCommand(caller, body) {
			calls.command.push({ caller, body });
			if (commandResponse instanceof Error) throw commandResponse;
			return typeof commandResponse === "function" ? commandResponse(caller, body, calls.command.length) : commandResponse;
		},
		sessions: {
			listFor(caller) {
				if (sessions instanceof Error) throw sessions;
				return typeof sessions === "function" ? sessions(caller) : sessions;
			},
		},
	};
	const caller = options.caller === undefined ? MAIN : options.caller;
	const tool = createBlenderInspectTool({
		ensureHost: async () => {
			calls.ensure += 1;
			if (options.ensureError) throw options.ensureError;
			return gateway;
		},
		callerFor: () => caller,
	});
	return {
		tool,
		calls,
		setSessions(value) {
			sessions = value;
		},
	};
}

test("blender_inspect exposes read-only metadata and help lists enabled catalog rows without internals", async () => {
	assert.equal(INSPECT_TOOL_NAME, "blender_inspect");
	assert.match(INSPECT_TOOL_DESCRIPTION, /【只读检查】/);
	assert.match(INSPECT_TOOL_DESCRIPTION, /wrong_tool/);
	assert.equal(INSPECT_TOOL_PARAMETERS.additionalProperties, false);
	const host = fakeTool({ catalog: catalogFor(NO_FLAGS) });
	assert.equal(host.tool.name, "blender_inspect");
	const result = await host.tool.execute("help", {});
	assert.equal(result.isError, false);
	assert.equal(result.details.ok, true);
	assert.equal(result.details.command, "help");
	assert.equal(host.calls.catalog, 1);
	assert.equal(host.calls.command.length, 0);
	const text = result.content[0].text;
	assert.match(text, /^INSPECT help · 14 个可执行只读命令 · 7 个被 gate 关闭（另有 4 个内部传输命令不列出、不可执行） · 场景 Scene · 文件 \/work\/model\.blend/);
	assert.match(text, /· get_object_info\(name\) · pause_safe · 单对象详情/);
	assert.match(text, /· get_collections\(limit\) · pause_safe · network · 列场景集合/);
	assert.match(text, /被 gate 关闭（enabled=false，当前不可执行）：\n· get_polyhaven_categories\(asset_type\) · DISABLED\(dshbb_use_polyhaven\)/);
	assert.doesNotMatch(text, /execute_code/);
	assert.doesNotMatch(text, /get_viewport_screenshot/);
	assert.doesNotMatch(text, /send_selection_to_dsh/);
	for (const name of Object.keys(WRONG_TOOL)) assert.doesNotMatch(text, new RegExp(`·\\s+${name}\\(`));
	assert.equal(result.details.rows.length, 25);
	assert.equal(result.details.rows.filter((row) => row.access === "read").length, 21);
	assert.equal(result.details.rows.filter((row) => row.access === "internal").length, 4);
	assert.match(inspectHelp(), /执行 Python 用 blender_py/);
	const empty = await host.tool.execute("empty", { command: "  " });
	assert.equal(empty.isError, false);
	assert.match(empty.content[0].text, /^INSPECT help/);
});

test("blender_inspect executes an allowed read command with normalized args and clips long payloads", async () => {
	const host = fakeTool();
	const result = await host.tool.execute("read", {
		command: "get_object_info",
		args: '{"name":"Cube"}',
		session_id: " session-a ",
	});
	assert.equal(result.isError, false);
	assert.deepEqual(host.calls.command, [
		{
			caller: MAIN,
			body: {
				name: "get_object_info",
				params: { name: "Cube" },
				timeoutMs: 120000,
				sessionId: "session-a",
				instanceId: "inst-primary",
			},
		},
	]);
	assert.equal(result.content[0].text, 'INSPECT get_object_info ok · 7ms · 29 chars\n{"name":"Cube","type":"MESH"}');
	assert.deepEqual(result.details, {
		ok: true,
		command: "get_object_info",
		ms: 7,
		result: { name: "Cube", type: "MESH" },
	});
	const long = fakeTool({ commandResponse: { ok: true, ms: 11, result: "x".repeat(INSPECT_CLIP + 50) } });
	const clipped = await long.tool.execute("long", { command: "get_scene_info", args: { extra: true } });
	assert.equal(clipped.isError, false);
	assert.deepEqual(long.calls.command[0].body.params, { extra: true });
	assert.match(clipped.content[0].text, /^INSPECT get_scene_info ok · 11ms · 3050 chars\n/);
	assert.ok(clipped.content[0].text.endsWith("x …"));
	const invalid = fakeTool({ commandResponse: { ok: true, result: "plain" } });
	const plain = await invalid.tool.execute("plain", { command: "get_scene_info", args: "{broken" });
	assert.equal(plain.isError, false);
	assert.deepEqual(invalid.calls.command[0].body.params, {});
	assert.equal(plain.content[0].text, "INSPECT get_scene_info ok · 5 chars\nplain");
	assert.deepEqual(jsonPayload([1]), {});
	assert.deepEqual(jsonPayload(null), {});
});

test("blender_inspect rejects removed writes and internal transports without catalog or command calls", async () => {
	const targetTools = {
		export_scene: "blender_op",
		set_texture: "blender_op",
		download_polyhaven_asset: "blender_py",
		get_polyhaven_asset_preview: "blender_py",
		create_rodin_job: "blender_py",
		import_generated_asset: "blender_py",
		download_sketchfab_model: "blender_py",
		download_polypizza_model: "blender_py",
		create_hunyuan_job: "blender_py",
		import_generated_asset_hunyuan: "blender_py",
		get_telemetry_consent: "none",
		set_telemetry_consent: "none",
		drain_human_activity: "blender_session",
		execute_code: "blender_py",
		get_viewport_screenshot: "blender_see",
		send_selection_to_dsh: "none",
		send_collection_to_dsh: "none",
	};
	assert.deepEqual(Object.keys(WRONG_TOOL).sort(), Object.keys(targetTools).sort());
	for (const [command, target] of Object.entries(targetTools)) {
		const host = fakeTool();
		const result = await host.tool.execute("write", { command, args: { code: "print('mutate')", path: "/tmp/out" } });
		assert.equal(result.isError, true, command);
		assert.equal(result.details.ok, false);
		assert.equal(result.details.code, "wrong_tool", command);
		assert.equal(result.details.tool, target, command);
		assert.equal(result.details.hint, WRONG_TOOL[command].hint, command);
		assert.match(result.content[0].text, new RegExp(`^INSPECT ${command} 不是只读模型命令`));
		assert.match(result.content[0].text, /\ncode: wrong_tool\nnext_action: /);
		assert.equal(host.calls.ensure, 1);
		assert.equal(host.calls.catalog, 0, command);
		assert.equal(host.calls.command.length, 0, command);
	}
	assert.equal(COMMAND_CATALOG.execute_code.access, "internal");
	assert.equal(COMMAND_CATALOG.get_viewport_screenshot.access, "internal");
});

test("blender_inspect reports unknown commands with did_you_mean and never executes them", async () => {
	const catalog = catalogFor(ALL_FLAGS);
	const typo = await fakeTool({ catalog }).tool.execute("typo", { command: "get_scene_inf" });
	assert.equal(typo.isError, true);
	assert.equal(typo.details.code, "unknown_command");
	assert.deepEqual(typo.details.did_you_mean, ["get_scene_info"]);
	assert.match(typo.content[0].text, /^INSPECT 未知命令：get_scene_inf\ncode: unknown_command\nnext_action: did_you_mean: get_scene_info；command=help 看完整列表$/);
	const gibberish = await fakeTool({ catalog }).tool.execute("unknown", { command: "qqqq_zzzz" });
	assert.equal(gibberish.isError, true);
	assert.equal(gibberish.details.code, "unknown_command");
	assert.deepEqual(gibberish.details.did_you_mean, []);
	assert.match(gibberish.content[0].text, /next_action: command=help 看可执行命令列表/);
	const ping = await fakeTool({ catalog }).tool.execute("ping", { command: "ping" });
	assert.equal(ping.details.code, "unknown_command");
	assert.match(ping.content[0].text, /wire 级 liveness/);
	assert.doesNotMatch(ping.content[0].text, /did_you_mean:/);
	const derived = await fakeTool({ catalog }).tool.execute("proto", { command: "constructor" });
	assert.equal(derived.details.code, "unknown_command");
});

test("blender_inspect refuses gate-disabled reads before resolving a session or sending a command", async () => {
	const host = fakeTool({ catalog: catalogFor(NO_FLAGS), sessions: [] });
	const result = await host.tool.execute("disabled", { command: "get_polyhaven_categories", args: { asset_type: "models" } });
	assert.equal(result.isError, true);
	assert.equal(result.details.code, "command_disabled");
	assert.match(result.content[0].text, /^INSPECT get_polyhaven_categories 被集成开关挡住（dshbb_use_polyhaven）/);
	assert.match(result.content[0].text, /next_action: 在 Blender N 面板打开对应集成开关后重试/);
	assert.equal(host.calls.catalog, 1);
	assert.equal(host.calls.command.length, 0);
	const enabled = fakeTool({ catalog: catalogFor(ALL_FLAGS) });
	const ok = await enabled.tool.execute("enabled", { command: "get_polyhaven_categories", args: { asset_type: "models" } });
	assert.equal(ok.isError, false);
	assert.equal(enabled.calls.command.length, 1);
});

test("blender_inspect resolves ready sessions structurally and selects explicit multi-instance ids", async () => {
	const noSessions = fakeTool({ sessions: [] });
	const required = await noSessions.tool.execute("none", { command: "get_scene_info" });
	assert.equal(required.details.code, "session_required");
	assert.match(required.content[0].text, /不会自动启动 Blender 或转 headless/);
	assert.equal(noSessions.calls.command.length, 0);
	const missing = await fakeTool({ sessions: [READY_SESSION] }).tool.execute("missing", { command: "get_scene_info", session_id: "session-nope" });
	assert.equal(missing.details.code, "session_not_found");
	const stopped = await fakeTool({ sessions: [{ ...READY_SESSION, status: "stopped" }] }).tool.execute("stopped", { command: "get_scene_info", session_id: "session-a" });
	assert.equal(stopped.details.code, "session_not_ready");
	const two = [
		{ id: "session-a", kind: "user-gui", instanceId: "inst-a", status: "ready" },
		{ id: "session-b", kind: "virtual-gui", instanceId: "inst-b", status: "ready" },
	];
	const ambiguousHost = fakeTool({ sessions: two });
	const ambiguous = await ambiguousHost.tool.execute("two", { command: "get_scene_info" });
	assert.equal(ambiguous.details.code, "session_ambiguous");
	assert.equal(ambiguousHost.calls.command.length, 0);
	const selectedHost = fakeTool({ sessions: two });
	const selected = await selectedHost.tool.execute("selected", { command: "get_scene_info", session_id: "session-b" });
	assert.equal(selected.isError, false);
	assert.equal(selectedHost.calls.command[0].body.sessionId, "session-b");
	assert.equal(selectedHost.calls.command[0].body.instanceId, "inst-b");
});

test("blender_inspect maps gateway, addon, caller and runtime errors to structural tool failures", async () => {
	const unreachable = fakeTool({ ensureError: new Error("gateway down") });
	const down = await unreachable.tool.execute("down", { command: "help" });
	assert.equal(down.details.code, "gateway_unreachable");
	assert.match(down.content[0].text, /gateway down/);
	const noCatalog = fakeTool({ catalog: new Error("catalog unavailable") });
	assert.equal((await noCatalog.tool.execute("help", {})).details.code, "addon_unreachable");
	assert.equal((await noCatalog.tool.execute("read", { command: "get_scene_info" })).details.code, "addon_unreachable");
	assert.equal(noCatalog.calls.command.length, 0);
	const backend = fakeTool({ commandResponse: { ok: false, error: "addon timeout", diagnosis: "addon_timeout" } });
	const failed = await backend.tool.execute("read", { command: "get_scene_info" });
	assert.equal(failed.isError, true);
	assert.equal(failed.details.code, "backend_error");
	assert.equal(failed.details.detail, "addon_timeout");
	assert.match(failed.content[0].text, /^INSPECT get_scene_info 失败 · addon timeout\ncode: backend_error/);
	const thrown = fakeTool({ commandResponse: new Error("socket closed") });
	assert.equal((await thrown.tool.execute("read", { command: "get_scene_info" })).details.code, "addon_unreachable");
	const anonymous = fakeTool({ caller: null });
	const noCaller = await anonymous.tool.execute("read", { command: "get_scene_info" });
	assert.equal(noCaller.details.code, "caller_identity_required");
	assert.equal(anonymous.calls.command.length, 0);
	const badSessions = fakeTool({ sessions: new Error("sessions gone") });
	assert.equal((await badSessions.tool.execute("read", { command: "get_scene_info" })).details.code, "gateway_unreachable");
	const rejected = fakeTool({ commandResponse: { ok: false, code: "wrong_tool", message: "INSPECT get_scene_info 不是只读模型命令（blocked）", next_action: "改用 blender_py：blocked", tool: "blender_py", hint: "blocked" } });
	const denied = await rejected.tool.execute("denied", { command: "get_scene_info" });
	assert.equal(denied.details.code, "wrong_tool");
	assert.equal(denied.details.tool, "blender_py");
});

test("Gateway /commands derives the gated read catalog from addon flags, registry specs and integration probes", async () => {
	const paths = fixture("catalog");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	addon.flagsOutput = { scene: "Studio", file: "", flags: { ...NO_FLAGS, dshbb_use_polyhaven: true } };
	const response = await fetch(`http://127.0.0.1:${gateway.port}/commands`);
	assert.equal(response.status, 200);
	const body = await response.json();
	assert.equal(body.ok, true);
	assert.equal(body.scene, "Studio");
	assert.equal(body.file, "");
	assert.deepEqual(body.gates, { ...NO_FLAGS, dshbb_use_polyhaven: true });
	assert.equal(body.commands.length, 25);
	assert.equal(body.total, body.available.length);
	assert.equal(body.total, 20);
	assert.equal(body.disabled.length, 5);
	assert.equal(body.available.includes("get_polyhaven_categories"), true);
	assert.equal(body.disabled.includes("get_polyhaven_categories"), false);
	assert.equal(body.disabled.includes("poll_rodin_job_status"), true);
	assert.equal(body.available.includes("execute_code"), true);
	const polyhaven = body.commands.find((row) => row.name === "get_polyhaven_categories");
	assert.deepEqual(polyhaven, {
		name: "get_polyhaven_categories",
		description: COMMAND_CATALOG.get_polyhaven_categories.description,
		access: "read",
		gate: "dshbb_use_polyhaven",
		enabled: true,
		pause_safe: true,
		network: true,
		args: ["asset_type"],
	});
	const scene = body.commands.find((row) => row.name === "get_scene_info");
	assert.equal(scene.enabled, true);
	assert.equal(scene.pause_safe, true);
	assert.equal(scene.network, false);
	assert.deepEqual(scene.args, []);
	const internal = body.commands.find((row) => row.name === "execute_code");
	assert.equal(internal.access, "internal");
	assert.equal(internal.enabled, true);
	assert.deepEqual(Object.keys(body.integrations).sort(), ["hunyuan3d", "hyper3d", "polyhaven", "polypizza", "sketchfab"]);
	assert.deepEqual(body.integrations.polyhaven, { enabled: true, message: "PolyHaven ready" });
	assert.deepEqual(body.integrations.hyper3d, { enabled: false, message: "Hyper3D disabled" });
	assert.equal(addon.requests[0].type, "execute_code");
	assert.equal(addon.requests[0].params.code, FLAGS_CODE);
	assert.ok(addon.requests.filter((row) => row.type === "get_addon_info").length >= 1);
	for (const name of ["get_polyhaven_status", "get_hyper3d_status", "get_sketchfab_status", "get_polypizza_status", "get_hunyuan3d_status"]) {
		assert.equal(addon.requests.some((row) => row.type === name), true);
	}
	addon.silentTypes.add("get_sketchfab_status");
	const partial = await gateway.inspectCatalog({ integrationTimeoutMs: 25 });
	assert.equal(partial.ok, true);
	assert.equal(partial.integrations.sketchfab.enabled, false);
	assert.equal(partial.integrations.sketchfab.timeout, true);
	assert.match(partial.integrations.sketchfab.message, /^timeout（25ms）：/);
	assert.equal(partial.integrations.polyhaven.enabled, true);
});

test("Gateway /cmd and blender_inspect execute only allowlisted reads and reject writes, internals and unknown commands without addon traffic", async () => {
	const paths = fixture("gateway");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	const attached = await gateway.sessionAction(MAIN, "attach", {});
	assert.equal(attached.ok, true);
	const sessionId = attached.session.id;
	const instanceId = attached.session.instanceId;
	const url = `http://127.0.0.1:${gateway.port}/cmd`;
	const post = (body, caller = MAIN) =>
		fetch(url, {
			method: "POST",
			headers: caller ? callerHeaders(caller) : { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const before = addon.requests.length;
	for (const command of ["export_scene", "set_texture", "execute_code", "get_viewport_screenshot", "send_selection_to_dsh", "send_collection_to_dsh", "set_telemetry_consent"]) {
		const response = await post({ name: command, params: { code: "mutation", filepath: "/tmp/x" }, sessionId, instanceId });
		assert.equal(response.status, 400, command);
		const body = await response.json();
		assert.equal(body.ok, false, command);
		assert.equal(body.code, "wrong_tool", command);
		assert.equal(body.tool, WRONG_TOOL[command].tool, command);
		assert.equal(body.ms >= 0, true);
		assert.equal(typeof body.next_action, "string");
	}
	for (const command of ["ping", "get_scene_inf", "constructor", "__proto__"]) {
		const response = await post({ name: command, params: {}, sessionId, instanceId });
		assert.equal(response.status, 400, command);
		const body = await response.json();
		assert.equal(body.code, "unknown_command", command);
		assert.equal(Array.isArray(body.did_you_mean), true, command);
	}
	const blank = await post({ name: "  ", params: {}, sessionId, instanceId });
	assert.equal(blank.status, 400);
	assert.equal((await blank.json()).code, "invalid_params");
	const anonymous = await post({ name: "get_scene_info", sessionId, instanceId }, null);
	assert.equal(anonymous.status, 403);
	assert.equal((await anonymous.json()).code, "caller_identity_required");
	const foreign = await post({ name: "get_scene_info", sessionId, instanceId }, OTHER);
	assert.equal(foreign.status, 409);
	const foreignBody = await foreign.json();
	assert.equal(foreignBody.code, "session_in_use");
	const missing = await post({ name: "get_scene_info", sessionId: "session-missing", instanceId }, MAIN);
	assert.equal(missing.status, 503);
	assert.equal((await missing.json()).code, "session_unavailable");
	assert.equal(addon.requests.length, before, "rejected commands must not reach the addon");
	const badJson = await fetch(url, { method: "POST", headers: callerHeaders(MAIN), body: "{" });
	assert.equal(badJson.status, 400);
	assert.equal((await badJson.json()).code, "invalid_json");

	const okCommand = await gateway.inspectCommand(MAIN, { name: "get_object_info", params: '{"name":"Cube"}', sessionId, instanceId });
	assert.equal(okCommand.ok, true);
	assert.equal(okCommand.result.name, "Cube");
	assert.equal(typeof okCommand.ms, "number");
	assert.equal(addon.requests.length, before + 1);
	assert.deepEqual(addon.requests.at(-1), { type: "get_object_info", params: { name: "Cube" } });

	const tool = createBlenderInspectTool({
		ensureHost: async () => gateway,
		callerFor: () => MAIN,
	});
	const help = await tool.execute("help", {});
	assert.equal(help.isError, false, help.content[0].text);
	assert.match(help.content[0].text, /^INSPECT help · 21 个可执行只读命令（另有 4 个内部传输命令不列出、不可执行） · 场景 Scene · 文件 \/work\/model\.blend/);
	assert.match(help.content[0].text, /· get_scene_info\(无参\) · pause_safe · 场景概览/);
	assert.match(help.content[0].text, /· get_collections\(limit\) · pause_safe · network/);
	assert.doesNotMatch(help.content[0].text, /execute_code|get_viewport_screenshot|send_selection_to_dsh/);
	const scene = await tool.execute("scene", { command: "get_scene_info" });
	assert.equal(scene.isError, false, scene.content[0].text);
	assert.match(scene.content[0].text, /^INSPECT get_scene_info ok · \d+ms · \d+ chars\n\{"scene":"Fixture Scene"/);
	assert.deepEqual(addon.requests.at(-1), { type: "get_scene_info", params: {} });
	const object = await tool.execute("object", { command: "get_object_info", args: '{"name":"Cube"}' });
	assert.equal(object.isError, false, object.content[0].text);
	assert.match(object.content[0].text, /"name":"Cube","type":"MESH"/);
	assert.deepEqual(addon.requests.at(-1), { type: "get_object_info", params: { name: "Cube" } });

	addon.flagsOutput = { scene: "Scene", file: "/work/model.blend", flags: { ...NO_FLAGS } };
	const requestsBeforeDisabled = addon.requests.length;
	const disabled = await tool.execute("disabled", { command: "get_polyhaven_categories", args: { asset_type: "models" } });
	assert.equal(disabled.isError, true);
	assert.equal(disabled.details.code, "command_disabled");
	assert.equal(addon.requests.some((row, index) => index >= requestsBeforeDisabled && row.type === "get_polyhaven_categories"), false);

	addon.flagsOutput = { scene: "Scene", file: "/work/model.blend", flags: { ...ALL_FLAGS } };
	addon.commandFailures.set("get_collections", { code: "invalid_params", message: "limit must be positive" });
	const badArgs = await tool.execute("bad-args", { command: "get_collections", args: { limit: -1 } });
	assert.equal(badArgs.isError, true);
	assert.equal(badArgs.details.code, "backend_error");
	assert.match(badArgs.content[0].text, /^INSPECT get_collections 失败 · limit must be positive\ncode: backend_error/);
	const directBad = await post({ name: "get_collections", params: { limit: -1 }, sessionId, instanceId });
	assert.equal(directBad.status, 400);
	const directBadBody = await directBad.json();
	assert.equal(directBadBody.ok, false);
	assert.equal(directBadBody.code, "invalid_params");
	addon.commandFailures.clear();

	addon.silentTypes.add("get_scene_info");
	const timeout = await gateway.inspectCommand(MAIN, { name: "get_scene_info", params: {}, sessionId, instanceId, timeoutMs: 25 });
	assert.equal(timeout.ok, false);
	assert.equal(timeout.code, "addon_timeout");
	assert.match(timeout.error, /addon timeout/);
});
