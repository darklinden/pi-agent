import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { HeadlessJobExecutor, normalizeHeadlessRequest, tokenizeCommandArgs } from "../assets/blender/job-executors.mjs";
import { buildHeadlessWrapper, frameRange, planEngine, resolveRenderOutput, scanArtifacts, collectArtifacts, HeadlessParamError } from "../assets/blender/job-args.mjs";
import { ProcessSupervisor, createProcessSupervisor } from "../assets/blender/process-supervisor.mjs";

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
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-workers-${label}-`));
	fixtures.add(root);
	return root;
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeChild extends EventEmitter {
	constructor(pid) {
		super();
		this.pid = pid;
		this.stdout = new EventEmitter();
		this.stderr = new EventEmitter();
		this.signals = [];
	}
	kill(signal) {
		this.signals.push(signal);
		return true;
	}
}

test("process supervisor bounds logs, captures exit and marks nonzero codes", async () => {
	const children = [];
	const specs = [];
	const supervisor = createProcessSupervisor({
		now: () => 100,
		spawnImpl: (command, args, options) => {
			const child = new FakeChild(4001);
			children.push(child);
			specs.push({ command, args, options });
			return child;
		},
	});
	const handle = supervisor.start({ command: "/fake/blender", args: ["-b", "--version"], env: { A: "1" }, cwd: "/work", logCap: 24, timeoutMs: 5000 });
	assert.equal(handle.pid, 4001);
	assert.equal(specs[0].command, "/fake/blender");
	assert.deepEqual(specs[0].args, ["-b", "--version"]);
	assert.equal(specs[0].options.detached, process.platform !== "win32");
	assert.equal(specs[0].options.stdio[0], "ignore");
	children[0].stdout.emit("data", Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz"));
	children[0].stderr.emit("data", "warning\n");
	children[0].emit("close", 7, null);
	const result = await handle.done;
	assert.equal(result.code, 7);
	assert.equal(result.signal, null);
	assert.equal(result.stdout, "cdefghijklmnopqrstuvwxyz");
	assert.equal(result.stderr, "warning\n");
	assert.equal(result.canceled, false);
	assert.equal(result.timedOut, false);
	assert.equal(result.failure, null);
});

test("process supervisor timeout and cancel invoke tree termination and settle after close", async () => {
	const children = [];
	const killed = [];
	const supervisor = new ProcessSupervisor({
		spawnImpl: () => {
			const child = new FakeChild(5000 + children.length);
			children.push(child);
			return child;
		},
		killTreeImpl: async (pid) => {
			killed.push(pid);
			const child = children.find((item) => item.pid === pid);
			setImmediate(() => child.emit("close", null, "SIGKILL"));
		},
		now: () => 1000,
	});
	const timed = supervisor.start({ command: "/fake/blender", args: [], timeoutMs: 20 });
	const timedResult = await timed.done;
	assert.equal(timedResult.timedOut, true);
	assert.equal(timedResult.canceled, false);
	assert.equal(timedResult.code, null);
	assert.equal(timedResult.signal, "SIGKILL");
	assert.equal(timedResult.failure.code, "spawn_timeout");
	assert.deepEqual(killed, [5000]);
	const cancelable = supervisor.start({ command: "/fake/blender", args: [], timeoutMs: 5000 });
	const canceling = cancelable.cancel();
	const canceled = await canceling;
	assert.equal(canceled.canceled, true);
	assert.equal(canceled.timedOut, false);
	assert.equal(await cancelable.cancel(), canceled);
	assert.deepEqual(killed, [5000, 5001]);
});

test("process supervisor classifies spawn errors without waiting for close", async () => {
	const child = new FakeChild(undefined);
	const supervisor = createProcessSupervisor({
		spawnImpl: () => child,
		now: () => 0,
	});
	const handle = supervisor.start({ command: "/missing/blender", args: [], timeoutMs: 5000 });
	const error = Object.assign(new Error("spawn /missing/blender ENOENT"), { code: "ENOENT" });
	child.emit("error", error);
	const result = await handle.done;
	assert.equal(result.code, null);
	assert.equal(result.failure.code, "spawn_executable_missing");
	assert.equal(result.failure.evidence.command, "/missing/blender");
	assert.equal(result.failure.evidence.code, "ENOENT");
});

test("orphan reaping requires a verified executable identity and counts only terminated entries", async () => {
	const root = fixture("reap");
	const pidFile = join(root, "orphans.json");
	writeFileSync(pidFile, JSON.stringify({ pids: [{ pid: 9101, command: "/fake/blender" }, { pid: 9102, command: "/fake/blender" }, { pid: 9103, command: "/other/blender" }] }));
	const killed = [];
	const supervisor = new ProcessSupervisor({
		pidFile,
		verifyProcessImpl: (entry) => entry.pid !== 9103,
		killTreeImpl: async (pid) => {
			killed.push(pid);
			if (pid === 9101) throw Object.assign(new Error("permission denied"), { code: "EPERM" });
		},
	});
	assert.equal(await supervisor.reapOrphans(), 1);
	assert.deepEqual(killed, [9101, 9102]);
	assert.equal(existsSync(pidFile), false);
	await supervisor.dispose();
});

test("real POSIX process-group cancel kills a shell worker and its child", { skip: process.platform === "win32" }, async () => {
	const root = fixture("tree");
	const pidFile = join(root, "child.pid");
	const supervisor = new ProcessSupervisor({ disposeTimeoutMs: 500 });
	const handle = supervisor.start({
		command: "/bin/sh",
		args: ["-c", 'sleep 30 & echo $! > "$1"; wait', "sh", pidFile],
		timeoutMs: 10000,
		logCap: 4096,
	});
	let childPid = null;
	for (let index = 0; index < 100; index++) {
		if (existsSync(pidFile)) {
			childPid = Number(readFileSync(pidFile, "utf8").trim());
			if (Number.isInteger(childPid) && childPid > 0) break;
		}
		await tick(10);
	}
	assert.ok(childPid > 0, "grandchild pid should be recorded");
	process.kill(childPid, 0);
	const result = await handle.cancel();
	assert.equal(result.canceled, true);
	let shellAlive = true;
	for (let index = 0; index < 40; index++) {
		try {
			process.kill(childPid, 0);
			await tick(10);
		} catch {
			shellAlive = false;
			break;
		}
	}
	assert.equal(shellAlive, false, "process group child must be terminated");
	assert.throws(() => process.kill(handle.pid, 0));
	await supervisor.dispose();
});

test("headless argument normalization supports aliases, quoting and rejects malformed input", () => {
	assert.deepEqual(tokenizeCommandArgs('--flag "two words" \'single quoted\' plain\\ value ""'), ["--flag", "two words", "single quoted", "plain value", ""]);
	assert.throws(() => tokenizeCommandArgs('"unterminated'), (error) => error instanceof HeadlessParamError && error.field === "args");
	const normalized = normalizeHeadlessRequest({ kind: "headless", script: "print(1)", scriptFile: undefined, timeoutMs: "2500", outDir: "/work/out", factoryStartup: "false", includeNoise: true, outJson: "/work/result.json", args: '--a "b c"', env: '{"X":"1","N":2}', gpu: true });
	assert.equal(normalized.timeout_ms, 2500);
	assert.equal(normalized.factory_startup, false);
	assert.equal(normalized.include_noise, true);
	assert.equal(normalized.out_json, "/work/result.json");
	assert.equal(normalized.outdir, "/work/out");
	assert.deepEqual(normalized.args, ["--a", "b c"]);
	assert.deepEqual(normalized.env, { X: "1", N: "2" });
	assert.equal(normalized.gpu, true);
	assert.equal(normalizeHeadlessRequest({ script: "x", script_file: "a.py" }).script_file, "a.py");
	assert.equal(normalizeHeadlessRequest({ file: "scene.py" }).script_file, "scene.py");
	assert.equal(normalizeHeadlessRequest({ file: "scene.blend" }).script_file, null);
	for (const [input, field] of [
		[{ script: "x", timeoutMs: 1 }, "timeout_ms"],
		[{ script: "x", args: ["ok", { bad: true }] }, "args"],
		[{ script: "x", env: "[1,2]" }, "env"],
		[{ script: "x", env: { A: { nested: true } } }, "env"],
		[{ script: "x", factory_startup: "sometimes" }, "factory_startup"],
		[{ script: "x", engine: "octane" }, "engine"],
		[{ script: "x", frames: "bad" }, "frames"],
	]) {
		assert.throws(() => normalizeHeadlessRequest(input), (error) => error instanceof HeadlessParamError && error.field === field, JSON.stringify(input));
	}
});

test("headless wrapper supplies the real job id and disables bytecode writes in bundled runtime", () => {
	const normalized = normalizeHeadlessRequest({ script: "print(1)" });
	const wrapper = buildHeadlessWrapper({ normalized, outdir: "/abs/out", scriptPath: "/stage/user-script.py", scriptName: "script.py", winTmp: "/state/tmp", jobId: "job-wrapper-id" });
	assert.match(wrapper, /_dsh_sys\.dont_write_bytecode = True/);
	assert.match(wrapper, /\\"DSH_RUN_ID\\":\\"job-wrapper-id\\"/);
	assert.doesNotMatch(wrapper, /\\"DSH_RUN_ID\\":\\"\\"/);
	const explicit = buildHeadlessWrapper({ normalized: normalizeHeadlessRequest({ script: "print(1)", run_id: "logical-run" }), outdir: "/abs/out", scriptPath: "/stage/user-script.py", scriptName: "script.py", winTmp: "/state/tmp", jobId: "job-wrapper-id" });
	assert.match(explicit, /\\"DSH_RUN_ID\\":\\"logical-run\\"/);
});

test("declarative frame, engine and output parsing is strict and maps host paths", () => {
	assert.deepEqual(frameRange(3), { start: 3, end: 3 });
	assert.deepEqual(frameRange("2-5"), { start: 2, end: 5 });
	assert.deepEqual(frameRange([4, 9]), { start: 4, end: 9 });
	assert.equal(frameRange(null), null);
	for (const invalid of ["5-2", "1-2-3", "1..3", [1], [1, "2"], 1.5, "x"]) {
		assert.throws(() => frameRange(invalid), (error) => error instanceof HeadlessParamError && error.field === "frames", JSON.stringify(invalid));
	}
	assert.equal(planEngine("eevee"), "eevee");
	assert.equal(planEngine("BLENDER_EEVEE_NEXT"), "eevee");
	assert.equal(planEngine("Cycles"), "cycles");
	assert.equal(planEngine("workbench"), "workbench");
	assert.equal(planEngine(undefined), null);
	assert.throws(() => planEngine("octane"), (error) => error.field === "engine");
	const root = fixture("paths");
	const fallback = join(root, "fallback");
	const plan = resolveRenderOutput({ outdir: join(root, "out"), fallbackDir: fallback, cwd: root });
	assert.equal(plan.hostOutdir, join(root, "out"));
	assert.equal(plan.blenderOutput, join(root, "out", "frame_####"));
	assert.equal(statSync(plan.hostOutdir).isDirectory(), true);
	const explicit = resolveRenderOutput({ output: join(root, "out2", "shot.png"), outdir: join(root, "out2"), fallbackDir: fallback, cwd: root });
	assert.equal(explicit.hostOutdir, join(root, "out2"));
	assert.equal(explicit.blenderOutput, join(root, "out2", "shot.png"));
	assert.throws(() => resolveRenderOutput({ output: join(root, "a", "shot.png"), outdir: join(root, "b"), fallbackDir: fallback, cwd: root }), (error) => error.code === "render_output_mismatch");
	const relative = resolveRenderOutput({ output: "renders/shot_####", fallbackDir: fallback, cwd: root });
	assert.equal(relative.hostOutdir, join(root, "renders"));
	assert.equal(relative.blenderOutput, join(root, "renders", "shot_####"));
	assert.equal(resolveRenderOutput({ output: "//renders/shot.png", file: join(root, "scenes", "room.blend"), fallbackDir: fallback, cwd: root }).blenderOutput, join(root, "scenes", "renders", "shot.png"));
	const blendDirectory = resolveRenderOutput({ output: "//renders/", file: join(root, "scenes", "room.blend"), outdir: join(root, "scenes", "renders"), fallbackDir: fallback, cwd: root });
	assert.equal(blendDirectory.hostOutdir, join(root, "scenes", "renders"));
	assert.equal(blendDirectory.blenderOutput, join(root, "scenes", "renders", "frame_####"));
	assert.throws(() => resolveRenderOutput({ output: "//renders/a.png", fallbackDir: fallback, cwd: root }), (error) => error.code === "render_output_invalid");
});

test("artifact scanner is bounded, newest-first and excludes noise unless requested", () => {
	const root = fixture("artifacts");
	const out = join(root, "out");
	mkdirSync(join(out, "__pycache__"), { recursive: true });
	const old = join(out, "old.png");
	writeFileSync(old, "old");
	const oldTime = new Date(Date.now() - 60000);
	utimesSync(old, oldTime, oldTime);
	const baseline = scanArtifacts(out);
	for (let index = 0; index < 46; index++) {
		const file = join(out, `frame_${String(index).padStart(4, "0")}.png`);
		writeFileSync(file, `frame-${index}`);
		const at = new Date(Date.now() + index + 10);
		utimesSync(file, at, at);
	}
	writeFileSync(join(out, "__pycache__", "cache.pyc"), "noise");
	writeFileSync(join(out, "tmp-debug.txt"), "noise");
	writeFileSync(join(out, "scene.blend1"), "backup");
	writeFileSync(join(out, ".DS_Store"), "noise");
	const fresh = collectArtifacts(out, { baseline, limit: 40 });
	assert.equal(fresh.length, 40);
	assert.equal(fresh[0], join(out, "frame_0045.png"));
	assert.equal(fresh.includes(old), false);
	assert.equal(fresh.some((file) => /tmp-debug|__pycache__|blend1|DS_Store/.test(file)), false);
	const withNoise = collectArtifacts(out, { baseline, includeNoise: true, limit: 100 });
	assert.equal(withNoise.some((file) => file.endsWith("tmp-debug.txt")), true);
	assert.equal(withNoise.some((file) => file.endsWith("cache.pyc")), true);
	assert.equal(existsSync(old), true);
});

function fakeSupervisor() {
	const calls = [];
	const handles = [];
	return {
		calls,
		handles,
		start(spec) {
			calls.push(spec);
			let resolveDone;
			const done = new Promise((resolve) => {
				resolveDone = resolve;
			});
			const handle = { pid: 9000 + calls.length, done, cancel: async () => (resolveDone({ code: null, signal: "SIGKILL", timedOut: false, canceled: true, stdout: "partial\n", stderr: "", failure: null, ms: 12 }), done), resolve: resolveDone };
			handles.push(handle);
			return handle;
		},
	};
}

test("headless executor runs a fresh background Blender with staged script, captures logs and frames, and cleans only staging", async () => {
	const root = fixture("executor");
	const stateDir = join(root, "pi-blender");
	const userOut = join(root, "user-out");
	mkdirSync(userOut, { recursive: true });
	const oldFrame = join(userOut, "previous.png");
	writeFileSync(oldFrame, "existing-user-file");
	const supervisor = fakeSupervisor();
	const executor = new HeadlessJobExecutor({ supervisor, blenderExe: "/opt/blender/blender", stateDir, env: { TEST_FLAG: "yes" }, homedir: root, now: () => 1000 });
	const job = { id: "job-headless-1", kind: "headless", params: { kind: "headless", script: "print('hello from scene')", outdir: userOut, args: ["--frame", "3"], env: { CUSTOM: "value" } } };
	const handle = executor.start(job);
	assert.equal(handle.pid, 9001);
	assert.equal(handle.tempDir.startsWith(join(stateDir, "queue", "staging")), true);
	const spec = supervisor.calls[0];
	assert.equal(spec.command, "/opt/blender/blender");
	assert.equal(spec.args[0], "-b");
	assert.ok(spec.args.includes("--factory-startup"));
	assert.ok(spec.args.includes("--python-exit-code"));
	const pythonIndex = spec.args.indexOf("--python");
	const wrapper = spec.args[pythonIndex + 1];
	assert.equal(wrapper.startsWith(handle.tempDir), true);
	assert.equal(spec.args.includes("addon"), false);
	assert.equal(spec.args[spec.args.indexOf("--") + 1], userOut);
	assert.equal(spec.env.CUSTOM, "value");
	assert.equal(spec.env.TEST_FLAG, "yes");
	assert.equal(spec.env.DSH_RUN_ID, job.id);
	assert.equal(spec.env.DSH_OUTDIR, userOut);
	assert.deepEqual(JSON.parse(spec.env.DSH_ARGS), ["--frame", "3"]);
	assert.equal(spec.timeoutMs, 180000);
	const stageEntries = scanArtifacts(handle.tempDir, { includeNoise: true });
	assert.ok(stageEntries.length >= 2);
	assert.ok(stageEntries.some((file) => readFileSync(file, "utf8").includes("hello from scene")));
	writeFileSync(join(userOut, "frame_0001.png"), "fresh-render");
	supervisor.handles[0].resolve({ code: 0, signal: null, timedOut: false, canceled: false, stdout: 'blender log\nHEADLESS {"frame":1,"ok":true}\n', stderr: "warning only\n", failure: null, ms: 210 });
	const result = await handle.done;
	assert.equal(result.exitCode, 0);
	assert.equal(result.error, undefined);
	assert.deepEqual(result.parsed, { frame: 1, ok: true });
	assert.deepEqual(result.artifacts, [join(userOut, "frame_0001.png")]);
	assert.ok(result.stdout.includes("blender log"));
	assert.ok(result.stderr.includes("warning only"));
	assert.equal(existsSync(handle.tempDir), false);
	assert.equal(readFileSync(oldFrame, "utf8"), "existing-user-file");
	assert.equal(readFileSync(join(userOut, "frame_0001.png"), "utf8"), "fresh-render");
	assert.ok(existsSync(result.logFiles.stdout));
	assert.ok(readFileSync(result.logFiles.stdout, "utf8").includes("blender log"));
	assert.ok(result.logFiles.stdout.startsWith(join(stateDir, "jobs", job.id)));
});

test("headless executor uses persistent per-job frames by default, writes out_json and hard exits", async () => {
	const root = fixture("defaults");
	const stateDir = join(root, "pi-blender");
	const supervisor = fakeSupervisor();
	const executor = new HeadlessJobExecutor({ supervisor, blenderExe: "/opt/blender/blender", stateDir, cwd: root });
	const outJson = join(root, "result.json");
	const handle = executor.start({ id: "job-default", kind: "headless", params: { kind: "headless", script: "print('HEADLESS {\\\"ok\\\":true}')", out_json: outJson, hard_exit: false } });
	const spec = supervisor.calls[0];
	const outdir = spec.args[spec.args.indexOf("--") + 1];
	assert.equal(outdir, join(stateDir, "jobs", "job-default", "frames"));
	assert.equal(statSync(outdir).isDirectory(), true);
	const wrapperText = readFileSync(spec.args[spec.args.indexOf("--python") + 1], "utf8");
	assert.ok(wrapperText.includes("runpy") || wrapperText.includes("exec("));
	assert.ok(wrapperText.includes("os._exit") === false);
	const parsed = { ok: true, value: "x".repeat(9000) };
	const scriptFile = join(root, "script.py");
	writeFileSync(scriptFile, "print('from file')\n");
	const second = executor.start({ id: "job-file", kind: "headless", params: { kind: "headless", script_file: scriptFile, out_json: outJson } });
	const wrapper2 = readFileSync(supervisor.calls[1].args[supervisor.calls[1].args.indexOf("--python") + 1], "utf8");
	assert.ok(readFileSync(scanArtifacts(second.tempDir, { includeNoise: true }).find((file) => file.endsWith(".py") && !file.endsWith("headless.py")), "utf8").includes("from file"));
	assert.ok(wrapper2.includes("os._exit"));
	supervisor.handles[1].resolve({ code: 0, signal: null, timedOut: false, canceled: false, stdout: `HEADLESS ${JSON.stringify(parsed)}\n`, stderr: "", failure: null, ms: 5 });
	const result = await second.done;
	assert.equal(result.exitCode, 0);
	assert.equal(JSON.parse(readFileSync(outJson, "utf8")).ok, true);
	assert.equal(result.resultFile, outJson);
	await handle.cancel();
});

test("render and headless executors reject guarded output escapes and symlink targets before spawning", async () => {
	const root = fixture("guard-paths");
	const outside = fixture("guard-outside");
	const stateDir = join(root, "state");
	mkdirSync(stateDir, { recursive: true });
	const external = join(outside, "sentinel.png");
	writeFileSync(external, "outside-sentinel");
	symlinkSync(outside, join(root, "linked-outside"));
	symlinkSync(external, join(root, "linked-file.json"));
	let spawned = 0;
	const supervisor = { start: () => { spawned += 1; throw new Error("must not spawn"); } };
	const executor = new HeadlessJobExecutor({ supervisor, blenderExe: "/synthetic/blender", stateDir, cwd: root, guardRoot: root });
	const requests = [
		{ outdir: join(outside, "escaped-frames") },
		{ outdir: "linked-outside/nested" },
		{ out_json: join(outside, "escaped-result.json") },
		{ out_json: "linked-outside/result.json" },
		{ out_json: "linked-file.json" },
		{ workdir: join(outside, "work") },
		{ workdir: "linked-outside/work" },
	];
	for (const params of requests) {
		const outcome = await executor.start({ id: "guarded", kind: "headless", params: { script: "print(1)", ...params } }).done;
		assert.equal(outcome.error.code, "path_outside_guard", JSON.stringify(params));
		assert.equal(outcome.error.stage, "config");
	}
	assert.equal(spawned, 0);
	assert.equal(readFileSync(external, "utf8"), "outside-sentinel");
	assert.deepEqual(existsSync(join(outside, "escaped-frames")), false);
	assert.deepEqual(existsSync(join(outside, "nested")), false);
	assert.deepEqual(existsSync(join(outside, "escaped-result.json")), false);
	assert.deepEqual(existsSync(join(outside, "result.json")), false);
	const fallback = join(stateDir, "fallback");
	for (const args of [
		{ outdir: join(outside, "render") },
		{ outdir: "linked-outside/render" },
		{ output: join(outside, "frame.png") },
		{ output: "linked-outside/frame.png" },
	]) {
		assert.throws(() => resolveRenderOutput({ ...args, fallbackDir: fallback, cwd: root, guardRoot: root }), (error) => error.code === "path_outside_guard");
	}
	assert.equal(readFileSync(external, "utf8"), "outside-sentinel");
	const relative = resolveRenderOutput({ outdir: "safe/render", fallbackDir: fallback, cwd: root, guardRoot: root });
	assert.equal(relative.hostOutdir, join(root, "safe", "render"));
	assert.equal(existsSync(relative.hostOutdir), true);
});

test("headless executor maps missing executable, missing script, timeout and spawn failures to structured errors without deleting artifacts", async () => {
	const root = fixture("errors");
	const stateDir = join(root, "pi-blender");
	const missing = new HeadlessJobExecutor({ supervisor: fakeSupervisor(), blenderExe: null, detectBlender: () => ({ exe: null, from: "not-found" }), stateDir });
	const noExe = await missing.start({ id: "job-noexe", kind: "headless", params: { kind: "headless", script: "print(1)" } }).done;
	assert.equal(noExe.exitCode, null);
	assert.equal(noExe.error.code, "blender_exe_missing");
	assert.equal(noExe.error.stage, "spawn");
	assert.match(noExe.error.fix, /PIA_BLENDER_EXE/);
	const supervisor = fakeSupervisor();
	const executor = new HeadlessJobExecutor({ supervisor, blenderExe: "/opt/blender/blender", stateDir });
	const noScript = await executor.start({ id: "job-noscript", kind: "headless", params: { kind: "headless", script_file: join(root, "absent.py") } }).done;
	assert.equal(noScript.error.code, "script_file_unreadable");
	assert.equal(supervisor.calls.length, 0);
	const out = join(root, "partial");
	const handle = executor.start({ id: "job-timeout", kind: "headless", params: { kind: "headless", script: "print(1)", outdir: out, timeout_ms: 1000 } });
	writeFileSync(join(out, "partial.png"), "partial-frame");
	supervisor.handles[0].resolve({ code: null, signal: "SIGKILL", timedOut: true, canceled: false, stdout: "started\n", stderr: "", failure: { code: "spawn_timeout", stage: "spawn", root_cause: "exceeded timeout", fix: "raise", evidence: {} }, ms: 1000 });
	const timedOut = await handle.done;
	assert.equal(timedOut.exitCode, null);
	assert.equal(timedOut.error.code, "job_timeout");
	assert.equal(timedOut.error.stage, "run");
	assert.deepEqual(timedOut.artifacts, [join(out, "partial.png")]);
	assert.equal(readFileSync(join(out, "partial.png"), "utf8"), "partial-frame");
	assert.equal(existsSync(handle.tempDir), false);
	const failed = executor.start({ id: "job-script-crash", kind: "headless", params: { kind: "headless", script: "raise RuntimeError('boom')" } });
	supervisor.handles[1].resolve({ code: 2, signal: null, timedOut: false, canceled: false, stdout: "before\n", stderr: 'Traceback (most recent call last):\n  File "x.py", line 1\nRuntimeError: boom\n', failure: null, ms: 200 });
	const crashed = await failed.done;
	assert.equal(crashed.exitCode, 2);
	assert.equal(crashed.error.code, "script_error");
	assert.match(crashed.error.root_cause, /RuntimeError: boom/);
	assert.equal(crashed.artifacts.length, 0);
	const canceled = executor.start({ id: "job-cancel", kind: "headless", params: { kind: "headless", script: "print(1)", outdir: out } });
	const cancelResult = await canceled.cancel();
	assert.equal(cancelResult.canceled, true);
	const finalCancel = await canceled.done;
	assert.equal(finalCancel.canceled, true);
	assert.equal(existsSync(canceled.tempDir), false);
	assert.deepEqual(finalCancel.artifacts, []);
	assert.equal(readFileSync(join(out, "partial.png"), "utf8"), "partial-frame");
});
