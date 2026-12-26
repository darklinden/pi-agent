import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installVisionRuntime } from "../assets/blender/vision/install.mjs";
import { visionInstallLayout } from "../assets/blender/vision/install-info.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REAL_CACHE = join(ROOT, "pi-home/pi-blender/blender/vision/cache");
const HAVE_CACHE = existsSync(join(REAL_CACHE, "wheels")) && existsSync(join(REAL_CACHE, "models"));
const VISION = join(ROOT, "assets/blender/vision");

function sandbox(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const root = mkdtempSync(join(ROOT, "tmp", `vision-transaction-${label}-`));
	t.after(() => {
		const result = spawnSync(join(ROOT, "bin/trash"), [root], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
	});
	return root;
}

const FAKE_PYTHON = [
	"#!/bin/sh",
	'if [ "$1" = "-c" ]; then',
	'  case "$2" in',
	'    *sys.version_info*) printf \'{"executable":"%s","major":3,"minor":11,"micro":9,"implementation":"CPython","machine":"arm64","gilDisabled":false}\\n\' "$0"; exit 0;;',
	'    *"import cv2,numpy"*) if [ "$FAKE_VISION_MODE" = "probe-fail" ]; then exit 17; fi; echo \'{"cv2":"5.0.0.93","numpy":"2.4.6","onnxruntime":null}\'; exit 0;;',
	"  esac",
	"fi",
	'if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then',
	'  target="$3"; mkdir -p "$target/bin" || exit 31; cp "$0" "$target/bin/python" || exit 31; chmod 700 "$target/bin/python"; exit 0',
	"fi",
	'if [ "$1" = "-m" ] && [ "$2" = "pip" ]; then',
	'  if [ "$FAKE_VISION_MODE" = "pip-fail" ]; then echo "synthetic pip failure" >&2; exit 42; fi',
	'  echo staged-pip-ok >> "$0.install.log"; exit 0',
	"fi",
	"exit 0",
	"",
].join("\n");

function fakeFetch(lock, model, wrongModel) {
	const byName = new Map(lock.packages.flatMap((pkg) => pkg.files.map((file) => [file.filename, file])));
	return async (url) => {
		const value = String(url);
		if (value.startsWith("https://pypi.org/")) {
			const urls = [...byName.entries()].map(([filename, file]) => ({ filename, url: "https://files.invalid/" + filename, digests: { sha256: file.sha256 }, size: file.size }));
			return new Response(JSON.stringify({ urls }), { status: 200 });
		}
		if (value === model.url && wrongModel) return new Response(Buffer.alloc(model.bytes), { status: 200 });
		throw new Error(`unexpected synthetic fetch ${value}`);
	};
}

function seedOld(layout) {
	mkdirSync(join(layout.venvDir, "bin"), { recursive: true });
	writeFileSync(join(layout.venvDir, "OLD-VENV-SENTINEL"), "old-venv\n");
	mkdirSync(layout.modelsDir, { recursive: true });
	writeFileSync(layout.modelFile, "old-model\n");
	writeFileSync(layout.modelsYml, "old-models-yml\n");
	writeFileSync(layout.labelsFile, "old-labels\n");
	writeFileSync(layout.docsFile, "old-docs\n");
	writeFileSync(layout.stateFile, "{\"old\":\"install-state\"}\n");
	writeFileSync(join(layout.sharedVisionDir, "install-requirements.lock"), "old-requirements\n");
}

function assertOld(layout) {
	assert.equal(readFileSync(join(layout.venvDir, "OLD-VENV-SENTINEL"), "utf8"), "old-venv\n");
	assert.equal(readFileSync(layout.modelFile, "utf8"), "old-model\n");
	assert.equal(readFileSync(layout.modelsYml, "utf8"), "old-models-yml\n");
	assert.equal(readFileSync(layout.labelsFile, "utf8"), "old-labels\n");
	assert.equal(readFileSync(layout.docsFile, "utf8"), "old-docs\n");
	assert.equal(readFileSync(layout.stateFile, "utf8"), "{\"old\":\"install-state\"}\n");
	assert.equal(readFileSync(join(layout.sharedVisionDir, "install-requirements.lock"), "utf8"), "old-requirements\n");
	assert.equal(existsSync(layout.python), false);
}

async function runFailure(t, mode, wrongModel = false) {
	const root = sandbox(t, mode);
	const home = join(root, "home", "blender");
	const layout = visionInstallLayout(home);
	seedOld(layout);
	mkdirSync(join(layout.sharedVisionDir, "cache"), { recursive: true });
	cpSync(join(REAL_CACHE, "wheels"), join(layout.sharedVisionDir, "cache", "wheels"), { recursive: true });
	if (!wrongModel) cpSync(join(REAL_CACHE, "models"), join(layout.sharedVisionDir, "cache", "models"), { recursive: true });
	const fake = join(root, "fake-python");
	writeFileSync(fake, FAKE_PYTHON, { mode: 0o700 });
	chmodSync(fake, 0o700);
	const lock = JSON.parse(readFileSync(join(VISION, "requirements.lock"), "utf8"));
	const model = JSON.parse(readFileSync(join(VISION, "model-pins.json"), "utf8")).models.find((entry) => entry.id === "yolov5n");
	const previous = process.env.FAKE_VISION_MODE;
	process.env.FAKE_VISION_MODE = mode;
	try {
		await assert.rejects(installVisionRuntime({
			homeDir: home,
			python: fake,
			platform: "darwin",
			arch: "arm64",
			fetchImpl: fakeFetch(lock, model, wrongModel),
			log: () => {},
		}));
	} finally {
		if (previous === undefined) delete process.env.FAKE_VISION_MODE;
		else process.env.FAKE_VISION_MODE = previous;
	}
	assertOld(layout);
}

test("vision installer keeps old venv, models, lock metadata and install state when pip fails", { skip: !HAVE_CACHE && "real verified wheels are not cached" }, async (t) => {
	await runFailure(t, "pip-fail");
});

test("vision installer keeps every old artifact when runtime probe fails after staged installation", { skip: !HAVE_CACHE && "real verified wheels are not cached" }, async (t) => {
	await runFailure(t, "probe-fail");
});

test("vision installer rejects a checksum-mismatched model download without touching active artifacts", { skip: !HAVE_CACHE && "real verified wheels are not cached" }, async (t) => {
	await runFailure(t, "model-checksum", true);
});

test("vision installer atomically replaces old artifacts only after staged pip and runtime probe succeed", { skip: !HAVE_CACHE && "real verified wheels are not cached" }, async (t) => {
	const root = sandbox(t, "commit");
	const home = join(root, "home", "blender");
	const layout = visionInstallLayout(home);
	const pins = JSON.parse(readFileSync(join(VISION, "model-pins.json"), "utf8"));
	seedOld(layout);
	cpSync(join(REAL_CACHE, "models", "yolov5n.onnx"), layout.modelFile);
	writeFileSync(layout.labelsFile, pins.labels.join("\n") + "\n");
	writeFileSync(layout.modelsYml, pins.models_yml);
	cpSync(join(VISION, "GPU-DIY.md"), layout.docsFile);
	mkdirSync(join(layout.sharedVisionDir, "cache"), { recursive: true });
	cpSync(join(REAL_CACHE, "wheels"), join(layout.sharedVisionDir, "cache", "wheels"), { recursive: true });
	cpSync(join(REAL_CACHE, "models"), join(layout.sharedVisionDir, "cache", "models"), { recursive: true });
	const fake = join(root, "fake-python");
	writeFileSync(fake, FAKE_PYTHON, { mode: 0o700 });
	chmodSync(fake, 0o700);
	const lock = JSON.parse(readFileSync(join(VISION, "requirements.lock"), "utf8"));
	const model = JSON.parse(readFileSync(join(VISION, "model-pins.json"), "utf8")).models.find((entry) => entry.id === "yolov5n");
	const state = await installVisionRuntime({
		homeDir: home,
		python: fake,
		platform: "darwin",
		arch: "arm64",
		fetchImpl: fakeFetch(lock, model, false),
		log: () => {},
	});
	assert.equal(state.status, "ready");
	assert.equal(state.env.cv2, "5.0.0.93");
	assert.equal(state.env.numpy, "2.4.6");
	assert.equal(JSON.parse(readFileSync(layout.stateFile, "utf8")).hashVerified, true);
	assert.equal(existsSync(join(layout.venvDir, "OLD-VENV-SENTINEL")), false);
	assert.equal(readFileSync(join(layout.venvDir, "bin", "python"), "utf8"), FAKE_PYTHON);
	assert.equal(readFileSync(layout.modelFile).equals(readFileSync(join(REAL_CACHE, "models", "yolov5n.onnx"))), true);
});

test("vision installer rolls back switched venv and output files when lock persistence fails", { skip: !HAVE_CACHE && "real verified wheels are not cached" }, async (t) => {
	const root = sandbox(t, "rollback");
	const home = join(root, "home", "blender");
	const layout = visionInstallLayout(home);
	const pins = JSON.parse(readFileSync(join(VISION, "model-pins.json"), "utf8"));
	seedOld(layout);
	cpSync(join(REAL_CACHE, "models", "yolov5n.onnx"), layout.modelFile);
	writeFileSync(layout.labelsFile, pins.labels.join("\n") + "\n");
	writeFileSync(layout.modelsYml, pins.models_yml);
	cpSync(join(VISION, "GPU-DIY.md"), layout.docsFile);
	mkdirSync(join(layout.sharedVisionDir, "cache"), { recursive: true });
	cpSync(join(REAL_CACHE, "wheels"), join(layout.sharedVisionDir, "cache", "wheels"), { recursive: true });
	cpSync(join(REAL_CACHE, "models"), join(layout.sharedVisionDir, "cache", "models"), { recursive: true });
	const fake = join(root, "fake-python");
	writeFileSync(fake, FAKE_PYTHON, { mode: 0o700 });
	chmodSync(fake, 0o700);
	const requirementsFile = join(layout.sharedVisionDir, "install-requirements.lock");
	renameSync(requirementsFile, requirementsFile + ".displaced");
	mkdirSync(requirementsFile);
	const lock = JSON.parse(readFileSync(join(VISION, "requirements.lock"), "utf8"));
	const model = pins.models.find((entry) => entry.id === "yolov5n");
	const beforeCommit = Object.fromEntries(
		[layout.modelFile, layout.labelsFile, layout.modelsYml, layout.docsFile].map((file) => [file, statSync(file).ino]),
	);
	await assert.rejects(installVisionRuntime({
		homeDir: home,
		python: fake,
		platform: "darwin",
		arch: "arm64",
		fetchImpl: fakeFetch(lock, model, false),
		log: () => {},
	}));
	assert.equal(readFileSync(join(layout.venvDir, "OLD-VENV-SENTINEL"), "utf8"), "old-venv\n");
	assert.equal(readFileSync(layout.modelFile).equals(readFileSync(join(REAL_CACHE, "models", "yolov5n.onnx"))), true);
	assert.equal(readFileSync(layout.modelsYml, "utf8"), pins.models_yml);
	assert.equal(readFileSync(layout.labelsFile, "utf8"), pins.labels.join("\n") + "\n");
	assert.equal(readFileSync(layout.docsFile).equals(readFileSync(join(VISION, "GPU-DIY.md"))), true);
	assert.equal(readFileSync(layout.stateFile, "utf8"), "{\"old\":\"install-state\"}\n");
	for (const [file, inode] of Object.entries(beforeCommit)) assert.equal(statSync(file).ino, inode);
	assert.equal(existsSync(requirementsFile), true);
});
