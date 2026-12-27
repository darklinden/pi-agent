import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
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

function fixturize(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	return mkdtempSync(join(projectRoot, "tmp", `native-mcp-${label}-`));
}

function buildFixture(label, options = {}) {
	const root = fixturize(label);
	for (const relative of [
		"bin/pi-agent",
		"bin/pi-unity",
		"bin/pi-photocraft",
		"assets/prepare-home.mjs",
		"assets/trash-roots.mjs",
		"assets/home-extensions.mjs",
		"assets/pi-permission.ts",
		"assets/pi-tps.ts",
		"assets/permission-rules.json",
		"assets/global-AGENTS.md",
	]) {
		if ((options.omit ?? []).includes(relative)) continue;
		const destination = join(root, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(projectRoot, relative), destination);
	}
	cpSync(join(projectRoot, "assets/subagent"), join(root, "assets/subagent"), { recursive: true });
	cpSync(join(projectRoot, "assets/plan-mode"), join(root, "assets/plan-mode"), { recursive: true });
	mkdirSync(join(root, "third-party"), { recursive: true });
	for (const [name, relative] of Object.entries({
		"pi-permission-rules": "third-party/pi-permission-rules",
		"yandy-pi-packages": "third-party/yandy-pi-packages",
	})) {
		const target = join(root, "third-party", name);
		mkdirSync(dirname(target), { recursive: true });
		symlinkSync(join(projectRoot, relative), target, "dir");
	}
	return root;
}

function cleanEnvironment(root, extra = {}) {
	const operatorHome = join(root, "operator-home");
	mkdirSync(operatorHome, { recursive: true });
	return {
		PATH: cleanPath,
		HOME: operatorHome,
		TMPDIR: join(root, "tmpdir"),
		LANG: "C",
		PIA_HOME_ROOT: join(root, "pi-home"),
		PIA_WORKSPACE: root,
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_AUTH_TOKEN: "synthetic-token-value",
		PIA_MODEL: "synthetic-model",
		PIA_PROTOCOL: "openai-completions",
		PIA_DRY_RUN: "1",
		PIA_TAVILY: "off",
		TAVILY_API_KEY: "",
		...extra,
	};
}

function launchFront(root, front, args = [], env = {}) {
	mkdirSync(join(root, "tmpdir"), { recursive: true });
	return spawnSync("zsh", [join(root, "bin", front), ...args], {
		cwd: root,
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

function agentDirFromLine(line) {
	const tokens = line.split(" ").filter(Boolean);
	const index = tokens.indexOf("--agent-dir");
	return tokens[index + 1];
}

function prepareHome(home, extra = {}) {
	const env = {
		PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
		HOME: dirname(home),
		PIA_AGENT_DIR: home,
		PIA_BACKUP_DIR: join(dirname(home), "backups"),
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_PROTOCOL: "openai-completions",
		PIA_MODEL: "synthetic-model",
		PIA_CONTEXT_WINDOW: "1000000",
		PIA_PROJECT_TRUST: "never",
		PIA_TAVILY: "off",
		TAVILY_API_KEY: "",
		...extra,
	};
	const result = spawnSync(process.execPath, [join(projectRoot, "assets/prepare-home.mjs")], {
		cwd: dirname(home),
		encoding: "utf8",
		env,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout);
}

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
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

test("prepare-home writes the unityMCP HTTP row only in a pi-unity home and keeps other servers", () => {
	const unity = fixturize("unity-row");
	const unityHome = join(unity, "home");
	mkdirSync(unityHome, { recursive: true });
	writeFileSync(
		join(unityHome, "mcp.json"),
		`${JSON.stringify({ mcpServers: { userServer: { command: "user-server", args: ["--flag"] } } })}\n`,
	);
	const summary = prepareHome(unityHome, { PIA_HOME_NAME: "pi-unity" });
	const unityMcp = readJson(join(unityHome, "mcp.json"));
	assert.deepEqual(unityMcp.mcpServers.unityMCP, { url: "http://localhost:18080/mcp" });
	assert.deepEqual(unityMcp.mcpServers.userServer, { command: "user-server", args: ["--flag"] });
	assert.equal(Object.keys(unityMcp.mcpServers).length, 2);
	assert.equal(summary.mcpRows.unityMCP, "on");
	const again = prepareHome(unityHome, { PIA_HOME_NAME: "pi-unity" });
	assert.deepEqual(again.files.map((entry) => entry.state), ["unchanged", "unchanged", "unchanged"]);

	const other = fixturize("unity-other-home");
	const otherHome = join(other, "home");
	mkdirSync(otherHome, { recursive: true });
	prepareHome(otherHome, { PIA_HOME_NAME: "pi-agent" });
	assert.equal(existsSync(join(otherHome, "mcp.json")), false);
	const otherSummary = prepareHome(otherHome, { PIA_HOME_NAME: "pi-blender" });
	assert.equal(otherSummary.mcpRows.unityMCP, "off");
	assert.equal(existsSync(join(otherHome, "mcp.json")), false);
});

test("prepare-home writes the photocraft stdio row only in a pi-photocraft home with root and CLI arguments", () => {
	const root = fixturize("photocraft-row");
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const automationRoot = join(root, "workspace");
	mkdirSync(automationRoot, { recursive: true });
	const cli = join(root, "tools", "photocraft-cli");
	mkdirSync(dirname(cli), { recursive: true });
	writeFileSync(cli, "#!/bin/sh\nexit 0\n");
	chmodSync(cli, 0o755);
	const summary = prepareHome(home, {
		PIA_HOME_NAME: "pi-photocraft",
		DSP_MCP_ROOT: automationRoot,
		PHOTOCRAFT_CLI: cli,
	});
	const mcp = readJson(join(home, "mcp.json"));
	assert.deepEqual(mcp.mcpServers.photocraft, {
		command: cli,
		args: ["mcp", "--automation-read-root", automationRoot, "--automation-write-root", automationRoot],
	});
	assert.equal(summary.mcpRows.photocraft, "on");
	const again = prepareHome(home, {
		PIA_HOME_NAME: "pi-photocraft",
		DSP_MCP_ROOT: automationRoot,
		PHOTOCRAFT_CLI: cli,
	});
	assert.deepEqual(again.files.map((entry) => entry.state), ["unchanged", "unchanged", "unchanged"]);

	const fallback = fixturize("photocraft-fallback");
	const fallbackHome = join(fallback, "home");
	mkdirSync(fallbackHome, { recursive: true });
	prepareHome(fallbackHome, { PIA_HOME_NAME: "pi-photocraft" });
	const fallbackMcp = readJson(join(fallbackHome, "mcp.json"));
	assert.deepEqual(fallbackMcp.mcpServers.photocraft, {
		command: join(projectRoot, "bin/photocraft-cli"),
		args: ["mcp", "--automation-read-root", fallback, "--automation-write-root", fallback],
	});

	const other = fixturize("photocraft-other-home");
	const otherHome = join(other, "home");
	mkdirSync(otherHome, { recursive: true });
	const otherSummary = prepareHome(otherHome, { PIA_HOME_NAME: "pi-agent" });
	assert.equal(otherSummary.mcpRows.photocraft, "off");
	assert.equal(existsSync(join(otherHome, "mcp.json")), false);
});

test("pi-unity dry-run fixes the pi-unity home and emits the shared-order argv without writing", { skip: !hasZsh }, () => {
	const root = buildFixture("unity-dry-run");
	const result = launchFront(root, "pi-unity");
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-unity");
	assert.match(result.stdout, new RegExp(`Home: ${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
	const { line, tokens, extensions } = extensionArguments(result.stdout);
	assert.equal(agentDirFromLine(line), home);
	assert.deepEqual(extensions, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.ok(tokens.includes("--no-extensions"));
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);

	const overridden = launchFront(root, "pi-unity", [], { PIA_HOME_NAME: "pi-blender" });
	assert.equal(overridden.status, 0, overridden.stderr || overridden.stdout);
	assert.equal(agentDirFromLine(extensionArguments(overridden.stdout).line), home);
});

test("pi-unity apply writes the unityMCP row and passes its fixed home and arguments to pi", { skip: !hasZsh }, () => {
	const root = buildFixture("unity-apply");
	const fake = installFakePi(root);
	const result = launchFront(root, "pi-unity", ["--print", "hello"], {
		PIA_DRY_RUN: "",
		PATH: fake.PATH,
		FAKE_PI_CAPTURE: fake.capture,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-unity");
	const argv = readFileSync(fake.capture, "utf8").trimEnd().split("\n");
	assert.equal(argv[0], "--agent-dir");
	assert.equal(argv[1], home);
	assert.deepEqual(argv.slice(-2), ["--print", "hello"]);
	assert.deepEqual(readJson(join(home, "mcp.json")).mcpServers, {
		unityMCP: { url: "http://localhost:18080/mcp" },
	});
	assert.equal(lstatSync(join(home, "extensions/00-pi-permission.ts")).isSymbolicLink(), true);
	assert.equal(existsSync(join(root, "pi-home/pi-agent")), false);
});

test("pi-photocraft uses the launch cwd as the automation root when DSP_MCP_ROOT is unset", { skip: !hasZsh }, () => {
	const root = buildFixture("photocraft-cwd");
	const fake = installFakePi(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const result = spawnSync("zsh", [join(root, "bin", "pi-photocraft")], {
		cwd: work,
		encoding: "utf8",
		env: cleanEnvironment(root, {
			PIA_DRY_RUN: "",
			PATH: fake.PATH,
			FAKE_PI_CAPTURE: fake.capture,
		}),
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-photocraft");
	const mcp = readJson(join(home, "mcp.json"));
	assert.deepEqual(mcp.mcpServers.photocraft, {
		command: join(root, "bin/photocraft-cli"),
		args: ["mcp", "--automation-read-root", work, "--automation-write-root", work],
	});
	assert.match(result.stderr, /not an executable file/);
});

test("pi-photocraft honors DSP_MCP_ROOT and PHOTOCRAFT_CLI and pairs both automation roots", { skip: !hasZsh }, () => {
	const root = buildFixture("photocraft-env");
	const fake = installFakePi(root);
	const automation = join(root, "automation");
	mkdirSync(automation, { recursive: true });
	const cli = join(root, "custom-photocraft-cli");
	writeFileSync(cli, "#!/bin/sh\nexit 0\n");
	chmodSync(cli, 0o755);
	const planned = launchFront(root, "pi-photocraft", ["--print", "hello"], {
		DSP_MCP_ROOT: `${automation}/`,
		PHOTOCRAFT_CLI: cli,
	});
	assert.equal(planned.status, 0, planned.stderr || planned.stdout);
	const plannedLine = extensionArguments(planned.stdout).line;
	assert.equal(agentDirFromLine(plannedLine), join(root, "pi-home/pi-photocraft"));
	assert.match(plannedLine, /--print hello$/);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
	const result = launchFront(root, "pi-photocraft", ["--print", "hello"], {
		PIA_DRY_RUN: "",
		PATH: fake.PATH,
		FAKE_PI_CAPTURE: fake.capture,
		DSP_MCP_ROOT: `${automation}/`,
		PHOTOCRAFT_CLI: cli,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const mcp = readJson(join(root, "pi-home/pi-photocraft/mcp.json"));
	assert.deepEqual(mcp.mcpServers.photocraft, {
		command: cli,
		args: ["mcp", "--automation-read-root", automation, "--automation-write-root", automation],
	});
	const argv = readFileSync(fake.capture, "utf8").trimEnd().split("\n");
	assert.equal(argv[1], join(root, "pi-home/pi-photocraft"));
	assert.deepEqual(argv.slice(-2), ["--print", "hello"]);
});

test("pi-photocraft keeps the validated .env root and CLI when the shared launcher loads the environment", { skip: !hasZsh }, () => {
	const root = buildFixture("photocraft-dotenv");
	const fake = installFakePi(root);
	const scopeA = join(root, "scope-a");
	const scopeB = join(root, "scope-b");
	mkdirSync(scopeA, { recursive: true });
	mkdirSync(scopeB, { recursive: true });
	const cli = join(root, "dotenv-photocraft-cli");
	writeFileSync(cli, "#!/bin/sh\nexit 0\n");
	chmodSync(cli, 0o755);
	writeFileSync(
		join(root, ".env"),
		[
			"DSP_MCP_ROOT=",
			`DSP_AUTOMATION_ROOT=${scopeA}//`,
			`PHOTOCRAFT_CLI=${cli}`,
			`PIA_WORKSPACE=${scopeB}`,
			"PIA_BASE_URL=http://127.0.0.1:18650/v1",
			"PIA_AUTH_TOKEN=synthetic-token-value",
			"PIA_MODEL=synthetic-model",
			"PIA_PROTOCOL=openai-completions",
			"PIA_TAVILY=off",
			"TAVILY_API_KEY=",
			"PIA_DRY_RUN=",
			"",
		].join("\n"),
	);
	const result = launchFront(root, "pi-photocraft", ["--print", "hello"], {
		PATH: fake.PATH,
		FAKE_PI_CAPTURE: fake.capture,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-photocraft");
	assert.deepEqual(readJson(join(home, "mcp.json")).mcpServers.photocraft, {
		command: cli,
		args: ["mcp", "--automation-read-root", scopeA, "--automation-write-root", scopeA],
	});
	const argv = readFileSync(fake.capture, "utf8").trimEnd().split("\n");
	assert.equal(argv[1], home);
	assert.deepEqual(argv.slice(-2), ["--print", "hello"]);
});

test("fixed fronts prepare their native MCP row before pi mcp subcommands", { skip: !hasZsh }, () => {
	for (const front of ["pi-unity", "pi-photocraft"]) {
		const root = buildFixture(`mcp-subcommand-${front}`);
		const fake = installFakePi(root);
		const automation = join(root, "automation");
		mkdirSync(automation, { recursive: true });
		const cli = join(root, "photocraft-cli");
		writeFileSync(cli, "#!/bin/sh\nexit 0\n");
		chmodSync(cli, 0o755);
		const frontEnv = front === "pi-photocraft" ? { DSP_MCP_ROOT: automation, PHOTOCRAFT_CLI: cli } : {};
		const home = join(root, "pi-home", front);
		const args = ["mcp", "list", "--json"];
		const planned = launchFront(root, front, args, frontEnv);
		assert.equal(planned.status, 0, planned.stderr || planned.stdout);
		assert.equal(extensionArguments(planned.stdout).line, `exec pi --agent-dir ${home} mcp list --json`);
		assert.equal(existsSync(join(root, "pi-home")), false);
		const applied = launchFront(root, front, args, {
			...frontEnv,
			PIA_DRY_RUN: "",
			PATH: fake.PATH,
			FAKE_PI_CAPTURE: fake.capture,
		});
		assert.equal(applied.status, 0, applied.stderr || applied.stdout);
		assert.deepEqual(readFileSync(fake.capture, "utf8").trimEnd().split("\n"), ["--agent-dir", home, ...args]);
		const servers = readJson(join(home, "mcp.json")).mcpServers;
		if (front === "pi-unity") {
			assert.deepEqual(servers, { unityMCP: { url: "http://localhost:18080/mcp" } });
		} else {
			assert.deepEqual(servers, {
				photocraft: {
					command: cli,
					args: ["mcp", "--automation-read-root", automation, "--automation-write-root", automation],
				},
			});
		}
	}
});

test("pi-photocraft retains the reference root and executable validation before boot", { skip: !hasZsh }, () => {
	const root = buildFixture("photocraft-validation");
	const relativeRoot = launchFront(root, "pi-photocraft", [], { DSP_MCP_ROOT: "relative/root" });
	assert.notEqual(relativeRoot.status, 0);
	assert.match(relativeRoot.stderr, /DSP_MCP_ROOT must be an absolute path/);
	assert.equal(existsSync(join(root, "pi-home")), false);

	const missingRoot = launchFront(root, "pi-photocraft", [], { DSP_MCP_ROOT: join(root, "missing-root") });
	assert.notEqual(missingRoot.status, 0);
	assert.match(missingRoot.stderr, /automation root is not a directory/);

	const relativeCli = launchFront(root, "pi-photocraft", [], { PHOTOCRAFT_CLI: "photocraft-cli" });
	assert.notEqual(relativeCli.status, 0);
	assert.match(relativeCli.stderr, /PHOTOCRAFT_CLI must be an absolute path/);

	const nonExecutable = join(root, "not-executable-cli");
	writeFileSync(nonExecutable, "plain file\n");
	const missingCli = launchFront(root, "pi-photocraft", [], { PHOTOCRAFT_CLI: join(root, "missing-cli") });
	assert.equal(missingCli.status, 0, missingCli.stderr || missingCli.stdout);
	assert.match(missingCli.stderr, /not an executable file/);
	const nonExecutableResult = launchFront(root, "pi-photocraft", [], { PHOTOCRAFT_CLI: nonExecutable });
	assert.equal(nonExecutableResult.status, 0, nonExecutableResult.stderr || nonExecutableResult.stdout);
	assert.match(nonExecutableResult.stderr, /not an executable file/);

	const envInRoot = join(root, "dotenv-root");
	mkdirSync(envInRoot, { recursive: true });
	writeFileSync(join(envInRoot, ".env"), "SYNTHETIC_PLACEHOLDER=not-a-secret\n");
	const warned = launchFront(root, "pi-photocraft", [], { DSP_MCP_ROOT: envInRoot });
	assert.equal(warned.status, 0, warned.stderr || warned.stdout);
	assert.match(warned.stderr, /contains a \.env/);
});

test("missing shared plumbing fails loudly for both native MCP fronts before writing", { skip: !hasZsh }, () => {
	for (const front of ["pi-unity", "pi-photocraft"]) {
		const root = buildFixture(`missing-plumbing-${front}`, { omit: ["assets/pi-permission.ts"] });
		const result = launchFront(root, front);
		assert.notEqual(result.status, 0, `front ${front} unexpectedly succeeded`);
		assert.match(result.stderr, /shared plumbing or dependencies are incomplete; launch refused/);
		assert.match(result.stderr, /missing permission extension/);
		assert.equal(existsSync(join(root, "pi-home")), false);
		assert.equal(existsSync(join(root, "backups")), false);
	}
});

test("prepare-home refuses a non-absolute photocraft root or CLI when called directly", () => {
	const root = fixturize("photocraft-direct-validation");
	const home = join(root, "home");
	const run = (extra) =>
		spawnSync(process.execPath, [join(projectRoot, "assets/prepare-home.mjs")], {
			cwd: root,
			encoding: "utf8",
			env: {
				PATH: dirname(process.execPath),
				HOME: root,
				PIA_AGENT_DIR: home,
				PIA_HOME_NAME: "pi-photocraft",
				PIA_BASE_URL: "http://127.0.0.1:18650/v1",
				PIA_MODEL: "synthetic-model",
				PIA_TAVILY: "off",
				...extra,
			},
		});
	const relativeRoot = run({ DSP_MCP_ROOT: "relative/root" });
	assert.notEqual(relativeRoot.status, 0);
	assert.match(relativeRoot.stderr, /photocraft automation root is not an absolute directory/);
	assert.equal(existsSync(home), false);
	const relativeCli = run({ PHOTOCRAFT_CLI: "relative-cli" });
	assert.notEqual(relativeCli.status, 0);
	assert.match(relativeCli.stderr, /PHOTOCRAFT_CLI must be an absolute path/);
	assert.equal(existsSync(home), false);
});

test("the retired Unity and Photocraft custom slices are absent from the target surface", () => {
	for (const relative of [
		"assets/unity.ts",
		"assets/unity.mjs",
		"assets/unity-bridge/PiAgentUnityBridge.cs",
		"assets/photocraft.ts",
		"assets/photocraft.mjs",
		"assets/photocraft.d.mts",
		"test/unity.test.mjs",
		"test/photocraft.test.mjs",
	]) {
		assert.equal(existsSync(join(projectRoot, relative)), false, `${relative} should be retired`);
	}
});
