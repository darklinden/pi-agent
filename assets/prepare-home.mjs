#!/usr/bin/env node

import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const PROVIDER_ID = "pi-agent";
const TAVILY_SERVER = "tavily";
const FILE_MODE = 0o600;
const SANDBOX_MODES = new Set(["workspace-write", "read-only", "danger-full-access"]);
const MCP_OWNERS = new Map([[TAVILY_SERVER, null]]);

const env = process.env;
if (!env.PIA_AGENT_DIR) {
	console.error("prepare-home: PIA_AGENT_DIR is not set");
	process.exit(1);
}

const agentDir = resolve(env.PIA_AGENT_DIR);
const homeName = env.PIA_HOME_NAME || "pi-agent";
const baseUrl = env.PIA_BASE_URL;
const protocol = env.PIA_PROTOCOL || "anthropic-messages";
const modelId = env.PIA_MODEL;
const contextWindow = Number(env.PIA_CONTEXT_WINDOW || 1048576);
const maxTokens = env.PIA_MAX_TOKENS ? Number(env.PIA_MAX_TOKENS) : undefined;
const projectTrust = env.PIA_PROJECT_TRUST || "never";
const tavilyMode = env.PIA_TAVILY || "on";
const tavilyKey = env.TAVILY_API_KEY || "";
const backupRoot = env.PIA_BACKUP_DIR || "";

for (const [name, value] of [
	["PIA_BASE_URL", baseUrl],
	["PIA_MODEL", modelId],
]) {
	if (!value) {
		console.error(`prepare-home: ${name} is not set`);
		process.exit(1);
	}
}

function stamp() {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function backup(path, label) {
	if (!backupRoot) return undefined;
	const dir = join(backupRoot, label);
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const target = join(dir, `${stamp()}-${basename(path)}`);
		writeFileSync(target, readFileSync(path), { mode: FILE_MODE });
		return target;
	} catch (error) {
		console.error(`prepare-home: WARNING - could not back up ${path}: ${error.message}`);
		return undefined;
	}
}

const jsonCache = new Map();
function readJson(path, label) {
	if (jsonCache.has(path)) return jsonCache.get(path);
	let raw;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		jsonCache.set(path, undefined);
		return undefined;
	}
	if (raw.trim() === "") {
		jsonCache.set(path, undefined);
		return undefined;
	}
	try {
		const parsed = JSON.parse(raw);
		if (!isPlainObject(parsed)) {
			console.error(`prepare-home: ${label} is not a JSON object; rewriting it`);
			backup(path, label);
			jsonCache.set(path, undefined);
			return undefined;
		}
		jsonCache.set(path, parsed);
		return parsed;
	} catch (error) {
		console.error(`prepare-home: ${label} is not valid JSON (${error.message}); rewriting it`);
		backup(path, label);
		jsonCache.set(path, undefined);
		return undefined;
	}
}

function writeAtomic(path, text) {
	const temporary = `${path}.tmp-${process.pid}`;
	writeFileSync(temporary, text, { mode: FILE_MODE });
	renameSync(temporary, path);
}

function persist(path, next, label, owned) {
	const current = readJson(path, label);
	if (current !== undefined && isDeepStrictEqual(current, next)) {
		return { file: label, state: "unchanged" };
	}
	const saved = current === undefined ? undefined : backup(path, label);
	writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
	return {
		file: label,
		state: current === undefined ? "created" : "updated",
		...(saved ? { backup: saved } : {}),
		owned,
	};
}

function ensurePrivateDirectory(path) {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const stat = lstatSync(path);
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${path} is not a real directory`);
	chmodSync(path, 0o700);
}

const planDir = join(agentDir, "pi-plan-mode");
const draftsDir = join(planDir, "drafts");
try {
	mkdirSync(agentDir, { recursive: true, mode: 0o700 });
	ensurePrivateDirectory(planDir);
	ensurePrivateDirectory(draftsDir);
} catch (error) {
	console.error(`prepare-home: cannot create the home and plan drafts directory under ${agentDir}: ${error.message}`);
	process.exit(1);
}

const inputKinds = (env.PIA_INPUT || "text,image")
	.split(",")
	.map((kind) => kind.trim())
	.filter((kind) => kind === "text" || kind === "image");
const model = {
	id: modelId,
	name: modelId,
	input: inputKinds.length > 0 ? inputKinds : ["text"],
	contextWindow,
	...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
};
const models = {
	$schema: "https://pi.dev/schemas/models.schema.json",
	providers: {
		[PROVIDER_ID]: {
			name: "pi-agent gateway",
			baseUrl,
			api: protocol,
			apiKey: "$PIA_AUTH_TOKEN",
			models: [model],
		},
	},
};

const settingsPath = join(agentDir, "settings.json");
const settings = readJson(settingsPath, "settings.json") ?? {};
const extensionSettings = isPlainObject(settings.extensionSettings) ? settings.extensionSettings : {};
const sandbox = isPlainObject(extensionSettings["pi-sandbox"]) ? extensionSettings["pi-sandbox"] : {};
const sandboxMode = SANDBOX_MODES.has(sandbox.mode) ? sandbox.mode : "workspace-write";
const sandboxNext = {
	...sandbox,
	mode: sandboxMode,
	extraWritableDirs: [draftsDir],
};
const settingsNext = {
	...settings,
	defaultProvider: PROVIDER_ID,
	defaultModel: modelId,
	defaultProjectTrust: projectTrust,
	extensionSettings: {
		...extensionSettings,
		"pi-sandbox": sandboxNext,
	},
};

const tavilyOwners = MCP_OWNERS.get(TAVILY_SERVER);
const ownsTavily = tavilyOwners === null || Boolean(tavilyOwners?.has(homeName));
let tavilyState = "off";
let mcpResult;
if (ownsTavily) {
	const mcpPath = join(agentDir, "mcp.json");
	const mcpExists = existsSync(mcpPath);
	const mcpCurrent = readJson(mcpPath, "mcp.json") ?? {};
	const servers = isPlainObject(mcpCurrent.mcpServers) ? { ...mcpCurrent.mcpServers } : {};
	const tavilyOn = tavilyMode !== "off" && tavilyKey !== "";
	if (tavilyOn) {
		servers[TAVILY_SERVER] = {
			url: "https://mcp.tavily.com/mcp/",
			headers: { Authorization: "Bearer ${TAVILY_API_KEY}" },
			description: "Tavily search (key interpolated from TAVILY_API_KEY)",
		};
		tavilyState = "on";
	} else {
		delete servers[TAVILY_SERVER];
	}
	const mcpNext = { ...mcpCurrent };
	if (Object.keys(servers).length === 0) delete mcpNext.mcpServers;
	else mcpNext.mcpServers = servers;
	mcpResult = !mcpExists && !tavilyOn ? { file: "mcp", state: "untouched" } : persist(mcpPath, mcpNext, "mcp", false);
} else {
	mcpResult = { file: "mcp", state: "untouched" };
}

const results = [
	persist(join(agentDir, "models.json"), models, "models", true),
	persist(settingsPath, settingsNext, "settings", false),
	mcpResult,
];

console.log(
	JSON.stringify({
		agentDir,
		home: homeName,
		provider: `${PROVIDER_ID}/${modelId}`,
		tavily: tavilyState,
		projectTrust,
		files: results,
	}),
);
