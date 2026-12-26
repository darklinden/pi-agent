import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	createExtCheckRuntime,
	extCandidates,
	extInstallHint,
	gltfResult,
	open3dResult,
	runExtCandidates,
	toWslPath,
} from "../assets/blender/ext-check.mjs";
import {
	clearRenderFlag,
	createRenderGuardRuntime,
	DEFAULT_RENDER_STALE_MS,
	readRenderFlag,
} from "../assets/blender/render-guard.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const syntheticRoot = join(projectRoot, "tmp/blender-ext-synthetic");
const temporaryRoots = [];

after(() => {
	const failures = [];
	for (const root of temporaryRoots) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fakeChild(...results) {
	const calls = [];
	const queue = [...results];
	return {
		calls,
		spawn(command, args, options) {
			calls.push({ command, args, options });
			const outcome = queue.shift() ?? { status: 1, stdout: "", stderr: "missing", error: null };
			const child = new EventEmitter();
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			child.kill = () => {
				queueMicrotask(() => child.emit("close", null, "SIGTERM"));
				return true;
			};
			queueMicrotask(() => {
				if (outcome.error) {
					child.emit("error", outcome.error);
					return;
				}
				if (outcome.hang) return;
				if (outcome.stdout) child.stdout.emit("data", outcome.stdout);
				if (outcome.stderr) child.stderr.emit("data", outcome.stderr);
				child.emit("close", outcome.status ?? null, outcome.signal ?? null);
			});
			return child;
		},
	};
}

function runtime(child, platform = "darwin") {
	return createExtCheckRuntime({
		extDir: syntheticRoot,
		gltfRunner: join(projectRoot, "assets/blender/ext/gltf-validate-runner.mjs"),
		open3dRunner: join(projectRoot, "assets/blender/python/dsh_blender_runtime/export/open3d_check.py"),
		platform,
		cp: child,
	});
}

test("ext path routing keeps native and WSL candidates in reference order", () => {
	assert.equal(toWslPath("D:\\work\\x.glb"), "/mnt/d/work/x.glb");
	assert.equal(toWslPath("d:/work/x.glb"), "/mnt/d/work/x.glb");
	assert.equal(toWslPath("/home/me/x.glb"), "/home/me/x.glb");
	assert.equal(toWslPath("relative/x.glb"), "relative/x.glb");
	const input = {
		op: "gltf_validate",
		extDir: "C:\\work\\ext",
		runner: "C:\\work\\assets\\ext\\gltf-validate-runner.mjs",
		winPath: "D:\\a\\x.glb",
		wslPath: "/mnt/d/a/x.glb",
	};
	assert.deepEqual(extCandidates({ ...input, isWin: true }), [
		["node", input.runner, input.winPath, input.extDir],
		["wsl.exe", "-e", "node", "/mnt/c/work/assets/ext/gltf-validate-runner.mjs", input.wslPath, "/mnt/c/work/ext"],
	]);
	assert.deepEqual(extCandidates({ ...input, isWin: false, extDir: "/ext", runner: "/ext/gltf-validate-runner.mjs" }), [
		["node", "/ext/gltf-validate-runner.mjs", input.wslPath, "/ext"],
		["node", "/ext/gltf-validate-runner.mjs", input.winPath, "/ext"],
	]);
	const mesh = extCandidates({ ...input, op: "ext_mesh_check", extDir: "/ext", runner: "/bundle/open3d_check.py", isWin: false });
	assert.equal(mesh.length, 2);
	assert.match(mesh[0][0], /\/ext\/venv\/bin\/python$/);
	assert.match(mesh[0][1], /open3d_check\.py$/);
	assert.equal(mesh[0][2], "/mnt/d/a/x.glb");
	const winMesh = extCandidates({
		op: "ext_mesh_check",
		extDir: "C:\\work\\ext dir",
		runner: "C:\\work\\ext dir\\python\\open3d_check.py",
		winPath: input.winPath,
		wslPath: input.wslPath,
		isWin: true,
	});
	assert.deepEqual(winMesh, [
		["C:\\work\\ext dir\\venv\\Scripts\\python.exe", "C:\\work\\ext dir\\python\\open3d_check.py", input.winPath],
		["wsl.exe", "-e", "/mnt/c/work/ext dir/venv/bin/python", "/mnt/c/work/ext dir/python/open3d_check.py", input.wslPath],
	]);
});

test("gltf validation returns bounded issues and installs remain explicit", async () => {
	const messages = Array.from({ length: 15 }, (_, index) => ({
		code: `CODE_${index}`,
		severity: 1,
		pointer: `/nodes/${index}`,
		message: "m".repeat(200),
	}));
	const report = {
		issues: {
			numErrors: 2,
			numWarnings: 3,
			numInfos: 4,
			numHints: 5,
			messages,
		},
		validatorVersion: "2.0.0",
		info: {
			version: "2.0",
			generator: "fixture",
			drawCallCount: 1,
			totalVertexCount: 3,
			totalTriangleCount: 1,
			maxUVs: 0,
		},
	};
	const child = fakeChild({ status: 0, stdout: `RAW ${JSON.stringify(report)}\n`, stderr: "" });
	const ext = runtime(child);
	const result = await ext.op("gltf_validate", { path: "fixtures/broken.glb" });
	assert.equal(result.ok, false);
	assert.equal(result.tool, "gltf-validator");
	assert.equal(result.path, "fixtures/broken.glb");
	assert.equal(result.errors, 2);
	assert.equal(result.warnings, 3);
	assert.equal(result.infos, 4);
	assert.equal(result.hints, 5);
	assert.equal(result.validatorVersion, "2.0.0");
	assert.equal(result.messages.length, 12);
	assert.equal(result.messages[0].message.length, 160);
	assert.deepEqual(result.info, report.info);
	assert.equal(result.used.includes("gltf-validate-runner.mjs"), true);
	assert.equal(child.calls.length, 1);
	assert.equal(child.calls[0].args[1], "fixtures/broken.glb");
	assert.equal(child.calls[0].args[2], resolve(syntheticRoot));
	assert.equal(child.calls[0].options.timeout, undefined);
	assert.equal(child.calls[0].options.shell, false);
	assert.equal(child.calls[0].options.windowsHide, true);

	const missing = fakeChild({
		status: 0,
		stdout: `RAW ${JSON.stringify({ ok: false, installed: false, stage: "load", error: "gltf-validator unavailable: cannot find module" })}\n`,
		stderr: "",
	});
	const unavailable = await runtime(missing).op("gltf_validate", { path: "fixtures/valid.glb" });
	assert.equal(unavailable.ok, false);
	assert.equal(unavailable.code, "validator_unavailable");
	assert.equal(unavailable.installed, false);
	assert.equal(unavailable.path, "fixtures/valid.glb");
	assert.match(unavailable.install, /npm/);
	assert.equal(unavailable.install.includes(resolve(syntheticRoot)), true);
	assert.equal(unavailable.tried.length, 1);
});

test("open3d mesh check merges its report and avoids false success when dependencies fail", async () => {
	const report = {
		ok: true,
		version: "0.20.0",
		vertices: 8,
		triangles: 12,
		watertight: true,
		edge_manifold: true,
		self_intersecting: false,
	};
	const child = fakeChild({ status: 0, stdout: `EXT ${JSON.stringify(report)}\n`, stderr: "" });
	const result = await runtime(child).op("ext_mesh_check", { path: "fixtures/cube.stl" });
	assert.equal(result.ok, true);
	assert.equal(result.tool, "open3d");
	assert.equal(result.vertices, 8);
	assert.equal(result.triangles, 12);
	assert.equal(result.watertight, true);
	assert.equal(result.used.includes("venv/bin/python"), true);
	assert.equal(result.tried.length, 1);

	const malformed = fakeChild({ status: 0, stdout: 'EXT {"broken":\n', stderr: "" });
	const invalid = await runtime(malformed).op("ext_mesh_check", { path: "fixtures/cube.stl" });
	assert.equal(invalid.ok, false);
	assert.equal(invalid.code, "validator_result_invalid");
	assert.equal(invalid.tool, "open3d");
	assert.equal(invalid.path, "fixtures/cube.stl");

	const missingExecutable = () => ({
		error: Object.assign(new Error("spawn python ENOENT"), { code: "ENOENT" }),
	});
	const noRunner = fakeChild(missingExecutable(), missingExecutable());
	const missing = await runtime(noRunner).op("ext_mesh_check", { path: "fixtures/cube.stl" });
	assert.equal(missing.ok, false);
	assert.equal(missing.installed, false);
	assert.equal(missing.tried.length, 2);
	assert.equal(missing.install.includes(resolve(syntheticRoot)), true);
	assert.match(missing.install, /python3 -m venv venv/);
});

test("ext runtime separates missing executables from launched validators that fail or time out", async () => {
	const crashed = fakeChild({ status: 1, stdout: "", stderr: "segfault", error: null });
	const failed = await runtime(crashed).op("gltf_validate", { path: "fixtures/model.glb" });
	assert.equal(failed.ok, false);
	assert.equal(failed.code, "validator_failed");
	assert.equal(failed.installed, undefined);
	assert.equal(failed.install, undefined);
	assert.equal(failed.tried[0].status, 1);
	assert.equal(failed.tried[0].err, null);
	const hanging = fakeChild({ hang: true });
	const timedOut = await createExtCheckRuntime({
		extDir: syntheticRoot,
		gltfRunner: join(projectRoot, "assets/blender/ext/gltf-validate-runner.mjs"),
		open3dRunner: join(projectRoot, "assets/blender/python/dsh_blender_runtime/export/open3d_check.py"),
		platform: "darwin",
		cp: hanging,
		timeoutMs: 15,
	}).op("gltf_validate", { path: "fixtures/model.glb" });
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.code, "validator_failed");
	assert.equal(timedOut.installed, undefined);
	assert.equal(timedOut.tried[0].status, null);
	assert.match(timedOut.tried[0].err, /timed out/);
	const partialReport = `RAW ${JSON.stringify({ issues: { numErrors: 0, numWarnings: 0, numInfos: 0, numHints: 0, messages: [] }, validatorVersion: "partial" })}\n`;
	const partial = fakeChild({ status: null, stdout: partialReport, hang: true }, { status: null, stdout: partialReport, hang: true });
	const partialTimeout = await createExtCheckRuntime({
		extDir: syntheticRoot,
		gltfRunner: join(projectRoot, "assets/blender/ext/gltf-validate-runner.mjs"),
		open3dRunner: join(projectRoot, "assets/blender/python/dsh_blender_runtime/export/open3d_check.py"),
		platform: "darwin",
		cp: partial,
		timeoutMs: 15,
	}).op("gltf_validate", { path: "fixtures/partial.glb" });
	assert.equal(partialTimeout.ok, false);
	assert.equal(partialTimeout.code, "validator_failed");
	assert.equal(partialTimeout.tried.length, 2);
	assert.match(partialTimeout.tried[0].err, /timed out after 15ms/);
	assert.equal(partialTimeout.validatorVersion, undefined);
	const abnormal = fakeChild({ status: 1, stdout: partialReport, stderr: "late crash" }, { status: null, signal: "SIGSEGV", stdout: partialReport, stderr: "" });
	const abnormalResult = await runtime(abnormal).op("gltf_validate", { path: "fixtures/partial.glb" });
	assert.equal(abnormalResult.ok, false);
	assert.equal(abnormalResult.code, "validator_failed");
	assert.equal(abnormalResult.tried.length, 2);
	assert.equal(abnormalResult.tried[0].status, 1);
	assert.equal(abnormalResult.tried[1].status, null);
});

test("ext runtime terminates timed-out and output-capped validator process trees", { skip: process.platform === "win32" ? "POSIX process-group assertion" : false }, async () => {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", "blender-ext-tree-"));
	temporaryRoots.push(root);
	const timeoutMarker = join(root, "timeout-descendant.txt");
	const timeoutDescendant = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(timeoutMarker)}, "alive"), 300);`;
	const timeoutParent = [
		'const { spawn } = require("node:child_process");',
		`spawn(process.execPath, ["-e", ${JSON.stringify(timeoutDescendant)}], { stdio: ["ignore", "inherit", "inherit"] });`,
		'console.log(\'RAW {"ok":true}\');',
		"setInterval(() => {}, 1000);",
	].join("\n");
	const started = Date.now();
	const timedOut = await runExtCandidates({ spawn }, [[process.execPath, "-e", timeoutParent]], { timeoutMs: 150, maxOutputBytes: 1024 });
	assert.equal(timedOut.launched, true);
	assert.equal(timedOut.raw, null);
	assert.match(timedOut.tried[0].err, /timed out after 150ms/);
	assert.ok(Date.now() - started < 1000);
	const overflowMarker = join(root, "overflow-descendant.txt");
	const overflowDescendant = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(overflowMarker)}, "alive"), 300);`;
	const overflowParent = [
		'const { spawn } = require("node:child_process");',
		`spawn(process.execPath, ["-e", ${JSON.stringify(overflowDescendant)}], { stdio: ["ignore", "inherit", "inherit"] });`,
		'process.stdout.write("x".repeat(8192));',
		"setInterval(() => {}, 1000);",
	].join("\n");
	const overflowStarted = Date.now();
	const overflowed = await runExtCandidates({ spawn }, [[process.execPath, "-e", overflowParent]], { timeoutMs: 1000, maxOutputBytes: 64 });
	assert.equal(overflowed.launched, true);
	assert.equal(overflowed.raw, null);
	assert.equal(overflowed.tried[0].err, "output exceeded 64 bytes");
	assert.ok(Date.now() - overflowStarted < 700);
	await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
	assert.equal(existsSync(timeoutMarker), false);
	assert.equal(existsSync(overflowMarker), false);
});

test("ext result helpers bound messages and retain observed payload fields", () => {
	const formatted = gltfResult({
		issues: { numErrors: 0, messages: [{ code: "A", severity: 0, pointer: "/a", message: "x".repeat(200) }] },
		validatorVersion: "3.0.0",
		info: { version: "2.0", generator: "unit", drawCallCount: 0, totalVertexCount: 0, totalTriangleCount: 0, maxUVs: 0 },
	}, "model.glb", { used: "node runner" });
	assert.equal(formatted.ok, true);
	assert.equal(formatted.messages[0].message.length, 160);
	assert.equal(open3dResult({ ok: true, objects: 3 }, { used: "python checker", tried: [{ cmd: "python" }] }).objects, 3);
	const hint = extInstallHint({ op: "ext_mesh_check", extDir: syntheticRoot, winPath: "x.ply", isWin: false, tried: [] });
	assert.equal(hint.ok, false);
	assert.equal(hint.install.startsWith("cd \""), true);
	assert.equal(hint.install.includes("pip install open3d"), true);
});

test("gltf runner reports synchronous validator throws as structured validate failures", async () => {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", "blender-ext-sync-"));
	temporaryRoots.push(root);
	const moduleDir = join(root, "node_modules", "gltf-validator");
	mkdirSync(moduleDir, { recursive: true });
	writeFileSync(join(moduleDir, "package.json"), JSON.stringify({ name: "gltf-validator", version: "fixture", main: "index.js" }));
	writeFileSync(join(moduleDir, "index.js"), 'exports.validateBytes = () => { throw new Error("synchronous validator boom"); };\n');
	const input = join(root, "input.gltf");
	writeFileSync(input, JSON.stringify({ asset: { version: "2.0" } }));
	const ext = createExtCheckRuntime({
		extDir: root,
		gltfRunner: join(projectRoot, "assets/blender/ext/gltf-validate-runner.mjs"),
		open3dRunner: join(projectRoot, "assets/blender/python/dsh_blender_runtime/export/open3d_check.py"),
		platform: "darwin",
	});
	const result = await ext.op("gltf_validate", { path: input });
	assert.equal(result.ok, false);
	assert.equal(result.code, "validator_failed");
	assert.equal(result.tool, "gltf-validator");
	assert.equal(result.installed, true);
	assert.match(result.error, /synchronous validator boom/);
	assert.equal(result.tried.length, 1);
	assert.equal(result.tried[0].status, 0);
	assert.equal(result.tried[0].err, null);
});

test("gltf Windows WSL fallback receives the mapped runner, input and extension directory", async () => {
	const child = fakeChild(
		{ status: 1, stdout: "", stderr: "native runtime missing" },
		{ status: 0, stdout: `RAW ${JSON.stringify({ issues: { numErrors: 0, numWarnings: 0, numInfos: 0, numHints: 0, messages: [] }, validatorVersion: "fixture" })}\n`, stderr: "" },
	);
	const result = await runtime(child, "win32").op("gltf_validate", { path: "D:\\work\\model.gltf" });
	assert.equal(result.ok, true);
	assert.equal(result.path, "D:\\work\\model.gltf");
	assert.equal(child.calls.length, 2);
	assert.equal(child.calls[0].args[1], "D:\\work\\model.gltf");
	assert.equal(child.calls[0].args[2], syntheticRoot);
	assert.equal(child.calls[1].command, "wsl.exe");
	assert.equal(child.calls[1].args[0], "-e");
	assert.equal(child.calls[1].args[1], "node");
	assert.equal(child.calls[1].args[2], join(projectRoot, "assets/blender/ext/gltf-validate-runner.mjs"));
	assert.equal(child.calls[1].args[3], "/mnt/d/work/model.gltf");
	assert.equal(child.calls[1].args[4], syntheticRoot);
});

test("render flag reads reject links, malformed or oversized state and clear only regular files", () => {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", "blender-ext-flags-"));
	temporaryRoots.push(root);
	const flagPath = join(root, "renders/render_state.json");
	mkdirSync(dirname(flagPath), { recursive: true });
	writeFileSync(flagPath, JSON.stringify({ state: "rendering", since: 100, pid: 7 }));
	const fresh = readRenderFlag(flagPath, { now: () => 105000, staleMs: 10000 });
	assert.equal(fresh.present, true);
	assert.equal(fresh.stale, false);
	assert.equal(fresh.ageMs, 5000);
	assert.equal(fresh.info.pid, 7);
	const stale = readRenderFlag(flagPath, { now: () => 120000, staleMs: 10000 });
	assert.equal(stale.present, true);
	assert.equal(stale.stale, true);
	assert.equal(stale.ageMs, 20000);
	assert.equal(clearRenderFlag(flagPath), true);
	assert.equal(existsSync(flagPath), false);
	assert.equal(clearRenderFlag(flagPath), false);
	writeFileSync(flagPath, "{broken");
	assert.deepEqual(readRenderFlag(flagPath, { now: () => 105000 }), { present: false, stale: false, ageMs: null, info: null });
	writeFileSync(flagPath, JSON.stringify({ padding: "x".repeat(70000) }));
	assert.equal(readRenderFlag(flagPath, { now: () => 105000 }).present, false);
	clearRenderFlag(flagPath);
	const target = join(root, "outside.json");
	writeFileSync(target, JSON.stringify({ state: "rendering", since: 100 }));
	symlinkSync(target, flagPath);
	assert.equal(readRenderFlag(flagPath, { now: () => 105000 }).present, false);
	assert.equal(clearRenderFlag(flagPath), false);
	assert.equal(existsSync(target), true);
	assert.equal(DEFAULT_RENDER_STALE_MS, 15 * 60 * 1000);
});

function renderRuntime(overrides = {}) {
	const calls = [];
	let clock = 1_000_000;
	const sleepCalls = [];
	const runtime = createRenderGuardRuntime({
		flagPath: "/synthetic/renders/render_state.json",
		runtimeFlagPath: "Z:/synthetic/renders/render_state.json",
		staleMs: 120000,
		now: () => clock,
		sleep: async (ms) => {
			sleepCalls.push(ms);
			clock += ms;
		},
		readFlag: () => ({ present: false, stale: false, ageMs: null, info: null }),
		clearFlag: () => true,
		callBlender: async (modOp, payload, options) => {
			calls.push({ modOp, payload, options });
			return { ok: true, modOp };
		},
		...overrides,
	});
	return { runtime, calls, sleepCalls };
}

test("render_state serves fresh and stale flags locally and probes optionally", async () => {
	const info = { state: "rendering", since: 100, pid: 7 };
	const { runtime, calls } = renderRuntime({
		readFlag: () => ({ present: true, stale: false, ageMs: 42, info }),
	});
	const state = await runtime.op("render_state", {});
	assert.deepEqual(state, {
		ok: true,
		busy: true,
		stale: false,
		ageMs: 42,
		flag: info,
		flagPath: "/synthetic/renders/render_state.json",
		staleMs: 120000,
		note: "busy=true ⇒ 主线程命令会被秒拒；用 op=\"render_wait\" 等它，或 op=\"render_reset\" 清陈标记",
	});
	assert.equal(calls.length, 0);
	const probe = await runtime.op("render_state", { probe: true });
	assert.deepEqual(probe.blender, { ok: true, modOp: "state" });
	assert.equal(calls[0].modOp, "state");
	assert.deepEqual(calls[0].payload, {});
	assert.equal(calls[0].options.timeoutMs, 120000);
	assert.equal(calls[0].options.instanceId, undefined);
	const failed = renderRuntime({
		readFlag: () => ({ present: false, stale: false, ageMs: null, info: null }),
		callBlender: async () => {
			throw new Error("socket closed");
		},
	}).runtime;
	const probeFailure = await failed.op("render_state", { probe: true });
	assert.equal(probeFailure.ok, true);
	assert.equal(probeFailure.blender, undefined);
	assert.match(probeFailure.probe_error, /socket closed/);
});

test("render_wait returns on idle, cleared or stale flags and bounds timeout", async () => {
	const idle = renderRuntime().runtime;
	const immediate = await idle.op("render_wait", {});
	assert.deepEqual(immediate, { ok: true, idle: true, waitedMs: 0, stale_cleared: false, last: null });
	let reads = 0;
	let drainingClears = 0;
	const draining = renderRuntime({
		readFlag: () => {
			reads += 1;
			return reads === 1
				? { present: true, stale: false, ageMs: 10, info: { pid: 1 } }
				: { present: true, stale: true, ageMs: 20, info: { pid: 1 } };
		},
		clearFlag: () => {
			drainingClears += 1;
			return true;
		},
	});
	const drained = await draining.runtime.op("render_wait", { timeout_ms: 2000 });
	assert.deepEqual(drained, { ok: true, idle: true, waitedMs: 400, stale_cleared: true, last: { pid: 1 } });
	assert.deepEqual(draining.sleepCalls, [400]);
	assert.equal(drainingClears, 1);
	const stuck = renderRuntime({
		readFlag: () => ({ present: true, stale: true, ageMs: 20, info: { pid: 1 } }),
		clearFlag: () => false,
	}).runtime;
	const staleNotCleared = await stuck.op("render_wait", { timeout_ms: 2000 });
	assert.equal(staleNotCleared.ok, true);
	assert.equal(staleNotCleared.idle, true);
	assert.equal(staleNotCleared.stale_cleared, false);
	const blocked = renderRuntime({
		readFlag: () => ({ present: true, stale: false, ageMs: 1, info: { pid: 2 } }),
	});
	const timeout = await blocked.runtime.op("render_wait", { timeout_ms: 1000 });
	assert.equal(timeout.ok, false);
	assert.equal(timeout.idle, false);
	assert.equal(timeout.timeout, true);
	assert.equal(timeout.waitedMs, 1200);
	assert.deepEqual(timeout.flag, { pid: 2 });
	assert.match(timeout.hint, /blender_run/);
	assert.match(timeout.hint, /GUI 主线程/);
	assert.match(timeout.hint, /kind="headless"/);
	assert.doesNotMatch(timeout.hint, /独立进程/);
	assert.deepEqual(blocked.sleepCalls, [400, 400, 400]);
});

test("render_reset clears local and Blender state while tolerating remote failure", async () => {
	let cleared = 0;
	const reset = renderRuntime({
		readFlag: () => ({ present: true, stale: false, ageMs: 3, info: { pid: 3 } }),
		clearFlag: () => {
			cleared += 1;
			return true;
		},
	});
	const result = await reset.runtime.op("render_reset", { why: "crashed" }, { instanceId: "inst-w" });
	assert.equal(result.ok, true);
	assert.equal(result.cleared, true);
	assert.deepEqual(result.previous, { pid: 3 });
	assert.match(result.note, /陈的/);
	assert.equal(cleared, 1);
	assert.equal(reset.calls.length, 1);
	assert.equal(reset.calls[0].modOp, "clear");
	assert.deepEqual(reset.calls[0].payload, { why: "crashed" });
	assert.equal(reset.calls[0].options.instanceId, "inst-w");
	assert.equal(reset.calls[0].options.timeoutMs, 120000);
	const failedRemote = renderRuntime({
		callBlender: async () => {
			throw new Error("gone");
		},
	});
	const tolerated = await failedRemote.runtime.op("render_reset", {});
	assert.equal(tolerated.ok, false);
	assert.equal(tolerated.code, "render_guard_unavailable");
	assert.equal(tolerated.stage, "addon");
	assert.equal(tolerated.cleared, true);
	assert.equal(tolerated.blender.ok, false);
	assert.match(tolerated.blender.error, /gone/);
	assert.equal(failedRemote.calls.length, 0);
	const refusedRemote = renderRuntime({
		callBlender: async () => ({ ok: false, error: "module refused clear" }),
	}).runtime;
	const refused = await refusedRemote.op("render_reset", {});
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "render_guard_failed");
	assert.equal(refused.cleared, true);
	assert.equal(refused.blender.error, "module refused clear");
	const defaultWhy = renderRuntime({ clearFlag: () => false });
	await defaultWhy.runtime.op("render_reset", {});
	assert.deepEqual(defaultWhy.calls[0].payload, { why: "reset" });
});

test("render_guard_install and selftest delegate through the authorized Blender pipeline", async () => {
	const installCase = renderRuntime();
	const installed = await installCase.runtime.op("render_guard_install", { force: true }, { instanceId: "inst-a" });
	assert.equal(installed.ok, true);
	assert.deepEqual(installed.install, { ok: true, modOp: "install" });
	assert.equal(installed.flagPath, "/synthetic/renders/render_state.json");
	assert.equal(installCase.calls[0].modOp, "install");
	assert.deepEqual(installCase.calls[0].payload, { force: true });
	assert.equal(installCase.calls[0].options.instanceId, "inst-a");
	const selftestCase = renderRuntime({
		callBlender: async (modOp, payload, options) => {
			selftestCase.calls.push({ modOp, payload, options });
			return { ok: true, checks: 6, installed: true };
		},
	});
	const selftest = await selftestCase.runtime.op("render_guard_selftest", {}, { instanceId: "inst-b" });
	assert.deepEqual(selftest, { ok: true, checks: 6, installed: true });
	assert.equal(selftestCase.calls[0].modOp, "selftest");
	assert.equal(selftestCase.calls[0].options.instanceId, "inst-b");
	const noPipeline = renderRuntime({ callBlender: null }).runtime;
	const unavailable = await noPipeline.op("render_guard_selftest", {});
	assert.equal(unavailable.ok, false);
	assert.equal(unavailable.code, "render_guard_unavailable");
	const unavailableInstall = await noPipeline.op("render_guard_install", {});
	assert.equal(unavailableInstall.ok, false);
	assert.equal(unavailableInstall.code, "render_guard_unavailable");
	assert.equal(unavailableInstall.stage, "addon");
	assert.deepEqual(unavailableInstall.install, unavailable);
	assert.equal(unavailableInstall.flagPath, "/synthetic/renders/render_state.json");
	const resetWithoutPipeline = await noPipeline.op("render_reset", {});
	assert.equal(resetWithoutPipeline.ok, false);
	assert.equal(resetWithoutPipeline.code, "render_guard_unavailable");
	assert.equal(resetWithoutPipeline.stage, "addon");
	assert.equal(resetWithoutPipeline.cleared, true);
	const resetWithoutState = await renderRuntime({ callBlender: async () => undefined }).runtime.op("render_reset", {});
	assert.equal(resetWithoutState.ok, false);
	assert.equal(resetWithoutState.code, "render_guard_unavailable");
	const missingSelftest = await renderRuntime({ callBlender: async () => undefined }).runtime.op("render_guard_selftest", {});
	assert.equal(missingSelftest.ok, false);
	assert.equal(missingSelftest.code, "render_guard_unavailable");
});
