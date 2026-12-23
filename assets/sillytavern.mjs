/* SPDX-License-Identifier: MIT */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const STORE_VERSION = 1;
const MAX_INPUT_BYTES = 32 * 1024 * 1024;
const MAX_CONTENT_CHARS = 2_000_000;
const MAX_PROMPTS = 2000;
const MAX_GROUPS = 32;
const MAX_ENTRIES = 2000;

export class SillyTavernError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "SillyTavernError";
		this.code = code;
	}
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toText(value, limit = 20_000) {
	if (value === null || value === undefined) return "";
	const text = typeof value === "string" ? value : String(value);
	return text.length > limit ? text.slice(0, limit) : text;
}

function toNumber(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function toInteger(value) {
	const number = toNumber(value);
	return number === null ? null : Math.trunc(number);
}

function clampInteger(value, min, max) {
	const number = toInteger(value);
	if (number === null) return null;
	return Math.min(max, Math.max(min, number));
}

function clampNumber(value, min, max) {
	const number = toNumber(value);
	if (number === null) return null;
	return Math.min(max, Math.max(min, number));
}

function cleanIdentifier(value) {
	if (typeof value !== "string") return "";
	return value.trim().slice(0, 240);
}

function cleanName(value, fallback = "") {
	const text = toText(value, 240).trim();
	return text === "" ? fallback : text;
}

function fileStem(fileName) {
	const base = basename(toText(fileName, 400));
	return base.replace(/\.json$/i, "").trim();
}

function normalizePrompts(value) {
	const source = Array.isArray(value) ? value : [];
	const prompts = [];
	const used = new Set();
	for (let index = 0; index < source.length && prompts.length < MAX_PROMPTS; index += 1) {
		const item = isPlainObject(source[index]) ? source[index] : {};
		const base = cleanIdentifier(item.identifier) || cleanIdentifier(item.name) || `prompt-${index + 1}`;
		let identifier = base;
		let suffix = 2;
		while (used.has(identifier)) {
			identifier = `${base}#${suffix}`;
			suffix += 1;
			if (suffix > 1000) break;
		}
		if (used.has(identifier)) continue;
		used.add(identifier);
		const role = item.role === "user" || item.role === "assistant" || item.role === "system" ? item.role : "system";
		prompts.push({
			identifier,
			name: cleanName(item.name, identifier),
			role,
			content: toText(item.content, MAX_CONTENT_CHARS),
			marker: item.marker === true,
			systemPrompt: item.systemPrompt === true || item.system_prompt === true,
			injectionPosition: clampInteger(item.injectionPosition ?? item.injection_position, -1000, 1000) ?? 0,
			injectionDepth: clampInteger(item.injectionDepth ?? item.injection_depth, 0, 10_000) ?? 4,
			injectionOrder: clampInteger(item.injectionOrder ?? item.injection_order, 0, 1_000_000) ?? 100,
			enabled: item.enabled !== false,
		});
	}
	return prompts;
}

function normalizeOrderGroups(value, prompts) {
	const known = new Set(prompts.map((prompt) => prompt.identifier));
	const groups = [];
	const source = Array.isArray(value) ? value : [];
	for (const item of source.slice(0, MAX_GROUPS)) {
		if (!isPlainObject(item)) continue;
		const rawEntries = Array.isArray(item.entries) ? item.entries : Array.isArray(item.order) ? item.order : [];
		const entries = [];
		const seen = new Set();
		for (const entry of rawEntries.slice(0, MAX_ENTRIES)) {
			const identifier = typeof entry === "string" ? cleanIdentifier(entry) : cleanIdentifier(isPlainObject(entry) ? entry.identifier : "");
			if (identifier === "" || !known.has(identifier) || seen.has(identifier)) continue;
			seen.add(identifier);
			entries.push({
				identifier,
				enabled: typeof entry === "string" ? true : entry.enabled !== false,
			});
		}
		groups.push({
			characterId: clampInteger(item.characterId ?? item.character_id, -1, 2_147_483_647),
			entries,
		});
	}
	if (groups.length === 0 && prompts.length > 0) {
		groups.push({
			characterId: null,
			entries: prompts.map((prompt) => ({ identifier: prompt.identifier, enabled: prompt.enabled !== false })),
		});
	}
	return groups;
}

function normalizeParams(value) {
	const source = isPlainObject(value) ? value : {};
	return {
		temperature: clampNumber(source.temperature, 0, 2),
		maxTokens: clampInteger(source.maxTokens ?? source.openai_max_tokens, 1, 2_000_000),
		openaiMaxContext: clampInteger(source.openaiMaxContext ?? source.openai_max_context, 1, 100_000_000),
		topP: clampNumber(source.topP ?? source.top_p, 0, 1),
		topK: clampInteger(source.topK ?? source.top_k, 0, 1_000_000),
		topA: clampNumber(source.topA ?? source.top_a, 0, 1),
		minP: clampNumber(source.minP ?? source.min_p, 0, 1),
		frequencyPenalty: clampNumber(source.frequencyPenalty ?? source.frequency_penalty, -2, 2),
		presencePenalty: clampNumber(source.presencePenalty ?? source.presence_penalty, -2, 2),
		repetitionPenalty: clampNumber(source.repetitionPenalty ?? source.repetition_penalty, 0, 10),
		seed: clampInteger(source.seed, 0, 2_147_483_647),
	};
}

function normalizeApply(value, params) {
	const source = isPlainObject(value) ? value : {};
	return {
		temperature: source.temperature === true || (source.temperature === undefined && params.temperature !== null),
		maxTokens: source.maxTokens === true || (source.maxTokens === undefined && params.maxTokens !== null),
	};
}

function normalizeMacros(value) {
	const source = isPlainObject(value) ? value : {};
	return {
		user: toText(source.user, 100).trim(),
		char: toText(source.char, 100).trim(),
	};
}

function parsePresetDocument(raw, fileName) {
	if (!isPlainObject(raw)) throw new SillyTavernError("invalid_preset", "The preset is not a JSON object.");
	const spec = typeof raw.spec === "string" ? raw.spec.toLowerCase() : "";
	const looksLikeWorldbook = isPlainObject(raw.entries) && !Array.isArray(raw.prompts) && !Array.isArray(raw.prompt_order);
	const looksLikeChat = !Array.isArray(raw.prompts) && !Array.isArray(raw.prompt_order) && (Array.isArray(raw.chat) || Array.isArray(raw.messages));
	if (spec.startsWith("chara_card") || looksLikeWorldbook || looksLikeChat) {
		throw new SillyTavernError("not_ai_preset", "Only a SillyTavern AI Response Configuration preset is supported; cards, worldbooks and chats are not imported.");
	}
	const hasPrompts = Array.isArray(raw.prompts);
	const hasOrder = Array.isArray(raw.prompt_order);
	if (!hasPrompts && !hasOrder) {
		throw new SillyTavernError("not_ai_preset", "The JSON is not a SillyTavern AI Response Configuration preset: prompts or prompt_order is required.");
	}
	if ((!hasPrompts || raw.prompts.length === 0) && (!hasOrder || raw.prompt_order.length === 0)) {
		throw new SillyTavernError("empty_preset", "The preset contains no prompts.");
	}
	return raw;
}

export function normalizeSillyTavernPreset(raw, fileName = "", { now = Date.now } = {}) {
	const document = parsePresetDocument(raw, fileName);
	const prompts = normalizePrompts(document.prompts);
	if (prompts.length === 0) throw new SillyTavernError("empty_preset", "The preset contains no eligible prompts.");
	const orderGroups = normalizeOrderGroups(document.prompt_order, prompts);
	const params = normalizeParams(document);
	const name = cleanName(document.preset_name ?? document.name, fileStem(fileName) || "Imported preset");
	const importedAt = toInteger(now()) ?? Date.now();
	return {
		id: randomUUID(),
		name,
		sourceFileName: basename(toText(fileName, 400)),
		importedAt,
		updatedAt: importedAt,
		selectedOrderIndex: 0,
		params,
		apply: normalizeApply(undefined, params),
		macros: { user: "", char: "" },
		prompts,
		orderGroups,
		archived: false,
	};
}

function normalizeStoredPreset(input, index = 0) {
	if (!isPlainObject(input)) return null;
	const prompts = normalizePrompts(input.prompts);
	if (prompts.length === 0) return null;
	const orderGroups = normalizeOrderGroups(input.orderGroups ?? input.prompt_order, prompts);
	const params = normalizeParams(input.params ?? input);
	const selectedOrderIndex = orderGroups.length === 0 ? 0 : Math.min(orderGroups.length - 1, Math.max(0, toInteger(input.selectedOrderIndex ?? 0) ?? 0));
	const id = cleanIdentifier(input.id) || randomUUID();
	const importedAt = toInteger(input.importedAt) ?? Date.now();
	const updatedAt = toInteger(input.updatedAt) ?? importedAt;
	return {
		id,
		name: cleanName(input.name, `Preset ${index + 1}`),
		sourceFileName: toText(input.sourceFileName, 400),
		importedAt,
		updatedAt,
		selectedOrderIndex,
		params,
		apply: normalizeApply(input.apply, params),
		macros: normalizeMacros(input.macros),
		prompts,
		orderGroups,
		archived: input.archived === true,
	};
}

function emptyState() {
	return { version: STORE_VERSION, enabled: true, activeId: null, presets: [], source: null };
}

function normalizeState(parsed) {
	if (!isPlainObject(parsed)) return emptyState();
	const presets = [];
	const used = new Set();
	for (const item of Array.isArray(parsed.presets) ? parsed.presets : []) {
		const preset = normalizeStoredPreset(item, presets.length);
		if (preset === null || used.has(preset.id)) continue;
		used.add(preset.id);
		presets.push(preset);
	}
	let activeId = typeof parsed.activeId === "string" ? parsed.activeId : null;
	if (!presets.some((preset) => preset.id === activeId && !preset.archived)) activeId = null;
	const source = isPlainObject(parsed.source) && typeof parsed.source.path === "string" && typeof parsed.source.sha256 === "string" ? { path: parsed.source.path, sha256: parsed.source.sha256 } : null;
	return { version: STORE_VERSION, enabled: parsed.enabled !== false, activeId, presets, source };
}

function readStateFile(statePath) {
	if (!statePath) return emptyState();
	try {
		return normalizeState(JSON.parse(readFileSync(statePath, "utf8")));
	} catch {
		return emptyState();
	}
}

export function resolveSillyTavernStatePath({ env = process.env } = {}) {
	const explicit = env.PIA_SILLYTAVERN_STATE?.trim();
	if (explicit) return explicit;
	const agentDir = env.PIA_AGENT_DIR?.trim() || env.PI_CODING_AGENT_DIR?.trim();
	if (agentDir) return join(agentDir, "app-integrations", "sillytavern.json");
	return join(env.HOME?.trim() || homedir(), ".pi", "agent", "app-integrations", "sillytavern.json");
}

export function loadActiveSillyTavernPreset(statePath) {
	const state = readStateFile(statePath);
	if (!state.enabled || state.activeId === null) return null;
	const preset = state.presets.find((entry) => entry.id === state.activeId);
	return preset && !preset.archived ? preset : null;
}

function expandMacros(input, variables, macros, depth = 0) {
	if (depth > 4) return input;
	let text = String(input ?? "");
	for (let pass = 0; pass < 3; pass += 1) {
		let changed = false;
		const next = text.replace(/\{\{([\s\S]*?)\}\}/g, (whole, body) => {
			const inner = String(body).trim();
			if (inner === "") return whole;
			if (inner.startsWith("//")) {
				changed = true;
				return "";
			}
			const parts = inner.split("::");
			const command = parts[0].trim().toLowerCase();
			if (command === "trim") {
				changed = true;
				return "";
			}
			if (command === "setvar" && parts.length >= 3) {
				changed = true;
				variables.set(parts[1].trim(), parts.slice(2).join("::"));
				return "";
			}
			if (command === "getvar" && parts.length >= 2) {
				changed = true;
				return expandMacros(variables.get(parts[1].trim()) ?? "", variables, macros, depth + 1);
			}
			if (command === "addvar" && parts.length >= 3) {
				changed = true;
				const key = parts[1].trim();
				variables.set(key, (variables.get(key) ?? "") + parts.slice(2).join("::"));
				return "";
			}
			if (command === "incvar" && parts.length >= 2) {
				changed = true;
				const key = parts[1].trim();
				const current = Number(variables.get(key) ?? 0);
				variables.set(key, String(Number.isFinite(current) ? current + 1 : 1));
				return "";
			}
			if (command === "user" && macros.user !== "") {
				changed = true;
				return macros.user;
			}
			if (command === "char" && macros.char !== "") {
				changed = true;
				return macros.char;
			}
			return whole;
		});
		if (!changed || next === text) return next;
		text = next;
	}
	return text;
}

function selectedGroup(preset) {
	if (preset.orderGroups.length === 0) return null;
	const index = Math.min(preset.orderGroups.length - 1, Math.max(0, preset.selectedOrderIndex));
	return preset.orderGroups[index];
}

export function countEffectiveSillyTavernPrompts(preset) {
	const group = selectedGroup(preset);
	if (group === null) return 0;
	const byIdentifier = new Map(preset.prompts.map((prompt) => [prompt.identifier, prompt]));
	return group.entries.filter((entry) => {
		if (entry.enabled === false) return false;
		const prompt = byIdentifier.get(entry.identifier);
		return prompt !== undefined && !prompt.marker && prompt.content.trim() !== "";
	}).length;
}

export function buildPresetPrompt(preset) {
	const group = selectedGroup(preset);
	if (group === null) return "";
	const byIdentifier = new Map(preset.prompts.map((prompt) => [prompt.identifier, prompt]));
	const variables = new Map();
	const blocks = [];
	const seen = new Set();
	for (const entry of group.entries) {
		if (entry.enabled === false || seen.has(entry.identifier)) continue;
		seen.add(entry.identifier);
		const prompt = byIdentifier.get(entry.identifier);
		if (prompt === undefined || prompt.marker) continue;
		if (prompt.content.trim() === "") continue;
		const content = expandMacros(prompt.content, variables, preset.macros).trim();
		if (content === "") continue;
		blocks.push(`## ${prompt.name || prompt.identifier}\n\n${content}`);
	}
	if (blocks.length === 0) return "";
	return [
		`# SillyTavern AI preset: ${preset.name}`,
		"The following is user-authored guidance imported from a SillyTavern AI preset. Apply it consistently to this conversation.",
		...blocks,
	].join("\n\n");
}

function outputLimitKey(payload, model) {
	for (const key of ["max_output_tokens", "max_completion_tokens", "max_tokens", "maxTokens"]) {
		if (Object.prototype.hasOwnProperty.call(payload, key)) return key;
	}
	const api = typeof model?.api === "string" ? model.api : "";
	if (api === "openai-responses" || api === "azure-openai-responses") return "max_output_tokens";
	if (api === "openai-codex-responses") return "max_output_tokens";
	if (api === "openai-completions") return "max_completion_tokens";
	if (api === "mistral-conversations") return "maxTokens";
	return "max_tokens";
}

export function applyPresetToProviderPayload(payload, preset, model = {}) {
	if (!isPlainObject(payload) || !isPlainObject(preset)) return payload;
	const applyTemperature = preset.apply?.temperature === true && typeof preset.params?.temperature === "number";
	const applyMaxTokens = preset.apply?.maxTokens === true && typeof preset.params?.maxTokens === "number";
	if (!applyTemperature && !applyMaxTokens) return payload;
	const next = { ...payload };
	const api = typeof model?.api === "string" ? model.api : "";
	const nestedKey = api === "bedrock-converse-stream" ? "inferenceConfig"
		: api === "google-generative-ai" || api === "google-vertex" ? "config"
			: api === "pi-messages" ? "options"
				: null;
	if (nestedKey !== null) {
		const container = { ...(isPlainObject(payload[nestedKey]) ? payload[nestedKey] : {}) };
		if (applyTemperature) container.temperature = preset.params.temperature;
		if (applyMaxTokens) container[api === "google-generative-ai" || api === "google-vertex" ? "maxOutputTokens" : "maxTokens"] = preset.params.maxTokens;
		next[nestedKey] = container;
		return next;
	}
	if (applyTemperature) next.temperature = preset.params.temperature;
	if (applyMaxTokens) next[outputLimitKey(payload, model)] = preset.params.maxTokens;
	return next;
}

function summarizePreset(preset) {
	return {
		id: preset.id,
		name: preset.name,
		sourceFileName: preset.sourceFileName,
		effectivePromptCount: countEffectiveSillyTavernPrompts(preset),
		temperature: preset.params.temperature,
		maxTokens: preset.params.maxTokens,
	};
}

function persistState(statePath, state) {
	const directory = dirname(statePath);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const temporary = `${statePath}.${randomUUID()}.tmp`;
	let descriptor;
	try {
		descriptor = openSync(temporary, "wx", 0o600);
		writeFileSync(descriptor, `${JSON.stringify(state, null, 2)}\n`, "utf8");
		fsyncSync(descriptor);
		closeSync(descriptor);
		descriptor = undefined;
		renameSync(temporary, statePath);
	} catch (error) {
		if (descriptor !== undefined) closeSync(descriptor);
		if (existsSync(temporary)) unlinkSync(temporary);
		throw error;
	}
}

export function importSillyTavernFile({ filePath, statePath, force = false, now = Date.now }) {
	if (typeof filePath !== "string" || filePath.trim() === "") throw new SillyTavernError("invalid_path", "A preset JSON file path is required.");
	if (typeof statePath !== "string" || statePath.trim() === "") throw new SillyTavernError("invalid_state_path", "A SillyTavern state path is required.");
	let bytes;
	try {
		const info = statSync(filePath);
		if (!info.isFile()) throw new Error("not a regular file");
		if (info.size > MAX_INPUT_BYTES) throw new SillyTavernError("preset_too_large", "The preset file exceeds the 32 MiB import limit.");
		bytes = readFileSync(filePath);
	} catch (error) {
		if (error instanceof SillyTavernError) throw error;
		throw new SillyTavernError("unreadable_preset", "The preset file could not be read.");
	}
	let parsed;
	try {
		parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, ""));
	} catch {
		throw new SillyTavernError("invalid_json", "The preset file is invalid JSON.");
	}
	const fileName = basename(filePath);
	const preset = normalizeSillyTavernPreset(parsed, fileName, { now });
	const digest = createHash("sha256").update(bytes).digest("hex");
	const existing = readStateFile(statePath);
	const active = existing.enabled ? existing.presets.find((entry) => entry.id === existing.activeId && !entry.archived) : null;
	if (!force && active && existing.source?.path === filePath && existing.source?.sha256 === digest) {
		return { status: "unchanged", preset: summarizePreset(active), state: existing };
	}
	const state = {
		version: STORE_VERSION,
		enabled: true,
		activeId: preset.id,
		presets: [preset],
		source: { path: filePath, sha256: digest },
	};
	persistState(statePath, state);
	return { status: "imported", preset: summarizePreset(preset), state };
}

export function runSillyTavernCli(argv = process.argv.slice(2), { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
	const [command, filePath, ...flags] = argv;
	if (command !== "import" || !filePath) {
		stderr.write("Usage: node assets/sillytavern.mjs import <preset.json> [--force]\n");
		return 2;
	}
	try {
		const result = importSillyTavernFile({
			filePath,
			statePath: resolveSillyTavernStatePath({ env }),
			force: flags.includes("--force"),
		});
		const preset = result.preset;
		stdout.write(
			`${result.status}: ${preset.name} (${preset.effectivePromptCount} prompts, temperature ${preset.temperature ?? "unset"}, max tokens ${preset.maxTokens ?? "unset"})\n`,
		);
		return 0;
	} catch (error) {
		stderr.write(`SillyTavern: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = runSillyTavernCli();
}
