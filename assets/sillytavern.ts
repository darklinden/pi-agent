import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	applyPresetToProviderPayload,
	buildPresetPrompt,
	importSillyTavernFile,
	loadActiveSillyTavernPreset,
	resolveSillyTavernStatePath,
} from "./sillytavern.mjs";

function message(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function unquote(value: string) {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) return trimmed.slice(1, -1);
	return trimmed;
}

export default function (pi: ExtensionAPI) {
	const statePath = resolveSillyTavernStatePath();
	const startupPreset = process.env.PIA_SILLYTAVERN_PRESET?.trim();
	if (startupPreset && process.env.PIA_SILLYTAVERN_IMPORT !== "off") {
		try {
			importSillyTavernFile({ filePath: startupPreset, statePath });
		} catch (error) {
			console.error(`SillyTavern: startup preset was not imported: ${message(error)}`);
		}
	}

	pi.on("before_agent_start", async (event) => {
		const preset = loadActiveSillyTavernPreset(statePath);
		if (!preset) return;
		const prompt = buildPresetPrompt(preset);
		if (!prompt) return;
		return { systemPrompt: `${event.systemPrompt}\n\n${prompt}` };
	});

	pi.on("before_provider_request", (event, ctx) => {
		const preset = loadActiveSillyTavernPreset(statePath);
		if (!preset) return;
		const next = applyPresetToProviderPayload(event.payload, preset, ctx.model);
		return next === event.payload ? undefined : next;
	});

	pi.registerCommand("sillytavern-import", {
		description: "Import and activate a SillyTavern AI Response Configuration JSON preset.",
		handler: async (args, ctx) => {
			const filePath = unquote(args);
			if (!filePath) {
				ctx.ui.notify("Usage: /sillytavern-import <preset.json>", "error");
				return;
			}
			try {
				const result = importSillyTavernFile({ filePath, statePath });
				const preset = result.preset;
				ctx.ui.notify(
					`SillyTavern ${result.status}: ${preset.name} (${preset.effectivePromptCount} prompts, temperature ${preset.temperature ?? "unset"}, max tokens ${preset.maxTokens ?? "unset"}).`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(`SillyTavern import failed: ${message(error)}`, "error");
			}
		},
	});
}
