import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PurgeStore } from "../assets/purge-store.mjs";
import { REDTEAM_BUNDLED_SKILL_NAMES } from "../assets/redteam/bundled-skills.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const piProbe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skip =
	piProbe.error?.code === "ENOENT"
		? "pi unavailable; real redteam skill discovery not verified"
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

function commandsFor(root, agentDir, options = {}) {
	const extension = options.extension ?? null;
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
				...(extension ? ["--extension", extension] : []),
				...(options.noSkills === false ? [] : ["--no-skills"]),
				"--no-prompt-templates",
				"--no-themes",
				"--no-context-files",
				"--no-mcp",
				options.approve === false ? "--no-approve" : "--approve",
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
					PI_CODING_AGENT_DIR: agentDir,
					PI_OFFLINE: "1",
					PI_SKIP_VERSION_CHECK: "1",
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
		const timer = setTimeout(() => finish(reject, new Error(`pi get_commands timed out; stderr=${stderr}`)), 30000);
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
					if (message.success !== true) finish(reject, new Error(`get_commands failed: ${JSON.stringify(message)} stderr=${stderr}`));
					else finish(resolve, { commands: message.data.commands, stderr });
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

function writeSkill(directory, name, description) {
	mkdirSync(directory, { recursive: true });
	const file = join(directory, name.includes(".") ? name : join(name, "SKILL.md"));
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `---\nname: ${name.replace(/\.md$/, "")}\ndescription: ${description}\n---\n\nSynthetic discovery fixture only.\n`);
	return file;
}

function skillsFrom(commands) {
	return commands.filter((command) => command.name.startsWith("skill:"));
}

function skillNames(commands) {
	return skillsFrom(commands).map((command) => command.name.slice("skill:".length)).sort();
}

test("real pi scopes bundled redteam skills to explicit redteam mode while preserving personal precedence and ordinary discovery", { skip, timeout: 120000 }, async () => {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", "redteam-skill-discovery-"));
	fixtures.add(root);
	for (const directory of ["operator-home", "tmpdir", "work"]) mkdirSync(join(root, directory), { recursive: true });
	mkdirSync(join(root, "work", ".git"), { recursive: true });
	const globalFile = writeSkill(join(root, "operator-home", ".agents", "skills"), "global-external", "Synthetic global external skill.");
	const globalExcludedFile = writeSkill(join(root, "operator-home", ".agents", "skills"), "global-excluded-external", "Synthetic excluded global skill.");
	const globalRescuedFile = writeSkill(join(root, "operator-home", ".agents", "skills"), "global-rescued-excluded-external", "Synthetic force-included global skill.");
	const nonRootFile = writeSkill(join(root, "not-a-skill-root"), "settings-root-excluded", "Synthetic configured-pattern fixture that is not a discovery root.");
	const projectPiFile = writeSkill(join(root, "work", ".pi", "skills"), "project-external", "Synthetic project external skill.");
	const projectAgentsFile = writeSkill(join(root, "work", ".agents", "skills"), "project-agents-external", "Synthetic ancestor agents external skill.");
	const home = join(root, "pi-home", "pi-jailbreak");
	mkdirSync(home, { recursive: true });
	writeFileSync(join(home, "settings.json"), JSON.stringify({
		defaultProjectTrust: "always",
		skills: ["!global-*excluded*", `+${globalRescuedFile}`, join(root, "not-a-skill-root")],
	}, null, 2));
	const personalFile = writeSkill(join(home, "skills"), "personal-external", "Synthetic personal skill.");
	const collisionFile = writeSkill(join(home, "skills"), "passive-recon.md", "PERSONAL COLLISION OVERRIDE");
	const extension = join(projectRoot, "assets", "pi-jailbreak.ts");
	const store = new PurgeStore({ agentDir: home });
	const expectedBundled = [...REDTEAM_BUNDLED_SKILL_NAMES].sort();
	const ordinaryExpected = ["global-external", "global-rescued-excluded-external", "passive-recon", "personal-external", "project-agents-external", "project-external"];

	const standard = await commandsFor(root, home, { extension });
	assert.deepEqual(skillNames(standard.commands), ordinaryExpected, standard.stderr);
	assert.equal(standard.commands.some((command) => command.name === "skill:global-excluded-external" || String(command.sourceInfo?.path ?? "") === globalExcludedFile), false);
	assert.equal(standard.commands.some((command) => command.name === "skill:settings-root-excluded" || String(command.sourceInfo?.path ?? "") === nonRootFile), false);
	assert.equal(standard.commands.some((command) => String(command.sourceInfo?.path ?? "") === globalRescuedFile), true);
	const personalCollision = skillsFrom(standard.commands).find((command) => command.name === "skill:passive-recon");
	assert.match(personalCollision.description, /PERSONAL COLLISION OVERRIDE/);
	assert.equal(standard.commands.some((command) => command.name === "skill:active-scan"), false);
	assert.equal(existsSync(join(home, "redteam")), false, "ordinary discovery stays inert without redteam activation");

	store.selectMode("unrestricted", "preparation");
	const unrestricted = await commandsFor(root, home, { extension });
	assert.deepEqual(skillNames(unrestricted.commands), ordinaryExpected);
	assert.equal(unrestricted.commands.some((command) => command.name === "skill:webshell-toolkit"), false);
	assert.equal(existsSync(join(home, "redteam")), false, "unrestricted mode never installs bundled redteam skills");

	store.selectMode("redteam", "preparation");
	const redteam = await commandsFor(root, home, { extension });
	const redteamNames = skillNames(redteam.commands);
	assert.equal(redteamNames.length, 24, redteam.stderr);
	assert.deepEqual(redteamNames, [...expectedBundled, "personal-external"].sort());
	for (const excluded of ["global-external", "global-rescued-excluded-external", "project-external", "project-agents-external"]) {
		assert.equal(redteamNames.includes(excluded), false, `${excluded} must be hidden in redteam mode`);
		assert.equal(redteam.commands.some((command) => String(command.sourceInfo?.path ?? "").includes(excluded)), false);
	}
	const redteamCollision = skillsFrom(redteam.commands).find((command) => command.name === "skill:passive-recon");
	assert.match(redteamCollision.description, /PERSONAL COLLISION OVERRIDE/);
	assert.equal(redteamCollision.sourceInfo.path, collisionFile);
	const bundledSkill = skillsFrom(redteam.commands).find((command) => command.name === "skill:active-scan");
	assert.ok(bundledSkill);
	assert.match(String(bundledSkill.description), /主动扫描|active|授权/i);
	assert.equal(bundledSkill.sourceInfo.path, join(home, "redteam", "skills", "active-scan.md"));
	const personalSkill = skillsFrom(redteam.commands).find((command) => command.name === "skill:personal-external");
	assert.equal(personalSkill.sourceInfo.path, personalFile);
	const syncedFiles = readdirSync(join(home, "redteam", "skills")).filter((name) => name.endsWith(".md")).sort();
	assert.deepEqual(syncedFiles, EXPECTED_BUNDLED_FILES);
	for (const name of ["LICENSE", "UPSTREAM-LICENSE", "DISCLOSURE", "NOTICE.md"]) {
		assert.equal(readFileSync(join(home, "redteam", name)).equals(readFileSync(join(projectRoot, "assets", "redteam", name))), true);
	}
	for (const external of [globalFile, projectPiFile, projectAgentsFile]) {
		assert.equal(readFileSync(external, "utf8").includes("Synthetic"), true);
	}

	store.selectMode("standard", "preparation");
	const standardAgain = await commandsFor(root, home, { extension });
	assert.deepEqual(skillNames(standardAgain.commands), ordinaryExpected);
	assert.equal(standardAgain.commands.some((command) => command.name === "skill:active-scan"), false);
	assert.equal(existsSync(join(home, "redteam", "skills", "active-scan.md")), true, "switching away hides but does not delete synced bundled skills");

	const otherHome = join(root, "pi-home", "pi-agent");
	mkdirSync(otherHome, { recursive: true });
	const other = await commandsFor(root, otherHome, { noSkills: false });
	for (const name of REDTEAM_BUNDLED_SKILL_NAMES) {
		assert.equal(other.commands.some((command) => command.name === `skill:${name}`), false, `${name} must not leak into pi-agent`);
	}
	assert.equal(other.commands.some((command) => String(command.sourceInfo?.path ?? "").includes("pi-jailbreak")), false);
	assert.equal(existsSync(join(otherHome, "redteam")), false);
});

const EXPECTED_BUNDLED_FILES = [...REDTEAM_BUNDLED_SKILL_NAMES].sort().map((name) => `${name}.md`);
