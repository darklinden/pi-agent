#!/usr/bin/env node
/**
 * prepare-home — write the three pi configuration files a pi-agent launch needs.
 *
 * Why a separate script instead of heredocs in bin/pi-agent: the launcher must
 * decide *whether* each file changed before touching it (an unchanged file keeps
 * its mtime; a file that does change is rewritten in canonical form), and it
 * must back up what it replaces. That is JSON round-tripping and file juggling —
 * the wrong thing to hand-roll in zsh.
 *
 * Ownership, by file:
 *   models.json    launcher-owned. Regenerated whole on every launch: it holds
 *                  exactly one provider derived from .env, so a merge would only
 *                  create states the .env cannot explain. Old file is backed up.
 *   settings.json  shared. Read-modify-write of three keys only (defaultProvider,
 *                  defaultModel, defaultProjectTrust); every other preference a
 *                  user set through /settings survives.
 *   mcp.json       shared. Read-modify-write of the single `tavily` server entry
 *                  this launcher owns; other servers survive untouched.
 *   trust.json     never written. Project trust is pi's and the user's state
 *                  (`/trust` lives there), so the launcher only sets the default.
 *
 * Input: environment variables (PIA_AGENT_DIR and friends; see bin/pi-agent).
 * Output: one JSON line on stdout summarising what changed; exit 1 on a hard
 * failure (a directory that cannot be created), 0 otherwise.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const PROVIDER_ID = "pi-agent";
const TAVILY_SERVER = "tavily";
const FILE_MODE = 0o600;

const env = process.env;
const agentDir = env.PIA_AGENT_DIR;
if (!agentDir) {
	console.error("prepare-home: PIA_AGENT_DIR is not set");
	process.exit(1);
}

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

/** Suffix a timestamp without a locale-dependent format. */
function stamp() {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

/**
 * Read a JSON file, or undefined when it is absent.
 * Only a JSON object counts as a file this script can merge into: an array or a
 * scalar would be spread into nonsense, so it is treated like a corrupt file
 * (backed up, then replaced). A file that does not parse is handled the same way
 * — the launch continues rather than refusing to boot on a file it owns.
 * Results are cached per path: the mcp/settings sections read a file once to
 * merge into it and again to compare, and a corrupt file must be reported and
 * backed up once, not twice.
 */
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
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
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

/** Copy a file to <backupRoot>/<label>/ before it is replaced. Best effort. */
function backup(path, label) {
	if (!backupRoot) return undefined;
	const dir = join(backupRoot, label);
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const target = join(dir, `${stamp()}-${path.split("/").pop()}`);
		writeFileSync(target, readFileSync(path), { mode: FILE_MODE });
		return target;
	} catch (error) {
		// A missing backup must not stop the launch, but it must be visible: the
		// file it protects is about to be overwritten.
		console.error(`prepare-home: WARNING — could not back up ${path}: ${error.message}`);
		return undefined;
	}
}

/** Write through a sibling temp file, so a reader never sees a partial file. */
function writeAtomic(path, text) {
	const tmp = `${path}.tmp-${process.pid}`;
	writeFileSync(tmp, text, { mode: FILE_MODE });
	renameSync(tmp, path);
}

/** Deep structural comparison; key order is irrelevant, values are not. */
function sameJson(a, b) {
	return isDeepStrictEqual(a, b);
}

/**
 * Persist a JSON file only when its content changed.
 * `owned` files are rewritten in canonical form; shared files keep the user's
 * formatting and are left alone when the structure already matches.
 */
function persist(path, next, label, owned) {
	const current = readJson(path, label);
	if (current !== undefined && sameJson(current, next)) {
		return { file: label, state: "unchanged" };
	}
	const saved = current === undefined ? undefined : backup(path, label);
	writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
	return { file: label, state: current === undefined ? "created" : "updated", backup: saved, owned };
}

try {
	mkdirSync(agentDir, { recursive: true, mode: 0o700 });
} catch (error) {
	console.error(`prepare-home: cannot create ${agentDir}: ${error.message}`);
	process.exit(1);
}

// ── models.json ────────────────────────────────────────────────────────────
// One provider, one model, both derived from .env. `apiKey` holds the variable
// NAME: pi resolves $NAME at request time, so no secret is ever written here.
// `input` is overridable because a text-only upstream rejects image blocks.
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

// ── settings.json ──────────────────────────────────────────────────────────
// Only the three keys this launcher pins. Everything else (theme, keybindings
// choices, notices, ...) is the user's and survives.
const settingsPath = join(agentDir, "settings.json");
const settings = readJson(settingsPath, "settings.json") ?? {};
const settingsNext = {
	...settings,
	defaultProvider: PROVIDER_ID,
	defaultModel: modelId,
	defaultProjectTrust: projectTrust,
};

// ── mcp.json ───────────────────────────────────────────────────────────────
// The tavily row is the one entry this launcher owns. The key rides in an
// `Authorization` header, not the URL: pi resolves ${VAR} in `headers` (and
// `env`) but hands `url` to the transport verbatim, so a key in the query string
// would be written literally to disk. Tavily's hosted server accepts the bearer
// form, and an Authorization header also stops pi from treating the server as
// OAuth-protected.
const mcpPath = join(agentDir, "mcp.json");
const mcpCurrent = readJson(mcpPath, "mcp.json") ?? {};
const mcpNext = { ...mcpCurrent, mcpServers: { ...(mcpCurrent.mcpServers ?? {}) } };
const tavilyOn = tavilyMode !== "off" && tavilyKey !== "";
if (tavilyOn) {
	mcpNext.mcpServers[TAVILY_SERVER] = {
		url: "https://mcp.tavily.com/mcp/",
		headers: { Authorization: "Bearer ${TAVILY_API_KEY}" },
		description: "Tavily search (key interpolated from TAVILY_API_KEY)",
	};
} else {
	delete mcpNext.mcpServers[TAVILY_SERVER];
}
// An empty server map is not a state worth persisting: once the row this
// launcher owns is the last one and it is removed, drop the map too.
if (Object.keys(mcpNext.mcpServers).length === 0) {
	delete mcpNext.mcpServers;
}

const results = [
	persist(join(agentDir, "models.json"), models, "models", true),
	persist(settingsPath, settingsNext, "settings", false),
	persist(mcpPath, mcpNext, "mcp", false),
];

console.log(
	JSON.stringify({
		agentDir,
		provider: `${PROVIDER_ID}/${modelId}`,
		tavily: tavilyOn ? "on" : "off",
		projectTrust,
		files: results,
	}),
);
