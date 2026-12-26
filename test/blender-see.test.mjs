import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBlenderExtension } from "../assets/blender/extension.mjs";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import { MAX_INLINE_IMAGE_BYTES } from "../assets/blender/python-kernel.mjs";
import { createBlenderSeeTool, validateSeeArgs } from "../assets/blender/see-tool.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const running = new Set();
const addons = new Set();
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const IDENTITY = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
const MAIN = { hostId: "host-test", sessionId: "session-a", agentId: "main", role: "main" };
const SUB = { hostId: "host-test", sessionId: "session-a", agentId: "sub-1", role: "subagent" };
const hashOf = (bytes) => createHash("md5").update(bytes).digest("hex").slice(0, 8);
const pngVariant = (index) => Buffer.concat([TINY_PNG, Buffer.from([index])]);
const callerHeaders = (caller) => ({ "X-PI-Host-Id": caller.hostId, "X-PI-Session-Id": caller.sessionId, "X-PI-Agent-Id": caller.agentId, "X-PI-Agent-Role": caller.role });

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
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-see-${label}-`));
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

function defaultViewInfo(spec, bytes) {
	const width = Number(spec.width) || Number(spec.max_size) || 1024;
	const height = Number(spec.height) || (spec.mode === "camera" ? Math.round(width * 9 / 16) : 576);
	const vector = (value, fallback) => (Array.isArray(value) ? value : typeof value === "string" ? value.split(",").map(Number) : fallback);
	const info = {
		ok: true,
		mode: spec.mode === "camera" ? "camera" : spec.mode === "viewport" ? "viewport" : "viewport",
		path: spec.path,
		width,
		height,
		bytes: bytes.length,
		ms: 7,
		matrix: { view: IDENTITY, proj: IDENTITY },
		spec: {
			mode: spec.mode,
			from: vector(spec.from, [7, -7, 5]),
			look_at: vector(spec.look_at, [0, 0, 1]),
			lens: spec.lens ?? 50,
			ortho: spec.ortho === true,
			ortho_scale: spec.ortho_scale ?? 10,
		},
		meta: { shading_used: spec.shading ?? null, region: { x: 0, y: 0, width, height } },
	};
	if (spec.mode === "camera") {
		info.camera = spec.camera || "Camera";
		info.frame = 7;
		info.meta.preview_only = true;
		info.meta.dof_ignored = true;
		info.meta.motion_blur_ignored = true;
	}
	return info;
}

async function connectAddon(gateway, options = {}) {
	const instanceId = options.instanceId ?? "inst-primary";
	const addon = await dial(gateway.port);
	addons.add(addon);
	addon.instanceId = instanceId;
	addon.viewCalls = [];
	addon.screenshotCalls = [];
	addon.presenceUpdates = [];
	addon.legacyPresence = [];
	addon.frameBytes = TINY_PNG;
	addon.frameFor = null;
	addon.viewFailure = null;
	addon.viewResult = null;
	addon.presenceOffline = false;
	addon.exited = new Promise((resolve) => {
		addon.ws.addEventListener("close", resolve, { once: true });
	});
	addon.close = () => {
		try {
			addon.ws.close();
		} catch {}
	};
	addon.onMessage = (message) => {
		if (message.type === "presence_update" && typeof message.requestId !== "string") {
			addon.presenceUpdates.push(message.params.presence);
			return;
		}
		if (typeof message.requestId !== "string") return;
		if (message.type !== "get_viewport_screenshot") return;
		const params = message.params;
		if (typeof params.presence === "string") {
			addon.legacyPresence.push({ message, presence: JSON.parse(params.presence) });
			addon.send({ status: "success", result: { success: true, presence: true }, requestId: message.requestId });
			return;
		}
		if (params.spec) {
			const index = addon.viewCalls.length;
			addon.viewCalls.push({ ...params, spec: { ...params.spec } });
			const failure = typeof addon.viewFailure === "function" ? addon.viewFailure(params.spec, index) : addon.viewFailure;
			if (failure) {
				addon.send({ status: "success", result: JSON.stringify({ ok: false, error: String(failure) }), requestId: message.requestId });
				return;
			}
			const bytes = addon.frameFor ? addon.frameFor(index, params.spec) : addon.frameBytes;
			try {
				writeFileSync(params.spec.path, bytes);
				const info = addon.viewResult ? addon.viewResult(params.spec, index, bytes) : JSON.stringify(defaultViewInfo(params.spec, bytes));
				addon.send({ status: "success", result: typeof info === "string" ? info : info, requestId: message.requestId });
			} catch (error) {
				addon.send({ status: "error", stage: "addon", code: "write_failed", message: error.message, requestId: message.requestId });
			}
			return;
		}
		const callIndex = addon.screenshotCalls.length;
		addon.screenshotCalls.push({ ...params });
		const bytes = addon.frameFor ? addon.frameFor(callIndex, params) : addon.frameBytes;
		try {
			writeFileSync(params.filepath, bytes);
			addon.send({ status: "success", result: { success: true, ok: true, filepath: params.filepath, width: 1, height: 1 }, requestId: message.requestId });
		} catch (error) {
			addon.send({ status: "error", stage: "addon", code: "write_failed", message: error.message, requestId: message.requestId });
		}
	};
	const capabilities = options.presence === false ? ["scene.read", "scene.write", "python.eval"] : ["scene.read", "scene.write", "python.eval", "presence_update"];
	addon.send({ type: "handshake", instanceId, kind: "user-gui", version: "2.1.1", protocol: 13, project: "See Fixture", capabilities });
	const ok = await waitMessage(addon, (message) => message.type === "handshake_ok");
	addon.send(settingsAck(ok.settings));
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === instanceId && instance.ready), { label: "addon readiness" });
	return addon;
}

function seeTool(gateway, options = {}) {
	return createBlenderSeeTool({ ensureHost: async () => gateway, callerFor: () => MAIN, ...options });
}

test("blender_see validates reference options, fixed tiers and render redirects before touching a session", async () => {
	let hostCalls = 0;
	const tool = createBlenderSeeTool({
		ensureHost: async () => {
			hostCalls += 1;
			throw new Error("host must not be touched by invalid arguments");
		},
		callerFor: () => MAIN,
	});
	assert.equal(tool.name, "blender_see");
	assert.equal(tool.parameters.additionalProperties, false);
	assert.match(tool.description, /blender_run\(kind=render\)/);
	const invalid = [
		[{ view_size: 800 }, /view_size/, /aspect \+ max_size/],
		[{ aspect: "21:9" }, /aspect\/max_size 组合不合法/, /1:1: 544\/768\/1024\/1280/],
		[{ aspect: "4:3", max_size: 1024 }, /aspect\/max_size 组合不合法/, /4:3: 640\/960\/1280/],
		[{ aspect: "1:1", max_size: 1000 }, /aspect\/max_size 组合不合法/],
		[{ max_size: 544 }, /aspect\/max_size 组合不合法/],
		[{ mode: "animation" }, /blender_run\(kind=render\)/],
		[{ mode: "Animation" }, /blender_run\(kind=render\)/],
		[{ frames: [1, 10] }, /blender_run\(kind=render\)/],
		[{ frame: 12 }, /blender_run\(kind=render\)/],
		[{ viewpoint: "top" }, /viewpoint 只能是 viewport \/ camera \/ custom/],
		[{ viewpoint: "camera", aspect: "16:9" }, /camera 视角不接受 from\/look_at\/full\/area\/aspect/],
		[{ viewpoint: "camera", max_size: 640 }, /max_size 只接受 544 \/ 768 \/ 1024 \/ 1280/],
		[{ viewpoint: "camera", lens: 35 }, /viewpoint=camera 不接受 lens/],
		[{ viewpoint: "custom", from: "1,2,3" }, /必须同时给 from 与 look_at/],
		[{ viewpoint: "custom", from: "1,2,3", look_at: "0,0,0", full: true }, /custom 不支持 full\/area/],
		[{ viewpoint: "viewport", from: "1,2,3" }, /viewpoint=viewport 不接受 from\/look_at/],
		[{ viewpoint: "viewport", full: true, aspect: "4:3" }, /full=true 不与 aspect 组合/],
		[{ mode: "sequence" }, /sequence 必须显式给 viewpoint=viewport 或 custom/, /blender_run\(kind=render\)/],
		[{ mode: "sequence", viewpoint: "camera" }, /sequence 只支持 viewpoint=viewport 或 custom/, /blender_run\(kind=render\)/],
		[{ mode: "sequence", viewpoint: "viewport", force: true }, /sequence 不支持 force/],
		[{ mode: "sequence", viewpoint: "viewport", full: true }, /sequence 不支持 full\/area/],
		[{ mode: "sequence", viewpoint: "viewport", seconds: 0.1 }, /seconds 超出范围：0\.2–20/],
		[{ mode: "sequence", viewpoint: "viewport", fps: 9 }, /fps 超出范围：0\.5–8/],
		[{ mode: "sequence", viewpoint: "viewport", seconds: 20, fps: 8 }, /sequence 帧数超出 1–32/],
		[{ mode: "frame", seconds: 2 }, /frame 不接受 seconds\/fps/],
		[{ command: "print(1)" }, /blender_see 不执行命令/],
	];
	for (const [args, ...patterns] of invalid) {
		const result = await tool.execute("invalid", args);
		assert.equal(result.isError, true, JSON.stringify(args));
		assert.equal(result.details.code, "invalid_params", JSON.stringify(args));
		for (const pattern of patterns) assert.match(result.content[0].text, pattern, JSON.stringify(args));
	}
	assert.equal(hostCalls, 0);
	assert.deepEqual(validateSeeArgs({ aspect: "4:3", max_size: 960 }), {
		ok: true,
		plan: { kind: "frame", viewpoint: "viewport", dims: { aspect: "4:3", maxSize: 960, width: 960, height: 720 }, force: false },
	});
});

test("blender_see maps viewport, custom and camera options and publishes real pose observations", async () => {
	const paths = fixture("modes");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	assert.equal((await gateway.sessionAction(MAIN, "attach", {})).ok, true);
	const tool = seeTool(gateway);
	const sessionId = "user-gui:inst-primary";
	assert.equal(addon.presenceUpdates.length, 0);
	const viewport = await tool.execute("v1", {});
	assert.equal(viewport.isError, false, viewport.content[0].text);
	assert.equal(viewport.content.length, 2);
	assert.equal(viewport.content[1].type, "image");
	assert.equal(viewport.content[1].mimeType, "image/png");
	assert.equal(viewport.content[1].data, TINY_PNG.toString("base64"));
	assert.match(viewport.content[0].text, /^SEE viewport · 1024x576 · \d+ms · 68B · hash [0-9a-f]{8}.*场景与用户视口均未改动/);
	assert.equal(addon.viewCalls.length, 1);
	assert.equal(addon.viewCalls[0].spec.mode, "current");
	assert.equal(addon.viewCalls[0].spec.width, 1024);
	assert.equal(addon.viewCalls[0].spec.height, 576);
	assert.equal(addon.viewCalls[0].spec.path, viewport.details.frame.path);
	assert.equal(existsSync(viewport.details.frame.path), true);
	assert.deepEqual(readFileSync(viewport.details.frame.path), TINY_PNG);
	assert.equal(viewport.details.frame.hash, hashOf(TINY_PNG));
	assert.equal(viewport.details.frame.inline, true);
	const pose = await waitFor(() => addon.presenceUpdates.at(-1), { label: "viewport presence push" });
	assert.equal(pose.instanceId, "inst-primary");
	assert.equal(pose.paused, false);
	assert.equal(pose.agents.length, 1);
	assert.equal(pose.agents[0].agent.agentId, "main");
	assert.equal(pose.agents[0].activity, "see:viewport");
	assert.equal(pose.agents[0].view.viewpoint, "viewport");
	assert.deepEqual(pose.agents[0].view.viewMatrix, IDENTITY);
	assert.deepEqual(pose.agents[0].view.projection, IDENTITY);
	assert.equal(pose.agents[0].view.width, 1024);
	assert.equal(pose.agents[0].view.height, 576);
	assert.equal(pose.agents[0].view.followUser, false);
	assert.equal((await gateway.sessionAction(MAIN, "status", { sessionId })).session.agents[0].view.viewpoint, "viewport");
	const duplicate = await tool.execute("v2", {});
	assert.equal(duplicate.content.length, 1);
	assert.match(duplicate.content[0].text, /与上一张完全相同/);
	assert.match(duplicate.content[0].text, /force:true/);
	assert.equal(duplicate.details.frame.duplicate, true);
	assert.equal(duplicate.details.frame.inline, false);
	const forced = await tool.execute("v3", { force: true });
	assert.equal(forced.content.length, 2);
	assert.equal(forced.details.frame.duplicate, false);
	for (const [args, width, height] of [
		[{ aspect: "1:1" }, 544, 544],
		[{ aspect: "1:1", max_size: 768 }, 768, 768],
		[{ aspect: "1:1", max_size: 1024 }, 1024, 1024],
		[{ aspect: "1:1", max_size: 1280 }, 1280, 1280],
		[{ aspect: "4:3", max_size: 640 }, 640, 480],
		[{ aspect: "4:3", max_size: 960 }, 960, 720],
		[{ aspect: "4:3", max_size: 1280 }, 1280, 960],
		[{ aspect: "16:9", max_size: 1152 }, 1152, 648],
		[{ aspect: "16:9", max_size: 1280 }, 1280, 720],
	]) {
		const result = await tool.execute("tier", { ...args, force: true });
		assert.equal(result.isError, false, JSON.stringify(args));
		const spec = addon.viewCalls.at(-1).spec;
		assert.equal(spec.mode, "current");
		assert.equal(spec.width, width);
		assert.equal(spec.height, height);
		assert.match(result.content[0].text, new RegExp(`^SEE viewport · ${width}x${height} · `));
	}
	const custom = await tool.execute("c1", {
		viewpoint: "custom",
		from: "4,-4,3",
		look_at: "0,0,1",
		aspect: "1:1",
		max_size: 768,
		lens: 35,
		ortho: true,
		ortho_scale: 12.5,
		shading: "WIREFRAME",
		overlays: false,
		diagnostics: true,
		force: true,
	});
	assert.equal(custom.isError, false, custom.content[0].text);
	const customSpec = addon.viewCalls.at(-1).spec;
	assert.equal(customSpec.mode, "viewport");
	assert.equal(customSpec.from, "4,-4,3");
	assert.equal(customSpec.look_at, "0,0,1");
	assert.equal(customSpec.width, 768);
	assert.equal(customSpec.height, 768);
	assert.equal(customSpec.lens, 35);
	assert.equal(customSpec.ortho, true);
	assert.equal(customSpec.ortho_scale, 12.5);
	assert.equal(customSpec.shading, "WIREFRAME");
	assert.equal(customSpec.overlays, false);
	assert.equal(customSpec.diagnostics, true);
	assert.match(custom.content[0].text, /^SEE custom · 768x768 · /);
	const customPose = await waitFor(() => (addon.presenceUpdates.at(-1)?.agents[0]?.view?.viewpoint === "custom" ? addon.presenceUpdates.at(-1) : null), { label: "custom presence push" });
	assert.equal(customPose.agents[0].view.viewpoint, "custom");
	assert.deepEqual(customPose.agents[0].view.from, [4, -4, 3]);
	assert.deepEqual(customPose.agents[0].view.lookAt, [0, 0, 1]);
	assert.equal(customPose.agents[0].view.lens, 35);
	assert.equal(customPose.agents[0].view.ortho, true);
	assert.equal(customPose.agents[0].view.orthoScale, 12.5);
	const camera = await tool.execute("cam1", { viewpoint: "camera", camera: "Hero Cam", max_size: 768, force: true });
	assert.equal(camera.isError, false, camera.content[0].text);
	const cameraSpec = addon.viewCalls.at(-1).spec;
	assert.equal(cameraSpec.mode, "camera");
	assert.equal(cameraSpec.camera, "Hero Cam");
	assert.equal(cameraSpec.max_size, 768);
	assert.equal("width" in cameraSpec, false);
	assert.match(camera.content[0].text, /^SEE camera · 768x432 · /);
	assert.match(camera.content[0].text, /camera=Hero Cam · frame=7 · preview_only · dof_ignored · motion_blur_ignored/);
	assert.match(camera.content[0].text, /当前帧求值，未改 scene\.camera \/ 帧 \/ 选择 \/ 用户视口/);
	const cameraPose = await waitFor(() => {
		const latest = addon.presenceUpdates.at(-1);
		return latest?.agents[0].view.viewpoint === "camera" ? latest : null;
	}, { label: "camera presence push" });
	assert.equal(cameraPose.agents[0].view.camera, "Hero Cam");
	assert.equal(cameraPose.agents[0].view.frame, 7);
	assert.deepEqual(cameraPose.agents[0].view.viewMatrix, IDENTITY);
	assert.equal((await tool.execute("cam2", { viewpoint: "camera", camera: true, force: true })).isError, false);
	assert.equal(addon.viewCalls.at(-1).spec.camera, "");
	assert.equal(addon.viewCalls.at(-1).spec.max_size, 1024);
	assert.equal((await tool.execute("cam3", { viewpoint: "camera", camera: false, force: true })).isError, false);
	assert.equal(addon.viewCalls.at(-1).spec.camera, "");
	addon.viewResult = (spec, _index, bytes) => JSON.stringify({ ...defaultViewInfo(spec, bytes), warning: "frame_looks_empty: scene is tiny" });
	const warned = await tool.execute("warn", { aspect: "1:1", max_size: 544, force: true });
	assert.match(warned.content[0].text, /⚠ frame_looks_empty: scene is tiny/);
	addon.viewResult = null;
	addon.viewFailure = (spec) => (spec.mode === "camera" ? "unsupported: 全景相机（PANO）不支持 camera 捕获，请用 blender_run(kind=render)" : "synthetic offscreen failure");
	const pano = await tool.execute("pano", { viewpoint: "camera", camera: "Panorama", force: true });
	assert.equal(pano.isError, true);
	assert.equal(pano.details.code, "unsupported");
	assert.match(pano.content[0].text, /相机视角不支持：.*PANO/);
	assert.match(pano.content[0].text, /next_action: PANO 相机请用 blender_run\(kind=render\)/);
	const broken = await tool.execute("broken", { aspect: "1:1", max_size: 544, force: true });
	assert.equal(broken.isError, true);
	assert.equal(broken.details.code, "backend_error");
	assert.match(broken.content[0].text, /SEE viewport 失败 · synthetic offscreen failure/);
	assert.equal(addon.viewCalls.length, 19);
});

test("blender_see keeps oversized frames on disk within the inline image budget", async () => {
	const paths = fixture("budget");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	await gateway.sessionAction(MAIN, "attach", {});
	const large = Buffer.concat([TINY_PNG, Buffer.alloc(MAX_INLINE_IMAGE_BYTES + 512, 0x61)]);
	addon.frameBytes = large;
	const tool = seeTool(gateway);
	const result = await tool.execute("large", { aspect: "1:1", max_size: 544, force: true });
	assert.equal(result.isError, false);
	assert.equal(result.content.length, 1);
	assert.equal(JSON.stringify(result.content).includes(large.toString("base64").slice(0, 96)), false);
	assert.equal(result.details.frame.inline, false);
	assert.equal(result.details.frame.bytes, large.byteLength);
	assert.equal(result.details.frame.duplicate, false);
	assert.equal(existsSync(result.details.frame.path), true);
	assert.deepEqual(readFileSync(result.details.frame.path), large);
	assert.match(result.content[0].text, /inline budget/);
	assert.match(result.content[0].text, new RegExp(result.details.frame.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	const again = await tool.execute("large2", { aspect: "1:1", max_size: 544 });
	assert.equal(again.content.length, 1);
	assert.equal(again.details.frame.duplicate, false);
	assert.notEqual(again.details.frame.path, result.details.frame.path);
	assert.equal(existsSync(again.details.frame.path), true);
	const tiny = seeTool(gateway, { maxInlineImageBytes: 10 });
	const strict = await tiny.execute("strict", { aspect: "1:1", max_size: 544, force: true });
	assert.equal(strict.isError, false);
	assert.equal(strict.content.length, 1);
	assert.match(strict.content[0].text, /inline budget of 10 bytes/);
	assert.equal(strict.details.frame.inline, false);
	const zero = seeTool(gateway, { maxInlineImageBytes: 0 });
	const none = await zero.execute("zero", { aspect: "1:1", max_size: 544, force: true });
	assert.equal(none.isError, false, none.content[0].text);
	assert.equal(none.content.length, 1);
	assert.equal(none.details.frame.inline, false);
	assert.match(none.content[0].text, /inline budget of 0 bytes/);
});

test("blender_see full captures map fixed window and editor areas and publish a notice without a pose", async () => {
	const paths = fixture("full");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	await gateway.sessionAction(MAIN, "attach", {});
	const tool = seeTool(gateway);
	const full = await tool.execute("full1", { full: true, force: true });
	assert.equal(full.isError, false, full.content[0].text);
	assert.equal(addon.screenshotCalls.length, 1);
	assert.equal(addon.screenshotCalls[0].max_size, 1024);
	assert.equal(addon.screenshotCalls[0].area, 0);
	assert.equal(addon.screenshotCalls[0].format, "png");
	assert.equal(full.content.length, 2);
	assert.equal(full.content[1].data, TINY_PNG.toString("base64"));
	assert.match(full.content[0].text, /^SEE full · 1x1 · \d+ms · 68B · hash [0-9a-f]{8}\n单个编辑器 area=0：/);
	assert.match(full.content[0].text, /窗口帧缓冲/);
	const notice = await waitFor(() => addon.presenceUpdates.at(-1), { label: "full notice push" });
	assert.equal(notice.notice.text, "SEE full · 整窗口截图，未记录观察位姿");
	assert.equal(notice.notice.seq, 1);
	assert.equal(notice.agents[0].view, null);
	assert.equal((await tool.execute("full2", { full: true, area: 2, force: true })).isError, false);
	assert.equal(addon.screenshotCalls.at(-1).area, 2);
	assert.equal(addon.screenshotCalls.at(-1).max_size, 1024);
	const response = await fetch(`http://127.0.0.1:${gateway.port}/frame.png?full=1&size=1024`, { headers: callerHeaders(MAIN) });
	assert.equal(response.status, 200);
	assert.deepEqual(Buffer.from(await response.arrayBuffer()), TINY_PNG);
	assert.equal(addon.screenshotCalls.at(-1).area, "window");
	const areaResponse = await fetch(`http://127.0.0.1:${gateway.port}/frame.png?full=1&area=3&size=1024&sessionId=user-gui:inst-primary`, { headers: callerHeaders(MAIN) });
	assert.equal(areaResponse.status, 200);
	await areaResponse.arrayBuffer();
	assert.equal(addon.screenshotCalls.at(-1).area, 3);
});

test("blender_see sequence samples one fixed viewpoint, dedupes to six images and publishes the first pose once", async () => {
	const paths = fixture("sequence");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	await gateway.sessionAction(MAIN, "attach", {});
	const tool = seeTool(gateway);
	let frameBase = addon.viewCalls.length;
	addon.frameFor = (index) => pngVariant(index - frameBase);
	const before = addon.presenceUpdates.length;
	const timed = await tool.execute("seq-timed", {
		mode: "sequence",
		viewpoint: "custom",
		from: "1,2,3",
		look_at: "0,0,0",
		aspect: "1:1",
		max_size: 544,
		seconds: 0.25,
		fps: 8,
	});
	assert.equal(timed.isError, false, timed.content[0].text);
	assert.equal(timed.details.kind, "sequence");
	assert.equal(timed.details.viewpoint, "custom");
	assert.equal(timed.details.seconds, 0.25);
	assert.equal(timed.details.fps, 8);
	assert.equal(timed.details.shots.length, 2);
	assert.equal(timed.content.filter((item) => item.type === "image").length, 2);
	assert.equal(timed.content[1].data, pngVariant(0).toString("base64"));
	assert.equal(timed.content[2].data, pngVariant(1).toString("base64"));
	assert.match(timed.content[0].text, /^SEE sequence\(custom\) · 0\.25s @8fps → 2 帧 · 平均 \d+ms\/帧 · 不同画面 2\/2/);
	assert.match(timed.content[0].text, /timeline 0@\d+ms:[0-9a-f]{8} 1@\d+ms:[0-9a-f]{8}/);
	assert.deepEqual(timed.details.shots.map((shot) => shot.hash), [hashOf(pngVariant(0)), hashOf(pngVariant(1))]);
	for (const shot of timed.details.shots) {
		assert.equal(shot.inline, true);
		assert.equal(existsSync(shot.path), true);
		assert.deepEqual(readFileSync(shot.path), pngVariant(shot.index));
	}
	const sequenceCalls = addon.viewCalls.slice(-2);
	for (const call of sequenceCalls) {
		assert.equal(call.spec.mode, "viewport");
		assert.equal(call.spec.from, "1,2,3");
		assert.equal(call.spec.look_at, "0,0,0");
		assert.equal(call.spec.width, 544);
		assert.equal(call.spec.height, 544);
		assert.equal("diagnostics" in call.spec, false);
	}
	await waitFor(() => addon.presenceUpdates.length > before, { label: "sequence presence push" });
	assert.equal(addon.presenceUpdates.length, before + 1);
	const pose = addon.presenceUpdates.at(-1);
	assert.equal(pose.agents[0].view.viewpoint, "custom");
	assert.equal(pose.agents[0].view.followUser, false);
	assert.deepEqual(pose.agents[0].view.from, [1, 2, 3]);
	frameBase = addon.viewCalls.length;
	addon.frameFor = (index) => pngVariant([0, 0, 1, 2, 3, 4, 5, 6][index - frameBase]);
	const many = await tool.execute("seq-many", { mode: "sequence", viewpoint: "viewport", aspect: "1:1", max_size: 544, seconds: 1, fps: 8 });
	assert.equal(many.isError, false, many.content[0].text);
	assert.equal(many.details.shots.length, 8);
	assert.equal(many.content.filter((item) => item.type === "image").length, 6);
	const imageData = many.content.filter((item) => item.type === "image").map((item) => item.data);
	for (let index = 0; index < 6; index++) assert.equal(imageData.includes(pngVariant(index).toString("base64")), true);
	assert.equal(imageData.includes(pngVariant(6).toString("base64")), false);
	assert.match(many.content[0].text, /不同画面 7\/8/);
	assert.deepEqual(many.details.shots.map((shot) => shot.inline), [true, false, true, true, true, true, true, false]);
	assert.equal(many.details.shots[1].duplicate, true);
	assert.equal(many.details.shots[7].duplicate, false);
	assert.equal(many.details.shots[7].reason, "image_limit");
	assert.equal(addon.viewCalls.at(-1).spec.mode, "current");
	addon.frameFor = () => TINY_PNG;
	const still = await tool.execute("seq-static", { mode: "sequence", viewpoint: "viewport", aspect: "1:1", max_size: 544, seconds: 0.375, fps: 8 });
	assert.equal(still.isError, false, still.content[0].text);
	assert.equal(still.details.shots.length, 3);
	assert.equal(still.content.filter((item) => item.type === "image").length, 1);
	assert.match(still.content[0].text, /不同画面 1\/3 · static=true/);
	frameBase = addon.viewCalls.length;
	addon.frameFor = (index) => pngVariant(index - frameBase);
	addon.viewFailure = (_spec, index) => (index === frameBase + 1 ? "synthetic frame failure" : null);
	const partial = await tool.execute("seq-partial", { mode: "sequence", viewpoint: "viewport", aspect: "1:1", max_size: 544, seconds: 0.375, fps: 8 });
	assert.equal(partial.isError, false, partial.content[0].text);
	assert.equal(partial.details.attempted, 3);
	assert.equal(partial.details.shots.length, 2);
	assert.match(partial.content[0].text, /→ 2 帧/);
	assert.equal(partial.details.shots[0].index, 0);
	assert.equal(partial.details.shots[1].index, 2);
	addon.viewFailure = "headless worker refused";
	const failed = await tool.execute("seq-failed", { mode: "sequence", viewpoint: "viewport", seconds: 0.2, fps: 5 });
	assert.equal(failed.isError, true);
	assert.equal(failed.details.code, "backend_error");
	assert.match(failed.content[0].text, /SEE sequence 失败 · 全部帧采集失败 · headless worker refused/);
	assert.match(failed.content[0].text, /next_action: .*sequence 只走 GUI，不会降级 headless/);
	addon.viewFailure = null;
	const strict = seeTool(gateway, { maxInlineImageBytes: 100 });
	frameBase = addon.viewCalls.length;
	addon.frameFor = (index) => pngVariant(index - frameBase);
	const budgeted = await strict.execute("seq-budget", { mode: "sequence", viewpoint: "viewport", aspect: "1:1", max_size: 544, seconds: 0.375, fps: 8 });
	assert.equal(budgeted.isError, false, budgeted.content[0].text);
	assert.equal(budgeted.details.shots.length, 3);
	assert.equal(budgeted.content.filter((item) => item.type === "image").length, 1);
	assert.deepEqual(budgeted.details.shots.map((shot) => shot.inline), [true, false, false]);
	assert.equal(JSON.stringify(budgeted.content).includes(pngVariant(1).toString("base64")), false);
	assert.equal(JSON.stringify(budgeted.content).includes(pngVariant(2).toString("base64")), false);
	assert.match(budgeted.content[0].text, /inline budget of 100 bytes/);
	assert.match(budgeted.content[0].text, new RegExp(budgeted.details.shots[1].path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("blender_see reports missing, ambiguous and unavailable GUI sessions without spawning headless work", async () => {
	const paths = fixture("sessions");
	const gateway = makeGateway(paths);
	await gateway.start();
	const tool = seeTool(gateway);
	const missing = await tool.execute("none", { force: true });
	assert.equal(missing.isError, true);
	assert.equal(missing.details.code, "session_required");
	assert.match(missing.content[0].text, /Blender 未附着：没有 ready 的 GUI 会话/);
	assert.match(missing.content[0].text, /不会自动启动 Blender 或转 headless/);
	assert.match(missing.content[0].text, /blender_session action=attach/);
	const first = await connectAddon(gateway);
	const stillMissing = await tool.execute("unattached", { force: true });
	assert.equal(stillMissing.details.code, "session_required");
	assert.equal(first.viewCalls.length, 0);
	await gateway.sessionAction(MAIN, "attach", {});
	assert.equal((await tool.execute("attached", { force: true })).isError, false);
	const second = await connectAddon(gateway, { instanceId: "inst-two" });
	assert.equal((await gateway.sessionAction(MAIN, "attach", { instanceId: "inst-two" })).ok, true);
	const ambiguous = await tool.execute("ambiguous", { force: true });
	assert.equal(ambiguous.isError, true);
	assert.equal(ambiguous.details.code, "session_ambiguous");
	assert.match(ambiguous.content[0].text, /2 个 ready 的 GUI 会话/);
	assert.match(ambiguous.content[0].text, /user-gui:inst-primary/);
	assert.match(ambiguous.content[0].text, /user-gui:inst-two/);
	assert.match(ambiguous.content[0].text, /session_id=<id>/);
	const beforeFirst = first.viewCalls.length;
	const beforeSecond = second.viewCalls.length;
	const picked = await tool.execute("picked", { session_id: "user-gui:inst-two", force: true });
	assert.equal(picked.isError, false, picked.content[0].text);
	assert.equal(first.viewCalls.length, beforeFirst);
	assert.equal(second.viewCalls.length, beforeSecond + 1);
	const unknown = await tool.execute("unknown", { session_id: "user-gui:missing", force: true });
	assert.equal(unknown.isError, true);
	assert.equal(unknown.details.code, "session_not_found");
	assert.match(unknown.content[0].text, /会话不存在：user-gui:missing/);
	second.close();
	await waitFor(() => gateway.status().addon.instances.length === 1, { label: "second addon disconnect" });
	const notReady = await tool.execute("notready", { session_id: "user-gui:inst-two", force: true });
	assert.equal(notReady.isError, true);
	assert.equal(notReady.details.code, "session_not_ready");
	assert.match(notReady.content[0].text, /会话未就绪：user-gui:inst-two/);
	const unreachable = createBlenderSeeTool({ ensureHost: async () => { throw new Error("backend down"); }, callerFor: () => MAIN });
	const down = await unreachable.execute("down", { force: true });
	assert.equal(down.isError, true);
	assert.equal(down.details.code, "gateway_unreachable");
	assert.match(down.content[0].text, /backend down/);
	const anonymous = createBlenderSeeTool({ ensureHost: async () => gateway, callerFor: () => null });
	const noCaller = await anonymous.execute("anon", { force: true });
	assert.equal(noCaller.isError, true);
	assert.equal(noCaller.details.code, "caller_identity_required");
});

test("gateway presence pushes carry selection, notice and pause state, clear on detach, and downgrade to the legacy screenshot channel", async () => {
	const paths = fixture("presence");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	const attached = await gateway.sessionAction(MAIN, "attach", {});
	assert.equal(attached.ok, true);
	assert.equal((await gateway.sessionAction(SUB, "attach", {})).ok, true);
	const sessionId = attached.session.id;
	const view = { viewpoint: "custom", viewMatrix: IDENTITY, projection: IDENTITY, width: 544, height: 544, from: [1, 2, 3], lookAt: [0, 0, 0], lens: 50, ortho: false, followUser: false };
	const updated = await gateway.sessionAction(MAIN, "update_view", { sessionId, view });
	assert.equal(updated.ok, true);
	assert.equal(updated.presence.length, 2);
	let push = await waitFor(() => addon.presenceUpdates.at(-1), { label: "view presence push" });
	assert.equal(push.instanceId, "inst-primary");
	assert.equal(push.agents.find((row) => row.agent.agentId === "main").view.viewpoint, "custom");
	assert.equal(push.agents.find((row) => row.agent.agentId === "main").activity, "see:custom");
	const notice = await gateway.sessionAction(MAIN, "presence_notice", { sessionId, text: "x".repeat(240) });
	assert.equal(notice.ok, true);
	push = await waitFor(() => {
		const latest = addon.presenceUpdates.at(-1);
		return latest?.notice ? latest : null;
	}, { label: "notice presence push" });
	assert.equal(push.notice.seq, 1);
	assert.equal(push.notice.text.length, 200);
	assert.equal(typeof push.notice.at, "number");
	const selection = await gateway.sessionAction(SUB, "update_selection", { sessionId, selected: ["OBJ_Cube", "CAM_Main"], activity: "inspect" });
	assert.equal(selection.ok, true);
	push = await waitFor(() => {
		const latest = addon.presenceUpdates.at(-1);
		return latest?.agents.find((row) => row.agent.agentId === "sub-1")?.activity === "inspect" ? latest : null;
	}, { label: "selection presence push" });
	const subRow = push.agents.find((row) => row.agent.agentId === "sub-1");
	assert.deepEqual(subRow.selected, ["OBJ_Cube", "CAM_Main"]);
	assert.equal(subRow.activity, "inspect");
	addon.send({ type: "event", name: "pause", paused: true });
	push = await waitFor(() => addon.presenceUpdates.findLast((item) => item.paused === true), { label: "paused presence push" });
	assert.equal(push.paused, true);
	assert.equal(push.agents.length, 2);
	const detached = await gateway.sessionAction(SUB, "detach", { sessionId });
	assert.equal(detached.ok, true);
	push = await waitFor(() => addon.presenceUpdates.at(-1)?.agents.length === 1 ? addon.presenceUpdates.at(-1) : null, { label: "detach presence clear" });
	assert.deepEqual(push.agents.map((row) => row.agent.agentId), ["main"]);
	const released = await gateway.sessionAction(MAIN, "release", { sessionId });
	assert.equal(released.ok, true);
	push = await waitFor(() => addon.presenceUpdates.at(-1)?.agents.length === 0 ? addon.presenceUpdates.at(-1) : null, { label: "release presence clear" });
	assert.deepEqual(push.agents, []);
	addon.close();
	await waitFor(() => gateway.status().addon.instances.length === 0, { label: "addon disconnect" });
	const offline = await gateway.sessionAction(MAIN, "update_view", { sessionId, view });
	assert.equal(offline.ok, false);
	const legacyGateway = makeGateway(fixture("presence-legacy"));
	await legacyGateway.start();
	const legacy = await connectAddon(legacyGateway, { presence: false });
	const legacySession = (await legacyGateway.sessionAction(MAIN, "attach", {})).session.id;
	const legacyView = await legacyGateway.sessionAction(MAIN, "update_view", { sessionId: legacySession, view });
	assert.equal(legacyView.ok, true);
	const legacyPush = await waitFor(() => legacy.legacyPresence.at(-1), { label: "legacy presence request" });
	assert.equal(legacyPush.presence.agents[0].view.viewpoint, "custom");
	assert.equal(legacy.screenshotCalls.length, 0);
	assert.equal(legacy.presenceUpdates.length, 0);
});

test("HTTP /view exposes normalized GUI observations and read-only host state", async () => {
	const paths = fixture("http-view");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectAddon(gateway);
	await gateway.sessionAction(MAIN, "attach", {});
	const url = `http://127.0.0.1:${gateway.port}/view`;
	const anonymous = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "current" }) });
	assert.equal(anonymous.status, 403);
	assert.equal((await anonymous.json()).code, "caller_identity_required");
	const headers = { ...callerHeaders(MAIN), "content-type": "application/json", origin: `http://127.0.0.1:${gateway.port}` };
	const body = { mode: "viewport", from: "1,2,3", look_at: "0,0,0", lens: 35, width: 544, height: 544, diagnostics: true, force: true };
	const viewed = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
	assert.equal(viewed.status, 200);
	assert.equal(viewed.headers.get("content-type"), "image/png");
	assert.deepEqual(Buffer.from(await viewed.arrayBuffer()), TINY_PNG);
	const rawHeader = viewed.headers.get("x-dsh-view");
	assert.equal(rawHeader.includes("%7B"), true);
	const meta = JSON.parse(decodeURIComponent(rawHeader));
	assert.equal(meta.mode, "viewport");
	assert.equal(meta.width, 544);
	assert.equal(meta.height, 544);
	assert.equal(meta.ms, 7);
	assert.equal(meta.viewpoint, "custom");
	assert.deepEqual(meta.from, [1, 2, 3]);
	assert.deepEqual(meta.look_at, [0, 0, 0]);
	assert.deepEqual(meta.view_matrix, IDENTITY);
	assert.deepEqual(meta.proj_matrix, IDENTITY);
	assert.equal(meta.lens, 35);
	assert.equal(meta.ortho, false);
	assert.equal(meta.ortho_scale, 10);
	assert.equal(meta.camera, null);
	assert.equal(meta.frame, null);
	assert.equal(meta.preview_only, false);
	assert.equal(meta.coverage_estimate, null);
	const sentSpec = addon.viewCalls.at(-1).spec;
	assert.equal(sentSpec.mode, "viewport");
	assert.equal(sentSpec.from, "1,2,3");
	assert.equal(sentSpec.diagnostics, true);
	assert.equal(sentSpec.path.startsWith("/"), true);
	assert.equal("instanceId" in sentSpec, false);
	const jsonView = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...body, asJson: true }) });
	assert.equal(jsonView.status, 200);
	const jsonPayload = await jsonView.json();
	assert.equal(jsonPayload.ok, true);
	assert.equal(jsonPayload.meta.viewpoint, "custom");
	assert.deepEqual(jsonPayload.meta.from, [1, 2, 3]);
	const state = await (await fetch(`http://127.0.0.1:${gateway.port}/host/state`)).json();
	assert.equal(state.ok, true);
	assert.equal(typeof state.channel.inflight, "number");
	assert.equal(state.channel.aiPaused, false);
	assert.equal(state.jobs.running, 0);
	assert.equal(state.presence.sessions.length, 1);
	addon.send({ type: "event", name: "pause", paused: true });
	const pausedState = await waitFor(async () => {
		const snapshot = await (await fetch(`http://127.0.0.1:${gateway.port}/host/state`)).json();
		return snapshot.channel.aiPaused === true ? snapshot : null;
	}, { label: "truthful paused host state" });
	assert.equal(pausedState.presence.sessions[0].paused, true);
	assert.equal(pausedState.presence.sessions[0].agents.length, 1);
	assert.equal("render" in pausedState, false);
	assert.equal("lease" in pausedState, false);
	const session = state.presence.sessions[0];
	assert.equal(session.id, "user-gui:inst-primary");
	assert.equal(session.agents.length, 1);
	assert.equal(session.agents[0].view, null);
	addon.viewFailure = "unsupported: PANO is render-only";
	const failed = await fetch(url, { method: "POST", headers, body: JSON.stringify({ mode: "camera" }) });
	assert.equal(failed.status, 502);
	const failedPayload = await failed.json();
	assert.equal(failedPayload.ok, false);
	assert.match(failedPayload.error, /PANO is render-only/);
	const stateAfter = await (await fetch(`http://127.0.0.1:${gateway.port}/host/state`)).json();
	assert.equal(stateAfter.presence.sessions[0].agents[0].view, null);
});

test("/blender presence and jobs read this home read-only and the extension registers blender_see", async () => {
	const paths = fixture("commands");
	const pi = { handlers: new Map(), commands: new Map(), tools: new Map(), on(event, handler) { this.handlers.set(event, handler); }, registerCommand(name, options) { this.commands.set(name, options); }, registerTool(tool) { this.tools.set(tool.name, tool); } };
	createBlenderExtension({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
	})(pi);
	assert.deepEqual([...pi.tools.keys()].sort(), ["blender_inspect", "blender_op", "blender_py", "blender_run", "blender_see", "blender_session"]);
	assert.equal(pi.tools.get("blender_see").parameters.properties.viewpoint.type, "string");
	const command = pi.commands.get("blender");
	assert.deepEqual(command.getArgumentCompletions("").map((item) => item.value), ["status", "doctor", "jobs", "presence", "virtual-gui", "help"]);
	assert.deepEqual(command.getArgumentCompletions("p"), [{ value: "presence", label: "presence" }]);
	assert.match(command.description, /presence/);
	assert.match(command.description, /jobs/);
	const notifications = [];
	const ctx = { cwd: paths.root, sessionManager: { getSessionId: () => "session-tui", getHeader: () => ({ type: "session", id: "session-tui" }) }, ui: { notify: (message, type) => notifications.push({ message, type }) } };
	await pi.handlers.get("session_start")({ reason: "startup" }, ctx);
	const stateDir = join(paths.agentDir, "blender");
	const recordName = readdirSync(join(stateDir, "runtime")).find((name) => /^host-[0-9a-f]{16}\.json$/.test(name));
	const record = JSON.parse(readFileSync(join(stateDir, "runtime", recordName), "utf8"));
	const emptyPresence = await command.handler("presence", ctx);
	assert.equal(emptyPresence.ok, true);
	assert.equal(emptyPresence.command, "presence");
	assert.match(emptyPresence.text, /^Blender Presence · 0 agents\n没有 agent 观察过 Blender$/);
	const emptyJobs = await command.handler("jobs", ctx);
	assert.equal(emptyJobs.ok, true);
	assert.equal(emptyJobs.command, "jobs");
	assert.match(emptyJobs.text, /^没有 headless 作业$/);
	assert.equal(notifications.at(-1).type, "info");
	assert.equal(existsSync(join(stateDir, "queue", "queue.json")), false);
	const queueDir = join(stateDir, "queue");
	mkdirSync(queueDir, { recursive: true });
	const queueFile = join(queueDir, "queue.json");
	const snapshot = `${JSON.stringify({
		schema: 2,
		jobs: [
			{ id: "job-render", kind: "render", state: "queued", params: { script: "/work/render_scene.py" }, result: null, updatedAt: 50 },
			{ id: "job-done", kind: "render", state: "completed", params: { script: "C:\\work\\done.py" }, result: { ms: 2400 }, updatedAt: 40 },
			{ id: "job-run", kind: "headless", state: "running", params: { script: "/tmp/work/running_script.py" }, result: { ms: 900 }, updatedAt: 30 },
		],
	}, null, 2)}\n`;
	writeFileSync(queueFile, snapshot);
	const jobs = await command.handler("jobs", ctx);
	assert.equal(jobs.ok, true);
	const jobLines = jobs.text.split("\n");
	assert.equal(jobLines[0], "作业 1 个在跑 / 共 3 个：");
	assert.equal(jobLines.length, 4);
	assert.match(jobLines[1], /job-run · running · 1 s · running_script\.py$/);
	assert.match(jobLines[2], /job-done · completed · 2 s · done\.py$/);
	assert.match(jobLines[3], /job-render · queued · 0 s · render_scene\.py$/);
	assert.equal(readFileSync(queueFile, "utf8"), snapshot);
	const limited = await (await fetch(`http://127.0.0.1:${record.port}/host/jobs?limit=1`)).json();
	assert.equal(limited.ok, true);
	assert.equal(limited.running, 1);
	assert.equal(limited.total, 3);
	assert.equal(limited.jobs.length, 1);
	assert.equal(limited.jobs[0].id, "job-run");
	const ws = new WebSocket(`ws://127.0.0.1:${record.port}/addon`);
	const messages = [];
	ws.addEventListener("message", (event) => messages.push(JSON.parse(String(event.data))));
	ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "handshake", instanceId: "inst-tui", kind: "user-gui", version: "2.1.1", protocol: 13, project: "TUI Presence", capabilities: ["scene.read", "presence_update"] })));
	const ok = await waitFor(() => messages.find((message) => message.type === "handshake_ok"), { label: "handshake_ok" });
	const runtime = ok.settings.runtime;
	ws.send(JSON.stringify({ type: "settings_ack", settings: { applied: ["runtime"], pending: [], failed: [], loaded_versions: runtime.versions, runtime: { root: runtime.root, form: runtime.form, manifest_mismatch: [], manifest_ms: runtime.manifest_ms, import_ms: 4 } } }));
	await waitFor(() => gatewayReadyOnPort(record.port), { label: "extension addon ready" });
	const pushed = [];
	const viewFile = { path: null };
	ws.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data));
		if (message.type === "presence_update") pushed.push(message.params.presence);
		if (message.type === "get_viewport_screenshot" && message.params.spec) {
			viewFile.path = message.params.spec.path;
			writeFileSync(viewFile.path, TINY_PNG);
			const info = defaultViewInfo(message.params.spec, TINY_PNG);
			ws.send(JSON.stringify({ status: "success", result: JSON.stringify(info), requestId: message.requestId }));
		}
	});
	const headers = { "content-type": "application/json", "X-PI-Host-Id": record.hostId, "X-PI-Session-Id": "session-tui", "X-PI-Agent-Id": "main", "X-PI-Agent-Role": "main" };
	const lease = await fetch(`http://127.0.0.1:${record.port}/lease`, { method: "POST", headers, body: JSON.stringify({ action: "attach" }) });
	assert.equal(lease.status, 200);
	assert.equal((await lease.json()).ok, true);
	const seen = await pi.tools.get("blender_see").execute("tui-see", { force: true }, null, null, ctx);
	assert.equal(seen.isError, false, seen.content[0].text);
	await waitFor(() => pushed.length === 1, { label: "TUI presence update" });
	const presence = await command.handler("presence", ctx);
	assert.equal(presence.ok, true);
	const presenceLines = presence.text.split("\n");
	assert.equal(presenceLines[0], "Blender Presence · 1 agent");
	assert.match(presenceLines[1], /^A1 · main · viewport · \d+ s 前 · user-gui:inst-tui$/);
	assert.equal(pushed.length, 1);
	const help = await command.handler("help", ctx);
	assert.match(help.text, /\/blender status\|doctor\|jobs\|presence/);
	assert.match(help.text, /blender_see/);
	const unknown = await command.handler("install-everything", ctx);
	assert.equal(unknown.ok, false);
	assert.match(unknown.text, /Usage: \/blender status\|doctor\|jobs\|presence/);
	assert.equal(notifications.at(-1).type, "error");
	ws.close();
	await pi.handlers.get("session_shutdown")();
});

async function gatewayReadyOnPort(port) {
	const response = await fetch(`http://127.0.0.1:${port}/status`);
	const status = await response.json();
	return status.ready === true && status.addon.ready === true;
}
