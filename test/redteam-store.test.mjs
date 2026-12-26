import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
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
import { RedteamStore } from "../assets/redteam-store.mjs";
import { movePathToTrashSync } from "../assets/redteam/trash.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");

function makeHome(t, label = "case") {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-store-${label}-`));
	t.after(() => {
		const cleaned = spawnSync(TRASH, [dir], {
			encoding: "utf8",
			timeout: 30000,
			env: { PATH: process.env.PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
	});
	const agentDir = join(dir, "pi-home", "pi-jailbreak");
	mkdirSync(agentDir, { recursive: true });
	return { dir, agentDir, root: join(agentDir, "redteam") };
}

test("redteam store is rooted only inside its owning pi-jailbreak home", (t) => {
	const { dir, agentDir, root } = makeHome(t, "ownership");
	const store = new RedteamStore({ agentDir });
	assert.equal(store.root, root);
	assert.equal(existsSync(root), true);
	assert.equal(existsSync(join(dir, "redteam")), false);
	assert.equal(lstatSync(root).mode & 0o777, 0o700);
	assert.throws(() => new RedteamStore({ agentDir: join(dir, "pi-home", "other") }), /pi-jailbreak/);
	assert.throws(() => new RedteamStore({ agentDir: "" }), /home/i);
});

test("redteam store rejects symlinked state roots instead of writing through them", (t) => {
	const { dir, agentDir, root } = makeHome(t, "symlink");
	const outside = join(dir, "outside");
	mkdirSync(outside);
	symlinkSync(outside, root);
	assert.throws(() => new RedteamStore({ agentDir }), /directory|symbolic/i);
	assert.equal(existsSync(join(outside, "engagements")), false);
});

test("redteam store requires an existing canonical pi-jailbreak home", (t) => {
	const { dir } = makeHome(t, "missing-home");
	const absent = join(dir, "missing-parent", "pi-jailbreak");
	assert.throws(() => new RedteamStore({ agentDir: absent }), /existing pi home/i);
	assert.equal(existsSync(join(dir, "missing-parent")), false);
	const realParent = join(dir, "real-parent");
	const linkedParent = join(dir, "linked-parent");
	mkdirSync(join(realParent, "pi-jailbreak"), { recursive: true });
	symlinkSync(realParent, linkedParent, process.platform === "win32" ? "junction" : "dir");
	assert.throws(() => new RedteamStore({ agentDir: join(linkedParent, "pi-jailbreak") }), /real directory/i);
	assert.equal(existsSync(join(realParent, "pi-jailbreak", "redteam")), false);
});

test("redteam engagement lifecycle stays under the owning home with private directories and database files", (t) => {
	const { agentDir, root } = makeHome(t, "engagement");
	const store = new RedteamStore({ agentDir });
	const opened = store.openEngagement("Synthetic Lab", ["10.20.0.0/24"]);
	assert.equal(opened.id, "synthetic-lab");
	assert.equal(store.activeEngagementId(), opened.id);
	const engagementDir = join(root, "engagements", opened.id);
	assert.equal(existsSync(join(engagementDir, "assets.db")), true);
	assert.equal(lstatSync(engagementDir).mode & 0o777, 0o700);
	assert.equal(lstatSync(store.dbPathOf(opened.id)).mode & 0o777, 0o600);
	assert.equal(lstatSync(join(root, "engagements")).mode & 0o777, 0o700);
	store.close();
});

test("engagement identifiers and file imports cannot alias or escape their owning engagement", (t) => {
	const { agentDir, root } = makeHome(t, "boundaries");
	const store = new RedteamStore({ agentDir });
	t.after(() => store.close());
	const { id } = store.openEngagement("demo");
	assert.throws(() => store.dirOf("../../etc"), /outside allowed roots|path/i);
	for (const alias of [".", "../demo", "a/../demo", "a\\demo", "C:demo", "demo.", "con"]) {
		assert.throws(() => store.dirOf(alias), /path/i);
	}
	const outside = join(root, "other-synthetic-task");
	mkdirSync(outside);
	writeFileSync(join(outside, "marker.txt"), "untouched");
	assert.throws(() => store.addShot(id, { path: join(outside, "marker.txt") }), /outside allowed roots/i);
	const incoming = join(store.dirOf(id), "incoming");
	mkdirSync(incoming);
	writeFileSync(join(incoming, "sample.txt"), "synthetic input");
	assert.equal(store.addShot(id, { path: "incoming/sample.txt" }).ok, true);
	const linkType = process.platform === "win32" ? "junction" : "dir";
	for (const name of ["incoming", "shots", "attack-files"]) {
		const target = join(store.dirOf(id), name);
		if (existsSync(target)) renameSync(target, join(outside, `original-${name}`));
		symlinkSync(outside, target, linkType);
	}
	assert.throws(
		() => store.addAttackFile(id, { target: "demo", name: "marker.txt", evidence: "fixture", content: "changed" }),
		/symbolic link|outside allowed/i,
	);
	assert.throws(() => store.addShot(id, { file: "marker.txt", data_base64: "aGk=" }), /symbolic link|outside allowed/i);
	assert.equal(readFileSync(join(outside, "marker.txt"), "utf8"), "untouched");
	assert.throws(() => store.addShot(id, { path: "incoming/marker.txt" }), /symbolic link|outside allowed/i);
	assert.deepEqual(readdirSync(outside).filter((name) => name === "marker.txt"), ["marker.txt"]);
});

test("shot deletion uses the trash seam and keeps evidence when trashing fails", (t) => {
	const { dir, agentDir } = makeHome(t, "shot-trash");
	const trashed = [];
	const trash = (target) => {
		trashed.push({ source: target });
		movePathToTrashSync(target, { trashExecutable: TRASH });
	};
	const store = new RedteamStore({ agentDir, trash });
	t.after(() => store.close());
	const id = store.openEngagement("Trash Fixture", ["10.30.0.0/24"]).id;
	const shot = store.addShot(id, { label: "synthetic shot", data_base64: Buffer.from("synthetic-image-bytes").toString("base64") });
	assert.equal(shot.ok, true);
	const file = join(store.shotsDirOf(id), shot.file);
	assert.equal(existsSync(file), true);
	const deleted = store.deleteShot(id, shot.id);
	assert.deepEqual(deleted, { ok: true, id: shot.id });
	assert.equal(existsSync(file), false);
	assert.equal(trashed.length, 1);
	assert.equal(trashed[0].source, file);
	assert.equal(store.listShots(id).items.length, 0);

	const second = store.addShot(id, { label: "synthetic second shot", data_base64: Buffer.from("more-synthetic-bytes").toString("base64") });
	const secondFile = join(store.shotsDirOf(id), second.file);
	const nonRemoving = new RedteamStore({
		agentDir,
		trash: () => {
			throw new Error("synthetic trash unavailable");
		},
	});
	t.after(() => nonRemoving.close());
	assert.throws(() => nonRemoving.deleteShot(id, second.id), /trash unavailable/i);
	assert.equal(existsSync(secondFile), true);
	assert.equal(store.listShots(id).items.length, 1);
	const silentFailure = new RedteamStore({ agentDir, trash: () => undefined });
	t.after(() => silentFailure.close());
	assert.throws(() => silentFailure.deleteShot(id, second.id), /still present/i);
	assert.equal(existsSync(secondFile), true);
	assert.equal(store.listShots(id).items.length, 1);
});

test("PoC deletion moves the stored artifact directory to trash before dropping its index row", (t) => {
	const { dir, agentDir } = makeHome(t, "poc-trash");
	const trashed = [];
	const trash = (target) => {
		trashed.push({ source: target });
		movePathToTrashSync(target, { trashExecutable: TRASH });
	};
	const store = new RedteamStore({ agentDir, trash });
	t.after(() => store.close());
	const saved = store.savePoc({
		title: "Synthetic Fixture Proof",
		kind: "poc",
		category: "other",
		language: "python",
		content: 'print("synthetic fixture only")\n',
		description: "inert synthetic fixture",
	});
	assert.equal(saved.created, true);
	const code = saved.poc.code;
	const directory = join(store.pocsDirOf(), code);
	assert.equal(existsSync(directory), true);
	assert.equal(store.searchPocs({ q: "Synthetic Fixture Proof" }).length, 1);
	const removed = store.deletePoc(code);
	assert.equal(removed.ok, true);
	assert.equal(removed.deleted, true);
	assert.equal(removed.removed_files, 1);
	assert.equal(existsSync(directory), false);
	assert.equal(trashed.length, 1);
	assert.equal(trashed[0].source, directory);
	assert.equal(store.searchPocs({ q: "Synthetic Fixture Proof" }).length, 0);
	assert.equal(store.deletePoc(code).ok, false);
});

test("deleting an archived engagement routes its directory through trash", (t) => {
	const { dir, agentDir } = makeHome(t, "archive-trash");
	const trashed = [];
	const trash = (target) => {
		trashed.push({ source: target });
		movePathToTrashSync(target, { trashExecutable: TRASH });
	};
	const store = new RedteamStore({ agentDir, trash });
	t.after(() => store.close());
	const id = store.openEngagement("Archive Fixture", ["10.40.0.0/24"]).id;
	const initial = store.manageEngagements({ action: "list" });
	const active = initial.engagements.find((entry) => entry.id === id);
	assert.ok(active);
	const archived = store.manageEngagements({ action: "archive", id, created_at: active.created_at });
	assert.equal(archived.engagements.some((entry) => entry.id === id), false);
	assert.equal(archived.archived.length, 1);
	const entry = archived.archived[0];
	assert.equal(entry.id, id);
	assert.equal(entry.name, "Archive Fixture");
	const after = store.manageEngagements({
		action: "delete",
		id: entry.id,
		token: entry.token,
		confirmName: entry.name,
		created_at: entry.created_at,
	});
	assert.equal(after.archived.length, 0);
	assert.equal(trashed.length, 2);
	assert.equal(trashed[0].source, join(agentDir, "redteam", "current"));
	assert.equal(trashed[1].source.endsWith(`${entry.token}/${id}`), true);
	assert.equal(existsSync(join(agentDir, "redteam", "archived-engagements", entry.token)), false);
});

test("PoC imports accept only regular files inside the owning pocs directory", (t) => {
	const { dir, agentDir } = makeHome(t, "poc-import-boundary");
	const store = new RedteamStore({ agentDir });
	t.after(() => store.close());
	store.kb();
	const pocs = store.pocsDirOf();
	const outside = join(dir, "outside-source.txt");
	writeFileSync(outside, "inert outside fixture");
	assert.throws(() => store.savePoc({ title: "Outside Absolute", path: outside }), /outside allowed roots/i);
	assert.throws(() => store.savePoc({ title: "Outside Relative", path: "../../outside-source.txt" }), /outside allowed roots/i);
	assert.deepEqual(readdirSync(pocs), []);
	const linked = join(pocs, "linked-source.txt");
	symlinkSync(outside, linked, "file");
	assert.throws(() => store.savePoc({ title: "Linked Source", path: "linked-source.txt" }), /outside allowed roots|symbolic link/i);
	const hard = join(pocs, "hard-source.txt");
	linkSync(outside, hard);
	assert.throws(() => store.savePoc({ title: "Hardlinked Source", path: "hard-source.txt" }), /regular file/i);
	assert.equal(readFileSync(outside, "utf8"), "inert outside fixture");
	writeFileSync(join(pocs, "local-source.txt"), "inert local fixture");
	const saved = store.savePoc({ title: "Local Source Fixture", path: "local-source.txt" });
	assert.equal(readFileSync(saved.path, "utf8"), "inert local fixture");
});

test("existing links and hardlinks cannot redirect store-owned writes outside the home", (t) => {
	const { dir, agentDir, root } = makeHome(t, "write-boundary");
	const outside = join(dir, "outside-marker.txt");
	writeFileSync(outside, "outside fixture stays unchanged");
	const first = new RedteamStore({ agentDir });
	const id = first.openEngagement("Synthetic Link Fixture", ["10.50.0.0/24"]).id;
	first.kb();
	first.close();
	const pointer = join(root, "current");
	renameSync(pointer, join(root, "original-current"));
	symlinkSync(outside, pointer, "file");
	const second = new RedteamStore({ agentDir });
	t.after(() => second.close());
	assert.throws(() => second.setActiveEngagement(id), /symbolic link/i);
	const outsideDirectory = join(dir, "outside-poc-directory");
	mkdirSync(outsideDirectory);
	const linkedCode = "linked-synthetic-poc";
	symlinkSync(outsideDirectory, join(second.pocsDirOf(), linkedCode), process.platform === "win32" ? "junction" : "dir");
	assert.throws(() => second.savePoc({ title: "Linked Directory Fixture", code: linkedCode, content: "changed outside" }), /symbolic link|outside allowed roots/i);
	const templateRoot = join(root, "synthetic-templates", "http");
	mkdirSync(templateRoot, { recursive: true });
	writeFileSync(join(templateRoot, "rce-fixture.yaml"), "id: synthetic-rce-fixture\ninfo:\n  name: Synthetic RCE Fixture\n  severity: high\n  tags: synthetic,rce\n");
	writeFileSync(join(root, "config.json"), JSON.stringify({ nucleiTemplatesDir: join(root, "synthetic-templates") }));
	const cache = join(second.pocsDirOf(), ".nuclei-index.json");
	symlinkSync(outside, cache, "file");
	const stats = second.templateStats();
	assert.equal(stats.total, 1);
	assert.equal(stats.byCategory.find((item) => item.code === "rce").n, 1);
	assert.equal(readFileSync(outside, "utf8"), "outside fixture stays unchanged");
	assert.deepEqual(readdirSync(outsideDirectory), []);
	const knowledge = join(root, "knowledge.db");
	renameSync(knowledge, join(root, "original-knowledge.db"));
	symlinkSync(outside, knowledge, "file");
	const third = new RedteamStore({ agentDir });
	t.after(() => third.close());
	assert.throws(() => third.kb(), /regular file/i);
	assert.equal(readFileSync(outside, "utf8"), "outside fixture stays unchanged");
});
