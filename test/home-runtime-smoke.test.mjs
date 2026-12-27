import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const probe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skip =
	probe.error?.code === "ENOENT"
		? "pi unavailable; real home runtime matrix not verified"
		: probe.status === 0
			? false
			: `pi --version failed: ${probe.stderr || probe.error?.message || "unknown error"}`;

function cleanPath() {
	const piWhich = spawnSync("which", ["pi"], { encoding: "utf8" });
	const piPath = piWhich.status === 0 ? piWhich.stdout.trim() : "";
	return [
		...new Set(
			[dirname(process.execPath), piPath ? dirname(piPath) : null, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean),
		),
	].join(":");
}

function trackedFiles(area) {
	const listed = spawnSync("git", ["-C", ROOT, "ls-files", "-z", "--", area], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	assert.equal(listed.status, 0, listed.stderr);
	return listed.stdout.split("\0").filter(Boolean);
}

function buildRuntimeFixture(t) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const fixture = mkdtempSync(join(ROOT, "tmp/home-runtime-smoke-"));
	t.after(() => {
		const moved = spawnSync(join(ROOT, "bin/trash"), [fixture], { encoding: "utf8", timeout: 60000 });
		assert.equal(moved.status, 0, moved.stderr || moved.error?.message);
	});
	for (const relative of [...trackedFiles("assets"), ...trackedFiles("bin")]) {
		const destination = join(fixture, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(ROOT, relative), destination);
		if (relative.startsWith("bin/")) chmodSync(destination, 0o755);
	}
	mkdirSync(join(fixture, "third-party"), { recursive: true });
	for (const name of ["pi-permission-rules", "yandy-pi-packages", "dsh-blender-plugin", "dsh-sillytavern-presets", "dsh-purge-community"]) {
		symlinkSync(join(ROOT, "third-party", name), join(fixture, "third-party", name), "dir");
	}
	for (const directory of ["tmpdir", "operator-home", "work", "pi-home"]) {
		mkdirSync(join(fixture, directory), { recursive: true });
	}
	return fixture;
}

function waitFor(predicate, timeout, label, child, stderr) {
	return new Promise((resolveWait, rejectWait) => {
		const started = Date.now();
		const timer = setInterval(() => {
			const result = predicate();
			if (result) {
				clearInterval(timer);
				resolveWait(result);
			} else if (child.exitCode !== null || child.signalCode !== null) {
				clearInterval(timer);
				rejectWait(new Error(`${label}: pi exited ${child.exitCode}/${child.signalCode}: ${stderr()}`));
			} else if (Date.now() - started > timeout) {
				clearInterval(timer);
				rejectWait(new Error(`${label}: timed out after ${timeout}ms: ${stderr()}`));
			}
		}, 50);
	});
}

async function probeHome(t, front, homeName) {
	const fixture = buildRuntimeFixture(t);
	const env = {
		PATH: cleanPath(),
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
	};
	const args = [
		front,
		"--mode",
		"rpc",
		"--offline",
		"--no-session",
		...(homeName === "pi-jailbreak" ? [] : ["--no-skills"]),
		"--no-prompt-templates",
		"--no-themes",
		"--no-context-files",
		"--no-mcp",
		"--no-approve",
		"--thinking",
		"off",
	];
	const child = spawn("zsh", args, {
		cwd: fixture,
		env,
		stdio: ["pipe", "pipe", "pipe"],
	});
	let stderr = "";
	let stdout = "";
	const records = [];
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
		for (;;) {
			const newline = stdout.indexOf("\n");
			if (newline < 0) break;
			const line = stdout.slice(0, newline).replace(/\r$/, "");
			stdout = stdout.slice(newline + 1);
			if (!line.startsWith("{")) continue;
			try {
				records.push(JSON.parse(line));
			} catch {}
		}
	});
	const closed = new Promise((resolveClose, rejectClose) => {
		child.once("error", rejectClose);
		child.once("close", (code, signal) => resolveClose({ code, signal }));
	});
	let timedOut = false;
	const hardStop = setTimeout(() => {
		timedOut = true;
		child.kill("SIGKILL");
	}, 45000);
	try {
		child.stdin.write(`${JSON.stringify({ id: `commands-${homeName}`, type: "get_commands" })}\n`);
		const response = await waitFor(
			() => records.find((record) => record.type === "response" && record.command === "get_commands"),
			30000,
			`${homeName} get_commands`,
			child,
			() => stderr,
		);
		assert.equal(response.success, true, `${homeName} get_commands rejected: ${JSON.stringify(response)} ${stderr}`);
		const commands = new Map(response.data.commands.map((command) => [command.name, command]));
		child.stdin.end();
		const exit = await Promise.race([
			closed,
			new Promise((_, reject) => setTimeout(() => reject(new Error(`${homeName} did not exit after RPC EOF: ${stderr}`)), 15000)),
		]);
		assert.equal(timedOut, false, `${homeName} timed out: ${stderr}`);
		assert.equal(exit.code, 0, `${homeName} exit ${exit.code}/${exit.signal}: ${stderr}`);
		return { fixture, commands, records, plainOutput: stdout, stderr };
	} catch (error) {
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		throw error;
	} finally {
		clearTimeout(hardStop);
	}
}

const CASES = [
	{ home: "pi-agent", front: "bin/pi-agent", capability: null, command: null },
	{ home: "pi-blender", front: "bin/pi-blender", capability: "30-pi-blender.ts", command: "blender" },
	{ home: "pi-jailbreak", front: "bin/pi-jailbreak", capability: "30-pi-jailbreak.ts", command: "purge" },
	{ home: "pi-photocraft", front: "bin/pi-photocraft", capability: null, command: null },
	{ home: "pi-sillytavern", front: "bin/pi-sillytavern", capability: "30-pi-sillytavern.ts", command: "sillytavern" },
	{ home: "pi-unity", front: "bin/pi-unity", capability: null, command: null },
];

for (const entry of CASES) {
	test(`real offline pi through ${entry.front} boots ${entry.home} with only its approved capability`, { skip, timeout: 100000 }, async (t) => {
		const result = await probeHome(t, entry.front, entry.home);
		const homeDir = join(result.fixture, "pi-home", entry.home);
		assert.equal(realpathSync(homeDir), join(realpathSync(join(result.fixture, "pi-home")), entry.home));
		assert.deepEqual(readdirSync(join(result.fixture, "pi-home")), [entry.home], "another home directory was created");
		assert.equal(existsSync(join(result.fixture, "operator-home/.dsh")), false, "a DSH state directory was created");
		const linked = readdirSync(join(homeDir, "extensions")).sort();
		const expectedLinks = ["00-pi-permission.ts", "10-pi-plan-mode.ts", "20-pi-sandbox.ts", "25-pi-tps.ts", "40-pi-subagent.ts", ...(entry.capability ? [entry.capability] : [])].sort();
		assert.deepEqual(linked, expectedLinks, "runtime home mounted unexpected or missing extensions");
		assert.deepEqual(readdirSync(join(homeDir, "agents")).sort(), ["planner.md", "reviewer.md", "scout.md", "worker.md"], "runtime home missing bundled subagent agents");
		assert.deepEqual(readdirSync(join(homeDir, "prompts")).sort(), ["implement-and-review.md", "implement.md", "scout-and-plan.md"], "runtime home missing bundled subagent prompt templates");
		assert.equal(result.commands.get("plan")?.source, "extension", "official plan-mode example did not register /plan");
		assert.equal(result.commands.get("todos")?.source, "extension", "official plan-mode example did not register /todos");
		for (const name of ["blender", "purge", "sillytavern"]) {
			assert.equal(result.commands.has(name), name === entry.command, `${entry.home} command ownership differs for /${name}`);
		}
		if (entry.home === "pi-jailbreak") {
			assert.equal(existsSync(join(homeDir, "purge")), false, "ordinary pi-jailbreak boot seeded purge state");
		}
		if (entry.home === "pi-sillytavern") {
			assert.ok(statSync(join(result.fixture, "assets/sillytavern/preset.json")).isFile());
			assert.equal(result.commands.get("sillytavern").source, "extension");
			assert.ok(statSync(join(homeDir, "sillytavern-presets/presets.json")).isFile(), "SillyTavern's imported preset store was not initialized in its own home");
		}
		if (entry.home === "pi-blender") {
			assert.ok(existsSync(join(homeDir, "blender/runtime")), "Blender host Gateway runtime state was not created");
		}
		if (entry.home === "pi-photocraft" || entry.home === "pi-unity") {
			assert.ok(statSync(join(homeDir, "mcp.json")).isFile(), "native MCP configuration was not prepared");
		}
	});
}
