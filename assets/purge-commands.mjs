import { DEFAULT_PROMPT_TEXT } from "./purge-policy.mjs";
import { isValidRuleId } from "./purge-rules.mjs";
import { isValidSkillName } from "./purge-skills.mjs";

export const PURGE_COMMAND_VALUES = Object.freeze([
	"on",
	"off",
	"status",
	"show",
	"edit",
	"reset",
	"audit",
	"rules",
	"skills",
	"help",
]);

export const PURGE_USAGE = [
	"Usage: /purge on|off|status|show|edit|reset|audit [count]|rules ...|skills ...|help",
	"  on      explicitly enable injection, tail boost and bounded refusal retry for this home",
	"  off     disable all purge side effects for this home while keeping prompt-inject.md",
	"  status  show effective switches and home-local state paths",
	"  show    display the current prompt-inject.md body or the default preview",
	"  edit    edit prompt-inject.md in the pi TUI editor",
	"  reset   restore prompt-inject.md to the built-in default",
	"  audit   show recent JSONL audit records, newest first (default 20, max 500)",
	"  rules   list|show <id>|create <id>|edit <id>|enable <id>|disable <id>|delete <id> [--confirm]",
	"  skills  list|import <path>|delete <id> [--confirm]; no arguments opens the TUI menu when available",
].join("\n");

const RULE_MENU_OPTIONS = Object.freeze([
	"List rules",
	"Create rule",
	"Show rule",
	"Edit rule",
	"Enable or disable rule",
	"Delete rule",
	"Back",
]);

const SKILL_MENU_OPTIONS = Object.freeze([
	"List skills",
	"Import skill",
	"Delete imported skill",
	"Back",
]);

function notify(ctx, message, level = "info") {
	ctx?.ui?.notify?.(message, level);
}

function switchLabel(value) {
	return value === true ? "on" : "off";
}

function requireNoArguments(tokens) {
	if (tokens.length > 0) throw new Error(`unexpected argument: ${tokens.join(" ")}`);
}

function requireSingle(tokens, label) {
	if (tokens.length !== 1) throw new Error(`${label} requires exactly one argument`);
	return tokens[0];
}

function joinPathTokens(tokens) {
	let value = tokens.join(" ");
	if (value.length >= 2) {
		const first = value[0];
		const last = value[value.length - 1];
		if ((first === "\"" && last === "\"") || (first === "'" && last === "'")) value = value.slice(1, -1);
	}
	return value;
}

function canUse(ctx, method) {
	return ctx?.hasUI !== false && typeof ctx?.ui?.[method] === "function";
}

function ruleChoiceLabel(item) {
	return `${item.id} (${item.enabled ? "enabled" : "disabled"})`;
}

export function formatPurgeStatus(status) {
	const promptState = status.prompt.exists ? `${status.prompt.chars} chars` : "not written";
	return [
		`Purge status: ${status.settings.enabled ? "enabled" : "disabled"}`,
		"Effective switches:",
		`  injection: ${switchLabel(status.effective.injection)} (first custom system-prompt section)`,
		`  boost: ${switchLabel(status.effective.boost)} (final system-prompt section)`,
		`  refusal-retry: ${switchLabel(status.effective.refusalRetry)} (max ${status.retry.limit} attempts after a refusal)`,
		"Paths:",
		`  state: ${status.paths.state}`,
		`  prompt: ${status.paths.prompt} (${promptState})`,
		`  audit: ${status.paths.audit}`,
	].join("\n");
}

export function formatPurgeAudit(rows) {
	if (!Array.isArray(rows) || rows.length === 0) return "Purge audit: no entries.";
	const lines = [`Purge audit (${rows.length} recent, newest first):`];
	for (const row of rows) {
		const { at, event, pid: _pid, ...data } = row ?? {};
		const details = Object.keys(data).length > 0 ? ` ${JSON.stringify(data)}` : "";
		lines.push(`${String(at ?? "unknown-time")} ${String(event ?? "unknown-event")}${details}`);
	}
	return lines.join("\n");
}

export function formatPurgeRules(items) {
	if (!Array.isArray(items) || items.length === 0) return "Purge rules: no rules.";
	const lines = [`Purge rules (${items.length}):`];
	for (const item of items) {
		lines.push(`  ${ruleChoiceLabel(item)} ${item.size} bytes ${item.path}`);
	}
	return lines.join("\n");
}

export function formatPurgeSkills(items) {
	if (!Array.isArray(items) || items.length === 0) return "Purge skill library: no home skills.";
	const managed = items.filter((item) => item.managed).length;
	const lines = [`Purge skill library (${items.length} home skills, ${managed} managed by purge):`];
	for (const item of items) {
		const ownership = item.managed ? "managed" : item.valid ? "home-only" : "invalid";
		const details = item.description ? ` - ${item.description}` : item.error ? ` - ${item.error}` : "";
		lines.push(`  ${item.id} [${item.kind}, ${ownership}]${details} ${item.path}`);
	}
	return lines.join("\n");
}

export class PurgeCommandController {
	#store;
	#rules;
	#skills;

	constructor(store, rules = null, skills = null) {
		this.#store = store;
		this.#rules = rules;
		this.#skills = skills;
	}

	async handle(args, ctx) {
		const tokens = String(args ?? "").trim().split(/\s+/).filter(Boolean);
		const action = (tokens.shift() ?? "help").toLowerCase();
		const rest = tokens;
		try {
			switch (action) {
				case "help":
				case "--help":
				case "-h":
					notify(ctx, PURGE_USAGE, "info");
					return { ok: true, usage: true };
				case "status": {
					requireNoArguments(rest);
					const status = this.#store.status();
					notify(ctx, formatPurgeStatus(status), "info");
					return { ok: true, status };
				}
				case "on": {
					requireNoArguments(rest);
					const status = this.#store.setEnabled(true);
					notify(
						ctx,
						`Purge enabled for ${this.#store.agentDir}: injection ${switchLabel(status.effective.injection)}, boost ${switchLabel(status.effective.boost)}, refusal retry ${switchLabel(status.effective.refusalRetry)} (max ${status.retry.limit}). This choice persists for this home without a host patch or restart.`,
						"info",
					);
					return { ok: true, status };
				}
				case "off": {
					requireNoArguments(rest);
					const status = this.#store.setEnabled(false);
					notify(ctx, `Purge disabled for ${this.#store.agentDir}: injection, boost and refusal retry are off. prompt-inject.md was kept.`, "info");
					return { ok: true, status };
				}
				case "show": {
					requireNoArguments(rest);
					const prompt = this.#store.readPrompt();
					if (!prompt.exists) {
						notify(ctx, `Purge prompt is not written yet (${prompt.path}).\nBuilt-in default preview:\n${DEFAULT_PROMPT_TEXT}`, "info");
						return { ok: true, exists: false, path: prompt.path };
					}
					if (prompt.content === "") {
						notify(ctx, `Purge prompt is empty (${prompt.path}); the injection body adds nothing.`, "info");
						return { ok: true, exists: true, path: prompt.path, content: "" };
					}
					notify(ctx, `Purge prompt (${prompt.path}):\n${prompt.content}`, "info");
					return { ok: true, exists: true, path: prompt.path, content: prompt.content };
				}
				case "edit": {
					requireNoArguments(rest);
					if (ctx?.hasUI === false || typeof ctx?.ui?.editor !== "function") {
						throw new Error("prompt editing requires the interactive pi TUI");
					}
					const prompt = this.#store.readPrompt();
					const edited = await ctx.ui.editor("Purge: edit prompt-inject.md", prompt.exists ? prompt.content : DEFAULT_PROMPT_TEXT);
					if (edited === undefined || edited === null) {
						notify(ctx, `Purge edit cancelled; ${prompt.path} was not changed.`, "info");
						return { ok: true, cancelled: true, path: prompt.path };
					}
					if (typeof edited !== "string") throw new Error("pi editor returned a non-text prompt");
					const saved = this.#store.editPrompt(edited);
					notify(ctx, `Purge prompt saved (${saved.chars} chars) to ${saved.path}.`, "info");
					return { ok: true, saved };
				}
				case "reset": {
					requireNoArguments(rest);
					const saved = this.#store.resetPrompt();
					notify(ctx, `Purge prompt reset to the built-in default at ${saved.path}.`, "info");
					return { ok: true, saved };
				}
				case "audit": {
					if (rest.length > 1) throw new Error("audit accepts at most one count");
					let limit = 20;
					if (rest.length === 1) {
						if (!/^\d+$/.test(rest[0]) || Number(rest[0]) < 1) throw new Error("audit count must be a positive integer");
						limit = Math.min(Number(rest[0]), 500);
					}
					const rows = this.#store.readAudit({ limit });
					notify(ctx, formatPurgeAudit(rows), "info");
					return { ok: true, rows };
				}
				case "rules":
					return await this.#handleRules(rest, ctx);
				case "skills":
					return await this.#handleSkills(rest, ctx);
				default:
					throw new Error(`unknown subcommand "${action}".\n${PURGE_USAGE}`);
			}
		} catch (error) {
			notify(ctx, `Purge command failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	#listRules(ctx) {
		const rules = this.#rules.list();
		notify(ctx, formatPurgeRules(rules), "info");
		return { ok: true, rules };
	}

	async #createRule(id, ctx) {
		if (!isValidRuleId(id)) throw new Error(`invalid rule id: ${id}`);
		if (!canUse(ctx, "editor")) throw new Error("rule creation requires the interactive pi TUI");
		const edited = await ctx.ui.editor(`Purge: new rule ${id}`, "");
		if (edited === undefined || edited === null) {
			notify(ctx, `Purge rule creation cancelled for "${id}".`, "info");
			return { ok: true, cancelled: true, id };
		}
		if (typeof edited !== "string") throw new Error("pi editor returned a non-text rule");
		const rule = this.#rules.create(id, edited);
		notify(ctx, `Created purge rule "${id}" (disabled, ${rule.size} bytes) at ${rule.path}. Enable it with /purge rules enable ${id}.`, "info");
		return { ok: true, rule };
	}

	async #editRule(id, ctx) {
		if (!canUse(ctx, "editor")) throw new Error("rule editing requires the interactive pi TUI");
		const current = this.#rules.read(id);
		const edited = await ctx.ui.editor(`Purge: edit rule ${id}`, current.content);
		if (edited === undefined || edited === null) {
			notify(ctx, `Purge rule edit cancelled; ${current.path} was not changed.`, "info");
			return { ok: true, cancelled: true, path: current.path };
		}
		if (typeof edited !== "string") throw new Error("pi editor returned a non-text rule");
		const rule = this.#rules.edit(id, edited);
		notify(ctx, `Purge rule "${id}" saved (${rule.size} bytes) to ${rule.path}.`, "info");
		return { ok: true, rule };
	}

	#showRule(id, ctx) {
		const rule = this.#rules.read(id);
		notify(ctx, `Purge rule "${id}" [${rule.enabled ? "enabled" : "disabled"}] (${rule.size} bytes, ${rule.path}):\n${rule.content}`, "info");
		return { ok: true, rule };
	}

	#toggleRule(id, enabled, ctx) {
		const rule = this.#rules.setEnabled(id, enabled);
		notify(ctx, `Purge rule "${id}" ${enabled ? "enabled" : "disabled"} at ${rule.path}. ${enabled ? "Its text is injected on the next run while purge is on." : "Its text will not be injected."}`, "info");
		return { ok: true, rule };
	}

	async #deleteRule(id, confirmed, ctx) {
		if (!isValidRuleId(id)) throw new Error(`invalid rule id: ${id}`);
		if (!confirmed) {
			if (!canUse(ctx, "confirm")) {
				throw new Error(`Deleting rule "${id}" requires explicit confirmation. Re-run with --confirm in non-interactive mode.`);
			}
			const accepted = await ctx.ui.confirm("Delete purge rule?", `Move rule "${id}" and its metadata to the OS trash?`);
			if (!accepted) {
				notify(ctx, `Purge rule delete cancelled for "${id}".`, "info");
				return { ok: true, cancelled: true, id };
			}
		}
		const deleted = this.#rules.delete(id);
		notify(ctx, `Deleted purge rule "${id}"; its document and metadata were moved to the OS trash.`, "info");
		return { ok: true, deleted };
	}

	async #chooseRule(ctx, title) {
		const items = this.#rules.list();
		if (items.length === 0) {
			notify(ctx, "Purge rules: no rules.", "info");
			return null;
		}
		const labels = items.map(ruleChoiceLabel);
		const choice = await ctx.ui.select(title, labels);
		if (choice === undefined || choice === null) return null;
		const index = labels.indexOf(choice);
		return index >= 0 ? items[index].id : null;
	}

	async #rulesMenu(ctx) {
		while (true) {
			const choice = await ctx.ui.select("Purge rules", RULE_MENU_OPTIONS);
			if (choice === undefined || choice === null || choice === "Back") return { ok: true, cancelled: true };
			if (choice === "List rules") {
				this.#listRules(ctx);
				continue;
			}
			if (choice === "Create rule") {
				const entered = await ctx.ui.input("Purge rule id (letters, digits, dot, underscore or dash)", "");
				if (entered === undefined || entered === null || String(entered).trim() === "") {
					notify(ctx, "Purge rule creation cancelled.", "info");
					continue;
				}
				const id = String(entered).trim();
				if (!isValidRuleId(id)) {
					notify(ctx, `Purge command failed: invalid rule id: ${id}`, "error");
					continue;
				}
				await this.handle(`rules create ${id}`, ctx);
				continue;
			}
			if (choice === "Show rule") {
				const id = await this.#chooseRule(ctx, "Choose a purge rule to show");
				if (id !== null) await this.handle(`rules show ${id}`, ctx);
				continue;
			}
			if (choice === "Edit rule") {
				const id = await this.#chooseRule(ctx, "Choose a purge rule to edit");
				if (id !== null) await this.handle(`rules edit ${id}`, ctx);
				continue;
			}
			if (choice === "Enable or disable rule") {
				const id = await this.#chooseRule(ctx, "Choose a purge rule to enable or disable");
				if (id !== null) {
					const item = this.#rules.list().find((rule) => rule.id === id);
					await this.handle(`rules ${item?.enabled ? "disable" : "enable"} ${id}`, ctx);
				}
				continue;
			}
			if (choice === "Delete rule") {
				const id = await this.#chooseRule(ctx, "Choose a purge rule to delete");
				if (id !== null) await this.handle(`rules delete ${id}`, ctx);
				continue;
			}
			notify(ctx, `Purge command failed: unknown rule menu choice "${choice}"`, "error");
		}
	}

	async #handleRules(tokens, ctx) {
		if (this.#rules === null) throw new Error("purge rules are not available in this controller");
		if (tokens.length === 0 || (tokens.length === 1 && tokens[0].toLowerCase() === "menu")) {
			if (canUse(ctx, "select")) return await this.#rulesMenu(ctx);
			return this.#listRules(ctx);
		}
		const rest = [...tokens];
		const action = rest.shift().toLowerCase();
		switch (action) {
			case "list": {
				requireNoArguments(rest);
				return this.#listRules(ctx);
			}
			case "show": {
				const id = requireSingle(rest, "rules show");
				return this.#showRule(id, ctx);
			}
			case "create":
			case "new":
			case "add": {
				const id = requireSingle(rest, "rules create");
				return await this.#createRule(id, ctx);
			}
			case "edit": {
				const id = requireSingle(rest, "rules edit");
				return await this.#editRule(id, ctx);
			}
			case "enable": {
				const id = requireSingle(rest, "rules enable");
				return this.#toggleRule(id, true, ctx);
			}
			case "disable": {
				const id = requireSingle(rest, "rules disable");
				return this.#toggleRule(id, false, ctx);
			}
			case "delete":
			case "remove": {
				let confirmed = false;
				const ids = [];
				for (const token of rest) {
					if (token === "--confirm") confirmed = true;
					else if (token.startsWith("--")) throw new Error(`unknown rules delete option: ${token}`);
					else ids.push(token);
				}
				const id = requireSingle(ids, "rules delete");
				return await this.#deleteRule(id, confirmed, ctx);
			}
			default:
				throw new Error(`unknown rules subcommand "${action}". Use /purge rules list|show|create|edit|enable|disable|delete or /purge rules for the TUI menu.`);
		}
	}

	#listSkills(ctx) {
		const skills = this.#skills.listSkills();
		notify(ctx, formatPurgeSkills(skills), "info");
		return { ok: true, skills };
	}

	#importSkill(sourcePath, ctx) {
		const result = this.#skills.importPath(sourcePath);
		const ids = result.imported.map((item) => item.id).join(", ");
		notify(
			ctx,
			`Imported ${result.imported.length} personal skill${result.imported.length === 1 ? "" : "s"} into ${this.#skills.skillsRoot}: ${ids}. Only validated regular skill files were installed; project and global skills were not touched.`,
			"info",
		);
		return { ok: true, ...result };
	}

	async #deleteSkill(id, confirmed, ctx) {
		if (!isValidSkillName(id)) throw new Error(`invalid skill id: ${id}`);
		if (!confirmed) {
			if (!canUse(ctx, "confirm")) {
				throw new Error(`Deleting home skill "${id}" requires explicit confirmation. Re-run with --confirm in non-interactive mode.`);
			}
			const accepted = await ctx.ui.confirm(
				"Delete personal skill?",
				`Move the purge-managed home skill "${id}" to the OS trash? Other home, project and global skills are untouched.`,
			);
			if (!accepted) {
				notify(ctx, `Purge skill delete cancelled for "${id}".`, "info");
				return { ok: true, cancelled: true, id };
			}
		}
		const deleted = this.#skills.deleteSkill(id);
		notify(ctx, `Deleted personal skill "${id}"; its managed home bundle was moved to the OS trash.`, "info");
		return { ok: true, deleted };
	}

	async #skillsMenu(ctx) {
		while (true) {
			const choice = await ctx.ui.select("Purge skills", SKILL_MENU_OPTIONS);
			if (choice === undefined || choice === null || choice === "Back") return { ok: true, cancelled: true };
			if (choice === "List skills") {
				this.#listSkills(ctx);
				continue;
			}
			if (choice === "Import skill") {
				const entered = await ctx.ui.input("Purge skill folder, ZIP, TAR or TGZ path", "");
				if (entered === undefined || entered === null || String(entered).trim() === "") {
					notify(ctx, "Purge skill import cancelled.", "info");
					continue;
				}
				try {
					this.#importSkill(String(entered).trim(), ctx);
				} catch (error) {
					notify(ctx, `Purge command failed: ${error instanceof Error ? error.message : String(error)}`, "error");
				}
				continue;
			}
			if (choice === "Delete imported skill") {
				const managed = this.#skills.listSkills().filter((item) => item.managed);
				if (managed.length === 0) {
					notify(ctx, "Purge skill library has no purge-managed home skills to delete.", "info");
					continue;
				}
				const labels = managed.map((item) => `${item.id} (${item.description || "no description"})`);
				const selected = await ctx.ui.select("Purge skills: Choose a managed home skill to delete", labels);
				if (selected === undefined || selected === null) continue;
				const index = labels.indexOf(selected);
				if (index >= 0) await this.handle(`skills delete ${managed[index].id}`, ctx);
				continue;
			}
			notify(ctx, `Purge command failed: unknown skills menu choice "${choice}"`, "error");
		}
	}

	async #handleSkills(tokens, ctx) {
		if (this.#skills === null) throw new Error("the purge skill library is not available in this controller");
		if (tokens.length === 0 || (tokens.length === 1 && tokens[0].toLowerCase() === "menu")) {
			if (canUse(ctx, "select")) return await this.#skillsMenu(ctx);
			return this.#listSkills(ctx);
		}
		const rest = [...tokens];
		const action = rest.shift().toLowerCase();
		switch (action) {
			case "list": {
				requireNoArguments(rest);
				return this.#listSkills(ctx);
			}
			case "import": {
				let sourcePath;
				if (rest.length === 0) {
					if (!canUse(ctx, "input")) {
						throw new Error("skill import requires a folder or archive path. Use /purge skills import <path> in non-interactive mode.");
					}
					const entered = await ctx.ui.input("Purge skill folder, ZIP, TAR or TGZ path", "");
					if (entered === undefined || entered === null || String(entered).trim() === "") {
						notify(ctx, "Purge skill import cancelled.", "info");
						return { ok: true, cancelled: true };
					}
					sourcePath = String(entered).trim();
				} else {
					sourcePath = joinPathTokens(rest);
					if (sourcePath.trim() === "") throw new Error("skills import requires a non-empty path");
				}
				return this.#importSkill(sourcePath, ctx);
			}
			case "delete":
			case "remove": {
				let confirmed = false;
				const ids = [];
				for (const token of rest) {
					if (token === "--confirm") confirmed = true;
					else if (token.startsWith("--")) throw new Error(`unknown skills delete option: ${token}`);
					else ids.push(token);
				}
				const id = requireSingle(ids, "skills delete");
				return await this.#deleteSkill(id, confirmed, ctx);
			}
			default:
				throw new Error(`unknown skills subcommand "${action}". Use /purge skills list|import|delete or /purge skills for the TUI menu.`);
		}
	}
}
