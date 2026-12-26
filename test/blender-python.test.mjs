import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import { callerForContext } from "../assets/blender/extension.mjs";
import { createBlenderPythonTool, frameDedupe } from "../assets/blender/python-tool.mjs";
import { MAX_INLINE_IMAGE_BYTES, formatActText, parseActOutput, redactSecrets } from "../assets/blender/python-kernel.mjs";
import { PY_WAIT_MAX_MS, SessionRegistry } from "../assets/blender/session.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const running = new Set();
const addons = new Set();
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const MAIN = { hostId: "host-test", sessionId: "session-a", agentId: "main", role: "main" };
const SUB = { hostId: "host-test", sessionId: "session-a", agentId: "sub-1", role: "subagent" };
const OTHER = { hostId: "host-test", sessionId: "session-b", agentId: "main", role: "main" };
const callerHeaders = (caller) => ({ "X-PI-Host-Id": caller.hostId, "X-PI-Session-Id": caller.sessionId, "X-PI-Agent-Id": caller.agentId, "X-PI-Agent-Role": caller.role });
const PY_HARNESS = [
	"import sys, io, json, types, contextlib",
	"runtime = sys.argv[1]",
	"if runtime not in sys.path: sys.path.insert(0, runtime)",
	"bpy = types.ModuleType('bpy')",
	"bpy.data = types.SimpleNamespace(objects=[], meshes=[], materials=[], filepath='')",
	"bpy.context = types.SimpleNamespace(scene=None)",
	"sys.modules['bpy'] = bpy",
	"mathutils = types.ModuleType('mathutils')",
	"mathutils.Vector = lambda value=(0.0, 0.0, 0.0): tuple(value)",
	"sys.modules['mathutils'] = mathutils",
	"real_out = sys.stdout",
	"real_in = sys.stdin",
	"scope = {'__name__': '__main__'}",
	"for line in real_in:",
	"    if not line.strip(): continue",
	"    request = json.loads(line)",
	"    captured = io.StringIO()",
	"    failed = io.StringIO()",
	"    response = {'id': request['id']}",
	"    try:",
	"        with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(failed):",
	"            exec(compile(request['code'], '<fake_addon>', 'exec'), scope)",
	"    except BaseException as exc:",
	"        response['error'] = type(exc).__name__ + ': ' + str(exc)",
	"    response['result'] = captured.getvalue()",
	"    response['stderr'] = failed.getvalue()",
	"    real_out.write(json.dumps(response) + '\\n')",
	"    real_out.flush()",
].join("\n");

after(async () => {
	for (const addon of [...addons]) addon.close();
	await Promise.all([...addons].map((addon) => addon.exited));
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
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-python-${label}-`));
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

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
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
		await sleep(interval);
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

function waitMessage(addon, predicate, label = "message") {
	return waitFor(() => addon.messages.find(predicate), { label, interval: 5 });
}

function handshake(instanceId) {
	return {
		type: "handshake",
		instanceId,
		kind: "user-gui",
		version: "2.1.1",
		protocol: 13,
		project: "Persistent Kernel Fixture",
		capabilities: ["scene.read", "scene.write", "python.eval"],
	};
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

async function connectKernel(gateway, instanceId = "inst-primary") {
	const addon = await dial(gateway.port);
	addons.add(addon);
	addon.instanceId = instanceId;
	addon.executeCount = 0;
	addon.screenshotCalls = [];
	addon.frameBytes = TINY_PNG;
	addon.frameFailure = null;
	addon.nextDelayMs = 0;
	addon.rawText = null;
	addon.replyFailure = false;
	addon.lastWrapper = null;
	const child = spawn("python3", ["-B", "-u", "-c", PY_HARNESS, dirname(gateway.runtimePackageDir)], { stdio: ["pipe", "pipe", "pipe"] });
	const pending = new Map();
	let buffer = "";
	let sequence = 0;
	let stderr = "";
	let exitedResolve;
	addon.exited = new Promise((resolve) => {
		exitedResolve = resolve;
	});
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		buffer += chunk;
		for (;;) {
			const newline = buffer.indexOf("\n");
			if (newline < 0) break;
			const line = buffer.slice(0, newline);
			buffer = buffer.slice(newline + 1);
			if (!line.trim()) continue;
			const response = JSON.parse(line);
			const entry = pending.get(response.id);
			if (!entry) continue;
			pending.delete(response.id);
			if (response.error) entry.reject(new Error(response.error));
			else entry.resolve(response.result);
		}
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	child.on("exit", () => {
		for (const entry of pending.values()) entry.reject(new Error(`fixture kernel exited: ${stderr}`));
		pending.clear();
		exitedResolve();
	});
	addon.close = () => {
		try {
			child.stdin.end();
		} catch {}
		try {
			addon.ws.close();
		} catch {}
	};
	addon.runKernel = (code) => {
		const id = ++sequence;
		return new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject });
			child.stdin.write(`${JSON.stringify({ id, code })}\n`);
		});
	};
	addon.reply = (message, result, status = "success") => {
		addon.send({ status, result, requestId: message.requestId });
	};
	addon.onMessage = async (message) => {
		if (typeof message.requestId !== "string") return;
		if (message.type === "execute_code") {
			addon.executeCount += 1;
			addon.lastWrapper = message.params.code;
			const delay = addon.nextDelayMs;
			addon.nextDelayMs = 0;
			if (delay > 0) await sleep(delay);
			if (addon.replyFailure) {
				addon.send({ status: "error", stage: "addon", code: "internal_error", message: "synthetic addon failure", requestId: message.requestId });
				return;
			}
			if (addon.rawText !== null) {
				addon.reply(message, { executed: true, result: addon.rawText });
				return;
			}
			try {
				const result = await addon.runKernel(message.params.code);
				addon.reply(message, { executed: true, result });
			} catch (error) {
				addon.send({ status: "error", stage: "addon", code: "kernel_fixture_error", message: error.message, requestId: message.requestId });
			}
			return;
		}
		if (message.type === "get_viewport_screenshot") {
			addon.screenshotCalls.push({ ...message.params });
			if (addon.frameFailure === "reply_error") {
				addon.send({ status: "error", stage: "addon", code: "viewport_failed", message: "synthetic capture failure", requestId: message.requestId });
				return;
			}
			if (addon.frameFailure === "result_error") {
				addon.reply(message, { error: "no viewport found" });
				return;
			}
			try {
				writeFileSync(message.params.filepath, addon.frameBytes);
				addon.reply(message, { ok: true, filepath: message.params.filepath, size: addon.frameBytes.length });
			} catch (error) {
				addon.send({ status: "error", stage: "addon", code: "write_failed", message: error.message, requestId: message.requestId });
			}
		}
	};
	addon.send(handshake(instanceId));
	const ok = await waitMessage(addon, (message) => message.type === "handshake_ok");
	addon.send(settingsAck(ok.settings));
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === instanceId && instance.ready), { label: "addon readiness" });
	return addon;
}

function registryHarness() {
	let now = 1000;
	let instances = [{ instanceId: "inst-1", kind: "user-gui", ready: true }];
	const registry = new SessionRegistry({ listInstances: () => instances, now: () => now });
	return {
		registry,
		advance(ms) {
			now += ms;
		},
		setInstances(next) {
			instances = next;
		},
	};
}

test("session registry serializes Python with wait_ms bounded waits and timeout lock retention", async () => {
	const { registry, advance, setInstances } = registryHarness();
	const sessionId = "user-gui:inst-1";
	assert.equal(registry.attach(MAIN, {}).ok, true);
	assert.equal(registry.attach(SUB, {}).ok, true);
	assert.equal(PY_WAIT_MAX_MS, 5000);
	const first = await registry.beginPy(MAIN, sessionId, 0);
	assert.deepEqual(first, { ok: true, sessionId });
	assert.equal(registry.status(MAIN, sessionId).session.activePy.holder.agentId, "main");
	const reentrant = await registry.beginPy(MAIN, sessionId, 0);
	assert.equal(reentrant.ok, false);
	assert.equal(reentrant.code, "py_busy");
	assert.equal(reentrant.evidence.holder.agentId, "main");
	assert.equal(reentrant.evidence.retryAfterMs, 250);
	const noScope = await registry.beginPy(SUB, sessionId, 0);
	assert.equal(noScope.ok, false);
	assert.equal(noScope.code, "py_busy");
	registry.grant(MAIN, sessionId, ["exclusive"], SUB);
	const waiting = registry.beginPy(SUB, sessionId, 2000);
	await sleep(35);
	assert.equal(registry.timeoutPy(MAIN, sessionId).ok, false);
	assert.equal(registry.endPy(MAIN, sessionId).released, true);
	const acquired = await waiting;
	assert.equal(acquired.ok, true);
	advance(45000);
	assert.equal((await registry.beginPy(MAIN, sessionId, 0)).code, "py_busy");
	assert.equal(registry.status(MAIN, sessionId).session.activePy.holder.agentId, "sub-1");
	assert.equal((await registry.timeoutPy(SUB, sessionId)).code, "py_still_running");
	const foreignEnd = registry.endPy(MAIN, sessionId);
	assert.equal(foreignEnd.ok, true);
	assert.equal(registry.endPy(SUB, sessionId).released, false);
	await registry.beginPy(MAIN, sessionId, 0);
	const timedOut = registry.timeoutPy(MAIN, sessionId);
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.code, "py_still_running");
	assert.equal(timedOut.evidence.holder.agentId, "main");
	assert.equal(timedOut.evidence.retryAfterMs, 500);
	assert.equal((await registry.beginPy(MAIN, sessionId, 5)).code, "py_busy");
	assert.equal(registry.timeoutPy(SUB, sessionId).running, false);
	setInstances([]);
	registry.prune();
	assert.equal(registry.status(MAIN, sessionId).session.activePy, null);
});

test("formatting keeps reference truncation and secret redaction", () => {
	const secret = "sk-abcdefghijklmnop";
	const raw = `Traceback (most recent call last):\n  File "C:/secret.py", line 1\n${secret}\nBearer abcdefghijkl\npassword=hunter2`;
	const redacted = redactSecrets(raw);
	assert.equal(redacted.includes("Traceback"), false);
	assert.equal(redacted.includes("secret.py"), false);
	assert.equal(redacted.includes(secret), false);
	assert.equal(redacted.includes("abcdefghijkl"), false);
	assert.equal(redacted.includes("hunter2"), false);
	assert.equal(redactSecrets("x".repeat(2000)).length, 600);
	const long = "z".repeat(7000);
	const lines = formatActText({ ok: true, ms: 12, mainThreadMs: 1400, stdout: long, stderr: long, traceback: long });
	assert.equal(lines[0], "PY ok · 12ms");
	assert.match(lines[1], /主线程约 1400ms/);
	assert.equal(lines[2].startsWith("stderr: "), true);
	assert.equal(lines[2].length, "stderr: ".length + 600);
	assert.equal(lines[3], "--- traceback ---\n" + "z".repeat(600));
	assert.equal(lines[4], "stdout: " + "z".repeat(600));
	const unchanged = parseActOutput({ executed: true, result: "plain addon output without a marker" });
	assert.equal(unchanged.ok, true);
	assert.equal(unchanged.marker_missing, true);
	assert.equal(unchanged.stdout, "plain addon output without a marker");
	const success = parseActOutput({ result: 'DSH_ACT_OK {"stdout":"ok\\n","stderr":"","epoch":{"objects":0}}' });
	assert.equal(success.ok, true);
	assert.equal(success.stdout, "ok\n");
	assert.equal(success.sceneEpoch.objects, 0);
	const failure = parseActOutput({ result: 'DSH_ACT_ERR {"error":"ValueError: bad","traceback":"tb","stdout":"before","stderr":"warn","epoch":{}}' });
	assert.equal(failure.ok, false);
	assert.equal(failure.error, "ValueError: bad");
	assert.equal(failure.errorKind, "execution");
	assert.equal(failure.executed, true);
});

test("blender_py persists a namespace per owned GUI kernel and handles reset lifecycle errors and output", async () => {
	const paths = fixture("kernel");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectKernel(gateway);
	const tool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: () => MAIN });
	assert.equal(tool.name, "blender_py");
	assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ["code", "file", "force", "max_size", "see", "session_id", "wait_ms"]);
	const unattached = await tool.execute("p0", { code: "x = 1", see: false });
	assert.equal(unattached.isError, true);
	assert.match(unattached.content[0].text, /session_unavailable/);
	assert.match(unattached.content[0].text, /attach/);
	assert.equal(addon.executeCount, 0);
	const invalid = await tool.execute("p00", { see: false });
	assert.equal(invalid.isError, true);
	assert.match(invalid.content[0].text, /invalid_params/);
	assert.equal(addon.executeCount, 0);
	assert.equal((await gateway.sessionAction(MAIN, "attach", {})).ok, true);
	const first = await tool.execute("p1", { code: "counter = 1\nname = 'kernel'\nprint('alpha', counter)", see: false });
	assert.equal(first.isError, false);
	assert.match(first.content[0].text, /^PY ok · \d+ms/);
	assert.match(first.content[0].text, /stdout: alpha 1/);
	assert.equal(first.details.ok, true);
	assert.equal(first.details.stdout, "alpha 1\n");
	assert.equal(first.details.executed, true);
	assert.equal(first.details.marker_missing, false);
	const second = await tool.execute("p2", { code: "counter += 2\nprint(name, counter)", see: false });
	assert.equal(second.isError, false);
	assert.match(second.content[0].text, /stdout: kernel 3/);
	const error = await tool.execute("p3", { code: "print('before error')\nraise ValueError('boom')", see: false });
	assert.equal(error.isError, true);
	assert.match(error.content[0].text, /py_error/);
	assert.match(error.content[0].text, /ValueError: boom/);
	assert.match(error.content[0].text, /next_action:/);
	assert.equal(error.details.ok, false);
	assert.equal(error.details.error, "ValueError: boom");
	assert.equal(error.details.stdout, "before error\n");
	assert.match(error.details.traceback, /ValueError: boom/);
	assert.equal(error.details.errorKind, "execution");
	const afterError = await tool.execute("p4", { code: "print(counter)", see: false });
	assert.match(afterError.content[0].text, /stdout: 3/);
	const stderr = await tool.execute("p5", { code: "import sys\nprint('warning line', file=sys.stderr)\nprint('visible')", see: false });
	assert.match(stderr.content[0].text, /stderr: warning line/);
	assert.match(stderr.content[0].text, /stdout: visible/);
	const secrets = await tool.execute("p6", { code: "print('sk-abcdefghijklmnop Bearer abcdefghijkl password=hunter2')", see: false });
	assert.equal(secrets.isError, false);
	assert.equal(secrets.content[0].text.includes("sk-abcdefghijklmnop"), false);
	assert.equal(secrets.content[0].text.includes("Bearer abcdefghijkl"), false);
	assert.equal(secrets.content[0].text.includes("hunter2"), false);
	const truncated = await tool.execute("p7", { code: "print('q' * 20000)", see: false });
	assert.equal(truncated.isError, false);
	assert.equal(truncated.content[0].text.includes("q".repeat(700)), false);
	assert.equal(truncated.details.stdout.length, 16000);
	const script = join(paths.root, "fixture-script.py");
	writeFileSync(script, "runs += 1\nprint('file run', runs)\n");
	const seeded = await tool.execute("p8", { code: "runs = 0", see: false });
	assert.equal(seeded.isError, false);
	const fileRun = await tool.execute("p9", { file: script, see: false });
	assert.equal(fileRun.isError, false, fileRun.content[0].text);
	assert.match(fileRun.content[0].text, /stdout: file run 1/);
	const fileAgain = await tool.execute("p10", { file: script, see: false });
	assert.match(fileAgain.content[0].text, /stdout: file run 2/);
	addon.rawText = "plain addon output without a kernel marker";
	const missing = await tool.execute("p11", { code: "print('ignored by fake raw addon')", see: false });
	assert.equal(missing.isError, false);
	assert.equal(missing.details.marker_missing, true);
	assert.match(missing.content[0].text, /plain addon output/);
	addon.rawText = null;
	const reset = await gateway.resetPythonKernel(MAIN, {});
	assert.equal(reset.ok, true);
	assert.equal(reset.reset, true);
	const lost = await tool.execute("p12", { code: "print(counter)", see: false });
	assert.equal(lost.isError, true);
	assert.match(lost.content[0].text, /NameError/);
	assert.equal(lost.details.stdout, "");
	const fresh = await tool.execute("p13", { code: "print('fresh')", see: false });
	assert.match(fresh.content[0].text, /stdout: fresh/);
	addon.replyFailure = true;
	const addonFailed = await tool.execute("p14", { code: "print('never')", see: false });
	assert.equal(addonFailed.isError, true);
	assert.match(addonFailed.content[0].text, /py_error/);
	assert.match(addonFailed.content[0].text, /synthetic addon failure/);
	assert.equal(gateway.sessions.status(MAIN, "user-gui:inst-primary").session.activePy, null);
	addon.replyFailure = false;
	const recovered = await tool.execute("p15", { code: "print('recovered')", see: false });
	assert.equal(recovered.isError, false);
	assert.match(recovered.content[0].text, /stdout: recovered/);
	const released = await gateway.sessionAction(MAIN, "release", { sessionId: "user-gui:inst-primary" });
	assert.equal(released.ok, true);
	assert.equal((await gateway.sessionAction(MAIN, "attach", {})).ok, true);
	const isolatedAfterRelease = await tool.execute("p16", { code: "print('fresh' in globals())", see: false });
	assert.equal(isolatedAfterRelease.isError, false);
	assert.match(isolatedAfterRelease.content[0].text, /stdout: False/);
	const secondAddon = await connectKernel(gateway, "inst-second");
	const otherAttach = await gateway.sessionAction(OTHER, "attach", { instanceId: "inst-second" });
	assert.equal(otherAttach.ok, true);
	const otherWrite = await gateway.actAction(OTHER, { sessionId: "user-gui:inst-second", code: "token = 41\nprint('second')", py: true });
	assert.equal(otherWrite.ok, true);
	const otherRead = await gateway.actAction(OTHER, { sessionId: "user-gui:inst-second", code: "token += 1\nprint(token)", py: true });
	assert.equal(otherRead.ok, true);
	assert.equal(otherRead.stdout, "42\n");
	const firstStillIsolated = await tool.execute("p17", { code: "print('token' in globals())", see: false });
	assert.match(firstStillIsolated.content[0].text, /stdout: False/);
	assert.equal(secondAddon.executeCount > 0, true);
	assert.equal(gateway.sessions.status(OTHER, "user-gui:inst-second").session.instanceId, "inst-second");
});

test("a new owner after owner TTL expiry receives a fresh kernel namespace", async () => {
	const paths = fixture("owner-isolation");
	const gateway = makeGateway(paths);
	await gateway.start();
	await connectKernel(gateway);
	const mainTool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: () => MAIN });
	const otherTool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: () => OTHER });
	assert.equal((await gateway.sessionAction(MAIN, "attach", {})).ok, true);
	const seeded = await mainTool.execute("o1", { code: "owned_secret = 'old-owner-only'\nprint('seeded')", see: false });
	assert.equal(seeded.isError, false, seeded.content[0].text);
	const session = gateway.sessions.getSession("user-gui:inst-primary");
	const generation = session.kernelGeneration;
	session.owner.heartbeatAt -= 130000;
	gateway.sessions.prune();
	assert.equal(session.owner, null);
	assert.equal(session.kernelGeneration, generation + 1);
	assert.equal((await gateway.sessionAction(OTHER, "attach", {})).ok, true);
	const fresh = await otherTool.execute("o2", { code: "print('owned_secret' in globals())\nprint('new owner')", see: false });
	assert.equal(fresh.isError, false, fresh.content[0].text);
	assert.match(fresh.content[0].text, /stdout: False\nnew owner/);
	const denied = await mainTool.execute("o3", { code: "print(owned_secret)", see: false });
	assert.equal(denied.isError, true);
	assert.match(denied.content[0].text, /session_in_use/);
});

test("a real pi child session attaches to its parent session and runs Python only after an exclusive grant", async () => {
	const paths = fixture("derived-child");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectKernel(gateway);
	const parent = { ...MAIN, hostId: gateway.paths.hostId };
	const childContext = { sessionManager: { getSessionId: () => "pi-child-1", getHeader: () => ({ type: "session", id: "pi-child-1", parentSession: MAIN.sessionId }) } };
	const child = callerForContext(childContext, gateway);
	assert.deepEqual(child, { hostId: gateway.paths.hostId, sessionId: MAIN.sessionId, agentId: "pi-child-1", role: "subagent" });
	const parentTool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: () => parent });
	const childTool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: (ctx, host) => callerForContext(ctx, host) });
	assert.equal((await gateway.sessionAction(parent, "attach", {})).ok, true);
	const seeded = await parentTool.execute("c1", { code: "shared_scene_value = 7\nprint('parent seeded')", see: false });
	assert.equal(seeded.isError, false, seeded.content[0].text);
	const unattached = await childTool.execute("c2", { code: "print(shared_scene_value)", see: false }, undefined, undefined, childContext);
	assert.equal(unattached.isError, true);
	assert.match(unattached.content[0].text, /session_in_use/);
	assert.equal((await gateway.sessionAction(child, "attach", {})).ok, true);
	const ungranted = await childTool.execute("c3", { code: "print(shared_scene_value)", see: false }, undefined, undefined, childContext);
	assert.equal(ungranted.isError, true);
	assert.match(ungranted.content[0].text, /scope_required/);
	assert.equal(addon.executeCount, 1);
	const granted = await gateway.sessionAction(parent, "grant", { sessionId: "user-gui:inst-primary", scopes: ["exclusive"], targetAgentId: "pi-child-1" });
	assert.equal(granted.ok, true, granted.message);
	const childRun = await childTool.execute("c4", { code: "shared_scene_value += 1\nprint('child sees', shared_scene_value)", see: false }, undefined, undefined, childContext);
	assert.equal(childRun.isError, false, childRun.content[0].text);
	assert.match(childRun.content[0].text, /stdout: child sees 8/);
	assert.equal(addon.executeCount, 2);
	assert.equal((await gateway.sessionAction(parent, "revoke", { sessionId: "user-gui:inst-primary", grantId: granted.grant.id })).ok, true);
	const revoked = await childTool.execute("c5", { code: "print('should not run')", see: false }, undefined, undefined, childContext);
	assert.equal(revoked.isError, true);
	assert.match(revoked.content[0].text, /scope_required/);
	const parentRun = await parentTool.execute("c6", { code: "print('parent still owns', shared_scene_value)", see: false });
	assert.equal(parentRun.isError, false, parentRun.content[0].text);
	assert.match(parentRun.content[0].text, /stdout: parent still owns 8/);
});

test("blender_py enforces grants and the per-session mutex including wait and timeout retention", async () => {
	const paths = fixture("locks");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectKernel(gateway);
	const tool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: () => MAIN });
	const sessionId = "user-gui:inst-primary";
	await gateway.sessionAction(MAIN, "attach", {});
	await gateway.sessionAction(SUB, "attach", {});
	const denied = await gateway.actAction(SUB, { code: "print('sub')", py: true });
	assert.equal(denied.ok, false);
	assert.equal(denied.code, "scope_required");
	assert.equal(addon.executeCount, 0);
	const grant = await gateway.sessionAction(MAIN, "grant", { sessionId, scopes: ["exclusive"], targetAgentId: "sub-1" });
	assert.equal(grant.ok, true);
	const subRun = await gateway.actAction(SUB, { code: "print('sub granted')", py: true });
	assert.equal(subRun.ok, true);
	assert.equal(subRun.stdout, "sub granted\n");
	assert.equal((await gateway.sessionAction(MAIN, "revoke", { sessionId })).ok, true);
	addon.nextDelayMs = 180;
	const started = Date.now();
	const running = tool.execute("l1", { code: "busy = 'done'\nprint('first')", see: false });
	await waitFor(() => addon.executeCount >= 2, { label: "first python request reached addon" });
	const busy = await tool.execute("l2", { code: "print('overlap')", see: false });
	assert.equal(busy.isError, true);
	assert.match(busy.content[0].text, /py_busy/);
	assert.match(busy.content[0].text, /retry after/i);
	assert.equal(busy.details.code, "py_busy");
	assert.equal(busy.details.evidence.holder.agentId, "main");
	const subBusy = await gateway.actAction(SUB, { code: "print('sub overlap')", py: true });
	assert.equal(subBusy.ok, false);
	assert.equal(subBusy.code, "py_busy");
	const waited = tool.execute("l3", { code: "print(busy)", see: false, wait_ms: 2000 });
	const [first, second] = await Promise.all([running, waited]);
	assert.equal(first.isError, false);
	assert.match(first.content[0].text, /stdout: first/);
	assert.equal(second.isError, false);
	assert.match(second.content[0].text, /stdout: done/);
	assert.equal(Date.now() - started >= 150, true);
	assert.equal(gateway.sessions.status(MAIN, sessionId).session.activePy, null);
	addon.nextDelayMs = 260;
	const timedOut = await gateway.actAction(MAIN, { code: "print('late')", py: true, timeoutMs: 70 });
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.code, "py_still_running");
	assert.equal(timedOut.stage, "session");
	assert.equal(timedOut.evidence.holder.agentId, "main");
	assert.equal(timedOut.evidence.retryAfterMs, 500);
	const active = gateway.sessions.status(MAIN, sessionId).session.activePy;
	assert.equal(active.holder.agentId, "main");
	const sameHolderRetry = await gateway.actAction(MAIN, { code: "print('same')", py: true });
	assert.equal(sameHolderRetry.ok, false);
	assert.equal(sameHolderRetry.code, "py_busy");
	assert.equal((await gateway.sessionAction(MAIN, "release", { sessionId })).ok, true);
	assert.equal(gateway.sessions.status(MAIN, sessionId).session.activePy, null);
	assert.equal((await gateway.sessionAction(MAIN, "attach", {})).ok, true);
	addon.nextDelayMs = 90;
	const recovered = await tool.execute("l4", { code: "print('after timeout release')", see: false });
	assert.equal(recovered.isError, false);
	assert.match(recovered.content[0].text, /stdout: after timeout release/);
});

test("blender_py see callback returns a bounded inline image or durable path with dedupe and failure isolation", async () => {
	const paths = fixture("frames");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectKernel(gateway);
	const tool = createBlenderPythonTool({ ensureHost: async () => gateway, callerFor: () => MAIN });
	await gateway.sessionAction(MAIN, "attach", {});
	const first = await tool.execute("f1", { code: "print('captured')" });
	assert.equal(first.isError, false);
	assert.equal(first.content.length, 2);
	assert.equal(first.content[0].type, "text");
	assert.equal(first.content[1].type, "image");
	assert.equal(first.content[1].mimeType, "image/png");
	assert.equal(first.content[1].data, TINY_PNG.toString("base64"));
	const hash = createHash("md5").update(TINY_PNG).digest("hex").slice(0, 8);
	assert.match(first.content[0].text, /SEE 560px · \d+ms · hash [0-9a-f]{8}/);
	assert.equal(addon.screenshotCalls.length, 1);
	assert.equal(addon.screenshotCalls[0].max_size, 560);
	assert.equal(addon.screenshotCalls[0].format, "png");
	assert.equal(existsSync(first.details.frame.path), true);
	assert.deepEqual(readFileSync(first.details.frame.path), TINY_PNG);
	assert.equal(first.details.frame.hash, hash);
	assert.equal(first.details.frame.inline, true);
	const duplicate = await tool.execute("f2", { code: "print('same frame')" });
	assert.equal(duplicate.content.length, 1);
	assert.match(duplicate.content[0].text, /与上一张完全相同/);
	assert.match(duplicate.content[0].text, /force:true/);
	assert.equal(duplicate.details.frame.duplicate, true);
	assert.equal(duplicate.details.frame.inline, false);
	const forced = await tool.execute("f3", { code: "print('forced')", force: true });
	assert.equal(forced.content.length, 2);
	assert.equal(forced.content[1].type, "image");
	const resized = await tool.execute("f4", { code: "print('smaller')", max_size: 10 });
	assert.equal(resized.content.length, 2);
	assert.equal(addon.screenshotCalls.at(-1).max_size, 120);
	const hugeSize = await tool.execute("f5", { code: "print('bigger')", max_size: 99999 });
	assert.equal(hugeSize.content.length, 2);
	assert.equal(addon.screenshotCalls.at(-1).max_size, 1600);
	const withoutSee = await tool.execute("f6", { code: "print('no capture')", see: false });
	assert.equal(withoutSee.content.length, 1);
	const callsBefore = addon.screenshotCalls.length;
	await tool.execute("f7", { code: "print('still no capture')", see: false });
	assert.equal(addon.screenshotCalls.length, callsBefore);
	const large = Buffer.concat([TINY_PNG, Buffer.alloc(MAX_INLINE_IMAGE_BYTES, 0x61)]);
	addon.frameBytes = large;
	const oversized = await tool.execute("f8", { code: "print('oversized frame')", max_size: 700 });
	assert.equal(oversized.isError, false);
	assert.equal(oversized.content.length, 1);
	assert.equal(JSON.stringify(oversized.content).includes(large.toString("base64").slice(0, 80)), false);
	assert.equal(oversized.details.frame.inline, false);
	assert.equal(oversized.details.frame.bytes, large.byteLength);
	assert.equal(existsSync(oversized.details.frame.path), true);
	assert.deepEqual(readFileSync(oversized.details.frame.path), large);
	assert.match(oversized.content[0].text, new RegExp(oversized.details.frame.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.match(oversized.content[0].text, /inline budget/);
	assert.equal(oversized.details.frame.duplicate, false);
	const callsAfterOversized = addon.screenshotCalls.length;
	const oversizedAgain = await tool.execute("f8b", { code: "print('still oversized')", max_size: 700 });
	assert.equal(oversizedAgain.isError, false);
	assert.equal(oversizedAgain.content.length, 1);
	assert.equal(oversizedAgain.details.frame.duplicate, false);
	assert.equal(oversizedAgain.details.frame.inline, false);
	assert.equal(oversizedAgain.details.frame.bytes, large.byteLength);
	assert.notEqual(oversizedAgain.details.frame.path, oversized.details.frame.path);
	assert.equal(existsSync(oversizedAgain.details.frame.path), true);
	assert.deepEqual(readFileSync(oversizedAgain.details.frame.path), large);
	assert.match(oversizedAgain.content[0].text, /inline budget/);
	assert.match(oversizedAgain.content[0].text, new RegExp(oversizedAgain.details.frame.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.equal(JSON.stringify(oversizedAgain.content).includes(large.toString("base64").slice(0, 80)), false);
	assert.equal(addon.screenshotCalls.length, callsAfterOversized + 1);
	addon.frameBytes = TINY_PNG;
	for (const failure of ["result_error", "reply_error"]) {
		addon.frameFailure = failure;
		const result = await tool.execute(`f9-${failure}`, { code: "print('script survives')", max_size: 640, force: true });
		assert.equal(result.isError, false);
		assert.equal(result.content.length, 1);
		assert.match(result.content[0].text, /PY ok/);
		assert.match(result.content[0].text, /script survives/);
		assert.match(result.content[0].text, /frame unavailable/);
		assert.equal(result.details.frame, null);
		assert.equal(gateway.sessions.status(MAIN, "user-gui:inst-primary").session.activePy, null);
	}
	addon.frameFailure = null;
	const reset = await gateway.resetPythonKernel(MAIN);
	assert.equal(reset.ok, true);
	const afterReset = await tool.execute("f10-reset", { code: "print('fresh inline after reset')" });
	assert.equal(afterReset.isError, false, afterReset.content[0].text);
	assert.equal(afterReset.content.length, 2);
	assert.equal(afterReset.content[1].type, "image");
	assert.equal(afterReset.details.frame.duplicate, false);
	assert.equal(afterReset.details.frame.inline, true);
	const callsBeforeHttp = addon.screenshotCalls.length;
	const anonymousFrame = await fetch(`http://127.0.0.1:${gateway.port}/frame.png?size=777&instanceId=inst-primary`);
	assert.equal(anonymousFrame.status, 403);
	assert.equal((await anonymousFrame.json()).code, "caller_identity_required");
	const foreignFrame = await fetch(`http://127.0.0.1:${gateway.port}/frame.png?size=777&instanceId=inst-primary`, { headers: callerHeaders(OTHER) });
	assert.equal(foreignFrame.status, 409);
	assert.equal((await foreignFrame.json()).code, "session_in_use");
	assert.equal(addon.screenshotCalls.length, callsBeforeHttp);
	const response = await fetch(`http://127.0.0.1:${gateway.port}/frame.png?size=777&instanceId=inst-primary`, { headers: callerHeaders(MAIN) });
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("content-type"), "image/png");
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(Buffer.from(await response.arrayBuffer()), TINY_PNG);
	assert.equal(addon.screenshotCalls.at(-1).max_size, 777);
	const missingFallback = frameDedupe(new Map(), "py-see:560", "abcd1234", false);
	assert.equal(missingFallback.duplicate, false);
});

test("HTTP /act uses the same persistent gated kernel and reset path", async () => {
	const paths = fixture("http");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectKernel(gateway);
	const headers = { "content-type": "application/json", ...callerHeaders(MAIN) };
	const post = async (body, requestHeaders = headers) => {
		const response = await fetch(`http://127.0.0.1:${gateway.port}/act`, { method: "POST", headers: requestHeaders, body: JSON.stringify(body) });
		return { status: response.status, body: await response.json() };
	};
	const anonymous = await post({ code: "print(1)", py: true }, { "content-type": "application/json" });
	assert.equal(anonymous.status, 400);
	assert.equal(anonymous.body.code, "caller_identity_required");
	const noSession = await post({ code: "print(1)", py: true });
	assert.equal(noSession.body.ok, false);
	assert.equal(noSession.body.code, "session_unavailable");
	assert.equal(addon.executeCount, 0);
	await gateway.sessionAction(MAIN, "attach", {});
	const first = await post({ code: "http_state = 'kept'\nprint('over http')", py: true });
	assert.equal(first.status, 200);
	assert.equal(first.body.ok, true);
	assert.equal(first.body.stdout, "over http\n");
	assert.equal(first.body.sessionId, "user-gui:inst-primary");
	const second = await post({ code: "print(http_state)", py: true });
	assert.equal(second.body.ok, true);
	assert.equal(second.body.stdout, "kept\n");
	const reset = await post({ reset: true, py: true });
	assert.equal(reset.status, 200);
	assert.equal(reset.body.ok, true);
	assert.equal(reset.body.reset, true);
	const gone = await post({ code: "print(http_state)", py: true });
	assert.equal(gone.body.ok, false);
	assert.match(gone.body.error, /NameError/);
});
