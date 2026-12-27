import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SillyTavernPresetStore } from "../assets/sillytavern-presets.mjs";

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
	const root = mkdtempSync(join(projectRoot, "tmp", `sillytavern-front-${label}-`));
	fixtures.add(root);
	for (const relative of [
		"bin/pi-agent",
		"bin/trash",
		"bin/pi-sillytavern",
		"assets/prepare-home.mjs",
		"assets/trash-roots.mjs",
		"assets/home-extensions.mjs",
		"assets/pi-permission.ts",
		"assets/pi-tps.ts",
		"assets/permission-rules.json",
		"assets/global-AGENTS.md",
		"assets/pi-sillytavern.ts",
		"assets/sillytavern-extension.mjs",
		"assets/sillytavern-commands.mjs",
		"assets/sillytavern-presets.mjs",
		"assets/sillytavern-bootstrap.mjs",
		"assets/sillytavern/preset.json",
	]) {
		if ((options.omit ?? []).includes(relative)) continue;
		if (options.omitDefaultPreset && relative === "assets/sillytavern/preset.json") continue;
		const destination = join(root, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(projectRoot, relative), destination);
	}
	if (!options.omitDefaultPreset && !(options.omit ?? []).includes("assets/sillytavern/preset.json")) {
		writeFileSync(join(root, "assets/sillytavern/preset.json"), `${JSON.stringify(syntheticDocument("Benign front preset"), null, 2)}\n`);
	}
	if (!(options.omit ?? []).includes("assets/subagent")) {
		cpSync(join(projectRoot, "assets/subagent"), join(root, "assets/subagent"), { recursive: true });
	}
	cpSync(join(projectRoot, "assets/plan-mode"), join(root, "assets/plan-mode"), { recursive: true });
	mkdirSync(join(root, "third-party"), { recursive: true });
	if (options.withThirdParty !== false) {
		for (const [name, relative] of Object.entries({
			"pi-permission-rules": "third-party/pi-permission-rules",
			"yandy-pi-packages": "third-party/yandy-pi-packages",
		})) {
			const target = join(root, "third-party", name);
			mkdirSync(dirname(target), { recursive: true });
			symlinkSync(join(projectRoot, relative), target, "dir");
		}
	}
	mkdirSync(join(root, "tmpdir"), { recursive: true });
	mkdirSync(join(root, "operator-home"), { recursive: true });
	mkdirSync(join(root, "workspace"), { recursive: true });
	return root;
}

function installFakePi(root) {
	const fakeBin = join(root, "fake-bin");
	const capture = join(root, "captured-pi-argv.txt");
	mkdirSync(fakeBin, { recursive: true });
	const fakePi = join(fakeBin, "pi");
	writeFileSync(
		fakePi,
		[
			"#!/bin/sh",
			': > "$FAKE_PI_CAPTURE"',
			'for argument in "$@"; do printf "%s\\n" "$argument" >> "$FAKE_PI_CAPTURE"; done',
			"exit 0",
			"",
		].join("\n"),
	);
	chmodSync(fakePi, 0o755);
	return { fakeBin, capture, PATH: `${fakeBin}:${cleanPath}`, FAKE_PI_CAPTURE: capture };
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

function launch(root, script, args = [], env = {}, options = {}) {
	return spawnSync("zsh", [join(root, "bin", script), ...args], {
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

function capturedArgv(root, capture) {
	return readFileSync(capture, "utf8").trimEnd().split("\n");
}

function syntheticDocument(name = "Benign front preset") {
	return {
		preset_name: name,
		temperature: 0.55,
		openai_max_tokens: 768,
		top_p: 0.8,
		top_k: 40,
		prompts: [
			{
				identifier: "main",
				name: "Main",
				role: "system",
				content: "You are a concise synthetic front assistant for {{user}}.",
				enabled: true,
			},
			{
				identifier: "style",
				name: "Style",
				role: "user",
				content: "Keep the answer direct and synthetic.",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100000,
				order: [
					{ identifier: "main", enabled: true },
					{ identifier: "style", enabled: true },
				],
			},
		],
	};
}

test("the vendored default SillyTavern preset matches the reference bytes", () => {
	const bytes = readFileSync(join(projectRoot, "assets/sillytavern/preset.json"));
	assert.equal(bytes.length, 79_214);
	assert.equal(createHash("sha256").update(bytes).digest("hex"), "13b081cc7afcb70275da3f3822599985d934fc0a8400bae0cb76a824a4aa5296");
});

test("pi-sillytavern dry-run plans only its own capability and bootstrap without writing", { skip: !hasZsh }, () => {
	const root = buildFixture("dry-run");
	const result = launch(root, "pi-sillytavern", ["--mode", "rpc"], { PIA_DRY_RUN: "1", PIA_HOME_NAME: "ignored-home" });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /SillyTavern: bootstrap skipped in dry run/);
	const home = join(root, "pi-home/pi-sillytavern");
	const { extensions, tokens } = extensionArguments(result.stdout);
	assert.deepEqual(extensions, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/30-pi-sillytavern.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.ok(tokens[tokens.indexOf("--agent-dir") + 1] === home);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
	assert.equal(existsSync(join(root, "captured-pi-argv.txt")), false);
});

test("the real front mounts the extension, imports the default preset and hands off to pi in the target home", { skip: !hasZsh }, async () => {
	const root = buildFixture("apply");
	const fake = installFakePi(root);
	const result = launch(
		root,
		"pi-sillytavern",
		["--print", "synthetic hello"],
		{ PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture, PIA_HOME_NAME: "pi-other" },
	);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /SillyTavern: imported "Benign front preset"/);
	const home = join(root, "pi-home/pi-sillytavern");
	const argv = capturedArgv(root, fake.capture);
	assert.equal(argv[0], "--agent-dir");
	assert.equal(argv[1], home);
	assert.deepEqual(argv.slice(-2), ["--print", "synthetic hello"]);
	assert.equal(argv.includes("--no-extensions"), true);
	const extensionPaths = [];
	for (let index = 0; index < argv.length; index += 1) {
		if (argv[index] === "--extension") extensionPaths.push(argv[index + 1]);
	}
	assert.deepEqual(extensionPaths, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/30-pi-sillytavern.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	for (const name of ["00-pi-permission.ts", "10-pi-plan-mode.ts", "20-pi-sandbox.ts", "25-pi-tps.ts", "30-pi-sillytavern.ts", "40-pi-subagent.ts"]) {
		assert.equal(lstatSync(join(home, "extensions", name)).isSymbolicLink(), true);
	}
	assert.equal(readlinkSync(join(home, "extensions/30-pi-sillytavern.ts")), join(root, "assets/pi-sillytavern.ts"));
	const storeRoot = join(home, "sillytavern-presets");
	const marker = JSON.parse(readFileSync(join(storeRoot, "launcher-import.json"), "utf8"));
	const source = join(root, "assets/sillytavern/preset.json");
	const digest = createHash("sha256").update(readFileSync(source)).digest("hex");
	assert.equal(marker.source, source);
	assert.equal(marker.sha256, digest);
	assert.deepEqual(readdirSync(join(root, "pi-home")), ["pi-sillytavern"]);
	const store = new SillyTavernPresetStore({ agentDir: home });
	const active = await store.getActivePreset();
	assert.equal(active.id, marker.presetId);
	assert.equal(active.name, "Benign front preset");
	assert.deepEqual(await store.requestOverrides(), { temperature: 0.55, maxTokens: 768 });
});

test("pi-sillytavern reads .env once, resolves relative preset paths from launch cwd and reuses unchanged state", { skip: !hasZsh }, async () => {
	const root = buildFixture("dotenv-relative");
	const fake = installFakePi(root);
	const custom = join(root, "custom relative preset.json");
	writeFileSync(custom, `${JSON.stringify(syntheticDocument("Relative env preset"), null, 2)}\n`);
	writeFileSync(
		join(root, ".env"),
		[
			'PIA_SILLYTAVERN_PRESET="custom relative preset.json"',
			"PIA_HOME_NAME=ignored-dotenv-home",
			"PIA_TASTEFUL_FLAG=kept",
			"",
		].join("\n"),
	);
	const first = launch(root, "pi-sillytavern", ["--print", "hello"], { PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture });
	assert.equal(first.status, 0, first.stderr || first.stdout);
	assert.match(first.stdout, /SillyTavern: imported "Relative env preset"/);
	assert.equal((first.stdout.match(/Loading environment variables from/g) ?? []).length, 1);
	const home = join(root, "pi-home/pi-sillytavern");
	const capture = fake.capture;
	const argv = capturedArgv(root, capture);
	assert.equal(argv[argv.indexOf("--agent-dir") + 1], home);
	const markerPath = join(home, "sillytavern-presets/launcher-import.json");
	const firstMarker = JSON.parse(readFileSync(markerPath, "utf8"));
	assert.equal(firstMarker.source, custom);
	assert.equal((await new SillyTavernPresetStore({ agentDir: home }).getState()).presets.length, 1);

	const second = launch(root, "pi-sillytavern", ["--print", "again"], { PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture });
	assert.equal(second.status, 0, second.stderr || second.stdout);
	assert.match(second.stdout, /SillyTavern: using "Relative env preset".*unchanged/);
	assert.equal((second.stdout.match(/Loading environment variables from/g) ?? []).length, 1);
	const state = await new SillyTavernPresetStore({ agentDir: home }).getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, firstMarker.presetId);
	assert.equal(existsSync(join(root, "pi-home/ignored-dotenv-home")), false);
	assert.deepEqual(readdirSync(join(root, "pi-home")), ["pi-sillytavern"]);
	const capturedSecond = capturedArgv(root, capture);
	assert.equal(capturedSecond[capturedSecond.indexOf("--agent-dir") + 1], home);
});

test("missing, invalid or disabled frontend presets warn and still boot with prior state intact", { skip: !hasZsh }, async () => {
	const root = buildFixture("warnings");
	const fake = installFakePi(root);
	const env = { PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture };
	const first = launch(root, "pi-sillytavern", ["--print", "first"], env);
	assert.equal(first.status, 0, first.stderr || first.stdout);
	const home = join(root, "pi-home/pi-sillytavern");
	const storeRoot = join(home, "sillytavern-presets");
	const presetsBefore = readFileSync(join(storeRoot, "presets.json"));
	const markerBefore = readFileSync(join(storeRoot, "launcher-import.json"));
	const presetId = JSON.parse(markerBefore).presetId;

	const invalidPath = join(root, "invalid-fixture.json");
	writeFileSync(invalidPath, "{ not json");
	const invalid = launch(root, "pi-sillytavern", ["--print", "invalid"], {
		...env,
		PIA_SILLYTAVERN_PRESET: invalidPath,
	});
	assert.equal(invalid.status, 0, invalid.stderr || invalid.stdout);
	assert.match(invalid.stderr, /SillyTavern: WARNING - cannot import preset .*not valid JSON/);
	assert.deepEqual(capturedArgv(root, fake.capture).slice(-2), ["--print", "invalid"]);
	assert.deepEqual(readFileSync(join(storeRoot, "presets.json")), presetsBefore);
	assert.deepEqual(readFileSync(join(storeRoot, "launcher-import.json")), markerBefore);

	const missing = launch(root, "pi-sillytavern", ["--print", "missing"], {
		...env,
		PIA_SILLYTAVERN_PRESET: join(root, "absent-fixture.json"),
	});
	assert.equal(missing.status, 0, missing.stderr || missing.stdout);
	assert.match(missing.stderr, /SillyTavern: WARNING - preset file not found/);
	assert.deepEqual(capturedArgv(root, fake.capture).slice(-2), ["--print", "missing"]);
	assert.deepEqual(readFileSync(join(storeRoot, "presets.json")), presetsBefore);
	assert.deepEqual(readFileSync(join(storeRoot, "launcher-import.json")), markerBefore);

	const off = launch(root, "pi-sillytavern", ["--print", "off"], {
		...env,
		PIA_SILLYTAVERN_IMPORT: "off",
		PIA_SILLYTAVERN_FORCE_IMPORT: "1",
	});
	assert.equal(off.status, 0, off.stderr || off.stdout);
	assert.match(off.stdout, /launcher import disabled by PIA_SILLYTAVERN_IMPORT=off/);
	assert.deepEqual(capturedArgv(root, fake.capture).slice(-2), ["--print", "off"]);
	assert.deepEqual(readFileSync(join(storeRoot, "presets.json")), presetsBefore);
	assert.deepEqual(readFileSync(join(storeRoot, "launcher-import.json")), markerBefore);
	const active = await new SillyTavernPresetStore({ agentDir: home }).getActivePreset();
	assert.equal(active.id, presetId);
});

test("a missing default preset warns but does not block boot or create preset state", { skip: !hasZsh }, () => {
	const root = buildFixture("missing-default", { omitDefaultPreset: true });
	const fake = installFakePi(root);
	mkdirSync(join(root, "assets/sillytavern"), { recursive: true });
	const result = launch(root, "pi-sillytavern", ["--print", "hello"], { PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stderr, /SillyTavern: WARNING - preset file not found/);
	assert.deepEqual(capturedArgv(root, fake.capture).slice(-2), ["--print", "hello"]);
	assert.equal(existsSync(join(root, "pi-home/pi-sillytavern/sillytavern-presets")), false);
});

test("missing defining files or shared plumbing fail loud before writing any home or preset state", { skip: !hasZsh }, () => {
	for (const relative of [
		"assets/pi-sillytavern.ts",
		"assets/sillytavern-extension.mjs",
		"assets/sillytavern-commands.mjs",
		"assets/sillytavern-presets.mjs",
		"assets/sillytavern-bootstrap.mjs",
		"assets/home-extensions.mjs",
		"assets/prepare-home.mjs",
		"bin/pi-agent",
		"bin/trash",
	]) {
		const root = buildFixture(`missing-${relative.split("/").at(-1)}`, { omit: [relative] });
		const fake = installFakePi(root);
		const result = launch(root, "pi-sillytavern", ["--print", "never"], { PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture });
		assert.notEqual(result.status, 0, `${relative} should fail launch`);
		assert.match(result.stderr, /missing defining SillyTavern extension or dependency/);
		assert.ok(result.stderr.includes(relative));
		assert.equal(existsSync(join(root, "pi-home")), false, `${relative} wrote a home`);
		assert.equal(existsSync(join(root, "backups")), false, `${relative} wrote a backup`);
		assert.equal(existsSync(fake.capture), false);
	}
	const nonExecutable = buildFixture("non-executable-dependency");
	chmodSync(join(nonExecutable, "bin/trash"), 0o644);
	const nonExecutableFake = installFakePi(nonExecutable);
	const nonExecutableResult = launch(nonExecutable, "pi-sillytavern", ["--print", "never"], {
		PATH: nonExecutableFake.PATH,
		FAKE_PI_CAPTURE: nonExecutableFake.capture,
	});
	assert.notEqual(nonExecutableResult.status, 0);
	assert.match(nonExecutableResult.stderr, /bin\/trash is not executable; launch refused before writing any home or preset state/);
	assert.equal(existsSync(join(nonExecutable, "pi-home")), false);
	assert.equal(existsSync(nonExecutableFake.capture), false);
	const root = buildFixture("missing-shared", { withThirdParty: false });
	const fake = installFakePi(root);
	const result = launch(root, "pi-sillytavern", ["--print", "never"], { PATH: fake.PATH, FAKE_PI_CAPTURE: fake.capture });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /shared plumbing or dependencies are missing; launch refused before writing preset state/);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
	assert.equal(existsSync(fake.capture), false);
});

test("other homes never mount the SillyTavern extension or receive its preset store", { skip: !hasZsh }, () => {
	const root = buildFixture("other-homes");
	const fake = installFakePi(root);
	const result = launch(root, "pi-agent", ["pi-other", "--print", "hello"], {
		PATH: fake.PATH,
		FAKE_PI_CAPTURE: fake.capture,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const otherHome = join(root, "pi-home/pi-other");
	const argv = capturedArgv(root, fake.capture);
	const extensions = [];
	for (let index = 0; index < argv.length; index += 1) {
		if (argv[index] === "--extension") extensions.push(argv[index + 1]);
	}
	assert.deepEqual(extensions, [
		join(otherHome, "extensions/00-pi-permission.ts"),
		join(otherHome, "extensions/10-pi-plan-mode.ts"),
		join(otherHome, "extensions/20-pi-sandbox.ts"),
		join(otherHome, "extensions/25-pi-tps.ts"),
		join(otherHome, "extensions/40-pi-subagent.ts"),
	]);
	assert.equal(existsSync(join(otherHome, "extensions/30-pi-sillytavern.ts")), false);
	assert.equal(existsSync(join(otherHome, "sillytavern-presets")), false);
	assert.equal(existsSync(join(root, "pi-home/pi-sillytavern")), false);

	const injected = buildFixture("other-home-injected-link");
	const injectedFake = installFakePi(injected);
	const injectedHome = join(injected, "pi-home/pi-other");
	mkdirSync(join(injectedHome, "extensions"), { recursive: true });
	symlinkSync(join(injected, "assets/pi-sillytavern.ts"), join(injectedHome, "extensions/30-pi-sillytavern.ts"));
	const injectedResult = launch(injected, "pi-agent", ["pi-other", "--print", "hello"], {
		PATH: injectedFake.PATH,
		FAKE_PI_CAPTURE: injectedFake.capture,
	});
	assert.notEqual(injectedResult.status, 0);
	assert.match(injectedResult.stderr, /unknown extension link/);
	assert.equal(existsSync(injectedFake.capture), false);
	assert.equal(existsSync(join(injectedHome, "sillytavern-presets")), false);
});
