import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "pi-agent-apps-test-"));
const zshAvailable = spawnSync("zsh", ["-fc", "true"], { stdio: "ignore" }).status === 0;

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) return;
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

test("apps launcher dry run registers Blender, Unity and SillyTavern extensions without changing the shared launcher", { skip: zshAvailable ? false : "zsh unavailable; isolated wrapper verification not run" }, () => {
	const binDir = join(FIXTURE, "bin");
	const assetsDir = join(FIXTURE, "assets");
	const homeDir = join(FIXTURE, "home");
	mkdirSync(binDir, { recursive: true });
	mkdirSync(assetsDir, { recursive: true });
	mkdirSync(homeDir, { recursive: true });
	const launcher = join(binDir, "pi-agent");
	copyFileSync(join(ROOT, "bin/pi-agent"), launcher);
	chmodSync(launcher, 0o700);
	const apps = join(binDir, "pi-agent-apps");
	copyFileSync(join(ROOT, "bin/pi-agent-apps"), apps);
	chmodSync(apps, 0o700);
	const fakePi = join(binDir, "pi");
	writeFileSync(fakePi, "#!/bin/sh\nexit 0\n");
	chmodSync(fakePi, 0o700);
	for (const asset of ["grsai-images.ts", "deepseek-speech.ts", "blender.ts", "blender.mjs", "blender-bridge.py", "unity.ts", "unity.mjs", "unity-bridge", "sillytavern.ts", "sillytavern.mjs"]) {
		const path = join(assetsDir, asset);
		if (asset === "unity-bridge") mkdirSync(path, { recursive: true });
		else writeFileSync(path, "synthetic asset\n");
	}
	writeFileSync(join(FIXTURE, ".env"), ["PIA_BASE_URL=http://127.0.0.1:18650/v1", "PIA_AUTH_TOKEN=synthetic-token-value", "PIA_MODEL=synthetic-model", ""].join("\n"));
	const env = {
		PATH: `${binDir}:${dirname(process.execPath)}:${process.env.PATH || "/usr/bin:/bin"}`,
		HOME: homeDir,
		PIA_HOME_ROOT: join(FIXTURE, "homes"),
		PIA_PERMISSION: "off",
		PIA_PERMISSION_MODES: "off",
		PIA_AGENTS_LINK: "off",
		PIA_DRY_RUN: "1",
	};
	const result = spawnSync("zsh", [apps, "--thinking", "high", "synthetic prompt"], { cwd: FIXTURE, env, encoding: "utf8", timeout: 15000 });
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	const line = result.stdout.split("\n").find((entry) => entry.startsWith("exec pi "));
	assert.ok(line, result.stdout);
	const mounts = [
		join(assetsDir, "blender.ts"),
		join(assetsDir, "unity.ts"),
		join(assetsDir, "sillytavern.ts"),
	];
	let previous = -1;
	for (const mount of mounts) {
		const position = line.indexOf(`--extension ${mount}`);
		assert.ok(position > previous, `${mount} should be registered in order`);
		previous = position;
	}
	assert.ok(line.indexOf(mounts.at(-1)) < line.indexOf("--thinking high"));
	assert.match(line, /synthetic(?:\\ | )prompt$/);
	assert.ok(!/warning|error/i.test(result.stderr), result.stderr);
	assert.equal(existsSync(join(FIXTURE, "homes")), false);
	const selected = spawnSync("zsh", [apps, "work", "--thinking", "high", "selected prompt"], { cwd: FIXTURE, env, encoding: "utf8", timeout: 15000 });
	assert.equal(selected.status, 0, selected.stderr || selected.error?.message);
	const selectedLine = selected.stdout.split("\n").find((entry) => entry.startsWith("exec pi "));
	assert.ok(selectedLine, selected.stdout);
	assert.ok(selectedLine.includes(`--agent-dir ${join(FIXTURE, "homes", "work")} `), selectedLine);
	assert.ok(!selectedLine.includes(" work --thinking"), selectedLine);
	previous = -1;
	for (const mount of mounts) {
		const position = selectedLine.indexOf(`--extension ${mount}`);
		assert.ok(position > previous, `${mount} should be registered in order for a selected home`);
		previous = position;
	}
	assert.ok(selectedLine.indexOf(mounts.at(-1)) < selectedLine.indexOf("--thinking high"));
	assert.match(selectedLine, /selected(?:\\ | )prompt$/);
	assert.equal(existsSync(join(FIXTURE, "homes")), false);
	const passthrough = spawnSync("zsh", [apps, "install", "synthetic-package"], { cwd: FIXTURE, env, encoding: "utf8", timeout: 15000 });
	assert.equal(passthrough.status, 0, passthrough.stderr || passthrough.error?.message);
	const passthroughLine = passthrough.stdout.split("\n").find((entry) => entry.startsWith("exec pi "));
	assert.ok(passthroughLine, passthrough.stdout);
	assert.ok(passthroughLine.includes(`--agent-dir ${join(FIXTURE, "homes", "pi-agent")}`), passthroughLine);
	assert.ok(!passthroughLine.includes("--extension "), passthroughLine);
	assert.match(passthroughLine, /install synthetic-package$/);
	const version = spawnSync("zsh", [apps, "--version"], { cwd: FIXTURE, env, encoding: "utf8", timeout: 15000 });
	assert.equal(version.status, 0, version.stderr || version.error?.message);
	const versionLine = version.stdout.split("\n").find((entry) => entry.startsWith("exec pi "));
	assert.ok(versionLine?.endsWith("--version"), version.stdout);
	assert.ok(!versionLine.includes("--extension "), versionLine);
});
