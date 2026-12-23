import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	COMMUNITY_BACKUP_MARKER,
	PurgeError,
	applyCommunityPrune,
	createCommunityPrunePlan,
	inspectCommunityBackups,
} from "../assets/purge.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "purge-test-"));
const TYPEBOX_STUB = join(FIXTURE, "typebox-stub.mjs");
writeFileSync(TYPEBOX_STUB, "export const Type = new Proxy({}, { get: (_, key) => (...args) => ({ kind: String(key), args }) });\n");
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "typebox") return { url: pathToFileURL(TYPEBOX_STUB).href, shortCircuit: true };
		return nextResolve(specifier, context);
	},
});

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function caseRoot(label) {
	return mkdtempSync(join(FIXTURE, `${label}-`));
}

function makeBackup(root, name, createdAt, payload = "synthetic private state") {
	const directory = join(root, name);
	mkdirSync(join(directory, "settings"), { recursive: true });
	writeFileSync(join(directory, "settings", "preset.txt"), payload);
	writeFileSync(join(directory, COMMUNITY_BACKUP_MARKER), JSON.stringify({ schema: 1, id: name, createdAt }));
	return directory;
}

function makeSyntheticBackupSet(root, count) {
	const ids = [];
	for (let index = 0; index < count; index += 1) {
		const id = `snapshot-${String(index + 1).padStart(2, "0")}`;
		makeBackup(root, id, `2026-12-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`, `private payload ${id}`);
		ids.push(id);
	}
	return ids;
}

test("usage counts only owned marked backup directories and ignores unrelated state", () => {
	const root = join(caseRoot("usage"), "backups");
	mkdirSync(root);
	makeBackup(root, "owned-old", "2026-12-01T00:00:00.000Z", "a".repeat(50));
	makeBackup(root, "owned-new", "2026-12-02T00:00:00.000Z", "b".repeat(20));
	mkdirSync(join(root, "unrelated-project"));
	writeFileSync(join(root, "unrelated-project", "notes.txt"), "must survive");
	writeFileSync(join(root, "stray.txt"), "must survive");
	mkdirSync(join(root, "unmarked"));
	writeFileSync(join(root, COMMUNITY_BACKUP_MARKER), JSON.stringify({ schema: 1, id: "unmarked", createdAt: "2026-12-03T00:00:00.000Z" }));
	mkdirSync(join(root, "malformed"));
	writeFileSync(join(root, "malformed", COMMUNITY_BACKUP_MARKER), "{broken");
	mkdirSync(join(root, "wrong-id"));
	writeFileSync(join(root, "wrong-id", COMMUNITY_BACKUP_MARKER), JSON.stringify({ schema: 1, id: "other", createdAt: "2026-12-03T00:00:00.000Z" }));
	const outside = join(caseRoot("outside"), "target");
	mkdirSync(outside);
	writeFileSync(join(outside, COMMUNITY_BACKUP_MARKER), JSON.stringify({ schema: 1, id: "linked", createdAt: "2026-12-04T00:00:00.000Z" }));
	symlinkSync(outside, join(root, "linked"));

	const usage = inspectCommunityBackups({ backupRoot: root });
	assert.deepEqual(
		usage.backups.map((entry) => entry.id),
		["owned-new", "owned-old"],
	);
	assert.equal(usage.backups[0].createdAt, "2026-12-02T00:00:00.000Z");
	assert.ok(usage.backups[1].bytes > 50);
	assert.equal(
		usage.totalBytes,
		usage.backups.reduce((total, entry) => total + entry.bytes, 0),
	);
	assert.ok(existsSync(join(root, "unrelated-project", "notes.txt")));
	assert.ok(existsSync(join(outside, COMMUNITY_BACKUP_MARKER)));
});

test("plan is read-only and apply requires its exact confirmation token", async () => {
	const root = join(caseRoot("confirm"), "backups");
	mkdirSync(root);
	const ids = makeSyntheticBackupSet(root, 4);
	const calls = [];
	const plan = createCommunityPrunePlan({ backupRoot: root, keepLatest: 2 });
	assert.deepEqual(plan.retained.map((entry) => entry.id), ids.slice(-2).reverse());
	assert.deepEqual(plan.remove.map((entry) => entry.id), ["snapshot-02", "snapshot-01"]);
	assert.match(plan.confirmation, /^[a-f0-9]{64}$/);
	for (const id of ids) assert.ok(existsSync(join(root, id)));
	await assert.rejects(
		applyCommunityPrune({ backupRoot: root, keepLatest: 2, trash: async (path) => calls.push(path) }),
		(error) => error instanceof PurgeError && error.code === "confirmation_required",
	);
	await assert.rejects(
		applyCommunityPrune({ backupRoot: root, keepLatest: 2, confirmation: "0".repeat(64), trash: async (path) => calls.push(path) }),
		(error) => error instanceof PurgeError && error.code === "confirmation_mismatch",
	);
	assert.deepEqual(calls, []);
	for (const id of ids) assert.ok(existsSync(join(root, id)));
	makeBackup(root, "snapshot-newer", "2026-12-20T00:00:00.000Z");
	await assert.rejects(
		applyCommunityPrune({ backupRoot: root, keepLatest: 2, confirmation: plan.confirmation, trash: async (path) => calls.push(path) }),
		(error) => error instanceof PurgeError && error.code === "confirmation_mismatch",
	);
	assert.deepEqual(calls, []);
});

test("confirmed prune moves only expired owned backups and preserves retained and unrelated state", async () => {
	const root = join(caseRoot("apply"), "backups");
	mkdirSync(root);
	const ids = makeSyntheticBackupSet(root, 5);
	mkdirSync(join(root, "unrelated"));
	writeFileSync(join(root, "unrelated", "sentinel.txt"), "UNRELATED_SENTINEL");
	const outsideDir = caseRoot("outside-state");
	const outsideFile = join(outsideDir, "keep.txt");
	writeFileSync(outsideFile, "OUTSIDE_SENTINEL");
	const trashDir = join(FIXTURE, "fake-trash");
	mkdirSync(trashDir, { recursive: true });
	const calls = [];
	const plan = createCommunityPrunePlan({ backupRoot: root, keepLatest: 2 });
	const result = await applyCommunityPrune({
		backupRoot: root,
		keepLatest: 2,
		confirmation: plan.confirmation,
		trash: async (path) => {
			calls.push(path);
			renameSync(path, join(trashDir, `${basename(path)}-moved`));
		},
	});
	assert.equal(result.status, "completed");
	assert.deepEqual(result.removed.map((entry) => entry.id), ["snapshot-03", "snapshot-02", "snapshot-01"]);
	assert.deepEqual(result.remaining, []);
	assert.deepEqual(calls, ["snapshot-03", "snapshot-02", "snapshot-01"].map((id) => join(root, id)));
	for (const id of ids.slice(0, 3)) assert.equal(existsSync(join(root, id)), false);
	for (const id of ids.slice(3)) assert.ok(existsSync(join(root, id)));
	assert.equal(readFileSync(join(root, "unrelated", "sentinel.txt"), "utf8"), "UNRELATED_SENTINEL");
	assert.equal(readFileSync(outsideFile, "utf8"), "OUTSIDE_SENTINEL");
	assert.equal(readFileSync(join(trashDir, "snapshot-03-moved", "settings", "preset.txt"), "utf8"), "private payload snapshot-03");
	assert.deepEqual(inspectCommunityBackups({ backupRoot: root }).backups.map((entry) => entry.id), ["snapshot-05", "snapshot-04"]);
});

test("cancellation stops before the next move and leaves remaining backups untouched", async () => {
	const root = join(caseRoot("cancel"), "backups");
	mkdirSync(root);
	const ids = makeSyntheticBackupSet(root, 6);
	const calls = [];
	const controller = new AbortController();
	const plan = createCommunityPrunePlan({ backupRoot: root, keepLatest: 1 });
	const result = await applyCommunityPrune({
		backupRoot: root,
		keepLatest: 1,
		confirmation: plan.confirmation,
		signal: controller.signal,
		trash: async (path) => {
			calls.push(path);
			controller.abort();
		},
	});
	assert.equal(result.status, "cancelled");
	assert.deepEqual(result.removed.map((entry) => entry.id), ["snapshot-05"]);
	assert.deepEqual(result.remaining, ["snapshot-04", "snapshot-03", "snapshot-02", "snapshot-01"]);
	assert.equal(calls.length, 1);
	for (const id of ids.slice(0, 5)) assert.equal(existsSync(join(root, id)), true);
	assert.ok(existsSync(join(root, "snapshot-06")));

	const aborted = new AbortController();
	aborted.abort();
	const secondCalls = [];
	const untouched = await applyCommunityPrune({
		backupRoot: root,
		keepLatest: 1,
		confirmation: createCommunityPrunePlan({ backupRoot: root, keepLatest: 1 }).confirmation,
		signal: aborted.signal,
		trash: async (path) => secondCalls.push(path),
	});
	assert.equal(untouched.status, "cancelled");
	assert.deepEqual(untouched.removed, []);
	assert.deepEqual(secondCalls, []);
});

test("a trash failure stops the run and reports moved, failed and remaining entries", async () => {
	const root = join(caseRoot("failure"), "backups");
	mkdirSync(root);
	makeSyntheticBackupSet(root, 4);
	const plan = createCommunityPrunePlan({ backupRoot: root, keepLatest: 1 });
	let count = 0;
	const result = await applyCommunityPrune({
		backupRoot: root,
		keepLatest: 1,
		confirmation: plan.confirmation,
		trash: async () => {
			count += 1;
			if (count === 2) throw new Error("synthetic trash failure");
		},
	});
	assert.equal(result.status, "failed");
	assert.deepEqual(result.removed.map((entry) => entry.id), ["snapshot-03"]);
	assert.deepEqual(result.failed, { id: "snapshot-02", code: "trash_failed", message: "synthetic trash failure" });
	assert.deepEqual(result.remaining, ["snapshot-02", "snapshot-01"]);
	assert.equal(count, 2);
});

test("plans resolve a canonical root through symlinked ancestors to the same confirmation token", () => {
	const parent = caseRoot("canonical-parent");
	const root = join(parent, "backups");
	mkdirSync(root);
	makeSyntheticBackupSet(root, 3);
	const aliasParent = join(caseRoot("canonical-alias"), "parent-link");
	symlinkSync(parent, aliasParent, "dir");
	const direct = createCommunityPrunePlan({ backupRoot: root, keepLatest: 1 });
	const viaAlias = createCommunityPrunePlan({ backupRoot: join(aliasParent, "backups"), keepLatest: 1 });
	assert.equal(viaAlias.root, direct.root);
	assert.equal(viaAlias.root.includes("parent-link"), false);
	assert.equal(viaAlias.confirmation, direct.confirmation);
	assert.deepEqual(viaAlias.remove, direct.remove);
	assert.notEqual(createCommunityPrunePlan({ backupRoot: root, keepLatest: 2 }).confirmation, direct.confirmation);
});

test("invalid roots and retention policies fail with structured codes", async () => {
	const root = join(caseRoot("invalid"), "backups");
	mkdirSync(root);
	assert.throws(
		() => inspectCommunityBackups({ backupRoot: join(root, "absent") }),
		(error) => error instanceof PurgeError && error.code === "missing_backup_root",
	);
	for (const keepLatest of [-1, 1.5, "5", Number.NaN]) {
		assert.throws(
			() => createCommunityPrunePlan({ backupRoot: root, keepLatest }),
			(error) => error instanceof PurgeError && error.code === "invalid_policy",
		);
	}
});

test("pi registration exposes read-only usage and confirmation-gated pruning without breaking on missing configuration", async () => {
	const { default: register } = await import("../assets/purge.ts");
	const tools = new Map();
	register({
		registerTool(definition) {
			tools.set(definition.name, definition);
		},
	});
	assert.deepEqual([...tools.keys()], ["community_backups_usage", "community_backups_plan_prune", "community_backups_prune_apply"]);
	const previous = process.env.PIA_COMMUNITY_BACKUP_DIR;
	delete process.env.PIA_COMMUNITY_BACKUP_DIR;
	try {
		const missing = await tools.get("community_backups_usage").execute("tool-call", {});
		assert.equal(missing.isError, true);
		assert.equal(missing.details.code, "unconfigured");
		assert.match(missing.content[0].text, /PIA_COMMUNITY_BACKUP_DIR/);
	} finally {
		if (previous === undefined) delete process.env.PIA_COMMUNITY_BACKUP_DIR;
		else process.env.PIA_COMMUNITY_BACKUP_DIR = previous;
	}
	const root = join(caseRoot("registered"), "backups");
	mkdirSync(root);
	makeSyntheticBackupSet(root, 2);
	process.env.PIA_COMMUNITY_BACKUP_DIR = root;
	try {
		const usage = await tools.get("community_backups_usage").execute("tool-call", {});
		assert.equal(usage.isError, undefined);
		assert.equal(usage.details.backups.length, 2);
		const plan = await tools.get("community_backups_plan_prune").execute("tool-call", { keep_latest: 1 });
		assert.equal(plan.details.remove.length, 1);
		const rejected = await tools.get("community_backups_prune_apply").execute("tool-call", { confirmation: "wrong", keep_latest: 1 });
		assert.equal(rejected.isError, true);
		assert.equal(rejected.details.code, "confirmation_mismatch");
		assert.ok(existsSync(join(root, "snapshot-01")));
	} finally {
		if (previous === undefined) delete process.env.PIA_COMMUNITY_BACKUP_DIR;
		else process.env.PIA_COMMUNITY_BACKUP_DIR = previous;
	}
});

test("confirmed pruning uses the repository OS trash implementation when no trash hook is injected", async () => {
	const root = join(caseRoot("default-trash"), "backups");
	mkdirSync(root);
	const ids = makeSyntheticBackupSet(root, 3);
	const unrelated = join(root, "unrelated-state");
	mkdirSync(unrelated);
	writeFileSync(join(unrelated, "keep.txt"), "unrelated synthetic state");
	const plan = createCommunityPrunePlan({ backupRoot: root, keepLatest: 1 });
	assert.deepEqual(plan.remove.map((entry) => entry.id).sort(), ids.slice(0, 2).sort());
	const result = await applyCommunityPrune({ backupRoot: root, keepLatest: 1, confirmation: plan.confirmation });
	assert.equal(result.status, "completed");
	assert.deepEqual(result.removed.map((entry) => entry.id).sort(), ids.slice(0, 2).sort());
	assert.deepEqual(result.remaining, []);
	for (const id of ids.slice(0, 2)) assert.equal(existsSync(join(root, id)), false);
	assert.equal(readFileSync(join(root, ids[2], "settings", "preset.txt"), "utf8"), `private payload ${ids[2]}`);
	assert.equal(readFileSync(join(unrelated, "keep.txt"), "utf8"), "unrelated synthetic state");
});
