import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const probe = spawnSync("pi", ["--version"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" }, timeout: 10000 });
const skip = probe.error?.code === "ENOENT" ? "pi unavailable; real pi-blender smoke not verified" : probe.status === 0 ? false : `pi --version failed: ${probe.stderr || probe.error?.message || "unknown error"}`;
const piPath = spawnSync("which", ["pi"], { encoding: "utf8" }).stdout.trim();
const cleanPath = [...new Set([dirname(process.execPath), piPath ? dirname(piPath) : null, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean))].join(":");

function buildFixture() {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const fixture = mkdtempSync(join(ROOT, "tmp/blender-pi-smoke-"));
	for (const relative of ["bin/pi-agent", "bin/trash", "bin/pi-blender", "assets/prepare-home.mjs", "assets/trash-roots.mjs", "assets/home-extensions.mjs", "assets/pi-permission.ts", "assets/pi-tps.ts", "assets/permission-rules.json", "assets/global-AGENTS.md", "assets/pi-blender.ts"]) {
		const destination = join(fixture, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(ROOT, relative), destination);
		if (relative.startsWith("bin/")) chmodSync(destination, 0o755);
	}
	cpSync(join(ROOT, "assets/blender"), join(fixture, "assets/blender"), { recursive: true });
	cpSync(join(ROOT, "assets/subagent"), join(fixture, "assets/subagent"), { recursive: true });
	cpSync(join(ROOT, "assets/plan-mode"), join(fixture, "assets/plan-mode"), { recursive: true });
	for (const relative of ["pi-permission-rules", "yandy-pi-packages"]) {
		const destination = join(fixture, "third-party", relative);
		mkdirSync(dirname(destination), { recursive: true });
		symlinkSync(join(ROOT, "third-party", relative), destination, "dir");
	}
	for (const directory of ["tmpdir", "operator-home", "work"]) mkdirSync(join(fixture, directory), { recursive: true });
	return fixture;
}

async function waitFor(predicate, timeout, label) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`timed out waiting for ${label}`);
}

test("real pi through pi-blender boots the mounted extension and serves live Gateway diagnostics", { skip, timeout: 60000 }, async (t) => {
	const fixture = buildFixture();
	let child;
	let stderr = "";
	let stdout = "";
	let exitInfo = null;
	try {
		child = spawn(
			"zsh",
			[join(fixture, "bin/pi-blender"), "--mode", "rpc", "--offline", "--no-session", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-mcp", "--no-approve", "--thinking", "off"],
			{
				cwd: fixture,
				env: {
					PATH: cleanPath,
					HOME: join(fixture, "operator-home"),
					TMPDIR: join(fixture, "tmpdir"),
					LANG: "C",
					PIA_HOME_ROOT: join(fixture, "pi-home"),
					PIA_WORKSPACE: join(fixture, "work"),
					PIA_BASE_URL: "http://127.0.0.1:9/v1",
					PIA_AUTH_TOKEN: "offline-synthetic-smoke-token",
					PIA_MODEL: "offline-synthetic-model",
					PIA_PROTOCOL: "openai-completions",
					PIA_CONTEXT_WINDOW: "8192",
					PIA_MAX_TOKENS: "2048",
					PIA_TAVILY: "off",
					TAVILY_API_KEY: "",
				},
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
		child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
		const closed = new Promise((resolve) => child.once("close", (code, signal) => { exitInfo = { code, signal }; resolve(); }));
		const stateDir = join(fixture, "pi-home/pi-blender/blender");
		const runtimeDir = join(stateDir, "runtime");
		const recordPath = await waitFor(() => {
			if (exitInfo) throw new Error(`pi exited before publishing a Gateway (${exitInfo.code}/${exitInfo.signal}): ${stderr || stdout}`);
			if (!existsSync(runtimeDir)) return null;
			const name = readdirSync(runtimeDir).find((entry) => /^host-[0-9a-f]{16}\.json$/.test(entry));
			return name ? join(runtimeDir, name) : null;
		}, 25000, "real pi Gateway endpoint record");
		const record = JSON.parse(readFileSync(recordPath, "utf8"));
		assert.equal(record.pid, child.pid);
		assert.equal(record.profile.label, "pi-blender");
		const base = `http://127.0.0.1:${record.port}`;
		const health = await (await fetch(`${base}/health`)).json();
		assert.equal(health.ok, true);
		assert.equal(health.gateway.pid, child.pid);
		assert.equal(health.addon.protocol, 13);
		const status = await (await fetch(`${base}/status`)).json();
		assert.equal(status.ok, true);
		assert.equal(status.ready, false);
		assert.equal(status.home.stateDir, stateDir);
		assert.equal(status.home.lockHeld, true);
		assert.equal(status.vision.backend, "yolov5");
		const doctor = await (await fetch(`${base}/doctor`)).json();
		assert.equal(doctor.ok, true);
		assert.equal(doctor.bundle.archiveMatchesManifest, true);
		assert.equal(doctor.bundle.runtimeMatchesManifest, true);
		assert.equal(doctor.bundle.runtimeFiles, 180);
		assert.equal(existsSync(join(fixture, "operator-home/.dsh")), false);
		assert.equal(existsSync(join(fixture, "pi-home/pi-referrer")), false);
		child.kill("SIGTERM");
		const timedOut = await Promise.race([closed.then(() => false), new Promise((resolve) => setTimeout(() => resolve(true), 5000))]);
		if (timedOut && exitInfo === null) child.kill("SIGKILL");
		await closed;
		assert.equal(exitInfo?.code === 0 || exitInfo?.code === 143 || exitInfo?.signal === "SIGTERM", true, `unexpected pi exit ${JSON.stringify(exitInfo)}: ${stderr}`);
	} finally {
		if (child && exitInfo === null) {
			child.kill("SIGKILL");
			await new Promise((resolve) => child.once("close", resolve));
		}
		const trashed = spawnSync(join(ROOT, "bin/trash"), [fixture], { encoding: "utf8" });
		assert.equal(trashed.status, 0, trashed.stderr || trashed.error?.message || `exit ${trashed.status}`);
	}
});
