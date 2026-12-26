import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	open,
	readFile,
	rename,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STORE_VERSION = 1;
const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const MAX_CONTENT_CHARS = 2_000_000;
const MAX_PROMPTS = 2000;
const MAX_GROUPS = 32;
const MAX_ENTRIES = 2000;
const MAX_MACRO_PASSES = 3;
const MAX_MACRO_DEPTH = 4;
const MAX_MACRO_OPERATIONS = 100_000;
const MAX_MACRO_OUTPUT_CHARS = 8_000_000;
const MAX_MACRO_VARIABLES = 1024;
const MAX_MACRO_VARIABLE_CHARS = 4_000_000;
const MAX_MACRO_KEY_CHARS = 256;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/;
const PARAM_ALIASES = [
	["temperature", "temperature", "temperature"],
	["maxTokens", "maxTokens", "openai_max_tokens"],
	["openaiMaxContext", "openaiMaxContext", "openai_max_context"],
	["topP", "topP", "top_p"],
	["topK", "topK", "top_k"],
	["topA", "topA", "top_a"],
	["minP", "minP", "min_p"],
	["frequencyPenalty", "frequencyPenalty", "frequency_penalty"],
	["presencePenalty", "presencePenalty", "presence_penalty"],
	["repetitionPenalty", "repetitionPenalty", "repetition_penalty"],
	["seed", "seed", "seed"],
];

export class SillyTavernPresetError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "SillyTavernPresetError";
		this.code = code;
	}
}

function fail(code, message) {
	throw new SillyTavernPresetError(code, message);
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(object, key) {
	return Object.prototype.hasOwnProperty.call(object, key);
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
	const base = basename(toText(fileName, 400).trim());
	return base.replace(/\.json$/i, "").trim();
}

function safeFileName(value) {
	const base = cleanName(value, "sillytavern-preset")
		.replace(/[\\/:*?"<>|]/g, "_")
		.replace(/\.+$/g, "")
		.trim();
	return (base === "" ? "sillytavern-preset" : base).slice(0, 120);
}

export function resolvePresetStorePaths(agentDir) {
	if (typeof agentDir !== "string" || agentDir.trim() === "") {
		fail("AGENT_DIR_REQUIRED", "An explicit agentDir is required for the SillyTavern preset store.");
	}
	const home = resolve(agentDir);
	const root = join(home, "sillytavern-presets");
	const dataFile = join(root, "presets.json");
	return {
		root,
		dataFile,
		backupFile: `${dataFile}.bak`,
		originalsDir: join(root, "originals"),
	};
}

function emptyState() {
	return { version: STORE_VERSION, enabled: true, activeId: null, presets: [] };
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
		const role = item.role === "user" || item.role === "assistant" || item.role === "system"
			? item.role
			: "system";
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
		const rawEntries = Array.isArray(item.entries)
			? item.entries
			: Array.isArray(item.order)
				? item.order
				: [];
		const entries = [];
		const seen = new Set();
		for (const entry of rawEntries.slice(0, MAX_ENTRIES)) {
			const identifier = typeof entry === "string"
				? cleanIdentifier(entry)
				: cleanIdentifier(isPlainObject(entry) ? entry.identifier : "");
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
			entries: prompts.map((prompt) => ({
				identifier: prompt.identifier,
				enabled: prompt.enabled !== false,
			})),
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
		temperature: source.temperature === true
			|| (source.temperature === undefined && params.temperature !== null),
		maxTokens: source.maxTokens === true
			|| (source.maxTokens === undefined && params.maxTokens !== null),
	};
}

function mergePatchedParams(existing, patch) {
	if (!isPlainObject(patch)) fail("INVALID_PRESET", "The preset params must be an object.");
	const merged = { ...existing };
	for (const [field, camel, snake] of PARAM_ALIASES) {
		if (hasOwn(patch, camel)) merged[camel] = patch[camel];
		else if (snake !== camel && hasOwn(patch, snake)) merged[camel] = patch[snake];
	}
	return normalizeParams(merged);
}

function normalizeMacros(value) {
	const source = isPlainObject(value) ? value : {};
	return {
		user: toText(source.user, 100).trim(),
		char: toText(source.char, 100).trim(),
	};
}

function normalizeImportedPreset(raw, { fileName, id, now }) {
	const prompts = normalizePrompts(raw.prompts);
	const orderGroups = normalizeOrderGroups(raw.prompt_order, prompts);
	const params = normalizeParams(raw);
	const name = cleanName(raw.preset_name ?? raw.name, fileStem(fileName) || "Imported preset");
	return {
		id,
		name,
		sourceFileName: basename(toText(fileName, 400).trim()),
		importedAt: now,
		updatedAt: now,
		selectedOrderIndex: 0,
		params,
		apply: normalizeApply(undefined, params),
		macros: { user: "", char: "" },
		prompts,
		orderGroups,
		archived: false,
	};
}

function normalizeDraftPatch(input, existing, presets, now) {
	if (!isPlainObject(input)) fail("INVALID_PRESET", "The preset payload must be an object.");
	let prompts = existing.prompts;
	if (hasOwn(input, "prompts")) {
		if (!Array.isArray(input.prompts)) fail("INVALID_PRESET", "The preset prompts must be an array.");
		prompts = normalizePrompts(input.prompts);
	}
	let orderSource = existing.orderGroups;
	if (hasOwn(input, "orderGroups")) {
		if (!Array.isArray(input.orderGroups)) fail("INVALID_PRESET", "The preset order groups must be an array.");
		orderSource = input.orderGroups;
	}
	const orderGroups = normalizeOrderGroups(orderSource, prompts);
	const requestedOrder = hasOwn(input, "selectedOrderIndex")
		? input.selectedOrderIndex
		: existing.selectedOrderIndex;
	const selectedOrderIndex = orderGroups.length === 0
		? 0
		: Math.min(orderGroups.length - 1, Math.max(0, toInteger(requestedOrder) ?? 0));
	const params = hasOwn(input, "params")
		? mergePatchedParams(existing.params, input.params)
		: existing.params;
	let apply = existing.apply;
	if (hasOwn(input, "apply")) {
		if (!isPlainObject(input.apply)) fail("INVALID_PRESET", "The preset apply flags must be an object.");
		apply = normalizeApply({ ...existing.apply, ...input.apply }, params);
	}
	let macros = existing.macros;
	if (hasOwn(input, "macros")) {
		if (!isPlainObject(input.macros)) fail("INVALID_PRESET", "The preset macros must be an object.");
		macros = normalizeMacros({ ...existing.macros, ...input.macros });
	}
	const requestedName = hasOwn(input, "name") ? cleanName(input.name, existing.name) : existing.name;
	return {
		...existing,
		name: uniqueName(requestedName, presets, existing.id),
		updatedAt: now,
		selectedOrderIndex,
		params,
		apply,
		macros,
		prompts,
		orderGroups,
		archived: hasOwn(input, "archived") ? input.archived === true : existing.archived,
	};
}

function normalizeStoredPreset(input, index = 0) {
	if (!isPlainObject(input)) return null;
	const candidateId = cleanIdentifier(input.id);
	if (!SAFE_ID.test(candidateId)) return null;
	const prompts = normalizePrompts(input.prompts);
	const orderGroups = normalizeOrderGroups(input.orderGroups ?? input.prompt_order, prompts);
	const params = normalizeParams(input.params ?? input);
	const selectedOrderIndex = orderGroups.length === 0
		? 0
		: Math.min(
				orderGroups.length - 1,
				Math.max(0, toInteger(input.selectedOrderIndex ?? 0) ?? 0),
			);
	const importedAt = toInteger(input.importedAt) ?? Date.now();
	const updatedAt = toInteger(input.updatedAt) ?? importedAt;
	return {
		id: candidateId,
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

function normalizeState(parsed) {
	if (!isPlainObject(parsed)) return emptyState();
	const presets = [];
	const used = new Set();
	const source = Array.isArray(parsed.presets) ? parsed.presets : [];
	for (const item of source) {
		const preset = normalizeStoredPreset(item, presets.length);
		if (preset === null || used.has(preset.id)) continue;
		used.add(preset.id);
		presets.push(preset);
	}
	let activeId = typeof parsed.activeId === "string" ? parsed.activeId : null;
	if (!presets.some((preset) => preset.id === activeId && !preset.archived)) activeId = null;
	return {
		version: STORE_VERSION,
		enabled: parsed.enabled !== false,
		activeId,
		presets,
	};
}

function uniqueName(desired, presets, ignoredId = null) {
	const base = cleanName(desired, "Imported preset");
	const taken = new Set(presets.filter((preset) => preset.id !== ignoredId).map((preset) => preset.name));
	if (!taken.has(base)) return base;
	let counter = 2;
	while (taken.has(`${base} (${counter})`)) counter += 1;
	return `${base} (${counter})`;
}

function parsePresetDocument(input) {
	let document = input;
	if (typeof document === "string") {
		if (Buffer.byteLength(document, "utf8") > MAX_IMPORT_BYTES) {
			fail("PAYLOAD_TOO_LARGE", "The preset JSON is too large.");
		}
		try {
			document = JSON.parse(document.replace(/^\uFEFF/, ""));
		} catch {
			fail("INVALID_PRESET_JSON", "The selected preset is not valid JSON.");
		}
	} else if (isPlainObject(document)) {
		let serialized;
		try {
			serialized = JSON.stringify(document);
		} catch {
			fail("INVALID_PRESET", "The preset payload cannot be serialized.");
		}
		if (serialized === undefined) fail("INVALID_PRESET", "The preset payload cannot be serialized.");
		if (Buffer.byteLength(serialized, "utf8") > MAX_IMPORT_BYTES) {
			fail("PAYLOAD_TOO_LARGE", "The preset payload is too large.");
		}
	}
	if (!isPlainObject(document)) fail("INVALID_PRESET", "The selected preset must be a JSON object.");
	const hasForeignArtifactMarker = (
		typeof document.spec === "string" && document.spec.toLowerCase().startsWith("chara_card")
	) || (
		hasOwn(document, "entries") && (isPlainObject(document.entries) || Array.isArray(document.entries))
	) || (
		Array.isArray(document.regex_scripts)
	) || (
		Array.isArray(document.messages) && (
			hasOwn(document, "user_name") || hasOwn(document, "character_name") || hasOwn(document, "chat_metadata")
		)
	);
	if (hasForeignArtifactMarker) {
		fail("NOT_A_SILLYTAVERN_PRESET", "The JSON describes another SillyTavern artifact, not an AI preset.");
	}
	const hasPrompts = Array.isArray(document.prompts);
	const hasOrder = Array.isArray(document.prompt_order);
	if (!hasPrompts && !hasOrder) {
		fail(
			"NOT_A_SILLYTAVERN_PRESET",
			"The JSON has no prompts or prompt_order field, so it is not a SillyTavern AI preset.",
		);
	}
	if ((!hasPrompts || document.prompts.length === 0) && (!hasOrder || document.prompt_order.length === 0)) {
		fail("EMPTY_PRESET", "The preset contains no prompts.");
	}
	let raw;
	try {
		raw = structuredClone(document);
	} catch {
		fail("INVALID_PRESET", "The preset payload cannot be retained as plain JSON.");
	}
	return raw;
}

function publicPreset(preset) {
	return structuredClone(preset);
}

function macroLimit(message) {
	fail("PRESET_RENDER_LIMIT", message);
}

function chargeMacroOutput(state, text) {
	state.outputChars += text.length;
	if (state.outputChars > MAX_MACRO_OUTPUT_CHARS) {
		macroLimit("This preset expands beyond the safe rendered-size limit.");
	}
	return text;
}

function chargeMacroOperation(state) {
	state.operations += 1;
	if (state.operations > MAX_MACRO_OPERATIONS) {
		macroLimit("This preset exceeds the safe macro-operation limit.");
	}
}

function macroKey(value) {
	const key = value.trim();
	if (key.length > MAX_MACRO_KEY_CHARS) {
		macroLimit("This preset uses a macro variable name that is too long.");
	}
	return key;
}

function setMacroVariable(state, variables, key, next) {
	const previous = variables.get(key) ?? "";
	if (!variables.has(key) && variables.size >= MAX_MACRO_VARIABLES) {
		macroLimit("This preset exceeds the safe macro-variable count limit.");
	}
	const projected = state.variableChars - previous.length + next.length;
	if (projected > MAX_MACRO_VARIABLE_CHARS) {
		macroLimit("This preset exceeds the safe macro-variable storage limit.");
	}
	variables.set(key, next);
	state.variableChars = projected;
}

function expandMacros(input, variables, macros, state, depth = 0) {
	const text = String(input ?? "");
	if (depth > MAX_MACRO_DEPTH) return chargeMacroOutput(state, text);
	let current = text;
	for (let pass = 0; pass < MAX_MACRO_PASSES; pass += 1) {
		let changed = false;
		const pieces = [];
		let cursor = 0;
		while (cursor < current.length) {
			const start = current.indexOf("{{", cursor);
			if (start < 0) {
				pieces.push(current.slice(cursor));
				break;
			}
			if (start > cursor) pieces.push(current.slice(cursor, start));
			const end = current.indexOf("}}", start + 2);
			if (end < 0) {
				pieces.push(current.slice(start));
				break;
			}
			cursor = end + 2;
			const whole = current.slice(start, cursor);
			const inner = whole.slice(2, -2).trim();
			if (inner === "") {
				pieces.push(whole);
				continue;
			}
			if (inner.startsWith("//")) {
				chargeMacroOperation(state);
				changed = true;
				continue;
			}
			const parts = inner.split("::");
			const command = parts[0].trim().toLowerCase();
			if (command === "trim") {
				chargeMacroOperation(state);
				changed = true;
				continue;
			}
			if (command === "setvar" && parts.length >= 3) {
				chargeMacroOperation(state);
				setMacroVariable(state, variables, macroKey(parts[1]), parts.slice(2).join("::"));
				changed = true;
				continue;
			}
			if (command === "getvar" && parts.length >= 2) {
				chargeMacroOperation(state);
				const key = macroKey(parts[1]);
				changed = true;
				pieces.push(expandMacros(variables.get(key) ?? "", variables, macros, state, depth + 1));
				continue;
			}
			if (command === "addvar" && parts.length >= 3) {
				chargeMacroOperation(state);
				const key = macroKey(parts[1]);
				setMacroVariable(state, variables, key, (variables.get(key) ?? "") + parts.slice(2).join("::"));
				changed = true;
				continue;
			}
			if (command === "incvar" && parts.length >= 2) {
				chargeMacroOperation(state);
				const key = macroKey(parts[1]);
				const currentValue = Number(variables.get(key) ?? 0);
				setMacroVariable(state, variables, key, String(Number.isFinite(currentValue) ? currentValue + 1 : 1));
				changed = true;
				continue;
			}
			if (command === "user" && macros.user !== "") {
				chargeMacroOperation(state);
				changed = true;
				pieces.push(macros.user);
				continue;
			}
			if (command === "char" && macros.char !== "") {
				chargeMacroOperation(state);
				changed = true;
				pieces.push(macros.char);
				continue;
			}
			pieces.push(whole);
		}
		const next = chargeMacroOutput(state, pieces.join(""));
		if (!changed || next === current) return next;
		current = next;
	}
	return current;
}

function renderPresetBlocks(preset) {
	const groups = Array.isArray(preset.orderGroups) ? preset.orderGroups : [];
	if (groups.length === 0) return [];
	const selected = Math.min(groups.length - 1, Math.max(0, toInteger(preset.selectedOrderIndex) ?? 0));
	const group = groups[selected];
	if (!isPlainObject(group) || !Array.isArray(group.entries)) return [];
	const byIdentifier = new Map((preset.prompts ?? []).map((prompt) => [prompt.identifier, prompt]));
	const macros = normalizeMacros(preset.macros);
	const variables = new Map();
	const state = { outputChars: 0, operations: 0, variableChars: 0 };
	const blocks = [];
	const seen = new Set();
	for (const entry of group.entries) {
		if (!isPlainObject(entry) || entry.enabled === false || seen.has(entry.identifier)) continue;
		seen.add(entry.identifier);
		const prompt = byIdentifier.get(entry.identifier);
		if (prompt === undefined || prompt.marker || prompt.enabled === false) continue;
		if (prompt.content.trim() === "") continue;
		const content = expandMacros(prompt.content, variables, macros, state).trim();
		if (content === "") continue;
		blocks.push(`## ${prompt.name || prompt.identifier}\n\n${content}`);
	}
	return blocks;
}

export function renderPresetPrompt(preset) {
	if (!isPlainObject(preset)) fail("INVALID_PRESET", "The preset payload must be an object.");
	const blocks = renderPresetBlocks(preset);
	if (blocks.length === 0) return "";
	return [
		`# SillyTavern AI preset: ${cleanName(preset.name, "Untitled preset")}`,
		"The following is user-authored guidance imported from a SillyTavern AI preset. Apply it consistently to this conversation.",
		...blocks,
	].join("\n\n");
}

function countEffectivePrompts(preset) {
	return renderPresetBlocks(preset).length;
}

export function effectiveRequestOverrides(preset) {
	if (!isPlainObject(preset) || !isPlainObject(preset.params) || !isPlainObject(preset.apply)) return {};
	const overrides = {};
	if (preset.apply.temperature === true && typeof preset.params.temperature === "number") {
		overrides.temperature = preset.params.temperature;
	}
	if (preset.apply.maxTokens === true && typeof preset.params.maxTokens === "number") {
		overrides.maxTokens = preset.params.maxTokens;
	}
	return overrides;
}

export function exportPresetDocument(preset, raw) {
	if (!isPlainObject(preset)) fail("INVALID_PRESET", "The preset payload must be an object.");
	if (!isPlainObject(raw)) fail("PRESET_ORIGINAL_CORRUPT", "The stored original preset JSON is not an object.");
	const document = structuredClone(raw);
	const rawPrompts = Array.isArray(document.prompts) ? document.prompts : [];
	const rawPromptIdentifiers = rawPrompts.map((item) => (
		isPlainObject(item) ? cleanIdentifier(item.identifier) : ""
	));
	const usedOriginals = new Set();
	const takeOriginal = (identifier) => {
		for (let index = 0; index < rawPrompts.length; index += 1) {
			if (usedOriginals.has(index) || rawPromptIdentifiers[index] !== identifier) continue;
			usedOriginals.add(index);
			return rawPrompts[index];
		}
		const duplicate = /^(.*)#(\d+)$/.exec(identifier);
		if (duplicate === null) return undefined;
		const candidates = [];
		for (let index = 0; index < rawPrompts.length; index += 1) {
			if (!usedOriginals.has(index) && rawPromptIdentifiers[index] === duplicate[1]) candidates.push(index);
		}
		const index = candidates[Number(duplicate[2]) - 1] ?? candidates[0];
		if (index === undefined) return undefined;
		usedOriginals.add(index);
		return rawPrompts[index];
	};
	document.prompts = (Array.isArray(preset.prompts) ? preset.prompts : []).map((prompt) => {
		const original = takeOriginal(prompt.identifier);
		const exported = {
			...(isPlainObject(original) ? original : {}),
			identifier: prompt.identifier,
			name: prompt.name,
			role: prompt.role,
			content: prompt.content,
			marker: prompt.marker === true,
			system_prompt: prompt.systemPrompt === true,
			injection_position: prompt.injectionPosition,
			injection_depth: prompt.injectionDepth,
			injection_order: prompt.injectionOrder,
			enabled: prompt.enabled !== false,
		};
		delete exported.systemPrompt;
		delete exported.injectionPosition;
		delete exported.injectionDepth;
		delete exported.injectionOrder;
		return exported;
	});
	if (hasOwn(raw, "name")) document.name = preset.name;
	if (hasOwn(raw, "preset_name") || !hasOwn(raw, "name")) document.preset_name = preset.name;
	const groups = Array.isArray(preset.orderGroups) ? preset.orderGroups : [];
	if (groups.length > 0) {
		document.prompt_order = groups.map((group, index) => ({
			character_id: Number.isInteger(group.characterId) ? group.characterId : 100_000 + index,
			order: (Array.isArray(group.entries) ? group.entries : []).map((entry) => ({
				identifier: entry.identifier,
				enabled: entry.enabled !== false,
			})),
		}));
	} else {
		delete document.prompt_order;
	}
	const params = isPlainObject(preset.params) ? preset.params : {};
	for (const [field, camel, target] of PARAM_ALIASES) {
		const value = params[field];
		if (camel !== target) delete document[camel];
		if (value === null || value === undefined) delete document[target];
		else document[target] = value;
	}
	return document;
}

function summary(preset, state) {
	let effectivePromptCount;
	let renderLimited = false;
	try {
		effectivePromptCount = countEffectivePrompts(preset);
	} catch (error) {
		if (!(error instanceof SillyTavernPresetError) || error.code !== "PRESET_RENDER_LIMIT") throw error;
		effectivePromptCount = null;
		renderLimited = true;
	}
	return {
		id: preset.id,
		name: preset.name,
		sourceFileName: preset.sourceFileName,
		importedAt: preset.importedAt,
		updatedAt: preset.updatedAt,
		archived: preset.archived,
		active: state.activeId === preset.id,
		effective: state.enabled && state.activeId === preset.id && !preset.archived,
		promptCount: preset.prompts.length,
		effectivePromptCount,
		renderLimited,
		orderGroupCount: preset.orderGroups.length,
		selectedOrderIndex: preset.selectedOrderIndex,
		temperature: preset.params.temperature,
		maxTokens: preset.params.maxTokens,
	};
}

function serialize(value) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

export class SillyTavernPresetStore {
	#state = emptyState();
	#loadPromise = null;
	#loaded = false;
	#queue = Promise.resolve();
	#now;
	#trashExecutable;

	constructor(options = {}) {
		this.paths = resolvePresetStorePaths(options.agentDir);
		this.#now = typeof options.now === "function" ? options.now : Date.now;
		this.#trashExecutable = resolve(options.trashExecutable ?? join(PROJECT_ROOT, "bin", "trash"));
	}

	async #ensureLoaded() {
		if (this.#loaded) return;
		if (this.#loadPromise === null) {
			this.#loadPromise = this.#load()
				.then((loaded) => {
					this.#state = loaded;
					this.#loaded = true;
				})
				.catch((error) => {
					this.#loadPromise = null;
					throw error;
				});
		}
		await this.#loadPromise;
	}

	async #assertRealDirectory(directory) {
		let info;
		try {
			info = await lstat(directory);
		} catch (error) {
			if (error?.code === "ENOENT") return false;
			throw error;
		}
		if (info.isSymbolicLink() || !info.isDirectory()) {
			fail("STORE_DIRECTORY_UNSAFE", "The SillyTavern preset store must be a real directory inside this home.");
		}
		return true;
	}

	async #safeRegularFile(file) {
		let info;
		try {
			info = await lstat(file);
		} catch (error) {
			if (error?.code === "ENOENT") return false;
			throw error;
		}
		if (info.isSymbolicLink() || !info.isFile()) {
			fail("STORE_FILE_UNSAFE", "SillyTavern preset state files must be regular files inside this home.");
		}
		return true;
	}

	async #load() {
		if (!(await this.#assertRealDirectory(this.paths.root))) return emptyState();
		if (!(await this.#safeRegularFile(this.paths.dataFile))) return emptyState();
		let raw;
		try {
			raw = await readFile(this.paths.dataFile, "utf8");
		} catch (error) {
			if (error?.code === "ENOENT") return emptyState();
			throw error;
		}
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch {
			fail("STORE_CORRUPT", "The SillyTavern preset store contains invalid JSON.");
		}
		return normalizeState(parsed);
	}

	async #ensurePrivateDirectory(directory) {
		await mkdir(directory, { recursive: true, mode: DIR_MODE });
		await this.#assertRealDirectory(directory);
		await chmod(directory, DIR_MODE);
	}

	async #ensureStoreDirectories() {
		await this.#ensurePrivateDirectory(this.paths.root);
		await this.#ensurePrivateDirectory(this.paths.originalsDir);
	}

	async #moveToTrash(target) {
		try {
			await execFileAsync(this.#trashExecutable, [target], {
				encoding: "utf8",
				timeout: 30000,
				maxBuffer: 1024 * 1024,
			});
		} catch {
			fail("TRASH_FAILED", `The OS trash helper could not move ${basename(target)} to the real trash.`);
		}
		try {
			await lstat(target);
		} catch (error) {
			if (error?.code === "ENOENT") return;
			throw error;
		}
		fail("TRASH_FAILED", `The OS trash helper reported success but ${basename(target)} is still present.`);
	}

	async #discardTemporary(target) {
		try {
			await lstat(target);
		} catch {
			return;
		}
		try {
			await this.#moveToTrash(target);
		} catch {
			return;
		}
	}

	async #writeAtomic(target, payload) {
		const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
		let handle = null;
		try {
			handle = await open(temporary, "wx", FILE_MODE);
			await handle.writeFile(payload, "utf8");
			await handle.sync();
			await handle.close();
			handle = null;
			await rename(temporary, target);
		} catch (error) {
			if (handle !== null) {
				await handle.close().catch(() => undefined);
			}
			await this.#discardTemporary(temporary);
			throw error;
		}
	}

	async #writeOriginal(preset, raw) {
		const originalPath = join(this.paths.originalsDir, `${preset.id}.json`);
		await this.#writeAtomic(originalPath, serialize(raw));
		return originalPath;
	}

	async #readOriginalBytes(id) {
		if (!(await this.#assertRealDirectory(this.paths.root)) || !(await this.#assertRealDirectory(this.paths.originalsDir))) {
			fail("PRESET_ORIGINAL_MISSING", "The stored original preset JSON is missing.");
		}
		const originalPath = join(this.paths.originalsDir, `${id}.json`);
		let info;
		try {
			info = await lstat(originalPath);
		} catch (error) {
			if (error?.code === "ENOENT") {
				fail("PRESET_ORIGINAL_MISSING", "The stored original preset JSON is missing.");
			}
			throw error;
		}
		if (info.isSymbolicLink() || !info.isFile()) {
			fail("PRESET_ORIGINAL_UNSAFE", "The stored original preset JSON must be a regular file.");
		}
		let raw;
		try {
			raw = await readFile(originalPath, "utf8");
		} catch {
			fail("PRESET_ORIGINAL_CORRUPT", "The stored original preset JSON cannot be read.");
		}
		return { path: originalPath, bytes: raw };
	}

	async #readOriginal(id) {
		const { bytes: raw } = await this.#readOriginalBytes(id);
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch {
			fail("PRESET_ORIGINAL_CORRUPT", "The stored original preset JSON is invalid.");
		}
		if (!isPlainObject(parsed)) {
			fail("PRESET_ORIGINAL_CORRUPT", "The stored original preset JSON is not an object.");
		}
		return parsed;
	}

	async #persistState(next, options = {}) {
		await this.#ensureStoreDirectories();
		const payload = serialize(next);
		let previous = null;
		if (await this.#safeRegularFile(this.paths.dataFile)) {
			previous = await readFile(this.paths.dataFile, "utf8");
		}
		const hadBackup = await this.#safeRegularFile(this.paths.backupFile);
		const previousBackup = hadBackup ? await readFile(this.paths.backupFile, "utf8") : null;
		if (previous !== null) {
			const backup = options.backupState ? serialize(options.backupState) : previous;
			await this.#writeAtomic(this.paths.backupFile, backup);
		}
		try {
			await this.#writeAtomic(this.paths.dataFile, payload);
		} catch (error) {
			if (previous !== null) {
				if (hadBackup) await this.#writeAtomic(this.paths.backupFile, previousBackup).catch(() => undefined);
				else await this.#discardTemporary(this.paths.backupFile);
			}
			throw error;
		}
	}

	async #exclusive(task) {
		await this.#ensureLoaded();
		const run = this.#queue.then(task);
		this.#queue = run.then(() => undefined, () => undefined);
		return run;
	}

	async #commitNewPreset(preset, raw) {
		const originalPath = await this.#writeOriginal(preset, raw);
		const nextState = { ...this.#state, presets: [...this.#state.presets, preset] };
		try {
			await this.#persistState(nextState);
		} catch (error) {
			await this.#discardTemporary(originalPath);
			throw error;
		}
		this.#state = nextState;
		return publicPreset(preset);
	}

	#publicState() {
		return {
			version: STORE_VERSION,
			enabled: this.#state.enabled,
			paused: !this.#state.enabled,
			activeId: this.#state.activeId,
			presets: this.#state.presets.map((preset) => summary(preset, this.#state)),
			dataFile: this.paths.dataFile,
		};
	}

	async getState() {
		await this.#ensureLoaded();
		return this.#publicState();
	}

	async importPreset(input, options = {}) {
		const raw = parsePresetDocument(input);
		return this.#exclusive(async () => {
			await this.#ensureStoreDirectories();
			const normalized = normalizeImportedPreset(raw, {
				fileName: options.fileName,
				id: randomUUID(),
				now: this.#now(),
			});
			const preset = {
				...normalized,
				name: uniqueName(normalized.name, this.#state.presets),
			};
			return this.#commitNewPreset(preset, raw);
		});
	}

	#findPreset(id) {
		const preset = this.#state.presets.find((item) => item.id === id);
		if (preset === undefined) fail("PRESET_NOT_FOUND", "That preset no longer exists.");
		return preset;
	}

	async getPreset(id) {
		await this.#ensureLoaded();
		return publicPreset(this.#findPreset(id));
	}

	async savePreset(id, draft) {
		return this.#exclusive(async () => {
			const existing = this.#findPreset(id);
			const next = normalizeDraftPatch(draft, existing, this.#state.presets, this.#now());
			const activeId = next.archived && this.#state.activeId === id ? null : this.#state.activeId;
			const nextState = {
				...this.#state,
				activeId,
				presets: this.#state.presets.map((preset) => (preset.id === id ? next : preset)),
			};
			await this.#persistState(nextState);
			this.#state = nextState;
			return publicPreset(next);
		});
	}

	async previewPreset(id, draft) {
		await this.#ensureLoaded();
		const existing = this.#findPreset(id);
		const preset = draft === undefined
			? existing
			: normalizeDraftPatch(draft, existing, this.#state.presets, existing.updatedAt);
		const text = renderPresetPrompt(preset);
		const effectivePromptCount = countEffectivePrompts(preset);
		return {
			text,
			chars: text.length,
			effectivePromptCount,
			enabledPrompts: effectivePromptCount,
		};
	}

	#effectivePreset() {
		if (!this.#state.enabled || this.#state.activeId === null) return null;
		const preset = this.#state.presets.find((item) => item.id === this.#state.activeId);
		if (preset === undefined || preset.archived) return null;
		return preset;
	}

	async getActivePreset() {
		await this.#ensureLoaded();
		const preset = this.#effectivePreset();
		return preset === null ? null : publicPreset(preset);
	}

	async requestOverrides() {
		await this.#ensureLoaded();
		const preset = this.#effectivePreset();
		return preset === null ? {} : effectiveRequestOverrides(preset);
	}

	async selectPreset(id) {
		return this.#exclusive(async () => {
			const preset = this.#findPreset(id);
			if (preset.archived) fail("PRESET_ARCHIVED", "Restore this preset before using it.");
			const nextState = { ...this.#state, enabled: true, activeId: id };
			if (nextState.enabled === this.#state.enabled && nextState.activeId === this.#state.activeId) {
				return this.#publicState();
			}
			await this.#persistState(nextState);
			this.#state = nextState;
			return this.#publicState();
		});
	}

	async pause() {
		return this.#exclusive(async () => {
			if (!this.#state.enabled) return this.#publicState();
			const nextState = { ...this.#state, enabled: false };
			await this.#persistState(nextState);
			this.#state = nextState;
			return this.#publicState();
		});
	}

	async resume() {
		return this.#exclusive(async () => {
			if (this.#state.enabled) return this.#publicState();
			const nextState = { ...this.#state, enabled: true };
			await this.#persistState(nextState);
			this.#state = nextState;
			return this.#publicState();
		});
	}

	async archivePreset(id) {
		return this.#exclusive(async () => {
			const preset = this.#findPreset(id);
			const updated = { ...preset, archived: true, updatedAt: this.#now() };
			const activeId = this.#state.activeId === id ? null : this.#state.activeId;
			const nextState = {
				...this.#state,
				activeId,
				presets: this.#state.presets.map((item) => (item.id === id ? updated : item)),
			};
			await this.#persistState(nextState);
			this.#state = nextState;
			return publicPreset(updated);
		});
	}

	async restorePreset(id) {
		return this.#exclusive(async () => {
			const preset = this.#findPreset(id);
			const updated = { ...preset, archived: false, updatedAt: this.#now() };
			const nextState = {
				...this.#state,
				presets: this.#state.presets.map((item) => (item.id === id ? updated : item)),
			};
			await this.#persistState(nextState);
			this.#state = nextState;
			return publicPreset(updated);
		});
	}

	async saveAsPreset(id, draftOrName) {
		return this.#exclusive(async () => {
			const source = this.#findPreset(id);
			const raw = await this.#readOriginal(id);
			let patch;
			if (draftOrName === undefined) patch = {};
			else if (typeof draftOrName === "string") patch = { name: draftOrName };
			else patch = draftOrName;
			const now = this.#now();
			const base = {
				...source,
				id: randomUUID(),
				name: `${source.name} (copy)`,
				importedAt: now,
				updatedAt: now,
				archived: false,
			};
			const normalized = normalizeDraftPatch(patch, base, this.#state.presets, now);
			const preset = { ...normalized, archived: false };
			return this.#commitNewPreset(preset, raw);
		});
	}

	async duplicatePreset(id) {
		return this.saveAsPreset(id);
	}

	async createPreset(name = "New preset") {
		return this.#exclusive(async () => {
			const now = this.#now();
			const preset = {
				id: randomUUID(),
				name: uniqueName(cleanName(name, "New preset"), this.#state.presets),
				sourceFileName: "",
				importedAt: now,
				updatedAt: now,
				selectedOrderIndex: 0,
				params: normalizeParams({}),
				apply: { temperature: false, maxTokens: false },
				macros: { user: "", char: "" },
				prompts: [],
				orderGroups: [{ characterId: null, entries: [] }],
				archived: false,
			};
			return this.#commitNewPreset(preset, {});
		});
	}

	async exportPreset(id) {
		return this.#exclusive(async () => {
			const preset = this.#findPreset(id);
			const raw = await this.#readOriginal(id);
			const document = exportPresetDocument(preset, raw);
			return {
				fileName: `${safeFileName(preset.name)}.json`,
				json: JSON.stringify(document, null, 2),
			};
		});
	}

	async deletePreset(id, options) {
		if (!isPlainObject(options) || options.confirm !== true) {
			fail("DELETE_CONFIRMATION_REQUIRED", "Deleting a preset requires explicit confirmation.");
		}
		return this.#exclusive(async () => {
			const preset = this.#findPreset(id);
			const original = await this.#readOriginalBytes(id);
			const activeId = this.#state.activeId === id ? null : this.#state.activeId;
			const nextState = {
				...this.#state,
				activeId,
				presets: this.#state.presets.filter((item) => item.id !== id),
			};
			try {
				await this.#moveToTrash(original.path);
			} catch (error) {
				let stillPresent = true;
				try {
					await lstat(original.path);
				} catch (statError) {
					if (statError?.code === "ENOENT") stillPresent = false;
				}
				if (!stillPresent) {
					await this.#writeAtomic(original.path, original.bytes).catch(() => undefined);
				}
				throw error;
			}
			try {
				await this.#persistState(nextState, { backupState: nextState });
			} catch (error) {
				await this.#writeAtomic(original.path, original.bytes).catch(() => undefined);
				throw error;
			}
			this.#state = nextState;
			return {
				deleted: { id: preset.id, name: preset.name },
				state: this.#publicState(),
			};
		});
	}
}
