import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { reconcileHomeExtensions } from "../assets/home-extensions.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const piProbe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skip =
	piProbe.error?.code === "ENOENT"
		? "pi unavailable; real skill discovery not verified"
		: piProbe.status === 0
			? false
			: `pi --version failed: ${piProbe.stderr || piProbe.error?.message || "unknown error"}`;
const piPath = spawnSync("which", ["pi"], { encoding: "utf8" }).stdout.trim();
const cleanPath = [
	...new Set([dirname(process.execPath), piPath ? dirname(piPath) : null, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean)),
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

function commandsForHome(root, agentDir) {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"pi",
			[
				"--agent-dir",
				agentDir,
				"--mode",
				"rpc",
				"--offline",
				"--no-session",
				"--no-extensions",
				"--no-prompt-templates",
				"--no-themes",
				"--no-context-files",
				"--no-mcp",
				"--no-approve",
				"--thinking",
				"off",
			],
			{
				cwd: join(root, "work"),
				env: {
					PATH: cleanPath,
					HOME: join(root, "operator-home"),
					TMPDIR: join(root, "tmpdir"),
					LANG: "C",
				},
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (callback, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				child.stdin.end();
			} catch {}
			const force = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {}
			}, 2000);
			force.unref?.();
			callback(value);
		};
		const timer = setTimeout(() => finish(reject, new Error(`pi get_commands timed out; stderr=${stderr}`)), 20000);
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString();
			const lines = stdout.split("\n");
			stdout = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.trim()) continue;
				let message;
				try {
					message = JSON.parse(line);
				} catch {
					continue;
				}
				if (message.type === "response" && message.id === "commands") {
					if (message.success !== true) finish(reject, new Error(`get_commands failed: ${JSON.stringify(message)}`));
					else finish(resolve, message.data.commands);
				}
			}
		});
		child.on("error", (error) => finish(reject, error));
		child.on("exit", (code, signal) => {
			if (!settled) finish(reject, new Error(`pi exited before get_commands response (code=${String(code)}, signal=${String(signal)}): ${stderr}`));
		});
		child.stdin.write(`${JSON.stringify({ id: "commands", type: "get_commands" })}\n`);
	});
}

test("real pi skill discovery loads blender-modeling only from the pi-blender home", { skip, timeout: 60000 }, async () => {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", "blender-skill-discovery-"));
	fixtures.add(root);
	for (const directory of ["operator-home", "tmpdir", "work"]) mkdirSync(join(root, directory), { recursive: true });
	const homes = ["pi-blender", "pi-agent", "pi-jailbreak", "pi-photocraft", "pi-sillytavern", "pi-unity"];
	const discovered = {};
	for (const homeName of homes) {
		const agentDir = join(root, "pi-home", homeName);
		const result = reconcileHomeExtensions({
			root: projectRoot,
			agentDir,
			homeName,
			backupsRoot: join(root, "backups"),
		});
		if (homeName === "pi-blender") assert.deepEqual(result.skills, [join(agentDir, "skills/blender-modeling")]);
		else assert.deepEqual(result.skills, []);
		discovered[homeName] = await commandsForHome(root, agentDir);
	}
	const blenderSkills = discovered["pi-blender"].filter((command) => command.name === "skill:blender-modeling");
	assert.equal(blenderSkills.length, 1);
	assert.equal(blenderSkills[0].source, "skill");
	assert.match(blenderSkills[0].description, /^Blender 建模与交付教程/);
	assert.match(String(blenderSkills[0].sourceInfo?.path ?? ""), /pi-home\/pi-blender\/skills\/blender-modeling\/SKILL\.md$/);
	for (const homeName of ["pi-agent", "pi-jailbreak", "pi-photocraft", "pi-sillytavern", "pi-unity"]) {
		assert.equal(
			discovered[homeName].some((command) => command.name === "skill:blender-modeling"),
			false,
			`${homeName} must not discover the bundled Blender skill`,
		);
	}
});
