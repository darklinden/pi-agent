import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSillyTavernExtension } from "../assets/sillytavern-extension.mjs";
import {
	SillyTavernPresetStore,
	renderPresetPrompt,
} from "../assets/sillytavern-presets.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP_ROOT = join(ROOT, "tmp");
const TRASH = join(ROOT, "bin", "trash");

function makeHome(t) {
	mkdirSync(TMP_ROOT, { recursive: true });
	const dir = mkdtempSync(join(TMP_ROOT, "sillytavern-extension-"));
	t.after(() => {
		const cleaned = spawnSync(TRASH, [dir], {
			encoding: "utf8",
			timeout: 30000,
			env: { PATH: process.env.PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr);
	});
	return dir;
}

function syntheticDocument(name = "Benign synthetic preset") {
	return {
		preset_name: name,
		vendor_unknown: { keep: "opaque" },
		temperature: 0.7,
		openai_max_tokens: 512,
		top_p: 0.9,
		top_k: 50,
		top_a: 0.25,
		min_p: 0.05,
		frequency_penalty: 0.4,
		presence_penalty: 0.2,
		repetition_penalty: 1.1,
		openai_max_context: 8192,
		seed: 12345,
		prompts: [
			{
				identifier: "main",
				name: "Main instruction",
				role: "system",
				content: "You are a concise synthetic test assistant for {{user}} and {{char}}.",
				system_prompt: true,
				marker: false,
				enabled: true,
			},
			{
				identifier: "style",
				name: "Style",
				role: "user",
				content: "Use short paragraphs.",
				marker: false,
				enabled: true,
			},
			{
				identifier: "chatHistory",
				name: "Chat history placeholder",
				role: "system",
				content: "MARKER TEXT MUST NEVER INJECT",
				marker: true,
				enabled: true,
			},
			{
				identifier: "disabled",
				name: "Disabled instruction",
				role: "assistant",
				content: "DISABLED TEXT MUST NEVER INJECT",
				marker: false,
				enabled: false,
			},
		],
		prompt_order: [
			{
				character_id: 100000,
				order: [
					{ identifier: "main", enabled: true },
					{ identifier: "style", enabled: true },
					{ identifier: "chatHistory", enabled: true },
					{ identifier: "disabled", enabled: false },
				],
			},
		],
	};
}

function installExtension(home, options = {}) {
	const handlers = new Map();
	const commands = new Map();
	const pi = {
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerCommand(name, definition) {
			commands.set(name, definition);
		},
	};
	createSillyTavernExtension({ agentDir: home, ...options })(pi);
	return {
		handlers,
		commands,
		handler(event, index = 0) {
			const found = handlers.get(event)?.[index];
			assert.equal(typeof found, "function", `handler ${event} is not registered`);
			return found;
		},
	};
}

function fakeContext(cwd, script = {}) {
	const calls = [];
	const invoke = (kind, args) => {
		calls.push({ kind, title: args[0], args });
		const responder = script[kind];
		if (typeof responder === "function") return responder(...args);
		if (Array.isArray(responder)) return responder.shift();
		if (Object.prototype.hasOwnProperty.call(script, kind)) return responder;
		return undefined;
	};
	const ctx = {
		hasUI: script.hasUI ?? true,
		mode: script.mode ?? "tui",
		cwd,
		ui: {
			select: (title, options) => invoke("select", [title, options]),
			input: (title, placeholder) => invoke("input", [title, placeholder]),
			editor: (title, prefill) => invoke("editor", [title, prefill]),
			confirm: (title, message) => invoke("confirm", [title, message]),
			notify: (message, type = "info") => {
				calls.push({ kind: "notify", message, type });
			},
		},
	};
	return {
		ctx,
		calls,
		text: () => calls.filter((call) => call.kind === "notify").map((call) => call.message).join("\n"),
		kind: (name) => calls.filter((call) => call.kind === name),
	};
}

function installFakeTrash(home) {
	const directory = join(home, "fake-os-trash");
	mkdirSync(directory, { recursive: true });
	const executable = join(home, "fake-trash.sh");
	writeFileSync(executable, `#!/bin/sh\nmkdir -p '${directory}'\n/bin/mv "$1" '${directory}/'\n`);
	chmodSync(executable, 0o755);
	return { executable, directory };
}

function groupedDocument() {
	const document = syntheticDocument();
	document.prompt_order.push({
		character_id: 100001,
		order: [
			{ identifier: "style", enabled: true },
			{ identifier: "main", enabled: true },
		],
	});
	return document;
}

test("registers preset hooks and injects the active preset as an independent system prompt section", async (t) => {
	const home = makeHome(t);
	const seed = new SillyTavernPresetStore({ agentDir: home });
	const imported = await seed.importPreset(syntheticDocument(), { fileName: "benign.json" });
	await seed.savePreset(imported.id, { macros: { user: "Synthetic User", char: "Synthetic Char" } });
	await seed.selectPreset(imported.id);
	const extension = installExtension(home);
	assert.ok(extension.handler("before_agent_start"));
	assert.ok(extension.handler("before_provider_request"));
	assert.ok(extension.commands.has("sillytavern"));

	const event = {
		type: "before_agent_start",
		systemPrompt: "BASE SYSTEM PROMPT",
		systemPromptOptions: { sections: { other_capability: "<other_capability>\nkept\n</other_capability>" } },
		messageType: "user",
		prompt: "hello",
	};
	const result = await extension.handler("before_agent_start")(event, {});
	assert.equal(result, undefined);
	const expected = renderPresetPrompt(await seed.getActivePreset());
	assert.equal(event.systemPromptOptions.sections.sillytavern_preset, expected);
	assert.equal(
		event.systemPromptOptions.sections.other_capability,
		"<other_capability>\nkept\n</other_capability>",
	);
	assert.equal(event.systemPrompt, "BASE SYSTEM PROMPT");
	assert.match(expected, /concise synthetic test assistant for Synthetic User and Synthetic Char/);
	assert.match(expected, /Use short paragraphs/);
	assert.doesNotMatch(expected, /MARKER TEXT MUST NEVER INJECT/);
	assert.doesNotMatch(expected, /DISABLED TEXT MUST NEVER INJECT/);
});

test("provider requests receive only real temperature and maximum output token overrides", async (t) => {
	const home = makeHome(t);
	const seed = new SillyTavernPresetStore({ agentDir: home });
	const imported = await seed.importPreset(syntheticDocument(), { fileName: "benign.json" });
	await seed.selectPreset(imported.id);
	const extension = installExtension(home);
	const handler = extension.handler("before_provider_request");

	const chat = {
		model: "synthetic-model",
		messages: [{ role: "user", content: "hello" }],
		stream: true,
		temperature: 1.25,
		max_completion_tokens: 2048,
		top_p: 0.55,
		seed: 7,
		vendor_extension: { keep: true },
	};
	const chatResult = await handler(
		{ type: "before_provider_request", payload: chat },
		{ model: { api: "openai-completions" } },
	);
	assert.deepEqual(chatResult, {
		...chat,
		temperature: 0.7,
		max_completion_tokens: 512,
	});
	assert.equal(chat.temperature, 1.25);
	assert.equal(chat.max_completion_tokens, 2048);
	assert.equal("top_k" in chatResult, false);
	assert.equal("top_a" in chatResult, false);
	assert.equal("min_p" in chatResult, false);
	assert.equal("frequency_penalty" in chatResult, false);
	assert.equal("presence_penalty" in chatResult, false);
	assert.equal("repetition_penalty" in chatResult, false);
	assert.equal("openai_max_context" in chatResult, false);

	const legacyChat = { model: "m", messages: [], max_tokens: 1024, temperature: 1 };
	const legacyResult = await handler(
		{ type: "before_provider_request", payload: legacyChat },
		{ model: { api: "openai-completions" } },
	);
	assert.deepEqual(legacyResult, { model: "m", messages: [], max_tokens: 512, temperature: 0.7 });

	const absentLimitChat = { model: "m", messages: [], temperature: 1 };
	const absentLimitResult = await handler(
		{ type: "before_provider_request", payload: absentLimitChat },
		{ model: { api: "openai-completions" } },
	);
	assert.deepEqual(absentLimitResult, {
		model: "m",
		messages: [],
		temperature: 0.7,
		max_completion_tokens: 512,
	});

	const anthropic = {
		model: "claude-synthetic",
		messages: [{ role: "user", content: "hello" }],
		max_tokens: 4096,
		temperature: 1,
		stream: true,
		system: [{ type: "text", text: "BASE" }],
	};
	const anthropicResult = await handler(
		{ type: "before_provider_request", payload: anthropic },
		{ model: { api: "anthropic-messages" } },
	);
	assert.deepEqual(anthropicResult, { ...anthropic, max_tokens: 512, temperature: 0.7 });

	const responses = {
		model: "synthetic-responses",
		input: [{ role: "user", content: "hello" }],
		max_output_tokens: 4096,
		temperature: 1,
		store: false,
		stream: true,
	};
	const responsesResult = await handler(
		{ type: "before_provider_request", payload: responses },
		{ model: { api: "openai-responses" } },
	);
	assert.deepEqual(responsesResult, { ...responses, max_output_tokens: 512, temperature: 0.7 });

	const bedrock = {
		modelId: "synthetic-bedrock",
		messages: [{ role: "user", content: [{ text: "hello" }] }],
		inferenceConfig: { maxTokens: 4096, temperature: 1, stopSequences: ["END"] },
		additionalModelRequestFields: { top_k: 12 },
	};
	const bedrockResult = await handler(
		{ type: "before_provider_request", payload: bedrock },
		{ model: { api: "bedrock-converse-stream" } },
	);
	assert.deepEqual(bedrockResult, {
		...bedrock,
		inferenceConfig: { maxTokens: 512, temperature: 0.7, stopSequences: ["END"] },
	});
	assert.deepEqual(bedrock.inferenceConfig, { maxTokens: 4096, temperature: 1, stopSequences: ["END"] });
	assert.equal(bedrockResult.additionalModelRequestFields.top_k, 12);
});

test("disabled apply switches and presets without applied values leave provider payloads alone", async (t) => {
	const home = makeHome(t);
	const seed = new SillyTavernPresetStore({ agentDir: home });
	const imported = await seed.importPreset(syntheticDocument(), { fileName: "benign.json" });
	await seed.savePreset(imported.id, { apply: { temperature: false, maxTokens: true } });
	await seed.selectPreset(imported.id);
	const onlyLimit = installExtension(home).handler("before_provider_request");
	const payload = { model: "m", messages: [], temperature: 1.25, max_completion_tokens: 2048, top_p: 0.55 };
	assert.deepEqual(
		await onlyLimit({ type: "before_provider_request", payload }, { model: { api: "openai-completions" } }),
		{ ...payload, max_completion_tokens: 512 },
	);

	await seed.savePreset(imported.id, { apply: { temperature: true, maxTokens: false } });
	const onlyTemperature = installExtension(home).handler("before_provider_request");
	assert.deepEqual(
		await onlyTemperature({ type: "before_provider_request", payload }, { model: { api: "openai-completions" } }),
		{ ...payload, temperature: 0.7 },
	);

	const otherHome = makeHome(t);
	const otherSeed = new SillyTavernPresetStore({ agentDir: otherHome });
	const nonApplied = syntheticDocument("Benign non-applied sampling");
	delete nonApplied.temperature;
	delete nonApplied.openai_max_tokens;
	const otherImported = await otherSeed.importPreset(nonApplied, { fileName: "non-applied.json" });
	await otherSeed.selectPreset(otherImported.id);
	const unchangedHandler = installExtension(otherHome).handler("before_provider_request");
	const unchangedPayload = { model: "m", messages: [], temperature: 1.25, max_completion_tokens: 2048, top_p: 0.55 };
	const result = await unchangedHandler(
		{ type: "before_provider_request", payload: unchangedPayload },
		{ model: { api: "openai-completions" } },
	);
	assert.equal(result, undefined);
	assert.deepEqual(unchangedPayload, { model: "m", messages: [], temperature: 1.25, max_completion_tokens: 2048, top_p: 0.55 });
});

test("slash commands run the complete preset lifecycle and hooks follow pause, archive, restore and resume", async (t) => {
	const home = makeHome(t);
	const workspace = join(home, "workspace");
	const fixtures = join(home, "fixture folder");
	mkdirSync(workspace, { recursive: true });
	mkdirSync(fixtures, { recursive: true });
	const presetPath = join(fixtures, "benign import.json");
	writeFileSync(presetPath, JSON.stringify(groupedDocument(), null, 2));
	const fakeTrash = installFakeTrash(home);
	const extension = installExtension(home, { trashExecutable: fakeTrash.executable });
	const command = extension.commands.get("sillytavern").handler;
	const ui = fakeContext(workspace);
	const run = (args, context = ui.ctx) => command(args, context);
	const reopened = () => new SillyTavernPresetStore({ agentDir: home });

	await run("list");
	assert.match(ui.text(), /no presets yet/i);
	const unclosed = fakeContext(workspace);
	await run('import "unterminated', unclosed.ctx);
	assert.match(unclosed.text(), /unclosed quote/i);
	assert.equal((await reopened().getState()).presets.length, 0);

	await run("import ./nothing-here.json");
	assert.match(ui.text(), /preset file not found/);
	assert.equal((await reopened().getState()).presets.length, 0);

	await run(`import "${presetPath}"`);
	assert.match(ui.text(), /imported "Benign synthetic preset"/);
	let state = await reopened().getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, null);
	const id = state.presets[0].id;
	assert.equal(state.presets[0].sourceFileName, "benign import.json");

	ui.calls.length = 0;
	await run("list");
	assert.match(ui.text(), /1 preset\(s\), none active/);
	assert.match(ui.text(), new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.match(ui.text(), /Benign synthetic preset/);
	assert.match(ui.text(), /inactive/);
	assert.match(ui.text(), /temperature 0\.7/);
	assert.match(ui.text(), /maxTokens 512/);
	assert.match(ui.text(), /2 order group\(s\)/);

	await run(`use ${id}`);
	assert.match(ui.text(), /using "Benign synthetic preset"/);
	state = await reopened().getState();
	assert.equal(state.activeId, id);
	assert.equal(state.enabled, true);
	const promptEvent = () => ({
		type: "before_agent_start",
		systemPrompt: "BASE",
		systemPromptOptions: { sections: {} },
	});
	const activeEvent = promptEvent();
	await extension.handler("before_agent_start")(activeEvent, {});
	assert.match(activeEvent.systemPromptOptions.sections.sillytavern_preset, /concise synthetic test assistant for \{\{user\}\} and \{\{char\}\}\./);
	const initialPayload = { model: "m", messages: [], temperature: 1.25, max_completion_tokens: 2048, top_p: 0.55 };
	const overridden = await extension.handler("before_provider_request")(
		{ type: "before_provider_request", payload: initialPayload },
		{ model: { api: "openai-completions" } },
	);
	assert.deepEqual(overridden, { ...initialPayload, temperature: 0.7, max_completion_tokens: 512 });

	ui.calls.length = 0;
	for (const edit of [
		"name Edited benign",
		"temperature 0.35",
		"maxTokens 768",
		"topP 0.75",
		"topK 30",
		"topA 0.1",
		"minP 0.03",
		"frequencyPenalty -0.2",
		"presencePenalty 0.25",
		"repetitionPenalty 1.2",
		"openaiMaxContext 4096",
		"seed 42",
		"user Synthetic User",
		"char Synthetic Char",
		"apply-temperature on",
		"apply-max-tokens off",
		'prompt main content "You are a concise edited synthetic assistant for {{user}} and {{char}}."',
		"prompt style name Edited style",
		"prompt style role assistant",
		"prompt style enabled off",
		"prompt style enabled on",
	]) {
		await run(`edit ${id} ${edit}`);
	}
	const editErrors = ui.calls.filter((call) => call.kind === "notify" && call.type !== "info");
	assert.deepEqual(editErrors, []);
	assert.match(ui.text(), /draft updated for "Edited benign": Max context is 4096/);
	assert.equal((await reopened().getPreset(id)).name, "Benign synthetic preset");
	await run(`edit ${id} seed 999999999999`);
	assert.match(ui.text(), /Seed must be between 0 and 2147483647/);
	await run(`edit ${id} unknown-field 5`);
	assert.match(ui.text(), /Unknown edit field/);
	await run(`edit ${id} prompt missing-identifier content nope`);
	assert.match(ui.text(), /Prompt identifier not found/);
	await run(`edit ${id} apply-max-tokens on`);
	assert.match(ui.text(), /Max output tokens|maxTokens/);
	await run(`edit ${id} apply-max-tokens off`);

	ui.calls.length = 0;
	await run(`preview ${id}`);
	let previews = ui.kind("editor").filter((call) => call.title.startsWith("SillyTavern preview:"));
	assert.equal(previews.length, 1);
	assert.match(previews[0].title, /"Edited benign"/);
	assert.match(previews[0].title, /2 effective prompts/);
	assert.match(previews[0].title, /unsaved draft/);
	const pendingPreview = previews[0].args[1];
	assert.match(pendingPreview, /# SillyTavern AI preset: Edited benign/);
	assert.match(pendingPreview, /concise edited synthetic assistant for Synthetic User and Synthetic Char\./);
	assert.match(pendingPreview, /Edited style/);
	assert.match(pendingPreview, /Use short paragraphs\./);
	assert.doesNotMatch(pendingPreview, /MARKER TEXT MUST NEVER INJECT|DISABLED TEXT MUST NEVER INJECT/);
	assert.ok(pendingPreview.indexOf("concise edited synthetic") < pendingPreview.indexOf("Use short paragraphs"));

	ui.calls.length = 0;
	await run(`save-as ${id} Edited copy`);
	assert.match(ui.text(), /saved new preset "Edited copy"/);
	state = await reopened().getState();
	assert.equal(state.presets.length, 2);
	assert.equal(state.activeId, id);
	const copySummary = state.presets.find((preset) => preset.name === "Edited copy");
	assert.ok(copySummary);
	assert.equal(copySummary.id === id, false);
	assert.equal(copySummary.active, false);
	assert.equal(state.presets.find((preset) => preset.id === id).name, "Benign synthetic preset");
	const copy = await reopened().getPreset(copySummary.id);
	assert.equal(copy.archived, false);
	assert.equal(copy.params.temperature, 0.35);
	assert.equal(copy.params.maxTokens, 768);
	assert.equal(copy.params.topP, 0.75);
	assert.equal(copy.params.topK, 30);
	assert.equal(copy.params.topA, 0.1);
	assert.equal(copy.params.minP, 0.03);
	assert.equal(copy.params.frequencyPenalty, -0.2);
	assert.equal(copy.params.presencePenalty, 0.25);
	assert.equal(copy.params.repetitionPenalty, 1.2);
	assert.equal(copy.params.openaiMaxContext, 4096);
	assert.equal(copy.params.seed, 42);
	assert.deepEqual(copy.apply, { temperature: true, maxTokens: false });
	assert.deepEqual(copy.macros, { user: "Synthetic User", char: "Synthetic Char" });
	assert.equal(copy.prompts.find((prompt) => prompt.identifier === "main").content, "You are a concise edited synthetic assistant for {{user}} and {{char}}.");
	assert.equal(copy.prompts.find((prompt) => prompt.identifier === "style").name, "Edited style");
	assert.equal(copy.prompts.find((prompt) => prompt.identifier === "style").role, "assistant");
	assert.equal(copy.prompts.find((prompt) => prompt.identifier === "style").enabled, true);

	ui.calls.length = 0;
	await run(`preview ${id}`);
	previews = ui.kind("editor").filter((call) => call.title.startsWith("SillyTavern preview:"));
	assert.match(previews[0].title, /unsaved draft/);
	await run(`save ${id}`);
	assert.match(ui.text(), /saved "Edited benign"/);
	assert.equal(ui.text().includes("nothing to save"), false);
	state = await reopened().getState();
	assert.equal(state.activeId, id);
	const savedSummary = state.presets.find((preset) => preset.id === id);
	assert.equal(savedSummary.name, "Edited benign");
	assert.equal(savedSummary.temperature, 0.35);
	assert.equal(savedSummary.maxTokens, 768);
	const saved = await reopened().getPreset(id);
	assert.deepEqual(saved.params, copy.params);
	assert.deepEqual(saved.apply, copy.apply);
	assert.deepEqual(saved.macros, copy.macros);
	assert.deepEqual(saved.prompts, copy.prompts);
	assert.deepEqual(saved.orderGroups, copy.orderGroups);
	assert.equal(saved.selectedOrderIndex, 0);
	await run(`save ${id}`);
	assert.match(ui.text(), /no unsaved changes for "Edited benign"/);

	ui.calls.length = 0;
	await run(`preview ${id}`);
	previews = ui.kind("editor").filter((call) => call.title.startsWith("SillyTavern preview:"));
	assert.doesNotMatch(previews[0].title, /unsaved draft/);
	const savedPreview = previews[0].args[1];
	assert.ok(savedPreview.indexOf("concise edited synthetic") < savedPreview.indexOf("Use short paragraphs"));

	await run(`group ${id} 2`);
	assert.match(ui.text(), /selected order group 2\/2 for "Edited benign"/);
	assert.equal((await reopened().getState()).presets.find((preset) => preset.id === id).selectedOrderIndex, 1);
	await run(`group ${id} 9`);
	assert.match(ui.text(), /Order group number must be between 1 and 2/);
	assert.equal((await reopened().getState()).presets.find((preset) => preset.id === id).selectedOrderIndex, 1);
	await run(`preview ${id}`);
	previews = ui.kind("editor").filter((call) => call.title.startsWith("SillyTavern preview:"));
	const groupedPreview = previews.at(-1).args[1];
	assert.ok(groupedPreview.indexOf("Use short paragraphs") < groupedPreview.indexOf("concise edited synthetic"));
	await run(`group ${id} 1`);
	assert.equal((await reopened().getState()).presets.find((preset) => preset.id === id).selectedOrderIndex, 0);
	assert.match(ui.text(), /selected order group 1\/2/);

	ui.calls.length = 0;
	const exportTarget = join(home, "exports", "edited backup.json");
	await run(`export ${id} "${exportTarget}"`);
	assert.match(ui.text(), /exported "Edited benign" to /);
	const exported = await reopened().exportPreset(id);
	assert.equal(readFileSync(exportTarget, "utf8"), exported.json);
	assert.equal(statSync(exportTarget).mode & 0o777, 0o600);
	const exportedDocument = JSON.parse(readFileSync(exportTarget, "utf8"));
	assert.equal(exportedDocument.preset_name, "Edited benign");
	assert.equal(exportedDocument.temperature, 0.35);
	assert.equal(exportedDocument.openai_max_tokens, 768);
	assert.equal(exportedDocument.top_p, 0.75);
	assert.equal(exportedDocument.seed, 42);
	assert.deepEqual(exportedDocument.vendor_unknown, { keep: "opaque" });
	await run(`export ${id} "${exportTarget}"`);
	assert.match(ui.text(), /export destination already exists/);
	assert.equal(readFileSync(exportTarget, "utf8"), exported.json);

	ui.calls.length = 0;
	await run(`archive ${id}`);
	assert.match(ui.text(), /archived "Edited benign"/);
	state = await reopened().getState();
	assert.equal(state.activeId, null);
	assert.equal(state.presets.find((preset) => preset.id === id).archived, true);
	const archivedEvent = { ...promptEvent(), systemPromptOptions: { sections: { other: "kept", sillytavern_preset: "stale" } } };
	await extension.handler("before_agent_start")(archivedEvent, {});
	assert.deepEqual(archivedEvent.systemPromptOptions.sections, { other: "kept" });
	const archivedPayload = { ...initialPayload };
	const archivedResult = await extension.handler("before_provider_request")(
		{ type: "before_provider_request", payload: archivedPayload },
		{ model: { api: "openai-completions" } },
	);
	assert.equal(archivedResult, undefined);
	assert.deepEqual(archivedPayload, initialPayload);
	await run(`use ${id}`);
	assert.match(ui.text(), /is archived\. Restore it first/);
	assert.equal((await reopened().getState()).activeId, null);

	await run(`restore ${id}`);
	assert.match(ui.text(), /restored "Edited benign"/);
	state = await reopened().getState();
	assert.equal(state.presets.find((preset) => preset.id === id).archived, false);
	assert.equal(state.activeId, null);
	await run(`use ${id}`);
	const restoredEvent = promptEvent();
	await extension.handler("before_agent_start")(restoredEvent, {});
	assert.match(restoredEvent.systemPromptOptions.sections.sillytavern_preset, /Edited benign/);

	await run("pause");
	assert.match(ui.text(), /effects paused/);
	state = await reopened().getState();
	assert.equal(state.paused, true);
	assert.equal(state.enabled, false);
	assert.equal(state.activeId, id);
	const pausedEvent = { ...promptEvent(), systemPromptOptions: { sections: { sillytavern_preset: "stale" } } };
	await extension.handler("before_agent_start")(pausedEvent, {});
	assert.equal("sillytavern_preset" in pausedEvent.systemPromptOptions.sections, false);
	const pausedPayload = { ...initialPayload };
	assert.equal(
		await extension.handler("before_provider_request")(
			{ type: "before_provider_request", payload: pausedPayload },
			{ model: { api: "openai-completions" } },
		),
		undefined,
	);
	assert.deepEqual(pausedPayload, initialPayload);
	await run(`preview ${id}`);
	previews = ui.kind("editor").filter((call) => call.title.startsWith("SillyTavern preview:"));
	assert.match(previews.at(-1).args[1], /Edited benign/);

	await run("resume");
	assert.match(ui.text(), /effects resumed/);
	state = await reopened().getState();
	assert.equal(state.enabled, true);
	const resumedEvent = promptEvent();
	await extension.handler("before_agent_start")(resumedEvent, {});
	assert.match(resumedEvent.systemPromptOptions.sections.sillytavern_preset, /Edited benign/);
	const resumedResult = await extension.handler("before_provider_request")(
		{ type: "before_provider_request", payload: initialPayload },
		{ model: { api: "openai-completions" } },
	);
	assert.deepEqual(resumedResult, { ...initialPayload, temperature: 0.35 });

	const decline = fakeContext(workspace, { confirm: false });
	await run(`delete ${id}`, decline.ctx);
	assert.match(decline.text(), /delete cancelled for "Edited benign"/);
	assert.equal((await reopened().getState()).presets.length, 2);
	assert.deepEqual(decline.kind("confirm").map((call) => call.title), ["Delete SillyTavern preset permanently?"]);
	assert.match(decline.kind("confirm")[0].args[1], /OS trash/);

	const accept = fakeContext(workspace, { confirm: true });
	await run(`delete ${id}`, accept.ctx);
	assert.match(accept.text(), /deleted "Edited benign" permanently/);
	state = await reopened().getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, null);
	assert.equal(state.presets[0].id, copySummary.id);
	assert.equal(existsSync(join(home, "sillytavern-presets", "originals", `${id}.json`)), false);
	assert.equal(existsSync(join(fakeTrash.directory, `${id}.json`)), true);
	const deletedEvent = { ...promptEvent(), systemPromptOptions: { sections: {} } };
	await extension.handler("before_agent_start")(deletedEvent, {});
	assert.deepEqual(deletedEvent.systemPromptOptions.sections, {});
	assert.equal(
		await extension.handler("before_provider_request")(
			{ type: "before_provider_request", payload: initialPayload },
			{ model: { api: "openai-completions" } },
		),
		undefined,
	);

	const noUi = fakeContext(workspace, { hasUI: false });
	await run(`delete ${copySummary.id}`, noUi.ctx);
	assert.match(noUi.text(), /requires explicit confirmation/);
	assert.equal((await reopened().getState()).presets.length, 1);
	await run(`delete ${copySummary.id} --confirm`, noUi.ctx);
	assert.match(noUi.text(), /deleted "Edited copy" permanently/);
	state = await reopened().getState();
	assert.equal(state.presets.length, 0);
	assert.equal(state.activeId, null);
	assert.equal(existsSync(join(fakeTrash.directory, `${copySummary.id}.json`)), true);
});

test("the interactive TUI menu and editors edit prompts, sampling, macros, groups and drafts without shortcuts", async (t) => {
	const home = makeHome(t);
	const workspace = join(home, "workspace");
	const fixtures = join(home, "fixtures");
	mkdirSync(workspace, { recursive: true });
	mkdirSync(fixtures, { recursive: true });
	const presetPath = join(fixtures, "tui benign.json");
	writeFileSync(presetPath, JSON.stringify(groupedDocument(), null, 2));
	const fakeTrash = installFakeTrash(home);
	const extension = installExtension(home, { trashExecutable: fakeTrash.executable });
	const command = extension.commands.get("sillytavern").handler;
	const setupUi = fakeContext(workspace);
	await command(`import ${presetPath}`, setupUi.ctx);
	const importedState = await new SillyTavernPresetStore({ agentDir: home }).getState();
	const id = importedState.presets[0].id;
	await command(`use ${id}`, setupUi.ctx);

	const mainActions = ["Edit a preset", "Close"];
	const editorActions = [
		"Edit name",
		"Edit prompts",
		"Select order group",
		"Edit sampling",
		"Edit macros",
		"Preview draft",
		"Save as new preset",
		"Save changes",
		"Back",
	];
	const detailActions = [
		"Edit content",
		"Set role",
		"Toggle enabled in this group",
		"Toggle enabled in this group",
		"Move up",
		"Back",
		"Edit name",
		"Edit content",
		"Back",
		"Remove prompt",
	];
	const samplingActions = ["Temperature", "Top P", "Max output tokens", "Apply max output tokens", "Seed", "Back"];
	const macroActions = ["user", "char", "Back"];
	let promptStep = 0;
	const script = {
		select(title, options) {
			if (title === "SillyTavern presets") return mainActions.shift();
			if (title === "SillyTavern: choose a preset to edit") return options.find((option) => option.includes(`[${id}]`));
			if (title.startsWith("SillyTavern editor:")) return editorActions.shift();
			if (title.startsWith("SillyTavern prompts:")) {
				const step = promptStep;
				promptStep += 1;
				if (step === 0) return options.find((option) => option.includes("Style ["));
				if (step === 1 || step === 3) return "Add prompt";
				if (step === 2) return options.find((option) => option.startsWith("Prompt 5: New prompt"));
				if (step === 4) return options.find((option) => option.startsWith("Prompt 6: New prompt"));
				if (step === 5) return "Back";
				throw new Error(`unexpected prompt menu step ${step}: ${options.join(", ")}`);
			}
			if (title.startsWith("SillyTavern prompt:")) return detailActions.shift();
			if (title.startsWith("SillyTavern sampling:")) {
				const action = samplingActions.shift();
				if (action === "Back") return "Back";
				return options.find((option) => option.startsWith(`${action} (`));
			}
			if (title.startsWith("SillyTavern macros:")) {
				const action = macroActions.shift();
				if (action === "Back") return "Back";
				return options.find((option) => option.startsWith(`{{${action}}}`));
			}
			if (title.startsWith("SillyTavern order groups:")) return options.find((option) => option.startsWith("Group 2:"));
			if (title.startsWith("Prompt role:")) return "assistant";
			throw new Error(`unexpected select dialog: ${title}`);
		},
		input(title) {
			if (title === "Preset name") return "TUI edited preset";
			if (title === "Edit prompt content: Style") return "TUI edited prompt content.";
			if (title === "Prompt name") return "Custom TUI guidance";
			if (title === "Edit prompt content: New prompt") return "Custom TUI guidance content.";
			if (title === "Name for the new preset") return "TUI saved copy";
			if (title.startsWith("Set Temperature (")) return "0.42";
			if (title.startsWith("Set Top P (")) return "0.83";
			if (title.startsWith("Set Max output tokens (")) return "1024";
			if (title.startsWith("Set Seed (")) return "";
			if (title.startsWith("Set {{user}} macro")) return "TUI User";
			if (title.startsWith("Set {{char}} macro")) return "TUI Char";
			throw new Error(`unexpected input dialog: ${title}`);
		},
		editor(title, prefill) {
			if (title.startsWith("Edit prompt content:")) {
				if (prefill === "Use short paragraphs.") return "TUI edited prompt content.";
				if (prefill === "") return "Custom TUI guidance content.";
				throw new Error(`unexpected content prefill: ${prefill}`);
			}
			if (title.startsWith("SillyTavern preview:")) return undefined;
			throw new Error(`unexpected editor dialog: ${title}`);
		},
		confirm(title, message) {
			if (title !== "Remove custom prompt?") throw new Error(`unexpected confirm: ${title}`);
			assert.match(message, /New prompt/);
			return true;
		},
	};
	const ui = fakeContext(workspace, script);
	await command("", ui.ctx);
	const errors = ui.calls.filter((call) => call.kind === "notify" && call.type !== "info");
	assert.deepEqual(errors, [], ui.text());
	assert.equal(mainActions.length, 0, ui.text());
	assert.equal(editorActions.length, 0, ui.text());
	assert.equal(detailActions.length, 0, ui.text());
	assert.equal(samplingActions.length, 0, ui.text());
	assert.equal(macroActions.length, 0, ui.text());
	assert.equal(promptStep, 6, ui.text());

	const reopened = new SillyTavernPresetStore({ agentDir: home });
	const state = await reopened.getState();
	assert.equal(state.presets.length, 2);
	assert.equal(state.activeId, id);
	const summary = state.presets.find((preset) => preset.id === id);
	assert.equal(summary.name, "TUI edited preset");
	assert.equal(summary.selectedOrderIndex, 1);
	assert.equal(summary.temperature, 0.42);
	assert.equal(summary.maxTokens, 1024);
	const saved = await reopened.getPreset(id);
	assert.deepEqual(saved.macros, { user: "TUI User", char: "TUI Char" });
	assert.equal(saved.params.temperature, 0.42);
	assert.equal(saved.params.maxTokens, 1024);
	assert.equal(saved.params.topP, 0.83);
	assert.equal(saved.params.seed, null);
	assert.deepEqual(saved.apply, { temperature: true, maxTokens: false });
	const style = saved.prompts.find((prompt) => prompt.identifier === "style");
	assert.equal(style.content, "TUI edited prompt content.");
	assert.equal(style.role, "assistant");
	assert.equal(style.enabled, true);
	const originalPrompts = saved.prompts.filter((prompt) => !prompt.identifier.startsWith("custom-"));
	assert.equal(originalPrompts.length, 4);
	const customPrompts = saved.prompts.filter((prompt) => prompt.identifier.startsWith("custom-"));
	assert.equal(customPrompts.length, 1);
	assert.equal(customPrompts[0].name, "Custom TUI guidance");
	assert.equal(customPrompts[0].content, "Custom TUI guidance content.");
	assert.equal(customPrompts[0].role, "system");
	assert.equal(customPrompts[0].enabled, true);
	assert.equal(customPrompts[0].marker, false);
	assert.equal(saved.prompts.some((prompt) => prompt.name === "New prompt"), false);
	const firstGroup = saved.orderGroups[0];
	assert.deepEqual(firstGroup.entries.slice(0, 3).map((entry) => entry.identifier), ["style", "main", "chatHistory"]);
	assert.equal(firstGroup.entries.find((entry) => entry.identifier === "style").enabled, true);
	assert.equal(firstGroup.entries.find((entry) => entry.identifier === "disabled").enabled, false);
	assert.equal(firstGroup.entries.filter((entry) => entry.identifier.startsWith("custom-")).length, 1);
	assert.equal(firstGroup.entries.at(-1).identifier, customPrompts[0].identifier);
	assert.equal(saved.selectedOrderIndex, 1);
	const copySummary = state.presets.find((preset) => preset.name === "TUI saved copy");
	assert.ok(copySummary);
	const copy = await reopened.getPreset(copySummary.id);
	assert.equal(copySummary.active, false);
	assert.equal(copy.archived, false);
	assert.equal(copy.prompts.some((prompt) => prompt.name === "Custom TUI guidance"), true);
	assert.equal(copy.params.topP, 0.83);
	assert.equal(copy.macros.user, "TUI User");
	assert.equal(copy.selectedOrderIndex, 1);

	const previews = ui.kind("editor").filter((call) => call.title.startsWith("SillyTavern preview:"));
	assert.equal(previews.length, 1);
	assert.match(previews[0].title, /"TUI edited preset" \(2 effective prompts, \d+ chars, unsaved draft\)/);
	const previewText = previews[0].args[1];
	assert.match(previewText, /# SillyTavern AI preset: TUI edited preset/);
	assert.match(previewText, /TUI edited prompt content\./);
	assert.match(previewText, /TUI User/);
	assert.match(previewText, /TUI Char/);
	assert.doesNotMatch(previewText, /Custom TUI guidance content\./);
	assert.ok(previewText.indexOf("TUI edited prompt content.") < previewText.indexOf("concise synthetic test assistant"));
});
