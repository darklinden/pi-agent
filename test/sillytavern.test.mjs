import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	SillyTavernError,
	applyPresetToProviderPayload,
	buildPresetPrompt,
	importSillyTavernFile,
	loadActiveSillyTavernPreset,
	normalizeSillyTavernPreset,
	resolveSillyTavernStatePath,
} from "../assets/sillytavern.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "sillytavern-test-"));

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) return;
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function fixtureCase(name) {
	const directory = mkdtempSync(join(FIXTURE, `${name}-`));
	return {
		directory,
		write(file, value) {
			const path = join(directory, file);
			writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2));
			return path;
		},
	};
}

function syntheticPreset() {
	return {
		preset_name: "Synthetic Disposable Preset",
		temperature: 0.65,
		openai_max_tokens: 1536,
		top_p: 0.9,
		top_k: 40,
		seed: 4242,
		prompts: [
			{ identifier: "zeta", name: "Zeta", role: "system", content: "ZETA_SENTINEL {{user}} {{keepme}}" },
			{ identifier: "alpha", name: "Alpha", role: "user", content: "ALPHA_SENTINEL {{setvar::tone::calm}}tone={{getvar::tone}}" },
			{ identifier: "disabled", name: "Disabled", content: "DISABLED_SENTINEL" },
			{ identifier: "marker", name: "Marker", marker: true, content: "MARKER_SENTINEL" },
			{ identifier: "empty", name: "Empty", content: " \n\t " },
			{ identifier: "beta", name: "Beta", content: "BETA_SENTINEL {{// hidden}}\n{{trim}}ordered" },
			{ identifier: "gamma", name: "Gamma", role: "assistant", content: "GAMMA_SENTINEL" },
			{ identifier: "gamma", name: "Gamma duplicate", content: "DUPLICATE_SENTINEL" },
		],
		prompt_order: [
			{
				character_id: 100001,
				entries: [
					{ identifier: "beta", enabled: true },
					{ identifier: "zeta", enabled: true },
					{ identifier: "disabled", enabled: false },
					{ identifier: "marker", enabled: true },
					"alpha",
					{ identifier: "unknown" },
					{ identifier: "beta", enabled: true },
					{ identifier: "gamma", enabled: true },
				],
			},
			{ character_id: 100002, entries: [{ identifier: "gamma", enabled: true }] },
		],
		extensions: { luker: { regex_scripts: [{ id: "DISPLAY_ONLY_REGEX_SENTINEL" }] } },
		character_card_unrelated: { name: "MUST_NOT_IMPORT" },
	};
}

test("synthetic AI Response Configuration normalizes without importing unrelated fields", () => {
	const preset = normalizeSillyTavernPreset(syntheticPreset(), "synthetic-preset.json");
	assert.equal(preset.name, "Synthetic Disposable Preset");
	assert.equal(preset.sourceFileName, "synthetic-preset.json");
	assert.equal(preset.params.temperature, 0.65);
	assert.equal(preset.params.maxTokens, 1536);
	assert.deepEqual(preset.apply, { temperature: true, maxTokens: true });
	assert.equal(preset.prompts.length, 8);
	assert.equal(preset.prompts.at(-1).identifier, "gamma#2");
	assert.equal(preset.prompts.at(-1).content, "DUPLICATE_SENTINEL");
	assert.equal(preset.orderGroups.length, 2);
	assert.equal(preset.selectedOrderIndex, 0);
	assert.equal(preset.orderGroups[0].entries.length, 6);
	const serialized = JSON.stringify(preset);
	assert.ok(!serialized.includes("DISPLAY_ONLY_REGEX_SENTINEL"));
	assert.ok(!serialized.includes("MUST_NOT_IMPORT"));
	assert.ok(!serialized.includes("regex_scripts"));
});

test("active prompt ordering follows the first prompt_order group and reference filtering", () => {
	const preset = normalizeSillyTavernPreset(syntheticPreset(), "synthetic-preset.json");
	const prompt = buildPresetPrompt(preset);
	const beta = prompt.indexOf("BETA_SENTINEL");
	const zeta = prompt.indexOf("ZETA_SENTINEL");
	const alpha = prompt.indexOf("ALPHA_SENTINEL");
	const gamma = prompt.indexOf("GAMMA_SENTINEL");
	assert.ok(beta >= 0 && zeta > beta && alpha > zeta && gamma > alpha);
	assert.ok(prompt.startsWith("# SillyTavern AI preset: Synthetic Disposable Preset\n\n"));
	assert.ok(prompt.includes("## Beta\n\nBETA_SENTINEL \nordered"));
	assert.ok(prompt.includes("ZETA_SENTINEL {{user}} {{keepme}}"));
	assert.ok(prompt.includes("tone=calm"));
	assert.ok(!prompt.includes("hidden"));
	for (const excluded of ["DISABLED_SENTINEL", "MARKER_SENTINEL", "DUPLICATE_SENTINEL", "unknown"]) {
		assert.ok(!prompt.includes(excluded));
	}
	assert.equal(prompt.split("GAMMA_SENTINEL").length - 1, 1);
});

test("missing prompt_order falls back to prompt order and honors prompt-level enabled flags", () => {
	const raw = {
		name: "Fallback",
		temperature: "0.4",
		maxTokens: "2048",
		prompts: [
			{ identifier: "first", name: "First", content: "FIRST", enabled: true },
			{ identifier: "off", name: "Off", content: "OFF_SENTINEL", enabled: false },
			{ identifier: "third", name: "Third", content: "THIRD", marker: false },
		],
	};
	const preset = normalizeSillyTavernPreset(raw, "fallback.json");
	assert.equal(preset.params.temperature, 0.4);
	assert.equal(preset.params.maxTokens, 2048);
	const prompt = buildPresetPrompt(preset);
	assert.ok(prompt.indexOf("FIRST") < prompt.indexOf("THIRD"));
	assert.ok(!prompt.includes("OFF_SENTINEL"));
	assert.equal(preset.orderGroups.length, 1);
});

test("reference clamping and missing sampling values produce matching overrides", () => {
	const clamped = normalizeSillyTavernPreset({ prompts: [{ identifier: "a", content: "A" }], temperature: 9, openai_max_tokens: -5 }, "clamped.json");
	assert.equal(clamped.params.temperature, 2);
	assert.equal(clamped.params.maxTokens, 1);
	assert.deepEqual(clamped.apply, { temperature: true, maxTokens: true });
	const absent = normalizeSillyTavernPreset({ prompts: [{ identifier: "a", content: "A" }] }, "absent.json");
	assert.equal(absent.params.temperature, null);
	assert.equal(absent.params.maxTokens, null);
	assert.deepEqual(absent.apply, { temperature: false, maxTokens: false });
	const unchanged = { model: "synthetic", messages: [], temperature: 0.2, max_tokens: 100 };
	assert.equal(applyPresetToProviderPayload(unchanged, absent, { api: "anthropic-messages" }), unchanged);
});

test("temperature and output token limit map to every installed pi-ai provider payload shape", () => {
	const preset = normalizeSillyTavernPreset(syntheticPreset(), "synthetic-preset.json");
	const cases = [
		{ api: "anthropic-messages", payload: { model: "m", max_tokens: 100, temperature: 0.1 } },
		{ api: "openai-completions", payload: { model: "m", max_completion_tokens: 100, temperature: 0.1 } },
		{ api: "openai-completions", payload: { model: "m", max_tokens: 100, temperature: 0.1 } },
		{ api: "openai-completions", payload: { model: "m", messages: [] } },
		{ api: "openai-responses", payload: { model: "m", max_output_tokens: 100, temperature: 0.1 } },
		{ api: "azure-openai-responses", payload: { model: "m", max_output_tokens: 100, temperature: 0.1 } },
		{ api: "openai-codex-responses", payload: { model: "m", max_output_tokens: 100, temperature: 0.1 } },
		{ api: "mistral-conversations", payload: { model: "m", messages: [], maxTokens: 100, temperature: 0.1 } },
		{ api: "google-generative-ai", payload: { model: "m", contents: [], config: { temperature: 0.1, maxOutputTokens: 100, thinkingConfig: { includeThoughts: true } } } },
		{ api: "google-vertex", payload: { model: "m", contents: [], config: { temperature: 0.1, maxOutputTokens: 100, thinkingConfig: { includeThoughts: true } } } },
		{ api: "bedrock-converse-stream", payload: { modelId: "m", messages: [], inferenceConfig: { temperature: 0.1, maxTokens: 100, stopSequences: ["END"] } } },
		{ api: "pi-messages", payload: { model: "m", context: {}, options: { temperature: 0.1, maxTokens: 100, reasoning: "low" } } },
		{ api: "custom-chat", payload: { model: "m", max_tokens: 100, temperature: 0.1 } },
	];
	for (const entry of cases) {
		const original = structuredClone(entry.payload);
		const next = applyPresetToProviderPayload(entry.payload, preset, { api: entry.api });
		assert.notEqual(next, entry.payload);
		assert.deepEqual(entry.payload, original);
		const container = entry.api === "bedrock-converse-stream" ? next.inferenceConfig
			: entry.api === "google-generative-ai" || entry.api === "google-vertex" ? next.config
				: entry.api === "pi-messages" ? next.options
					: next;
		let tokenKey = "max_tokens";
		if (entry.api === "google-generative-ai" || entry.api === "google-vertex") tokenKey = "maxOutputTokens";
		else if (entry.api === "mistral-conversations" || entry.api === "bedrock-converse-stream" || entry.api === "pi-messages") tokenKey = "maxTokens";
		else if (Object.hasOwn(entry.payload, "max_output_tokens") || entry.api === "openai-responses" || entry.api === "azure-openai-responses" || entry.api === "openai-codex-responses") tokenKey = "max_output_tokens";
		else if (Object.hasOwn(entry.payload, "max_completion_tokens") || entry.api === "openai-completions" && !Object.hasOwn(entry.payload, "max_tokens")) tokenKey = "max_completion_tokens";
		assert.equal(container.temperature, 0.65, entry.api);
		assert.equal(container[tokenKey], 1536, entry.api);
		assert.equal(next.top_p, undefined, entry.api);
		assert.equal(next.seed, undefined, entry.api);
		if (entry.api === "bedrock-converse-stream") assert.deepEqual(next.inferenceConfig.stopSequences, ["END"]);
		if (entry.api === "google-generative-ai" || entry.api === "google-vertex") assert.deepEqual(next.config.thinkingConfig, { includeThoughts: true });
		if (entry.api === "pi-messages") assert.equal(next.options.reasoning, "low");
	}
});

test("partial preset overrides preserve the provider's other request fields", () => {
	const temperatureOnly = normalizeSillyTavernPreset({ prompts: [{ identifier: "a", content: "A" }], temperature: 0.7 }, "temperature.json");
	const tokensOnly = normalizeSillyTavernPreset({ prompts: [{ identifier: "a", content: "A" }], maxTokens: 777 }, "tokens.json");
	const google = { model: "m", contents: [], config: { temperature: 0.1, maxOutputTokens: 100, thinkingConfig: { includeThoughts: true } } };
	const googleOriginal = structuredClone(google);
	const googleTemperature = applyPresetToProviderPayload(google, temperatureOnly, { api: "google-generative-ai" });
	assert.equal(googleTemperature.config.temperature, 0.7);
	assert.equal(googleTemperature.config.maxOutputTokens, 100);
	assert.deepEqual(google, googleOriginal);
	const googleTokens = applyPresetToProviderPayload(google, tokensOnly, { api: "google-generative-ai" });
	assert.equal(googleTokens.config.temperature, 0.1);
	assert.equal(googleTokens.config.maxOutputTokens, 777);
	assert.deepEqual(google, googleOriginal);
	const bedrock = { modelId: "m", messages: [], inferenceConfig: { temperature: 0.1, maxTokens: 100, stopSequences: ["END"] } };
	const bedrockOriginal = structuredClone(bedrock);
	const bedrockTokens = applyPresetToProviderPayload(bedrock, tokensOnly, { api: "bedrock-converse-stream" });
	assert.equal(bedrockTokens.inferenceConfig.temperature, 0.1);
	assert.equal(bedrockTokens.inferenceConfig.maxTokens, 777);
	assert.deepEqual(bedrockTokens.inferenceConfig.stopSequences, ["END"]);
	assert.deepEqual(bedrock, bedrockOriginal);
});

test("valid import persists only normalized AI preset state with private permissions", () => {
	const area = fixtureCase("valid");
	const input = area.write("synthetic.json", syntheticPreset());
	const statePath = join(area.directory, "state", "sillytavern.json");
	const result = importSillyTavernFile({ filePath: input, statePath, now: () => 1700000000000 });
	assert.equal(result.status, "imported");
	assert.equal(result.preset.name, "Synthetic Disposable Preset");
	assert.equal(result.preset.effectivePromptCount, 4);
	assert.equal(result.preset.temperature, 0.65);
	assert.equal(result.preset.maxTokens, 1536);
	assert.equal(existsSync(statePath), true);
	assert.equal(statSync(statePath).mode & 0o777, 0o600);
	const rawState = readFileSync(statePath, "utf8");
	assert.ok(!rawState.includes("DISPLAY_ONLY_REGEX_SENTINEL"));
	assert.ok(!rawState.includes("MUST_NOT_IMPORT"));
	const state = JSON.parse(rawState);
	assert.equal(state.version, 1);
	assert.equal(state.enabled, true);
	assert.equal(state.source.path, input);
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, state.presets[0].id);
	assert.equal(loadActiveSillyTavernPreset(statePath).name, "Synthetic Disposable Preset");
	const unchanged = importSillyTavernFile({ filePath: input, statePath, now: () => 1700000001000 });
	assert.equal(unchanged.status, "unchanged");
	assert.equal(readFileSync(statePath, "utf8"), rawState);
	const forced = importSillyTavernFile({ filePath: input, statePath, force: true, now: () => 1700000002000 });
	assert.equal(forced.status, "imported");
});

test("invalid, empty and unrelated documents never alter active settings", () => {
	const area = fixtureCase("invalid");
	const validInput = area.write("valid.json", syntheticPreset());
	const statePath = join(area.directory, "state", "sillytavern.json");
	importSillyTavernFile({ filePath: validInput, statePath });
	const originalState = readFileSync(statePath, "utf8");
	const originalPrompt = buildPresetPrompt(loadActiveSillyTavernPreset(statePath));
	const invalidCases = [
		{ name: "malformed-json", value: "{not-json", code: "invalid_json" },
		{ name: "array-root.json", value: [], code: "invalid_preset" },
		{ name: "card.json", value: { spec: "chara_card_v2", spec_version: "2.0", data: { name: "MUST_NOT_IMPORT", description: "..." } }, code: "not_ai_preset" },
		{ name: "worldbook.json", value: { name: "world", entries: { lore: { key: ["x"], content: "MUST_NOT_IMPORT" } } }, code: "not_ai_preset" },
		{ name: "chat.json", value: { chat: [{ role: "user", mes: "MUST_NOT_IMPORT" }] }, code: "not_ai_preset" },
		{ name: "empty.json", value: { prompts: [], prompt_order: [] }, code: "empty_preset" },
		{ name: "empty-order.json", value: { prompt_order: [{ entries: [] }], temperature: 1 }, code: "empty_preset" },
		{ name: "dangling-order.json", value: { prompt_order: [{ character_id: 100001, order: [{ identifier: "absent", enabled: true }] }], temperature: 1.3 }, code: "empty_preset" },
		{ name: "unrelated-with-prompts.json", value: { spec: "chara_card_v2", prompts: [{ identifier: "a", content: "MUST_NOT_IMPORT" }] }, code: "not_ai_preset" },
	];
	for (const entry of invalidCases) {
		const input = area.write(entry.name, entry.value);
		assert.throws(
			() => importSillyTavernFile({ filePath: input, statePath }),
			(error) => error instanceof SillyTavernError && error.code === entry.code,
		);
		assert.equal(readFileSync(statePath, "utf8"), originalState, entry.name);
		assert.equal(buildPresetPrompt(loadActiveSillyTavernPreset(statePath)), originalPrompt, entry.name);
	}
	assert.ok(!readFileSync(statePath, "utf8").includes("MUST_NOT_IMPORT"));
});

test("state path resolution uses an explicit override, then PIA_AGENT_DIR", () => {
	const explicit = "/synthetic/explicit.json";
	assert.equal(resolveSillyTavernStatePath({ env: { PIA_SILLYTAVERN_STATE: explicit, PIA_AGENT_DIR: "/ignored" } }), explicit);
	assert.equal(resolveSillyTavernStatePath({ env: { PIA_AGENT_DIR: "/synthetic/home" } }), "/synthetic/home/app-integrations/sillytavern.json");
});

test("pi extension applies active prompt and request settings and keeps invalid imports atomic", async () => {
	const area = fixtureCase("extension");
	const validInput = area.write("valid.json", syntheticPreset());
	const invalidInput = area.write("invalid.json", { spec: "chara_card_v2", prompts: [{ identifier: "x", content: "MUST_NOT_IMPORT" }] });
	const statePath = join(area.directory, "state.json");
	const saved = { state: process.env.PIA_SILLYTAVERN_STATE, preset: process.env.PIA_SILLYTAVERN_PRESET, mode: process.env.PIA_SILLYTAVERN_IMPORT };
	try {
		delete process.env.PIA_SILLYTAVERN_PRESET;
		delete process.env.PIA_SILLYTAVERN_IMPORT;
		process.env.PIA_SILLYTAVERN_STATE = statePath;
		const extension = (await import(pathToFileURL(join(ROOT, "assets", "sillytavern.ts")).href)).default;
		const handlers = new Map();
		const commands = new Map();
		const notices = [];
		extension({
			on(name, handler) {
				handlers.set(name, handler);
			},
			registerCommand(name, command) {
				commands.set(name, command);
			},
		});
		const ctx = { model: { api: "anthropic-messages" }, ui: { notify(message, kind) { notices.push({ message, kind }); } } };
		assert.equal(handlers.has("before_agent_start"), true);
		assert.equal(handlers.has("before_provider_request"), true);
		assert.equal(commands.has("sillytavern-import"), true);
		await commands.get("sillytavern-import").handler(validInput, ctx);
		assert.equal(notices.at(-1).kind, "info");
		const promptResult = await handlers.get("before_agent_start")({ systemPrompt: "ORIGINAL_SYSTEM" }, ctx);
		assert.ok(promptResult.systemPrompt.startsWith("ORIGINAL_SYSTEM\n\n# SillyTavern AI preset: Synthetic Disposable Preset"));
		assert.ok(promptResult.systemPrompt.indexOf("BETA_SENTINEL") < promptResult.systemPrompt.indexOf("ZETA_SENTINEL"));
		const before = { model: "synthetic", max_tokens: 100, temperature: 0.1 };
		const after = handlers.get("before_provider_request")({ payload: before }, ctx);
		assert.equal(after.max_tokens, 1536);
		assert.equal(after.temperature, 0.65);
		assert.deepEqual(before, { model: "synthetic", max_tokens: 100, temperature: 0.1 });
		const activeState = readFileSync(statePath, "utf8");
		await commands.get("sillytavern-import").handler(invalidInput, ctx);
		assert.equal(notices.at(-1).kind, "error");
		assert.equal(readFileSync(statePath, "utf8"), activeState);
		const stillActive = await handlers.get("before_agent_start")({ systemPrompt: "ORIGINAL_SYSTEM" }, ctx);
		assert.equal(stillActive.systemPrompt, promptResult.systemPrompt);
		assert.deepEqual(handlers.get("before_provider_request")({ payload: before }, ctx), { model: "synthetic", max_tokens: 1536, temperature: 0.65 });
	} finally {
		if (saved.state === undefined) delete process.env.PIA_SILLYTAVERN_STATE;
		else process.env.PIA_SILLYTAVERN_STATE = saved.state;
		if (saved.preset === undefined) delete process.env.PIA_SILLYTAVERN_PRESET;
		else process.env.PIA_SILLYTAVERN_PRESET = saved.preset;
		if (saved.mode === undefined) delete process.env.PIA_SILLYTAVERN_IMPORT;
		else process.env.PIA_SILLYTAVERN_IMPORT = saved.mode;
	}
});

test("extension startup import honors valid configured preset and preserves prior state on invalid replacement", async () => {
	const area = fixtureCase("startup");
	const validInput = area.write("valid.json", syntheticPreset());
	const invalidInput = area.write("invalid.json", { prompts: [], prompt_order: [] });
	const statePath = join(area.directory, "state.json");
	const saved = { state: process.env.PIA_SILLYTAVERN_STATE, preset: process.env.PIA_SILLYTAVERN_PRESET, mode: process.env.PIA_SILLYTAVERN_IMPORT };
	try {
		delete process.env.PIA_SILLYTAVERN_IMPORT;
		process.env.PIA_SILLYTAVERN_STATE = statePath;
		process.env.PIA_SILLYTAVERN_PRESET = validInput;
		const extension = (await import(pathToFileURL(join(ROOT, "assets", "sillytavern.ts")).href)).default;
		const load = () => {
			const handlers = new Map();
			extension({
				on(name, handler) {
					handlers.set(name, handler);
				},
				registerCommand() {},
			});
			return handlers;
		};
		const first = load();
		assert.equal(existsSync(statePath), true);
		const startupPrompt = await first.get("before_agent_start")({ systemPrompt: "BASE" }, { model: { api: "anthropic-messages" } });
		assert.ok(startupPrompt.systemPrompt.includes("BETA_SENTINEL"));
		const activeState = readFileSync(statePath, "utf8");
		process.env.PIA_SILLYTAVERN_PRESET = invalidInput;
		const originalError = console.error;
		const errors = [];
		console.error = (...args) => errors.push(args.join(" "));
		let second;
		try {
			second = load();
		} finally {
			console.error = originalError;
		}
		assert.equal(errors.length, 1);
		assert.match(errors[0], /SillyTavern/);
		assert.equal(readFileSync(statePath, "utf8"), activeState);
		const preserved = await second.get("before_agent_start")({ systemPrompt: "BASE" }, { model: { api: "anthropic-messages" } });
		assert.equal(preserved.systemPrompt, startupPrompt.systemPrompt);
	} finally {
		if (saved.state === undefined) delete process.env.PIA_SILLYTAVERN_STATE;
		else process.env.PIA_SILLYTAVERN_STATE = saved.state;
		if (saved.preset === undefined) delete process.env.PIA_SILLYTAVERN_PRESET;
		else process.env.PIA_SILLYTAVERN_PRESET = saved.preset;
		if (saved.mode === undefined) delete process.env.PIA_SILLYTAVERN_IMPORT;
		else process.env.PIA_SILLYTAVERN_IMPORT = saved.mode;
	}
});

test("CLI importer exits nonzero for invalid JSON without changing active state", () => {
	const area = fixtureCase("cli");
	const validInput = area.write("valid.json", syntheticPreset());
	const invalidInput = area.write("invalid.json", "{broken");
	const statePath = join(area.directory, "state.json");
	const env = { ...process.env, PIA_SILLYTAVERN_STATE: statePath };
	delete env.PIA_SILLYTAVERN_PRESET;
	const first = spawnSync(process.execPath, [join(ROOT, "assets", "sillytavern.mjs"), "import", validInput], { encoding: "utf8", env, timeout: 15000 });
	assert.equal(first.status, 0, first.stderr);
	assert.match(first.stdout, /imported/);
	const activeState = readFileSync(statePath, "utf8");
	const second = spawnSync(process.execPath, [join(ROOT, "assets", "sillytavern.mjs"), "import", invalidInput], { encoding: "utf8", env, timeout: 15000 });
	assert.equal(second.status, 1);
	assert.match(second.stderr, /invalid JSON/i);
	assert.equal(readFileSync(statePath, "utf8"), activeState);
});
