import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bootstrapSillyTavernPreset } from "../assets/sillytavern-bootstrap.mjs";
import { SillyTavernPresetStore } from "../assets/sillytavern-presets.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP_ROOT = join(ROOT, "tmp");
const TRASH = join(ROOT, "bin", "trash");

function makeHome(t) {
	mkdirSync(TMP_ROOT, { recursive: true });
	const dir = mkdtempSync(join(TMP_ROOT, "sillytavern-bootstrap-"));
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

function syntheticDocument(name = "Benign launcher preset", content = "You are a concise synthetic launcher assistant.") {
	return {
		preset_name: name,
		temperature: 0.65,
		openai_max_tokens: 640,
		top_p: 0.85,
		prompts: [
			{
				identifier: "main",
				name: "Main",
				role: "system",
				content,
				enabled: true,
			},
			{
				identifier: "style",
				name: "Style",
				role: "user",
				content: "Keep examples short.",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100000,
				order: [
					{ identifier: "main", enabled: true },
					{ identifier: "style", enabled: true },
				],
			},
		],
	};
}

function digestOf(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function defaultFixture(home) {
	const projectRoot = join(home, "project");
	const source = join(projectRoot, "assets", "sillytavern", "preset.json");
	mkdirSync(dirname(source), { recursive: true });
	const bytes = Buffer.from(`${JSON.stringify(syntheticDocument(), null, 2)}\n`);
	writeFileSync(source, bytes);
	return { projectRoot, source, digest: digestOf(bytes) };
}

function boot(agentDir, options = {}) {
	return bootstrapSillyTavernPreset({
		agentDir,
		projectRoot: options.projectRoot,
		cwd: options.cwd,
		env: options.env ?? {},
		now: options.now,
	});
}

test("the default source imports atomically and an unchanged hash only re-selects the live marker preset", async (t) => {
	const home = makeHome(t);
	const fixture = defaultFixture(home);
	const agentDir = join(home, "agent");
	const first = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 1_700_000_000_000 });
	assert.equal(first.status, "imported");
	assert.deepEqual(first.warnings, []);
	assert.equal(first.source, fixture.source);
	assert.equal(first.fileName, "preset.json");
	assert.equal(first.sha256, fixture.digest);
	assert.equal(first.archivedPrevious, undefined);
	const root = join(agentDir, "sillytavern-presets");
	const dataFile = join(root, "presets.json");
	const markerFile = join(root, "launcher-import.json");
	assert.equal(first.dataFile, dataFile);
	assert.equal(first.markerFile, markerFile);
	const marker = JSON.parse(readFileSync(markerFile, "utf8"));
	assert.deepEqual(marker, {
		source: fixture.source,
		sha256: fixture.digest,
		presetId: first.presetId,
		importedAt: 1_700_000_000_000,
	});
	assert.equal(statSync(root).mode & 0o777, 0o700);
	assert.equal(statSync(markerFile).mode & 0o777, 0o600);
	assert.deepEqual(readdirSync(root).sort(), ["launcher-import.json", "originals", "presets.json", "presets.json.bak"]);
	let store = new SillyTavernPresetStore({ agentDir });
	let state = await store.getState();
	assert.equal(state.activeId, first.presetId);
	assert.equal(state.enabled, true);
	assert.equal(state.presets.length, 1);
	assert.equal(state.presets[0].name, "Benign launcher preset");
	assert.equal(state.presets[0].archived, false);
	assert.equal(state.presets[0].sourceFileName, "preset.json");

	const second = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 1_700_000_000_100 });
	assert.equal(second.status, "unchanged");
	assert.equal(second.presetId, first.presetId);
	assert.deepEqual(second.warnings, []);
	assert.equal(JSON.parse(readFileSync(markerFile, "utf8")).importedAt, 1_700_000_000_100);
	store = new SillyTavernPresetStore({ agentDir });
	state = await store.getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, first.presetId);

	await store.pause();
	assert.equal((await new SillyTavernPresetStore({ agentDir }).getState()).paused, true);
	const third = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 1_700_000_000_200 });
	assert.equal(third.status, "unchanged");
	assert.equal(third.presetId, first.presetId);
	state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.enabled, true);
	assert.equal(state.activeId, first.presetId);
	assert.equal(state.presets.length, 1);
});

test("changed content, changed source path and force import select a new preset and archive only the previous managed one", async (t) => {
	const home = makeHome(t);
	const fixture = defaultFixture(home);
	const agentDir = join(home, "agent");
	const first = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 100 });
	const changedDocument = syntheticDocument("Benign launcher preset", "Changed synthetic guidance for the launcher.");
	const changedBytes = Buffer.from(`${JSON.stringify(changedDocument, null, 2)}\n`);
	writeFileSync(fixture.source, changedBytes);
	const second = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 200 });
	assert.equal(second.status, "imported");
	assert.notEqual(second.presetId, first.presetId);
	assert.equal(second.archivedPrevious, first.presetId);
	assert.equal(second.sha256, digestOf(changedBytes));
	assert.deepEqual(second.warnings, []);
	let store = new SillyTavernPresetStore({ agentDir });
	let state = await store.getState();
	assert.equal(state.presets.length, 2);
	assert.equal(state.activeId, second.presetId);
	assert.equal(state.presets.find((preset) => preset.id === first.presetId).archived, true);
	assert.equal(state.presets.find((preset) => preset.id === second.presetId).archived, false);
	assert.equal(state.presets.find((preset) => preset.id === second.presetId).effective, true);
	assert.equal((await store.getPreset(second.presetId)).prompts[0].content, "Changed synthetic guidance for the launcher.");
	let marker = JSON.parse(readFileSync(second.markerFile, "utf8"));
	assert.equal(marker.presetId, second.presetId);
	assert.equal(marker.sha256, digestOf(changedBytes));

	const echoed = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 250 });
	assert.equal(echoed.status, "unchanged");
	assert.equal(echoed.presetId, second.presetId);
	assert.equal((await new SillyTavernPresetStore({ agentDir }).getState()).presets.length, 2);

	const workspace = join(home, "workspace");
	mkdirSync(workspace, { recursive: true });
	const alternate = join(workspace, "alternate preset.json");
	writeFileSync(alternate, changedBytes);
	const third = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		cwd: workspace,
		env: { PIA_SILLYTAVERN_PRESET: "alternate preset.json" },
		now: () => 300,
	});
	assert.equal(third.status, "imported");
	assert.notEqual(third.presetId, second.presetId);
	assert.equal(third.source, alternate);
	assert.equal(third.fileName, "alternate preset.json");
	assert.equal(third.sha256, digestOf(changedBytes));
	assert.equal(third.archivedPrevious, second.presetId);
	store = new SillyTavernPresetStore({ agentDir });
	state = await store.getState();
	assert.equal(state.presets.length, 3);
	assert.equal(state.activeId, third.presetId);
	assert.equal(state.presets.find((preset) => preset.id === second.presetId).archived, true);
	assert.equal(state.presets.find((preset) => preset.id === third.presetId).archived, false);
	assert.equal(state.presets.find((preset) => preset.id === first.presetId).archived, true);
	marker = JSON.parse(readFileSync(third.markerFile, "utf8"));
	assert.equal(marker.source, alternate);
	assert.equal(marker.sha256, digestOf(changedBytes));
	assert.equal(marker.presetId, third.presetId);

	const forced = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		cwd: workspace,
		env: { PIA_SILLYTAVERN_PRESET: alternate, PIA_SILLYTAVERN_FORCE_IMPORT: "TrUe" },
		now: () => 400,
	});
	assert.equal(forced.status, "imported");
	assert.notEqual(forced.presetId, third.presetId);
	assert.equal(forced.archivedPrevious, third.presetId);
	store = new SillyTavernPresetStore({ agentDir });
	state = await store.getState();
	assert.equal(state.presets.length, 4);
	assert.equal(state.activeId, forced.presetId);
	assert.equal(state.presets.find((preset) => preset.id === forced.presetId).archived, false);
	assert.equal(state.presets.find((preset) => preset.id === forced.presetId).effective, true);
	assert.equal(state.presets.find((preset) => preset.id === third.presetId).archived, true);
	assert.equal(state.presets.find((preset) => preset.id === second.presetId).archived, true);
	assert.equal(state.presets.find((preset) => preset.id === first.presetId).archived, true);
	marker = JSON.parse(readFileSync(forced.markerFile, "utf8"));
	assert.equal(marker.presetId, forced.presetId);
});

test("PIA_SILLYTAVERN_IMPORT=off leaves selection, state and marker byte-for-byte untouched", async (t) => {
	const home = makeHome(t);
	const fixture = defaultFixture(home);
	const agentDir = join(home, "agent");
	const first = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 500 });
	const presetsPath = join(agentDir, "sillytavern-presets", "presets.json");
	const markerPath = join(agentDir, "sillytavern-presets", "launcher-import.json");
	const presetsBefore = readFileSync(presetsPath);
	const markerBefore = readFileSync(markerPath);
	writeFileSync(fixture.source, JSON.stringify(syntheticDocument("Different unused preset")));
	const off = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		env: {
			PIA_SILLYTAVERN_IMPORT: "OFF",
			PIA_SILLYTAVERN_FORCE_IMPORT: "1",
			PIA_SILLYTAVERN_PRESET: join(home, "missing.json"),
		},
		now: () => 600,
	});
	assert.equal(off.status, "off");
	assert.deepEqual(off.warnings, []);
	assert.deepEqual(readFileSync(presetsPath), presetsBefore);
	assert.deepEqual(readFileSync(markerPath), markerBefore);
	const state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.activeId, first.presetId);
	assert.equal(state.enabled, true);
	assert.equal(state.presets.length, 1);
});

test("missing and invalid presets warn without losing the active preset or marker", async (t) => {
	const home = makeHome(t);
	const fixture = defaultFixture(home);
	const agentDir = join(home, "agent");
	const first = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 700 });
	const root = join(agentDir, "sillytavern-presets");
	const presetsPath = join(root, "presets.json");
	const markerPath = join(root, "launcher-import.json");
	const presetsBefore = readFileSync(presetsPath);
	const markerBefore = readFileSync(markerPath);
	const originalsBefore = readdirSync(join(root, "originals")).sort();

	const missing = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		env: { PIA_SILLYTAVERN_PRESET: join(home, "absent.json") },
		now: () => 800,
	});
	assert.equal(missing.status, "missing");
	assert.match(missing.warnings.join("\n"), /preset file not found or not (a regular file|accessible)/);
	assert.deepEqual(readFileSync(presetsPath), presetsBefore);
	assert.deepEqual(readFileSync(markerPath), markerBefore);

	const directorySource = join(home, "directory.json");
	mkdirSync(directorySource);
	const directory = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		env: { PIA_SILLYTAVERN_PRESET: directorySource },
		now: () => 810,
	});
	assert.equal(directory.status, "missing");
	assert.match(directory.warnings.join("\n"), /not a regular file/);
	assert.deepEqual(readFileSync(presetsPath), presetsBefore);
	assert.deepEqual(readFileSync(markerPath), markerBefore);

	const badJson = join(home, "bad-json.json");
	writeFileSync(badJson, "{ not valid json");
	const invalid = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		env: { PIA_SILLYTAVERN_PRESET: badJson },
		now: () => 820,
	});
	assert.equal(invalid.status, "invalid");
	assert.match(invalid.warnings.join("\n"), /not valid JSON/);
	assert.deepEqual(readFileSync(presetsPath), presetsBefore);
	assert.deepEqual(readFileSync(markerPath), markerBefore);

	const foreign = join(home, "character-card.json");
	writeFileSync(foreign, JSON.stringify({ spec: "chara_card_v2", entries: {}, prompts: [{ identifier: "main", content: "x" }] }));
	const foreignResult = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		env: { PIA_SILLYTAVERN_PRESET: foreign },
		now: () => 830,
	});
	assert.equal(foreignResult.status, "invalid");
	assert.match(foreignResult.warnings.join("\n"), /another SillyTavern artifact|not an AI preset/);
	assert.deepEqual(readFileSync(presetsPath), presetsBefore);
	assert.deepEqual(readFileSync(markerPath), markerBefore);

	const empty = join(home, "empty.json");
	writeFileSync(empty, JSON.stringify({ prompts: [], prompt_order: [] }));
	const emptyResult = await boot(agentDir, {
		projectRoot: fixture.projectRoot,
		env: { PIA_SILLYTAVERN_PRESET: empty },
		now: () => 840,
	});
	assert.equal(emptyResult.status, "invalid");
	assert.match(emptyResult.warnings.join("\n"), /no prompts/i);
	assert.deepEqual(readFileSync(presetsPath), presetsBefore);
	assert.deepEqual(readFileSync(markerPath), markerBefore);
	assert.deepEqual(readdirSync(join(root, "originals")).sort(), originalsBefore);
	const state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.activeId, first.presetId);
	assert.equal(state.presets.length, 1);
	assert.equal(state.presets[0].archived, false);
	assert.equal(state.enabled, true);
});

test("a missing or corrupt marker adopts a live same-filename import, while archived-only imports are replaced", async (t) => {
	const home = makeHome(t);
	const fixture = defaultFixture(home);
	const agentDir = join(home, "agent");
	const first = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 900 });
	const root = join(agentDir, "sillytavern-presets");
	const markerPath = join(root, "launcher-import.json");
	renameSync(markerPath, join(home, "marker-aside-1.json"));
	assert.equal(existsSync(markerPath), false);
	const adopted = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 910 });
	assert.equal(adopted.status, "adopted");
	assert.equal(adopted.presetId, first.presetId);
	assert.deepEqual(adopted.warnings, []);
	let state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, first.presetId);
	assert.equal(JSON.parse(readFileSync(markerPath, "utf8")).presetId, first.presetId);

	writeFileSync(markerPath, "{ broken marker");
	const corrupt = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 920 });
	assert.equal(corrupt.status, "adopted");
	assert.equal(corrupt.presetId, first.presetId);
	assert.match(corrupt.warnings.join("\n"), /invalid JSON/);
	state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, first.presetId);
	const repaired = JSON.parse(readFileSync(markerPath, "utf8"));
	assert.equal(repaired.presetId, first.presetId);
	assert.equal(repaired.importedAt, 920);

	const store = new SillyTavernPresetStore({ agentDir });
	await store.archivePreset(first.presetId);
	renameSync(markerPath, join(home, "marker-aside-2.json"));
	const replacement = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 930 });
	assert.equal(replacement.status, "imported");
	assert.notEqual(replacement.presetId, first.presetId);
	assert.equal(replacement.archivedPrevious, undefined);
	state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.presets.length, 2);
	assert.equal(state.activeId, replacement.presetId);
	assert.equal(state.presets.find((preset) => preset.id === first.presetId).archived, true);
	assert.equal(state.presets.find((preset) => preset.id === replacement.presetId).archived, false);
});

test("a marker write failure warns but does not undo a successful import and selection", async (t) => {
	const home = makeHome(t);
	const fixture = defaultFixture(home);
	const agentDir = join(home, "agent");
	const root = join(agentDir, "sillytavern-presets");
	const markerPath = join(root, "launcher-import.json");
	mkdirSync(markerPath, { recursive: true });
	const result = await boot(agentDir, { projectRoot: fixture.projectRoot, now: () => 1_000 });
	assert.equal(result.status, "imported");
	assert.ok(result.presetId);
	const warnings = result.warnings.join("\n");
	assert.match(warnings, /cannot write/);
	assert.match(warnings, /launcher-import\.json/);
	const state = await new SillyTavernPresetStore({ agentDir }).getState();
	assert.equal(state.presets.length, 1);
	assert.equal(state.activeId, result.presetId);
	assert.equal(state.enabled, true);
	assert.equal(statSync(markerPath).isDirectory(), true);
});
