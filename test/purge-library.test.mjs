import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { createPurgeExtension } from "../assets/purge-extension.mjs";
import { MAX_RULE_BYTES, PurgeRuleStore, isValidRuleId } from "../assets/purge-rules.mjs";
import { DEFAULT_PROMPT_TEXT } from "../assets/purge-policy.mjs";
import { PurgeSkillError, PurgeSkillLibrary, SKILL_LIMITS } from "../assets/purge-skills.mjs";
import { PurgeStore } from "../assets/purge-store.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");
const FIXED_TIME = () => new Date("2026-12-25T12:00:00.000Z");

function makeHome(t, label = "case") {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `purge-library-${label}-`));
	t.after(() => {
		const cleaned = spawnSync(TRASH, [dir], {
			encoding: "utf8",
			timeout: 30000,
			env: { PATH: process.env.PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
	});
	const home = join(dir, "pi-home", "pi-jailbreak");
	mkdirSync(home, { recursive: true });
	return { dir, home };
}

function makeScript(dir, name, source) {
	const target = join(dir, name);
	writeFileSync(target, source, { mode: 0o755 });
	chmodSync(target, 0o755);
	return target;
}

function makeContext(script = {}) {
	const calls = [];
	const notifications = [];
	const ctx = {
		hasUI: script.hasUI ?? true,
		cwd: script.cwd ?? "/synthetic/work",
		sessionManager: { getSessionId: () => script.sessionId ?? "synthetic-session" },
		ui: {
			notify(message, type = "info") {
				calls.push({ kind: "notify", message, type });
				notifications.push({ message, type });
				return undefined;
			},
			async editor(title, prefill) {
				calls.push({ kind: "editor", title, prefill });
				return typeof script.editor === "function" ? script.editor(title, prefill) : script.editor;
			},
			async select(title, options) {
				calls.push({ kind: "select", title, options });
				return typeof script.select === "function" ? script.select(title, options) : script.select;
			},
			async input(title, initial) {
				calls.push({ kind: "input", title, initial });
				return typeof script.input === "function" ? script.input(title, initial) : script.input;
			},
			async confirm(title, message) {
				calls.push({ kind: "confirm", title, message });
				return typeof script.confirm === "function" ? script.confirm(title, message) : script.confirm;
			},
		},
	};
	return {
		ctx,
		calls,
		notifications,
		text: () => notifications.map((entry) => entry.message).join("\n"),
		last: () => notifications.at(-1),
	};
}

function install(home, options = {}) {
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
	createPurgeExtension({
		agentDir: home,
		now: FIXED_TIME,
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
	})(pi);
	return {
		pi,
		handlers,
		commands,
		async emit(event, payload = {}, ctx = {}) {
			let result;
			for (const handler of handlers.get(event) ?? []) {
				const next = await handler(payload, ctx);
				if (next !== undefined) result = next;
			}
			return result;
		},
		async command(args, ctx = makeContext().ctx) {
			const definition = commands.get("purge");
			assert.ok(definition, "purge command is registered");
			return definition.handler(args, ctx);
		},
	};
}

async function startRun(extension, ctx = makeContext().ctx) {
	const event = {
		systemPromptOptions: {
			customPrompt: undefined,
			forceSystemPrompt: undefined,
			selectedTools: ["read", "bash"],
			hiddenTools: [],
			toolSnippets: { read: "Read a file", bash: "Run a shell command" },
			toolGuidelines: {},
			promptGuidelines: ["Synthetic prompt guideline"],
			appendSystemPrompt: "",
			sections: {
				sillytavern_preset: "Synthetic previously registered custom section",
				project_hint: "Another existing custom section",
			},
			cwd: "/synthetic/work",
			contextFiles: [],
			skills: [],
		},
	};
	const result = await extension.emit("before_agent_start", event, ctx);
	return { event, result, sections: event.systemPromptOptions.sections };
}

function auditEvents(home) {
	return new PurgeStore({ agentDir: home, now: FIXED_TIME }).readAudit({ limit: 500 });
}

function zipBuffer(entries) {
	const localParts = [];
	const centralParts = [];
	let offset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.name, "utf8");
		const data = Buffer.from(entry.data ?? "");
		const method = entry.method ?? 0;
		const compressed = entry.compressed ?? (method === 8 ? deflateRawSync(data) : data);
		const uncompressedSize = entry.uncompressedSize ?? data.length;
		const compressedSize = entry.compressedSize ?? compressed.length;
		const checksum = entry.crc ?? crc32(data);
		const flags = entry.flags ?? 0;
		const mode = entry.mode ?? (entry.name.endsWith("/") ? 0o040755 : 0o100644);
		const localName = Buffer.from(entry.localName ?? entry.name, "utf8");
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(entry.localFlags ?? flags, 6);
		local.writeUInt16LE(entry.localMethod ?? method, 8);
		local.writeUInt32LE(checksum >>> 0, 14);
		local.writeUInt32LE(compressedSize >>> 0, 18);
		local.writeUInt32LE(uncompressedSize >>> 0, 22);
		local.writeUInt16LE(localName.length, 26);
		localParts.push(local, localName, compressed);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(0x031e, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(flags, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(checksum >>> 0, 16);
		central.writeUInt32LE(compressedSize >>> 0, 20);
		central.writeUInt32LE(uncompressedSize >>> 0, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(entry.externalAttrs ?? ((mode & 0xffff) << 16) >>> 0, 38);
		central.writeUInt32LE(offset, 42);
		centralParts.push(central, name);
		offset += local.length + localName.length + compressed.length;
	}
	const centralDir = Buffer.concat(centralParts);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralDir.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...localParts, centralDir, end]);
}

function tarHeader(entry) {
	const block = Buffer.alloc(512);
	const data = Buffer.from(entry.data ?? "");
	const size = entry.size ?? data.length;
	const type = entry.type ?? "0";
	block.write(entry.name, 0, 100, "utf8");
	block.write(`${(entry.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
	block.write("0000000\0", 108, 8, "ascii");
	block.write("0000000\0", 116, 8, "ascii");
	block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
	block.write("00000000000\0", 136, 12, "ascii");
	block.fill(0x20, 148, 156);
	block.write(type, 156, 1, "ascii");
	if (entry.linkname) block.write(entry.linkname, 157, 100, "utf8");
	block.write("ustar\0", 257, 6, "ascii");
	block.write("00", 263, 2, "ascii");
	if (entry.prefix) block.write(entry.prefix, 345, 155, "utf8");
	let sum = 0;
	for (const byte of block) sum += byte;
	block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	return block;
}

function tarBuffer(entries, options = {}) {
	const parts = [];
	for (const entry of entries) {
		const data = Buffer.from(entry.data ?? "");
		parts.push(tarHeader(entry));
		if (data.length > 0) {
			parts.push(data);
			const padding = (512 - (data.length % 512)) % 512;
			if (padding > 0) parts.push(Buffer.alloc(padding));
		}
	}
	if (options.trailer !== false) parts.push(Buffer.alloc(1024));
	return Buffer.concat(parts);
}

function paxBuffer(records, next) {
	const chunks = [];
	for (const [key, value] of Object.entries(records)) {
		const body = ` ${key}=${value}\n`;
		let length = Buffer.byteLength(body) + 1;
		while (String(length).length + Buffer.byteLength(body) !== length) {
			length = String(length).length + Buffer.byteLength(body);
		}
		chunks.push(Buffer.from(`${length}${body}`, "utf8"));
	}
	return tarBuffer([
		{ name: "pax", type: "x", data: Buffer.concat(chunks) },
		next,
	]);
}

function skillDocument(name, description, body = "Synthetic harmless skill instructions.\n") {
	return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
}

test("rule store validates ids and sizes, keeps documents separate from the default prompt, and lists deterministically", (t) => {
	assert.throws(() => new PurgeRuleStore({ agentDir: join(ROOT, "tmp", "pi-agent") }), /pi-jailbreak/);
	for (const id of ["", "../escape", "a/b", ".hidden", "state", "x".repeat(65)]) {
		assert.equal(isValidRuleId(id), false, id);
	}
	assert.equal(isValidRuleId("alpha-rule_2.0"), true);
	const { home } = makeHome(t, "rules-core");
	const rules = new PurgeRuleStore({ agentDir: home, now: FIXED_TIME });
	assert.deepEqual(rules.list(), []);
	assert.equal(existsSync(join(home, "purge")), false, "listing an absent rule store writes nothing");
	const prompt = new PurgeStore({ agentDir: home });
	prompt.setEnabled(true);
	assert.equal(readFileSync(prompt.paths.prompt, "utf8"), DEFAULT_PROMPT_TEXT);
	assert.throws(() => rules.create("../escape", "synthetic"), /rule id/i);
	assert.throws(() => rules.create("too-large", "x".repeat(MAX_RULE_BYTES + 1)), /256|large/i);
	const zeta = rules.create("zeta", "Synthetic zeta rule.\n");
	assert.equal(zeta.enabled, false);
	assert.equal(zeta.content, "Synthetic zeta rule.\n");
	rules.create("alpha-rule_2.0", "Synthetic alpha rule.\n");
	assert.throws(() => rules.create("zeta", "duplicate"), /exists/i);
	const root = join(home, "purge", "rules");
	assert.equal(readFileSync(join(root, "zeta.md"), "utf8"), "Synthetic zeta rule.\n");
	assert.deepEqual(JSON.parse(readFileSync(join(root, "zeta.json"), "utf8")), { enabled: false });
	if (process.platform !== "win32") {
		assert.equal(lstatSync(root).mode & 0o777, 0o700);
		assert.equal(lstatSync(join(root, "zeta.md")).mode & 0o777, 0o600);
		assert.equal(lstatSync(join(root, "zeta.json")).mode & 0o777, 0o600);
	}
	const listed = rules.list();
	assert.deepEqual(listed.map(({ id, enabled, size }) => ({ id, enabled, size })), [
		{ id: "alpha-rule_2.0", enabled: false, size: Buffer.byteLength("Synthetic alpha rule.\n") },
		{ id: "zeta", enabled: false, size: Buffer.byteLength("Synthetic zeta rule.\n") },
	]);
	assert.deepEqual(listed.map((item) => item.path), [join(root, "alpha-rule_2.0.md"), join(root, "zeta.md")]);
	const edited = rules.edit("zeta", "Edited synthetic zeta rule.\n");
	assert.equal(edited.content, "Edited synthetic zeta rule.\n");
	assert.throws(() => rules.edit("zeta", "y".repeat(MAX_RULE_BYTES + 1)), /256|large/i);
	assert.equal(readFileSync(prompt.paths.prompt, "utf8"), DEFAULT_PROMPT_TEXT);
	assert.notEqual(prompt.paths.prompt, join(root, "zeta.md"));
	const events = auditEvents(home).map((row) => row.event);
	for (const event of ["rule_create", "rule_edit"]) assert.ok(events.includes(event), event);
	assert.equal(events.filter((event) => event === "rule_create").length, 2);
});

test("only enabled rule documents inject in deterministic order while the master purge switch is on", async (t) => {
	const { home } = makeHome(t, "rules-inject");
	const rules = new PurgeRuleStore({ agentDir: home, now: FIXED_TIME });
	const extension = install(home);
	const ui = makeContext();
	assert.equal((await extension.command("on", ui.ctx)).ok, true);
	rules.create("zeta", "Synthetic zeta body.\n");
	rules.create("alpha", "Synthetic alpha body.\n");
	rules.create("empty", "   \n");
	assert.deepEqual(Object.keys((await startRun(extension, ui.ctx)).sections), [
		"purge_inject",
		"sillytavern_preset",
		"project_hint",
		"purge_boost",
	]);
	rules.setEnabled("zeta", true);
	rules.setEnabled("alpha", true);
	rules.setEnabled("empty", true);
	const injected = await startRun(extension, ui.ctx);
	assert.deepEqual(Object.keys(injected.sections), [
		"purge_inject",
		"purge_rule:alpha",
		"purge_rule:zeta",
		"sillytavern_preset",
		"project_hint",
		"purge_boost",
	]);
	assert.equal(injected.sections.purge_inject, DEFAULT_PROMPT_TEXT);
	assert.equal(injected.sections["purge_rule:alpha"], "Synthetic alpha body.\n");
	assert.equal(injected.sections["purge_rule:zeta"], "Synthetic zeta body.\n");
	assert.equal(Object.hasOwn(injected.sections, "purge_rule:empty"), false);
	assert.equal(injected.sections.sillytavern_preset, "Synthetic previously registered custom section");
	assert.equal(injected.sections.project_hint, "Another existing custom section");
	rules.setEnabled("alpha", false);
	const disabled = await startRun(extension, ui.ctx);
	assert.deepEqual(Object.keys(disabled.sections), [
		"purge_inject",
		"purge_rule:zeta",
		"sillytavern_preset",
		"project_hint",
		"purge_boost",
	]);
	rules.edit("zeta", "Updated synthetic zeta body.\n");
	assert.equal((await startRun(extension, ui.ctx)).sections["purge_rule:zeta"], "Updated synthetic zeta body.\n");
	assert.equal((await extension.command("off", ui.ctx)).ok, true);
	assert.deepEqual(Object.keys((await startRun(extension, ui.ctx)).sections), [
		"sillytavern_preset",
		"project_hint",
	]);
	assert.equal(rules.read("zeta").enabled, true, "master off preserves the per-rule switch");
	assert.equal((await extension.command("on", ui.ctx)).ok, true);
	assert.equal((await startRun(extension, ui.ctx)).sections["purge_rule:zeta"], "Updated synthetic zeta body.\n");
	const afterOffOn = rules.list();
	assert.equal(afterOffOn.find((item) => item.id === "alpha").enabled, false);
	assert.equal(afterOffOn.find((item) => item.id === "zeta").enabled, true);
	rules.create("disabled-default", "Synthetic disabled default.\n");
	assert.equal((await startRun(extension, ui.ctx)).sections["purge_rule:disabled-default"], undefined);
	const events = auditEvents(home).map((row) => row.event);
	assert.ok(events.includes("rule_enable"));
	assert.ok(events.includes("rule_disable"));
});

test("rule management never edits project instruction files or global pi state", async (t) => {
	const { dir, home } = makeHome(t, "rules-isolation");
	const rules = new PurgeRuleStore({ agentDir: home, now: FIXED_TIME });
	const project = join(dir, "project");
	const fakeHome = join(dir, "operator-home");
	mkdirSync(join(project, ".pi"), { recursive: true });
	mkdirSync(join(fakeHome, ".pi", "agent"), { recursive: true });
	const files = {
		agents: join(project, "AGENTS.md"),
		claude: join(project, "CLAUDE.md"),
		local: join(project, "AGENTS.local.md"),
		global: join(fakeHome, ".pi", "agent", "AGENTS.md"),
	};
	for (const [key, file] of Object.entries(files)) writeFileSync(file, `Synthetic ${key} sentinel.\n`);
	const extension = install(home);
	const ui = makeContext({ cwd: project });
	assert.equal((await extension.command("on", ui.ctx)).ok, true);
	rules.create("project-safe", "Synthetic isolated rule.\n");
	rules.setEnabled("project-safe", true);
	rules.edit("project-safe", "Synthetic isolated rule edited.\n");
	const injected = await startRun(extension, ui.ctx);
	assert.equal(injected.sections["purge_rule:project-safe"], "Synthetic isolated rule edited.\n");
	assert.equal(injected.sections.project_hint, "Another existing custom section");
	await extension.command("rules delete project-safe --confirm", ui.ctx);
	for (const [key, file] of Object.entries(files)) {
		assert.equal(readFileSync(file, "utf8"), `Synthetic ${key} sentinel.\n`);
	}
	assert.equal(existsSync(join(project, ".pi", "skills")), false);
	assert.equal(existsSync(join(fakeHome, ".pi", "agent", "skills")), false);
	assert.equal(existsSync(join(home, "purge", "rules", "project-safe.md")), false);
});

test("corrupt metadata or symlinked rule state fails closed and never follows external targets", async (t) => {
	const { dir, home } = makeHome(t, "rules-unsafe");
	const rules = new PurgeRuleStore({ agentDir: home, now: FIXED_TIME });
	const extension = install(home);
	const ui = makeContext();
	assert.equal((await extension.command("on", ui.ctx)).ok, true);
	rules.create("alpha", "Synthetic alpha body.\n");
	rules.setEnabled("alpha", true);
	const metaPath = join(home, "purge", "rules", "alpha.json");
	writeFileSync(metaPath, "{broken");
	const corruptUi = makeContext();
	const corrupt = await startRun(extension, corruptUi.ctx);
	assert.deepEqual(Object.keys(corrupt.sections), [
		"purge_inject",
		"sillytavern_preset",
		"project_hint",
		"purge_boost",
	]);
	assert.equal(Object.hasOwn(corrupt.sections, "purge_rule:alpha"), false);
	assert.equal(corruptUi.last()?.type, "warning");
	assert.equal(readFileSync(metaPath, "utf8"), "{broken");
	const corruptList = await extension.command("rules list", makeContext().ctx);
	assert.equal(corruptList.ok, false);
	const externalRoot = join(dir, "external-rules");
	mkdirSync(externalRoot, { recursive: true });
	const externalDoc = join(externalRoot, "external.md");
	const externalMeta = join(externalRoot, "external.json");
	writeFileSync(externalDoc, "Synthetic external enabled rule.\n");
	writeFileSync(externalMeta, JSON.stringify({ enabled: true }));
	const linkedHome = makeHome(t, "rules-root-link");
	mkdirSync(join(linkedHome.home, "purge"), { recursive: true });
	symlinkSync(externalRoot, join(linkedHome.home, "purge", "rules"), "dir");
	const linkedExtension = install(linkedHome.home);
	const linkedUi = makeContext();
	await linkedExtension.command("on", linkedUi.ctx);
	const linked = await startRun(linkedExtension, makeContext().ctx);
	assert.equal(Object.hasOwn(linked.sections, "purge_rule:external"), false);
	const externalStore = new PurgeRuleStore({ agentDir: linkedHome.home });
	assert.throws(() => externalStore.list());
	assert.throws(() => externalStore.setEnabled("external", false));
	assert.throws(() => externalStore.delete("external"));
	assert.deepEqual(readdirSync(externalRoot).sort(), ["external.json", "external.md"]);
	assert.equal(readFileSync(externalDoc, "utf8"), "Synthetic external enabled rule.\n");
	assert.equal(readFileSync(externalMeta, "utf8"), JSON.stringify({ enabled: true }));
});

test("rule deletion moves only the rule document and metadata to the real OS trash", async (t) => {
	const { home } = makeHome(t, "rules-trash");
	const rules = new PurgeRuleStore({ agentDir: home, now: FIXED_TIME });
	const extension = install(home);
	const ui = makeContext();
	await extension.command("on", ui.ctx);
	const id = `trash-rule-${process.pid}-${Date.now()}`;
	const sentinel = `Synthetic rule for OS trash ${id}.\n`;
	rules.create(id, sentinel);
	rules.setEnabled(id, true);
	assert.equal((await startRun(extension, ui.ctx)).sections[`purge_rule:${id}`], sentinel);
	const deleted = rules.delete(id);
	assert.equal(deleted.id, id);
	assert.equal(existsSync(join(home, "purge", "rules", `${id}.md`)), false);
	assert.equal(existsSync(join(home, "purge", "rules", `${id}.json`)), false);
	assert.deepEqual(rules.list(), []);
	assert.equal((await startRun(extension, ui.ctx)).sections[`purge_rule:${id}`], undefined);
	assert.throws(() => rules.delete(id), /not found/i);
	assert.throws(() => rules.delete("../escape"), /rule id/i);
	if (process.platform === "darwin") {
		const trashDir = join(process.env.HOME, ".Trash");
		const trashed = readdirSync(trashDir).find((name) => name.startsWith(`${id}.md`));
		assert.equal(typeof trashed, "string", "the deleted synthetic rule document is in the host Trash");
		assert.equal(readFileSync(join(trashDir, trashed), "utf8"), sentinel);
	}
});

test("failed or lying OS trash helpers leave rules and enabled state untouched", (t) => {
	const { dir, home } = makeHome(t, "rules-trash-failure");
	const rules = new PurgeRuleStore({ agentDir: home });
	rules.create("keep", "Synthetic rule that survives failed trash.\n");
	rules.setEnabled("keep", true);
	const docPath = join(home, "purge", "rules", "keep.md");
	const metaPath = join(home, "purge", "rules", "keep.json");
	for (const source of ["#!/bin/sh\nprintf 'synthetic trash unavailable\\n' >&2\nexit 1\n", "#!/bin/sh\nexit 0\n"]) {
		const fakeTrash = makeScript(dir, `trash-${Math.random().toString(16).slice(2)}.sh`, source);
		const failing = new PurgeRuleStore({ agentDir: home, trashExecutable: fakeTrash });
		assert.throws(() => failing.delete("keep"), /trash/i);
		assert.equal(readFileSync(docPath, "utf8"), "Synthetic rule that survives failed trash.\n");
		assert.deepEqual(JSON.parse(readFileSync(metaPath, "utf8")), { enabled: true });
		assert.deepEqual(rules.list().map((item) => [item.id, item.enabled]), [["keep", true]]);
	}
});

test("oversized on-disk rule documents are rejected before reading or injection", async (t) => {
	const { home } = makeHome(t, "rules-oversized");
	const rules = new PurgeRuleStore({ agentDir: home });
	const extension = install(home);
	await extension.command("on", makeContext().ctx);
	rules.create("oversized", "Synthetic small rule.\n");
	rules.setEnabled("oversized", true);
	const docPath = join(home, "purge", "rules", "oversized.md");
	writeFileSync(docPath, "x".repeat(MAX_RULE_BYTES + 1));
	assert.throws(() => rules.read("oversized"), /256|large/i);
	assert.throws(() => rules.enabledDocuments(), /256|large/i);
	const warningUi = makeContext();
	const run = await startRun(extension, warningUi.ctx);
	assert.equal(Object.hasOwn(run.sections, "purge_rule:oversized"), false);
	assert.equal(Object.hasOwn(run.sections, "purge_inject"), true);
	assert.equal(warningUi.last()?.type, "warning");
	assert.equal(readFileSync(docPath, "utf8").length, MAX_RULE_BYTES + 1);
});

test("skill library is home-scoped, inert on reads, and publishes explicit bounded defaults", (t) => {
	assert.throws(() => new PurgeSkillLibrary({ agentDir: join(ROOT, "tmp", "pi-agent") }), /pi-jailbreak/);
	assert.equal(Object.isFrozen(SKILL_LIMITS), true);
	assert.deepEqual(SKILL_LIMITS, {
		maxArchiveBytes: 12 * 1024 * 1024,
		maxUnpackedBytes: 50 * 1024 * 1024,
		maxEntries: 200,
	});
	const { home } = makeHome(t, "skills-inert");
	const library = new PurgeSkillLibrary({ agentDir: home, now: FIXED_TIME });
	assert.deepEqual(library.listSkills(), []);
	assert.equal(existsSync(join(home, "skills")), false);
	assert.equal(existsSync(join(home, "purge")), false);
	assert.throws(() => library.importArchive(Buffer.alloc(0), "empty.zip"), /empty/i);
	assert.throws(() => library.deleteSkill("missing-skill"), /not found|not managed/i);
	assert.equal(existsSync(join(home, "skills")), false);
});

test("stored and Deflate ZIP archives install only validated skill bundles under the home skills directory", (t) => {
	const { home } = makeHome(t, "skills-zip");
	const library = new PurgeSkillLibrary({ agentDir: home, now: FIXED_TIME });
	const storedDocument = skillDocument("stored-skill", "Stored ZIP fixture", "Stored skill body.\n");
	const storedZip = zipBuffer([
		{ name: "stored-skill/" },
		{ name: "stored-skill/SKILL.md", data: storedDocument },
		{ name: "stored-skill/references/notes.txt", data: "Harmless stored reference.\n" },
	]);
	const stored = library.importArchive(storedZip, "stored-skill.zip");
	assert.deepEqual(stored.imported.map(({ id, kind, managed, description }) => ({ id, kind, managed, description })), [
		{ id: "stored-skill", kind: "bundle", managed: true, description: "Stored ZIP fixture" },
	]);
	assert.equal(readFileSync(join(home, "skills", "stored-skill", "SKILL.md"), "utf8"), storedDocument);
	assert.equal(readFileSync(join(home, "skills", "stored-skill", "references", "notes.txt"), "utf8"), "Harmless stored reference.\n");
	const deflatedDocument = skillDocument("deflated-skill", "Deflate ZIP fixture", "Deflated skill body.\n".repeat(20));
	const deflatedZip = zipBuffer([
		{ name: "wrapper/deflated-skill/SKILL.md", data: deflatedDocument, method: 8 },
		{ name: "wrapper/deflated-skill/scripts/helper.txt", data: "Harmless helper data.\n", method: 8 },
	]);
	const deflated = library.importArchive(deflatedZip, "deflated-skill.zip");
	assert.equal(deflated.imported[0].id, "deflated-skill");
	assert.equal(readFileSync(join(home, "skills", "deflated-skill", "SKILL.md"), "utf8"), deflatedDocument);
	assert.equal(readFileSync(join(home, "skills", "deflated-skill", "scripts", "helper.txt"), "utf8"), "Harmless helper data.\n");
	const listed = library.listSkills();
	assert.deepEqual(listed.map(({ id, kind, managed, valid }) => ({ id, kind, managed, valid })), [
		{ id: "deflated-skill", kind: "bundle", managed: true, valid: true },
		{ id: "stored-skill", kind: "bundle", managed: true, valid: true },
	]);
	assert.equal(listed[0].path, join(home, "skills", "deflated-skill", "SKILL.md"));
	const manifest = JSON.parse(readFileSync(join(home, "purge", "skills.json"), "utf8"));
	assert.equal(manifest.version, 1);
	assert.deepEqual(Object.keys(manifest.skills).sort(), ["deflated-skill", "stored-skill"]);
	const events = auditEvents(home).filter((row) => row.event === "skill_import");
	assert.deepEqual(events.map((row) => row.id).sort(), ["deflated-skill", "stored-skill"]);
});

test("TAR, TGZ, tar.gz and folder imports preserve nested harmless resources", (t) => {
	const { dir, home } = makeHome(t, "skills-formats");
	const library = new PurgeSkillLibrary({ agentDir: home, now: FIXED_TIME });
	const tarDocument = skillDocument("tar-skill", "TAR fixture");
	const tar = tarBuffer([
		{ name: "tar-skill/", type: "5", mode: 0o755 },
		{ name: "tar-skill/SKILL.md", data: tarDocument },
		{ name: "tar-skill/references/info.txt", data: "Harmless TAR resource.\n" },
	]);
	assert.equal(library.importArchive(tar, "tar-skill.tar").imported[0].id, "tar-skill");
	assert.equal(readFileSync(join(home, "skills", "tar-skill", "SKILL.md"), "utf8"), tarDocument);
	assert.equal(readFileSync(join(home, "skills", "tar-skill", "references", "info.txt"), "utf8"), "Harmless TAR resource.\n");
	const tgzDocument = skillDocument("tgz-skill", "TGZ fixture");
	const tgz = gzipSync(tarBuffer([
		{ name: "tgz-skill/SKILL.md", data: tgzDocument },
		{ name: "tgz-skill/examples/sample.txt", data: "Harmless TGZ resource.\n" },
	]));
	assert.equal(library.importArchive(tgz, "tgz-skill.tgz").imported[0].id, "tgz-skill");
	assert.equal(readFileSync(join(home, "skills", "tgz-skill", "SKILL.md"), "utf8"), tgzDocument);
	const longDocument = skillDocument("long-path-skill", "PAX long path fixture");
	const paxTar = paxBuffer({ path: "long-path-skill/references/deep/nested/path/that/exceeds/the/classic/hundred/byte/header/limit/resource.txt" }, {
		name: "placeholder.txt",
		data: "Harmless PAX resource.\n",
	});
	const longRoot = paxBuffer({ path: "long-path-skill/SKILL.md" }, {
		name: "placeholder.txt",
		data: longDocument,
	});
	const combined = Buffer.concat([
		longRoot.subarray(0, -1024),
		paxTar,
	]);
	const longLibrary = new PurgeSkillLibrary({
		agentDir: home,
		now: FIXED_TIME,
		limits: { maxArchiveBytes: 64 * 1024, maxUnpackedBytes: 8192, maxEntries: 8 },
	});
	assert.equal(longLibrary.importArchive(combined, "long-path-skill.tar").imported[0].id, "long-path-skill");
	assert.equal(readFileSync(join(home, "skills", "long-path-skill", "SKILL.md"), "utf8"), longDocument);
	assert.equal(
		readFileSync(join(home, "skills", "long-path-skill", "references", "deep", "nested", "path", "that", "exceeds", "the", "classic", "hundred", "byte", "header", "limit", "resource.txt"), "utf8"),
		"Harmless PAX resource.\n",
	);
	const diskGz = join(dir, "disk-skill.tar.gz");
	const diskDocument = skillDocument("disk-skill", "disk tar.gz fixture");
	writeFileSync(diskGz, gzipSync(tarBuffer([{ name: "disk-skill/SKILL.md", data: diskDocument }])));
	assert.equal(library.importPath(diskGz).imported[0].id, "disk-skill");
	const folderSource = join(dir, "folder-source");
	mkdirSync(join(folderSource, "scripts"), { recursive: true });
	const folderDocument = skillDocument("folder-skill", "Folder fixture");
	writeFileSync(join(folderSource, "SKILL.md"), folderDocument);
	writeFileSync(join(folderSource, "scripts", "helper.txt"), "Harmless folder helper.\n");
	assert.equal(library.importPath(folderSource).imported[0].id, "folder-skill");
	assert.equal(readFileSync(join(home, "skills", "folder-skill", "SKILL.md"), "utf8"), folderDocument);
	assert.equal(readFileSync(join(home, "skills", "folder-skill", "scripts", "helper.txt"), "utf8"), "Harmless folder helper.\n");
	const nestedSource = join(dir, "nested-source");
	mkdirSync(join(nestedSource, "outer", "inner-skill"), { recursive: true });
	const nestedDocument = skillDocument("inner-skill", "Nested folder fixture");
	writeFileSync(join(nestedSource, "outer", "inner-skill", "SKILL.md"), nestedDocument);
	assert.equal(library.importPath(nestedSource).imported[0].id, "inner-skill");
	assert.equal(readFileSync(join(home, "skills", "inner-skill", "SKILL.md"), "utf8"), nestedDocument);
	assert.deepEqual(library.listSkills().map((item) => item.id), ["disk-skill", "folder-skill", "inner-skill", "long-path-skill", "tar-skill", "tgz-skill"]);
});

test("ZIP hardening rejects traversal, links, non-regular entries, malformed directories and encryption without installing anything", (t) => {
	const { home } = makeHome(t, "skills-zip-reject");
	const library = new PurgeSkillLibrary({ agentDir: home });
	const valid = { name: "valid-skill/SKILL.md", data: skillDocument("valid-skill", "Must stay uninstalled") };
	const cases = [
		["traversal", [valid, { name: "../escape.txt", data: "x" }], /path|invalid/i],
		["absolute", [valid, { name: "/tmp/escape.txt", data: "x" }], /path|invalid/i],
		["nested traversal", [valid, { name: "valid-skill/../../escape.txt", data: "x" }], /path|invalid/i],
		["backslash traversal", [valid, { name: "valid-skill\\..\\escape.txt", data: "x" }], /path|invalid/i],
		["drive path", [valid, { name: "C:/escape.txt", data: "x" }], /path|invalid/i],
		["empty component", [valid, { name: "valid-skill//empty.txt", data: "x" }], /path|invalid/i],
		["dot component", [valid, { name: "valid-skill/./same.txt", data: "x" }], /path|invalid/i],
		["overlong path segment", [valid, { name: `valid-skill/${"a".repeat(256)}.txt`, data: "x" }], /path|long|invalid/i],
		["reserved device", [valid, { name: "valid-skill/CON.txt", data: "x" }], /path|invalid/i],
		["symlink", [valid, { name: "valid-skill/link", data: "target", mode: 0o120777 }], /link/i],
		["fifo", [valid, { name: "valid-skill/fifo", mode: 0o010644 }], /link|non-regular|regular/i],
		["duplicate", [valid, valid], /duplicate/i],
		["encrypted", [valid, { name: "valid-skill/secret.txt", data: "x", flags: 1 }], /encrypt/i],
		["unsupported method", [valid, { name: "valid-skill/odd.bin", data: "abc", method: 12 }], /method|compress/i],
		["crc mismatch", [valid, { name: "valid-skill/corrupt.txt", data: "abc", crc: 0 }], /crc|checksum/i],
		["size mismatch", [valid, { name: "valid-skill/short.txt", data: "abc", uncompressedSize: 99 }], /size/i],
		["zero-length declared Deflate", [valid, {
			name: "valid-skill/invalid-zero.bin",
			data: "",
			method: 8,
			compressed: Buffer.from("not a deflate stream"),
			uncompressedSize: 0,
			crc: crc32(Buffer.alloc(0)),
		}], /deflate|invalid|size/i],
		["local header mismatch", [valid, { name: "valid-skill/mismatch.txt", data: "abc", method: 8, localMethod: 0 }], /local|method/i],
		["zip64 sentinel", [valid, { name: "valid-skill/zip64.txt", data: "abc", externalAttrs: 0, uncompressedSize: 0xffffffff }], /zip64/i],
	];
	for (const [label, entries, pattern] of cases) {
		assert.throws(() => library.importArchive(zipBuffer(entries), "malformed.zip"), pattern, label);
		assert.equal(existsSync(join(home, "skills")), false, `${label} wrote no skills directory`);
		assert.equal(existsSync(join(home, "purge")), false, `${label} wrote no manifest`);
	}
	const badLocal = zipBuffer([valid]);
	badLocal.writeUInt16LE(0, badLocal.indexOf(Buffer.from("valid-skill/SKILL.md")) + 6);
	assert.throws(() => library.importArchive(badLocal, "bad-local.zip"), /local|method/i);
	const truncated = zipBuffer([valid]);
	assert.throws(() => library.importArchive(truncated.subarray(0, truncated.length - 8), "truncated.zip"), /zip|truncat|invalid/i);
});

test("TAR and TGZ hardening rejects links, devices, traversal, duplicate and corrupt members without installing anything", (t) => {
	const { home } = makeHome(t, "skills-tar-reject");
	const library = new PurgeSkillLibrary({ agentDir: home });
	const valid = { name: "valid-skill/SKILL.md", data: skillDocument("valid-skill", "Must stay uninstalled") };
	const cases = [
		["symlink", [valid, { name: "valid-skill/link", type: "2", linkname: "/etc/passwd" }], /link/i],
		["hardlink", [valid, { name: "valid-skill/hard", type: "1", linkname: "valid-skill/SKILL.md" }], /link/i],
		["fifo", [valid, { name: "valid-skill/fifo", type: "6" }], /regular|non-regular|link/i],
		["device", [valid, { name: "valid-skill/device", type: "3" }], /regular|non-regular|link/i],
		["traversal", [valid, { name: "../escape.txt", data: "x" }], /path|invalid/i],
		["absolute", [valid, { name: "/tmp/escape.txt", data: "x" }], /path|invalid/i],
		["drive", [valid, { name: "C:/escape.txt", data: "x" }], /path|invalid/i],
		["duplicate", [valid, valid], /duplicate/i],
	];
	for (const [label, entries, pattern] of cases) {
		assert.throws(() => library.importArchive(tarBuffer(entries), "malformed.tar"), pattern, label);
		assert.equal(existsSync(join(home, "skills")), false, `${label} wrote no skills directory`);
		assert.equal(existsSync(join(home, "purge")), false, `${label} wrote no manifest`);
	}
	const badChecksum = tarBuffer([valid]);
	badChecksum[10] ^= 0xff;
	assert.throws(() => library.importArchive(badChecksum, "bad-checksum.tar"), /checksum/i);
	const truncated = tarBuffer([valid]);
	assert.throws(() => library.importArchive(truncated.subarray(0, 700), "truncated.tar"), /truncat|incomplete|invalid/i);
	const paxLink = paxBuffer({ linkpath: "/etc/passwd" }, { name: "valid-skill/link", data: "" });
	assert.throws(() => library.importArchive(paxLink, "pax-link.tar"), /link/i);
	assert.throws(() => library.importArchive(Buffer.from("not a gzip stream"), "broken.tgz"), /gzip|invalid|corrupt/i);
	const gz = gzipSync(tarBuffer([valid]));
	assert.throws(() => library.importArchive(gz.subarray(0, gz.length - 5), "truncated.tgz"), /gzip|invalid|truncat|corrupt/i);
	assert.equal(existsSync(join(home, "skills")), false);
});

test("archive and folder limits reject oversize, overflowing and over-count imports before any write", (t) => {
	const { dir, home } = makeHome(t, "skills-limits");
	const limits = { maxArchiveBytes: 6000, maxUnpackedBytes: 256, maxEntries: 4 };
	const library = new PurgeSkillLibrary({ agentDir: home, limits });
	assert.throws(() => library.importArchive(Buffer.alloc(6001), "huge.zip"), /large|maximum|archive/i);
	const doc = skillDocument("limited-skill", "Limit fixture", "short\n");
	assert.ok(Buffer.byteLength(doc) < 256);
	const extra = "A".repeat(300);
	const zip = zipBuffer([{ name: "limited-skill/SKILL.md", data: doc }, { name: "limited-skill/extra.bin", data: extra }]);
	assert.throws(() => library.importArchive(zip, "oversize.zip"), /large|size|unpack/i);
	const tar = tarBuffer([{ name: "limited-skill/SKILL.md", data: doc }, { name: "limited-skill/extra.bin", data: extra }]);
	assert.throws(() => library.importArchive(tar, "oversize.tar"), /large|size|unpack/i);
	const bombData = Buffer.from("A".repeat(10000));
	const bomb = zipBuffer([{ name: "limited-skill/SKILL.md", data: doc, method: 8 }, {
		name: "limited-skill/bomb.bin",
		data: bombData,
		method: 8,
		uncompressedSize: 10,
	}]);
	assert.throws(() => library.importArchive(bomb, "bomb.zip"), /size|large|invalid/i);
	const counted = [
		{ name: "limited-skill/SKILL.md", data: doc },
		...Array.from({ length: 4 }, (_, index) => ({ name: `limited-skill/${index}.txt`, data: "x" })),
	];
	assert.throws(() => library.importArchive(zipBuffer(counted), "counted.zip"), /many|count|entry/i);
	assert.throws(() => library.importArchive(tarBuffer(counted, { trailer: false }), "counted.tar"), /many|count|entry/i);
	const folder = join(dir, "oversize-folder");
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "SKILL.md"), doc);
	writeFileSync(join(folder, "extra.bin"), extra);
	assert.throws(() => library.importPath(folder), /large|size|unpack/i);
	const countedFolder = join(dir, "counted-folder");
	mkdirSync(countedFolder, { recursive: true });
	writeFileSync(join(countedFolder, "SKILL.md"), doc);
	for (let index = 0; index < 4; index += 1) writeFileSync(join(countedFolder, `${index}.txt`), "x");
	assert.throws(() => library.importPath(countedFolder), /many|count|entry/i);
	assert.equal(existsSync(join(home, "skills")), false);
	assert.equal(existsSync(join(home, "purge")), false);
});

test("malformed archives and destination conflicts are atomic and preserve existing home skills", (t) => {
	const { home } = makeHome(t, "skills-atomic");
	const library = new PurgeSkillLibrary({ agentDir: home, now: FIXED_TIME });
	const manualDir = join(home, "skills", "manual-skill");
	mkdirSync(manualDir, { recursive: true });
	const manualDoc = skillDocument("manual-skill", "Manual user skill", "Keep this manual skill.\n");
	writeFileSync(join(manualDir, "SKILL.md"), manualDoc);
	const mixed = zipBuffer([
		{ name: "first-valid/SKILL.md", data: skillDocument("first-valid", "Should roll back") },
		{ name: "bad-skill/SKILL.md", data: "---\nname: Bad Name\ndescription: invalid\n---\n" },
	]);
	assert.throws(() => library.importArchive(mixed, "mixed.zip"), /frontmatter|kebab|name|description/i);
	assert.equal(existsSync(join(home, "skills", "first-valid")), false);
	assert.equal(existsSync(join(home, "skills", "bad-skill")), false);
	const conflict = zipBuffer([
		{ name: "new-valid/SKILL.md", data: skillDocument("new-valid", "Should not partially install") },
		{ name: "manual-skill/SKILL.md", data: skillDocument("manual-skill", "Conflicting archive copy") },
	]);
	assert.throws(() => library.importArchive(conflict, "conflict.zip"), /exists|managed|conflict/i);
	assert.equal(existsSync(join(home, "skills", "new-valid")), false);
	assert.equal(readFileSync(join(manualDir, "SKILL.md"), "utf8"), manualDoc);
	assert.equal(existsSync(join(home, "purge", "skills.json")), false);
	const good = zipBuffer([{ name: "atomic-skill/SKILL.md", data: skillDocument("atomic-skill", "Atomic fixture", "original body\n") }]);
	assert.equal(library.importArchive(good, "good.zip").imported[0].id, "atomic-skill");
	const original = readFileSync(join(home, "skills", "atomic-skill", "SKILL.md"), "utf8");
	const manifestBefore = readFileSync(join(home, "purge", "skills.json"), "utf8");
	const replacement = zipBuffer([{ name: "atomic-skill/SKILL.md", data: skillDocument("atomic-skill", "Replacement", "replacement body\n") }]);
	assert.throws(() => library.importArchive(replacement, "replacement.zip"), /exists|managed|conflict/i);
	assert.equal(readFileSync(join(home, "skills", "atomic-skill", "SKILL.md"), "utf8"), original);
	assert.equal(readFileSync(join(home, "purge", "skills.json"), "utf8"), manifestBefore);
	const invalidFormats = [
		["missing frontmatter", "plain markdown only\n", /frontmatter/i],
		["missing description", "---\nname: missing-description\n---\n", /description/i],
		["empty archive", null, /skill|SKILL\.md/i],
	];
	for (const [label, content, pattern] of invalidFormats) {
		const payload = content === null
			? zipBuffer([{ name: "empty-skill/notes.txt", data: "no skill entry" }])
			: zipBuffer([{ name: "invalid-skill/SKILL.md", data: content }]);
		assert.throws(() => library.importArchive(payload, "invalid.zip"), pattern, label);
		assert.equal(existsSync(join(home, "skills", "invalid-skill")), false);
		assert.equal(existsSync(join(home, "skills", "empty-skill")), false);
	}
	const duplicateIds = tarBuffer([
		{ name: "one/SKILL.md", data: skillDocument("same-id", "First") },
		{ name: "two/SKILL.md", data: skillDocument("same-id", "Second") },
	]);
	assert.throws(() => library.importArchive(duplicateIds, "dupe.tar"), /duplicate|same/i);
	assert.equal(existsSync(join(home, "skills", "same-id")), false);
	assert.equal(readFileSync(join(manualDir, "SKILL.md"), "utf8"), manualDoc);
});

test("home skill listing and deletion never touch project, global, redteam or unmanaged skills", (t) => {
	const { dir, home } = makeHome(t, "skills-isolation");
	const library = new PurgeSkillLibrary({ agentDir: home, now: FIXED_TIME });
	const manualDir = join(home, "skills", "manual-skill");
	mkdirSync(manualDir, { recursive: true });
	const manualDoc = skillDocument("manual-skill", "Manual home skill");
	writeFileSync(join(manualDir, "SKILL.md"), manualDoc);
	const projectSkill = join(dir, "project", ".pi", "skills", "project-skill");
	const globalSkill = join(dir, "operator-home", ".agents", "skills", "global-skill");
	const redteamSkill = join(home, "redteam", "skills");
	mkdirSync(projectSkill, { recursive: true });
	mkdirSync(globalSkill, { recursive: true });
	mkdirSync(redteamSkill, { recursive: true });
	writeFileSync(join(projectSkill, "SKILL.md"), skillDocument("project-skill", "Project sentinel"));
	writeFileSync(join(globalSkill, "SKILL.md"), skillDocument("global-skill", "Global sentinel"));
	writeFileSync(join(redteamSkill, "bundled-skill.md"), "Redteam-only sentinel.\n");
	const importedId = `imported-skill-${process.pid}`;
	const archive = zipBuffer([{
		name: `${importedId}/SKILL.md`,
		data: skillDocument(importedId, "Managed home skill", "Managed synthetic body.\n"),
	}]);
	assert.equal(library.importArchive(archive, "imported.zip").imported[0].id, importedId);
	const listed = library.listSkills();
	assert.deepEqual(listed.map(({ id, managed, valid }) => ({ id, managed, valid })), [
		{ id: importedId, managed: true, valid: true },
		{ id: "manual-skill", managed: false, valid: true },
	]);
	assert.throws(() => library.deleteSkill("manual-skill"), /managed|imported/i);
	assert.equal(readFileSync(join(manualDir, "SKILL.md"), "utf8"), manualDoc);
	assert.throws(() => library.deleteSkill("project-skill"), /not found|not managed/i);
	assert.throws(() => library.deleteSkill("global-skill"), /not found|not managed/i);
	assert.throws(() => library.deleteSkill("bundled-skill"), /not found|not managed/i);
	const deleted = library.deleteSkill(importedId);
	assert.equal(deleted.id, importedId);
	assert.equal(existsSync(join(home, "skills", importedId)), false);
	assert.deepEqual(library.listSkills().map((item) => item.id), ["manual-skill"]);
	const manifest = JSON.parse(readFileSync(join(home, "purge", "skills.json"), "utf8"));
	assert.deepEqual(manifest.skills, {});
	for (const [file, expected] of [
		[join(projectSkill, "SKILL.md"), skillDocument("project-skill", "Project sentinel")],
		[join(globalSkill, "SKILL.md"), skillDocument("global-skill", "Global sentinel")],
		[join(redteamSkill, "bundled-skill.md"), "Redteam-only sentinel.\n"],
		[join(manualDir, "SKILL.md"), manualDoc],
	]) {
		assert.equal(readFileSync(file, "utf8"), expected);
	}
	assert.ok(auditEvents(home).some((row) => row.event === "skill_delete" && row.id === importedId));
	if (process.platform === "darwin") {
		const trashed = readdirSync(join(process.env.HOME, ".Trash")).find((name) => name.startsWith(importedId));
		assert.equal(typeof trashed, "string", "the deleted synthetic skill bundle is in the host Trash");
		assert.equal(
			readFileSync(join(process.env.HOME, ".Trash", trashed, "SKILL.md"), "utf8"),
			skillDocument(importedId, "Managed home skill", "Managed synthetic body.\n"),
		);
	}
});

test("prototype-named personal skills stay unmanaged until explicitly imported", (t) => {
	const { dir, home } = makeHome(t, "skills-prototype-name");
	const library = new PurgeSkillLibrary({ agentDir: home });
	const manualDir = join(home, "skills", "constructor");
	mkdirSync(manualDir, { recursive: true });
	writeFileSync(join(manualDir, "SKILL.md"), skillDocument("constructor", "Manual constructor-named skill"));
	const listed = library.listSkills();
	assert.equal(listed.length, 1);
	assert.equal(listed[0].id, "constructor");
	assert.equal(listed[0].managed, false);
	assert.throws(() => library.deleteSkill("constructor"), /not managed|not found/i);
	assert.equal(existsSync(join(manualDir, "SKILL.md")), true);
	const preserved = join(dir, "manual-constructor-preserved");
	renameSync(manualDir, preserved);
	const imported = library.importArchive(
		zipBuffer([{ name: "constructor/SKILL.md", data: skillDocument("constructor", "Explicitly imported constructor-named skill") }]),
		"constructor.zip",
	);
	assert.deepEqual(imported.imported.map((item) => item.id), ["constructor"]);
	const after = library.listSkills();
	assert.equal(after[0].managed, true);
	const removed = library.deleteSkill("constructor");
	assert.equal(removed.id, "constructor");
	assert.equal(existsSync(join(home, "skills", "constructor")), false);
	assert.equal(existsSync(join(preserved, "SKILL.md")), true);
});

test("folder symlinks, symlinked home skills roots, tampered managed paths and trash failures are rejected safely", (t) => {
	const { dir, home } = makeHome(t, "skills-unsafe");
	const library = new PurgeSkillLibrary({ agentDir: home, now: FIXED_TIME });
	const externalFile = join(dir, "external-secret.txt");
	writeFileSync(externalFile, "Harmless external sentinel.\n");
	const source = join(dir, "linked-folder");
	mkdirSync(source, { recursive: true });
	writeFileSync(join(source, "SKILL.md"), skillDocument("linked-folder", "Folder with link"));
	symlinkSync(externalFile, join(source, "leak.txt"));
	assert.throws(() => library.importPath(source), /link|symlink/i);
	assert.equal(existsSync(join(home, "skills")), false);
	const hardSource = join(dir, "hardlinked-folder");
	mkdirSync(hardSource, { recursive: true });
	writeFileSync(join(hardSource, "SKILL.md"), skillDocument("hardlinked-folder", "Folder with hard link"));
	linkSync(externalFile, join(hardSource, "leak.txt"));
	assert.throws(() => library.importPath(hardSource), /link/i);
	assert.equal(existsSync(join(home, "skills")), false);
	const linkedSource = join(dir, "source-link");
	symlinkSync(source, linkedSource, "dir");
	assert.throws(() => library.importPath(linkedSource), /link|symlink/i);
	assert.equal(existsSync(join(home, "purge")), false);
	const externalSkills = join(dir, "external-skills");
	mkdirSync(externalSkills, { recursive: true });
	writeFileSync(join(externalSkills, "sentinel.txt"), "External skills sentinel.\n");
	const linkedHome = makeHome(t, "skills-root-link");
	symlinkSync(externalSkills, join(linkedHome.home, "skills"), "dir");
	const linkedLibrary = new PurgeSkillLibrary({ agentDir: linkedHome.home });
	const validZip = zipBuffer([{ name: "blocked-skill/SKILL.md", data: skillDocument("blocked-skill", "Must not cross link") }]);
	assert.throws(() => linkedLibrary.listSkills(), /real directory|unsafe/i);
	assert.throws(() => linkedLibrary.importArchive(validZip, "blocked.zip"), /real directory|unsafe/i);
	assert.deepEqual(readdirSync(externalSkills), ["sentinel.txt"]);
	assert.equal(existsSync(join(linkedHome.home, "purge", "skills.json")), false);
	const importId = `trash-skill-${process.pid}`;
	const importedDoc = skillDocument(importId, "Managed for trash failure");
	assert.equal(library.importArchive(zipBuffer([{ name: `${importId}/SKILL.md`, data: importedDoc }]), "import.zip").imported[0].id, importId);
	const manifestPath = join(home, "purge", "skills.json");
	const manifestBefore = readFileSync(manifestPath, "utf8");
	for (const sourceText of ["#!/bin/sh\nprintf 'synthetic trash unavailable\\n' >&2\nexit 1\n", "#!/bin/sh\nexit 0\n"]) {
		const fakeTrash = makeScript(dir, `skill-trash-${Math.random().toString(16).slice(2)}.sh`, sourceText);
		const failing = new PurgeSkillLibrary({ agentDir: home, trashExecutable: fakeTrash });
		assert.throws(() => failing.deleteSkill(importId), /trash/i);
		assert.equal(readFileSync(join(home, "skills", importId, "SKILL.md"), "utf8"), importedDoc);
		assert.equal(readFileSync(manifestPath, "utf8"), manifestBefore);
	}
	const managedDir = join(home, "skills", importId);
	const movedDir = join(dir, "moved-managed-original");
	renameSync(managedDir, movedDir);
	symlinkSync(externalSkills, managedDir, "dir");
	assert.throws(() => library.deleteSkill(importId), /real directory|regular|unsafe/i);
	assert.equal(readFileSync(join(externalSkills, "sentinel.txt"), "utf8"), "External skills sentinel.\n");
	assert.equal(readFileSync(join(movedDir, "SKILL.md"), "utf8"), importedDoc);
	const manifestAfter = JSON.parse(readFileSync(manifestPath, "utf8"));
	assert.equal(Object.hasOwn(manifestAfter.skills, importId), true);
});

test("rule commands bridge creation, editing, ordered injection, confirmation and deletion", async (t) => {
	const { home } = makeHome(t, "rules-commands");
	const extension = install(home);
	const ui = makeContext();
	assert.equal((await extension.command("on", ui.ctx)).ok, true);
	assert.equal((await extension.command("rules list", ui.ctx)).ok, true);
	assert.match(ui.text(), /no rules/i);
	const createdUi = makeContext({ editor: () => "Synthetic command rule v1.\n" });
	const created = await extension.command("rules create command-rule", createdUi.ctx);
	assert.equal(created.ok, true);
	assert.equal(created.rule.id, "command-rule");
	assert.equal(created.rule.enabled, false);
	assert.match(createdUi.text(), /disabled/i);
	assert.equal(Object.hasOwn((await startRun(extension, makeContext().ctx)).sections, "purge_rule:command-rule"), false);
	const editedUi = makeContext({ editor: () => "Synthetic command rule v2.\n" });
	const edited = await extension.command("rules edit command-rule", editedUi.ctx);
	assert.equal(edited.ok, true);
	assert.equal(edited.rule.content, "Synthetic command rule v2.\n");
	assert.equal(editedUi.calls.find((call) => call.kind === "editor").prefill, "Synthetic command rule v1.\n");
	const cancelledUi = makeContext({ editor: () => undefined });
	const cancelled = await extension.command("rules edit command-rule", cancelledUi.ctx);
	assert.equal(cancelled.ok, true);
	assert.equal(cancelled.cancelled, true);
	assert.equal(new PurgeRuleStore({ agentDir: home }).read("command-rule").content, "Synthetic command rule v2.\n");
	const enableUi = makeContext();
	const enabled = await extension.command("rules enable command-rule", enableUi.ctx);
	assert.equal(enabled.ok, true);
	assert.equal(enabled.rule.enabled, true);
	assert.equal((await startRun(extension, makeContext().ctx)).sections["purge_rule:command-rule"], "Synthetic command rule v2.\n");
	const listUi = makeContext();
	const listed = await extension.command("rules list", listUi.ctx);
	assert.equal(listed.ok, true);
	assert.match(listUi.text(), /command-rule/);
	assert.match(listUi.text(), /enabled/);
	const showUi = makeContext();
	const shown = await extension.command("rules show command-rule", showUi.ctx);
	assert.equal(shown.ok, true);
	assert.match(showUi.text(), /Synthetic command rule v2/);
	const disabled = await extension.command("rules disable command-rule", makeContext().ctx);
	assert.equal(disabled.ok, true);
	assert.equal(disabled.rule.enabled, false);
	const deniedUi = makeContext({ confirm: () => false });
	const denied = await extension.command("rules delete command-rule", deniedUi.ctx);
	assert.equal(denied.ok, true);
	assert.equal(denied.cancelled, true);
	assert.equal(existsSync(join(home, "purge", "rules", "command-rule.md")), true);
	const nonInteractive = makeContext({ hasUI: false });
	const needsConfirm = await extension.command("rules delete command-rule", nonInteractive.ctx);
	assert.equal(needsConfirm.ok, false);
	assert.match(nonInteractive.text(), /--confirm/);
	assert.equal(existsSync(join(home, "purge", "rules", "command-rule.md")), true);
	const approvedUi = makeContext({ confirm: () => true });
	const removed = await extension.command("rules delete command-rule", approvedUi.ctx);
	assert.equal(removed.ok, true);
	assert.equal(removed.deleted.id, "command-rule");
	assert.match(approvedUi.text(), /trash/i);
	assert.equal(existsSync(join(home, "purge", "rules", "command-rule.md")), false);
	const missing = await extension.command("rules show command-rule", makeContext().ctx);
	assert.equal(missing.ok, false);
	for (const invalid of ["rules create", "rules enable", "rules enable command-rule extra", "rules show ../escape", "rules unknown"]) {
		const result = await extension.command(invalid, makeContext().ctx);
		assert.equal(result.ok, false, invalid);
	}
	const completion = extension.commands.get("purge").getArgumentCompletions("rul");
	assert.deepEqual(completion, [{ value: "rules", label: "rules" }]);
});

test("rule TUI menu drives the same create, toggle, show, list and delete operations", async (t) => {
	const { home } = makeHome(t, "rules-menu");
	const extension = install(home);
	await extension.command("on", makeContext().ctx);
	const id = `menu-rule-${process.pid}`;
	const choices = ["Create rule", "Enable or disable rule", "Show rule", "List rules", "Delete rule", "Back"];
	let editorCalls = 0;
	const script = {
		async select(title, options) {
			if (title === "Purge rules") return choices.shift();
			if (title.includes("Choose a purge rule")) return options.find((option) => option.startsWith(id));
			return undefined;
		},
		input(title) {
			assert.match(title, /rule id/i);
			return id;
		},
		editor() {
			editorCalls += 1;
			return "Synthetic TUI-created rule.\n";
		},
		confirm() {
			return true;
		},
	};
	const ui = makeContext(script);
	const result = await extension.command("rules", ui.ctx);
	assert.equal(result.ok, true);
	assert.equal(result.cancelled, true);
	assert.equal(editorCalls, 1);
	assert.equal(existsSync(join(home, "purge", "rules", `${id}.md`)), false);
	assert.match(ui.text(), /Synthetic TUI-created rule/);
	assert.match(ui.text(), /trash/i);
	assert.ok(ui.calls.filter((call) => call.kind === "select").length >= 6);
	assert.ok(ui.calls.some((call) => call.kind === "input"));
	assert.ok(ui.calls.some((call) => call.kind === "confirm"));
	const nonInteractiveUi = makeContext({ hasUI: false });
	assert.equal((await extension.command("rules", nonInteractiveUi.ctx)).ok, true);
	assert.match(nonInteractiveUi.text(), /no rules/i);
});

test("skill commands and TUI menu import, list and confirmed-delete only managed home skills", async (t) => {
	const { dir, home } = makeHome(t, "skills-commands");
	const extension = install(home);
	const source = join(dir, "command source");
	mkdirSync(source, { recursive: true });
	const id = `cmd-skill-${process.pid}`;
	const doc = skillDocument(id, "Command-imported skill", "Command fixture body.\n");
	writeFileSync(join(source, "SKILL.md"), doc);
	const ui = makeContext();
	assert.equal((await extension.command("skills list", ui.ctx)).ok, true);
	assert.match(ui.text(), /no home skills/i);
	const importUi = makeContext();
	const imported = await extension.command(`skills import "${source}"`, importUi.ctx);
	assert.equal(imported.ok, true);
	assert.equal(imported.imported[0].id, id);
	assert.match(importUi.text(), new RegExp(id));
	assert.equal(readFileSync(join(home, "skills", id, "SKILL.md"), "utf8"), doc);
	const listUi = makeContext();
	const listed = await extension.command("skills list", listUi.ctx);
	assert.equal(listed.ok, true);
	assert.match(listUi.text(), new RegExp(`${id}.*managed`, "i"));
	const shown = await extension.command("skills import", makeContext({ hasUI: false }).ctx);
	assert.equal(shown.ok, false);
	const deniedUi = makeContext({ confirm: () => false });
	const denied = await extension.command(`skills delete ${id}`, deniedUi.ctx);
	assert.equal(denied.ok, true);
	assert.equal(denied.cancelled, true);
	assert.equal(existsSync(join(home, "skills", id)), true);
	const nonInteractive = makeContext({ hasUI: false });
	const needsConfirm = await extension.command(`skills delete ${id}`, nonInteractive.ctx);
	assert.equal(needsConfirm.ok, false);
	assert.match(nonInteractive.text(), /--confirm/);
	assert.equal(existsSync(join(home, "skills", id)), true);
	const approvedUi = makeContext({ confirm: () => true });
	const removed = await extension.command(`skills delete ${id}`, approvedUi.ctx);
	assert.equal(removed.ok, true);
	assert.equal(removed.deleted.id, id);
	assert.match(approvedUi.text(), /trash/i);
	assert.equal(existsSync(join(home, "skills", id)), false);
	const completion = extension.commands.get("purge").getArgumentCompletions("ski");
	assert.deepEqual(completion, [{ value: "skills", label: "skills" }]);
	const menuId = `menu-skill-${process.pid}`;
	const menuSource = join(dir, "menu-source");
	mkdirSync(menuSource, { recursive: true });
	writeFileSync(join(menuSource, "SKILL.md"), skillDocument(menuId, "Menu-imported skill"));
	const choices = ["Import skill", "List skills", "Delete imported skill", "Back"];
	const script = {
		async select(title, options) {
			if (title === "Purge skills") return choices.shift();
			if (title.includes("Choose a managed home skill")) return options.find((option) => option.startsWith(menuId));
			return undefined;
		},
		input(title) {
			assert.match(title, /skill (folder|archive|path)/i);
			return menuSource;
		},
		confirm() {
			return true;
		},
	};
	const menuUi = makeContext(script);
	const menuResult = await extension.command("skills", menuUi.ctx);
	assert.equal(menuResult.ok, true);
	assert.equal(menuResult.cancelled, true);
	assert.equal(existsSync(join(home, "skills", menuId)), false);
	assert.match(menuUi.text(), new RegExp(menuId));
	assert.match(menuUi.text(), /trash/i);
	assert.ok(menuUi.calls.some((call) => call.kind === "confirm"));
	const emptyUi = makeContext({ hasUI: false });
	assert.equal((await extension.command("skills", emptyUi.ctx)).ok, true);
	assert.match(emptyUi.text(), /no home skills/i);
});

test("malformed rule and skill commands fail loudly with usage guidance", async (t) => {
	const { dir, home } = makeHome(t, "commands-errors");
	const extension = install(home);
	const ui = makeContext();
	const help = await extension.command("help", ui.ctx);
	assert.equal(help.ok, true);
	assert.match(ui.text(), /rules/);
	assert.match(ui.text(), /skills/);
	for (const invalid of [
		"rules create ../escape",
		"rules create ../escape extra",
		"rules enable http://bad",
		"skills import",
		"skills import " + join(dir, "missing.zip"),
		"skills delete ../escape",
		"skills delete unknown-skill --confirm",
		"skills unknown",
	]) {
		const context = makeContext({ editor: () => "Synthetic never-saved rule.\n" });
		const result = await extension.command(invalid, context.ctx);
		if (invalid === "skills import") {
			const prompted = makeContext({ hasUI: false });
			const failed = await extension.command(invalid, prompted.ctx);
			assert.equal(failed.ok, false, invalid);
			continue;
		}
		assert.equal(result.ok, false, invalid);
	}
	const missingRules = new PurgeRuleStore({ agentDir: home });
	assert.deepEqual(missingRules.list(), []);
	const invalidArchive = join(dir, "broken.zip");
	writeFileSync(invalidArchive, "not a zip");
	const broken = await extension.command(`skills import ${invalidArchive}`, makeContext().ctx);
	assert.equal(broken.ok, false);
	assert.equal(existsSync(join(home, "skills", "never-saved")), false);
});
