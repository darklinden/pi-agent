import { resolve } from "node:path";
import { SillyTavernCommandController } from "./sillytavern-commands.mjs";
import {
	SillyTavernPresetStore,
	renderPresetPrompt,
} from "./sillytavern-presets.mjs";

const SECTION_NAME = "sillytavern_preset";
const MAX_TOKEN_FIELDS = ["max_tokens", "max_completion_tokens", "max_output_tokens"];
const RESPONSE_APIS = new Set(["openai-responses", "azure-openai-responses", "openai-codex-responses"]);
const ANTHROPIC_APIS = new Set(["anthropic-messages"]);

function hasOwn(object, key) {
	return Object.prototype.hasOwnProperty.call(object, key);
}

function maximumTokenField(payload, api) {
	for (const field of MAX_TOKEN_FIELDS) {
		if (hasOwn(payload, field)) return field;
	}
	if (typeof api === "string") {
		if (RESPONSE_APIS.has(api)) return "max_output_tokens";
		if (ANTHROPIC_APIS.has(api)) return "max_tokens";
		if (api === "openai-completions" || api.includes("openai")) return "max_completion_tokens";
	}
	return "max_tokens";
}

export function applySillyTavernRequestOverrides(payload, overrides, options = {}) {
	if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
	const temperature = typeof overrides?.temperature === "number" && Number.isFinite(overrides.temperature) ? overrides.temperature : undefined;
	const maxTokens = typeof overrides?.maxTokens === "number" && Number.isFinite(overrides.maxTokens) ? overrides.maxTokens : undefined;
	if (temperature === undefined && maxTokens === undefined) return undefined;
	if (options.api === "bedrock-converse-stream") {
		const inferenceConfig = payload.inferenceConfig;
		if (inferenceConfig === null || typeof inferenceConfig !== "object" || Array.isArray(inferenceConfig)) return undefined;
		return {
			...payload,
			inferenceConfig: {
				...inferenceConfig,
				...(temperature === undefined ? {} : { temperature }),
				...(maxTokens === undefined ? {} : { maxTokens }),
			},
		};
	}
	const changes = {};
	if (temperature !== undefined) changes.temperature = temperature;
	if (maxTokens !== undefined) changes[maximumTokenField(payload, options.api)] = maxTokens;
	return { ...payload, ...changes };
}

export function createSillyTavernExtension(options = {}) {
	const agentDirValue = options.agentDir ?? process.env.PI_CODING_AGENT_DIR;
	if (typeof agentDirValue !== "string" || agentDirValue.trim() === "") {
		throw new Error("SillyTavern extension requires PI_CODING_AGENT_DIR or an explicit agentDir.");
	}
	const agentDir = resolve(agentDirValue);
	const store = new SillyTavernPresetStore({
		agentDir,
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
		...(options.now ? { now: options.now } : {}),
	});
	return function sillyTavernExtension(pi) {
		pi.on("before_agent_start", async (event) => {
			const active = await store.getActivePreset();
			const sections = event.systemPromptOptions?.sections;
			if (sections === undefined) return;
			const text = active === null ? "" : renderPresetPrompt(active);
			if (text === "") {
				delete sections[SECTION_NAME];
				return;
			}
			sections[SECTION_NAME] = text;
		});
		pi.on("before_provider_request", async (event, ctx) => {
			const overrides = await store.requestOverrides();
			if (Object.keys(overrides).length === 0) return;
			return applySillyTavernRequestOverrides(event.payload, overrides, { api: ctx?.model?.api });
		});
		const commands = new SillyTavernCommandController(store);
		pi.registerCommand("sillytavern", {
			description: "Manage SillyTavern AI presets: list, use, edit, preview, export and lifecycle",
			getArgumentCompletions(argumentPrefix) {
				const prefix = String(argumentPrefix ?? "");
				if (/\s/.test(prefix)) return null;
				const items = ["list", "use", "import", "edit", "save", "save-as", "group", "preview", "export", "archive", "restore", "delete", "pause", "resume", "help"]
					.filter((value) => value.startsWith(prefix))
					.map((value) => ({ value, label: value }));
				return items.length > 0 ? items : null;
			},
			handler: async (args, ctx) => {
				await commands.handle(args, ctx);
			},
		});
	};
}

export default function sillyTavernExtension(pi) {
	return createSillyTavernExtension()(pi);
}
