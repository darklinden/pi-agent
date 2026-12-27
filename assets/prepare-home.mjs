#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants as fsConstants,
	existsSync,
	fstatSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { resolveTrashRoots } from "./trash-roots.mjs";

const PROVIDER_ID = "pi-agent";
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TAVILY_SERVER = "tavily";
const UNITY_SERVER = "unityMCP";
const PHOTOCRAFT_SERVER = "photocraft";
const UNITY_URL = "http://localhost:18080/mcp";
const FILE_MODE = 0o600;
const SANDBOX_MODES = new Set(["workspace-write", "read-only", "danger-full-access"]);
const MCP_OWNERS = new Map([
	[TAVILY_SERVER, null],
	[UNITY_SERVER, new Set(["pi-unity"])],
	[PHOTOCRAFT_SERVER, new Set(["pi-photocraft"])],
]);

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

const ownsMcpRow = (server) => {
	const owners = MCP_OWNERS.get(server);
	return owners === null || Boolean(owners?.has(homeName));
};

let photocraftRow;
if (ownsMcpRow(PHOTOCRAFT_SERVER)) {
	const command = env.PHOTOCRAFT_CLI ? env.PHOTOCRAFT_CLI : join(PROJECT_ROOT, "bin", "photocraft-cli");
	const root = (env.DSP_MCP_ROOT ? env.DSP_MCP_ROOT : process.cwd()).replace(/\/+$/, "") || "/";
	if (!isAbsolute(root) || !existsSync(root) || !statSync(root).isDirectory()) {
		console.error(`prepare-home: photocraft automation root is not an absolute directory: ${root}`);
		process.exit(1);
	}
	if (!isAbsolute(command)) {
		console.error(`prepare-home: PHOTOCRAFT_CLI must be an absolute path (got: ${command}).`);
		process.exit(1);
	}
	photocraftRow = {
		command,
		args: ["mcp", "--automation-read-root", root, "--automation-write-root", root],
	};
}

function stamp() {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function realDirectory(path, mode) {
	const absolute = resolve(path);
	const root = parse(absolute).root;
	let current = root;
	for (const part of absolute.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
		current = join(current, part);
		let info;
		try {
			info = lstatSync(current);
		} catch (error) {
			if (error?.code !== "ENOENT") throw error;
			mkdirSync(current, { mode });
			info = lstatSync(current);
		}
		if (info.isSymbolicLink() || !info.isDirectory()) {
			throw new Error(`${current} is not a real directory`);
		}
	}
	chmodSync(absolute, mode);
	return absolute;
}

function readRegularFile(path) {
	let info;
	try {
		info = lstatSync(path);
	} catch (error) {
		if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
		throw error;
	}
	if (info.isSymbolicLink() || !info.isFile()) {
		throw new Error(`${path} must be a regular file, not a symlink or special file`);
	}
	let descriptor;
	try {
		descriptor = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
		if (!fstatSync(descriptor).isFile()) {
			throw new Error(`${path} must be a regular file`);
		}
		return readFileSync(descriptor, "utf8");
	} catch (error) {
		if (error?.code === "ELOOP") throw new Error(`${path} must not be a symbolic link`);
		if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
		throw error;
	} finally {
		if (descriptor !== undefined) closeSync(descriptor);
	}
}

function backup(path, label, bytes) {
	if (!backupRoot) return undefined;
	const dir = join(backupRoot, label);
	try {
		realDirectory(dir, 0o700);
		const target = join(dir, `${stamp()}-${basename(path)}`);
		writeFileSync(target, bytes ?? readRegularFile(path) ?? "", { mode: FILE_MODE, flag: "wx" });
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
		raw = readRegularFile(path);
	} catch {
		console.error(`prepare-home: refusing unsafe state file ${path}`);
		jsonCache.set(path, undefined);
		throw new Error(`prepare-home: state file ${path} must be a regular file`);
	}
	if (raw === undefined) {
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
			backup(path, label, raw);
			jsonCache.set(path, undefined);
			return undefined;
		}
		jsonCache.set(path, parsed);
		return parsed;
	} catch (error) {
		console.error(`prepare-home: ${label} is not valid JSON (${error.message}); rewriting it`);
		backup(path, label, raw);
		jsonCache.set(path, undefined);
		return undefined;
	}
}

function writeAtomic(path, text) {
	const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
	const descriptor = openSync(
		temporary,
		fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0),
		FILE_MODE,
	);
	try {
		writeFileSync(descriptor, text, "utf8");
		fsyncSync(descriptor);
	} finally {
		closeSync(descriptor);
	}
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
	realDirectory(path, 0o700);
}

const planDir = join(agentDir, "pi-plan-mode");
const draftsDir = join(planDir, "drafts");
try {
	ensurePrivateDirectory(agentDir);
	ensurePrivateDirectory(planDir);
	ensurePrivateDirectory(draftsDir);
} catch (error) {
	console.error(`prepare-home: cannot create the home and plan drafts directory under ${agentDir}: ${error.message}`);
	process.exit(1);
}

const trashOff = typeof env.PIA_TRASH === "string" && env.PIA_TRASH.trim().toLowerCase() === "off";
let trash;
try {
	trash = resolveTrashRoots({
		platform: process.platform,
		env,
		homedir,
		cwd: process.cwd(),
		agentDir,
		uid: typeof process.getuid === "function" ? process.getuid() : undefined,
		directory: (path) => {
			try {
				const physical = (realpathSync.native ?? realpathSync)(path);
				return statSync(physical).isDirectory() ? physical : undefined;
			} catch {
				return undefined;
			}
		},
		stat: (path) => statSync(path),
		lstat: (path) => lstatSync(path),
		mkdir: (path, options) => mkdirSync(path, options),
		chmod: (path, mode) => chmodSync(path, mode),
	});
} catch (error) {
	console.error(`prepare-home: ${error.message}`);
	process.exit(1);
}
for (const warning of trash.warnings) {
	console.error(`prepare-home: WARNING - ${warning}`);
}
const trashState = trashOff ? "off" : trash.roots.length > 0 ? "granted" : "unavailable";
const extraWritableDirs = [...new Set([draftsDir, ...trash.roots])];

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
	extraWritableDirs,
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

let tavilyState = "off";
let unityState = "off";
let photocraftState = "off";
let mcpResult;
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
if (ownsMcpRow(UNITY_SERVER)) {
	servers[UNITY_SERVER] = { url: UNITY_URL };
	unityState = "on";
}
if (photocraftRow) {
	servers[PHOTOCRAFT_SERVER] = photocraftRow;
	photocraftState = "on";
}
const mcpNext = { ...mcpCurrent };
if (Object.keys(servers).length === 0) delete mcpNext.mcpServers;
else mcpNext.mcpServers = servers;
mcpResult =
	!mcpExists && Object.keys(servers).length === 0
		? { file: "mcp", state: "untouched" }
		: persist(mcpPath, mcpNext, "mcp", false);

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
		mcpRows: { tavily: tavilyState, unityMCP: unityState, photocraft: photocraftState },
		trash: { state: trashState, roots: trash.roots },
		projectTrust,
		files: results,
	}),
);
