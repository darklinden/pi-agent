import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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

function prepare(fixtureValue, extra = {}) {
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
	const result = spawnSync(process.execPath, [join(projectRoot, "assets/prepare-home.mjs")], {
		cwd: fixtureValue.root,
		encoding: "utf8",
		env,
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return JSON.parse(result.stdout);
}

function stateByFile(summary) {
	return Object.fromEntries(summary.files.map((entry) => [entry.file, entry.state]));
}

test("fresh default home gets drafts root, workspace-write sandbox settings and its native MCP row", () => {
	const value = fixture("fresh");
	const summary = prepare(value, { PIA_AUTH_TOKEN: "synthetic-route-secret", PIA_THINKING_CYCLE_KEY: "alt+t" });
	const drafts = join(value.home, "pi-plan-mode/drafts");
	const settings = readJson(join(value.home, "settings.json"));
	const mcp = readJson(join(value.home, "mcp.json"));
	const modelsText = readFileSync(join(value.home, "models.json"), "utf8");
	assert.equal(statSync(drafts).isDirectory(), true);
	assert.deepEqual(settings.extensionSettings, {
		"pi-sandbox": {
			mode: "workspace-write",
			extraWritableDirs: [drafts],
		},
	});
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
	const first = prepare(value);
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
	const second = prepare(value);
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
