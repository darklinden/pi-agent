import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import { readVisionInstallState, visionInstallLayout, visionRuntimeReady } from "../assets/blender/vision/install-info.mjs";
import { installVisionRuntime, selectLockedWheels } from "../assets/blender/vision/install.mjs";
import { createVisionRuntime } from "../assets/blender/vision/runtime.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const referenceRoot = join(projectRoot, "third-party/dsh-blender-plugin");
const assetRoot = join(projectRoot, "assets/blender");
const visionRoot = join(assetRoot, "vision");
const fixtureRoot = "test/fixtures/vision";
const realAgentDir = join(projectRoot, "pi-home/pi-blender");
const realHome = join(realAgentDir, "blender");
const realPython = join(realHome, "vision/venv/bin/python");
const installed = existsSync(realPython);
const temporaryRoots = [];
const MAIN = { hostId: "host-vision", sessionId: "session-vision", agentId: "main", role: "main" };

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function pinnedSha256() {
	return JSON.parse(readFileSync(join(visionRoot, "model-pins.json"), "utf8")).models[0].sha256;
}

function sandbox(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-vision-${label}-`));
	temporaryRoots.push(root);
	return root;
}

after(() => {
	const failures = [];
	for (const root of temporaryRoots) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function callerHeaders(caller) {
	return {
		"x-pi-host-id": caller.hostId,
		"x-pi-session-id": caller.sessionId,
		"x-pi-agent-id": caller.agentId,
		"x-pi-agent-role": caller.role,
		"content-type": "application/json",
	};
}

async function post(port, pathname, body, caller = MAIN) {
	const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
		method: "POST",
		headers: callerHeaders(caller),
		body: JSON.stringify(body),
	});
	return { status: response.status, json: await response.json() };
}

async function postVision(port, op, args = {}, caller = MAIN) {
	return post(port, "/plan", { op, args }, caller);
}

function startGateway(agentDir, env, cwd = projectRoot) {
	return createBlenderGateway({
		agentDir,
		projectRoot,
		env,
		homedir: process.env.HOME,
		cwd,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
	});
}

function realEnvironment() {
	const env = { ...process.env, PIA_BLENDER_DNN: "on", PIA_BLENDER_VISION_MODEL: "yolov5n" };
	delete env.PIA_BLENDER_CONFIG;
	return env;
}

function walkFiles(root) {
	const files = [];
	const visit = (directory) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const full = join(directory, entry.name);
			if (entry.isDirectory()) visit(full);
			else if (entry.isFile()) files.push(relative(root, full).split(sep).join("/"));
		}
	};
	visit(root);
	return files.sort();
}

function pngChunk(type, data) {
	const name = Buffer.from(type);
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(zlib.crc32(Buffer.concat([name, data])) >>> 0);
	return Buffer.concat([length, name, data, crc]);
}

function oversizedPngHeader(width, height) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 2;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk("IHDR", header),
		pngChunk("IEND", Buffer.alloc(0)),
	]);
}

test("bundled vision worker is byte-identical to the pinned reference and model bytes are not redistributed", () => {
	const manifest = JSON.parse(readFileSync(join(assetRoot, "manifest.json"), "utf8"));
	const component = manifest.components.find((item) => item.id === "runtime-vision-worker");
	assert.ok(component);
	assert.equal(component.license, "BSD-3-Clause");
	assert.equal(component.source, "runtime/vision/worker");
	assert.equal(component.path, "assets/blender/vision/worker");
	const referenceSource = join(referenceRoot, component.source);
	const referenceFiles = walkFiles(referenceSource);
	assert.deepEqual(component.files.map((file) => file.path), referenceFiles);
	for (const file of component.files) {
		const expected = readFileSync(join(referenceSource, file.path));
		assert.deepEqual(readFileSync(join(projectRoot, component.path, file.path)), expected, file.path);
		assert.equal(file.sha256, sha256(expected));
		assert.equal(file.bytes, expected.length);
	}
	const lock = readFileSync(join(visionRoot, "requirements.lock"));
	assert.deepEqual(lock, readFileSync(join(referenceRoot, "runtime/vision/requirements.lock")));
	assert.deepEqual(readFileSync(join(visionRoot, "GPU-DIY.md")), readFileSync(join(referenceRoot, "runtime/vision/assets/GPU-DIY.md")));
	const notice = readFileSync(join(assetRoot, "NOTICE.md"), "utf8");
	assert.match(notice, /Host-local vision runtime/);
	assert.match(notice, /runtime\/vision\/worker/);
	assert.match(notice, /GPL-3\.0/);
	assert.match(notice, /No model weights or Python wheels are redistributed/);
	const pinned = JSON.parse(readFileSync(join(visionRoot, "model-pins.json"), "utf8"));
	assert.equal(pinned.models.length, 1);
	assert.deepEqual(pinned.models[0], {
		id: "yolov5n",
		filename: "yolov5n.onnx",
		url: "https://github.com/ultralytics/yolov5/releases/download/v7.0/yolov5n.onnx",
		bytes: 3981910,
		sha256: "04f0e55c26f58d17145b36045780fe1250d5bd2187543e11568e5141d05b3262",
		license: "GPL-3.0",
	});
	assert.equal(pinned.labels.length, 80);
	assert.equal(pinned.labels[0], "person");
	assert.equal(pinned.labels[32], "sports ball");
	assert.match(pinned.models_yml, /^%YAML:1\.0\n---\nyolov5n:\n  model: yolov5n\.onnx\n/);
	assert.equal(existsSync(join(visionRoot, "models")), false);
	assert.equal(existsSync(join(visionRoot, "venv")), false);
});

test("installer selects only hash-pinned wheels compatible with Python and platform", () => {
	const lock = JSON.parse(readFileSync(join(visionRoot, "requirements.lock"), "utf8"));
	const wheels = selectLockedWheels(lock, { major: 3, minor: 11 }, "darwin-arm64");
	assert.deepEqual(wheels.map((wheel) => wheel.filename), [
		"opencv_python_headless-5.0.0.93-cp37-abi3-macosx_13_0_arm64.whl",
		"numpy-2.4.6-cp311-cp311-macosx_11_0_arm64.whl",
	]);
	assert.deepEqual(wheels.map((wheel) => wheel.sha256), [
		"030ca5e0837a2963ab36ef896baa9767eb8d2b83353fb28af5a521e40dd8756f",
		"110f8b71aacb688ec69062bb7f6938a0f8acb01b7c1c4beb453c65b6d234584d",
	]);
	assert.deepEqual(wheels.map((wheel) => wheel.size), [48322581, 14964111]);
	assert.throws(() => selectLockedWheels(lock, { major: 3, minor: 15 }, "darwin-arm64"), /no locked wheel for numpy/);
	assert.throws(() => selectLockedWheels(lock, { major: 3, minor: 11 }, "plan9-mips"), /no locked wheel for opencv-python-headless/);
	assert.throws(() => selectLockedWheels({ format: "unknown" }, { major: 3, minor: 11 }, "darwin-arm64"), /unsupported/);
});

test("explicit installer assembles the pinned runtime end to end and status rejects corrupted installed artifacts", { skip: (!installed || !existsSync(join(realHome, "vision/cache/wheels"))) && "managed runtime and verified caches are not present in this workspace", timeout: 300_000 }, async () => {
	const root = sandbox("install-e2e");
	const homeDir = join(root, "pi-blender/blender");
	const layout = visionInstallLayout(homeDir);
	mkdirSync(layout.sharedVisionDir, { recursive: true });
	symlinkSync(join(realHome, "vision/cache"), join(layout.sharedVisionDir, "cache"), "dir");
	const lock = JSON.parse(readFileSync(join(visionRoot, "requirements.lock"), "utf8"));
	const selected = selectLockedWheels(lock, { major: 3, minor: 11 }, "darwin-arm64");
	const metadataRequests = [];
	const fetchImpl = async (url) => {
		const parsed = new URL(String(url));
		if (parsed.protocol !== "https:" || parsed.hostname !== "pypi.org" || !parsed.pathname.startsWith("/pypi/")) {
			throw new Error(`installer unexpectedly requested ${parsed.href}`);
		}
		metadataRequests.push(parsed.pathname);
		const wheel = selected.find((entry) => entry.name === decodeURIComponent(parsed.pathname.split("/")[2]));
		if (!wheel) throw new Error(`unexpected metadata request ${parsed.pathname}`);
		return {
			ok: true,
			json: async () => ({
				urls: [{
					filename: wheel.filename,
					size: wheel.size,
					digests: { sha256: wheel.sha256 },
					url: `https://files.pythonhosted.org/packages/pinned/${wheel.filename}`,
				}],
			}),
		};
	};
	const state = await installVisionRuntime({
		homeDir,
		sharedRoot: homeDir,
		python: realPython,
		fetchImpl,
		log: () => {},
		now: () => Date.UTC(2026, 11, 26, 12, 0, 0),
	});
	assert.deepEqual(metadataRequests.sort(), ["/pypi/numpy/2.4.6/json", "/pypi/opencv-python-headless/5.0.0.93/json"]);
	assert.equal(state.status, "ready");
	assert.equal(state.source, "managed");
	assert.equal(state.python, layout.python);
	assert.equal(state.hashPolicy, "require-hashes");
	assert.equal(state.hashVerified, true);
	assert.equal(state.pythonVersion, "3.11.15");
	assert.deepEqual({ cv2: state.env.cv2, numpy: state.env.numpy, onnxruntime: state.env.onnxruntime }, { cv2: "5.0.0", numpy: "2.4.6", onnxruntime: null });
	assert.deepEqual(state.models.available, ["yolov5n"]);
	assert.equal(state.updatedAt, "2026-12-26T12:00:00.000Z");
	assert.equal(existsSync(layout.python), true);
	assert.equal(existsSync(layout.modelsYml), true);
	assert.equal(existsSync(layout.labelsFile), true);
	assert.equal(existsSync(layout.docsFile), true);
	assert.equal(existsSync(layout.stateFile), true);
	assert.match(readFileSync(join(layout.sharedVisionDir, "install-requirements.lock"), "utf8"), /opencv-python-headless==5\.0\.0\.93 --hash=sha256:030ca5e/);
	assert.equal(JSON.parse(readFileSync(layout.stateFile, "utf8")).models.modelSha256, pinnedSha256());
	assert.equal(readVisionInstallState(homeDir, homeDir)?.status, "ready");
	assert.equal(visionRuntimeReady(homeDir, homeDir), true);
	appendFileSync(layout.modelFile, Buffer.from([0]));
	assert.equal(readVisionInstallState(homeDir, homeDir), null);
	assert.equal(visionRuntimeReady(homeDir, homeDir), true);
	const libDir = join(layout.venvDir, "lib");
	const packageDir = join(libDir, readdirSync(libDir).find((name) => /^python3\.11/.test(name)), "site-packages");
	renameSync(join(packageDir, "cv2"), join(packageDir, "cv2-disabled"));
	assert.equal(visionRuntimeReady(homeDir, homeDir), false);
	const runtime = createVisionRuntime({ homeDir, sharedRoot: homeDir, env: { ...process.env, PIA_BLENDER_DNN: "on" }, model: "yolov5n", cwd: projectRoot });
	try {
		const status = await runtime.op("vision_status");
		assert.equal(status.ok, true);
		assert.equal(status.install, null);
		assert.equal(status.env.python, null);
		assert.equal(status.env.cv2, null);
		assert.equal(status.worker.state, "stopped");
		const analyzed = await runtime.op("vision_analyze", { path: `${fixtureRoot}/scene-a.png` });
		assert.equal(analyzed.ok, false);
		assert.equal(analyzed.code, "vision_unavailable");
		assert.equal(analyzed.stage, "vision");
		assert.equal(runtime.workerStatus().worker.state, "stopped");
	} finally {
		await runtime.dispose();
	}
});

test("host-local status, help and pass work without a worker while worker-backed ops stay structured vision_unavailable", async () => {
	const root = sandbox("absent");
	const homeDir = join(root, "pi-blender/blender");
	const runtime = createVisionRuntime({ homeDir, env: {}, model: "yolov5n", cwd: projectRoot });
	try {
		const status = await runtime.op("vision_status");
		assert.equal(status.ok, true);
		assert.equal(status.home, homeDir);
		assert.equal(status.env.source, "managed");
		assert.equal(status.env.cv2, null);
		assert.equal(status.install, null);
		assert.equal(status.worker.state, "stopped");
		assert.equal(status.worker.pid, null);
		assert.equal(status.dnn.enabled, false);
		assert.equal(status.dnn.backend, "opencv");
		assert.equal(status.dnn.models.configured, "yolov5n");
		assert.deepEqual(status.dnn.models.available, []);
		const help = await runtime.op("vision_help");
		assert.equal(help.ok, true);
		assert.match(help.text, /vision_detect/);
		assert.match(help.text, /PIA_BLENDER_DNN/);
		assert.equal(help.text.includes("DSH_BLENDER_DNN"), false);
		const pass = await runtime.op("vision_pass", { manifests: [`${fixtureRoot}/pass-manifest.json`] });
		assert.equal(pass.ok, true);
		assert.equal(pass.frames.length, 1);
		assert.equal(pass.frames[0].depth.mean, 5.062351);
		assert.equal(pass.frames[0].objects.rows[0].name, "Cube");
		assert.equal(runtime.workerStatus().worker.state, "stopped");
		assert.equal(existsSync(join(homeDir, "vision/venv")), false);
		assert.equal(existsSync(join(homeDir, "vision/models")), false);
		const calls = {
			vision_analyze: { path: `${fixtureRoot}/scene-a.png` },
			vision_compare: { ref: `${fixtureRoot}/scene-a.png`, candidate: `${fixtureRoot}/scene-b.png` },
			vision_detect: { path: `${fixtureRoot}/detect-scene.png` },
			vision_track: { frames: [`${fixtureRoot}/motion-00.png`] },
			vision_selftest: {},
		};
		for (const [op, args] of Object.entries(calls)) {
			const result = await runtime.op(op, args);
			assert.equal(result.ok, false, op);
			assert.equal(result.op, op);
			assert.equal(result.code, "vision_unavailable", op);
			assert.equal(result.stage, "vision", op);
			assert.equal(result.retryable, false, op);
			assert.equal(result.fallback.kind, "unavailable", op);
			assert.equal(result.evidence.installed, false, op);
			assert.equal(result.evidence.python, realPython.replace(realHome, homeDir), op);
			assert.match(result.fix, /install\.mjs/);
		}
		assert.equal(runtime.workerStatus().worker.state, "stopped");
	} finally {
		await runtime.dispose();
	}
});

test("live Gateway keeps structured HTTP 503 vision_unavailable when the worker is absent", async () => {
	const root = sandbox("http-absent");
	const agentDir = join(root, "pi-blender");
	const homeDir = join(agentDir, "blender");
	mkdirSync(agentDir, { recursive: true });
	const gateway = startGateway(agentDir, { ...process.env, PIA_BLENDER_DNN: "on", PIA_BLENDER_VISION_MODEL: "yolov5n" });
	try {
		await gateway.start();
		for (const [op, args] of [
			["vision_status", {}],
			["vision_help", {}],
			["vision_pass", { manifests: [`${fixtureRoot}/pass-manifest.json`] }],
		]) {
			const response = await postVision(gateway.port, op, args);
			assert.equal(response.status, 200, op);
			assert.equal(response.json.ok, true, op);
			assert.equal(response.json.result.ok, true, op);
		}
		const status = await postVision(gateway.port, "vision_status");
		assert.equal(status.json.result.worker.state, "stopped");
		assert.equal(status.json.result.install, null);
		const calls = {
			vision_analyze: { path: `${fixtureRoot}/scene-a.png` },
			vision_compare: { ref: `${fixtureRoot}/scene-a.png`, candidate: `${fixtureRoot}/scene-b.png` },
			vision_detect: { path: `${fixtureRoot}/detect-scene.png` },
			vision_track: { frames: [`${fixtureRoot}/motion-00.png`] },
			vision_selftest: {},
		};
		for (const [op, args] of Object.entries(calls)) {
			const response = await postVision(gateway.port, op, args);
			assert.equal(response.status, 503, op);
			assert.equal(response.json.ok, false, op);
			assert.equal(response.json.code, "vision_unavailable", op);
			assert.equal(response.json.stage, "vision", op);
			assert.equal(response.json.retryable, false, op);
			assert.equal(response.json.fallback.kind, "unavailable", op);
			assert.equal(response.json.evidence.installed, false, op);
			assert.equal(typeof response.json.fix, "string", op);
		}
		assert.equal(existsSync(join(homeDir, "vision/venv")), false);
		assert.equal(existsSync(join(homeDir, "vision/models")), false);
		assert.equal(gateway.sessions.list().length, 0);
	} finally {
		await gateway.stop();
	}
});

test("installed worker analyzes without a model, while missing models and disabled DNN fail closed", { skip: !installed && "managed vision runtime is not installed in this workspace" }, async () => {
	const root = sandbox("missing-model");
	const homeDir = join(root, "pi-blender/blender");
	mkdirSync(join(homeDir, "vision"), { recursive: true });
	symlinkSync(join(realHome, "vision/venv"), join(homeDir, "vision/venv"), "dir");
	const runtime = createVisionRuntime({ homeDir, env: { ...process.env, PIA_BLENDER_DNN: "on" }, model: "yolov5n", cwd: projectRoot });
	try {
		const missing = await runtime.op("vision_detect", { path: `${fixtureRoot}/detect-scene.png` });
		assert.equal(missing.ok, false);
		assert.equal(missing.code, "dnn_no_model");
		assert.equal(missing.stage, "config");
		assert.equal(missing.retryable, false);
		assert.equal(missing.evidence.modelsYml, false);
		assert.equal(runtime.workerStatus().worker.state, "stopped");
		const analyzed = await runtime.op("vision_analyze", { path: `${fixtureRoot}/scene-a.png` });
		assert.equal(analyzed.ok, true);
		assert.equal(analyzed.width, 160);
		assert.equal(analyzed.foreground.bbox.join(","), "31,27,90,86");
		mkdirSync(join(homeDir, "vision/models"), { recursive: true });
		writeFileSync(join(homeDir, "vision/models/other.onnx"), "not-a-real-model");
		const unconfigured = await runtime.op("vision_detect", { path: `${fixtureRoot}/detect-scene.png` });
		assert.equal(unconfigured.ok, false);
		assert.equal(unconfigured.code, "vision_model_unconfigured");
		assert.equal(unconfigured.stage, "config");
		assert.equal(unconfigured.details.onnxCount, 1);
		assert.equal(unconfigured.details.modelsYml, join(homeDir, "vision/models/models.yml"));
		const pins = JSON.parse(readFileSync(join(visionRoot, "model-pins.json"), "utf8"));
		writeFileSync(join(homeDir, "vision/models/models.yml"), pins.models_yml);
		writeFileSync(join(homeDir, "vision/models/coco80.txt"), `${pins.labels.join("\n")}\n`);
		const missingFile = await runtime.op("vision_detect", { path: `${fixtureRoot}/detect-scene.png` });
		assert.equal(missingFile.ok, false);
		assert.equal(missingFile.code, "vision_model_unconfigured");
		assert.equal(missingFile.stage, "config");
		assert.equal(missingFile.details.field, "model");
		assert.equal(missingFile.details.modelPath, join(homeDir, "vision/models/yolov5n.onnx"));
	} finally {
		await runtime.dispose();
	}
	const disabled = createVisionRuntime({ homeDir, env: {}, model: "yolov5n", cwd: projectRoot });
	try {
		const result = await disabled.op("vision_detect", { path: `${fixtureRoot}/detect-scene.png` });
		assert.equal(result.ok, false);
		assert.equal(result.code, "dnn_disabled");
		assert.equal(result.stage, "config");
		assert.equal(result.evidence.featuresDnn, false);
		assert.equal(disabled.workerStatus().worker.state, "stopped");
	} finally {
		await disabled.dispose();
	}
});

test("vision inputs are bounded before work starts and worker rejects corrupt or oversized images with structured failures", { skip: !installed && "managed vision runtime is not installed in this workspace" }, async () => {
	const root = sandbox("bounds");
	writeFileSync(join(root, "not-image.png"), "not an image");
	writeFileSync(join(root, "oversize.png"), oversizedPngHeader(8001, 8000));
	const runtime = createVisionRuntime({ homeDir: realHome, env: realEnvironment(), model: "yolov5n", cwd: projectRoot });
	try {
		const hostRejected = [
			["vision_analyze", { path: "https://example.com/a.png" }, "vision_invalid_image"],
			["vision_analyze", { path: `${fixtureRoot}/*.png` }, "vision_invalid_image"],
			["vision_analyze", { path: `${fixtureRoot}/missing.png` }, "vision_invalid_image"],
			["vision_analyze", { path: `${fixtureRoot}/scene-a.png`, roi: { x: -1, y: 0, w: 2, h: 2 } }, "vision_input_invalid"],
			["vision_analyze", { path: `${fixtureRoot}/scene-a.png`, roi: { x: 0, y: 0, w: 1.5, h: 2 } }, "vision_input_invalid"],
			["vision_analyze", { path: `${fixtureRoot}/scene-a.png`, maxContours: 33 }, "vision_input_invalid"],
			["vision_track", { frames: Array(121).fill(`${fixtureRoot}/motion-00.png`) }, "vision_input_invalid"],
			["vision_track", { frames: [] }, "vision_input_invalid"],
			["vision_detect", { path: `${fixtureRoot}/scene-a.png`, model: "https://example.com/m.onnx" }, "vision_model_unsupported"],
		];
		for (const [op, args, code] of hostRejected) {
			const result = await runtime.op(op, args);
			assert.equal(result.ok, false, op);
			assert.equal(result.code, code, JSON.stringify(args));
			assert.equal(result.stage, "input", code);
			assert.equal(result.retryable, false, code);
			assert.equal(typeof result.fix, "string");
			assert.equal(result.fallback.kind, "unavailable");
		}
		assert.equal(runtime.workerStatus().worker.state, "stopped");
		const corrupt = await runtime.op("vision_analyze", { path: join(root, "not-image.png") });
		assert.equal(corrupt.ok, false);
		assert.equal(corrupt.code, "vision_invalid_image");
		assert.equal(corrupt.stage, "input");
		assert.equal(corrupt.retryable, false);
		assert.equal(corrupt.details.path, join(root, "not-image.png"));
		const oversize = await runtime.op("vision_analyze", { path: join(root, "oversize.png") });
		assert.equal(oversize.ok, false);
		assert.equal(oversize.code, "vision_image_too_large");
		assert.equal(oversize.stage, "input");
		assert.equal(oversize.retryable, false);
		assert.deepEqual(
			{ width: oversize.details.width, height: oversize.details.height, limit: oversize.details.limit },
			{ width: 8001, height: 8000, limit: 64_000_000 },
		);
		assert.equal(runtime.workerStatus().worker.alive, true);
	} finally {
		await runtime.dispose();
	}
	assert.equal(runtime.workerStatus().worker.state, "stopped");
});

test("real host-local vision worker serves all eight ops over session-free Gateway HTTP with deterministic fixtures", { skip: !installed && "managed vision runtime is not installed in this workspace", timeout: 180_000 }, async () => {
	const gateway = startGateway(realAgentDir, realEnvironment());
	let finalPid = null;
	let requestGrants = 0;
	const originalAuthorize = gateway.sessions.authorizeWrite.bind(gateway.sessions);
	gateway.sessions.authorizeWrite = (...args) => {
		requestGrants += 1;
		return originalAuthorize(...args);
	};
	try {
		await gateway.start();
		const port = gateway.port;
		const statusResponse = await postVision(port, "vision_status");
		assert.equal(statusResponse.status, 200);
		const status = statusResponse.json.result;
		assert.equal(statusResponse.json.ok, true);
		assert.equal(status.ok, true);
		assert.equal(status.home, realHome);
		assert.equal(status.env.source, "managed");
		assert.equal(status.env.cv2, "5.0.0");
		assert.equal(status.env.numpy, "2.4.6");
		assert.equal(status.env.onnxruntime, null);
		assert.equal(status.env.python, join(realHome, "vision/venv/bin/python"));
		assert.equal(status.install.status, "ready");
		assert.equal(status.install.hashVerified, true);
		assert.equal(status.install.hashPolicy, "require-hashes");
		assert.equal(status.install.pythonVersion, "3.11.15");
		assert.equal(status.install.models.modelSha256, "04f0e55c26f58d17145b36045780fe1250d5bd2187543e11568e5141d05b3262");
		assert.deepEqual(status.install.models.available, ["yolov5n"]);
		assert.equal(status.install.licenses.find((item) => item.name === "yolov5n").license, "GPL-3.0");
		assert.equal(status.worker.state, "stopped");
		assert.equal(status.worker.pid, null);
		assert.equal(status.worker.alive, false);
		assert.equal(status.dnn.enabled, true);
		assert.equal(status.dnn.envLocked, true);
		assert.equal(status.dnn.backend, "opencv");
		assert.equal(status.dnn.models.configured, "yolov5n");
		const helpResponse = await postVision(port, "vision_help");
		assert.equal(helpResponse.status, 200);
		assert.equal(helpResponse.json.result.ok, true);
		assert.match(helpResponse.json.result.text, /vision_track\(\{frames/);
		assert.match(helpResponse.json.result.text, /vision_detect/);
		const passResponse = await postVision(port, "vision_pass", { manifests: [`${fixtureRoot}/pass-manifest.json`] });
		assert.equal(passResponse.status, 200);
		const pass = passResponse.json.result;
		assert.equal(pass.ok, true);
		assert.equal(pass.frames.length, 1);
		assert.equal(pass.frames[0].depth.unit, "m");
		assert.equal(pass.frames[0].depth.mean, 5.062351);
		assert.equal(pass.frames[0].depth.valid_pixels, 255);
		assert.equal(pass.frames[0].normal.valid_ratio, 1);
		assert.equal(pass.frames[0].alpha.coverage, 0.449219);
		assert.deepEqual(pass.frames[0].objects.rows.map((row) => [row.name, row.pixels, row.median_depth_m]), [
			["Cube", 60, 3.930014],
			["Sphere", 55, 6.309964],
		]);
		assert.deepEqual(pass.frames[0].objects.rows[0].bbox, [2, 2, 8, 12]);
		assert.equal((await postVision(port, "vision_status")).json.result.worker.state, "stopped");
		assert.equal(requestGrants, 0);
		assert.equal(gateway.sessions.list().length, 0);
		assert.equal(gateway.connections.size, 0);
		assert.equal(gateway.instances.size, 0);

		const analyzeResponse = await postVision(port, "vision_analyze", { path: `${fixtureRoot}/scene-a.png`, maxContours: 8 });
		assert.equal(analyzeResponse.status, 200);
		const analyzed = analyzeResponse.json.result;
		assert.equal(analyzed.ok, true);
		assert.equal(analyzed.width, 160);
		assert.equal(analyzed.height, 120);
		assert.equal(analyzed.channels, 3);
		assert.equal(analyzed.full_width, 160);
		assert.equal(analyzed.foreground.bbox.join(","), "31,27,90,86");
		assert.equal(analyzed.contours_total, 1);
		assert.equal(analyzed.contours[0].area_px, 2732);
		assert.equal(analyzed.sharpness.laplacian_variance, 770.07);
		assert.equal(analyzed.color.space, "BGR byte order as decoded, 0-255");
		assert.equal(analyzed.configRevision, 0);
		const alive = await postVision(port, "vision_status");
		const firstPid = alive.json.result.worker.pid;
		assert.equal(alive.json.result.worker.state, "ready");
		assert.equal(alive.json.result.worker.alive, true);
		assert.equal(alive.json.result.worker.protocolVersion, 1);
		assert.equal(Number.isInteger(firstPid) && firstPid > 0, true);

		const compareResponse = await postVision(port, "vision_compare", { ref: `${fixtureRoot}/scene-a.png`, candidate: `${fixtureRoot}/scene-b.png` });
		const compared = compareResponse.json.result;
		assert.equal(compared.ok, true);
		assert.equal(compared.aligned, true);
		assert.equal(compared.align.requested, "ecc");
		assert.equal(compared.align.used, "ecc");
		assert.ok(Math.abs(compared.align.transform_2x3[0][2] - 3.9989) < 0.01);
		assert.ok(Math.abs(compared.align.transform_2x3[1][2] - 2.9984) < 0.01);
		assert.equal(compared.metrics.iou, 1);
		assert.equal(compared.metrics.changed_pct, 0);
		assert.deepEqual(compared.previews.map((item) => item.kind), ["aligned", "diff"]);
		for (const preview of compared.previews) {
			assert.equal(preview.path.startsWith(join(realHome, "vision/previews/")), true);
			assert.deepEqual([...readFileSync(preview.path).subarray(0, 4)], [137, 80, 78, 71]);
		}

		const trackArgs = { frames: ["motion-00.png", "motion-01.png", "motion-02.png", "motion-03.png"].map((name) => `${fixtureRoot}/${name}`), method: "lk" };
		const trackResponse = await postVision(port, "vision_track", trackArgs);
		const tracked = trackResponse.json.result;
		assert.equal(tracked.ok, true);
		assert.equal(tracked.method, "lk");
		assert.equal(tracked.tracks.length, 11);
		assert.equal(tracked.tracks_limit, 20);
		assert.deepEqual(tracked.tracks[0].displacement_px, [18, 0]);
		assert.equal(tracked.tracks[0].first_frame, 0);
		assert.equal(tracked.tracks[0].last_frame, 3);
		assert.deepEqual(tracked.tracks[0].points, [[51, 28], [57, 28], [63, 28], [69, 28]]);
		assert.deepEqual(tracked.motion.map((item) => item.points_tracked), [11, 11, 11]);
		const dense = (await postVision(port, "vision_track", { frames: trackArgs.frames })).json.result;
		assert.equal(dense.ok, true);
		assert.equal(dense.method, "farneback");
		assert.equal(dense.motion.length, 3);
		assert.equal(dense.tracks.length, 0);
		assert.ok(dense.motion[0].mean_dx_px > 1);

		const detectResponse = await postVision(port, "vision_detect", { path: `${fixtureRoot}/detect-scene.png` });
		const detected = detectResponse.json.result;
		assert.equal(detected.ok, true);
		assert.equal(detected.width, 640);
		assert.equal(detected.height, 640);
		assert.equal(detected.model.id, "yolov5n");
		assert.equal(detected.model.path, join(realHome, "vision/models/yolov5n.onnx"));
		assert.equal(detected.model.classes, 80);
		assert.equal(detected.backend, "opencv");
		assert.deepEqual(detected.device, { requested: "cpu", used: "cpu" });
		assert.equal(detected.provider, "cpu");
		assert.equal(detected.count, 1);
		assert.equal(detected.detections.length, 1);
		assert.equal(detected.detections[0].class, 32);
		assert.equal(detected.detections[0].label, "sports ball");
		assert.ok(Math.abs(detected.detections[0].confidence - 0.7993) < 0.0002);
		assert.deepEqual(detected.detections[0].xyxy.map((value) => Math.round(value)), [240, 200, 302, 262]);
		assert.equal(detected.counters.raw_candidates, 25200);
		assert.equal(detected.counters.after_nms, 1);

		const selfResponse = await postVision(port, "vision_selftest");
		const self = selfResponse.json.result;
		assert.equal(self.ok, true);
		assert.deepEqual(self.summary, { passed: 6, failed: 0, skipped: 0 });
		assert.deepEqual(self.checks.map((check) => [check.name, check.status]), [
			["import", "pass"],
			["synthetic_ops", "pass"],
			["contours", "pass"],
			["ecc", "pass"],
			["flow", "pass"],
			["dnn", "pass"],
		]);
		assert.equal(self.versions.python, "3.11.15");
		assert.equal(self.versions.cv2, "5.0.0");
		assert.equal(self.versions.numpy, "2.4.6");
		assert.equal(self.versions.onnxruntimeInstalled, false);
		assert.equal(self.checks.find((check) => check.name === "dnn").loaded, false);
		const foreign = await postVision(port, "vision_help", {}, { hostId: "host-foreign", sessionId: "session-foreign", agentId: "child-agent", role: "subagent" });
		assert.equal(foreign.status, 200);
		assert.equal(foreign.json.result.ok, true);

		process.kill(firstPid, "SIGKILL");
		let stopped = null;
		for (let attempt = 0; attempt < 100; attempt += 1) {
			stopped = (await postVision(port, "vision_status")).json.result;
			if (!stopped.worker.alive) break;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.equal(stopped.worker.alive, false);
		assert.equal(stopped.worker.state, "stopped");
		const recovered = (await postVision(port, "vision_analyze", { path: `${fixtureRoot}/scene-a.png`, maxContours: 8 })).json.result;
		assert.equal(recovered.ok, true);
		assert.equal(recovered.foreground.bbox.join(","), "31,27,90,86");
		const afterCrash = (await postVision(port, "vision_status")).json.result;
		assert.equal(afterCrash.worker.alive, true);
		assert.notEqual(afterCrash.worker.pid, firstPid);
		assert.ok(afterCrash.worker.restarts >= 1);
		finalPid = afterCrash.worker.pid;
		assert.equal(requestGrants, 0);
		assert.equal(gateway.sessions.list().length, 0);
		assert.equal(gateway.connections.size, 0);
	} finally {
		await gateway.stop();
	}
	if (finalPid) {
		assert.throws(
			() => process.kill(finalPid, 0),
			(error) => error.code === "ESRCH",
		);
	}
});

test("captured ticket 27 receipts carry real worker evidence without host-absolute paths", () => {
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	const ids = ["status", "analyze", "compare", "detect", "track", "pass", "selftest", "help"].map((name) => `t27-vision-${name}`);
	const receipts = Object.fromEntries(ids.map((id) => [id, manifest.fixtures[id]]));
	for (const id of ids) {
		const receipt = receipts[id];
		assert.ok(receipt, id);
		assert.equal(receipt.op, id.replace("t27-vision-", "vision_"));
		assert.equal(receipt.family, "vision");
		assert.equal(receipt.action, "plan");
		assert.deepEqual(receipt.route, { kind: "host-local" });
		assert.deepEqual(receipt.expect, { outer_ok: true, verdict: "pass", isError: false });
		assert.equal(receipt.response.ok, true, id);
		const text = JSON.stringify(receipt);
		assert.equal(text.includes(projectRoot), false, id);
		assert.equal(/"(?:\/opt|\/Users|\/home|\/tmp)\//.test(text), false, id);
	}
	assert.equal(manifest.observed.ticket27_real_gateway_captures, 8);
	assert.deepEqual(manifest.observed.ticket27_real_worker_captures, ids.filter((id) => !/(status|pass|help)$/.test(id)));
	const status = receipts["t27-vision-status"].response;
	assert.equal(status.home, "pi-home/pi-blender/blender");
	assert.equal(status.env.cv2, "5.0.0");
	assert.equal(status.install.hashVerified, true);
	assert.equal(status.worker.state, "stopped");
	assert.equal(receipts["t27-vision-analyze"].response.foreground.bbox.join(","), "31,27,90,86");
	const compare = receipts["t27-vision-compare"].response;
	assert.equal(compare.aligned, true);
	assert.equal(compare.align.used, "ecc");
	assert.equal(compare.previews.length, 2);
	assert.equal(compare.previews.every((preview) => preview.path.startsWith("pi-home/pi-blender/blender/vision/previews/")), true);
	const detect = receipts["t27-vision-detect"].response;
	assert.equal(detect.model.id, "yolov5n");
	assert.equal(detect.backend, "opencv");
	assert.equal(detect.detections[0].label, "sports ball");
	assert.equal(detect.detections[0].confidence, 0.7993);
	const track = receipts["t27-vision-track"].response;
	assert.equal(track.method, "lk");
	assert.equal(track.tracks.length, 11);
	assert.deepEqual(track.tracks[0].displacement_px, [18, 0]);
	const pass = receipts["t27-vision-pass"].response;
	assert.equal(pass.frames[0].depth.mean, 5.062351);
	assert.equal(pass.frames[0].objects.rows[0].median_depth_m, 3.930014);
	const self = receipts["t27-vision-selftest"].response;
	assert.deepEqual(self.summary, { passed: 6, failed: 0, skipped: 0 });
	assert.equal(self.checks.find((check) => check.name === "dnn").loaded, false);
	assert.match(receipts["t27-vision-help"].response.text, /vision_analyze/);
});
