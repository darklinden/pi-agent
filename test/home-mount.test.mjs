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
	readdirSync,
	readlinkSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HomeExtensionError, reconcileHomeExtensions } from "../assets/home-extensions.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const zsh = spawnSync("zsh", ["--version"], { encoding: "utf8" });
const hasZsh = zsh.status === 0;
const piPath = spawnSync("which", ["pi"], { encoding: "utf8" }).stdout.trim();
const executableDirectories = [
	dirname(process.execPath),
	piPath ? dirname(piPath) : null,
	"/usr/local/bin",
	"/usr/bin",
	"/bin",
	"/usr/sbin",
	"/sbin",
].filter(Boolean);
const cleanPath = [...new Set(executableDirectories)].join(":");

function fixturize(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	return mkdtempSync(join(projectRoot, "tmp", `home-mount-${label}-`));
}

function buildLauncherFixture(label, options = {}) {
	const root = fixturize(label);
	for (const relative of [
		"bin/pi-agent",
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
	if (!(options.omit ?? []).includes("assets/subagent")) {
		cpSync(join(projectRoot, "assets/subagent"), join(root, "assets/subagent"), { recursive: true });
	}
	for (const name of ["index.ts", "utils.ts", "LICENSE", "NOTICE.md", "README.md"]) {
		const relative = `assets/plan-mode/${name}`;
		if ((options.omit ?? []).includes(relative)) continue;
		mkdirSync(join(root, "assets/plan-mode"), { recursive: true });
		copyFileSync(join(projectRoot, relative), join(root, relative));
	}
	if (options.withBlender) {
		copyFileSync(join(projectRoot, "assets/pi-blender.ts"), join(root, "assets/pi-blender.ts"));
		cpSync(join(projectRoot, "assets/blender"), join(root, "assets/blender"), { recursive: true });
	}
	mkdirSync(join(root, "third-party"), { recursive: true });
	const sources = options.sources ?? {
		"pi-permission-rules": "third-party/pi-permission-rules",
		"yandy-pi-packages": "third-party/yandy-pi-packages",
	};
	for (const [name, relative] of Object.entries(sources)) {
		const target = join(root, "third-party", name);
		mkdirSync(dirname(target), { recursive: true });
		if (options.syntheticSources?.[name]) {
			options.syntheticSources[name](target);
		} else {
			symlinkSync(join(projectRoot, relative), target, "dir");
		}
	}
	return root;
}

function cleanEnvironment(root, extra = {}) {
	const home = join(root, "operator-home");
	mkdirSync(home, { recursive: true });
	return {
		PATH: cleanPath,
		HOME: home,
		TMPDIR: join(root, "tmpdir"),
		LANG: "C",
		PIA_HOME_ROOT: join(root, "pi-home"),
		PIA_WORKSPACE: root,
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_AUTH_TOKEN: "synthetic-token-value",
		PIA_MODEL: "synthetic-model",
		PIA_PROTOCOL: "openai-completions",
		PIA_DRY_RUN: "1",
		...extra,
	};
}

function launch(root, env = {}) {
	mkdirSync(join(root, "tmpdir"), { recursive: true });
	return spawnSync("zsh", [join(root, "bin/pi-agent")], {
		cwd: root,
		encoding: "utf8",
		env: cleanEnvironment(root, env),
	});
}

function snapshotTree(root) {
	if (!existsSync(root)) return null;
	const rows = [];
	const visit = (path, relativePath) => {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) {
			rows.push({ path: relativePath, type: "link", target: readlinkSync(path), mtimeMs: stat.mtimeMs });
		} else if (stat.isDirectory()) {
			rows.push({ path: relativePath, type: "directory", mtimeMs: stat.mtimeMs });
			for (const name of readdirSync(path).sort()) visit(join(path, name), relativePath ? `${relativePath}/${name}` : name);
		} else {
			rows.push({
				path: relativePath,
				type: "file",
				content: readFileSync(path, "utf8"),
				mtimeMs: stat.mtimeMs,
			});
		}
	};
	visit(root, "");
	return rows;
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

test("dry-run exposes default shared plumbing in deterministic order without writing", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("dry-run");
	const result = launch(root);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-agent");
	const { tokens, extensions } = extensionArguments(result.stdout);
	assert.deepEqual(extensions, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.ok(tokens.includes("--no-extensions"));
	assert.ok(tokens.indexOf("--no-extensions") < tokens.indexOf("--extension"));
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
});

test("dry-run leaves an existing user home byte-for-byte untouched while planning conflicts", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("dry-run-existing");
	const home = join(root, "pi-home/pi-agent");
	const extensions = join(home, "extensions");
	mkdirSync(extensions, { recursive: true });
	writeFileSync(join(home, "settings.json"), '{"theme":"solarized","defaultModel":"mine"}\n');
	writeFileSync(join(home, "mcp.json"), '{"mcpServers":{"personal":{"command":"mine"}}}\n');
	writeFileSync(join(extensions, "00-pi-permission.ts"), "user-owned extension placeholder\n");
	symlinkSync(
		join(root, "assets/plan-mode/index.ts"),
		join(extensions, "10-pi-plan-mode.ts"),
	);
	const before = snapshotTree(join(root, "pi-home"));
	const result = launch(root);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const { extensions: argvExtensions } = extensionArguments(result.stdout);
	assert.deepEqual(argvExtensions, [
		"builtin:mcp",
		"builtin:codemode",
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.deepEqual(snapshotTree(join(root, "pi-home")), before);
	assert.equal(existsSync(join(root, "backups")), false);
	assert.equal(existsSync(join(home, "pi-plan-mode")), false);
	assert.match(result.stdout, /Extensions: .*00-pi-permission\.ts:planned-conflict-backed-up/);
});

test("dry-run reports the optional Tavily row for a non-default home without writing", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("dry-run-non-default-tavily", { withBlender: true });
	const result = launch(root, {
		PIA_HOME_NAME: "pi-blender",
		PIA_TAVILY: "on",
		TAVILY_API_KEY: "synthetic-tavily-value",
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const home = join(root, "pi-home/pi-blender");
	assert.match(result.stdout, new RegExp(`Home: ${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
	assert.match(result.stdout, /MCP: tavily on/);
	assert.deepEqual(extensionArguments(result.stdout).extensions, [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/30-pi-blender.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	]);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
});

test("managed links materialize shared plumbing once and remain unchanged on repeat", () => {
	const root = fixturize("membership");
	const agentDir = join(root, "home");
	const options = { root: projectRoot, agentDir, homeName: "pi-agent", backupsRoot: join(root, "backups") };
	const first = reconcileHomeExtensions(options);
	const extensionsDir = join(agentDir, "extensions");
	assert.deepEqual(
		first.extensions.map((path) => path.slice(extensionsDir.length + 1)),
		["00-pi-permission.ts", "10-pi-plan-mode.ts", "20-pi-sandbox.ts", "25-pi-tps.ts", "40-pi-subagent.ts"],
	);
	assert.deepEqual(
		first.actions.slice(0, 5).map((action) => action.state),
		["created", "created", "created", "created", "created"],
	);
	assert.equal(first.actions.every((action) => action.state === "created"), true);
	assert.deepEqual(readdirSync(extensionsDir).sort(), [
		"00-pi-permission.ts",
		"10-pi-plan-mode.ts",
		"20-pi-sandbox.ts",
		"25-pi-tps.ts",
		"40-pi-subagent.ts",
	]);
	assert.equal(realpathSync(join(extensionsDir, "00-pi-permission.ts")), realpathSync(join(projectRoot, "assets/pi-permission.ts")));
	assert.equal(
		realpathSync(join(extensionsDir, "10-pi-plan-mode.ts")),
		realpathSync(join(projectRoot, "assets/plan-mode/index.ts")),
	);
	assert.equal(
		realpathSync(join(extensionsDir, "20-pi-sandbox.ts")),
		realpathSync(join(projectRoot, "third-party/yandy-pi-packages/pi-sandbox/index.ts")),
	);
	assert.equal(
		realpathSync(join(extensionsDir, "25-pi-tps.ts")),
		realpathSync(join(projectRoot, "assets/pi-tps.ts")),
	);
	assert.equal(
		realpathSync(join(extensionsDir, "40-pi-subagent.ts")),
		realpathSync(join(projectRoot, "assets/subagent/index.ts")),
	);
	assert.deepEqual(readdirSync(join(agentDir, "agents")).sort(), ["planner.md", "reviewer.md", "scout.md", "worker.md"]);
	assert.deepEqual(readdirSync(join(agentDir, "prompts")).sort(), ["implement-and-review.md", "implement.md", "scout-and-plan.md"]);
	assert.equal(existsSync(join(root, "backups")), false);
	const targetsBefore = first.extensions.map((path) => readlinkSync(path));
	const mtimesBefore = first.extensions.map((path) => lstatSync(path).mtimeMs);
	const second = reconcileHomeExtensions(options);
	assert.equal(second.actions.length, first.actions.length);
	assert.equal(second.actions.every((action) => action.state === "unchanged"), true);
	assert.deepEqual(second.extensions.map((path) => readlinkSync(path)), targetsBefore);
	assert.deepEqual(second.extensions.map((path) => lstatSync(path).mtimeMs), mtimesBefore);
});

test("capability links follow shared plumbing in deterministic sorted order", () => {
	const root = buildLauncherFixture("capability-order");
	writeFileSync(join(root, "assets/synthetic-capability.ts"), "export default function () {}\n");
	const agentDir = join(root, "pi-home/pi-synthetic");
	const result = reconcileHomeExtensions({
		root,
		agentDir,
		homeName: "pi-synthetic",
		backupsRoot: join(root, "backups"),
		capabilities: [
			{ id: "zeta", linkName: "40-zeta.ts", source: "assets/synthetic-capability.ts" },
			{ id: "alpha", linkName: "30-alpha.ts", source: "assets/synthetic-capability.ts" },
		],
	});
	const extensionsDir = join(agentDir, "extensions");
	assert.deepEqual(
		result.extensions.map((path) => path.slice(extensionsDir.length + 1)),
		["00-pi-permission.ts", "10-pi-plan-mode.ts", "20-pi-sandbox.ts", "25-pi-tps.ts", "30-alpha.ts", "40-pi-subagent.ts", "40-zeta.ts"],
	);
	assert.deepEqual(readdirSync(extensionsDir).sort(), [
		"00-pi-permission.ts",
		"10-pi-plan-mode.ts",
		"20-pi-sandbox.ts",
		"25-pi-tps.ts",
		"30-alpha.ts",
		"40-pi-subagent.ts",
		"40-zeta.ts",
	]);
});

test("dry-run refuses undeclared asset aliases instead of mounting another home's runtime", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("alias-refusal");
	const home = join(root, "pi-home/pi-agent");
	const extensions = join(home, "extensions");
	mkdirSync(extensions, { recursive: true });
	symlinkSync(join(root, "assets/pi-permission.ts"), join(extensions, "31-foreign.ts"));
	const before = snapshotTree(join(root, "pi-home"));
	const result = launch(root);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /unknown extension link/);
	assert.doesNotMatch(result.stdout, /exec pi/);
	assert.deepEqual(snapshotTree(join(root, "pi-home")), before);
});

test("other homes cannot auto-mount SillyTavern runtime module aliases or cross-scope canonical sources", () => {
	for (const [relativeSource, linkName] of [
		["assets/sillytavern-extension.mjs", "31-anything.ts"],
		["assets/sillytavern-commands.mjs", "31-commands.ts"],
		["assets/sillytavern-presets.mjs", "31-presets.ts"],
		["assets/pi-sillytavern.ts", "30-pi-sillytavern.ts"],
		["assets/purge-extension.mjs", "32-redteam-helper.ts"],
	]) {
		const root = fixturize("foreign-runtime");
		const agentDir = join(root, "pi-other");
		const extensionsDir = join(agentDir, "extensions");
		mkdirSync(extensionsDir, { recursive: true });
		symlinkSync(join(projectRoot, relativeSource), join(extensionsDir, linkName));
		const before = snapshotTree(agentDir);
		assert.throws(
			() => reconcileHomeExtensions({ root: projectRoot, agentDir, homeName: "pi-other", backupsRoot: join(root, "backups") }),
			(error) => error instanceof HomeExtensionError && error.code === "unknown_link",
		);
		assert.deepEqual(snapshotTree(agentDir), before);
		assert.equal(existsSync(join(root, "backups")), false);
	}
});

test("real user files at managed link paths are backed up, reported and replaced", () => {
	const root = fixturize("conflicts");
	const agentDir = join(root, "home");
	const extensionsDir = join(agentDir, "extensions");
	mkdirSync(join(extensionsDir, "10-pi-plan-mode.ts"), { recursive: true });
	writeFileSync(join(extensionsDir, "00-pi-permission.ts"), "real user file\n");
	writeFileSync(join(extensionsDir, "10-pi-plan-mode.ts/notes.txt"), "real user directory content\n");
	const backupsRoot = join(root, "backups");
	const result = reconcileHomeExtensions({
		root: projectRoot,
		agentDir,
		homeName: "pi-agent",
		backupsRoot,
	});
	assert.equal(result.actions[0].state, "conflict-backed-up");
	assert.equal(result.actions[1].state, "conflict-backed-up");
	assert.equal(result.actions[2].state, "created");
	const permissionBackup = result.actions[0].backup;
	const planBackup = result.actions[1].backup;
	assert.ok(permissionBackup.startsWith(join(backupsRoot, "extensions/pi-agent")));
	assert.ok(planBackup.startsWith(join(backupsRoot, "extensions/pi-agent")));
	assert.equal(readFileSync(permissionBackup, "utf8"), "real user file\n");
	assert.equal(readFileSync(join(planBackup, "notes.txt"), "utf8"), "real user directory content\n");
	assert.equal(result.warnings.filter((warning) => warning.includes("conflicts with a managed extension link")).length, 2);
	for (const path of result.extensions) assert.equal(lstatSync(path).isSymbolicLink(), true);
});

test("broken managed links fail loudly before any file is written", () => {
	const root = fixturize("broken");
	const agentDir = join(root, "home");
	const extensionsDir = join(agentDir, "extensions");
	mkdirSync(extensionsDir, { recursive: true });
	const broken = join(extensionsDir, "00-pi-permission.ts");
	symlinkSync(join(root, "missing-permission-source.ts"), broken);
	const before = snapshotTree(join(root, "home"));
	assert.throws(
		() =>
			reconcileHomeExtensions({
				root: projectRoot,
				agentDir,
				homeName: "pi-agent",
				backupsRoot: join(root, "backups"),
			}),
		(error) => error instanceof HomeExtensionError && error.code === "broken_link" && error.message.includes("broken extension link"),
	);
	assert.deepEqual(snapshotTree(join(root, "home")), before);
	assert.equal(existsSync(join(root, "backups")), false);
});

test("unknown links fail loudly and no planned links are materialized", () => {
	const root = fixturize("unknown");
	const agentDir = join(root, "home");
	const extensionsDir = join(agentDir, "extensions");
	mkdirSync(extensionsDir, { recursive: true });
	const foreignSource = join(root, "foreign-extension.ts");
	writeFileSync(foreignSource, "export default function () {}\n");
	symlinkSync(foreignSource, join(extensionsDir, "99-unknown.ts"));
	const before = snapshotTree(join(root, "home"));
	assert.throws(
		() =>
			reconcileHomeExtensions({
				root: projectRoot,
				agentDir,
				homeName: "pi-agent",
				backupsRoot: join(root, "backups"),
			}),
		(error) => error instanceof HomeExtensionError && error.code === "unknown_link" && error.message.includes("unknown extension link"),
	);
	assert.deepEqual(snapshotTree(join(root, "home")), before);
	const secondRoot = fixturize("unknown-managed");
	const secondExtensions = join(secondRoot, "home/extensions");
	mkdirSync(secondExtensions, { recursive: true });
	symlinkSync(foreignSource, join(secondExtensions, "00-pi-permission.ts"));
	assert.throws(
		() =>
			reconcileHomeExtensions({
				root: projectRoot,
				agentDir: join(secondRoot, "home"),
				homeName: "pi-agent",
				backupsRoot: join(secondRoot, "backups"),
			}),
		(error) => error instanceof HomeExtensionError && error.code === "unknown_link",
	);
});

test("a drifted managed link to a recognized managed source is reconciled in place", () => {
	const root = fixturize("drift");
	const agentDir = join(root, "home");
	const extensionsDir = join(agentDir, "extensions");
	mkdirSync(extensionsDir, { recursive: true });
	const permissionLink = join(extensionsDir, "00-pi-permission.ts");
	symlinkSync(
		join(projectRoot, "assets/plan-mode/index.ts"),
		permissionLink,
	);
	const result = reconcileHomeExtensions({
		root: projectRoot,
		agentDir,
		homeName: "pi-agent",
		backupsRoot: join(root, "backups"),
	});
	assert.equal(result.actions[0].state, "updated");
	assert.equal(realpathSync(permissionLink), realpathSync(join(projectRoot, "assets/pi-permission.ts")));
});

test("legacy third-party plan-mode links are upgraded to the vendored official example", () => {
	const root = fixturize("retired-plan-link");
	const agentDir = join(root, "home");
	const extensionsDir = join(agentDir, "extensions");
	mkdirSync(extensionsDir, { recursive: true });
	const planLink = join(extensionsDir, "10-pi-plan-mode.ts");
	const retiredSource = join(projectRoot, "third-party/narumiruna-pi-extensions/packages/pi-plan-mode/src/index.ts");
	const officialSource = join(projectRoot, "assets/plan-mode/index.ts");
	symlinkSync(retiredSource, planLink);
	const options = {
		root: projectRoot,
		agentDir,
		homeName: "pi-agent",
		backupsRoot: join(root, "backups"),
	};
	const dryRun = reconcileHomeExtensions({ ...options, dryRun: true });
	assert.equal(dryRun.actions.find((action) => action.entry === "10-pi-plan-mode.ts").state, "planned-updated");
	assert.equal(readlinkSync(planLink), retiredSource);
	const result = reconcileHomeExtensions(options);
	assert.equal(result.actions.find((action) => action.entry === "10-pi-plan-mode.ts").state, "updated");
	assert.equal(realpathSync(planLink), realpathSync(officialSource));
	assert.equal(existsSync(join(root, "backups")), false);
});

test("launcher applies the deterministic mount, prepares the home and execs pi with exact argv", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("apply");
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
	const env = {
		PIA_DRY_RUN: "",
		PATH: `${fakeBin}:${cleanPath}`,
		FAKE_PI_CAPTURE: capture,
		PIA_TAVILY: "on",
		TAVILY_API_KEY: "synthetic-tavily-value",
	};
	const first = launch(root, env);
	assert.equal(first.status, 0, first.stderr || first.stdout);
	const home = join(root, "pi-home/pi-agent");
	const expectedExtensions = [
		join(home, "extensions/00-pi-permission.ts"),
		join(home, "extensions/10-pi-plan-mode.ts"),
		join(home, "extensions/20-pi-sandbox.ts"),
		join(home, "extensions/25-pi-tps.ts"),
		join(home, "extensions/40-pi-subagent.ts"),
	];
	const expectedArgv = [
		"--agent-dir",
		home,
		"--no-extensions",
		"--extension",
		"builtin:mcp",
		"--extension",
		"builtin:codemode",
		"--extension",
		expectedExtensions[0],
		"--extension",
		expectedExtensions[1],
		"--extension",
		expectedExtensions[2],
		"--extension",
		expectedExtensions[3],
		"--extension",
		expectedExtensions[4],
		"--model",
		"pi-agent/synthetic-model",
		"--tui-mode",
		"regular",
	];
	assert.deepEqual(readFileSync(capture, "utf8").trimEnd().split("\n"), expectedArgv);
	for (const link of expectedExtensions) assert.equal(lstatSync(link).isSymbolicLink(), true);
	assert.equal(existsSync(join(home, "pi-plan-mode")), false);
	assert.equal(existsSync(join(home, "settings.json")), true);
	assert.equal(existsSync(join(home, "mcp.json")), true);
	assert.equal(lstatSync(join(home, "AGENTS.md")).isSymbolicLink(), true);
	assert.match(first.stdout, /Config: models:created settings:created mcp:created/);
	assert.match(first.stdout, /Extensions: .*:created .*:created .*:created .*:created .*:created/);

	const snapshots = ["settings.json", "mcp.json", "models.json"].map((name) => lstatSync(join(home, name)).mtimeMs);
	const second = launch(root, env);
	assert.equal(second.status, 0, second.stderr || second.stdout);
	assert.deepEqual(readFileSync(capture, "utf8").trimEnd().split("\n"), expectedArgv);
	assert.match(second.stdout, /Config: models:unchanged settings:unchanged mcp:unchanged/);
	assert.match(second.stdout, /Extensions: .*:unchanged .*:unchanged .*:unchanged .*:unchanged .*:unchanged/);
	assert.deepEqual(
		["settings.json", "mcp.json", "models.json"].map((name) => lstatSync(join(home, name)).mtimeMs),
		snapshots,
	);
	assert.equal(existsSync(join(root, "backups")), false);
});

test("PIA_PERMISSION=off keeps the managed hook linked but omits it from the mounted argv", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("permission-off");
	writeFileSync(join(root, ".env"), "SYNTHETIC_PLACEHOLDER=not-a-secret\n");
	const { result, capture, home } = runLauncherWithFailureFixture(root, {
		PIA_PERMISSION: "off",
		PIA_TAVILY: "off",
		TAVILY_API_KEY: "",
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const captured = existsSync(capture) ? readFileSync(capture, "utf8").trimEnd().split("\n") : [];
	assert.deepEqual(captured, [
		"--agent-dir",
		home,
		"--no-extensions",
		"--extension",
		join(home, "extensions/10-pi-plan-mode.ts"),
		"--extension",
		join(home, "extensions/20-pi-sandbox.ts"),
		"--extension",
		join(home, "extensions/25-pi-tps.ts"),
		"--extension",
		join(home, "extensions/40-pi-subagent.ts"),
		"--model",
		"pi-agent/synthetic-model",
		"--tui-mode",
		"regular",
	]);
	assert.equal(lstatSync(join(home, "extensions/00-pi-permission.ts")).isSymbolicLink(), true);
	assert.match(result.stderr, /Permission: off/);
});

function runLauncherWithFailureFixture(root, extra = {}) {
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
	return {
		result: launch(root, {
			PIA_DRY_RUN: "",
			PATH: `${fakeBin}:${cleanPath}`,
			FAKE_PI_CAPTURE: capture,
			...extra,
		}),
		capture,
		home: join(root, "pi-home/pi-agent"),
	};
}

function buildSyntheticSandboxTree(target, options = {}) {
	const realSandbox = join(projectRoot, "third-party/yandy-pi-packages/pi-sandbox");
	const realShared = join(projectRoot, "third-party/yandy-pi-packages/pi-shared");
	const realAddon = join(realSandbox, "node_modules/@deepseek-ai/node-addon-system");
	const variantName = `node-addon-system-${process.platform}-${process.arch}`;
	const realVariant = join(realSandbox, "node_modules/@deepseek-ai", variantName);
	const sandboxDir = join(target, "pi-sandbox");
	mkdirSync(sandboxDir, { recursive: true });
	writeFileSync(join(sandboxDir, "index.ts"), "export default function () {}\n");
	const sharedScope = join(sandboxDir, "node_modules/@yandy0725");
	const addonScope = join(sandboxDir, "node_modules/@deepseek-ai");
	mkdirSync(sharedScope, { recursive: true });
	mkdirSync(addonScope, { recursive: true });
	const sharedDir = join(target, "pi-shared");
	if (options.sharedRuntimeMissing) {
		mkdirSync(sharedDir, { recursive: true });
		writeFileSync(
			join(sharedDir, "package.json"),
			JSON.stringify({ name: "@yandy0725/pi-shared", exports: { "./model": "./src/model.ts" } }),
		);
	} else {
		symlinkSync(realShared, sharedDir, "dir");
	}
	symlinkSync(sharedDir, join(sharedScope, "pi-shared"), "dir");
	if (options.addonJsMissing) {
		const addonDir = join(addonScope, "node-addon-system");
		mkdirSync(join(addonDir, "lib"), { recursive: true });
		copyFileSync(join(realAddon, "package.json"), join(addonDir, "package.json"));
		copyFileSync(join(realAddon, "lib/flock.js"), join(addonDir, "lib/flock.js"));
	} else {
		symlinkSync(realAddon, join(addonScope, "node-addon-system"), "dir");
	}
	if (options.nativeBinaryMissing) {
		const variantDir = join(addonScope, variantName);
		mkdirSync(variantDir, { recursive: true });
		copyFileSync(join(realVariant, "package.json"), join(variantDir, "package.json"));
	} else {
		symlinkSync(realVariant, join(addonScope, variantName), "dir");
	}
}

test("home names with a leading hyphen are rejected before any write", { skip: !hasZsh }, () => {
	const root = buildLauncherFixture("invalid-home");
	assert.throws(
		() =>
			reconcileHomeExtensions({
				root: projectRoot,
				agentDir: join(root, "pi-home/-invalid"),
				homeName: "-invalid",
				backupsRoot: join(root, "backups"),
			}),
		(error) => error instanceof HomeExtensionError && error.code === "invalid_home",
	);
	const result = launch(root, { PIA_HOME_NAME: "-invalid" });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /invalid PIA_HOME_NAME '-invalid'/);
	assert.equal(existsSync(join(root, "pi-home")), false);
	assert.equal(existsSync(join(root, "backups")), false);
});

test("missing shared plumbing, required dependencies or runtime refuses launch before writing or exec", { skip: !hasZsh }, async (t) => {
	const cases = [
		{
			label: "subagent-source",
			build: () => buildLauncherFixture("missing-subagent", { omit: ["assets/subagent"] }),
			expect: /missing capability extension subagent/,
		},
		{
			label: "permission-hook",
			build: () => buildLauncherFixture("missing-hook", { omit: ["assets/pi-permission.ts"] }),
			expect: /missing permission extension/,
		},
		{
			label: "permission-rules",
			build: () => buildLauncherFixture("missing-rules"),
			extra: (root) => ({ PIA_PERMISSION_RULES: join(root, "missing-rules.json") }),
			expect: /missing permission rule table/,
		},
		{
			label: "permission-engine",
			build: () => buildLauncherFixture("missing-engine"),
			extra: (root) => ({ PIA_PERMISSION_ENGINE: join(root, "missing-engine.js") }),
			expect: /missing permission rule engine/,
		},
		{
			label: "permission-engine-module",
			build: () =>
				buildLauncherFixture("missing-engine-module", {
					syntheticSources: {
						"pi-permission-rules": (target) => {
							const lib = join(target, "lib");
							mkdirSync(lib, { recursive: true });
							for (const moduleName of ["rules.js", "shell.js"]) {
								copyFileSync(join(projectRoot, "third-party/pi-permission-rules/lib", moduleName), join(lib, moduleName));
							}
						},
					},
				}),
			expect: /missing permission rule engine module surfaces\.js/,
		},
		{
			label: "plan-mode-source",
			build: () =>
				buildLauncherFixture("missing-plan", { omit: ["assets/plan-mode/index.ts"] }),
			expect: /missing plan-mode extension/,
		},
		{
			label: "plan-mode-utils",
			build: () =>
				buildLauncherFixture("missing-plan-utils", { omit: ["assets/plan-mode/utils.ts"] }),
			expect: /missing plan mode runtime dependency assets\/plan-mode\/utils\.ts/,
		},
		{
			label: "plan-mode-license",
			build: () =>
				buildLauncherFixture("missing-plan-license", { omit: ["assets/plan-mode/LICENSE"] }),
			expect: /missing plan mode runtime dependency assets\/plan-mode\/LICENSE/,
		},
		{
			label: "plan-mode-notice",
			build: () =>
				buildLauncherFixture("missing-plan-notice", { omit: ["assets/plan-mode/NOTICE.md"] }),
			expect: /missing plan mode runtime dependency assets\/plan-mode\/NOTICE\.md/,
		},
		{
			label: "sandbox-dependency",
			build: () =>
				buildLauncherFixture("missing-sandbox-dep", {
					syntheticSources: {
						"yandy-pi-packages": (target) => {
							const source = join(target, "pi-sandbox/index.ts");
							mkdirSync(dirname(source), { recursive: true });
							writeFileSync(source, "export default function () {}\n");
						},
					},
				}),
			expect: /missing sandbox runtime dependency @yandy0725\/pi-shared/,
		},
		{
			label: "sandbox-shared-runtime",
			build: () =>
				buildLauncherFixture("missing-sandbox-shared-runtime", {
					syntheticSources: {
						"yandy-pi-packages": (target) => buildSyntheticSandboxTree(target, { sharedRuntimeMissing: true }),
					},
				}),
			expect: /missing sandbox shared runtime @yandy0725\/pi-shared runtime \.\/src\/model\.ts/,
		},
		{
			label: "sandbox-addon-runtime",
			build: () =>
				buildLauncherFixture("missing-sandbox-addon-runtime", {
					syntheticSources: {
						"yandy-pi-packages": (target) => buildSyntheticSandboxTree(target, { addonJsMissing: true }),
					},
				}),
			expect: /missing sandbox addon @deepseek-ai\/node-addon-system runtime \.\/lib\/index\.js/,
		},
		{
			label: "sandbox-native-binary",
			build: () =>
				buildLauncherFixture("missing-sandbox-native-binary", {
					syntheticSources: {
						"yandy-pi-packages": (target) => buildSyntheticSandboxTree(target, { nativeBinaryMissing: true }),
					},
				}),
			expect: new RegExp(`missing sandbox native (?:addon binary|launcher) for ${process.platform}-${process.arch}`),
		},
	];
	for (const entry of cases) {
		await t.test(entry.label, () => {
			const root = entry.build();
			const extra = entry.extra ? entry.extra(root) : {};
			const { result, capture, home } = runLauncherWithFailureFixture(root, extra);
			assert.notEqual(result.status, 0, `launcher unexpectedly succeeded for ${entry.label}`);
			assert.match(result.stderr, /shared plumbing or dependencies are incomplete; launch refused/);
			assert.match(result.stderr, entry.expect);
			assert.equal(existsSync(capture), false);
			assert.equal(existsSync(home), false);
			assert.equal(existsSync(join(root, "pi-home")), false);
			assert.equal(existsSync(join(root, "backups")), false);
		});
	}
});
