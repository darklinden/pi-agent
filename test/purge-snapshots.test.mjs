import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPurgeExtension } from "../assets/purge-extension.mjs";
import { PurgeRuleStore } from "../assets/purge-rules.mjs";
import {
	DEFAULT_KEEP_LATEST,
	MAX_KEEP_LATEST,
	PURGE_SNAPSHOT_KIND,
	PURGE_SNAPSHOT_MARKER,
	PURGE_SNAPSHOT_SCHEMA,
	PurgeSnapshotError,
	PurgeSnapshotStore,
} from "../assets/purge-snapshots.mjs";
import { PurgeStore } from "../assets/purge-store.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");
const BASE_TIME = Date.parse("2026-12-25T12:00:00.000Z");

function makeHome(t, label = "case") {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `purge-snapshots-${label}-`));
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

function tickingClock(start = BASE_TIME) {
	let tick = start;
	return () => new Date((tick += 1000));
}

function markerText(id, createdAt, files = []) {
	return `${JSON.stringify({
		schema: PURGE_SNAPSHOT_SCHEMA,
		kind: PURGE_SNAPSHOT_KIND,
		id,
		createdAt,
		reason: "fixture",
		files,
	})}\n`;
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

function installExtension(home, options = {}) {
	const commands = new Map();
	const tools = new Map();
	const handlers = new Map();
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
		registerTool(definition) {
			tools.set(definition.name, definition);
		},
	};
	createPurgeExtension({
		agentDir: home,
		now: options.now ?? tickingClock(),
		...(options.trash ? { trash: options.trash } : {}),
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
		...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
	})(pi);
	return {
		pi,
		commands,
		tools,
		handlers,
		async command(args, ctx = makeContext().ctx) {
			const definition = commands.get("purge");
			assert.ok(definition, "purge command is registered");
			return definition.handler(args, ctx);
		},
	};
}

test("usage counts only marked snapshots owned by this home and never follows links", (t) => {
	const { dir, home } = makeHome(t, "usage");
	const backupsRoot = join(home, "purge", "backups");
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now: tickingClock() });
	assert.equal(DEFAULT_KEEP_LATEST, 5);
	assert.equal(MAX_KEEP_LATEST, 100);
	const empty = snapshots.usage();
	assert.deepEqual(empty.backups, []);
	assert.equal(empty.totalBytes, 0);
	assert.equal(existsSync(backupsRoot), false);
	mkdirSync(join(home, "purge"), { recursive: true });
	writeFileSync(join(home, "purge", "prompt-inject.md"), "first synthetic prompt\n");
	writeFileSync(join(home, "purge", "tuning.json"), `${JSON.stringify({ enabled: true })}\n`);
	const oldEntry = snapshots.createSnapshot("fixture_old");
	writeFileSync(join(home, "purge", "prompt-inject.md"), "second synthetic prompt with more bytes\n");
	const newEntry = snapshots.createSnapshot("fixture_new");
	assert.equal(oldEntry.createdAt < newEntry.createdAt, true);
	assert.equal(oldEntry.bytes > 0, true);
	assert.equal(newEntry.bytes > oldEntry.bytes, true);

	const manualMarker = markerText("manual-owned", "2026-12-30T00:00:00.000Z");
	const manualDir = join(backupsRoot, "manual-owned");
	mkdirSync(manualDir);
	writeFileSync(join(manualDir, PURGE_SNAPSHOT_MARKER), manualMarker);

	mkdirSync(join(backupsRoot, "unrelated-project"));
	writeFileSync(join(backupsRoot, "unrelated-project", "notes.txt"), "unrelated must survive\n");
	writeFileSync(join(backupsRoot, "stray.txt"), "stray must survive\n");
	mkdirSync(join(backupsRoot, "unmarked"));
	writeFileSync(join(backupsRoot, "unmarked", "state.txt"), "unmarked must survive\n");
	const legacy = join(backupsRoot, "legacy-marker");
	mkdirSync(legacy);
	writeFileSync(join(legacy, ".pia-community-backup.json"), JSON.stringify({ schema: 1, id: "legacy-marker", createdAt: "2026-12-31T00:00:00.000Z" }));
	const malformed = join(backupsRoot, "malformed");
	mkdirSync(malformed);
	writeFileSync(join(malformed, PURGE_SNAPSHOT_MARKER), "{broken");
	const wrongId = join(backupsRoot, "wrong-id");
	mkdirSync(wrongId);
	writeFileSync(join(wrongId, PURGE_SNAPSHOT_MARKER), markerText("another-id", "2026-12-31T00:00:00.000Z"));
	const wrongKind = join(backupsRoot, "wrong-kind");
	mkdirSync(wrongKind);
	writeFileSync(join(wrongKind, PURGE_SNAPSHOT_MARKER), JSON.stringify({ schema: 1, kind: "something-else", id: "wrong-kind", createdAt: "2026-12-31T00:00:00.000Z", files: [] }));

	const otherHome = join(dir, "other-home", "pi-jailbreak");
	const other = new PurgeSnapshotStore({ agentDir: otherHome, now: tickingClock(BASE_TIME + 900000) });
	const foreignEntry = other.createSnapshot("foreign");
	const foreignMarker = join(otherHome, "purge", "backups", foreignEntry.id, PURGE_SNAPSHOT_MARKER);
	const foreignBefore = readFileSync(foreignMarker, "utf8");
	symlinkSync(join(otherHome, "purge", "backups", foreignEntry.id), join(backupsRoot, "linked-owned"), "dir");
	const symlinkMarkerDir = join(backupsRoot, "symlink-marker");
	mkdirSync(symlinkMarkerDir);
	symlinkSync(foreignMarker, join(symlinkMarkerDir, PURGE_SNAPSHOT_MARKER));

	const outside = join(dir, "outside-large.bin");
	writeFileSync(outside, "x".repeat(4096));
	symlinkSync(outside, join(manualDir, "linked-bytes"));
	symlinkSync(outside, join(manualDir, PURGE_SNAPSHOT_KIND));

	const usage = snapshots.usage();
	assert.equal(usage.root, backupsRoot);
	assert.deepEqual(usage.backups.map((entry) => entry.id), ["manual-owned", newEntry.id, oldEntry.id]);
	assert.deepEqual(usage.backups[1], newEntry);
	assert.deepEqual(usage.backups[2], oldEntry);
	assert.equal(usage.totalBytes, Buffer.byteLength(manualMarker) + newEntry.bytes + oldEntry.bytes);
	assert.equal(readFileSync(foreignMarker, "utf8"), foreignBefore);
	assert.equal(readFileSync(outside, "utf8").length, 4096);
	assert.equal(existsSync(join(backupsRoot, "related-project", "notes.txt")), false);
	assert.equal(existsSync(join(backupsRoot, "unrelated-project", "notes.txt")), true);
	assert.equal(existsSync(join(backupsRoot, "legacy-marker", ".pia-community-backup.json")), true);
});

test("every owned prompt, tuning and rule rewrite takes a marked snapshot before changing live state", async (t) => {
	const { home } = makeHome(t, "automatic");
	const now = tickingClock();
	const extension = installExtension(home, { now });
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now });
	const store = new PurgeStore({ agentDir: home, now });
	const rules = new PurgeRuleStore({ agentDir: home, now, store });
	const count = () => snapshots.usage().backups.length;
	const ui = makeContext({ hasUI: false });

	assert.equal((await extension.command("on", ui.ctx)).ok, true);
	assert.equal(count(), 1);
	const first = snapshots.usage().backups[0];
	assert.equal(readdirSync(join(home, "purge", "backups", first.id, "state")).length, 0);
	assert.equal(readFileSync(join(home, "purge", "prompt-inject.md"), "utf8").startsWith("You are working directly"), true);

	store.editPrompt("first edited synthetic prompt\n");
	assert.equal(count(), 2);
	const secondId = snapshots.usage().backups[0].id;
	assert.equal(readFileSync(join(home, "purge", "backups", secondId, "state", "prompt-inject.md"), "utf8").startsWith("You are working directly"), true);
	store.editPrompt("first edited synthetic prompt\n");
	assert.equal(count(), 3);
	store.resetPrompt();
	assert.equal(count(), 4);
	store.setEnabled(false);
	assert.equal(count(), 5);
	store.setEnabled(false);
	assert.equal(count(), 5);
	store.setEnabled(true);
	assert.equal(count(), 6);

	const id = `snap-rule-${process.pid}`;
	rules.create(id, "first rule body\n");
	assert.equal(count(), 7);
	rules.edit(id, "second rule body\n");
	assert.equal(count(), 8);
	rules.setEnabled(id, true);
	assert.equal(count(), 9);
	rules.setEnabled(id, true);
	assert.equal(count(), 9);
	rules.setEnabled(id, false);
	assert.equal(count(), 10);
	rules.delete(id);
	assert.equal(count(), 11);
	assert.throws(() => store.editPrompt(null), /text/i);
	assert.throws(() => rules.create("../escape", "synthetic"), /rule id/i);
	assert.equal(count(), 11);
	const usage = snapshots.usage();
	assert.equal(usage.backups.length, 11);
	assert.equal(new Set(usage.backups.map((entry) => entry.id)).size, 11);
	assert.equal(usage.backups.every((entry, index) => index === 0 || Date.parse(entry.createdAt) < Date.parse(usage.backups[index - 1].createdAt)), true);
	assert.equal(usage.totalBytes, usage.backups.reduce((total, entry) => total + entry.bytes, 0));
});

test("prune plans retain the newest N by timestamp with descending id tie-break and bind policy to the token", (t) => {
	const { dir, home } = makeHome(t, "plan");
	const now = tickingClock();
	const store = new PurgeSnapshotStore({ agentDir: home, now });
	const created = [];
	for (let index = 0; index < 6; index += 1) created.push(store.createSnapshot(`plan-${index}`));
	const newestFirst = [...created].reverse();
	const oldestFirst = created;
	const before = store.usage();
	const bytes = before.totalBytes;
	const defaultPlan = store.createPrunePlan();
	assert.equal(defaultPlan.root, join(home, "purge", "backups"));
	assert.equal(defaultPlan.keepLatest, DEFAULT_KEEP_LATEST);
	assert.equal(defaultPlan.totalBytes, bytes);
	assert.deepEqual(defaultPlan.retained.map((entry) => entry.id), newestFirst.slice(0, 5).map((entry) => entry.id));
	assert.equal(defaultPlan.retained.every((entry) => entry.reason === "keep_latest"), true);
	assert.deepEqual(defaultPlan.remove, [oldestFirst[0]]);
	assert.match(defaultPlan.confirmation, /^[a-f0-9]{64}$/);

	const keepOne = store.createPrunePlan({ keepLatest: 1 });
	assert.equal(keepOne.keepLatest, 1);
	assert.deepEqual(keepOne.retained.map((entry) => entry.id), [newestFirst[0].id]);
	assert.deepEqual(keepOne.remove, newestFirst.slice(1));
	assert.notEqual(keepOne.confirmation, defaultPlan.confirmation);
	const keepZero = store.createPrunePlan({ keepLatest: 0 });
	assert.deepEqual(keepZero.retained, []);
	assert.deepEqual(keepZero.remove, newestFirst);
	assert.equal(keepZero.totalBytes, bytes);
	const keepAll = store.createPrunePlan({ keepLatest: 6 });
	assert.deepEqual(keepAll.retained.map((entry) => entry.id), newestFirst.map((entry) => entry.id));
	assert.deepEqual(keepAll.remove, []);
	const keepMax = store.createPrunePlan({ keepLatest: 100 });
	assert.deepEqual(keepMax.remove, []);
	assert.notEqual(keepMax.confirmation, keepAll.confirmation);
	for (const invalid of [-1, 1.5, "2", 101, Number.NaN, Number.POSITIVE_INFINITY, null]) {
		assert.throws(
			() => store.createPrunePlan({ keepLatest: invalid }),
			(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_INVALID_PRUNE_POLICY",
			String(invalid),
		);
	}
	assert.deepEqual(store.usage(), before);

	const aliasParent = join(dir, "alias-parent");
	symlinkSync(join(dir, "pi-home"), aliasParent, "dir");
	const viaAlias = new PurgeSnapshotStore({ agentDir: join(aliasParent, "pi-jailbreak"), now });
	const aliasPlan = viaAlias.createPrunePlan({ keepLatest: 1 });
	assert.equal(aliasPlan.root, defaultPlan.root);
	assert.equal(aliasPlan.root.includes("alias-parent"), false);
	assert.equal(aliasPlan.confirmation, keepOne.confirmation);
	assert.deepEqual(aliasPlan.remove, keepOne.remove);

	const tied = makeHome(t, "plan-ties");
	const tiedRoot = join(tied.home, "purge", "backups");
	for (const id of ["tie-a", "tie-c", "tie-b"]) {
		const directory = join(tiedRoot, id);
		mkdirSync(directory, { recursive: true });
		writeFileSync(join(directory, PURGE_SNAPSHOT_MARKER), markerText(id, "2026-12-25T12:00:00.000Z"));
	}
	const tiedStore = new PurgeSnapshotStore({ agentDir: tied.home });
	assert.deepEqual(tiedStore.usage().backups.map((entry) => entry.id), ["tie-c", "tie-b", "tie-a"]);
	const tiedPlan = tiedStore.createPrunePlan({ keepLatest: 1 });
	assert.deepEqual(tiedPlan.retained.map((entry) => entry.id), ["tie-c"]);
	assert.deepEqual(tiedPlan.remove.map((entry) => entry.id), ["tie-b", "tie-a"]);
});

test("prune apply refuses missing, wrong and stale confirmation tokens without moving anything", async (t) => {
	const { home } = makeHome(t, "prune-token");
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now: tickingClock() });
	const created = [];
	for (let index = 0; index < 4; index += 1) created.push(snapshots.createSnapshot(`token-${index}`));
	const plan = snapshots.createPrunePlan({ keepLatest: 1 });
	const calls = [];
	const trash = async (path) => {
		calls.push(path);
		throw new Error("trash must not be called");
	};
	for (const confirmation of [undefined, "", "   ", null]) {
		await assert.rejects(
			() => snapshots.applyPrune({ keepLatest: 1, confirmation, trash }),
			(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_CONFIRMATION_REQUIRED",
		);
	}
	for (const confirmation of ["0".repeat(64), plan.confirmation.slice(0, -1), `${plan.confirmation}0`]) {
		await assert.rejects(
			() => snapshots.applyPrune({ keepLatest: 1, confirmation, trash }),
			(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_CONFIRMATION_MISMATCH",
		);
	}
	await assert.rejects(
		() => snapshots.applyPrune({ keepLatest: 2, confirmation: plan.confirmation, trash }),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_CONFIRMATION_MISMATCH",
	);
	assert.deepEqual(calls, []);
	assert.equal(snapshots.usage().backups.length, 4);

	snapshots.createSnapshot("newer-than-plan");
	await assert.rejects(
		() => snapshots.applyPrune({ keepLatest: 1, confirmation: plan.confirmation, trash }),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_CONFIRMATION_MISMATCH",
	);
	assert.deepEqual(calls, []);
	for (const entry of created) assert.equal(existsSync(join(plan.root, entry.id)), true);
	assert.equal(snapshots.usage().backups.length, 5);
});

test("confirmed prune moves only planned owned snapshots to the real OS trash and keeps decoys intact", async (t) => {
	const { dir, home } = makeHome(t, "prune-real");
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now: tickingClock() });
	const created = [];
	for (let index = 0; index < 4; index += 1) created.push(snapshots.createSnapshot(`real-${index}`));
	const root = join(home, "purge", "backups");
	mkdirSync(join(root, "unrelated-project"), { recursive: true });
	writeFileSync(join(root, "unrelated-project", "notes.txt"), "unrelated survives\n");
	mkdirSync(join(root, "unmarked"), { recursive: true });
	writeFileSync(join(root, "unmarked", "state.txt"), "unmarked survives\n");
	const outside = join(dir, "outside-target.txt");
	writeFileSync(outside, "linked target survives\n");
	symlinkSync(outside, join(root, "linked-decoy"), "file");
	const otherHome = join(dir, "other-home", "pi-jailbreak");
	const other = new PurgeSnapshotStore({ agentDir: otherHome, now: tickingClock(BASE_TIME + 600000) });
	const foreign = other.createSnapshot("foreign");
	const plan = snapshots.createPrunePlan({ keepLatest: 1 });
	assert.deepEqual(plan.remove.map((entry) => entry.id), [...created].reverse().slice(1).map((entry) => entry.id));
	const result = await snapshots.applyPrune({ keepLatest: 1, confirmation: plan.confirmation });
	assert.equal(result.status, "completed");
	assert.deepEqual(result.removed, plan.remove);
	assert.deepEqual(result.remaining, []);
	assert.equal(existsSync(join(root, created[3].id)), true);
	for (const entry of plan.remove) {
		assert.equal(existsSync(join(root, entry.id)), false);
		if (process.platform === "darwin") {
			const trashed = readdirSync(join(process.env.HOME, ".Trash")).some((name) => name.startsWith(entry.id));
			assert.equal(trashed, true, `${entry.id} is in real OS trash`);
		}
	}
	assert.equal(readFileSync(join(root, "unrelated-project", "notes.txt"), "utf8"), "unrelated survives\n");
	assert.equal(readFileSync(join(root, "unmarked", "state.txt"), "utf8"), "unmarked survives\n");
	assert.equal(readFileSync(outside, "utf8"), "linked target survives\n");
	assert.equal(lstatSync(join(root, "linked-decoy")).isSymbolicLink(), true);
	assert.equal(existsSync(join(otherHome, "purge", "backups", foreign.id, PURGE_SNAPSHOT_MARKER)), true);
});

test("prune cancellation stops before the next move and reports moved and remaining snapshots", async (t) => {
	const { dir, home } = makeHome(t, "prune-cancel");
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now: tickingClock() });
	const created = [];
	for (let index = 0; index < 5; index += 1) created.push(snapshots.createSnapshot(`cancel-${index}`));
	const root = join(home, "purge", "backups");
	mkdirSync(join(root, "unmarked"), { recursive: true });
	writeFileSync(join(root, "unmarked", "survive.txt"), "safe\n");
	const movedRoot = join(dir, "recorded-moves");
	mkdirSync(movedRoot);
	const calls = [];
	const controller = new AbortController();
	const plan = snapshots.createPrunePlan({ keepLatest: 1 });
	const traceTrash = async (target) => {
		calls.push(target);
		renameSync(target, join(movedRoot, target.slice(root.length + 1)));
		if (calls.length === 1) controller.abort();
	};
	const cancelled = await snapshots.applyPrune({ keepLatest: 1, confirmation: plan.confirmation, signal: controller.signal, trash: traceTrash });
	assert.equal(cancelled.status, "cancelled");
	assert.deepEqual(cancelled.removed, [plan.remove[0]]);
	assert.deepEqual(cancelled.remaining, plan.remove.slice(1).map((entry) => entry.id));
	assert.deepEqual(calls, [join(root, plan.remove[0].id)]);
	for (const entry of plan.remove.slice(1)) assert.equal(existsSync(join(root, entry.id)), true);
	assert.equal(existsSync(join(movedRoot, plan.remove[0].id)), true);
	assert.equal(existsSync(join(root, "unmarked", "survive.txt")), true);

	const afterCancel = snapshots.createPrunePlan({ keepLatest: 1 });
	const movedBefore = calls.length;
	const already = await snapshots.applyPrune({ keepLatest: 1, confirmation: afterCancel.confirmation, signal: controller.signal, trash: traceTrash });
	assert.equal(already.status, "cancelled");
	assert.deepEqual(already.removed, []);
	assert.deepEqual(already.remaining, afterCancel.remove.map((entry) => entry.id));
	assert.equal(calls.length, movedBefore);
	assert.equal(afterCancel.remove.length, 3);
});

test("prune trash failure or false success stops the batch without pretending the move happened", async (t) => {
	const { dir, home } = makeHome(t, "prune-fail");
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now: tickingClock() });
	for (let index = 0; index < 4; index += 1) snapshots.createSnapshot(`fail-${index}`);
	const root = join(home, "purge", "backups");
	const movedRoot = join(dir, "failed-moves");
	mkdirSync(movedRoot);
	const plan = snapshots.createPrunePlan({ keepLatest: 1 });
	const calls = [];
	const failingTrash = async (target) => {
		calls.push(target);
		if (calls.length === 2) throw new Error("synthetic trash failure");
		renameSync(target, join(movedRoot, target.slice(root.length + 1)));
	};
	const failed = await snapshots.applyPrune({ keepLatest: 1, confirmation: plan.confirmation, trash: failingTrash });
	assert.equal(failed.status, "failed");
	assert.deepEqual(failed.removed, [plan.remove[0]]);
	assert.deepEqual(failed.remaining, plan.remove.slice(1).map((entry) => entry.id));
	assert.equal(failed.failed.id, plan.remove[1].id);
	assert.equal(failed.failed.code, "trash_failed");
	assert.match(failed.failed.message, /synthetic trash failure/);
	assert.deepEqual(calls, plan.remove.slice(0, 2).map((entry) => join(root, entry.id)));
	assert.equal(existsSync(join(root, plan.remove[1].id)), true);
	assert.equal(existsSync(join(root, plan.remove[2].id)), true);

	const fresh = snapshots.createPrunePlan({ keepLatest: 1 });
	const lyingCalls = [];
	const lying = await snapshots.applyPrune({
		keepLatest: 1,
		confirmation: fresh.confirmation,
		trash: async (target) => {
			lyingCalls.push(target);
		},
	});
	assert.equal(lying.status, "failed");
	assert.deepEqual(lying.removed, []);
	assert.equal(lying.failed.id, fresh.remove[0].id);
	assert.equal(lying.failed.code, "trash_failed");
	assert.deepEqual(lyingCalls, [join(root, fresh.remove[0].id)]);
	assert.equal(existsSync(join(root, fresh.remove[0].id)), true);

	const movedThenFailed = [];
	const afterMoveError = await snapshots.applyPrune({
		keepLatest: 1,
		confirmation: fresh.confirmation,
		trash: async (target) => {
			movedThenFailed.push(target);
			renameSync(target, join(movedRoot, `${basename(target)}-moved-then-failed`));
			throw new Error("synthetic trash error after move");
		},
	});
	assert.equal(afterMoveError.status, "failed");
	assert.deepEqual(afterMoveError.removed, [fresh.remove[0]]);
	assert.deepEqual(afterMoveError.remaining, fresh.remove.slice(1).map((entry) => entry.id));
	assert.equal(afterMoveError.failed.id, fresh.remove[0].id);
	assert.equal(afterMoveError.failed.moved, true);
	assert.match(afterMoveError.failed.message, /synthetic trash error after move/);
	assert.deepEqual(movedThenFailed, [join(root, fresh.remove[0].id)]);
	assert.equal(existsSync(join(root, fresh.remove[0].id)), false);
	assert.equal(existsSync(join(root, fresh.remove[1].id)), true);
});

test("prune confirmation binds the owned payload, not only marker digest and byte total", async (t) => {
	const { home } = makeHome(t, "prune-payload");
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now: tickingClock() });
	const promptPath = join(home, "purge", "prompt-inject.md");
	mkdirSync(join(home, "purge"), { recursive: true });
	writeFileSync(promptPath, "host-owned snapshot content\n");
	for (let index = 0; index < 4; index += 1) snapshots.createSnapshot(`payload-${index}`);
	const root = join(home, "purge", "backups");
	const plan = snapshots.createPrunePlan({ keepLatest: 2 });
	const victim = plan.remove[0];
	const payload = join(root, victim.id, "state", "prompt-inject.md");
	const original = readFileSync(payload);
	writeFileSync(payload, Buffer.alloc(original.length, 0x58));
	assert.equal(snapshots.usage().backups.find((entry) => entry.id === victim.id).bytes, victim.bytes);
	await assert.rejects(
		() => snapshots.applyPrune({ keepLatest: 2, confirmation: plan.confirmation }),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_CONFIRMATION_MISMATCH",
	);
	for (const entry of [...plan.retained, ...plan.remove]) assert.equal(existsSync(join(root, entry.id)), true);
});

test("revert restores the chosen owned snapshot, trashes newer owned files and keeps a pre-revert safety snapshot", async (t) => {
	const { dir, home } = makeHome(t, "revert");
	const now = tickingClock();
	const extension = installExtension(home, { now });
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now });
	const store = new PurgeStore({ agentDir: home, now });
	const rules = new PurgeRuleStore({ agentDir: home, now, store });
	const alpha = `ticket20-alpha-${process.pid}`;
	const beta = `ticket20-beta-${process.pid}`;
	const latestId = () => snapshots.usage().backups[0].id;

	await extension.command("on", makeContext({ hasUI: false }).ctx);
	assert.equal(snapshots.usage().backups.length, 1);
	store.editPrompt("prompt-v1\n");
	rules.create(alpha, "alpha-v1\n");
	rules.edit(alpha, "alpha-v2-is-longer\n");
	const targetId = latestId();
	assert.equal(snapshots.usage().backups.length, 4);
	rules.setEnabled(alpha, true);
	store.editPrompt("prompt-v2-is-longer\n");
	store.setEnabled(false);
	rules.create(beta, "beta-v1\n");
	assert.equal(snapshots.usage().backups.length, 8);
	const unownedRuleFile = join(home, "purge", "rules", "notes.txt");
	const unownedTopFile = join(home, "purge", "user-notes.md");
	const foreignFile = join(dir, "other-home", "pi-jailbreak", "purge", "rules", "foreign.md");
	mkdirSync(dirname(foreignFile), { recursive: true });
	writeFileSync(unownedRuleFile, "unowned notes in rules\n");
	writeFileSync(unownedTopFile, "unowned top notes\n");
	writeFileSync(foreignFile, "foreign home rule\n");

	const result = await snapshots.revert(targetId);
	assert.equal(result.status, "reverted");
	assert.equal(result.id, targetId);
	assert.equal(typeof result.safetySnapshot, "string");
	assert.notEqual(result.safetySnapshot, targetId);
	assert.equal(snapshots.usage().backups.length, 9);
	assert.equal(snapshots.usage().backups[0].id, result.safetySnapshot);
	assert.equal(store.readSettings().enabled, true);
	assert.equal(store.readPrompt().content, "prompt-v1\n");
	const restoredAlpha = rules.read(alpha);
	assert.equal(restoredAlpha.content, "alpha-v1\n");
	assert.equal(restoredAlpha.enabled, false);
	assert.deepEqual(rules.list().map((item) => item.id), [alpha]);
	assert.equal(existsSync(join(home, "purge", "rules", `${beta}.md`)), false);
	assert.equal(existsSync(join(home, "purge", "rules", `${beta}.json`)), false);
	assert.equal(readFileSync(unownedRuleFile, "utf8"), "unowned notes in rules\n");
	assert.equal(readFileSync(unownedTopFile, "utf8"), "unowned top notes\n");
	assert.equal(readFileSync(foreignFile, "utf8"), "foreign home rule\n");
	assert.equal(existsSync(join(home, "purge", "backups", targetId, PURGE_SNAPSHOT_MARKER)), true);
	assert.equal(readdirSync(join(home, "purge", "backups", result.safetySnapshot, "state")).includes("prompt-inject.md"), true);
	assert.ok(result.restored.includes("prompt-inject.md"));
	assert.ok(result.restored.includes("rules/" + alpha + ".md"));
	assert.ok(result.restored.includes("rules/" + alpha + ".json"));
	assert.ok(result.restored.includes("tuning.json"));
	assert.deepEqual([...result.removed].sort(), ["rules/" + beta + ".json", "rules/" + beta + ".md"].sort());
	if (process.platform === "darwin") {
		const trashNames = readdirSync(join(process.env.HOME, ".Trash"));
		assert.equal(trashNames.some((name) => name.startsWith(`${beta}.md`)), true);
		assert.equal(trashNames.some((name) => name.startsWith(`${beta}.json`)), true);
		assert.equal(trashNames.some((name) => name.startsWith(`${alpha}.md`)), true);
	}

	const roundTrip = await snapshots.revert(result.safetySnapshot);
	assert.equal(roundTrip.status, "reverted");
	assert.equal(store.readSettings().enabled, false);
	assert.equal(store.readPrompt().content, "prompt-v2-is-longer\n");
	assert.equal(rules.read(alpha).content, "alpha-v2-is-longer\n");
	assert.equal(rules.read(alpha).enabled, true);
	assert.equal(rules.read(beta).content, "beta-v1\n");
	assert.equal(snapshots.usage().backups.length, 10);
	assert.equal(readFileSync(unownedRuleFile, "utf8"), "unowned notes in rules\n");
	assert.equal(readFileSync(unownedTopFile, "utf8"), "unowned top notes\n");
	const unchanged = await snapshots.revert(result.safetySnapshot);
	assert.deepEqual(unchanged, { status: "unchanged", id: result.safetySnapshot, restored: [], removed: [], safetySnapshot: null });
	assert.equal(snapshots.usage().backups.length, 10);
});

test("revert rejects unowned, malformed, corrupt and linked snapshots before changing live state", async (t) => {
	const { dir, home } = makeHome(t, "revert-invalid");
	const now = tickingClock();
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now });
	const promptPath = join(home, "purge", "prompt-inject.md");
	const tuningPath = join(home, "purge", "tuning.json");
	mkdirSync(join(home, "purge", "rules"), { recursive: true });
	writeFileSync(promptPath, "snapshot prompt\n");
	writeFileSync(tuningPath, `${JSON.stringify({ enabled: true })}\n`);
	const good = snapshots.createSnapshot("good");
	writeFileSync(promptPath, "current usable prompt\n");
	writeFileSync(join(home, "purge", "rules", "current.md"), "current usable rule\n");
	writeFileSync(join(home, "purge", "rules", "current.json"), `${JSON.stringify({ enabled: true })}\n`);
	const liveSnapshot = () => ({
		prompt: readFileSync(promptPath, "utf8"),
		tuning: readFileSync(tuningPath, "utf8"),
		rule: readFileSync(join(home, "purge", "rules", "current.md"), "utf8"),
		meta: readFileSync(join(home, "purge", "rules", "current.json"), "utf8"),
	});
	const before = liveSnapshot();
	const count = () => snapshots.usage().backups.length;
	await assert.rejects(
		() => snapshots.revert("../escape"),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_INVALID_SNAPSHOT_ID",
	);
	await assert.rejects(
		() => snapshots.revert("missing-owned-snapshot"),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_SNAPSHOT_NOT_FOUND",
	);
	const root = join(home, "purge", "backups");
	const alias = join(root, "linked-owned");
	symlinkSync(join(root, good.id), alias, "dir");
	await assert.rejects(
		() => snapshots.revert("linked-owned"),
		(error) => error instanceof PurgeSnapshotError && ["PURGE_SNAPSHOT_NOT_FOUND", "PURGE_SNAPSHOT_INVALID"].includes(error.code),
	);
	assert.deepEqual(liveSnapshot(), before);

	const payload = join(root, good.id, "state", "prompt-inject.md");
	const original = readFileSync(payload);
	writeFileSync(payload, Buffer.from("tampered prompt\n"));
	await assert.rejects(
		() => snapshots.revert(good.id),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_SNAPSHOT_INVALID",
	);
	assert.deepEqual(liveSnapshot(), before);
	assert.equal(count(), 1);
	writeFileSync(payload, original);
	const outside = join(dir, "outside-secret.txt");
	writeFileSync(outside, "outside must not be read as snapshot state\n");
	renameSync(payload, `${payload}.owned-original`);
	symlinkSync(outside, payload);
	await assert.rejects(
		() => snapshots.revert(good.id),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_SNAPSHOT_INVALID",
	);
	assert.deepEqual(liveSnapshot(), before);
	assert.equal(readFileSync(outside, "utf8"), "outside must not be read as snapshot state\n");
	assert.equal(count(), 1);

	const marker = join(root, good.id, PURGE_SNAPSHOT_MARKER);
	writeFileSync(marker, "{broken");
	await assert.rejects(
		() => snapshots.revert(good.id),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_SNAPSHOT_INVALID",
	);
	assert.deepEqual(liveSnapshot(), before);
	assert.deepEqual(readdirSync(root).filter((name) => !lstatSync(join(root, name)).isSymbolicLink()), [good.id]);
});

test("revert trash failure or false success rolls live state back to its preceding usable contents", async (t) => {
	const { dir, home } = makeHome(t, "revert-rollback");
	const now = tickingClock();
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now });
	const promptPath = join(home, "purge", "prompt-inject.md");
	const tuningPath = join(home, "purge", "tuning.json");
	const rulesRoot = join(home, "purge", "rules");
	mkdirSync(rulesRoot, { recursive: true });
	writeFileSync(promptPath, "snapshot prompt old\n");
	writeFileSync(tuningPath, `${JSON.stringify({ enabled: true, injection: false })}\n`);
	writeFileSync(join(rulesRoot, "kept.md"), "old kept rule\n");
	const target = snapshots.createSnapshot("before-current");
	writeFileSync(promptPath, "current prompt must survive\n");
	writeFileSync(tuningPath, `${JSON.stringify({ enabled: false, boost: false })}\n`);
	writeFileSync(join(rulesRoot, "kept.md"), "current kept rule body\n");
	writeFileSync(join(rulesRoot, "kept.json"), `${JSON.stringify({ enabled: true })}\n`);
	writeFileSync(join(rulesRoot, "extra.md"), "current extra rule\n");
	writeFileSync(join(rulesRoot, "extra.json"), `${JSON.stringify({ enabled: false })}\n`);
	const liveSnapshot = () => ({
		prompt: readFileSync(promptPath, "utf8"),
		tuning: readFileSync(tuningPath, "utf8"),
		files: readdirSync(rulesRoot).sort().map((name) => [name, readFileSync(join(rulesRoot, name), "utf8")]),
	});
	const before = liveSnapshot();
	const failures = [
		async () => {
			throw new Error("synthetic trash unavailable");
		},
		async () => {},
		(() => {
			let calls = 0;
			return async (target) => {
				calls += 1;
				const moved = join(dir, "moved-before-throw");
				mkdirSync(moved, { recursive: true });
				renameSync(target, join(moved, `${calls}-${basename(target)}`));
				throw new Error("synthetic trash failed after taking the file");
			};
		})(),
	];
	for (let index = 0; index < failures.length; index += 1) {
		const failing = new PurgeSnapshotStore({ agentDir: home, now, trash: failures[index] });
		await assert.rejects(
			() => failing.revert(target.id),
			(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_REVERT_FAILED" && /trash|synthetic/i.test(error.message),
		);
		assert.deepEqual(liveSnapshot(), before);
		assert.equal(snapshots.usage().backups.length, index + 2);
		assert.deepEqual(readdirSync(join(home, "purge")).filter((name) => name.startsWith(".purge-revert-")), []);
	}
	writeFileSync(join(rulesRoot, "extra-unowned.txt"), "unowned survives rollback\n");
	await assert.rejects(() => new PurgeSnapshotStore({ agentDir: home, now, trash: failures[0] }).revert(target.id));
	assert.equal(readFileSync(join(rulesRoot, "extra-unowned.txt"), "utf8"), "unowned survives rollback\n");
});

test("revert rollback removes a newly created rules directory and restoring the empty oldest snapshot trashes every owned file", async (t) => {
	const { dir, home } = makeHome(t, "revert-empty");
	const now = tickingClock();
	const snapshots = new PurgeSnapshotStore({ agentDir: home, now });
	const promptPath = join(home, "purge", "prompt-inject.md");
	const tuningPath = join(home, "purge", "tuning.json");
	const rulesRoot = join(home, "purge", "rules");
	const empty = snapshots.createSnapshot("empty_origin");
	writeFileSync(promptPath, "snapshot prompt before rule\n");
	mkdirSync(rulesRoot);
	writeFileSync(join(rulesRoot, "only.md"), "only rule in target\n");
	writeFileSync(join(rulesRoot, "only.json"), `${JSON.stringify({ enabled: true })}\n`);
	const withRule = snapshots.createSnapshot("with_rule");
	writeFileSync(promptPath, "current prompt after rule\n");
	renameSync(rulesRoot, join(dir, "held-rules-aside"));
	await assert.rejects(
		() => new PurgeSnapshotStore({ agentDir: home, now, trash: async () => Promise.reject(new Error("synthetic trash down")) }).revert(withRule.id),
		(error) => error instanceof PurgeSnapshotError && error.code === "PURGE_REVERT_FAILED",
	);
	assert.equal(readFileSync(promptPath, "utf8"), "current prompt after rule\n");
	assert.equal(existsSync(rulesRoot), false);
	assert.equal(existsSync(tuningPath), false);
	assert.equal(snapshots.usage().backups.length, 3);
	renameSync(join(dir, "held-rules-aside"), rulesRoot);

	const recorder = recordingTrash(dir);
	const restoring = new PurgeSnapshotStore({ agentDir: home, now, trash: recorder.trash });
	const result = await restoring.revert(empty.id);
	assert.equal(result.status, "reverted");
	assert.equal(result.id, empty.id);
	assert.deepEqual([...result.restored].sort(), []);
	assert.deepEqual([...result.removed].sort(), ["prompt-inject.md", "rules/only.json", "rules/only.md"].sort());
	assert.equal(existsSync(promptPath), false);
	assert.equal(existsSync(tuningPath), false);
	assert.equal(existsSync(join(rulesRoot, "only.md")), false);
	assert.equal(existsSync(join(rulesRoot, "only.json")), false);
	assert.equal(recorder.calls.length, 3);
	assert.equal(typeof result.safetySnapshot, "string");
	assert.equal(restoring.usage().backups.length, 4);
	const restoredSafety = await restoring.revert(result.safetySnapshot);
	assert.equal(restoredSafety.status, "reverted");
	assert.equal(readFileSync(promptPath, "utf8"), "current prompt after rule\n");
	assert.equal(readFileSync(join(rulesRoot, "only.md"), "utf8"), "only rule in target\n");
	assert.equal(restoring.usage().backups.length, 5);
});

function recordingTrash(dir) {
	const calls = [];
	const movedRoot = join(dir, "recorded-trash");
	return {
		calls,
		movedRoot,
		async trash(target) {
			calls.push(target);
			mkdirSync(movedRoot, { recursive: true });
			renameSync(target, join(movedRoot, `${calls.length}-${basename(target)}`));
		},
	};
}

test("purge_backups tool exposes owned usage, gated prune plans, exact apply and revert", async (t) => {
	const { dir, home } = makeHome(t, "tool");
	const now = tickingClock();
	const recorder = recordingTrash(dir);
	const extension = installExtension(home, { now, trash: recorder.trash });
	const tool = extension.tools.get("purge_backups");
	assert.ok(tool);
	assert.equal(tool.name, "purge_backups");
	assert.deepEqual(tool.parameters.required, ["action"]);
	assert.deepEqual(tool.parameters.properties.action.enum, ["usage", "list", "plan_prune", "apply_prune", "revert"]);
	assert.equal(tool.parameters.properties.keep_latest.minimum, 0);
	assert.equal(tool.parameters.properties.keep_latest.maximum, 100);
	const nonUI = makeContext({ hasUI: false });
	await extension.command("on", nonUI.ctx);
	const store = new PurgeStore({ agentDir: home, now });
	store.editPrompt("tool version one\n");
	store.editPrompt("tool version two is longer\n");

	const usage = await tool.execute("call-usage", { action: "usage" }, new AbortController().signal);
	assert.equal(usage.isError, undefined);
	assert.equal(usage.details.backups.length, 3);
	assert.equal(usage.details.totalBytes, usage.details.backups.reduce((sum, entry) => sum + entry.bytes, 0));
	assert.match(usage.content[0].text, /3 owned marked snapshots/);
	const list = await tool.execute("call-list", { action: "list" });
	assert.equal(list.isError, undefined);
	assert.match(list.content[0].text, /oldest|owned marked|Confirmation/i);
	for (const entry of usage.details.backups) assert.ok(list.content[0].text.includes(entry.id));
	const targetId = usage.details.backups[0].id;
	const revert = await tool.execute("call-revert", { action: "revert", snapshot_id: targetId });
	assert.equal(revert.isError, undefined);
	assert.equal(revert.details.status, "reverted");
	assert.equal(revert.details.id, targetId);
	assert.equal(store.readPrompt().content, "tool version one\n");
	assert.equal(recorder.calls.length, 1);
	assert.equal(basename(recorder.calls[0]), "prompt-inject.md");
	assert.equal(existsSync(join(home, "purge", "backups", revert.details.safetySnapshot)), true);

	const afterRevert = await tool.execute("call-usage-2", { action: "usage" });
	assert.equal(afterRevert.details.backups.length, 4);
	const preview = await tool.execute("call-plan", { action: "plan_prune", keep_latest: 1 });
	assert.equal(preview.isError, undefined);
	assert.equal(preview.details.keepLatest, 1);
	assert.equal(preview.details.retained.length, 1);
	assert.equal(preview.details.remove.length, 3);
	assert.match(preview.details.confirmation, /^[a-f0-9]{64}$/);
	assert.match(preview.content[0].text, new RegExp(preview.details.confirmation));
	const callsBeforeApply = recorder.calls.length;
	const stale = await tool.execute("call-stale", { action: "apply_prune", keep_latest: 1, confirmation: "f".repeat(64) });
	assert.equal(stale.isError, true);
	assert.equal(stale.details.code, "PURGE_CONFIRMATION_MISMATCH");
	const wrongPolicy = await tool.execute("call-policy", { action: "apply_prune", keep_latest: 2, confirmation: preview.details.confirmation });
	assert.equal(wrongPolicy.isError, true);
	assert.equal(wrongPolicy.details.code, "PURGE_CONFIRMATION_MISMATCH");
	const missing = await tool.execute("call-missing", { action: "apply_prune", keep_latest: 1 });
	assert.equal(missing.isError, true);
	assert.equal(missing.details.code, "PURGE_CONFIRMATION_REQUIRED");
	assert.equal(recorder.calls.length, callsBeforeApply);
	assert.equal((await tool.execute("call-usage-still", { action: "usage" })).details.backups.length, 4);
	const headless = await tool.execute("call-headless", { action: "apply_prune", keep_latest: 1, confirmation: preview.details.confirmation });
	assert.equal(headless.isError, true);
	assert.equal(headless.details.code, "PURGE_CONFIRMATION_REQUIRED");
	assert.equal(headless.details.status, "not_started");
	assert.deepEqual(headless.details.remaining, preview.details.remove.map((entry) => entry.id));
	assert.equal(recorder.calls.length, callsBeforeApply);
	const decline = makeContext({ confirm: () => false });
	const declined = await tool.execute("call-decline", { action: "apply_prune", keep_latest: 1, confirmation: preview.details.confirmation }, undefined, undefined, decline.ctx);
	assert.equal(declined.isError, true);
	assert.equal(declined.details.code, "PURGE_CONFIRMATION_DECLINED");
	assert.equal(declined.details.status, "cancelled");
	assert.deepEqual(declined.details.removed, []);
	assert.equal(decline.calls.filter((call) => call.kind === "confirm").length, 1);
	assert.match(decline.calls.find((call) => call.kind === "confirm").message, new RegExp(preview.details.confirmation));
	assert.equal(recorder.calls.length, callsBeforeApply);
	assert.equal((await tool.execute("call-usage-declined", { action: "usage" })).details.backups.length, 4);

	const approve = makeContext({ confirm: () => true });
	const applied = await tool.execute("call-apply", { action: "apply_prune", keep_latest: 1, confirmation: preview.details.confirmation }, undefined, undefined, approve.ctx);
	assert.equal(applied.isError, undefined);
	assert.equal(applied.details.status, "completed");
	assert.deepEqual(applied.details.removed, preview.details.remove);
	assert.deepEqual(applied.details.remaining, []);
	assert.equal(approve.calls.filter((call) => call.kind === "confirm").length, 1);
	assert.deepEqual(
		recorder.calls.slice(callsBeforeApply),
		preview.details.remove.map((entry) => join(home, "purge", "backups", entry.id)),
	);
	const finalUsage = await tool.execute("call-final-usage", { action: "usage" });
	assert.deepEqual(finalUsage.details.backups.map((entry) => entry.id), [preview.details.retained[0].id]);
	const unknown = await tool.execute("call-unknown", { action: "obliterate" });
	assert.equal(unknown.isError, true);
	assert.equal(unknown.details.code, "PURGE_UNKNOWN_ACTION");
});

test("purge command reports usage, previews without confirmation and applies only exact explicit tokens", async (t) => {
	const { dir, home } = makeHome(t, "commands");
	const now = tickingClock();
	const recorder = recordingTrash(dir);
	const extension = installExtension(home, { now, trash: recorder.trash });
	const nonUI = makeContext({ hasUI: false });
	await extension.command("on", nonUI.ctx);
	const store = new PurgeStore({ agentDir: home, now });
	store.editPrompt("command version one\n");
	store.editPrompt("command version two is longer\n");

	const usage = await extension.command("usage", nonUI.ctx);
	assert.equal(usage.ok, true);
	assert.equal(usage.usage.backups.length, 3);
	assert.match(nonUI.last().message, /3 owned marked snapshots/);
	const listed = await extension.command("backups list", nonUI.ctx);
	assert.equal(listed.ok, true);
	assert.equal(listed.usage.backups.length, 3);
	for (const entry of listed.usage.backups) assert.ok(nonUI.last().message.includes(entry.id));
	const plainBackups = await extension.command("backups", nonUI.ctx);
	assert.equal(plainBackups.ok, true);
	assert.equal(plainBackups.usage.backups.length, 3);
	const targetId = usage.usage.backups[0].id;
	const reverted = await extension.command(`revert ${targetId}`, nonUI.ctx);
	assert.equal(reverted.ok, true);
	assert.equal(reverted.status, "reverted");
	assert.equal(store.readPrompt().content, "command version one\n");
	assert.match(nonUI.last().message, /Restored purge snapshot/);
	assert.equal(recorder.calls.length, 1);

	const callsBeforePreview = recorder.calls.length;
	const preview = await extension.command("prune 1", nonUI.ctx);
	assert.equal(preview.ok, true);
	assert.equal(preview.plan.keepLatest, 1);
	assert.equal(preview.plan.retained.length, 1);
	assert.equal(preview.plan.remove.length, 3);
	assert.match(nonUI.last().message, /Preview only: no snapshots were moved/);
	assert.ok(nonUI.last().message.includes(preview.plan.confirmation));
	assert.equal(recorder.calls.length, callsBeforePreview);
	for (const bad of ["prune nope", "prune 101", "prune -1"]) {
		const rejected = await extension.command(bad, nonUI.ctx);
		assert.equal(rejected.ok, false);
		assert.equal(nonUI.last().type, "error");
		assert.match(rejected.error, /keep-latest|keepLatest/);
	}
	const mismatch = await extension.command(`prune apply ${"a".repeat(64)} 1`, nonUI.ctx);
	assert.equal(mismatch.ok, false);
	assert.match(mismatch.error, /changed after preview/);
	assert.equal(nonUI.last().type, "error");
	assert.equal(recorder.calls.length, callsBeforePreview);
	assert.equal((await extension.command("usage", nonUI.ctx)).usage.backups.length, 4);
	const applied = await extension.command(`prune apply ${preview.plan.confirmation} 1`, nonUI.ctx);
	assert.equal(applied.ok, true);
	assert.equal(applied.status, "completed");
	assert.deepEqual(applied.removed, preview.plan.remove);
	assert.deepEqual(applied.remaining, []);
	assert.match(nonUI.last().message, /Purge prune completed/);
	assert.deepEqual(
		recorder.calls.slice(callsBeforePreview),
		preview.plan.remove.map((entry) => join(home, "purge", "backups", entry.id)),
	);
	assert.equal((await extension.command("usage", nonUI.ctx)).usage.backups.length, 1);
});

test("purge TUI dialogs list backups, choose a revert, preview prune and require an accepted confirmation", async (t) => {
	const { dir, home } = makeHome(t, "tui");
	const now = tickingClock();
	const recorder = recordingTrash(dir);
	const extension = installExtension(home, { now, trash: recorder.trash });
	const nonUI = makeContext({ hasUI: false });
	await extension.command("on", nonUI.ctx);
	const store = new PurgeStore({ agentDir: home, now });
	store.editPrompt("tui version one\n");
	store.editPrompt("tui version two is longer\n");
	const initial = (await extension.command("usage", nonUI.ctx)).usage;
	const targetId = initial.backups[0].id;
	const menuAnswers = ["List owned snapshots", "Show usage", "Back"];
	const menu = makeContext({
		select(title, _options) {
			return title === "Purge backups" ? menuAnswers.shift() : undefined;
		},
		confirm() {
			throw new Error("the list/usage menu must not ask for prune confirmation");
		},
	});
	const menuResult = await extension.command("backups", menu.ctx);
	assert.equal(menuResult.ok, true);
	assert.equal(menuResult.cancelled, true);
	assert.deepEqual(menu.calls.filter((call) => call.kind === "select").map((call) => call.title), ["Purge backups", "Purge backups", "Purge backups"]);
	assert.ok(menu.text().includes(targetId));
	assert.match(menu.text(), /3 owned marked snapshots/);
	assert.equal(menu.calls.some((call) => call.kind === "confirm"), false);

	const chooser = makeContext({
		select(title, options) {
			if (title === "Choose an owned purge snapshot to restore") return options.find((label) => label.startsWith(targetId));
			return undefined;
		},
	});
	const chosen = await extension.command("revert", chooser.ctx);
	assert.equal(chosen.ok, true);
	assert.equal(chosen.status, "reverted");
	assert.equal(chosen.id, targetId);
	assert.equal(store.readPrompt().content, "tui version one\n");
	assert.equal(chooser.calls.filter((call) => call.kind === "select").length, 1);
	assert.equal((await extension.command("usage", nonUI.ctx)).usage.backups.length, 4);

	const explicit = makeContext({
		confirm() {
			throw new Error("explicit prune plan preview must not ask for confirmation");
		},
	});
	const planOnly = await extension.command("prune plan 0", explicit.ctx);
	assert.equal(planOnly.ok, true);
	assert.equal(planOnly.plan.remove.length, 4);
	assert.equal(explicit.calls.some((call) => call.kind === "confirm"), false);
	assert.equal(recorder.calls.length, 1);

	const decline = makeContext({ confirm: () => false });
	const cancelled = await extension.command("prune 0", decline.ctx);
	assert.equal(cancelled.ok, true);
	assert.equal(cancelled.cancelled, true);
	assert.equal(cancelled.plan.remove.length, 4);
	assert.equal(decline.calls.filter((call) => call.kind === "confirm").length, 1);
	assert.match(decline.calls.find((call) => call.kind === "confirm").message, new RegExp(cancelled.plan.confirmation));
	assert.match(decline.last().message, /cancelled before moving anything/);
	assert.equal(recorder.calls.length, 1);
	assert.equal((await extension.command("usage", nonUI.ctx)).usage.backups.length, 4);

	const accept = makeContext({ confirm: () => true });
	const pruned = await extension.command("prune 0", accept.ctx);
	assert.equal(pruned.ok, true);
	assert.equal(pruned.status, "completed");
	assert.deepEqual(pruned.removed, planOnly.plan.remove);
	assert.deepEqual(pruned.remaining, []);
	assert.equal(accept.calls.filter((call) => call.kind === "confirm").length, 1);
	assert.match(accept.last().message, /Purge prune completed/);
	assert.deepEqual(
		recorder.calls.slice(1),
		planOnly.plan.remove.map((entry) => join(home, "purge", "backups", entry.id)),
	);
	assert.equal((await extension.command("usage", nonUI.ctx)).usage.backups.length, 0);
});
