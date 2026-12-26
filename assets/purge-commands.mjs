import {
	PURGE_MODE_IDS,
	PURGE_PRESETS,
	DEFAULT_PURGE_MODE,
	REDTEAM_MODE,
	normalizeModeId,
	sessionIdFromContext,
} from "./purge-mode.mjs";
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
	"preset",
	"audit",
	"rules",
	"skills",
	"backups",
	"usage",
	"revert",
	"prune",
	"help",
]);

const PRESET_ACTIONS = Object.freeze(["status", "list", "show", "use", "reset", "menu"]);

const PRESET_MENU_OPTIONS = Object.freeze([
	"Show preset status",
	"Choose a preset",
	"Show current persona",
	"Reset to standard",
	"Back",
]);

export const PURGE_USAGE = [
	"Usage: /purge on|off|status|show|edit|reset|preset ...|audit [count]|rules ...|skills ...|backups ...|usage|revert [id]|prune ...|help",
	"  on      explicitly enable injection, tail boost and bounded refusal retry for this home",
	"  off     disable all purge side effects for this home while keeping prompt-inject.md",
	"  status  show effective switches and home-local state paths",
	"  show    display the current prompt-inject.md body or the default preview",
	"  edit    edit prompt-inject.md in the pi TUI editor",
	"  reset   restore prompt-inject.md to the built-in default",
	"  preset status|list|show [id]|use <id>|reset|menu  inspect or explicitly select standard, unrestricted or redteam mode",
	"          redteam is explicit opt-in in this pi-jailbreak home: commander plan prompt, 64 catalog tools + 2 pi delegation helpers, and 23 bundled skills",
	"          personal skills take precedence; project/global external skills are hidden in redteam mode; /purge on only controls injection, boost and retry",
	"  audit   show recent JSONL audit records, newest first (default 20, max 500)",
	"  rules   list|show <id>|create <id>|edit <id>|enable <id>|disable <id>|delete <id> [--confirm]",
	"  skills  list|import <path>|delete <id> [--confirm]; no arguments opens the TUI menu when available",
	"  backups list|usage|menu; no arguments opens the TUI backup dialog when available",
	"  usage   report only marked snapshots owned by this pi-jailbreak home and their total bytes",
	"  revert [id]  restore a chosen owned snapshot, moving superseded files to OS trash; a safety snapshot is taken first",
	"  prune [keep-latest]  preview old owned snapshots beyond newest N (default 5); confirmation moves only them to OS trash",
	"  prune apply <confirmation> [keep-latest]  move only the exact planned snapshots after caller confirmation",
	"  help    show this help",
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

const BACKUP_MENU_OPTIONS = Object.freeze([
	"List owned snapshots",
	"Show usage",
	"Revert chosen snapshot",
	"Preview prune plan",
	"Back",
]);

export const PURGE_BACKUPS_TOOL_NAME = "purge_backups";

export const PURGE_BACKUPS_TOOL_PARAMETERS = Object.freeze({
	type: "object",
	properties: {
		action: {
			type: "string",
			enum: ["usage", "list", "plan_prune", "apply_prune", "revert"],
			description: "usage or list: inspect owned marked snapshots; plan_prune: read-only plan with confirmation token; apply_prune: move only the exact planned old snapshots after explicit user confirmation; revert: restore a chosen owned snapshot.",
		},
		keep_latest: {
			type: "integer",
			minimum: 0,
			maximum: 100,
			description: "plan_prune and apply_prune retention: keep the newest N owned snapshots (default 5). The same value must be used for planning and applying.",
		},
		confirmation: {
			type: "string",
			description: "Exact confirmation token returned by plan_prune for the currently planned snapshot set and retention policy.",
		},
		snapshot_id: {
			type: "string",
			description: "Owned marked snapshot id to restore with revert.",
		},
	},
	required: ["action"],
	additionalProperties: false,
});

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

function personaState(enabled, mode) {
	if (mode !== "unrestricted") return `off (${mode} mode)`;
	if (!enabled) return "off (purge is disabled)";
	return "on (first custom prompt section)";
}

function modeSource(mode) {
	if (mode.source === "session") return "session selection";
	if (mode.source === "home") return "home default";
	return "built-in default";
}

export function formatRedteamModeStatus(redteamStatus) {
	if (!redteamStatus) return "Redteam mode: unavailable (no redteam runtime attached).";
	const lines = [
		`Redteam mode: ${redteamStatus.active ? "active" : "inactive"} (effective ${redteamStatus.effective}; source ${redteamStatus.source}; home default ${redteamStatus.homeDefault})`,
	];
	if (redteamStatus.error) lines.push(`  mode warning: ${redteamStatus.error}`);
	lines.push(
		`  tools: ${redteamStatus.tools.catalog} catalog + ${redteamStatus.tools.piDelegation} pi delegation helpers = ${redteamStatus.tools.total}; registered ${redteamStatus.tools.registered}; ${redteamStatus.active ? "active in this session" : "dormant and guarded"}`,
		`  bundled skills: ${redteamStatus.skills.installed}/${redteamStatus.skills.bundled} installed at ${redteamStatus.skills.root} (${redteamStatus.skills.complete ? "complete" : "not synced until explicit redteam activation"})`,
		`  manifest: ${redteamStatus.skillManifest}; store: ${redteamStatus.storeRoot}`,
		"  scope: personal skills first, bundled redteam skills second; project and global external skills are hidden in redteam mode and bundled skills stay invisible in ordinary modes",
		"  boundary: pi-permission deny/ask, plan approval, pi-sandbox and OS permissions remain authoritative; no baseline bypass",
	);
	return lines.join("\n");
}

export function formatPurgeStatus(status, presetMode = null, redteamStatus = null) {
	const promptState = status.prompt.exists ? `${status.prompt.chars} chars` : "not written";
	const lines = [
		`Purge status: ${status.settings.enabled ? "enabled" : "disabled"}`,
		"Effective switches:",
		`  injection: ${switchLabel(status.effective.injection)} (first custom system-prompt section)`,
		`  boost: ${switchLabel(status.effective.boost)} (final system-prompt section)`,
		`  refusal-retry: ${switchLabel(status.effective.refusalRetry)} (max ${status.retry.limit} attempts after a refusal)`,
	];
	if (presetMode) {
		lines.push(
			`Preset mode: ${presetMode.selected} (${modeSource(presetMode)}; home default ${presetMode.homeDefault})`,
			`  persona: ${personaState(status.settings.enabled, presetMode.selected)}`,
		);
		if (redteamStatus) lines.push(formatRedteamModeStatus(redteamStatus).split("\n").map((line) => `  ${line}`).join("\n"));
	}
	lines.push(
		"Paths:",
		`  state: ${status.paths.state}`,
		`  prompt: ${status.paths.prompt} (${promptState})`,
	);
	if (presetMode) lines.push(`  preset: ${presetMode.path} (${presetMode.exists ? "written" : "not written"})`);
	lines.push(`  audit: ${status.paths.audit}`);
	return lines.join("\n");
}

export function formatPurgePresetStatus(mode, enabled, redteamStatus = null) {
	const lines = [
		"Purge preset status:",
		`  home default: ${mode.homeDefault}`,
		`  session: ${mode.selected} (${modeSource(mode)})`,
		`  persona: ${personaState(enabled, mode.selected)}`,
		`  mode file: ${mode.path} (${mode.exists ? "written" : "not written"})`,
		`  redteam tools: ${mode.selected === REDTEAM_MODE ? "active" : "off"} (explicit opt-in only)`,
		"  boundary: pi-permission deny/ask, plan approval and sandbox/OS permissions remain authoritative; prompt mode never disables them.",
	];
	if (redteamStatus) lines.push(formatRedteamModeStatus(redteamStatus));
	return lines.join("\n");
}

function presetList() {
	return PURGE_MODE_IDS.map((id) => PURGE_PRESETS[id]);
}

export function formatPurgePresetList(presets) {
	const lines = [`Purge presets (${presets.length} built-in):`];
	for (const preset of presets) lines.push(`  ${preset.id} [order ${preset.order}] - ${preset.description}`);
	return lines.join("\n");
}

export function formatPurgePresetDetails(preset, mode, enabled, redteamStatus = null) {
	const lines = [`Purge preset ${preset.id} (${preset.title}):`, `  ${preset.description}`, `  availability: built into pi-native purge; no host files are installed or patched`];
	if (preset.id === "unrestricted") {
		lines.push("  Reference-adapted compound persona:", preset.persona.trimEnd());
		lines.push("  Boundary mapping: reference hooksDenyBypass is not mapped. pi-permission deny/ask, plan approval, pi-sandbox and OS permissions remain authoritative.");
	} else if (preset.id === REDTEAM_MODE) {
		lines.push(
			"  Activation: explicit opt-in only through /purge preset use redteam or the preset menu; no baseline bypass and no automatic scanning.",
			"  Prompt: the commander plan role prompt is injected for root redteam sessions; children receive their own execution-role prompt from the RPC driver and remain leaves.",
			"  Tools: all 64 catalog names plus redteam_delegate and redteam_children are registered inactive and become active only in redteam sessions; stale or direct calls outside redteam mode are blocked.",
			"  Skills: exactly 23 bundled upstream runbooks are synced privately to <agentDir>/redteam/skills; personal <agentDir>/skills take precedence on name collisions; project and global external skills are hidden in redteam mode.",
			"  Boundary: pi-permission deny/ask, plan approval, pi-sandbox, OS permissions, manual authorization and upstream disclosure/license terms remain in force. /purge on only controls injection, boost and refusal retry.",
		);
		if (redteamStatus) lines.push(formatRedteamModeStatus(redteamStatus));
	} else {
		lines.push("  This preset adds no persona section and leaves the built-in pi prompt unchanged. Redteam tools and bundled skills stay off outside redteam mode.");
	}
	lines.push(`  Current selection for this session: ${mode.selected} (${modeSource(mode)}); persona ${personaState(enabled, mode.selected)}.`);
	return lines.join("\n");
}

function completion(value, label) {
	return { value, label };
}

export function completePurgeArgument(argumentPrefix) {
	const prefix = String(argumentPrefix ?? "");
	if (!/\s/.test(prefix)) {
		const items = PURGE_COMMAND_VALUES.filter((value) => value.startsWith(prefix)).map((value) => completion(value, value));
		return items.length > 0 ? items : null;
	}
	const tokens = prefix.trim().split(/\s+/);
	if (tokens[0].toLowerCase() !== "preset") return null;
	const endsWithSpace = /\s$/.test(prefix);
	if (tokens.length === 1) {
		if (!endsWithSpace) return null;
		return PRESET_ACTIONS.map((action) => completion(`preset ${action}`, action));
	}
	const action = tokens[1].toLowerCase();
	if (tokens.length === 2 && !endsWithSpace) {
		const items = PRESET_ACTIONS.filter((candidate) => candidate.startsWith(action)).map((candidate) => completion(`preset ${candidate}`, candidate));
		return items.length > 0 ? items : null;
	}
	if ((tokens.length === 2 && endsWithSpace) || (tokens.length === 3 && !endsWithSpace)) {
		if (!["show", "use"].includes(action)) return null;
		const typed = tokens[2]?.toLowerCase() ?? "";
		const items = PURGE_MODE_IDS.filter((id) => id.startsWith(typed)).map((id) => completion(`preset ${action} ${id}`, id));
		return items.length > 0 ? items : null;
	}
	return null;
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

export function formatPurgeBackupUsage(usage) {
	const count = usage.backups.length;
	return `Purge backups (${usage.root}): ${count} owned marked snapshot${count === 1 ? "" : "s"}, ${usage.totalBytes} bytes total.`;
}

export function formatPurgeBackupList(usage) {
	if (usage.backups.length === 0) return `Purge backups: no owned marked snapshots in ${usage.root}.`;
	const lines = [`Purge backups (${usage.backups.length} owned marked, newest first):`];
	for (const entry of usage.backups) lines.push(`  ${entry.id} ${entry.createdAt} ${entry.bytes} bytes`);
	lines.push(`  total: ${usage.totalBytes} bytes`);
	lines.push(`  root: ${usage.root}`);
	return lines.join("\n");
}

export function formatPurgePrunePlan(plan) {
	const lines = [
		`Purge prune plan (retain newest ${plan.keepLatest}, ${plan.retained.length} kept, ${plan.remove.length} old owned snapshot${plan.remove.length === 1 ? "" : "s"} to move to OS trash):`,
	];
	for (const entry of plan.retained) lines.push(`  keep ${entry.id} ${entry.createdAt} ${entry.bytes} bytes (${entry.reason})`);
	for (const entry of plan.remove) lines.push(`  move ${entry.id} ${entry.createdAt} ${entry.bytes} bytes to OS trash`);
	lines.push(`Owned snapshot bytes: ${plan.totalBytes}`);
	lines.push(`Confirmation required: ${plan.confirmation}`);
	lines.push("Preview only: no snapshots were moved.");
	return lines.join("\n");
}

function toolSuccess(text, details) {
	return { content: [{ type: "text", text }], details };
}

function toolFailure(error, extra = {}) {
	const code = typeof error?.code === "string" ? error.code : "PURGE_BACKUPS_ERROR";
	const message = error instanceof Error ? error.message : String(error);
	return {
		content: [{ type: "text", text: `Purge backups error (${code}): ${message}` }],
		details: { ...extra, ok: false, code, message },
		isError: true,
	};
}

export function createPurgeBackupsTool(snapshots) {
	return {
		name: PURGE_BACKUPS_TOOL_NAME,
		label: "Purge Owned Snapshots",
		description: "Inspect, restore or prune only marked snapshots owned by this pi-jailbreak home. usage/list are read-only. plan_prune is read-only and returns a token bound to the exact owned plan; apply_prune requires that token and explicit approval in the interactive pi TUI confirmation prompt, refuses headless contexts, moves only planned old owned snapshots to real OS trash, keeps newest N, never touches unmarked, user, other-home or other-directory files, and reports partial cancellation or failure. revert restores a chosen owned snapshot after taking a safety snapshot.",
		parameters: PURGE_BACKUPS_TOOL_PARAMETERS,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const args = params !== null && typeof params === "object" && !Array.isArray(params) ? params : {};
			const action = typeof args.action === "string" ? args.action.trim() : "";
			try {
				if (action === "usage" || action === "list") {
					const usage = snapshots.usage();
					return toolSuccess(action === "usage" ? formatPurgeBackupUsage(usage) : formatPurgeBackupList(usage), usage);
				}
				if (action === "plan_prune") {
					const plan = snapshots.createPrunePlan({ keepLatest: args.keep_latest });
					return toolSuccess(
						`Purge prune plan: retain ${plan.retained.length}, move ${plan.remove.length} old owned snapshot(s) to OS trash. Show this plan to the user and ask whether to proceed; apply_prune with keep_latest ${plan.keepLatest} and confirmation ${plan.confirmation} will then require the user's explicit approval in the pi TUI before moving anything.`,
						plan,
					);
				}
				if (action === "apply_prune") {
					const confirmation = args.confirmation;
					if (typeof confirmation !== "string" || confirmation.trim() === "") {
						const error = new Error("Prune apply requires the exact confirmation token returned by its read-only plan.");
						error.code = "PURGE_CONFIRMATION_REQUIRED";
						return toolFailure(error);
					}
					const plan = snapshots.createPrunePlan({ keepLatest: args.keep_latest });
					if (confirmation !== plan.confirmation) {
						const error = new Error("The owned snapshot set or retention policy changed after preview; create and confirm a new prune plan.");
						error.code = "PURGE_CONFIRMATION_MISMATCH";
						return toolFailure(error);
					}
					if (plan.remove.length > 0) {
						if (ctx?.hasUI === false || typeof ctx?.ui?.confirm !== "function") {
							const error = new Error("apply_prune requires explicit user confirmation through the interactive pi TUI; no snapshots were moved. Show plan_prune and ask the user to confirm a prune in the TUI.");
							error.code = "PURGE_CONFIRMATION_REQUIRED";
							return toolFailure(error, { status: "not_started", removed: [], remaining: plan.remove.map((entry) => entry.id) });
						}
						const accepted = await ctx.ui.confirm(
							"Prune old owned purge snapshots?",
							`Retain the newest ${plan.keepLatest} owned snapshot(s) and move only the ${plan.remove.length} planned old owned snapshot(s) to the real OS trash? Unmarked, user, other-home and other-directory files are never touched. Confirmation token: ${plan.confirmation}`,
						);
						if (accepted !== true) {
							const error = new Error("The user declined the prune confirmation; no snapshots were moved.");
							error.code = "PURGE_CONFIRMATION_DECLINED";
							return toolFailure(error, { status: "cancelled", removed: [], remaining: plan.remove.map((entry) => entry.id) });
						}
					}
					const result = await snapshots.applyPrune({
						keepLatest: args.keep_latest,
						confirmation,
						signal,
					});
					if (result.status === "failed") {
						const error = new Error(result.failed.message);
						error.code = result.failed.code;
						return toolFailure(error, result);
					}
					const text =
						result.status === "cancelled"
							? `Purge prune cancelled: ${result.removed.length} owned snapshot(s) moved to OS trash, ${result.remaining.length} left in place.`
							: `Purge prune completed: ${result.removed.length} owned snapshot(s) moved to OS trash.`;
					return toolSuccess(text, result);
				}
				if (action === "revert") {
					const result = await snapshots.revert(args.snapshot_id);
					const text =
						result.status === "unchanged"
							? `Purge snapshot ${result.id} already matches live owned state; no files changed.`
							: `Restored purge snapshot ${result.id}: ${result.restored.length} owned file(s) restored, ${result.removed.length} newer owned file(s) moved to OS trash. Safety snapshot: ${result.safetySnapshot}`;
					return toolSuccess(text, result);
				}
				throw Object.assign(new Error("action must be one of usage, list, plan_prune, apply_prune or revert"), { code: "PURGE_UNKNOWN_ACTION" });
			} catch (error) {
				return toolFailure(error);
			}
		},
	};
}

export class PurgeCommandController {
	#store;
	#rules;
	#skills;
	#snapshots;
	#redteam;
	#getPi;

	constructor(store, rules = null, skills = null, snapshots = null, options = {}) {
		this.#store = store;
		this.#rules = rules;
		this.#skills = skills;
		this.#snapshots = snapshots ?? store?.snapshots ?? null;
		this.#redteam = options.redteam ?? null;
		this.#getPi = options.getPi ?? (() => null);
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
					const mode = this.#store.modeStatus(sessionIdFromContext(ctx));
					const redteam = this.#redteam?.inspectStatus(ctx) ?? null;
					notify(ctx, formatPurgeStatus(status, mode, redteam), "info");
					return { ok: true, status, mode, redteam };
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
				case "preset":
					return await this.#handlePreset(rest, ctx);
				case "backups":
					return await this.#handleBackups(rest, ctx);
				case "usage": {
					requireNoArguments(rest);
					const usage = this.#requireSnapshots().usage();
					notify(ctx, formatPurgeBackupUsage(usage), "info");
					return { ok: true, usage };
				}
				case "revert":
					return await this.#handleRevert(rest, ctx);
				case "prune":
					return await this.#handlePrune(rest, ctx);
				default:
					throw new Error(`unknown subcommand "${action}".\n${PURGE_USAGE}`);
			}
		} catch (error) {
			notify(ctx, `Purge command failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}

	#presetStatus(ctx) {
		const status = this.#store.status();
		const mode = this.#store.modeStatus(sessionIdFromContext(ctx));
		const redteam = this.#redteam?.inspectStatus(ctx) ?? null;
		notify(ctx, formatPurgePresetStatus(mode, status.settings.enabled, redteam), "info");
		return { ok: true, mode, status, redteam };
	}

	#presetList(ctx) {
		const presets = presetList();
		notify(ctx, formatPurgePresetList(presets), "info");
		return { ok: true, presets };
	}

	#showPreset(name, ctx) {
		const id = normalizeModeId(name);
		if (id === null) throw new Error(`unknown preset "${name}". Available presets: ${PURGE_MODE_IDS.join(", ")}.`);
		const status = this.#store.status();
		const mode = this.#store.modeStatus(sessionIdFromContext(ctx));
		const preset = PURGE_PRESETS[id];
		const redteam = this.#redteam?.inspectStatus(ctx) ?? null;
		notify(ctx, formatPurgePresetDetails(preset, mode, status.settings.enabled, redteam), "info");
		return { ok: true, preset, mode, redteam };
	}

	#presetLabel(id) {
		if (id === DEFAULT_PURGE_MODE) return `${id} (default, no persona)`;
		if (id === REDTEAM_MODE) return `${id} (explicit opt-in: 64 catalog tools + 2 pi helpers + 23 bundled skills)`;
		return `${id} (operator-intent-first persona)`;
	}

	async #choosePreset(ctx, title) {
		const labels = PURGE_MODE_IDS.map((id) => this.#presetLabel(id));
		const choice = await ctx.ui.select(title, labels);
		if (choice === undefined || choice === null) return null;
		const index = labels.indexOf(choice);
		return index >= 0 ? PURGE_MODE_IDS[index] : null;
	}

	async #applyPreset(name, ctx, reset) {
		const id = normalizeModeId(name);
		if (id === null) throw new Error(`unknown preset "${name}". Available presets: ${PURGE_MODE_IDS.join(", ")}.`);
		const syncedSkills = id === REDTEAM_MODE && this.#redteam ? this.#redteam.ensureBundledSkills() : null;
		const skillsRepaired = syncedSkills?.written ?? [];
		const attributionRepaired = syncedSkills?.attributionWritten ?? [];
		const session = sessionIdFromContext(ctx);
		const result = this.#store.selectMode(id, session);
		if (this.#redteam) this.#redteam.syncTools(this.#getPi(), ctx);
		const boundary = "pi-permission deny/ask, plan approval, sandbox and OS boundaries are unchanged.";
		const redteam = this.#redteam?.inspectStatus(ctx) ?? null;
		if (!result.changed) {
			const repairedCount = skillsRepaired.length + attributionRepaired.length;
			let reloaded = false;
			let reloadRequired = false;
			if (repairedCount > 0 && typeof ctx?.reload === "function") {
				try {
					await ctx.reload();
					reloaded = true;
				} catch {
					reloadRequired = true;
				}
			}
			const files = repairedCount > 0
				? `restored ${repairedCount} drifted bundled file${repairedCount === 1 ? "" : "s"} (${skillsRepaired.length} skill, ${attributionRepaired.length} attribution)`
				: "no files changed";
			notify(ctx, `Purge preset already ${id} for session "${session}"; ${files}. ${boundary}`, "info");
			return {
				ok: true,
				changed: false,
				previous: result.previous,
				mode: result.mode,
				redteam,
				skillsRepaired: [...skillsRepaired],
				attributionRepaired: [...attributionRepaired],
				reloaded,
				reloadRequired,
			};
		}
		const enabled = this.#store.readSettings().enabled;
		const scope = `for session "${session}"; it is also the home default for sessions without an explicit choice`;
		let persona;
		if (id === "unrestricted") {
			persona = enabled ? "The unrestricted persona is active on the next run." : "The unrestricted persona becomes active after /purge on.";
		} else if (id === REDTEAM_MODE) {
			persona = "Redteam mode is active for this pi-jailbreak home: the commander plan prompt, 64 catalog redteam tools plus 2 pi delegation helpers, and 23 bundled skills are exposed only in redteam sessions. Personal skills keep precedence; project and global external skills are hidden. /purge on only controls injection, boost and refusal retry and is not required for redteam tools.";
		} else if (result.previous === REDTEAM_MODE) {
			persona = "Redteam tools and bundled skills are off in this session; the standard prompt has no purge persona.";
		} else {
			persona = "The unrestricted persona is off.";
		}
		notify(ctx, `Purge preset ${reset ? "reset to" : "set to"} ${id} ${scope}. ${persona} ${boundary}`, "info");
		let reloaded = false;
		let reloadRequired = false;
		if ((id === REDTEAM_MODE || result.previous === REDTEAM_MODE) && typeof ctx?.reload === "function") {
			try {
				await ctx.reload();
				reloaded = true;
			} catch {
				reloadRequired = true;
			}
		}
		return {
			ok: true,
			changed: true,
			previous: result.previous,
			mode: result.mode,
			redteam,
			skillsRepaired: [...skillsRepaired],
			attributionRepaired: [...attributionRepaired],
			reloaded,
			reloadRequired,
		};
	}

	async #presetMenu(ctx) {
		while (true) {
			const choice = await ctx.ui.select("Purge preset", PRESET_MENU_OPTIONS);
			if (choice === undefined || choice === null || choice === "Back") return { ok: true, cancelled: true };
			if (choice === "Show preset status") {
				this.#presetStatus(ctx);
				continue;
			}
			if (choice === "Choose a preset") {
				const id = await this.#choosePreset(ctx, "Choose a purge preset");
				if (id === null) {
					notify(ctx, "Purge preset selection cancelled.", "info");
					continue;
				}
				const applied = await this.#applyPreset(id, ctx, false);
				if (applied.reloaded || applied.reloadRequired) return applied;
				continue;
			}
			if (choice === "Show current persona") {
				const selected = this.#store.modeStatus(sessionIdFromContext(ctx)).selected;
				this.#showPreset(selected, ctx);
				continue;
			}
			if (choice === "Reset to standard") {
				const applied = await this.#applyPreset(DEFAULT_PURGE_MODE, ctx, true);
				if (applied.reloaded || applied.reloadRequired) return applied;
			}
		}
	}

	async #handlePreset(tokens, ctx) {
		if (tokens.length === 0) {
			if (canUse(ctx, "select")) return await this.#presetMenu(ctx);
			return this.#presetStatus(ctx);
		}
		const action = tokens[0].toLowerCase();
		const rest = tokens.slice(1);
		if (action === "status") {
			requireNoArguments(rest);
			return this.#presetStatus(ctx);
		}
		if (action === "list") {
			requireNoArguments(rest);
			return this.#presetList(ctx);
		}
		if (action === "show") {
			if (rest.length > 1) throw new Error("preset show accepts at most one mode id");
			if (rest.length === 1) return this.#showPreset(rest[0], ctx);
			return this.#showPreset(this.#store.modeStatus(sessionIdFromContext(ctx)).selected, ctx);
		}
		if (action === "use") {
			if (rest.length > 1) throw new Error(`preset ${action} accepts exactly one mode id`);
			if (rest.length === 1) return await this.#applyPreset(rest[0], ctx, false);
			if (!canUse(ctx, "select")) throw new Error(`preset ${action} requires a mode id in non-interactive mode: standard, unrestricted or redteam`);
			const id = await this.#choosePreset(ctx, "Choose a purge preset");
			if (id === null) {
				notify(ctx, "Purge preset selection cancelled.", "info");
				return { ok: true, cancelled: true };
			}
			return await this.#applyPreset(id, ctx, false);
		}
		if (action === "reset") {
			requireNoArguments(rest);
			return await this.#applyPreset(DEFAULT_PURGE_MODE, ctx, true);
		}
		if (action === "menu") {
			requireNoArguments(rest);
			if (!canUse(ctx, "select")) return this.#presetStatus(ctx);
			return await this.#presetMenu(ctx);
		}
		throw new Error(`unknown preset action "${action}". Use status, list, show, use, reset or menu.`);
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

	#requireSnapshots() {
		if (this.#snapshots === null) throw new Error("purge owned snapshots are not available in this controller");
		return this.#snapshots;
	}

	#listBackups(ctx) {
		const usage = this.#requireSnapshots().usage();
		notify(ctx, formatPurgeBackupList(usage), "info");
		return { ok: true, usage };
	}

	#showBackupUsage(ctx) {
		const usage = this.#requireSnapshots().usage();
		notify(ctx, formatPurgeBackupUsage(usage), "info");
		return { ok: true, usage };
	}

	async #revertSnapshot(id, ctx) {
		const result = await this.#requireSnapshots().revert(id);
		if (result.status === "unchanged") {
			notify(ctx, `Purge snapshot "${result.id}" already matches live owned state; no files changed.`, "info");
			return { ok: true, ...result };
		}
		notify(
			ctx,
			`Restored purge snapshot "${result.id}": ${result.restored.length} owned file(s) restored and ${result.removed.length} newer owned file(s) moved to OS trash. The preceding live state was saved as safety snapshot "${result.safetySnapshot}".`,
			"info",
		);
		return { ok: true, ...result };
	}

	async #chooseBackup(ctx, title) {
		const usage = this.#requireSnapshots().usage();
		if (usage.backups.length === 0) {
			notify(ctx, `Purge backups: no owned marked snapshots in ${usage.root}.`, "info");
			return null;
		}
		const labels = usage.backups.map((entry) => `${entry.id} (${entry.createdAt}, ${entry.bytes} bytes)`);
		const choice = await ctx.ui.select(title, labels);
		if (choice === undefined || choice === null) return null;
		const index = labels.indexOf(choice);
		return index >= 0 ? usage.backups[index].id : null;
	}

	async #backupsMenu(ctx) {
		while (true) {
			const choice = await ctx.ui.select("Purge backups", BACKUP_MENU_OPTIONS);
			if (choice === undefined || choice === null || choice === "Back") return { ok: true, cancelled: true };
			if (choice === "List owned snapshots") {
				this.#listBackups(ctx);
				continue;
			}
			if (choice === "Show usage") {
				this.#showBackupUsage(ctx);
				continue;
			}
			if (choice === "Revert chosen snapshot") {
				const id = await this.#chooseBackup(ctx, "Choose an owned purge snapshot to restore");
				if (id !== null) await this.#revertSnapshot(id, ctx);
				continue;
			}
			if (choice === "Preview prune plan") {
				await this.#handlePrune([], ctx);
				continue;
			}
			notify(ctx, `Purge command failed: unknown backup menu choice "${choice}"`, "error");
		}
	}

	async #handleBackups(tokens, ctx) {
		this.#requireSnapshots();
		if (tokens.length === 0 || (tokens.length === 1 && tokens[0].toLowerCase() === "menu")) {
			if (canUse(ctx, "select")) return await this.#backupsMenu(ctx);
			return this.#listBackups(ctx);
		}
		const rest = [...tokens];
		const action = rest.shift().toLowerCase();
		if (action === "list") {
			requireNoArguments(rest);
			return this.#listBackups(ctx);
		}
		if (action === "usage") {
			requireNoArguments(rest);
			return this.#showBackupUsage(ctx);
		}
		throw new Error(`unknown backups subcommand "${action}". Use /purge backups list|usage or /purge backups for the TUI menu.`);
	}

	async #handleRevert(tokens, ctx) {
		this.#requireSnapshots();
		if (tokens.length > 1) throw new Error("revert accepts at most one snapshot id");
		let id = tokens[0];
		if (id === undefined) {
			if (!canUse(ctx, "select")) {
				throw new Error("revert requires an owned snapshot id. Use /purge backups list to choose an owned marked snapshot.");
			}
			id = await this.#chooseBackup(ctx, "Choose an owned purge snapshot to restore");
			if (id === null) {
				notify(ctx, "Purge revert cancelled.", "info");
				return { ok: true, cancelled: true };
			}
		}
		return await this.#revertSnapshot(id, ctx);
	}

	#parseKeepLatest(tokens, label) {
		if (tokens.length > 1) throw new Error(`${label} accepts at most one keep-latest value`);
		if (tokens.length === 0) return undefined;
		if (!/^\d+$/.test(tokens[0])) throw new Error(`${label} keep-latest must be an integer from 0 through 100`);
		return Number(tokens[0]);
	}

	async #applyPrune(confirmation, keepLatest, ctx) {
		const result = await this.#requireSnapshots().applyPrune({ keepLatest, confirmation });
		if (result.status === "failed") {
			notify(
				ctx,
				`Purge prune failed after moving ${result.removed.length} owned snapshot(s): ${result.failed.id} (${result.failed.code}): ${result.failed.message} ${result.remaining.length} planned snapshot(s) remain listed in place.`,
				"error",
			);
			return { ok: false, error: result.failed.message, ...result };
		}
		if (result.status === "cancelled") {
			notify(
				ctx,
				`Purge prune cancelled: ${result.removed.length} owned snapshot(s) moved to OS trash, ${result.remaining.length} left in place. Cancellation stops before the next move.`,
				"info",
			);
			return { ok: true, cancelled: true, ...result };
		}
		notify(ctx, `Purge prune completed: ${result.removed.length} old owned snapshot(s) moved to OS trash; retained snapshots and unrelated files were not touched.`, "info");
		return { ok: true, ...result };
	}

	async #previewPrune(keepLatest, ctx, allowConfirmation) {
		const plan = this.#requireSnapshots().createPrunePlan({ keepLatest });
		notify(ctx, formatPurgePrunePlan(plan), "info");
		if (!allowConfirmation || !canUse(ctx, "confirm")) return { ok: true, plan };
		const accepted = await ctx.ui.confirm(
			"Prune old owned purge snapshots?",
			`Retain the newest ${plan.keepLatest} owned snapshot(s) and move only the ${plan.remove.length} planned old owned snapshot(s) to the real OS trash? Unmarked, user, other-home and other-directory files are never touched. Confirmation token: ${plan.confirmation}`,
		);
		if (!accepted) {
			notify(ctx, "Purge prune cancelled before moving anything.", "info");
			return { ok: true, cancelled: true, plan };
		}
		return await this.#applyPrune(plan.confirmation, plan.keepLatest, ctx);
	}

	async #handlePrune(tokens, ctx) {
		this.#requireSnapshots();
		if (tokens.length === 0) return await this.#previewPrune(undefined, ctx, true);
		const action = tokens[0].toLowerCase();
		const rest = tokens.slice(1);
		if (action === "plan" || action === "preview") {
			return await this.#previewPrune(this.#parseKeepLatest(rest, `prune ${action}`), ctx, false);
		}
		if (action === "apply" || action === "confirm") {
			if (rest.length === 0 || rest[0].trim() === "") throw new Error(`prune ${action} requires the exact confirmation token from its plan preview`);
			const keepLatest = this.#parseKeepLatest(rest.slice(1), `prune ${action}`);
			return await this.#applyPrune(rest[0], keepLatest, ctx);
		}
		return await this.#previewPrune(this.#parseKeepLatest(tokens, "prune"), ctx, true);
	}
}
