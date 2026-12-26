import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import { buildRenderPython, normalizeRenderRequest, resolveRenderOutput } from "../assets/blender/job-args.mjs";
import { createBlenderRunTool, formatPerf, RUN_TOOL_NAME, RUN_TOOL_PARAMETERS, submitPayload, tuneArgs } from "../assets/blender/run-tool.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const running = new Set();
const addons = new Set();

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
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-run-${label}-`));
	fixtures.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome };
}

function makeGateway(paths, options = {}) {
	const gateway = createBlenderGateway({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		...options,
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
	const addon = { ws, messages: [], closed: null, onMessage: null };
	ws.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data));
		addon.messages.push(message);
		addon.onMessage?.(message);
	});
	ws.addEventListener("close", (event) => {
		addon.closed = { code: event.code, reason: event.reason };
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
	return addon;
}

function actOk(stdout = "", stderr = "") {
	return `DSH_ACT_OK ${JSON.stringify({ stdout, stderr, epoch: { objects: 1, meshes: 1, materials: 1, nameHash: 1 } })}\n`;
}

function actErr(error, traceback, stdout = "", stderr = "") {
	return `DSH_ACT_ERR ${JSON.stringify({ error, traceback, stdout, stderr, epoch: { objects: 1, meshes: 1, materials: 1, nameHash: 1 } })}\n`;
}

async function connectAddon(gateway) {
	const instanceId = "inst-primary";
	const addon = await dial(gateway.port);
	addons.add(addon);
	addon.instanceId = instanceId;
	addon.executeCalls = [];
	addon.renderMode = "ok";
	addon.renderOutputDir = null;
	addon.renderFrames = [1];
	addon.slowDelay = 120;
	addon.perfResult = { engine: "CYCLES", samples: 128 };
	addon.close = () => {
		try {
			addon.ws.close();
		} catch {}
	};
	addon.onMessage = (message) => {
		if (typeof message.requestId !== "string" || message.type !== "execute_code") return;
		const code = String(message.params?.code || "");
		addon.executeCalls.push({ at: Date.now(), code });
		const replyOk = (stdout, stderr = "") => addon.send({ status: "success", result: { executed: true, result: actOk(stdout, stderr) }, requestId: message.requestId });
		if (code.includes("render.perf")) {
			replyOk(`LOOP ${JSON.stringify(addon.perfResult)}\n`);
			return;
		}
		if (!code.includes("_dsh_render_template")) {
			replyOk("HEADLESS_IDLE\n");
			return;
		}
		if (addon.renderMode === "error") {
			addon.send({ status: "success", result: { executed: true, result: actErr("RuntimeError: material missing", 'Traceback (most recent call last):\n  File "<blender_py>", line 1, in <module>\nRuntimeError: material missing') }, requestId: message.requestId });
			return;
		}
		if (addon.renderMode === "slow") {
			setTimeout(() => replyOk("RENDERED late\n"), addon.slowDelay);
			return;
		}
		mkdirSync(addon.renderOutputDir, { recursive: true });
		const files = [];
		for (const frame of addon.renderFrames) {
			const file = join(addon.renderOutputDir, `frame_${String(frame).padStart(4, "0")}.png`);
			writeFileSync(file, Buffer.from([137, 80, 78, 71, frame]));
			files.push(file);
		}
		replyOk(`RENDERED ${addon.renderFrames.join(",")}\nRENDER_DONE ${JSON.stringify({ frames: addon.renderFrames, files, outdir: addon.renderOutputDir })}\n`);
	};
	addon.send({ type: "handshake", instanceId, kind: "user-gui", version: "2.1.1", protocol: 13, project: "Run Fixture", capabilities: ["scene.read", "scene.write", "python.eval"] });
	const ok = await waitFor(() => addon.messages.find((message) => message.type === "handshake_ok"), { label: "handshake_ok" });
	const runtime = ok.settings.runtime;
	addon.send({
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
	});
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === instanceId && instance.ready), { label: "addon readiness" });
	return addon;
}

function callerFor(gateway) {
	return { hostId: gateway.paths.hostId, sessionId: "session-runner", agentId: "main", role: "main" };
}

function runTool(gateway) {
	return createBlenderRunTool({ ensureHost: async () => gateway, callerFor: () => callerFor(gateway) });
}

function callerHeaders(caller) {
	return { "X-PI-Host-Id": caller.hostId, "X-PI-Session-Id": caller.sessionId, "X-PI-Agent-Id": caller.agentId, "X-PI-Agent-Role": caller.role };
}

function baseJob(overrides = {}) {
	const now = Date.now();
	return { id: "job-base", kind: "headless", state: "completed", slot: "cpu", priority: 0, createdAt: now - 100, updatedAt: now, startedAt: now - 80, finishedAt: now - 10, owner: { hostId: "host-run", dshSessionId: "session-run", agentId: "main" }, result: { exitCode: 0, signal: null, ms: 70 }, artifacts: [], logs: { stdout: "hello", stderr: "" }, ...overrides };
}

test("blender_run schema and pure submit/tune validation match the job boundary", () => {
	assert.equal(RUN_TOOL_NAME, "blender_run");
	assert.equal(RUN_TOOL_PARAMETERS.additionalProperties, false);
	assert.equal(Object.prototype.hasOwnProperty.call(RUN_TOOL_PARAMETERS.properties, "preload"), false);
	assert.deepEqual(RUN_TOOL_PARAMETERS.properties.action.enum, ["submit", "status", "wait", "collect", "cancel", "list", "perf", "tune", "help"]);
	assert.deepEqual(submitPayload({ kind: "render", outdir: "/work/out", frames: "2-4", resolution: "320x180", samples: 8, engine: "cycles", format: "PNG", camera: "Camera" }), { op: "start", kind: "render", outdir: "/work/out", frames: "2-4", resolution: "320x180", samples: 8, engine: "cycles", format: "PNG", camera: "Camera" });
	assert.equal(submitPayload({ kind: "render", outdir: "/work/out", timeout_ms: "9000" }).timeout_ms, "9000");
	assert.match(submitPayload({ kind: "render", script: "print(1)" }), /does not accept script/);
	assert.match(submitPayload({ kind: "render", passes: ["beauty"] }), /passes are not available/);
	assert.match(submitPayload({ kind: "headless", outdir: "/work/out" }), /requires one of script/);
	assert.match(submitPayload({ kind: "headless", script: "x", args: ["--a"] }), /command-line string/);
	assert.match(submitPayload({ kind: "headless", script: "x", passes: ["beauty"] }), /only applies to kind=render/);
	assert.match(submitPayload({ kind: "headless", script: "x", env: "[1]" }), /env must be an object/);
	assert.deepEqual(submitPayload({ kind: "headless", script: "x", env: '{"CUSTOM_FLAG":"on"}' }).env, { CUSTOM_FLAG: "on" });
	assert.deepEqual(submitPayload({ kind: "headless", script: "print(1)", args: '--flag "two words"', outdir: "/work/out", timeout_ms: "2000", priority: 7 }), { op: "start", kind: "headless", priority: 7, script: "print(1)", outdir: "/work/out", timeout_ms: "2000", args: '--flag "two words"' });
	assert.deepEqual(tuneArgs(undefined), { ok: true });
	assert.deepEqual(tuneArgs("{}"), { ok: true });
	assert.deepEqual(tuneArgs('{"samples":64}'), { ok: true, value: { samples: 64 } });
	assert.equal(tuneArgs("[1,2]").ok, false);
	assert.equal(tuneArgs(4).ok, false);
	assert.equal(tuneArgs("{bad").ok, false);
	const paths = fixture("render-script");
	const outdir = join(paths.root, "out");
	const render = normalizeRenderRequest({ outdir, frames: [1, 3], resolution: [640, 360], samples: 16, engine: "eevee", format: "PNG", camera: "Camera" });
	const plan = resolveRenderOutput({ outdir: render.outdir, fallbackDir: join(paths.root, "fallback"), cwd: paths.root });
	const python = buildRenderPython(render, plan);
	const parsed = spawnSync("python3", ["-c", "import ast,sys; ast.parse(sys.argv[1])", python], { encoding: "utf8" });
	assert.equal(parsed.status, 0, parsed.stderr);
	assert.match(python, /range\(1, 3 \+ 1\)/);
	assert.match(python, /resolution_x = 640/);
	assert.match(python, /BLENDER_EEVEE_NEXT/);
	assert.match(python, /Camera/);
	const hostileCamera = "Camera'); import os; os.system('bad";
	const hostile = buildRenderPython(normalizeRenderRequest({ camera: hostileCamera }), plan);
	const hostileParsed = spawnSync("python3", ["-c", "import ast,sys; ast.parse(sys.argv[1])", hostile], { encoding: "utf8" });
	assert.equal(hostileParsed.status, 0, hostileParsed.stderr);
	assert.match(hostile, /raise RuntimeError\('camera ' \+ "/);
	assert.doesNotMatch(hostile, /\nimport os; os\.system\('bad/);
});

test("blender_run tools format lifecycle, tune and validation errors without touching Gateway for bad input", async () => {
	let hostCalls = 0;
	const calls = [];
	const job = baseJob({ id: "job-tool", state: "running", finishedAt: null, result: undefined });
	const gateway = {
		paths: { hostId: "host-run" },
		async jobAction(caller, payload) {
			calls.push({ kind: "job", caller, payload });
			if (payload.op === "start") return { ok: true, job: { ...job, id: "job-new", kind: payload.kind, state: "queued" } };
			if (payload.op === "status") return { ok: true, job };
			if (payload.op === "wait") return { ok: true, job: { ...job, state: "completed", result: { exitCode: 0, ms: 70, parsed: { ok: true } } }, waitedMs: 200, waitTimedOut: payload.timeout_ms === 5 };
			if (payload.op === "collect") return { ok: true, job: { ...job, logs: { stdout: "line one\nline two", stderr: "warning" }, artifacts: ["/work/out/frame_0001.png"], logFiles: { stdout: "/jobs/stdout.log", stderr: "/jobs/stderr.log" } } };
			if (payload.op === "cancel") return { ok: true, job: { ...job, state: "canceled", result: { exitCode: null, canceled: true } }, canceled: true, alreadyFinished: false };
			if (payload.op === "list") return { ok: true, jobs: [job] };
			if (payload.op === "perf") return { ok: true, perf: { pending: 1, byState: { queued: 1, running: 1 }, slots: { gpu: { used: 1, total: 1, reserved: 0 }, cpu: { used: 0, total: 2 } }, oldestQueuedAt: Date.now() } };
			return { ok: false, code: "invalid_params", error: "bad op" };
		},
		async perfAction(caller, payload) {
			calls.push({ kind: "perf", caller, payload });
			return { ok: true, op: payload.op, result: { engine: "CYCLES", args: payload.args } };
		},
	};
	const tool = createBlenderRunTool({
		ensureHost: async () => {
			hostCalls += 1;
			return gateway;
		},
		callerFor: () => ({ hostId: "host-run", sessionId: "session-run", agentId: "main", role: "main" }),
	});
	assert.equal(tool.name, "blender_run");
	assert.match(tool.description, /kind=render/);
	assert.match(tool.description, /kind=headless/);
	for (const args of [{ action: "nope" }, { action: "submit", kind: "render", script: "x" }, { action: "submit", kind: "headless" }, { action: "submit", kind: "headless", script: "x", args: ["a"] }, { action: "wait" }]) {
		const result = await tool.execute("bad", args);
		assert.equal(result.isError, true, JSON.stringify(args));
		assert.match(result.content[0].text, /RUN /);
	}
	assert.equal(hostCalls, 0);
	const badTune = await tool.execute("bad", { action: "tune", op: "status", args: "[1]" });
	assert.equal(badTune.isError, true);
	assert.equal(hostCalls, 0);
	const help = await tool.execute("help", { action: "help" });
	assert.equal(help.isError, false);
	assert.match(help.content[0].text, /action=submit/);
	const submit = await tool.execute("submit", { action: "submit", kind: "render", frames: [1, 2], outdir: "/work/out", engine: "cycles" });
	assert.equal(submit.isError, false, submit.content[0].text);
	assert.match(submit.content[0].text, /^RUN job-new · render · queued/);
	assert.match(submit.content[0].text, /action=wait id=job-new/);
	assert.deepEqual(calls.at(-1).payload, { op: "start", kind: "render", outdir: "/work/out", frames: [1, 2], engine: "cycles" });
	const wait = await tool.execute("wait", { action: "wait", id: "job-tool", timeout_ms: 5 });
	assert.equal(wait.isError, false);
	assert.match(wait.content[0].text, /wait 200ms/);
	assert.match(wait.content[0].text, /wait timeout does not cancel/);
	const collect = await tool.execute("collect", { action: "collect", id: "job-tool", tail: 20 });
	assert.match(collect.content[0].text, /--- stdout ---/);
	assert.match(collect.content[0].text, /line one/);
	assert.match(collect.content[0].text, /warning/);
	assert.match(collect.content[0].text, /frame_0001\.png/);
	assert.match(collect.content[0].text, /stdout log \/jobs\/stdout.log/);
	const cancel = await tool.execute("cancel", { action: "cancel", id: "job-tool" });
	assert.match(cancel.content[0].text, /^RUN cancel ok/);
	const list = await tool.execute("list", { action: "list", state: "running" });
	assert.match(list.content[0].text, /^RUN list · 1 jobs/);
	const perf = await tool.execute("perf", { action: "perf" });
	assert.match(perf.content[0].text, /RUN perf · pending=1/);
	assert.match(formatPerf({ pending: 0, slots: { gpu: { used: 0, total: 1 }, cpu: { used: 0, total: 2 } } }), /gpu 0\/1/);
	const tune = await tool.execute("tune", { action: "tune", op: "status", args: '{"samples":64}' });
	assert.equal(tune.isError, false, tune.content[0].text);
	assert.equal(tune.content[0].text, 'RUN tune status {"engine":"CYCLES","args":{"samples":64}}');
	assert.deepEqual(calls.at(-1), { kind: "perf", caller: { hostId: "host-run", sessionId: "session-run", agentId: "main", role: "main" }, payload: { op: "status", args: { samples: 64 } } });
});

test("Gateway headless jobs run fake background workers through blender_run, persist bounded artifacts and isolate homes", async () => {
	const paths = fixture("headless");
	const spawnCalls = [];
	const spawnImpl = (command, args, options) => {
		const outdir = args[args.indexOf("--") + 1];
		const child = new EventEmitter();
		child.pid = 8200 + spawnCalls.length + 1;
		child.stdout = new EventEmitter();
		child.stderr = new EventEmitter();
		child.kill = () => {};
		spawnCalls.push({ command, args, options, child });
		setImmediate(() => {
			mkdirSync(outdir, { recursive: true });
			writeFileSync(join(outdir, "frame_0001.png"), Buffer.from([137, 80, 78, 71, 1]));
			child.stdout.emit("data", Buffer.from(`worker boot\nHEADLESS ${JSON.stringify({ rendered: 1 })}\n`));
			child.stderr.emit("data", Buffer.from("worker warning\n"));
			child.emit("close", 0, null);
		});
		return child;
	};
	const gateway = makeGateway(paths, { blenderExe: "/opt/fake/blender", spawnImpl });
	await gateway.start();
	const tool = runTool(gateway);
	const outdir = join(paths.root, "worker-out");
	const submitted = await tool.execute("submit", { action: "submit", kind: "headless", script: "print('hello from gateway')", outdir, timeout_ms: 2500, args: '--flag "two words"', env: '{"CUSTOM_FLAG":"on"}', priority: 3 });
	assert.equal(submitted.isError, false, submitted.content[0].text);
	const id = submitted.details.job.id;
	assert.match(submitted.content[0].text, new RegExp(`RUN ${id} · headless`));
	const waited = await tool.execute("wait", { action: "wait", id, timeout_ms: 4000 });
	assert.equal(waited.isError, false, waited.content[0].text);
	assert.equal(waited.details.job.state, "completed");
	assert.equal(waited.details.job.priority, 3);
	assert.equal(waited.details.job.result.exitCode, 0);
	assert.deepEqual(waited.details.job.result.parsed, { rendered: 1 });
	assert.equal(waited.details.job.artifacts.length, 1);
	assert.equal(waited.details.job.artifacts[0], join(outdir, "frame_0001.png"));
	assert.equal(waited.details.job.result.logFiles.stdout, join(paths.agentDir, "blender", "jobs", id, "stdout.log"));
	assert.equal(existsSync(waited.details.job.result.logFiles.stdout), true);
	assert.equal(existsSync(waited.details.job.result.logFiles.stderr), true);
	assert.match(readFileSync(waited.details.job.result.logFiles.stdout, "utf8"), /worker boot/);
	assert.match(readFileSync(waited.details.job.result.logFiles.stderr, "utf8"), /worker warning/);
	assert.equal(spawnCalls[0].child.pid, 8201);
	assert.equal(spawnCalls.length, 1);
	assert.equal(spawnCalls[0].command, "/opt/fake/blender");
	assert.equal(spawnCalls[0].options.detached, true);
	assert.equal(spawnCalls[0].options.stdio[0], "ignore");
	assert.equal(spawnCalls[0].options.env.CUSTOM_FLAG, "on");
	assert.equal(spawnCalls[0].options.env.DSH_RUN_ID, id);
	assert.ok(spawnCalls[0].args.includes("--factory-startup"));
	const collected = await tool.execute("collect", { action: "collect", id, tail: 500 });
	assert.match(collected.content[0].text, /worker boot/);
	assert.match(collected.content[0].text, /frame_0001\.png/);
	const listed = await tool.execute("list", { action: "list", state: "completed" });
	assert.equal(listed.details.jobs.length, 1);
	assert.equal(listed.details.jobs[0].id, id);
	const http = await fetch(`${gateway.url}/job`, { method: "POST", headers: { "Content-Type": "application/json", ...callerHeaders(callerFor(gateway)) }, body: JSON.stringify({ op: "perf" }) });
	assert.equal(http.status, 200);
	const perfBody = await http.json();
	assert.equal(perfBody.ok, true);
	assert.equal(perfBody.perf.byState.completed, 1);
	const unauthorized = await fetch(`${gateway.url}/job`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "list" }) });
	assert.equal(unauthorized.status, 400);
	const foreignPaths = fixture("foreign");
	const foreign = makeGateway(foreignPaths, { blenderExe: "/opt/fake/blender", spawnImpl });
	await foreign.start();
	const foreignTools = runTool(foreign);
	const foreignList = await foreignTools.execute("list", { action: "list" });
	assert.equal(foreignList.details.jobs.length, 0);
	assert.match(foreignList.content[0].text, /0 jobs/);
	const unknown = await foreignTools.execute("status", { action: "status", id });
	assert.equal(unknown.isError, true);
	assert.equal(unknown.details.code, "queue_unknown_job");
	await foreign.stop();
	await gateway.stop();
});

test("Gateway render uses the attached GUI session, collects artifacts, reports failures and tune receipts", async () => {
	const paths = fixture("render");
	let spawnCalls = 0;
	const gateway = makeGateway(paths, {
		blenderExe: "/opt/fake/blender",
		spawnImpl: () => {
			spawnCalls += 1;
			throw new Error("render must never spawn a headless worker");
		},
	});
	await gateway.start();
	const addon = await connectAddon(gateway);
	const caller = callerFor(gateway);
	assert.equal((await gateway.sessionAction(caller, "attach", {})).ok, true);
	const tool = runTool(gateway);
	const outdir = join(paths.root, "render-out");
	addon.renderOutputDir = outdir;
	addon.renderFrames = [2, 3];
	const submitted = await tool.execute("submit", { action: "submit", kind: "render", outdir, frames: [2, 3], resolution: "320x180", samples: 4, engine: "eevee", format: "PNG" });
	assert.equal(submitted.isError, false, submitted.content[0].text);
	const id = submitted.details.job.id;
	const waited = await tool.execute("wait", { action: "wait", id, timeout_ms: 5000 });
	assert.equal(waited.isError, false, waited.content[0].text);
	assert.equal(waited.details.job.state, "completed");
	assert.equal(waited.details.job.kind, "render");
	assert.equal(waited.details.job.result.exitCode, 0);
	assert.equal(waited.details.job.result.parsed.outdir, outdir);
	assert.deepEqual(waited.details.job.result.parsed.frames, [2, 3]);
	assert.deepEqual([...waited.details.job.artifacts].sort(), [join(outdir, "frame_0002.png"), join(outdir, "frame_0003.png")].sort());
	assert.equal(existsSync(waited.details.job.result.logFiles.stdout), true);
	assert.match(readFileSync(waited.details.job.result.logFiles.stdout, "utf8"), /RENDER_DONE/);
	assert.equal(addon.executeCalls.length, 1);
	assert.match(addon.executeCalls[0].code, /_dsh_render_template/);
	assert.match(addon.executeCalls[0].code, /_dsh_render_frames = list\(range\(2, 3 \+ 1\)\)/);
	assert.equal(spawnCalls, 0);
	assert.equal(gateway.jobQueue.perf().byState.completed, 1);
	const collected = await tool.execute("collect", { action: "collect", id, tail: 1000 });
	assert.match(collected.content[0].text, /RENDERED 2,3/);
	assert.match(collected.content[0].text, /frame_0002\.png/);
	addon.perfResult = { engine: "CYCLES", samples: 128, suggestion: "enable denoise" };
	const tuned = await tool.execute("tune", { action: "tune", op: "status", args: { samples: 64 } });
	assert.equal(tuned.isError, false, tuned.content[0].text);
	assert.equal(tuned.details.result.suggestion, "enable denoise");
	assert.match(addon.executeCalls.at(-1).code, /render\.perf/);
	assert.match(addon.executeCalls.at(-1).code, /status/);
	const badOp = await tool.execute("tune", { action: "tune", op: "explode" });
	assert.equal(badOp.isError, true);
	addon.renderMode = "error";
	const failedPaths = join(paths.root, "render-failed");
	addon.renderOutputDir = failedPaths;
	const failedSubmitted = await tool.execute("submit", { action: "submit", kind: "render", outdir: failedPaths, engine: "cycles" });
	const failedWaited = await tool.execute("wait", { action: "wait", id: failedSubmitted.details.job.id, timeout_ms: 5000 });
	assert.equal(failedWaited.isError, false, failedWaited.content[0].text);
	assert.equal(failedWaited.details.job.state, "failed");
	assert.equal(failedWaited.details.job.error.code, "render_failed");
	assert.equal(failedWaited.details.job.error.stage, "render");
	assert.match(failedWaited.details.job.error.root_cause, /RuntimeError: material missing/);
	assert.match(failedWaited.content[0].text, /error\s+render_failed/);
	assert.match(readFileSync(failedWaited.details.job.result.logFiles.stderr, "utf8"), /material missing/i);
	assert.equal(failedWaited.details.job.result.exitCode, null);
	assert.equal(failedWaited.details.job.artifacts.length, 0);
	await gateway.stop();
});

test("Gateway GUI render cancellation aborts the pending request, keeps artifacts, and recovers the session lease", async () => {
	const paths = fixture("cancel");
	const gateway = makeGateway(paths, { blenderExe: "/opt/fake/blender" });
	await gateway.start();
	const addon = await connectAddon(gateway);
	const caller = callerFor(gateway);
	assert.equal((await gateway.sessionAction(caller, "attach", {})).ok, true);
	const tool = runTool(gateway);
	const outdir = join(paths.root, "slow-out");
	addon.renderOutputDir = outdir;
	addon.renderMode = "slow";
	addon.slowDelay = 120;
	const submitted = await tool.execute("submit", { action: "submit", kind: "render", outdir, timeout_ms: 5000 });
	const id = submitted.details.job.id;
	await waitFor(() => addon.executeCalls.length === 1, { label: "render request" });
	const started = Date.now();
	const canceled = await tool.execute("cancel", { action: "cancel", id });
	const elapsed = Date.now() - started;
	assert.equal(canceled.isError, false, canceled.content[0].text);
	assert.equal(canceled.details.canceled, true);
	assert.equal(canceled.details.alreadyFinished, false);
	assert.equal(canceled.details.job.state, "canceled");
	assert.equal(canceled.details.job.result.canceled, true);
	assert.equal(canceled.details.job.result.exitCode, null);
	assert.match(canceled.content[0].text, /RUN cancel ok/);
	assert.ok(elapsed < 1000, `cancel took ${elapsed}ms`);
	const again = await tool.execute("cancel", { action: "cancel", id });
	assert.equal(again.details.alreadyFinished, true);
	assert.match(again.content[0].text, /already terminal canceled/);
	await new Promise((resolve) => setTimeout(resolve, 25));
	assert.equal(addon.executeCalls.length, 1);
	const blockedOut = join(paths.root, "blocked-while-rendering");
	const blocked = await tool.execute("blocked", { action: "submit", kind: "render", outdir: blockedOut, timeout_ms: 5000 });
	assert.equal(blocked.isError, false, blocked.content[0].text);
	const blockedWait = await tool.execute("blocked-wait", { action: "wait", id: blocked.details.job.id, timeout_ms: 5000 });
	assert.equal(blockedWait.details.job.state, "failed");
	assert.equal(blockedWait.details.job.error.code, "py_busy");
	assert.match(blockedWait.content[0].text, /py_busy/);
	assert.equal(addon.executeCalls.length, 1);
	await waitFor(() => gateway.pending.size === 0, { label: "late canceled render reply" });
	const afterLate = await tool.execute("status", { action: "status", id });
	assert.equal(afterLate.details.job.state, "canceled");
	assert.equal(afterLate.details.job.artifacts.length, 0);
	assert.equal(gateway.pending.size, 0);
	addon.renderMode = "ok";
	addon.renderFrames = [1];
	const recoveryOut = join(paths.root, "recovered-out");
	addon.renderOutputDir = recoveryOut;
	const next = await tool.execute("submit", { action: "submit", kind: "render", outdir: recoveryOut, timeout_ms: 5000 });
	const waited = await tool.execute("wait", { action: "wait", id: next.details.job.id, timeout_ms: 5000 });
	assert.equal(waited.isError, false, waited.content[0].text);
	assert.equal(waited.details.job.state, "completed", JSON.stringify(waited.details.job));
	assert.equal(waited.details.job.artifacts.length, 1);
	assert.equal(gateway.pending.size, 0);
	await gateway.stop();
});

test("Gateway render without a ready GUI session fails structured and never falls back to headless", async () => {
	const paths = fixture("no-gui");
	let spawnCalls = 0;
	const gateway = makeGateway(paths, {
		blenderExe: "/opt/fake/blender",
		spawnImpl: () => {
			spawnCalls += 1;
			throw new Error("must not spawn");
		},
	});
	await gateway.start();
	const tool = runTool(gateway);
	const submitted = await tool.execute("submit", { action: "submit", kind: "render", outdir: join(paths.root, "no-gui-out") });
	assert.equal(submitted.isError, false, submitted.content[0].text);
	const waited = await tool.execute("wait", { action: "wait", id: submitted.details.job.id, timeout_ms: 5000 });
	assert.equal(waited.isError, false, waited.content[0].text);
	assert.equal(waited.details.job.state, "failed");
	assert.equal(waited.details.job.error.code, "session_unavailable");
	assert.equal(waited.details.job.error.stage, "session");
	assert.match(waited.details.job.error.fix, /session/i);
	assert.equal(spawnCalls, 0);
	assert.equal(existsSync(join(paths.root, "no-gui-out")), true);
	await gateway.stop();
});
