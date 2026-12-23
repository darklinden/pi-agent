import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "pi-agent-services-test-"));
const zshAvailable = spawnSync("zsh", ["-fc", "true"], { stdio: "ignore" }).status === 0;

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

test("services launcher dry run mounts Purge, model bridge and Photocraft only, preserving homes and passthrough", { skip: zshAvailable ? false : "zsh unavailable; isolated services-entry verification not run" }, () => {
	const binDir = join(FIXTURE, "bin");
	const assetsDir = join(FIXTURE, "assets");
	const homeDir = join(FIXTURE, "home");
	mkdirSync(binDir, { recursive: true });
	mkdirSync(assetsDir, { recursive: true });
	mkdirSync(homeDir, { recursive: true });
	const launcher = join(binDir, "pi-agent");
	copyFileSync(join(ROOT, "bin/pi-agent"), launcher);
	chmodSync(launcher, 0o700);
	const services = join(binDir, "pi-agent-services");
	copyFileSync(join(ROOT, "bin/pi-agent-services"), services);
	chmodSync(services, 0o700);
	const fakePi = join(binDir, "pi");
	writeFileSync(fakePi, "#!/bin/sh\nexit 0\n");
	chmodSync(fakePi, 0o700);
	for (const asset of ["grsai-images.ts", "deepseek-speech.ts", "deepseek-speech.mjs", "blender.ts", "unity.ts", "sillytavern.ts", "purge.ts", "purge.mjs", "model-bridge.ts", "model-bridge.mjs", "photocraft.ts", "photocraft.mjs", "ccc.ts", "ccc.mjs"]) {
		writeFileSync(join(assetsDir, asset), "synthetic asset\n");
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
	const extend = (...args) => spawnSync("zsh", [services, ...args], { cwd: FIXTURE, env, encoding: "utf8", timeout: 15000 });
	const mountLine = (result) => {
		assert.equal(result.status, 0, result.stderr || result.error?.message);
		const line = result.stdout.split("\n").find((entry) => entry.startsWith("exec pi "));
		assert.ok(line, result.stdout);
		assert.equal(/warning|error/i.test(result.stderr), false, result.stderr);
		return line;
	};
	const mounts = [join(assetsDir, "purge.ts"), join(assetsDir, "model-bridge.ts"), join(assetsDir, "photocraft.ts")];
	const assertMounts = (line, suffix) => {
		let previous = -1;
		for (const mount of mounts) {
			const position = line.indexOf(`--extension ${mount}`);
			assert.ok(position > previous, `${mount} should be registered in order`);
			previous = position;
		}
		for (const mount of [...mounts, join(assetsDir, "ccc.ts")]) {
			const count = line.split(`--extension ${mount}`).length - 1;
			assert.equal(count, mount.endsWith("ccc.ts") ? 0 : 1, `${mount} should be mounted exactly once`);
		}
		assert.ok(line.indexOf(mounts.at(-1)) < line.indexOf(suffix));
	};
	const direct = mountLine(extend("--thinking", "high", "synthetic prompt"));
	assertMounts(direct, "--thinking high");
	assert.match(direct, /synthetic(?:\\ | )prompt$/);
	assert.equal(existsSync(join(FIXTURE, "homes")), false);
	const selected = mountLine(extend("work", "--thinking", "high", "selected prompt"));
	assert.ok(selected.includes(`--agent-dir ${join(FIXTURE, "homes", "work")} `), selected);
	assert.ok(!selected.includes(" work --thinking"), selected);
	assertMounts(selected, "--thinking high");
	assert.match(selected, /selected(?:\\ | )prompt$/);
	assert.equal(existsSync(join(FIXTURE, "homes")), false);
	for (const args of [["install", "synthetic-package"], ["--version"]]) {
		const passthrough = mountLine(extend(...args));
		assert.ok(passthrough.includes(`--agent-dir ${join(FIXTURE, "homes", "pi-agent")}`), passthrough);
		assert.equal(passthrough.includes("--extension "), false, passthrough);
		assert.ok(passthrough.endsWith(` ${args.join(" ")}`), passthrough);
	}
});
