import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `prepare-home-${label}-`));
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	return { root, home, backups: join(root, "backups") };
}

function writeJson(path, value) {
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

function expectedDefaultTrash(value, extra = {}) {
	if (process.platform === "win32") return undefined;
	if (process.platform === "darwin") {
		const trash = join(value.root, ".Trash");
		mkdirSync(trash, { recursive: true, mode: 0o700 });
		chmodSync(trash, 0o700);
		return trash;
	}
	const xdg = extra.XDG_DATA_HOME;
	const data = typeof xdg === "string" && isAbsolute(xdg) ? xdg : join(value.root, ".local", "share");
	return join(data, "Trash");
}

function prepareAttempt(fixtureValue, extra = {}) {
	const env = {
		PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
		HOME: fixtureValue.root,
		PIA_AGENT_DIR: fixtureValue.home,
		PIA_HOME_NAME: "pi-agent",
		PIA_BACKUP_DIR: fixtureValue.backups,
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_PROTOCOL: "openai-completions",
		PIA_MODEL: "synthetic-model",
		PIA_CONTEXT_WINDOW: "1000000",
		PIA_PROJECT_TRUST: "never",
		PIA_TAVILY: "on",
		TAVILY_API_KEY: "synthetic-tavily-secret",
		...extra,
	};
	return spawnSync(process.execPath, [join(projectRoot, "assets/prepare-home.mjs")], {
		cwd: fixtureValue.root,
		encoding: "utf8",
		env,
	});
}

function prepare(fixtureValue, extra = {}) {
	const result = prepareAttempt(fixtureValue, extra);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout);
}

function stateByFile(summary) {
	return Object.fromEntries(summary.files.map((entry) => [entry.file, entry.state]));
}

test("fresh default home gets drafts root, trash root, workspace-write sandbox settings and its native MCP row", () => {
	const value = fixture("fresh");
	const trash = expectedDefaultTrash(value);
	const summary = prepare(value, { PIA_AUTH_TOKEN: "synthetic-route-secret", PIA_THINKING_CYCLE_KEY: "alt+t" });
	const drafts = join(value.home, "pi-plan-mode/drafts");
	const settings = readJson(join(value.home, "settings.json"));
	const mcp = readJson(join(value.home, "mcp.json"));
	const modelsText = readFileSync(join(value.home, "models.json"), "utf8");
	assert.equal(statSync(drafts).isDirectory(), true);
	assert.deepEqual(settings.extensionSettings, {
		"pi-sandbox": {
			mode: "workspace-write",
			extraWritableDirs: [drafts, ...(trash ? [trash] : [])],
		},
	});
	assert.deepEqual(summary.trash, trash ? { state: "granted", roots: [trash] } : { state: "unavailable", roots: [] });
	if (trash && process.platform !== "darwin") {
		assert.equal(statSync(trash).mode & 0o777, 0o700);
		for (const name of ["files", "info"]) {
			assert.equal(statSync(join(trash, name)).isDirectory(), true);
			assert.equal(statSync(join(trash, name)).mode & 0o777, 0o700);
		}
	}
	assert.equal(settings.defaultProvider, "pi-agent");
	assert.equal(settings.defaultModel, "synthetic-model");
	assert.equal(settings.defaultProjectTrust, "never");
	assert.equal(mcp.mcpServers.tavily.url, "https://mcp.tavily.com/mcp/");
	assert.equal(mcp.mcpServers.tavily.headers.Authorization, "Bearer ${TAVILY_API_KEY}");
	assert.equal(readFileSync(join(value.home, "mcp.json"), "utf8").includes("synthetic-tavily-secret"), false);
	assert.equal(modelsText.includes("$PIA_AUTH_TOKEN"), true);
	assert.equal(modelsText.includes("synthetic-route-secret"), false);
	assert.equal(existsSync(join(value.home, "keybindings.json")), false);
	assert.deepEqual(stateByFile(summary), { models: "created", settings: "created", mcp: "created" });
});

test("prepare-home is idempotent, retains unrelated user state and backs up changed shared files", () => {
	const value = fixture("preserve");
	const drafts = join(value.home, "pi-plan-mode/drafts");
	writeJson(join(value.home, "settings.json"), {
		theme: "dark",
		defaultProvider: "old-provider",
		defaultModel: "old-model",
		defaultProjectTrust: "ask",
		packages: ["user-package"],
		extensionSettings: {
			"pi-sandbox": {
				mode: "workspace-write",
				probeTimeoutMs: 4321,
				extraWritableDirs: ["/stale/root"],
			},
			"another-extension": { enabled: true },
		},
	});
	writeJson(join(value.home, "mcp.json"), {
		mcpServers: {
			tavily: { url: "https://old.invalid/mcp" },
			userServer: { command: "user-server", args: ["--flag"] },
		},
		userTopLevel: { keep: true },
	});
	const oldSettings = readFileSync(join(value.home, "settings.json"), "utf8");
	const oldMcp = readFileSync(join(value.home, "mcp.json"), "utf8");
	const first = prepare(value, { PIA_TRASH: "off" });
	const settingsAfterFirst = readFileSync(join(value.home, "settings.json"), "utf8");
	const mcpAfterFirst = readFileSync(join(value.home, "mcp.json"), "utf8");
	const settings = JSON.parse(settingsAfterFirst);
	const mcp = JSON.parse(mcpAfterFirst);
	assert.equal(settings.theme, "dark");
	assert.deepEqual(settings.packages, ["user-package"]);
	assert.deepEqual(settings.extensionSettings["another-extension"], { enabled: true });
	assert.deepEqual(settings.extensionSettings["pi-sandbox"], {
		mode: "workspace-write",
		probeTimeoutMs: 4321,
		extraWritableDirs: [drafts],
	});
	assert.deepEqual(mcp.mcpServers.userServer, { command: "user-server", args: ["--flag"] });
	assert.deepEqual(mcp.userTopLevel, { keep: true });
	assert.equal(mcp.mcpServers.tavily.url, "https://mcp.tavily.com/mcp/");
	assert.deepEqual(stateByFile(first), { models: "created", settings: "updated", mcp: "updated" });
	assert.equal(readFileSync(first.files.find((entry) => entry.file === "settings").backup, "utf8"), oldSettings);
	assert.equal(readFileSync(first.files.find((entry) => entry.file === "mcp").backup, "utf8"), oldMcp);
	const settingsMtime = statSync(join(value.home, "settings.json")).mtimeMs;
	const mcpMtime = statSync(join(value.home, "mcp.json")).mtimeMs;
	const second = prepare(value, { PIA_TRASH: "off" });
	assert.deepEqual(stateByFile(second), { models: "unchanged", settings: "unchanged", mcp: "unchanged" });
	assert.equal(readFileSync(join(value.home, "settings.json"), "utf8"), settingsAfterFirst);
	assert.equal(readFileSync(join(value.home, "mcp.json"), "utf8"), mcpAfterFirst);
	assert.equal(statSync(join(value.home, "settings.json")).mtimeMs, settingsMtime);
	assert.equal(statSync(join(value.home, "mcp.json")).mtimeMs, mcpMtime);
});

test("non-capability homes own only their optional Tavily row and never gain another home's capability rows", () => {
	const value = fixture("non-default");
	const mcpPath = join(value.home, "mcp.json");
	writeFileSync(
		mcpPath,
		'{"mcpServers":{"userOwned":{"command":"keep-me"}},"preference":{"still":"here"}}\n',
	);
	const before = readFileSync(mcpPath, "utf8");
	const mtime = statSync(mcpPath).mtimeMs;
	const summary = prepare(value, { PIA_HOME_NAME: "pi-blender", PIA_TAVILY: "off", TAVILY_API_KEY: "" });
	assert.equal(readFileSync(mcpPath, "utf8"), before);
	assert.equal(statSync(mcpPath).mtimeMs, mtime);
	assert.equal(summary.tavily, "off");
	assert.equal(stateByFile(summary).mcp, "unchanged");
	assert.equal(existsSync(join(value.home, "pi-plan-mode/drafts")), true);
	const other = fixture("other-optional-tavily");
	const otherSummary = prepare(other, { PIA_HOME_NAME: "pi-blender" });
	const otherMcp = readJson(join(other.home, "mcp.json"));
	assert.deepEqual(Object.keys(otherMcp.mcpServers), ["tavily"]);
	assert.equal(otherMcp.mcpServers.tavily.headers.Authorization, "Bearer ${TAVILY_API_KEY}");
	assert.equal(stateByFile(otherSummary).mcp, "created");
	const bare = fixture("bare-off");
	const bareSummary = prepare(bare, { PIA_HOME_NAME: "pi-blender", PIA_TAVILY: "off", TAVILY_API_KEY: "" });
	assert.equal(existsSync(join(bare.home, "mcp.json")), false);
	assert.equal(stateByFile(bareSummary).mcp, "untouched");
});

test("missing or unsafe default trash roots only warn and leave extraWritableDirs as drafts", { skip: process.platform === "win32" }, () => {
	const value = fixture("unsafe-trash");
	const trash = process.platform === "darwin" ? join(value.root, ".Trash") : join(value.root, ".local", "share", "Trash");
	mkdirSync(trash, { recursive: true });
	chmodSync(trash, 0o777);
	const result = prepareAttempt(value);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const summary = JSON.parse(result.stdout);
	const drafts = join(value.home, "pi-plan-mode/drafts");
	assert.match(result.stderr, /prepare-home: WARNING - default trash path .* writable by group or others/);
	assert.deepEqual(summary.trash, { state: "unavailable", roots: [] });
	assert.deepEqual(readJson(join(value.home, "settings.json")).extensionSettings["pi-sandbox"].extraWritableDirs, [drafts]);

	if (process.platform === "darwin") {
		const missing = fixture("missing-trash");
		const missingResult = prepareAttempt(missing);
		assert.equal(missingResult.status, 0, missingResult.stderr || missingResult.stdout);
		const missingSummary = JSON.parse(missingResult.stdout);
		assert.match(missingResult.stderr, /prepare-home: WARNING - default trash path .* does not exist or is not a directory/);
		assert.deepEqual(missingSummary.trash, { state: "unavailable", roots: [] });
		assert.deepEqual(
			readJson(join(missing.home, "settings.json")).extensionSettings["pi-sandbox"].extraWritableDirs,
			[join(missing.home, "pi-plan-mode/drafts")],
		);
	}
});

test("PIA_TRASH=off grants no trash root and creates no XDG trash directories", { skip: process.platform === "win32" }, () => {
	const value = fixture("trash-off");
	const summary = prepare(value, { PIA_TRASH: "OFF" });
	const drafts = join(value.home, "pi-plan-mode/drafts");
	assert.deepEqual(summary.trash, { state: "off", roots: [] });
	assert.deepEqual(readJson(join(value.home, "settings.json")).extensionSettings["pi-sandbox"].extraWritableDirs, [drafts]);
	assert.equal(existsSync(process.platform === "darwin" ? join(value.root, ".Trash") : join(value.root, ".local", "share", "Trash")), false);
});

test("explicit PIA_TRASH_ROOTS grants its physical root idempotently and invalid entries fail before writes", () => {
	const value = fixture("explicit-trash");
	const trashRoot = join(value.root, "custom-trash");
	mkdirSync(trashRoot, { recursive: true, mode: 0o700 });
	chmodSync(trashRoot, 0o700);
	const rooted = realpathSync(trashRoot);
	const drafts = join(value.home, "pi-plan-mode/drafts");
	const first = prepare(value, { PIA_TRASH_ROOTS: rooted });
	assert.deepEqual(first.trash, { state: "granted", roots: [rooted] });
	assert.deepEqual(readJson(join(value.home, "settings.json")).extensionSettings["pi-sandbox"], {
		mode: "workspace-write",
		extraWritableDirs: [drafts, rooted],
	});
	const second = prepare(value, { PIA_TRASH_ROOTS: rooted });
	assert.deepEqual(stateByFile(second), { models: "unchanged", settings: "unchanged", mcp: "unchanged" });

	const invalid = fixture("explicit-trash-invalid");
	const settingsPath = join(invalid.home, "settings.json");
	const original = '{"preserved":"sentinel"}\n';
	writeFileSync(settingsPath, original);
	const invalidResult = prepareAttempt(invalid, { PIA_TRASH_ROOTS: join(realpathSync(invalid.root), "missing-trash") });
	assert.notEqual(invalidResult.status, 0);
	assert.match(invalidResult.stderr, /PIA_TRASH_ROOTS entry .* is not an existing physical directory/);
	assert.equal(readFileSync(settingsPath, "utf8"), original);
	assert.equal(existsSync(join(invalid.home, "models.json")), false);
	assert.equal(existsSync(join(invalid.home, "mcp.json")), false);
	assert.equal(existsSync(invalid.backups), false);
});

test("existing plan directories are tightened to private mode", () => {
	const value = fixture("private-drafts");
	const planDir = join(value.home, "pi-plan-mode");
	const drafts = join(planDir, "drafts");
	mkdirSync(drafts, { recursive: true });
	chmodSync(planDir, 0o755);
	chmodSync(drafts, 0o755);
	prepare(value);
	assert.equal(statSync(planDir).mode & 0o777, 0o700);
	assert.equal(statSync(drafts).mode & 0o777, 0o700);
});

test("disabling Tavily removes only the home-owned tavily row", () => {
	const value = fixture("tavily-off");
	writeJson(join(value.home, "mcp.json"), {
		mcpServers: {
			tavily: { url: "https://mcp.tavily.com/mcp/" },
			unityMCP: { url: "http://localhost:18080/mcp" },
		},
		userSetting: "preserved",
	});
	const summary = prepare(value, { PIA_TAVILY: "off", TAVILY_API_KEY: "" });
	const mcp = readJson(join(value.home, "mcp.json"));
	assert.deepEqual(mcp, {
		mcpServers: { unityMCP: { url: "http://localhost:18080/mcp" } },
		userSetting: "preserved",
	});
	assert.equal(summary.tavily, "off");
});

test("state writes ignore pre-planted predictable temp symlinks and preserve external sentinels", { skip: process.platform === "win32" }, () => {
	const value = fixture("predictable-temp");
	const outside = join(value.root, "outside");
	mkdirSync(outside, { recursive: true });
	const sentinel = "external sentinel must remain untouched\n";
	for (const name of ["settings.json", "models.json", "mcp.json"]) {
		const target = join(outside, name);
		writeFileSync(target, sentinel);
		symlinkSync(target, join(value.home, `${name}.tmp-${process.pid}`));
	}
	const summary = prepare(value, { PIA_HOME_NAME: "pi-blender" });
	for (const name of ["settings.json", "models.json", "mcp.json"]) {
		assert.equal(readFileSync(join(outside, name), "utf8"), sentinel);
		const written = lstatSync(join(value.home, name));
		assert.equal(written.isFile(), true);
		assert.equal(written.isSymbolicLink(), false);
		assert.equal(written.mode & 0o777, 0o600);
	}
	assert.equal(stateByFile(summary).settings, "created");
	assert.equal(stateByFile(summary).models, "created");
	assert.equal(stateByFile(summary).mcp, "created");
});

test("symlinked state targets fail closed before reading, backing up or replacing external content", { skip: process.platform === "win32" }, () => {
	for (const name of ["settings.json", "models.json", "mcp.json"]) {
		const value = fixture(`state-link-${name.replace(".", "-")}`);
		const outside = join(value.root, "outside.txt");
		const sentinel = '{"preserved":"external-sentinel"}\n';
		writeFileSync(outside, sentinel);
		symlinkSync(outside, join(value.home, name));
		const result = prepareAttempt(value);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /regular file|state file/);
		assert.equal(readFileSync(outside, "utf8"), sentinel);
		assert.equal(lstatSync(join(value.home, name)).isSymbolicLink(), true);
		assert.equal(existsSync(value.backups), false);
	}
});

test("symlinked home, plan directory and backup label are rejected without touching external directories", { skip: process.platform === "win32" }, () => {
	const linkedHome = fixture("linked-home");
	const externalHome = join(linkedHome.root, "external-home");
	mkdirSync(externalHome, { mode: 0o755 });
	chmodSync(externalHome, 0o755);
	const homeLink = join(linkedHome.root, "home-link");
	symlinkSync(externalHome, homeLink, "dir");
	const homeResult = prepareAttempt({ ...linkedHome, home: homeLink });
	assert.notEqual(homeResult.status, 0);
	assert.deepEqual(readdirSync(externalHome), []);
	assert.equal(statSync(externalHome).mode & 0o777, 0o755);

	const linkedPlan = fixture("linked-plan");
	const externalPlan = join(linkedPlan.root, "external-plan");
	mkdirSync(externalPlan, { mode: 0o755 });
	chmodSync(externalPlan, 0o755);
	symlinkSync(externalPlan, join(linkedPlan.home, "pi-plan-mode"), "dir");
	const planResult = prepareAttempt(linkedPlan);
	assert.notEqual(planResult.status, 0);
	assert.deepEqual(readdirSync(externalPlan), []);
	assert.equal(statSync(externalPlan).mode & 0o777, 0o755);
	assert.equal(existsSync(join(linkedPlan.home, "settings.json")), false);

	const linkedBackup = fixture("linked-backup");
	const externalBackup = join(linkedBackup.root, "external-backup");
	mkdirSync(externalBackup, { mode: 0o700 });
	writeFileSync(join(linkedBackup.home, "settings.json"), "{ synthetic invalid json");
	for (const label of ["settings.json", "settings"]) {
		mkdirSync(linkedBackup.backups, { recursive: true });
		symlinkSync(externalBackup, join(linkedBackup.backups, label), "dir");
	}
	const backupResult = prepareAttempt(linkedBackup);
	assert.equal(backupResult.status, 0, backupResult.stderr);
	assert.deepEqual(readdirSync(externalBackup), []);
	assert.equal(JSON.parse(readFileSync(join(linkedBackup.home, "settings.json"), "utf8")).defaultModel, "synthetic-model");
});
