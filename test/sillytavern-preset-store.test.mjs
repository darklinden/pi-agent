import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	mkdirSync,
	existsSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	SillyTavernPresetError,
	SillyTavernPresetStore,
} from "../assets/sillytavern-presets.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP_ROOT = join(ROOT, "tmp");
const TRASH = join(ROOT, "bin", "trash");

function makeHome(t) {
	mkdirSync(TMP_ROOT, { recursive: true });
	const dir = mkdtempSync(join(TMP_ROOT, "sillytavern-presets-"));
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

function syntheticDocument() {
	return {
		preset_name: "Benign synthetic preset",
		vendor_unknown: { keep: "opaque", nested: [1, 2, 3] },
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
				content: "You are a concise synthetic test assistant.",
				system_prompt: true,
				marker: false,
				enabled: true,
				injection_position: 0,
				injection_depth: 4,
				injection_order: 100,
				custom_prompt_flag: "preserve-me",
			},
			{
				identifier: "style",
				name: "Style",
				role: "user",
				content: "Use short paragraphs.",
				system_prompt: false,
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

function syntheticMacroDocument() {
	return {
		preset_name: "Benign macro order preset",
		temperature: 0.6,
		openai_max_tokens: 768,
		top_p: 0.8,
		prompts: [
			{
				identifier: "alpha",
				name: "Alpha",
				role: "system",
				content: "Start {{setvar::tone::warm}}Tone={{getvar::tone}}. {{trim}}{{// hidden harmless note }}User={{user}} Char={{char}} Unknown={{keepThis}}.",
				enabled: true,
			},
			{
				identifier: "beta",
				name: "Beta",
				role: "user",
				content: "{{addvar::tone:: and calm}}Tone now {{getvar::tone}}. Counter={{incvar::count}}{{getvar::count}}/{{incvar::count}}{{getvar::count}}.",
				enabled: true,
			},
			{
				identifier: "disabled-prompt",
				name: "Disabled prompt",
				role: "assistant",
				content: "DISABLED PROMPT TEXT MUST NEVER INJECT",
				enabled: false,
			},
			{
				identifier: "marker-placeholder",
				name: "Marker placeholder",
				role: "system",
				content: "MARKER TEXT MUST NEVER INJECT",
				marker: true,
				enabled: true,
			},
			{
				identifier: "entry-disabled",
				name: "Entry disabled",
				role: "assistant",
				content: "ENTRY DISABLED TEXT MUST NEVER INJECT",
				enabled: true,
			},
			{
				identifier: "comments-only",
				name: "Comments only",
				role: "system",
				content: "{{// only a harmless comment}}{{trim}}   ",
				enabled: true,
			},
			{
				identifier: "second-group",
				name: "Second group",
				role: "assistant",
				content: "GROUP TWO {{user}}",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [
					{ identifier: "alpha", enabled: true },
					{ identifier: "beta", enabled: true },
					{ identifier: "disabled-prompt", enabled: true },
					{ identifier: "marker-placeholder", enabled: true },
					{ identifier: "entry-disabled", enabled: false },
					{ identifier: "comments-only", enabled: true },
					{ identifier: "unknown-entry", enabled: true },
				],
			},
			{
				character_id: 100002,
				order: [{ identifier: "second-group", enabled: true }],
			},
		],
	};
}

test("import normalizes a synthetic SillyTavern preset into the explicit home store", async (t) => {
	const home = makeHome(t);
	process.env.DSH_SILLYTAVERN_PRESETS_DIR = join(home, "forbidden-external-store");
	t.after(() => {
		delete process.env.DSH_SILLYTAVERN_PRESETS_DIR;
	});
	const store = new SillyTavernPresetStore({ agentDir: home });
	const preset = await store.importPreset(syntheticDocument(), { fileName: "benign-synthetic.json" });
	assert.equal(preset.name, "Benign synthetic preset");
	assert.equal(preset.sourceFileName, "benign-synthetic.json");
	assert.equal(preset.selectedOrderIndex, 0);
	assert.equal(preset.params.temperature, 0.7);
	assert.equal(preset.params.maxTokens, 512);
	assert.equal(preset.params.openaiMaxContext, 8192);
	assert.equal(preset.params.topP, 0.9);
	assert.equal(preset.params.topK, 50);
	assert.equal(preset.params.topA, 0.25);
	assert.equal(preset.params.minP, 0.05);
	assert.equal(preset.params.frequencyPenalty, 0.4);
	assert.equal(preset.params.presencePenalty, 0.2);
	assert.equal(preset.params.repetitionPenalty, 1.1);
	assert.equal(preset.params.seed, 12345);
	assert.deepEqual(preset.apply, { temperature: true, maxTokens: true });
	assert.deepEqual(preset.macros, { user: "", char: "" });
	assert.equal(preset.prompts.length, 4);
	assert.deepEqual(
		preset.prompts.map(({ identifier, name, role, enabled, marker, systemPrompt, injectionPosition, injectionDepth, injectionOrder }) => ({
			identifier,
			name,
			role,
			enabled,
			marker,
			systemPrompt,
			injectionPosition,
			injectionDepth,
			injectionOrder,
		})),
		[
			{ identifier: "main", name: "Main instruction", role: "system", enabled: true, marker: false, systemPrompt: true, injectionPosition: 0, injectionDepth: 4, injectionOrder: 100 },
			{ identifier: "style", name: "Style", role: "user", enabled: true, marker: false, systemPrompt: false, injectionPosition: 0, injectionDepth: 4, injectionOrder: 100 },
			{ identifier: "chatHistory", name: "Chat history placeholder", role: "system", enabled: true, marker: true, systemPrompt: false, injectionPosition: 0, injectionDepth: 4, injectionOrder: 100 },
			{ identifier: "disabled", name: "Disabled instruction", role: "assistant", enabled: false, marker: false, systemPrompt: false, injectionPosition: 0, injectionDepth: 4, injectionOrder: 100 },
		],
	);
	assert.deepEqual(preset.orderGroups, [
		{
			characterId: 100000,
			entries: [
				{ identifier: "main", enabled: true },
				{ identifier: "style", enabled: true },
				{ identifier: "chatHistory", enabled: true },
				{ identifier: "disabled", enabled: false },
			],
		},
	]);
	const state = await store.getState();
	assert.equal(state.activeId, null);
	assert.equal(state.enabled, true);
	assert.equal(state.paused, false);
	assert.equal(state.dataFile, join(home, "sillytavern-presets", "presets.json"));
	assert.equal(state.presets.length, 1);
	assert.equal(state.presets[0].name, "Benign synthetic preset");
	assert.equal(state.presets[0].active, false);
	assert.equal("raw" in preset, false);
	const persisted = JSON.parse(readFileSync(join(home, "sillytavern-presets", "presets.json"), "utf8"));
	assert.equal(persisted.presets.length, 1);
	assert.equal("raw" in persisted.presets[0], false);
	assert.deepEqual(JSON.parse(readFileSync(join(home, "sillytavern-presets", "originals", `${preset.id}.json`), "utf8")), syntheticDocument());
	assert.equal(existsSync(join(home, "forbidden-external-store")), false);
	assert.deepEqual(readdirSync(join(home, "sillytavern-presets")).sort(), ["originals", "presets.json"]);
});

test("import rejects non-AI artifacts and derives an ordered fallback group from prompts", async (t) => {
	const home = makeHome(t);
	const store = new SillyTavernPresetStore({ agentDir: home });
	const artifacts = [
		{ spec: "chara_card_v2", spec_version: "2.0", data: { name: "Synthetic harmless card", description: "Not a preset." } },
		{ entries: { "0": { key: ["synthetic"], content: "Synthetic harmless worldbook entry." } } },
		{ messages: [{ role: "user", content: "Synthetic harmless chat." }] },
		{ regex_scripts: [{ scriptName: "Synthetic harmless regex", findRegex: "/harmless/g" }] },
		{ extensions: { synthetic_harmless_extension: { enabled: true } } },
	];
	for (const artifact of artifacts) {
		await assert.rejects(
			store.importPreset(artifact, { fileName: "not-a-preset.json" }),
			(error) => error instanceof SillyTavernPresetError && error.code === "NOT_A_SILLYTAVERN_PRESET",
		);
	}
	const samplePrompts = [{ identifier: "benign", name: "Benign", role: "system", content: "Harmless prompt." }];
	const disguisedArtifacts = [
		{ ...artifacts[0], prompts: samplePrompts },
		{ ...artifacts[1], prompts: samplePrompts },
		{ ...artifacts[2], user_name: "Synthetic user", prompts: samplePrompts },
		{ ...artifacts[3], prompts: samplePrompts },
	];
	for (const artifact of disguisedArtifacts) {
		await assert.rejects(
			store.importPreset(artifact, { fileName: "disguised-artifact.json" }),
			(error) => error instanceof SillyTavernPresetError && error.code === "NOT_A_SILLYTAVERN_PRESET",
		);
	}
	await assert.rejects(
		store.importPreset("{ not valid JSON", { fileName: "broken.json" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "INVALID_PRESET_JSON",
	);
	await assert.rejects(
		store.importPreset({ prompts: [], prompt_order: [] }, { fileName: "empty.json" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "EMPTY_PRESET",
	);
	await assert.rejects(
		store.importPreset([{ prompts: [] }], { fileName: "array.json" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "INVALID_PRESET",
	);
	assert.equal((await store.getState()).presets.length, 0);
	const fallbackDocument = {
		prompts: [
			{ identifier: "first-duplicate", name: "First duplicate", content: "Harmless first.", role: "unexpected-role" },
			{ identifier: "first-duplicate", name: "Second duplicate", content: "Harmless second.", role: "user" },
			{ identifier: "second-duplicate", name: "Third duplicate", role: "assistant", content: "Harmless third." },
		],
	};
	const first = await store.importPreset(fallbackDocument, { fileName: "  benign fallback.JSON  " });
	assert.equal(first.name, "benign fallback");
	assert.equal(first.sourceFileName, "benign fallback.JSON");
	assert.deepEqual(first.prompts.map((item) => [item.identifier, item.name, item.role]), [
		["first-duplicate", "First duplicate", "system"],
		["first-duplicate#2", "Second duplicate", "user"],
		["second-duplicate", "Third duplicate", "assistant"],
	]);
	assert.deepEqual(first.orderGroups, [
		{
			characterId: null,
			entries: [
				{ identifier: "first-duplicate", enabled: true },
				{ identifier: "first-duplicate#2", enabled: true },
				{ identifier: "second-duplicate", enabled: true },
			],
		},
	]);
	const second = await store.importPreset(fallbackDocument, { fileName: "benign fallback.JSON" });
	assert.equal(second.name, "benign fallback (2)");
	const namedOrder = {
		preset_name: "Order alias preset",
		prompts: [
			{ identifier: "kept", content: "Harmless kept." },
			{ identifier: "also", content: "Harmless also." },
		],
		prompt_order: [
			{
				character_id: 100009,
				entries: ["also", { identifier: "unknown", enabled: true }, { identifier: "also", enabled: false }, { identifier: "kept", enabled: false }],
			},
		],
	};
	const aliased = await store.importPreset(JSON.stringify(namedOrder), { fileName: "alias.json" });
	assert.deepEqual(aliased.orderGroups, [
		{
			characterId: 100009,
			entries: [
				{ identifier: "also", enabled: true },
				{ identifier: "kept", enabled: false },
			],
		},
	]);
	assert.equal((await store.getState()).presets.length, 3);
});

test("save edits every lifecycle field atomically while preserving the original JSON", async (t) => {
	const home = makeHome(t);
	let now = 1_000;
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => now });
	const document = syntheticDocument();
	document.prompt_order.push({
		character_id: 100001,
		order: [{ identifier: "style", enabled: true }],
	});
	const imported = await store.importPreset(document, { fileName: "benign-editable.json" });
	const detail = await store.getPreset(imported.id);
	assert.equal("raw" in detail, false);
	assert.notEqual(detail, imported);
	const draft = structuredClone(detail);
	draft.name = "Benign edited preset";
	draft.prompts[0].content = "Harmless edited instruction.";
	draft.prompts[1].role = "assistant";
	draft.prompts[1].name = "Edited style";
	draft.prompts[1].enabled = false;
	draft.orderGroups[0].entries = [
		{ identifier: "style", enabled: true },
		{ identifier: "main", enabled: true },
	];
	draft.selectedOrderIndex = 1;
	draft.params = {
		temperature: 0.35,
		maxTokens: 1024,
		openaiMaxContext: 4096,
		topP: 0.85,
		topK: 42,
		topA: 0.15,
		minP: 0.02,
		frequencyPenalty: -0.1,
		presencePenalty: 0.3,
		repetitionPenalty: 1.05,
		seed: 999,
	};
	draft.apply = { temperature: true, maxTokens: false };
	draft.macros = { user: "  Synthetic User  ", char: "  Synthetic Character  " };
	now = 2_000;
	const saved = await store.savePreset(imported.id, draft);
	assert.equal(saved.name, "Benign edited preset");
	assert.equal(saved.importedAt, 1_000);
	assert.equal(saved.updatedAt, 2_000);
	assert.equal(saved.prompts[0].content, "Harmless edited instruction.");
	assert.equal(saved.prompts[1].role, "assistant");
	assert.equal(saved.prompts[1].name, "Edited style");
	assert.equal(saved.prompts[1].enabled, false);
	assert.deepEqual(saved.orderGroups[0].entries, [
		{ identifier: "style", enabled: true },
		{ identifier: "main", enabled: true },
	]);
	assert.equal(saved.selectedOrderIndex, 1);
	assert.deepEqual(saved.params, {
		temperature: 0.35,
		maxTokens: 1024,
		openaiMaxContext: 4096,
		topP: 0.85,
		topK: 42,
		topA: 0.15,
		minP: 0.02,
		frequencyPenalty: -0.1,
		presencePenalty: 0.3,
		repetitionPenalty: 1.05,
		seed: 999,
	});
	assert.deepEqual(saved.apply, { temperature: true, maxTokens: false });
	assert.deepEqual(saved.macros, { user: "Synthetic User", char: "Synthetic Character" });
	const backup = JSON.parse(readFileSync(join(home, "sillytavern-presets", "presets.json.bak"), "utf8"));
	assert.equal(backup.presets[0].name, "Benign synthetic preset");
	assert.equal(backup.presets[0].prompts[0].content, "You are a concise synthetic test assistant.");
	assert.deepEqual(JSON.parse(readFileSync(join(home, "sillytavern-presets", "originals", `${imported.id}.json`), "utf8")), document);
	const reopened = new SillyTavernPresetStore({ agentDir: home });
	assert.deepEqual(await reopened.getPreset(imported.id), saved);
	const files = readdirSync(join(home, "sillytavern-presets"));
	assert.deepEqual(files.sort(), ["originals", "presets.json", "presets.json.bak"]);
	assert.equal(files.some((name) => name.includes(".tmp")), false);
	const partialNow = () => now;
	now = 3_000;
	const partialStore = new SillyTavernPresetStore({ agentDir: home, now: partialNow });
	const partial = await partialStore.savePreset(imported.id, {
		params: { temperature: 0.45, openai_max_tokens: 2048 },
		apply: { maxTokens: true },
		macros: { char: "Only Character Changed" },
	});
	assert.equal(partial.params.temperature, 0.45);
	assert.equal(partial.params.maxTokens, 2048);
	assert.equal(partial.params.topP, 0.85);
	assert.equal(partial.params.seed, 999);
	assert.deepEqual(partial.apply, { temperature: true, maxTokens: true });
	assert.deepEqual(partial.macros, { user: "Synthetic User", char: "Only Character Changed" });
	assert.equal(partial.name, "Benign edited preset");
	assert.equal(partial.prompts[0].content, "Harmless edited instruction.");
	await assert.rejects(
		store.savePreset("missing-preset-id", { name: "No-op" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
});

test("preview renders selected prompt order and macros without persisting drafts or calling a model", async (t) => {
	const home = makeHome(t);
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => 5_000 });
	const imported = await store.importPreset(syntheticMacroDocument(), { fileName: "benign-macros.json" });
	const before = await store.getState();
	assert.equal(before.presets[0].effectivePromptCount, 2);
	const unconfigured = await store.previewPreset(imported.id);
	assert.match(unconfigured.text, /User=\{\{user\}\} Char=\{\{char\}\} Unknown=\{\{keepThis\}\}\./);
	assert.equal(unconfigured.effectivePromptCount, 2);
	assert.equal(unconfigured.enabledPrompts, 2);
	assert.deepEqual(readdirSync(join(home, "sillytavern-presets")).sort(), ["originals", "presets.json"]);
	await store.savePreset(imported.id, { macros: { user: "Tester", char: "SyntheticBot" } });
	const preview = await store.previewPreset(imported.id);
	const expected = [
		"# SillyTavern AI preset: Benign macro order preset",
		"The following is user-authored guidance imported from a SillyTavern AI preset. Apply it consistently to this conversation.",
		"## Alpha\n\nStart Tone=warm. User=Tester Char=SyntheticBot Unknown={{keepThis}}.",
		"## Beta\n\nTone now warm and calm. Counter=1/2.",
	].join("\n\n");
	assert.equal(preview.text, expected);
	assert.equal(preview.chars, expected.length);
	assert.equal(preview.effectivePromptCount, 2);
	assert.equal(preview.enabledPrompts, 2);
	assert.doesNotMatch(preview.text, /MUST NEVER INJECT|hidden harmless note|\{\{trim\}\}|\{\{setvar|\{\{getvar|\{\{incvar|\{\{addvar/);
	assert.equal((await store.getState()).presets[0].effectivePromptCount, 2);
	const backupBeforeDraft = readFileSync(join(home, "sillytavern-presets", "presets.json.bak"), "utf8");
	const draftPreview = await store.previewPreset(imported.id, {
		selectedOrderIndex: 1,
		macros: { user: "TemporaryUser", char: "TemporaryChar" },
	});
	assert.equal(
		draftPreview.text,
		[
			"# SillyTavern AI preset: Benign macro order preset",
			"The following is user-authored guidance imported from a SillyTavern AI preset. Apply it consistently to this conversation.",
			"## Second group\n\nGROUP TWO TemporaryUser",
		].join("\n\n"),
	);
	assert.equal(draftPreview.effectivePromptCount, 1);
	const saved = await store.getPreset(imported.id);
	assert.equal(saved.selectedOrderIndex, 0);
	assert.deepEqual(saved.macros, { user: "Tester", char: "SyntheticBot" });
	assert.equal(readFileSync(join(home, "sillytavern-presets", "presets.json.bak"), "utf8"), backupBeforeDraft);
	const emptyDraft = await store.previewPreset(imported.id, {
		prompts: [{ identifier: "empty", name: "Empty", content: "   ", enabled: true }],
		orderGroups: [{ characterId: null, entries: [{ identifier: "empty", enabled: true }] }],
	});
	assert.equal(emptyDraft.text, "");
	assert.equal(emptyDraft.chars, 0);
	assert.equal(emptyDraft.effectivePromptCount, 0);
	await assert.rejects(
		store.previewPreset("missing-preset-id"),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
});

test("selection, pause, resume, archive and restore stop or restore effective state deterministically", async (t) => {
	const home = makeHome(t);
	let now = 10_000;
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => now });
	const firstDoc = syntheticDocument();
	const secondDoc = syntheticDocument();
	secondDoc.preset_name = "Benign second synthetic preset";
	secondDoc.temperature = 0.8;
	secondDoc.openai_max_tokens = 640;
	const first = await store.importPreset(firstDoc, { fileName: "benign-first.json" });
	const second = await store.importPreset(secondDoc, { fileName: "benign-second.json" });
	assert.equal(await store.getActivePreset(), null);
	assert.deepEqual(await store.requestOverrides(), {});
	now = 11_000;
	let state = await store.selectPreset(first.id);
	assert.equal(state.enabled, true);
	assert.equal(state.paused, false);
	assert.equal(state.activeId, first.id);
	assert.deepEqual(state.presets.map((item) => [item.name, item.active, item.effective]), [
		["Benign synthetic preset", true, true],
		["Benign second synthetic preset", false, false],
	]);
	assert.equal((await store.getActivePreset()).id, first.id);
	assert.deepEqual(await store.requestOverrides(), { temperature: 0.7, maxTokens: 512 });
	await store.savePreset(first.id, { apply: { temperature: false, maxTokens: true } });
	assert.deepEqual(await store.requestOverrides(), { maxTokens: 512 });
	await store.savePreset(first.id, { apply: { temperature: false, maxTokens: false } });
	assert.deepEqual(await store.requestOverrides(), {});
	state = await store.selectPreset(second.id);
	assert.equal(state.activeId, second.id);
	assert.equal((await store.getActivePreset()).id, second.id);
	assert.deepEqual(await store.requestOverrides(), { temperature: 0.8, maxTokens: 640 });
	now = 12_000;
	state = await store.pause();
	assert.equal(state.enabled, false);
	assert.equal(state.paused, true);
	assert.equal(state.activeId, second.id);
	assert.equal(state.presets[1].active, true);
	assert.equal(state.presets[1].effective, false);
	assert.equal(await store.getActivePreset(), null);
	assert.deepEqual(await store.requestOverrides(), {});
	assert.ok((await store.previewPreset(second.id)).text.includes("# SillyTavern AI preset: Benign second synthetic preset"));
	const reopened = new SillyTavernPresetStore({ agentDir: home, now: () => now });
	const reopenedState = await reopened.getState();
	assert.equal(reopenedState.paused, true);
	assert.equal(reopenedState.enabled, false);
	assert.equal(reopenedState.activeId, second.id);
	assert.equal(await reopened.getActivePreset(), null);
	state = await reopened.resume();
	assert.equal(state.enabled, true);
	assert.equal(state.paused, false);
	assert.equal((await reopened.getActivePreset()).id, second.id);
	assert.deepEqual(await reopened.requestOverrides(), { temperature: 0.8, maxTokens: 640 });
	now = 13_000;
	const archivedActive = await reopened.archivePreset(second.id);
	assert.equal(archivedActive.archived, true);
	assert.equal(archivedActive.updatedAt, 13_000);
	state = await reopened.getState();
	assert.equal(state.activeId, null);
	assert.equal(state.presets[1].archived, true);
	assert.equal(state.presets[1].active, false);
	assert.equal(await reopened.getActivePreset(), null);
	assert.deepEqual(await reopened.requestOverrides(), {});
	await assert.rejects(
		reopened.selectPreset(second.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_ARCHIVED",
	);
	const restored = await reopened.restorePreset(second.id);
	assert.equal(restored.archived, false);
	assert.equal((await reopened.getState()).activeId, null);
	assert.equal(await reopened.getActivePreset(), null);
	state = await reopened.selectPreset(first.id);
	assert.equal(state.activeId, first.id);
	await reopened.archivePreset(second.id);
	assert.equal((await reopened.getState()).activeId, first.id);
	assert.equal((await reopened.getActivePreset()).id, first.id);
	await reopened.restorePreset(second.id);
	await reopened.pause();
	state = await reopened.selectPreset(second.id);
	assert.equal(state.enabled, true);
	assert.equal(state.activeId, second.id);
	assert.equal((await reopened.getActivePreset()).id, second.id);
	await assert.rejects(
		reopened.selectPreset("missing-preset-id"),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	await assert.rejects(
		reopened.archivePreset("missing-preset-id"),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	await assert.rejects(
		reopened.restorePreset("missing-preset-id"),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
});

test("export merges edits into ST-compatible JSON, preserves unknown fields, and round-trips on re-import", async (t) => {
	const home = makeHome(t);
	let now = 20_000;
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => now });
	const originalDocument = syntheticDocument();
	const imported = await store.importPreset(originalDocument, { fileName: "benign-export.json" });
	const draft = await store.getPreset(imported.id);
	draft.name = "Benign exported preset";
	draft.prompts[0].name = "Edited Main";
	draft.prompts[0].content = "Harmless export instruction.";
	draft.prompts[0].role = "assistant";
	draft.prompts[1].content = "Harmless edited style.";
	draft.prompts[1].enabled = false;
	draft.prompts[3].enabled = true;
	draft.prompts.push({
		identifier: "added",
		name: "Added block",
		role: "user",
		content: "Harmless added block.",
		marker: false,
		systemPrompt: false,
		injectionPosition: 1,
		injectionDepth: 2,
		injectionOrder: 50,
		enabled: true,
	});
	draft.orderGroups[0].entries.push({ identifier: "added", enabled: true });
	draft.params = {
		temperature: 0.25,
		maxTokens: 2048,
		openaiMaxContext: 4096,
		topP: 0.75,
		topK: 30,
		topA: 0.1,
		minP: 0.03,
		frequencyPenalty: -0.2,
		presencePenalty: 0.25,
		repetitionPenalty: 1.2,
		seed: null,
	};
	draft.apply = { temperature: true, maxTokens: false };
	draft.macros = { user: "ExportUser", char: "ExportChar" };
	now = 21_000;
	await store.savePreset(imported.id, draft);
	const beforeExportState = await store.getState();
	const beforeExportBackup = readFileSync(join(home, "sillytavern-presets", "presets.json.bak"), "utf8");
	const exported = await store.exportPreset(imported.id);
	assert.equal(exported.fileName, "Benign exported preset.json");
	const document = JSON.parse(exported.json);
	assert.equal(document.preset_name, "Benign exported preset");
	assert.deepEqual(document.vendor_unknown, originalDocument.vendor_unknown);
	assert.equal(document.temperature, 0.25);
	assert.equal(document.openai_max_tokens, 2048);
	assert.equal(document.openai_max_context, 4096);
	assert.equal(document.top_p, 0.75);
	assert.equal(document.top_k, 30);
	assert.equal(document.top_a, 0.1);
	assert.equal(document.min_p, 0.03);
	assert.equal(document.frequency_penalty, -0.2);
	assert.equal(document.presence_penalty, 0.25);
	assert.equal(document.repetition_penalty, 1.2);
	assert.equal("seed" in document, false);
	for (const normalizedKey of [
		"apply",
		"macros",
		"maxTokens",
		"openaiMaxContext",
		"topP",
		"topK",
		"topA",
		"minP",
		"frequencyPenalty",
		"presencePenalty",
		"repetitionPenalty",
	]) {
		assert.equal(normalizedKey in document, false, `unexpected normalized export key ${normalizedKey}`);
	}
	assert.equal(document.prompts.length, 5);
	assert.deepEqual(document.prompts[0], {
		identifier: "main",
		name: "Edited Main",
		role: "assistant",
		content: "Harmless export instruction.",
		system_prompt: true,
		marker: false,
		enabled: true,
		injection_position: 0,
		injection_depth: 4,
		injection_order: 100,
		custom_prompt_flag: "preserve-me",
	});
	assert.equal(document.prompts[1].identifier, "style");
	assert.equal(document.prompts[1].name, "Style");
	assert.equal(document.prompts[1].role, "user");
	assert.equal(document.prompts[1].content, "Harmless edited style.");
	assert.equal(document.prompts[1].enabled, false);
	assert.equal(document.prompts[1].marker, false);
	assert.equal(document.prompts[1].system_prompt, false);
	assert.equal(document.prompts[1].injection_position, 0);
	assert.equal(document.prompts[1].injection_depth, 4);
	assert.equal(document.prompts[1].injection_order, 100);
	assert.equal("custom_prompt_flag" in document.prompts[1], false);
	assert.equal(document.prompts[2].marker, true);
	assert.equal(document.prompts[3].identifier, "disabled");
	assert.equal(document.prompts[3].enabled, true);
	assert.deepEqual(document.prompts[4], {
		identifier: "added",
		name: "Added block",
		role: "user",
		content: "Harmless added block.",
		marker: false,
		system_prompt: false,
		injection_position: 1,
		injection_depth: 2,
		injection_order: 50,
		enabled: true,
	});
	assert.deepEqual(document.prompt_order, [
		{
			character_id: 100000,
			order: [
				{ identifier: "main", enabled: true },
				{ identifier: "style", enabled: true },
				{ identifier: "chatHistory", enabled: true },
				{ identifier: "disabled", enabled: false },
				{ identifier: "added", enabled: true },
			],
		},
	]);
	assert.deepEqual(JSON.parse(readFileSync(join(home, "sillytavern-presets", "originals", `${imported.id}.json`), "utf8")), originalDocument);
	assert.deepEqual(await store.getState(), beforeExportState);
	assert.equal(readFileSync(join(home, "sillytavern-presets", "presets.json.bak"), "utf8"), beforeExportBackup);
	now = 22_000;
	const reimported = await store.importPreset(exported.json, { fileName: exported.fileName });
	assert.notEqual(reimported.id, imported.id);
	assert.equal(reimported.name, "Benign exported preset (2)");
	assert.equal(reimported.sourceFileName, "Benign exported preset.json");
	assert.equal(reimported.importedAt, 22_000);
	assert.equal(reimported.updatedAt, 22_000);
	assert.deepEqual(reimported.prompts, draft.prompts);
	assert.deepEqual(reimported.orderGroups, draft.orderGroups);
	assert.equal(reimported.selectedOrderIndex, draft.selectedOrderIndex);
	assert.deepEqual(reimported.params, draft.params);
	assert.deepEqual(reimported.apply, { temperature: true, maxTokens: true });
	assert.deepEqual(reimported.macros, { user: "", char: "" });
	assert.equal(reimported.archived, false);
	assert.deepEqual(JSON.parse(readFileSync(join(home, "sillytavern-presets", "originals", `${reimported.id}.json`), "utf8")), document);
	const reexported = JSON.parse((await store.exportPreset(reimported.id)).json);
	assert.equal(reexported.preset_name, reimported.name);
	assert.deepEqual(reexported.vendor_unknown, document.vendor_unknown);
	assert.deepEqual(reexported.prompts, document.prompts);
	assert.deepEqual(reexported.prompt_order, document.prompt_order);
	assert.equal(reexported.temperature, document.temperature);
	assert.equal(reexported.openai_max_tokens, document.openai_max_tokens);
	await assert.rejects(
		store.exportPreset("missing-preset-id"),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	const duplicateDocument = {
		preset_name: "Benign duplicate export",
		prompts: [
			{ identifier: "repeat", name: "First repeat", role: "system", content: "Harmless first repeat.", custom_duplicate_flag: "first-original" },
			{ identifier: "repeat", name: "Second repeat", role: "user", content: "Harmless second repeat.", custom_duplicate_flag: "second-original" },
		],
	};
	const duplicateImported = await store.importPreset(duplicateDocument, { fileName: "benign-duplicate-export.json" });
	const duplicateExport = await store.exportPreset(duplicateImported.id);
	const duplicateDocumentOut = JSON.parse(duplicateExport.json);
	assert.deepEqual(
		duplicateDocumentOut.prompts.map((item) => [item.identifier, item.custom_duplicate_flag]),
		[["repeat", "first-original"], ["repeat#2", "second-original"]],
	);
	const duplicateReimported = await store.importPreset(duplicateExport.json, { fileName: "benign-duplicate-roundtrip.json" });
	const duplicateReexport = JSON.parse((await store.exportPreset(duplicateReimported.id)).json);
	assert.deepEqual(
		duplicateReexport.prompts.map((item) => [item.identifier, item.custom_duplicate_flag]),
		[["repeat", "first-original"], ["repeat#2", "second-original"]],
	);
});

test("save-as, duplicate, and blank creation keep independent records and originals", async (t) => {
	const home = makeHome(t);
	let now = 30_000;
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => now });
	const originalDocument = syntheticDocument();
	const imported = await store.importPreset(originalDocument, { fileName: "benign-copy-source.json" });
	now = 31_000;
	const savedSource = await store.savePreset(imported.id, {
		prompts: [{ identifier: "main", name: "Edited Main", role: "system", content: "Harmless edited source.", enabled: true }],
		orderGroups: [{ characterId: 100000, entries: [{ identifier: "main", enabled: true }] }],
		params: { temperature: 0.3 },
		apply: { temperature: true, maxTokens: false },
		macros: { user: "SourceUser", char: "SourceChar" },
	});
	await store.selectPreset(imported.id);
	now = 32_000;
	const copyDraft = structuredClone(await store.getPreset(imported.id));
	copyDraft.name = "Benign saved copy";
	copyDraft.prompts[0].content = "Harmless copied instruction.";
	copyDraft.params.temperature = 0.42;
	copyDraft.macros.user = "CopyUser";
	const copy = await store.saveAsPreset(imported.id, copyDraft);
	assert.notEqual(copy.id, imported.id);
	assert.equal(copy.name, "Benign saved copy");
	assert.equal(copy.sourceFileName, savedSource.sourceFileName);
	assert.equal(copy.importedAt, 32_000);
	assert.equal(copy.updatedAt, 32_000);
	assert.equal(copy.archived, false);
	assert.equal(copy.prompts[0].content, "Harmless copied instruction.");
	assert.equal(copy.params.temperature, 0.42);
	assert.equal(copy.params.maxTokens, 512);
	assert.equal(copy.params.topP, 0.9);
	assert.deepEqual(copy.apply, { temperature: true, maxTokens: false });
	assert.deepEqual(copy.macros, { user: "CopyUser", char: "SourceChar" });
	const sourceAfter = await store.getPreset(imported.id);
	assert.deepEqual(sourceAfter, savedSource);
	assert.equal((await store.getState()).activeId, imported.id);
	assert.equal((await store.getActivePreset()).id, imported.id);
	assert.deepEqual(JSON.parse(readFileSync(join(home, "sillytavern-presets", "originals", `${copy.id}.json`), "utf8")), originalDocument);
	const copyExport = JSON.parse((await store.exportPreset(copy.id)).json);
	assert.equal(copyExport.preset_name, "Benign saved copy");
	assert.equal(copyExport.prompts[0].content, "Harmless copied instruction.");
	assert.equal(copyExport.prompts[0].custom_prompt_flag, "preserve-me");
	assert.equal(copyExport.temperature, 0.42);
	assert.equal(copyExport.openai_max_tokens, 512);
	assert.deepEqual(copyExport.vendor_unknown, originalDocument.vendor_unknown);
	now = 33_000;
	const duplicate = await store.duplicatePreset(copy.id);
	assert.notEqual(duplicate.id, copy.id);
	assert.equal(duplicate.name, "Benign saved copy (copy)");
	assert.equal(duplicate.prompts[0].content, "Harmless copied instruction.");
	assert.equal(duplicate.params.temperature, 0.42);
	assert.equal(duplicate.importedAt, 33_000);
	await store.archivePreset(copy.id);
	now = 34_000;
	const explicitNameCopy = await store.saveAsPreset(copy.id, { name: "Benign explicit clone" });
	assert.equal(explicitNameCopy.name, "Benign explicit clone");
	assert.equal(explicitNameCopy.archived, false);
	assert.equal(explicitNameCopy.prompts[0].content, "Harmless copied instruction.");
	const namedStringCopy = await store.saveAsPreset(imported.id, "Benign named save-as");
	assert.equal(namedStringCopy.name, "Benign named save-as");
	assert.equal(namedStringCopy.prompts[0].content, "Harmless edited source.");
	assert.equal(namedStringCopy.params.temperature, 0.3);
	now = 35_000;
	const blank = await store.createPreset("Benign blank");
	assert.notEqual(blank.id, null);
	assert.equal(blank.id.length > 0, true);
	assert.equal(blank.name, "Benign blank");
	assert.equal(blank.sourceFileName, "");
	assert.equal(blank.importedAt, 35_000);
	assert.equal(blank.updatedAt, 35_000);
	assert.equal(blank.archived, false);
	assert.deepEqual(blank.prompts, []);
	assert.deepEqual(blank.orderGroups, [{ characterId: null, entries: [] }]);
	assert.deepEqual(blank.params, {
		temperature: null,
		maxTokens: null,
		openaiMaxContext: null,
		topP: null,
		topK: null,
		topA: null,
		minP: null,
		frequencyPenalty: null,
		presencePenalty: null,
		repetitionPenalty: null,
		seed: null,
	});
	assert.deepEqual(blank.apply, { temperature: false, maxTokens: false });
	assert.deepEqual(blank.macros, { user: "", char: "" });
	assert.deepEqual(JSON.parse(readFileSync(join(home, "sillytavern-presets", "originals", `${blank.id}.json`), "utf8")), {});
	const blankExport = await store.exportPreset(blank.id);
	assert.equal(blankExport.fileName, "Benign blank.json");
	assert.deepEqual(JSON.parse(blankExport.json), {
		preset_name: "Benign blank",
		prompts: [],
		prompt_order: [{ character_id: 100000, order: [] }],
	});
	const blankReimport = await store.importPreset(blankExport.json, { fileName: blankExport.fileName });
	assert.equal(blankReimport.name, "Benign blank (2)");
	assert.deepEqual(blankReimport.prompts, []);
	assert.equal((await store.getState()).presets.length, 7);
	assert.equal((await store.getState()).activeId, imported.id);
	await assert.rejects(
		store.saveAsPreset("missing-preset-id"),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
});

test("confirmed deletion moves only the stored preset to the real OS trash and stops it immediately", async (t) => {
	const home = makeHome(t);
	const now = () => 40_000;
	const store = new SillyTavernPresetStore({ agentDir: home, now });
	const targetDoc = syntheticDocument();
	const survivorDoc = syntheticDocument();
	survivorDoc.preset_name = "Benign surviving preset";
	const otherDoc = syntheticDocument();
	otherDoc.preset_name = "Benign non-active preset";
	const target = await store.importPreset(targetDoc, { fileName: "benign-target.json" });
	const survivor = await store.importPreset(survivorDoc, { fileName: "benign-survivor.json" });
	const other = await store.importPreset(otherDoc, { fileName: "benign-other.json" });
	await store.selectPreset(target.id);
	const storeRoot = join(home, "sillytavern-presets");
	const originalPath = join(storeRoot, "originals", `${target.id}.json`);
	const stateBefore = await store.getState();
	const activeBefore = await store.getActivePreset();
	const overridesBefore = await store.requestOverrides();
	assert.notDeepEqual(overridesBefore, {});
	const filesBefore = readdirSync(storeRoot).sort();
	const activeBytesBefore = readFileSync(join(storeRoot, "presets.json"), "utf8");
	const backupBytesBefore = readFileSync(join(storeRoot, "presets.json.bak"), "utf8");
	for (const confirmation of [undefined, null, false, true, 1, "yes", {}, { confirmed: true }, { confirm: "yes" }]) {
		await assert.rejects(
			confirmation === undefined ? store.deletePreset(target.id) : store.deletePreset(target.id, confirmation),
			(error) => error instanceof SillyTavernPresetError && error.code === "DELETE_CONFIRMATION_REQUIRED",
		);
		assert.deepEqual(await store.getState(), stateBefore);
		assert.deepEqual(await store.getActivePreset(), activeBefore);
		assert.deepEqual(await store.requestOverrides(), overridesBefore);
		assert.equal(readFileSync(originalPath, "utf8"), `${JSON.stringify(targetDoc, null, 2)}\n`);
		assert.equal(readFileSync(join(storeRoot, "presets.json"), "utf8"), activeBytesBefore);
		assert.equal(readFileSync(join(storeRoot, "presets.json.bak"), "utf8"), backupBytesBefore);
		assert.deepEqual(readdirSync(storeRoot).sort(), filesBefore);
	}
	const deleted = await store.deletePreset(target.id, { confirm: true });
	assert.deepEqual(deleted.deleted, { id: target.id, name: "Benign synthetic preset" });
	assert.equal(deleted.state.activeId, null);
	assert.equal(deleted.state.enabled, true);
	assert.deepEqual(deleted.state.presets.map((item) => item.id), [survivor.id, other.id]);
	assert.equal(await store.getActivePreset(), null);
	assert.deepEqual(await store.requestOverrides(), {});
	assert.equal(existsSync(originalPath), false);
	await assert.rejects(
		store.getPreset(target.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	await assert.rejects(
		store.previewPreset(target.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	await assert.rejects(
		store.exportPreset(target.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	await assert.rejects(
		store.selectPreset(target.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	await assert.rejects(
		store.restorePreset(target.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_NOT_FOUND",
	);
	const activeState = JSON.parse(readFileSync(join(storeRoot, "presets.json"), "utf8"));
	const backupState = JSON.parse(readFileSync(join(storeRoot, "presets.json.bak"), "utf8"));
	for (const stateDocument of [activeState, backupState]) {
		assert.equal(JSON.stringify(stateDocument).includes(target.id), false);
		assert.equal(JSON.stringify(stateDocument).includes(target.name), false);
		assert.equal(JSON.stringify(stateDocument).includes("Harmless export"), false);
	}
	assert.deepEqual(readdirSync(storeRoot).sort(), ["originals", "presets.json", "presets.json.bak"]);
	assert.deepEqual(readdirSync(join(storeRoot, "originals")).sort(), [`${survivor.id}.json`, `${other.id}.json`].sort());
	if (process.platform === "darwin") {
		const trashedName = readdirSync(join(process.env.HOME, ".Trash"))
			.find((name) => name.startsWith(`${target.id}.json`));
		assert.equal(typeof trashedName, "string", "synthetic original is absent from the host Trash");
		const trashedOriginal = join(process.env.HOME, ".Trash", trashedName);
		assert.equal(readFileSync(trashedOriginal, "utf8"), `${JSON.stringify(targetDoc, null, 2)}\n`);
	}
	await store.selectPreset(survivor.id);
	assert.equal((await store.getActivePreset()).id, survivor.id);
	assert.deepEqual(await store.requestOverrides(), { temperature: 0.7, maxTokens: 512 });
	const nonActiveDeleted = await store.deletePreset(other.id, { confirm: true });
	assert.equal(nonActiveDeleted.state.activeId, survivor.id);
	assert.equal((await store.getActivePreset()).id, survivor.id);
	assert.deepEqual(nonActiveDeleted.state.presets.map((item) => item.id), [survivor.id]);
	assert.equal(existsSync(join(storeRoot, "originals", `${other.id}.json`)), false);
	const reopened = new SillyTavernPresetStore({ agentDir: home });
	assert.deepEqual((await reopened.getState()).presets.map((item) => item.id), [survivor.id]);
	assert.equal((await reopened.getActivePreset()).id, survivor.id);
});

test("deletion keeps the active preset and original intact when the OS trash helper fails or lies", async (t) => {
	const home = makeHome(t);
	const fakeTrash = join(home, "synthetic-trash-double.sh");
	writeFileSync(fakeTrash, "#!/bin/sh\nprintf 'synthetic trash backend unavailable\\n' >&2\nexit 1\n", { mode: 0o755 });
	chmodSync(fakeTrash, 0o755);
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => 50_000, trashExecutable: fakeTrash });
	const imported = await store.importPreset(syntheticDocument(), { fileName: "benign-failed-trash.json" });
	await store.selectPreset(imported.id);
	const storeRoot = join(home, "sillytavern-presets");
	const originalPath = join(storeRoot, "originals", `${imported.id}.json`);
	const stateBefore = await store.getState();
	const activeBefore = await store.getActivePreset();
	const activeBytesBefore = readFileSync(join(storeRoot, "presets.json"), "utf8");
	const originalBytesBefore = readFileSync(originalPath, "utf8");
	const backupBefore = readFileSync(join(storeRoot, "presets.json.bak"), "utf8");
	await assert.rejects(
		store.deletePreset(imported.id, { confirm: true }),
		(error) => error instanceof SillyTavernPresetError && error.code === "TRASH_FAILED",
	);
	assert.deepEqual(await store.getState(), stateBefore);
	assert.deepEqual(await store.getActivePreset(), activeBefore);
	assert.equal(readFileSync(originalPath, "utf8"), originalBytesBefore);
	assert.equal(readFileSync(join(storeRoot, "presets.json"), "utf8"), activeBytesBefore);
	assert.equal(readFileSync(join(storeRoot, "presets.json.bak"), "utf8"), backupBefore);
	assert.equal(readdirSync(storeRoot).some((name) => name.includes(".tmp")), false);
	const lyingTrash = join(home, "synthetic-lying-trash.sh");
	writeFileSync(lyingTrash, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(lyingTrash, 0o755);
	const lyingStore = new SillyTavernPresetStore({ agentDir: home, now: () => 50_000, trashExecutable: lyingTrash });
	await assert.rejects(
		lyingStore.deletePreset(imported.id, { confirm: true }),
		(error) => error instanceof SillyTavernPresetError && error.code === "TRASH_FAILED",
	);
	assert.deepEqual(await lyingStore.getState(), stateBefore);
	assert.deepEqual(await lyingStore.getActivePreset(), activeBefore);
	assert.equal(readFileSync(originalPath, "utf8"), originalBytesBefore);
	assert.equal(readFileSync(join(storeRoot, "presets.json"), "utf8"), activeBytesBefore);
	assert.equal(readFileSync(join(storeRoot, "presets.json.bak"), "utf8"), backupBefore);
	assert.equal(readdirSync(storeRoot).some((name) => name.includes(".tmp")), false);
});

test("deletion restores the original and rolls back backup when persisting live state fails", async (t) => {
	const home = makeHome(t);
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => 50_000 });
	const imported = await store.importPreset(syntheticDocument(), { fileName: "benign-persist-failure.json" });
	await store.selectPreset(imported.id);
	const storeRoot = join(home, "sillytavern-presets");
	const originalPath = join(storeRoot, "originals", `${imported.id}.json`);
	const stateBefore = readFileSync(join(storeRoot, "presets.json"), "utf8");
	const backupBefore = readFileSync(join(storeRoot, "presets.json.bak"), "utf8");
	const originalBefore = readFileSync(originalPath, "utf8");
	const childCode = [
		"import { createRequire, syncBuiltinESMExports } from 'node:module';",
		"import { pathToFileURL } from 'node:url';",
		"const require = createRequire(import.meta.url);",
		"const fsp = require('node:fs/promises');",
		"const originalRename = fsp.rename.bind(fsp);",
		`const liveFile = ${JSON.stringify(join(storeRoot, "presets.json"))};`,
		"fsp.rename = async (from, to) => {",
		"	if (to === liveFile && String(from).includes('.tmp-')) {",
		"		const error = new Error('synthetic live state persistence failure');",
		"		error.code = 'EIO';",
		"		throw error;",
		"	}",
		"	return originalRename(from, to);",
		"};",
		"syncBuiltinESMExports();",
		`const { SillyTavernPresetStore } = await import(pathToFileURL(${JSON.stringify(join(ROOT, "assets", "sillytavern-presets.mjs"))}).href);`,
		`const failingStore = new SillyTavernPresetStore({ agentDir: ${JSON.stringify(home)}, now: () => 50_000 });`,
		`try { await failingStore.deletePreset(${JSON.stringify(imported.id)}, { confirm: true }); process.exitCode = 2; } catch (error) { if (error?.code !== "EIO") throw error; }`,
		"const stateAfter = await failingStore.getState();",
		"if (stateAfter.presets.length !== 1 || stateAfter.activeId === null) process.exitCode = 3;",
		"const activeAfter = await failingStore.getActivePreset();",
		"if (activeAfter?.id === null || activeAfter === null) process.exitCode = 4;",
	].join("\n");
	const run = spawnSync(process.execPath, ["--input-type=module", "-e", childCode], {
		encoding: "utf8",
		timeout: 30000,
		env: process.env,
	});
	assert.equal(run.status, 0, run.stderr || run.stdout);
	assert.equal(readFileSync(join(storeRoot, "presets.json"), "utf8"), stateBefore);
	assert.equal(readFileSync(join(storeRoot, "presets.json.bak"), "utf8"), backupBefore);
	assert.equal(readFileSync(originalPath, "utf8"), originalBefore);
	assert.equal(readdirSync(storeRoot).some((name) => name.includes(".tmp")), false);
	const reopened = new SillyTavernPresetStore({ agentDir: home });
	assert.equal((await reopened.getActivePreset()).id, imported.id);
	assert.deepEqual(await reopened.requestOverrides(), { temperature: 0.7, maxTokens: 512 });
});

test("store rejects symlink escapes and keeps private directories and files", { skip: process.platform === "win32" ? "symlink creation requires extra privilege on Windows" : false }, async (t) => {
	const linkedHome = makeHome(t);
	const outsideRoot = makeHome(t);
	symlinkSync(outsideRoot, join(linkedHome, "sillytavern-presets"), "dir");
	const linkedStore = new SillyTavernPresetStore({ agentDir: linkedHome });
	await assert.rejects(
		linkedStore.getState(),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_DIRECTORY_UNSAFE",
	);
	await assert.rejects(
		linkedStore.importPreset(syntheticDocument(), { fileName: "benign-linked-root.json" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_DIRECTORY_UNSAFE",
	);
	assert.deepEqual(readdirSync(outsideRoot), []);
	const stateHome = makeHome(t);
	const outsideState = makeHome(t);
	const stateHomeRoot = join(stateHome, "sillytavern-presets");
	const outsideStateFile = join(outsideState, "external-state.json");
	const syntheticEmptyState = `${JSON.stringify({ version: 1, enabled: true, activeId: null, presets: [] }, null, 2)}\n`;
	mkdirSync(stateHomeRoot);
	writeFileSync(outsideStateFile, syntheticEmptyState);
	symlinkSync(outsideStateFile, join(stateHomeRoot, "presets.json"), "file");
	const stateStore = new SillyTavernPresetStore({ agentDir: stateHome });
	await assert.rejects(
		stateStore.getState(),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_FILE_UNSAFE",
	);
	await assert.rejects(
		stateStore.importPreset(syntheticDocument(), { fileName: "benign-linked-state.json" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_FILE_UNSAFE",
	);
	assert.equal(readFileSync(outsideStateFile, "utf8"), syntheticEmptyState);
	assert.deepEqual(readdirSync(outsideState).sort(), ["external-state.json"]);
	const privateHome = makeHome(t);
	const privateStore = new SillyTavernPresetStore({ agentDir: privateHome, now: () => 60_000 });
	const imported = await privateStore.importPreset(syntheticDocument(), { fileName: "benign-private.json" });
	const privateRoot = join(privateHome, "sillytavern-presets");
	assert.equal(statSync(privateRoot).mode & 0o777, 0o700);
	assert.equal(statSync(join(privateRoot, "originals")).mode & 0o777, 0o700);
	assert.equal(statSync(join(privateRoot, "presets.json")).mode & 0o777, 0o600);
	assert.equal(statSync(join(privateRoot, "originals", `${imported.id}.json`)).mode & 0o777, 0o600);
	await privateStore.selectPreset(imported.id);
	assert.equal(statSync(join(privateRoot, "presets.json.bak")).mode & 0o777, 0o600);
	renameSync(join(privateRoot, "originals"), join(privateRoot, "originals-moved-by-test"));
	const outsideOriginals = makeHome(t);
	const tampered = { ...syntheticDocument(), preset_name: "External tampered preset" };
	const tamperedText = `${JSON.stringify(tampered, null, 2)}\n`;
	writeFileSync(join(outsideOriginals, `${imported.id}.json`), tamperedText);
	symlinkSync(outsideOriginals, join(privateRoot, "originals"), "dir");
	const afterSymlink = new SillyTavernPresetStore({ agentDir: privateHome });
	await assert.rejects(
		afterSymlink.exportPreset(imported.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_DIRECTORY_UNSAFE",
	);
	await assert.rejects(
		afterSymlink.deletePreset(imported.id, { confirm: true }),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_DIRECTORY_UNSAFE",
	);
	await assert.rejects(
		afterSymlink.importPreset(syntheticDocument(), { fileName: "benign-after-originals-link.json" }),
		(error) => error instanceof SillyTavernPresetError && error.code === "STORE_DIRECTORY_UNSAFE",
	);
	assert.equal(readFileSync(join(outsideOriginals, `${imported.id}.json`), "utf8"), tamperedText);
	assert.equal((await afterSymlink.getActivePreset()).id, imported.id);
});

test("hostile macro amplification is stopped before preview, while summaries stay diagnosable and unchanged", async (t) => {
	const home = makeHome(t);
	const store = new SillyTavernPresetStore({ agentDir: home, now: () => 70_000 });
	const document = syntheticMacroDocument();
	document.preset_name = "Unbounded macro fixture";
	document.prompts = [
		{
			identifier: "amplifier",
			name: "Amplifier",
			role: "system",
			content: `{{setvar::payload::${"x".repeat(1000)}}}${"{{getvar::payload}}".repeat(20_000)}`,
			enabled: true,
		},
	];
	document.prompt_order = [{ character_id: 100000, order: [{ identifier: "amplifier", enabled: true }] }];
	const imported = await store.importPreset(document, { fileName: "hostile-macro.json" });
	await store.selectPreset(imported.id);
	const state = await store.getState();
	const summary = state.presets.find((preset) => preset.id === imported.id);
	assert.equal(summary.effectivePromptCount, null);
	assert.equal(summary.renderLimited, true);
	const stateFile = join(home, "sillytavern-presets", "presets.json");
	const before = readFileSync(stateFile, "utf8");
	const started = Date.now();
	await assert.rejects(
		store.previewPreset(imported.id),
		(error) => error instanceof SillyTavernPresetError && error.code === "PRESET_RENDER_LIMIT",
	);
	assert.equal(Date.now() - started < 1500, true);
	assert.equal(readFileSync(stateFile, "utf8"), before);
	const active = await store.getActivePreset();
	assert.equal(active.id, imported.id);
});

test("unbalanced macro delimiters render in linear time without unbounded recursion", async (t) => {
	const home = makeHome(t);
	const store = new SillyTavernPresetStore({ agentDir: home });
	const payload = "prefix-" + "{{".repeat(100_000);
	const document = syntheticMacroDocument();
	document.prompts = [{ identifier: "plain", name: "Plain", role: "system", content: payload, enabled: true }];
	document.prompt_order = [{ character_id: 100000, order: [{ identifier: "plain", enabled: true }] }];
	const imported = await store.importPreset(document, { fileName: "unbalanced-delimiters.json" });
	const started = Date.now();
	const preview = await store.previewPreset(imported.id);
	assert.equal(Date.now() - started < 1500, true);
	assert.equal(preview.effectivePromptCount, 1);
	assert.equal(preview.text.endsWith(payload), true);
});
