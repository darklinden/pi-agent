import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const zsh = spawnSync("zsh", ["--version"], { encoding: "utf8" });
const hasZsh = zsh.status === 0;
const piPath = spawnSync("which", ["pi"], { encoding: "utf8" }).stdout.trim();
const cleanPath = [
	...new Set(
		[dirname(process.execPath), piPath ? dirname(piPath) : null, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean),
	),
].join(":");
const fixtures = new Set();

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function buildFixture(label, options = {}) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-front-${label}-`));
	fixtures.add(root);
	for (const relative of [
		"bin/pi-agent",
		"bin/trash",
		"bin/pi-blender",
		"assets/prepare-home.mjs",
		"assets/trash-roots.mjs",
		"assets/home-extensions.mjs",
		"assets/pi-permission.ts",
		"assets/pi-tps.ts",
		"assets/permission-rules.json",
		"assets/global-AGENTS.md",
		"assets/pi-blender.ts",
	]) {
		if ((options.omit ?? []).includes(relative)) continue;
		const destination = join(root, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(projectRoot, relative), destination);
		if (relative.startsWith("bin/")) chmodSync(destination, 0o755);
	}
	if (!(options.omit ?? []).includes("assets/blender")) {
		cpSync(join(projectRoot, "assets/blender"), join(root, "assets/blender"), { recursive: true });
		for (const omitted of options.omit ?? []) {
			if (!omitted.startsWith("assets/blender/")) continue;
			const target = join(root, omitted);
			if (existsSync(target)) chmodSync(target, 0o000);
		}
	}
	if (!(options.omit ?? []).includes("assets/subagent")) {
		cpSync(join(projectRoot, "assets/subagent"), join(root, "assets/subagent"), { recursive: true });
	}
	cpSync(join(projectRoot, "assets/plan-mode"), join(root, "assets/plan-mode"), { recursive: true });
	if (options.missingAsset) {
		const target = join(root, options.missingAsset);
		const trash = spawnSync(join(projectRoot, "bin/trash"), [target], { encoding: "utf8" });
		assert.equal(trash.status, 0, trash.stderr || trash.error?.message);
	}
	mkdirSync(join(root, "third-party"), { recursive: true });
	for (const [name, relative] of Object.entries({
		"pi-permission-rules": "third-party/pi-permission-rules",
		"yandy-pi-packages": "third-party/yandy-pi-packages",
	})) {
		const target = join(root, "third-party", name);
		mkdirSync(dirname(target), { recursive: true });
		symlinkSync(join(projectRoot, relative), target, "dir");
	}
	mkdirSync(join(root, "tmpdir"), { recursive: true });
	mkdirSync(join(root, "operator-home"), { recursive: true });
	mkdirSync(join(root, "workspace"), { recursive: true });
	return root;
}

function installFakePi(root) {
	const fakeBin = join(root, "fake-bin");
	const capture = join(root, "captured-pi-argv.txt");
	const envCapture = join(root, "captured-pi-env.txt");
	mkdirSync(fakeBin, { recursive: true });
	const fakePi = join(fakeBin, "pi");
	writeFileSync(
		fakePi,
		[
			"#!/bin/sh",
			': > "$FAKE_PI_CAPTURE"',
			'for argument in "$@"; do printf "%s\\n" "$argument" >> "$FAKE_PI_CAPTURE"; done',
			'printf "%s\\n" "$PIA_FRONT_PROBE_COUNT" "$PIA_BLENDER_GATEWAY_PORT" "$PI_CODING_AGENT_DIR" "$PIA_FRONT_HOME" "$PIA_FRONT_ENV_SOURCED" > "$FAKE_PI_ENV_CAPTURE"',
			"exit 0",
			"",
		].join("\n"),
	);
	chmodSync(fakePi, 0o755);
	return { capture, envCapture, PATH: `${fakeBin}:${cleanPath}`, FAKE_PI_CAPTURE: capture, FAKE_PI_ENV_CAPTURE: envCapture };
}

function cleanEnvironment(root, extra = {}) {
	return {
		PATH: cleanPath,
		HOME: join(root, "operator-home"),
		TMPDIR: join(root, "tmpdir"),
		LANG: "C",
		PIA_HOME_ROOT: join(root, "pi-home"),
		PIA_WORKSPACE: join(root, "workspace"),
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_AUTH_TOKEN: "synthetic-front-token",
		PIA_MODEL: "synthetic-model",
		PIA_PROTOCOL: "openai-completions",
		PIA_TAVILY: "off",
		TAVILY_API_KEY: "",
		...extra,
	};
}

function launch(root, args = [], env = {}, options = {}) {
	return spawnSync("zsh", [join(root, options.script ?? "bin/pi-blender"), ...args], {
		cwd: options.cwd ?? root,
		encoding: "utf8",
		env: cleanEnvironment(root, env),
	});
}

function extensionArguments(stdout) {
	const line = stdout.split("\n").find((candidate) => candidate.startsWith("exec pi "));
	assert.ok(line, `no exec line in stdout: ${stdout}`);
	const tokens = line.split(" ").filter(Boolean);
	const extensions = [];
	for (let index = 0; index < tokens.length; index += 1) {
		if (tokens[index] === "--extension") extensions.push(tokens[index + 1]);
	}
	return { line, tokens, extensions };
}

test("pi-blender dry-run plans only its own capability without writing any home state", { skip: !hasZsh }, () => {
	const root = buildFixture("dry-run");
	const result = launch(root, ["--mode", "rpc"], { PIA_DRY_RUN: "1", PIA_HOME_NAME: "ignored-home" });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /Blender: host startup skipped in dry run/);
	const home = join(root, "pi-home/pi-blender");
	const { extensions, tokens } = extensionArguments(result.stdout);
	assert.deepEqual(extensions, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/30-pi-blender.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.equal(tokens[tokens.indexOf("--agent-dir") + 1], home);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
	assert.equal(existsSync(join(root, "captured-pi-argv.txt")), false);
});

test("the unrelated trash helper is not a defining dependency of pi-blender", { skip: !hasZsh }, () => {
	const root = buildFixture("no-trash", { omit: ["bin/trash"] });
	const result = launch(root, ["--version"], { PIA_DRY_RUN: "1" });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /Blender: host startup skipped in dry run/);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
});

test("the real front mounts the Blender capability into pi-blender and hands off to pi without starting a host itself", { skip: !hasZsh }, () => {
	const root = buildFixture("apply");
	const fake = installFakePi(root);
	const result = launch(root, ["--print", "synthetic hello"], {
		PATH: fake.PATH,
		FAKE_PI_CAPTURE: fake.capture,
		FAKE_PI_ENV_CAPTURE: fake.envCapture,
		PIA_HOME_NAME: "pi-other",
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-blender");
	const argv = readFileSync(fake.capture, "utf8").trimEnd().split("\n");
	assert.equal(argv[argv.indexOf("--agent-dir") + 1], home);
	const extensions = argv.filter((argument, index) => index > 0 && argv[index - 1] === "--extension");
	assert.deepEqual(extensions, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/30-pi-blender.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.equal(realpathSync(join(home, "extensions/30-pi-blender.ts")), realpathSync(join(root, "assets/pi-blender.ts")));
	assert.equal(realpathSync(join(home, "skills/blender-modeling")), realpathSync(join(root, "assets/blender/skills/blender-modeling")));
	assert.equal(existsSync(join(root, "pi-home/pi-other/skills/blender-modeling")), false);
	assert.equal(existsSync(join(root, "pi-home/pi-other")), false);
	assert.equal(existsSync(join(home, "blender")), false, "the thin front leaves host state creation to the extension");
	assert.equal(existsSync(join(root, "operator-home/.dsh")), false);
});

test("pi-blender refuses to boot before writing when a defining asset or runtime dependency is missing", { skip: !hasZsh }, () => {
	for (const [label, options, pattern, prefix] of [
		["missing-module", { missingAsset: "assets/blender/ws.mjs" }, /ws\.mjs/, /^pi-blender: missing defining/m],
		["missing-inspect-module", { missingAsset: "assets/blender/inspect.mjs" }, /inspect\.mjs/, /^pi-blender: missing defining/m],
		["missing-skill-instructions", { missingAsset: "assets/blender/skills/blender-modeling/SKILL.md" }, /blender-modeling\/SKILL\.md/, /^pi-blender: missing defining/m],
		["missing-skill-reference", { missingAsset: "assets/blender/skills/blender-modeling/references/曲面算法.md" }, /references\/曲面算法\.md/, /^pi-blender: missing defining/m],
		["missing-skill-license", { missingAsset: "assets/blender/skills/blender-modeling/LICENSE" }, /blender-modeling\/LICENSE/, /^pi-blender: missing defining/m],
		["missing-addon", { missingAsset: "assets/blender/addon/dsh_blender_bridge.zip" }, /dsh_blender_bridge\.zip/, /^pi-blender: missing defining/m],
		["missing-runtime-marker", { missingAsset: "assets/blender/python/dsh_blender_runtime/__init__.py" }, /dsh_blender_runtime\/__init__\.py/, /^pi-blender: missing defining/m],
		["missing-runtime-file", { missingAsset: "assets/blender/python/dsh_blender_runtime/_migration.py" }, /dsh_blender_runtime\/_migration\.py/, /^pi-blender: shared plumbing or pi-blender dependencies are missing/m],
	]) {
		const root = buildFixture(label, options);
		const result = launch(root);
		assert.notEqual(result.status, 0, `${label} should fail closed`);
		assert.match(result.stderr, prefix, label);
		assert.match(result.stderr, pattern);
		assert.match(result.stderr, /pi-upgrade/, label);
		assert.equal(existsSync(join(root, "pi-home")), false, label);
		assert.equal(existsSync(join(root, "backups")), false, label);
		const dryRun = launch(root, [], { PIA_DRY_RUN: "1" });
		assert.notEqual(dryRun.status, 0, `${label} dry run should also fail closed`);
		assert.equal(existsSync(join(root, "pi-home")), false, `${label} dry run wrote state`);
		assert.equal(existsSync(join(root, "backups")), false, `${label} dry run wrote backups`);
	}
});

test("pi-blender loads its .env once and hands Blender environment through to pi", { skip: !hasZsh }, () => {
	const root = buildFixture("env");
	const fake = installFakePi(root);
	writeFileSync(
		join(root, ".env"),
		[
			"PIA_FRONT_PROBE_COUNT=$(( ${PIA_FRONT_PROBE_COUNT:-0} + 1 ))",
			"export PIA_FRONT_PROBE_COUNT",
			"PIA_BLENDER_GATEWAY_PORT=29991",
			"PIA_BLENDER_VISION_MODEL=yolov5n",
			"",
		].join("\n"),
	);
	const result = launch(root, [], {
		PATH: fake.PATH,
		FAKE_PI_CAPTURE: fake.capture,
		FAKE_PI_ENV_CAPTURE: fake.envCapture,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const captured = readFileSync(fake.envCapture, "utf8").trimEnd().split("\n");
	const home = join(root, "pi-home/pi-blender");
	assert.equal(captured[0], "1");
	assert.equal(captured[1], "29991");
	assert.equal(captured[2], home);
	assert.equal(captured[3], "pi-blender");
	assert.equal(captured[4], join(root, ".env"));
});
