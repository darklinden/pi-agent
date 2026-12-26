import { DEFAULT_PROMPT_TEXT } from "./purge-policy.mjs";

export const PURGE_COMMAND_VALUES = Object.freeze([
	"on",
	"off",
	"status",
	"show",
	"edit",
	"reset",
	"audit",
	"help",
]);

export const PURGE_USAGE = [
	"Usage: /purge on|off|status|show|edit|reset|audit [count]|help",
	"  on      explicitly enable injection, tail boost and bounded refusal retry for this home",
	"  off     disable all purge side effects for this home while keeping prompt-inject.md",
	"  status  show effective switches and home-local state paths",
	"  show    display the current prompt-inject.md body or the default preview",
	"  edit    edit prompt-inject.md in the pi TUI editor",
	"  reset   restore prompt-inject.md to the built-in default",
	"  audit   show recent JSONL audit records, newest first (default 20, max 500)",
].join("\n");

function notify(ctx, message, level = "info") {
	ctx?.ui?.notify?.(message, level);
}

function switchLabel(value) {
	return value === true ? "on" : "off";
}

function requireNoArguments(tokens) {
	if (tokens.length > 0) throw new Error(`unexpected argument: ${tokens.join(" ")}`);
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

export class PurgeCommandController {
	#store;

	constructor(store) {
		this.#store = store;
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
				default:
					throw new Error(`unknown subcommand "${action}".\n${PURGE_USAGE}`);
			}
		} catch (error) {
			notify(ctx, `Purge command failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	}
}
