import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const probe = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], { encoding: "utf8" });
const skip = probe.error?.code === "ENOENT" ? "pwsh unavailable; PowerShell execution not verified" : false;

function fixture() {
	mkdirSync(join(root, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(root, "tmp/windows-launcher-"));
	for (const name of ["bin", "assets", "tools"]) mkdirSync(join(dir, name));
	copyFileSync(join(root, "bin/pi-agent.ps1"), join(dir, "bin/pi-agent.ps1"));
	copyFileSync(join(root, "assets/prepare-home.mjs"), join(dir, "assets/prepare-home.mjs"));
	copyFileSync(join(root, "assets/trash-roots.mjs"), join(dir, "assets/trash-roots.mjs"));
	writeFileSync(join(dir, "assets/pi-permission.ts"), "export default function () {}\n");
	writeFileSync(join(dir, "assets/global-AGENTS.md"), "Synthetic test instructions\n");
	const stub = join(dir, process.platform === "win32" ? "tools/pi.cmd" : "tools/pi");
	writeFileSync(stub, process.platform === "win32" ? "@exit /b 7\r\n" : "#!/bin/sh\nexit 7\n");
	if (process.platform !== "win32") chmodSync(stub, 0o755);
	writeFileSync(join(dir, ".env"), "PIA_BASE_URL=http://localhost:1234/v1\nPIA_AUTH_TOKEN=synthetic-only # comment\nPIA_MODEL=fixture-model\nPIA_PERMISSION_MODES=off\n");
	return dir;
}

function run(dir, args = [], env = {}) {
	const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PIA_|PI_|PICC_|TAVILY_)/i.test(name)));
	return spawnSync("pwsh", ["-NoProfile", "-File", join(dir, "bin/pi-agent.ps1"), ...args], {
		cwd: dir,
		encoding: "utf8",
		env: { ...clean, PATH: join(dir, "tools") + (process.platform === "win32" ? ";" : ":") + process.env.PATH, ...env },
	});
}

test("PowerShell parses the session entry", { skip }, () => {
	const result = spawnSync("pwsh", ["-NoProfile", "-Command", "$e=$null; $t=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:PI_PS_FILE,[ref]$t,[ref]$e); if($e.Count){$e | Out-String | Write-Error; exit 1}"], { encoding: "utf8", env: { ...process.env, PI_PS_FILE: join(root, "bin/pi-agent.ps1") } });
	assert.equal(result.status, 0, result.stderr);
});

test("dry run selects a home, preserves argument boundaries and writes nothing", { skip }, () => {
	const dir = fixture();
	const result = run(dir, ["work", "--print", "hello world"], { PIA_DRY_RUN: "1" });
	assert.equal(result.status, 0, result.stderr);
	const args = JSON.parse(result.stdout.split(/\r?\n/).find((line) => line.startsWith("Args: ")).slice(6));
	assert.deepEqual(args.slice(-2), ["--print", "hello world"]);
	assert.equal(args[1], join(dir, "pi-home/work"));
	assert.equal(existsSync(join(dir, "pi-home")), false);
	assert.equal(existsSync(join(dir, "backups")), false);
	assert.ok(!result.stdout.includes("synthetic-only"));
});

test("home overrides fail before passthrough and dry run subcommands do not write", { skip }, () => {
	const dir = fixture();
	assert.equal(run(dir, ["install", "--agent-dir", "outside"]).status, 1);
	assert.equal(run(dir, ["--agent-dir=outside"]).status, 1);
	assert.equal(run(dir, ["--help"], { PIA_DRY_RUN: "1" }).status, 0);
	assert.equal(existsSync(join(dir, "pi-home")), false);
});

test("real preparation maps environment, backs up instructions and preserves pi exit code", { skip }, () => {
	const dir = fixture();
	const home = join(dir, "pi-home/work");
	mkdirSync(home, { recursive: true });
	writeFileSync(join(home, "AGENTS.md"), "Previous instructions\n");
	const result = run(dir, ["work", "--print", "hello"], { PIA_CONTEXT_WINDOW: "900000" });
	assert.equal(result.status, 7, result.stderr);
	const models = readFileSync(join(home, "models.json"), "utf8");
	const provider = JSON.parse(models).providers["pi-agent"];
	assert.equal(provider.baseUrl, "http://localhost:1234");
	assert.equal(provider.models[0].contextWindow, 900000);
	assert.equal(provider.models[0].maxTokens, undefined);
	assert.equal(provider.apiKey, "$PIA_AUTH_TOKEN");
	assert.ok(!models.includes("synthetic-only"));
	assert.equal(readFileSync(join(home, "AGENTS.md"), "utf8"), "Synthetic test instructions\n");
	assert.equal(existsSync(join(dir, "backups/agents")), true);
	assert.equal(existsSync(join(home, "keybindings.json")), false);
});

test("invalid configuration is rejected before home writes", { skip }, () => {
	for (const env of [{ PIA_CONTEXT_WINDOW: "0" }, { PIA_MAX_TOKENS: "NaN" }, { PIA_PROJECT_TRUST: "invalid" }, { PIA_TUI_MODE: "invalid" }]) {
		const dir = fixture();
		assert.equal(run(dir, [], env).status, 1);
		assert.equal(existsSync(join(dir, "pi-home")), false);
	}
});
