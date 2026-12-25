import { randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MAIN_OPTIONS = [
	"List presets",
	"Use a preset",
	"Import preset JSON",
	"Edit a preset",
	"Preview a preset",
	"Export a preset",
	"Save pending edits",
	"Save a preset as new",
	"Switch order group",
	"Archive a preset",
	"Restore a preset",
	"Delete a preset",
	"Pause effects",
	"Resume effects",
	"Close",
];

const EDIT_OPTIONS = [
	"Edit name",
	"Edit prompts",
	"Select order group",
	"Edit sampling",
	"Edit macros",
	"Preview draft",
	"Save changes",
	"Save as new preset",
	"Discard draft",
	"Back",
];

const NUMERIC_FIELDS = new Map([
	["temperature", { param: "temperature", label: "Temperature", integer: false, min: 0, max: 2 }],
	["maxtokens", { param: "maxTokens", label: "Max output tokens", integer: true, min: 1, max: 2_000_000 }],
	["topp", { param: "topP", label: "Top P", integer: false, min: 0, max: 1 }],
	["topk", { param: "topK", label: "Top K", integer: true, min: 0, max: 1_000_000 }],
	["topa", { param: "topA", label: "Top A", integer: false, min: 0, max: 1 }],
	["minp", { param: "minP", label: "Min P", integer: false, min: 0, max: 1 }],
	["frequencypenalty", { param: "frequencyPenalty", label: "Frequency penalty", integer: false, min: -2, max: 2 }],
	["presencepenalty", { param: "presencePenalty", label: "Presence penalty", integer: false, min: -2, max: 2 }],
	["repetitionpenalty", { param: "repetitionPenalty", label: "Repetition penalty", integer: false, min: 0, max: 10 }],
	["openaimaxcontext", { param: "openaiMaxContext", label: "Max context", integer: true, min: 1, max: 100_000_000 }],
	["seed", { param: "seed", label: "Seed", integer: true, min: 0, max: 2_147_483_647 }],
]);

const USAGE = [
	"/sillytavern",
	"/sillytavern list",
	"/sillytavern use <preset>",
	"/sillytavern import <preset.json>",
	"/sillytavern edit [<preset>]",
	"/sillytavern edit <preset> <field> [value]",
	"/sillytavern edit <preset> prompt <identifier> <name|content|role|enabled|marker> [value]",
	"/sillytavern save [<preset>]",
	"/sillytavern save-as <preset> [<new name>]",
	"/sillytavern group <preset> [<1-based group number>]",
	"/sillytavern preview [<preset>]",
	"/sillytavern export <preset> [<destination file or directory>]",
	"/sillytavern archive <preset>",
	"/sillytavern restore <preset>",
	"/sillytavern delete <preset> [--confirm]",
	"/sillytavern pause",
	"/sillytavern resume",
	"Preset selectors accept an exact id, a unique id prefix or an exact name.",
	"With no arguments in the pi TUI, /sillytavern opens the interactive menu and editors.",
].join("\n");

function notify(ctx, message, level = "info") {
	ctx?.ui?.notify?.(`SillyTavern: ${message}`, level);
}

function requireValue(values, label, key) {
	const value = values.join(" ").trim();
	if (value === "") throw new Error(`${label} requires a value for ${key}.`);
	return value;
}

function parseBooleanText(value, label) {
	const normalized = String(value ?? "").trim().toLowerCase();
	if (["on", "true", "1", "yes"].includes(normalized)) return true;
	if (["off", "false", "0", "no"].includes(normalized)) return false;
	throw new Error(`${label} must be on or off.`);
}

function formatNumber(value) {
	return value === null || value === undefined ? "unset" : String(value);
}

function booleanText(value) {
	return value === true ? "on" : "off";
}

export function tokenizeSillyTavernArguments(input) {
	const tokens = [];
	let value = "";
	let quote = null;
	let active = false;
	const text = String(input ?? "");
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index];
		if (quote !== null) {
			if (character === quote) {
				quote = null;
				continue;
			}
			if (character === "\\" && quote === '"' && index + 1 < text.length && ['"', "\\"].includes(text[index + 1])) {
				value += text[index + 1];
				index += 1;
				continue;
			}
			value += character;
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			active = true;
			continue;
		}
		if (/\s/.test(character)) {
			if (active) {
				tokens.push(value);
				value = "";
				active = false;
			}
			continue;
		}
		value += character;
		active = true;
	}
	if (quote !== null) throw new Error("The command contains an unclosed quote.");
	if (active) tokens.push(value);
	return tokens;
}

function patchFromDraft(draft, name = draft.name) {
	return {
		name,
		prompts: draft.prompts,
		orderGroups: draft.orderGroups,
		selectedOrderIndex: draft.selectedOrderIndex,
		params: draft.params,
		apply: draft.apply,
		macros: draft.macros,
	};
}

function statusOf(preset, state) {
	if (preset.archived) return "archived";
	if (preset.effective) return "active";
	if (preset.active && state.paused) return "paused";
	return "inactive";
}

export class SillyTavernCommandController {
	#store;
	#drafts = new Map();

	constructor(store) {
		this.#store = store;
	}

	async handle(args, ctx) {
		let tokens;
		try {
			tokens = tokenizeSillyTavernArguments(args);
		} catch (error) {
			notify(ctx, error.message, "error");
			return { ok: false };
		}
		if (tokens.length === 0) {
			if (ctx?.hasUI && typeof ctx.ui?.select === "function") {
				try {
					await this.#interactiveMenu(ctx);
					return { ok: true };
				} catch (error) {
					notify(ctx, error.message, "error");
					return { ok: false };
				}
			}
			notify(ctx, USAGE, "info");
			return { ok: true };
		}
		const subcommand = tokens[0].toLowerCase();
		const rest = tokens.slice(1);
		try {
			switch (subcommand) {
				case "list":
					await this.#list(ctx);
					break;
				case "use":
					await this.#use(rest, ctx);
					break;
				case "import":
					await this.#import(rest, ctx);
					break;
				case "edit":
					await this.#edit(rest, ctx);
					break;
				case "save":
					await this.#save(rest, ctx);
					break;
				case "save-as":
					await this.#saveAs(rest, ctx);
					break;
				case "group":
					await this.#group(rest, ctx);
					break;
				case "preview":
					await this.#preview(rest, ctx);
					break;
				case "export":
					await this.#export(rest, ctx);
					break;
				case "archive":
					await this.#archive(rest, ctx);
					break;
				case "restore":
					await this.#restore(rest, ctx);
					break;
				case "delete":
					await this.#delete(rest, ctx);
					break;
				case "pause":
					await this.#pause(ctx);
					break;
				case "resume":
					await this.#resume(ctx);
					break;
				case "help":
					notify(ctx, USAGE, "info");
					break;
				default:
					throw new Error(`Unknown subcommand "${tokens[0]}". Use /sillytavern help.`);
			}
			return { ok: true };
		} catch (error) {
			notify(ctx, error instanceof Error ? error.message : String(error), "error");
			return { ok: false };
		}
	}

	async #interactiveMenu(ctx) {
		while (true) {
			const choice = await ctx.ui.select("SillyTavern presets", MAIN_OPTIONS);
			if (choice === undefined || choice === "Close") return;
			if (choice === "List presets") {
				await this.#list(ctx);
				continue;
			}
			try {
				if (choice === "Use a preset") await this.#use([], ctx);
				else if (choice === "Import preset JSON") await this.#import([], ctx);
				else if (choice === "Edit a preset") await this.#edit([], ctx);
				else if (choice === "Preview a preset") await this.#preview([], ctx);
				else if (choice === "Export a preset") await this.#export([], ctx);
				else if (choice === "Save pending edits") await this.#save([], ctx);
				else if (choice === "Save a preset as new") await this.#saveAs([], ctx);
				else if (choice === "Switch order group") await this.#group([], ctx);
				else if (choice === "Archive a preset") await this.#archive([], ctx);
				else if (choice === "Restore a preset") await this.#restore([], ctx);
				else if (choice === "Delete a preset") await this.#delete([], ctx);
				else if (choice === "Pause effects") await this.#pause(ctx);
				else if (choice === "Resume effects") await this.#resume(ctx);
			} catch (error) {
				notify(ctx, error instanceof Error ? error.message : String(error), "error");
			}
		}
	}

	#workingDirectory(ctx) {
		return ctx?.cwd ?? process.cwd();
	}

	#selectedOrderGroup(draft) {
		const index = Math.min(draft.orderGroups.length - 1, Math.max(0, draft.selectedOrderIndex));
		return draft.orderGroups[index];
	}

	async #choosePreset(ctx, state, title, candidates) {
		if (candidates.length === 0) return null;
		const options = candidates.map((preset) => {
			const status = statusOf(preset, state);
			const parts = [status, `${preset.effectivePromptCount}/${preset.promptCount} effective prompts`];
			if (preset.temperature !== null && preset.temperature !== undefined) parts.push(`temperature ${preset.temperature}`);
			if (preset.maxTokens !== null && preset.maxTokens !== undefined) parts.push(`maxTokens ${preset.maxTokens}`);
			return `${preset.name} [${preset.id}] (${parts.join(", ")})`;
		});
		const choice = await ctx.ui.select(title, options);
		if (choice === undefined) return null;
		const index = options.indexOf(choice);
		if (index < 0) throw new Error("The selected preset is not available.");
		return candidates[index].id;
	}

	async #resolveSelector(selector) {
		const state = await this.#store.getState();
		const presets = state.presets;
		let matches = presets.filter((preset) => preset.id === selector);
		if (matches.length === 0) matches = presets.filter((preset) => preset.id.startsWith(selector));
		if (matches.length > 1) throw new Error(`Preset id prefix "${selector}" is ambiguous. Use /sillytavern list.`);
		if (matches.length === 1) return matches[0].id;
		const folded = selector.trim().toLowerCase();
		matches = presets.filter((preset) => preset.name.toLowerCase() === folded);
		if (matches.length === 1) return matches[0].id;
		if (matches.length > 1) throw new Error(`Preset name "${selector}" is ambiguous. Use the id from /sillytavern list.`);
		throw new Error(`Preset not found: ${selector}. Use /sillytavern list.`);
	}

	async #resolvePreset(selector, ctx, options = {}) {
		if (selector !== undefined && selector !== "") {
			const id = await this.#resolveSelector(selector);
			if (options.onlyArchived) {
				const preset = await this.#store.getPreset(id);
				if (!preset.archived) throw new Error(`Preset "${preset.name}" is not archived.`);
			}
			if (options.nonArchived) {
				const preset = await this.#store.getPreset(id);
				if (preset.archived) throw new Error(`Preset "${preset.name}" is archived. Restore it first.`);
			}
			return id;
		}
		if (!ctx?.hasUI || typeof ctx.ui?.select !== "function") {
			throw new Error("A preset selector is required outside the interactive TUI. Use /sillytavern list.");
		}
		const state = await this.#store.getState();
		let candidates = state.presets;
		if (options.nonArchived) candidates = candidates.filter((preset) => !preset.archived);
		if (options.onlyArchived) candidates = candidates.filter((preset) => preset.archived);
		if (candidates.length === 0) {
			notify(ctx, options.onlyArchived ? "There are no archived presets to restore." : "There are no presets available yet. Use /sillytavern import.", "warning");
			return null;
		}
		const title = options.title ?? "SillyTavern: choose a preset";
		return this.#choosePreset(ctx, state, title, candidates);
	}

	async #list(ctx) {
		const state = await this.#store.getState();
		if (state.presets.length === 0) {
			notify(ctx, "no presets yet. Use /sillytavern import <preset.json>.", "info");
			return;
		}
		const active = state.presets.find((preset) => preset.active);
		const summary = state.paused
			? `paused${active ? ` (selected: ${active.name})` : ""}`
			: active
				? `active: ${active.name}`
				: "none active";
		const lines = [`${state.presets.length} preset(s), ${summary}`];
		for (const preset of state.presets) {
			const status = statusOf(preset, state);
			const parts = [
				status,
				`${preset.effectivePromptCount}/${preset.promptCount} effective prompts`,
				`${preset.orderGroupCount} order group(s)`,
				`group ${preset.selectedOrderIndex + 1}`,
				`temperature ${formatNumber(preset.temperature)}`,
				`maxTokens ${formatNumber(preset.maxTokens)}`,
			];
			lines.push(`${preset.name} [${preset.id}] - ${parts.join(", ")}`);
		}
		notify(ctx, lines.join("\n"), "info");
	}

	async #use(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, {
			nonArchived: true,
			title: "SillyTavern: choose a preset to use",
		});
		if (id === null) return;
		await this.#store.selectPreset(id);
		const preset = await this.#store.getPreset(id);
		notify(ctx, `using "${preset.name}" [${preset.id}].`, "info");
	}

	async #import(tokens, ctx) {
		let source = tokens.length > 0 ? tokens.join(" ") : undefined;
		if (source === undefined) {
			if (!ctx?.hasUI || typeof ctx.ui?.input !== "function") {
				throw new Error("Usage: /sillytavern import <preset.json>.");
			}
			source = await ctx.ui.input("SillyTavern preset JSON path", join(this.#workingDirectory(ctx), "preset.json"));
			if (source === undefined) return;
			source = source.trim();
			if (source === "") throw new Error("A preset JSON path is required.");
		}
		const resolved = resolve(this.#workingDirectory(ctx), source);
		let info;
		try {
			info = statSync(resolved);
		} catch {
			throw new Error(`preset file not found: ${resolved}.`);
		}
		if (!info.isFile()) throw new Error(`preset path is not a regular file: ${resolved}.`);
		const text = readFileSync(resolved, "utf8");
		const preset = await this.#store.importPreset(text, { fileName: basename(resolved) });
		notify(ctx, `imported "${preset.name}" [${preset.id}] from ${basename(resolved)}. Use /sillytavern use ${preset.id} to activate it.`, "info");
	}

	async #draft(id) {
		const pending = this.#drafts.get(id);
		if (pending !== undefined) return structuredClone(pending);
		return this.#store.getPreset(id);
	}

	#storeDraft(id, draft) {
		this.#drafts.set(id, draft);
	}

	async #applyNumericField(id, config, valueText, ctx) {
		const draft = await this.#draft(id);
		const trimmed = valueText.trim();
		let value = null;
		if (!["", "unset", "clear", "null"].includes(trimmed.toLowerCase())) {
			const parsed = Number(trimmed);
			if (!Number.isFinite(parsed)) throw new Error(`${config.label} must be a number or unset.`);
			if (config.integer && !Number.isInteger(parsed)) throw new Error(`${config.label} must be an integer or unset.`);
			if (parsed < config.min || parsed > config.max) {
				throw new Error(`${config.label} must be between ${config.min} and ${config.max}, or unset.`);
			}
			value = parsed;
		}
		draft.params = { ...draft.params, [config.param]: value };
		if (value === null && config.param === "temperature") draft.apply = { ...draft.apply, temperature: false };
		if (value === null && config.param === "maxTokens") draft.apply = { ...draft.apply, maxTokens: false };
		this.#storeDraft(id, draft);
		notify(ctx, `draft updated for "${draft.name}": ${config.label} is ${formatNumber(value)}. Use /sillytavern save ${id} to persist.`, "info");
	}

	async #applyPromptField(id, tokens, ctx) {
		const [identifier, rawField, ...valueTokens] = tokens;
		if (identifier === undefined || rawField === undefined) {
			throw new Error("Usage: /sillytavern edit <preset> prompt <identifier> <name|content|role|enabled|marker> [value].");
		}
		const draft = await this.#draft(id);
		const found = draft.prompts.find((prompt) => prompt.identifier === identifier);
		if (found === undefined) throw new Error(`Prompt identifier not found in "${draft.name}": ${identifier}.`);
		const field = rawField.toLowerCase();
		const valueText = valueTokens.join(" ");
		if (field === "name") {
			const name = requireValue(valueTokens, "Prompt name", identifier);
			found.name = name;
		} else if (field === "content") {
			found.content = valueText;
		} else if (field === "role") {
			const role = valueText.trim().toLowerCase();
			if (!["system", "user", "assistant"].includes(role)) throw new Error("Prompt role must be system, user or assistant.");
			found.role = role;
		} else if (field === "enabled" || field === "marker") {
			found[field] = parseBooleanText(valueText, field === "enabled" ? "Prompt enabled" : "Prompt marker");
		} else {
			throw new Error(`Unknown prompt field "${rawField}". Use name, content, role, enabled or marker.`);
		}
		draft.prompts = draft.prompts.map((prompt) => (prompt.identifier === identifier ? found : prompt));
		this.#storeDraft(id, draft);
		notify(ctx, `draft updated for "${draft.name}": prompt "${identifier}" ${field} changed. Use /sillytavern save ${id} to persist.`, "info");
	}

	async #applyEditField(id, tokens, ctx) {
		const rawField = tokens[0];
		if (rawField === undefined) throw new Error("Usage: /sillytavern edit <preset> <field> [value].");
		const field = rawField.toLowerCase();
		const values = tokens.slice(1);
		if (field === "prompt") {
			await this.#applyPromptField(id, values, ctx);
			return;
		}
		const draft = await this.#draft(id);
		const numeric = NUMERIC_FIELDS.get(field);
		if (numeric !== undefined) {
			await this.#applyNumericField(id, numeric, values.join(" "), ctx);
			return;
		}
		if (field === "name") {
			const name = requireValue(values, "Preset name", rawField);
			draft.name = name;
		} else if (field === "user" || field === "char") {
			draft.macros = { ...draft.macros, [field]: values.join(" ") };
		} else if (field === "apply-temperature" || field === "apply-max-tokens" || field === "apply-maxtokens") {
			const param = field === "apply-temperature" ? "temperature" : "maxTokens";
			const label = param === "temperature" ? "Apply temperature" : "Apply max output tokens";
			const enabled = parseBooleanText(values.join(" ") || "on", label);
			if (enabled && typeof draft.params[param] !== "number") {
				throw new Error(`${label} needs a numeric ${param === "temperature" ? "temperature" : "maxTokens"} value first.`);
			}
			draft.apply = { ...draft.apply, [param]: enabled };
		} else {
			throw new Error(`Unknown edit field "${rawField}". Fields: name, temperature, maxTokens, topP, topK, topA, minP, frequencyPenalty, presencePenalty, repetitionPenalty, openaiMaxContext, seed, user, char, apply-temperature, apply-max-tokens, prompt.`);
		}
		this.#storeDraft(id, draft);
		notify(ctx, `draft updated for "${draft.name}": ${rawField} changed. Use /sillytavern save ${id} to persist.`, "info");
	}

	async #edit(tokens, ctx) {
		const selector = tokens[0];
		const fields = tokens.slice(1);
		if (selector === undefined) {
			if (!ctx?.hasUI || typeof ctx.ui?.select !== "function") {
				throw new Error("Usage: /sillytavern edit <preset> <field> [value].");
			}
			const id = await this.#resolvePreset(undefined, ctx, { title: "SillyTavern: choose a preset to edit" });
			if (id === null) return;
			await this.#editInteractively(id, ctx);
			return;
		}
		const id = await this.#resolveSelector(selector);
		if (fields.length === 0) {
			if (!ctx?.hasUI || typeof ctx.ui?.select !== "function") {
				throw new Error("Usage: /sillytavern edit <preset> <field> [value]. Open /sillytavern in the TUI for interactive editing.");
			}
			await this.#editInteractively(id, ctx);
			return;
		}
		await this.#applyEditField(id, fields, ctx);
	}

	async #saveDraft(id, ctx) {
		const draft = this.#drafts.get(id);
		if (draft === undefined) {
			const preset = await this.#store.getPreset(id);
			notify(ctx, `no unsaved changes for "${preset.name}".`, "info");
			return null;
		}
		const saved = await this.#store.savePreset(id, patchFromDraft(draft));
		this.#drafts.delete(id);
		notify(ctx, `saved "${saved.name}" [${saved.id}].`, "info");
		return saved;
	}

	async #save(tokens, ctx) {
		let id;
		if (tokens[0] !== undefined) {
			id = await this.#resolveSelector(tokens[0]);
		} else {
			const pending = [...this.#drafts.keys()];
			if (pending.length === 0) {
				notify(ctx, "nothing to save: no unsaved preset edits.", "warning");
				return;
			}
			if (pending.length === 1) {
				id = pending[0];
			} else {
				if (!ctx?.hasUI || typeof ctx.ui?.select !== "function") {
					throw new Error("Several presets have unsaved drafts. Specify which preset to save: /sillytavern save <preset>.");
				}
				const state = await this.#store.getState();
				const summaries = pending.map((pendingId) => state.presets.find((preset) => preset.id === pendingId));
				const options = summaries.map((preset) => `${preset.name} [${preset.id}] (unsaved draft)`);
				const choice = await ctx.ui.select("SillyTavern: choose a draft to save", options);
				if (choice === undefined) return;
				const index = options.indexOf(choice);
				if (index < 0) throw new Error("The selected draft is not available.");
				id = pending[index];
			}
		}
		await this.#saveDraft(id, ctx);
	}

	async #saveAs(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, { title: "SillyTavern: choose a preset to save as new" });
		if (id === null) return;
		const draft = await this.#draft(id);
		let name = tokens.slice(1).join(" ").trim();
		if (name === "") {
			if (!ctx?.hasUI || typeof ctx.ui?.input !== "function") {
				throw new Error("Usage: /sillytavern save-as <preset> <new name>.");
			}
			const entered = await ctx.ui.input("Name for the new preset", `${draft.name} (copy)`);
			if (entered === undefined) return;
			name = entered.trim();
			if (name === "") throw new Error("The new preset needs a name.");
		}
		const copy = await this.#store.saveAsPreset(id, patchFromDraft(draft, name));
		notify(ctx, `saved new preset "${copy.name}" [${copy.id}] from "${draft.name}".`, "info");
	}

	#groupLabel(group, index) {
		const character = group.characterId === null || group.characterId === undefined ? "default" : String(group.characterId);
		return `Group ${index + 1}: ${group.entries.length} prompt entries (character ${character})`;
	}

	async #setGroup(id, index, ctx) {
		const draft = await this.#draft(id);
		const groups = draft.orderGroups;
		if (groups.length === 0) throw new Error(`Preset "${draft.name}" has no prompt order groups.`);
		if (index === undefined) {
			if (!ctx?.hasUI || typeof ctx.ui?.select !== "function") {
				throw new Error(`Order group number is required. Choose 1-${groups.length}.`);
			}
			const options = groups.map((group, groupIndex) => this.#groupLabel(group, groupIndex));
			const choice = await ctx.ui.select(`SillyTavern order groups: "${draft.name}"`, options);
			if (choice === undefined) return false;
			index = options.indexOf(choice);
			if (index < 0) throw new Error("The selected order group is not available.");
		}
		const saved = await this.#store.savePreset(id, { selectedOrderIndex: index });
		const pending = this.#drafts.get(id);
		if (pending !== undefined) {
			pending.selectedOrderIndex = index;
		}
		notify(ctx, `selected order group ${index + 1}/${groups.length} for "${saved.name}".`, "info");
		return true;
	}

	async #group(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, { title: "SillyTavern: choose a preset to group" });
		if (id === null) return;
		const draft = await this.#draft(id);
		const count = draft.orderGroups.length;
		let index;
		if (tokens[1] !== undefined) {
			if (!/^\d+$/.test(tokens[1])) throw new Error(`Order group number must be an integer between 1 and ${count}.`);
			const oneBased = Number(tokens[1]);
			if (oneBased < 1 || oneBased > count) throw new Error(`Order group number must be between 1 and ${count}.`);
			index = oneBased - 1;
		}
		await this.#setGroup(id, index, ctx);
	}

	async #displayPreview(id, ctx) {
		const draft = await this.#draft(id);
		const preview = await this.#store.previewPreset(id, draft);
		const dirty = this.#drafts.has(id);
		const title = `SillyTavern preview: "${draft.name}" (${preview.effectivePromptCount} effective prompts, ${preview.chars} chars${dirty ? ", unsaved draft" : ""})`;
		if (typeof ctx?.ui?.editor === "function") {
			await ctx.ui.editor(title, preview.text);
		} else {
			notify(ctx, `${title}\n${preview.text}`, "info");
		}
		return preview;
	}

	async #preview(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, { title: "SillyTavern: choose a preset to preview" });
		if (id === null) return;
		await this.#displayPreview(id, ctx);
	}

	async #export(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, { title: "SillyTavern: choose a preset to export" });
		if (id === null) return;
		const exported = await this.#store.exportPreset(id);
		const preset = await this.#store.getPreset(id);
		let destination = tokens.slice(1).join(" ").trim();
		if (destination === "") {
			if (!ctx?.hasUI || typeof ctx.ui?.input !== "function") {
				throw new Error("Usage: /sillytavern export <preset> <destination file or directory>.");
			}
			const entered = await ctx.ui.input("Export destination path", join(this.#workingDirectory(ctx), exported.fileName));
			if (entered === undefined) return;
			destination = entered.trim();
			if (destination === "") throw new Error("An export destination is required.");
		}
		let target = resolve(this.#workingDirectory(ctx), destination);
		if (existsSync(target) && statSync(target).isDirectory()) {
			target = join(target, exported.fileName);
		}
		try {
			lstatSync(target);
			throw new Error(`export destination already exists: ${target}.`);
		} catch (error) {
			if (error?.code !== "ENOENT") throw error;
		}
		mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
		const descriptor = openSync(target, "wx", 0o600);
		try {
			writeFileSync(descriptor, exported.json, "utf8");
			fsyncSync(descriptor);
		} finally {
			closeSync(descriptor);
		}
		notify(ctx, `exported "${preset.name}" to ${target}.`, "info");
		if (this.#drafts.has(id)) {
			notify(ctx, `unsaved draft changes for "${preset.name}" were not exported; save first to include them.`, "warning");
		}
	}

	async #archive(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, {
			nonArchived: true,
			title: "SillyTavern: choose a preset to archive",
		});
		if (id === null) return;
		const preset = await this.#store.archivePreset(id);
		notify(ctx, `archived "${preset.name}" [${preset.id}]. Its injection and sampling overrides are stopped; restore is reversible.`, "info");
	}

	async #restore(tokens, ctx) {
		const id = await this.#resolvePreset(tokens[0], ctx, {
			onlyArchived: true,
			title: "SillyTavern: choose a preset to restore",
		});
		if (id === null) return;
		const preset = await this.#store.restorePreset(id);
		notify(ctx, `restored "${preset.name}" [${preset.id}]. Use /sillytavern use ${preset.id} to activate it.`, "info");
	}

	async #delete(tokens, ctx) {
		let confirmed = false;
		const selectors = [];
		for (const token of tokens) {
			if (token === "--confirm") confirmed = true;
			else selectors.push(token);
		}
		const id = await this.#resolvePreset(selectors.join(" ") || undefined, ctx, {
			title: "SillyTavern: choose a preset to delete",
		});
		if (id === null) return;
		const draft = await this.#draft(id);
		if (!confirmed) {
			if (!ctx?.hasUI || typeof ctx.ui?.confirm !== "function") {
				throw new Error(`Deleting "${draft.name}" requires explicit confirmation. Re-run with --confirm in non-interactive mode.`);
			}
			const accepted = await ctx.ui.confirm(
				"Delete SillyTavern preset permanently?",
				`Delete "${draft.name}" [${draft.id}]? Its stored original moves to the OS trash and cannot be restored in the app. Archive is the reversible alternative.`,
			);
			if (!accepted) {
				notify(ctx, `delete cancelled for "${draft.name}".`, "info");
				return;
			}
		}
		const result = await this.#store.deletePreset(id, { confirm: true });
		this.#drafts.delete(id);
		notify(ctx, `deleted "${result.deleted.name}" permanently; the stored original was moved to the OS trash.`, "info");
	}

	async #pause(ctx) {
		await this.#store.pause();
		notify(ctx, "effects paused: injection and sampling overrides are off until /sillytavern resume.", "info");
	}

	async #resume(ctx) {
		await this.#store.resume();
		notify(ctx, "effects resumed.", "info");
	}

	async #editInteractively(id, ctx) {
		while (true) {
			const draft = await this.#draft(id);
			const dirty = this.#drafts.has(id);
			const title = `SillyTavern editor: "${draft.name}"${dirty ? " (unsaved)" : ""}`;
			const choice = await ctx.ui.select(title, EDIT_OPTIONS);
			if (choice === undefined || choice === "Back") return;
			if (choice === "Edit name") {
				const entered = await ctx.ui.input("Preset name", draft.name);
				if (entered === undefined) continue;
				if (entered.trim() === "") {
					notify(ctx, "the preset name cannot be empty.", "warning");
					continue;
				}
				await this.#applyEditField(id, ["name", entered.trim()], ctx);
			} else if (choice === "Edit prompts") {
				await this.#editPrompts(id, ctx);
			} else if (choice === "Select order group") {
				try {
					await this.#pickDraftGroup(id, ctx);
				} catch (error) {
					notify(ctx, error.message, "error");
				}
			} else if (choice === "Edit sampling") {
				await this.#editSampling(id, ctx);
			} else if (choice === "Edit macros") {
				await this.#editMacros(id, ctx);
			} else if (choice === "Preview draft") {
				await this.#displayPreview(id, ctx);
			} else if (choice === "Save changes") {
				await this.#saveDraft(id, ctx);
			} else if (choice === "Save as new preset") {
				await this.#saveAs([id], ctx);
			} else if (choice === "Discard draft") {
				if (!this.#drafts.has(id)) {
					notify(ctx, `no unsaved changes for "${draft.name}".`, "info");
					continue;
				}
				const accepted = await ctx.ui.confirm("Discard unsaved changes?", `Discard the unsaved draft for "${draft.name}"?`);
				if (accepted) {
					this.#drafts.delete(id);
					notify(ctx, `discarded the unsaved draft for "${draft.name}".`, "info");
				}
			}
		}
	}

	async #pickDraftGroup(id, ctx) {
		const draft = await this.#draft(id);
		const groups = draft.orderGroups;
		if (groups.length === 0) throw new Error(`Preset "${draft.name}" has no prompt order groups.`);
		const options = groups.map((group, index) => this.#groupLabel(group, index));
		const choice = await ctx.ui.select(`SillyTavern order groups: "${draft.name}"`, options);
		if (choice === undefined) return;
		const index = options.indexOf(choice);
		if (index < 0) throw new Error("The selected order group is not available.");
		draft.selectedOrderIndex = index;
		this.#storeDraft(id, draft);
		notify(ctx, `draft group set to ${index + 1}/${groups.length} for "${draft.name}". Use /sillytavern save ${id} to persist.`, "info");
	}

	async #editPrompts(id, ctx) {
		while (true) {
			const draft = await this.#draft(id);
			const group = this.#selectedOrderGroup(draft);
			const groupIndex = draft.orderGroups.indexOf(group);
			const options = ["Add prompt"];
			if (group !== undefined) {
				const byIdentifier = new Map(draft.prompts.map((prompt) => [prompt.identifier, prompt]));
				for (const [index, entry] of group.entries.entries()) {
					const prompt = byIdentifier.get(entry.identifier);
					if (prompt === undefined) {
						options.push(`Prompt ${index + 1}: ${entry.identifier} [missing]`);
						continue;
					}
					const flags = [prompt.role];
					if (prompt.marker) flags.push("marker");
					if (prompt.enabled === false || entry.enabled === false) flags.push("disabled");
					options.push(`Prompt ${index + 1}: ${prompt.name} [${flags.join(", ")}]`);
				}
			}
			options.push("Back");
			const choice = await ctx.ui.select(`SillyTavern prompts: "${draft.name}"`, options);
			if (choice === undefined || choice === "Back") return;
			if (choice === "Add prompt") {
				const identifier = `custom-${randomUUID().slice(0, 8)}`;
				const prompt = {
					identifier,
					name: "New prompt",
					role: "system",
					content: "",
					marker: false,
					systemPrompt: true,
					injectionPosition: 0,
					injectionDepth: 4,
					injectionOrder: 100,
					enabled: true,
				};
				draft.prompts = [...draft.prompts, prompt];
				if (draft.orderGroups.length === 0) {
					draft.orderGroups = [{ characterId: null, entries: [{ identifier, enabled: true }] }];
					draft.selectedOrderIndex = 0;
				} else {
					draft.orderGroups = draft.orderGroups.map((item, index) =>
						index === groupIndex ? { ...item, entries: [...item.entries, { identifier, enabled: true }] } : item,
					);
				}
				this.#storeDraft(id, draft);
				notify(ctx, `added prompt "${identifier}" to the current group of "${draft.name}" draft.`, "info");
				continue;
			}
			const optionIndex = options.indexOf(choice);
			if (optionIndex < 1 || optionIndex - 1 >= (group?.entries.length ?? 0)) continue;
			await this.#editPrompt(id, group.entries[optionIndex - 1].identifier, ctx);
		}
	}

	async #editPrompt(id, identifier, ctx) {
		while (true) {
			const draft = await this.#draft(id);
			const snapshot = draft.prompts.find((item) => item.identifier === identifier);
			if (snapshot === undefined) return;
			const options = ["Edit name", "Edit content", "Set role"];
			if (!snapshot.marker) options.push("Toggle enabled in this group");
			options.push("Move up", "Move down");
			if (identifier.startsWith("custom-")) options.push("Remove prompt");
			options.push("Back");
			const choice = await ctx.ui.select(`SillyTavern prompt: "${snapshot.name}"`, options);
			if (choice === undefined || choice === "Back") return;
			const group = this.#selectedOrderGroup(draft);
			if (choice === "Edit name") {
				const entered = await ctx.ui.input("Prompt name", snapshot.name);
				if (entered === undefined) continue;
				if (entered.trim() === "") {
					notify(ctx, "the prompt name cannot be empty.", "warning");
					continue;
				}
				snapshot.name = entered.trim();
				this.#storeDraft(id, draft);
				notify(ctx, `draft updated for "${draft.name}": prompt name changed.`, "info");
			} else if (choice === "Edit content") {
				const entered = await ctx.ui.editor(`Edit prompt content: ${snapshot.name}`, snapshot.content);
				if (entered === undefined) continue;
				snapshot.content = String(entered);
				this.#storeDraft(id, draft);
				notify(ctx, `draft updated for "${draft.name}": prompt content changed.`, "info");
			} else if (choice === "Set role") {
				const role = await ctx.ui.select(`Prompt role: "${snapshot.name}"`, ["system", "user", "assistant"]);
				if (role === undefined) continue;
				snapshot.role = role;
				this.#storeDraft(id, draft);
				notify(ctx, `draft updated for "${draft.name}": prompt role is ${role}.`, "info");
			} else if (choice === "Toggle enabled in this group") {
				const entry = group?.entries.find((item) => item.identifier === identifier);
				if (entry === undefined) {
					notify(ctx, "this prompt is not present in the selected order group.", "warning");
					continue;
				}
				entry.enabled = !entry.enabled;
				this.#storeDraft(id, draft);
				notify(ctx, `draft updated for "${draft.name}": "${snapshot.name}" is ${entry.enabled ? "enabled" : "disabled"} in this group.`, "info");
			} else if (choice === "Move up" || choice === "Move down") {
				const entryIndex = group?.entries.findIndex((item) => item.identifier === identifier) ?? -1;
				const target = entryIndex + (choice === "Move up" ? -1 : 1);
				if (entryIndex < 0 || target < 0 || target >= group.entries.length) {
					notify(ctx, `"${snapshot.name}" cannot move ${choice === "Move up" ? "up" : "down"} again in this group.`, "warning");
					continue;
				}
				const entries = [...group.entries];
				const moved = entries[entryIndex];
				entries[entryIndex] = entries[target];
				entries[target] = moved;
				const groupIndex = draft.orderGroups.indexOf(group);
				draft.orderGroups = draft.orderGroups.map((item, index) =>
					index === groupIndex ? { ...item, entries } : item,
				);
				this.#storeDraft(id, draft);
				notify(ctx, `moved "${snapshot.name}" ${choice === "Move up" ? "up" : "down"} in the current group of "${draft.name}" draft.`, "info");
			} else if (choice === "Remove prompt") {
				const accepted = await ctx.ui.confirm(
					"Remove custom prompt?",
					`Remove "${snapshot.name}" from the "${draft.name}" draft?`,
				);
				if (!accepted) continue;
				draft.prompts = draft.prompts.filter((item) => item.identifier !== identifier);
				draft.orderGroups = draft.orderGroups.map((item) => ({
					...item,
					entries: item.entries.filter((entry) => entry.identifier !== identifier),
				}));
				this.#storeDraft(id, draft);
				notify(ctx, `removed custom prompt "${snapshot.name}" from the "${draft.name}" draft.`, "info");
				return;
			}
		}
	}

	async #editSampling(id, ctx) {
		const fieldOptions = [...NUMERIC_FIELDS.values()];
		while (true) {
			const draft = await this.#draft(id);
			const options = [
				...fieldOptions.map((field) => `${field.label} (current: ${formatNumber(draft.params[field.param])})`),
				`Apply temperature (${booleanText(draft.apply.temperature)})`,
				`Apply max output tokens (${booleanText(draft.apply.maxTokens)})`,
				"Back",
			];
			const choice = await ctx.ui.select(`SillyTavern sampling: "${draft.name}"`, options);
			if (choice === undefined || choice === "Back") return;
			if (choice.startsWith("Apply temperature (")) {
				try {
					await this.#applyEditField(id, ["apply-temperature", draft.apply.temperature ? "off" : "on"], ctx);
				} catch (error) {
					notify(ctx, error.message, "warning");
				}
				continue;
			}
			if (choice.startsWith("Apply max output tokens (")) {
				try {
					await this.#applyEditField(id, ["apply-max-tokens", draft.apply.maxTokens ? "off" : "on"], ctx);
				} catch (error) {
					notify(ctx, error.message, "warning");
				}
				continue;
			}
			const field = fieldOptions.find((item) => choice.startsWith(`${item.label} (`));
			if (field === undefined) continue;
			const entered = await ctx.ui.input(`Set ${field.label} (blank clears)`, formatNumber(draft.params[field.param]));
			if (entered === undefined) continue;
			try {
				await this.#applyNumericField(id, field, String(entered), ctx);
			} catch (error) {
				notify(ctx, error.message, "warning");
			}
		}
	}

	async #editMacros(id, ctx) {
		while (true) {
			const draft = await this.#draft(id);
			const options = [
				`{{user}} macro (current: ${draft.macros.user === "" ? "unset" : draft.macros.user})`,
				`{{char}} macro (current: ${draft.macros.char === "" ? "unset" : draft.macros.char})`,
				"Back",
			];
			const choice = await ctx.ui.select(`SillyTavern macros: "${draft.name}"`, options);
			if (choice === undefined || choice === "Back") return;
			const key = choice.startsWith("{{user}}") ? "user" : "char";
			const entered = await ctx.ui.input(`Set {{${key}}} macro (blank clears)`, draft.macros[key]);
			if (entered === undefined) continue;
			await this.#applyEditField(id, [key, String(entered)], ctx);
		}
	}
}
