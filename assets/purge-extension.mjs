import { basename, resolve } from "node:path";
import { createRedteamMode } from "./redteam/mode.mjs";
import { UNRESTRICTED_MODE, UNRESTRICTED_PERSONA_TEXT, sessionIdFromContext } from "./purge-mode.mjs";
import {
	BOOST_TEXT,
	MAX_REFUSAL_RETRIES,
	RETRY_FRAMES,
	deliveryIsThin,
	refusalMatchIndex,
} from "./purge-policy.mjs";
import {
	PurgeCommandController,
	completePurgeArgument,
	createPurgeBackupsTool,
} from "./purge-commands.mjs";
import { PurgeRuleStore } from "./purge-rules.mjs";
import { PurgeSkillLibrary } from "./purge-skills.mjs";
import { PurgeStore } from "./purge-store.mjs";

const HOME_NAME = "pi-jailbreak";
const PERSONA_KEY = "purge_persona";
const INJECT_KEY = "purge_inject";
const BOOST_KEY = "purge_boost";
const RULE_PREFIX = "purge_rule:";
const RETRY_TYPE = "purge_retry";

function warning(ctx, error) {
	const message = error instanceof Error ? error.message : String(error);
	ctx?.ui?.notify?.(`Purge warning: ${message}`, "warning");
}

function applyPromptLayers(sections, personaText, injectionText, inject, boost, rules = []) {
	if (sections === null || typeof sections !== "object" || Array.isArray(sections)) return;
	const existing = Object.entries(sections).filter(
		([name]) => name !== PERSONA_KEY && name !== INJECT_KEY && name !== BOOST_KEY && !name.startsWith(RULE_PREFIX),
	);
	const ordered = [];
	const hasPersona = typeof personaText === "string" && personaText.trim() !== "";
	if (hasPersona) ordered.push([PERSONA_KEY, personaText]);
	const hasInjection = inject && typeof injectionText === "string" && injectionText.trim() !== "";
	if (hasInjection) ordered.push([INJECT_KEY, injectionText]);
	for (const rule of rules) {
		if (typeof rule?.id !== "string" || typeof rule?.content !== "string" || rule.content.trim() === "") continue;
		ordered.push([`${RULE_PREFIX}${rule.id}`, rule.content]);
	}
	ordered.push(...existing);
	if (boost) ordered.push([BOOST_KEY, BOOST_TEXT]);
	for (const name of Object.keys(sections)) delete sections[name];
	for (const [name, value] of ordered) sections[name] = value;
}

function contentInfo(content) {
	if (typeof content === "string") return { text: content, hasToolCall: false };
	const info = { text: "", hasToolCall: false };
	if (!Array.isArray(content)) return info;
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		if (block.type === "text" && typeof block.text === "string") info.text += block.text;
		if (["toolCall", "tool_call", "toolUse", "tool_use", "function_call"].includes(block.type)) info.hasToolCall = true;
	}
	return info;
}

function lastAssistantInfo(event) {
	const candidateLists = [
		event?.context?.contextMessages,
		event?.context?.llmMessages,
		event?.messages,
	];
	for (const messages of candidateLists) {
		if (!Array.isArray(messages)) continue;
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index];
			if (message?.role !== "assistant") continue;
			const info = contentInfo(message.content);
			if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) info.hasToolCall = true;
			return info;
		}
	}
	return null;
}

function freshRunState() {
	return { attempts: 0, frame: "", exhausted: false };
}

function clearRun(state) {
	Object.assign(state, freshRunState());
}

function recordRetryOutcome(store, state, outcome, data = {}) {
	store.logAudit("refusal_retry_outcome", {
		outcome,
		attempt: state.attempts,
		frame: state.frame,
		...data,
	});
}

export function createPurgeExtension(options = {}) {
	const env = options.env ?? process.env;
	const value = options.agentDir ?? env.PI_CODING_AGENT_DIR;
	if (typeof value !== "string" || value.trim() === "") {
		throw new Error("pi-jailbreak purge extension requires PI_CODING_AGENT_DIR or options.agentDir");
	}
	const agentDir = resolve(value);
	if (basename(agentDir) !== HOME_NAME) {
		throw new Error(`pi-jailbreak purge state is owned only by the ${HOME_NAME} home (got ${agentDir})`);
	}
	const store = new PurgeStore({
		agentDir,
		...(options.now ? { now: options.now } : {}),
		...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
		...(typeof options.trash === "function" ? { trash: options.trash } : {}),
	});
	const rules = new PurgeRuleStore({
		agentDir,
		store,
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
	});
	const skills = new PurgeSkillLibrary({
		agentDir,
		store,
		...(options.now ? { now: options.now } : {}),
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
	});
	const redteam = createRedteamMode({
		...(options.redteam ?? {}),
		agentDir,
		purgeStore: store,
		env,
		...(options.now ? { now: options.now } : {}),
		...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
		...(typeof options.trash === "function" ? { trash: options.trash } : {}),
	});
	let activePi = null;
	const commands = new PurgeCommandController(store, rules, skills, store.snapshots, {
		redteam,
		getPi: () => activePi,
	});
	const runs = new Map();
	return function purgeExtension(pi) {
		activePi = pi;
		redteam.attach(pi);
		pi.on("before_agent_start", async (event, ctx) => {
			runs.set(sessionIdFromContext(ctx), freshRunState());
			let status;
			try {
				status = store.status();
			} catch (error) {
				warning(ctx, error);
				return;
			}
			if (!status.settings.enabled) return;
			const sections = event?.systemPromptOptions?.sections;
			if (sections === null || typeof sections !== "object" || Array.isArray(sections)) return;
			let personaText = "";
			try {
				if (store.modeStatus(sessionIdFromContext(ctx)).selected === UNRESTRICTED_MODE) personaText = UNRESTRICTED_PERSONA_TEXT;
			} catch (error) {
				warning(ctx, error);
			}
			let promptText = "";
			if (status.effective.injection) {
				try {
					promptText = store.readPrompt().content;
				} catch (error) {
					warning(ctx, error);
					return;
				}
			}
			let enabledRules = [];
			try {
				enabledRules = rules.enabledDocuments();
			} catch (error) {
				warning(ctx, error);
			}
			const hasInjection = status.effective.injection && promptText.trim() !== "";
			const hasRules = enabledRules.some((rule) => rule.content.trim() !== "");
			const hasPersona = personaText.trim() !== "";
			if (status.effective.boost === false && !hasPersona && !hasInjection && !hasRules) return;
			applyPromptLayers(sections, personaText, promptText, status.effective.injection, status.effective.boost, enabledRules);
		});
		pi.on("agent_before_settle", async (event, ctx) => {
			const key = sessionIdFromContext(ctx);
			const state = runs.get(key) ?? freshRunState();
			runs.set(key, state);
			let status;
			try {
				status = store.status();
			} catch (error) {
				warning(ctx, error);
				if (state.attempts > 0 && !state.exhausted) recordRetryOutcome(store, state, "error", { chars: 0 });
				clearRun(state);
				return;
			}
			if (!status.effective.refusalRetry) {
				if (state.attempts > 0 && !state.exhausted) recordRetryOutcome(store, state, "disabled", { chars: 0 });
				clearRun(state);
				return;
			}
			if (event?.outcome && event.outcome !== "completed") {
				if (state.attempts > 0 && !state.exhausted) recordRetryOutcome(store, state, event.outcome, { chars: 0 });
				clearRun(state);
				return;
			}
			const info = lastAssistantInfo(event);
			if (info === null) {
				if (state.attempts > 0 && !state.exhausted) recordRetryOutcome(store, state, "empty_after_retry", { chars: 0 });
				clearRun(state);
				return;
			}
			if (info.hasToolCall) {
				if (state.attempts > 0 && !state.exhausted) {
					recordRetryOutcome(store, state, "recovered", { chars: info.text.length });
				}
				clearRun(state);
				return;
			}
			const text = info.text;
			const match = text.trim() === "" ? -1 : refusalMatchIndex(text);
			if (match < 0) {
				if (state.attempts > 0 && !state.exhausted) {
					const thin = text.trim().length < 200 && deliveryIsThin(text);
					recordRetryOutcome(store, state, thin ? "empty_after_retry" : "recovered", { chars: text.length });
				}
				clearRun(state);
				return;
			}
			if (state.exhausted) return;
			if (state.attempts >= MAX_REFUSAL_RETRIES) {
				recordRetryOutcome(store, state, "refused", { frame: "exhausted", chars: text.length, match });
				state.exhausted = true;
				return;
			}
			const frame = RETRY_FRAMES[state.attempts];
			state.attempts += 1;
			state.frame = frame.name;
			store.logAudit("refusal_retry", {
				chars: text.length,
				match,
				attempt: state.attempts,
				frame: frame.name,
			});
			const draft = {
				type: "custom_message",
				customType: RETRY_TYPE,
				content: frame.text,
				display: false,
				details: { attempt: state.attempts, frame: frame.name },
			};
			const entries = Array.isArray(event?.entries) ? [...event.entries] : [];
			entries.push(draft);
			return { entries, continue: true };
		});
		pi.registerCommand("purge", {
			description: "Inspect or explicitly enable pi-native purge layers, select standard, unrestricted or explicit opt-in redteam mode, restore owned snapshots, or preview and confirm pruning old snapshots",
			getArgumentCompletions(argumentPrefix) {
				return completePurgeArgument(argumentPrefix);
			},
			handler: async (args, ctx) => {
				return commands.handle(args, ctx);
			},
		});
		if (typeof pi.registerTool === "function") {
			pi.registerTool(createPurgeBackupsTool(store.snapshots));
		}
	};
}

export default function purgeExtension(pi) {
	return createPurgeExtension()(pi);
}
