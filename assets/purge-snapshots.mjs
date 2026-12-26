import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const HOME_NAME = "pi-jailbreak";
const PURGE_DIR = "purge";
const BACKUPS_DIR = "backups";
const STATE_DIR = "state";
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const SNAPSHOT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?![\s\S])/;
const RULE_FILE_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63})\.(md|json)(?![\s\S])/;
const HASH_PATTERN = /^[a-f0-9]{64}(?![\s\S])/;
const MAX_MARKER_BYTES = 256 * 1024;
const MAX_MARKER_FILES = 4096;
const TRACKED_TOP_FILES = Object.freeze(["tuning.json", "mode.json", "prompt-inject.md"]);
const execFileAsync = promisify(execFile);

export const PURGE_SNAPSHOT_SCHEMA = 1;
export const PURGE_SNAPSHOT_KIND = "pi-purge-snapshot";
export const PURGE_SNAPSHOT_MARKER = ".pi-purge-snapshot.json";
export const DEFAULT_KEEP_LATEST = 5;
export const MAX_KEEP_LATEST = 100;
export const MAX_SNAPSHOT_REASON_CHARS = 120;

export class PurgeSnapshotError extends Error {
	constructor(code, message, options) {
		super(message, options);
		this.name = "PurgeSnapshotError";
		this.code = code;
	}
}

function fail(code, message, options) {
	throw new PurgeSnapshotError(code, message, options);
}

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	}
}

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSnapshotId(id) {
	return typeof id === "string" && SNAPSHOT_ID_PATTERN.test(id);
}

function isRuleFile(name) {
	const match = RULE_FILE_PATTERN.exec(name);
	return match !== null && match[1].toLowerCase() !== "state";
}

function isOwnedRelative(path) {
	if (typeof path !== "string" || path === "" || path.includes("\\")) return false;
	if (TRACKED_TOP_FILES.includes(path)) return true;
	if (!path.startsWith("rules/")) return false;
	const rest = path.slice("rules/".length);
	return rest !== "" && !rest.includes("/") && isRuleFile(rest);
}

function normalizeReason(reason) {
	if (reason === undefined || reason === null) return "manual";
	if (typeof reason !== "string") fail("PURGE_INVALID_REASON", "Snapshot reason must be text.");
	const value = reason.trim();
	if (value === "") fail("PURGE_INVALID_REASON", "Snapshot reason cannot be blank.");
	if (value.length > MAX_SNAPSHOT_REASON_CHARS) fail("PURGE_INVALID_REASON", `Snapshot reason is limited to ${MAX_SNAPSHOT_REASON_CHARS} characters.`);
	return value;
}

function normalizeKeepLatest(value) {
	if (value === undefined) return DEFAULT_KEEP_LATEST;
	if (!Number.isInteger(value) || value < 0 || value > MAX_KEEP_LATEST) {
		fail("PURGE_INVALID_PRUNE_POLICY", `keepLatest must be an integer from 0 through ${MAX_KEEP_LATEST}.`);
	}
	return value;
}

function removeGeneratedTree(path) {
	let stat;
	try {
		stat = lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
		throw error;
	}
	if (stat.isDirectory() && !stat.isSymbolicLink()) {
		for (const name of readdirSync(path)) removeGeneratedTree(join(path, name));
		rmdirSync(path);
		return;
	}
	unlinkSync(path);
}

export class PurgeSnapshotStore {
	#now;
	#trash;
	#trashExecutable;

	constructor(options = {}) {
		const value = options.agentDir;
		if (typeof value !== "string" || value.trim() === "") {
			throw new PurgeSnapshotError("PURGE_INVALID_HOME", "Purge snapshots require a pi home directory.");
		}
		const agentDir = resolve(value);
		if (basename(agentDir) !== HOME_NAME) {
			throw new PurgeSnapshotError("PURGE_INVALID_HOME", `Purge snapshots belong only to the ${HOME_NAME} home (got ${agentDir}).`);
		}
		this.agentDir = agentDir;
		this.purgeRoot = join(agentDir, PURGE_DIR);
		this.backupsRoot = join(this.purgeRoot, BACKUPS_DIR);
		this.paths = Object.freeze({ purgeRoot: this.purgeRoot, backupsRoot: this.backupsRoot });
		this.#now = typeof options.now === "function" ? options.now : () => new Date();
		this.#trash = typeof options.trash === "function" ? options.trash : null;
		this.#trashExecutable = resolve(options.trashExecutable ?? fileURLToPath(new URL("../bin/trash", import.meta.url)));
	}

	#timestamp() {
		const value = this.#now();
		const date = value instanceof Date ? value : new Date(value ?? Date.now());
		if (Number.isNaN(date.getTime())) fail("PURGE_CLOCK_INVALID", "Purge snapshot clock returned an invalid date.");
		return date.toISOString();
	}

	#existingPurgeRoot() {
		const existing = lstatOrNull(this.purgeRoot);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isDirectory())) {
			fail("PURGE_STATE_UNREADABLE", `Purge state root must be a real directory: ${this.purgeRoot}`);
		}
		return existing;
	}

	#ensurePurgeRoot() {
		if (this.#existingPurgeRoot() !== null) {
			chmodSync(this.purgeRoot, DIR_MODE);
			return;
		}
		try {
			mkdirSync(this.purgeRoot, { recursive: true, mode: DIR_MODE });
			const created = lstatOrNull(this.purgeRoot);
			if (created === null || created.isSymbolicLink() || !created.isDirectory()) {
				fail("PURGE_STATE_UNREADABLE", `Purge state root must be a real directory: ${this.purgeRoot}`);
			}
			chmodSync(this.purgeRoot, DIR_MODE);
		} catch (error) {
			if (error instanceof PurgeSnapshotError) throw error;
			fail("PURGE_STATE_UNREADABLE", `Cannot prepare purge state directory ${this.purgeRoot}: ${error.message}`, { cause: error });
		}
	}

	#existingBackupsRoot() {
		this.#existingPurgeRoot();
		const existing = lstatOrNull(this.backupsRoot);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isDirectory())) {
			fail("PURGE_STATE_UNREADABLE", `Purge snapshots root must be a real directory owned by this home: ${this.backupsRoot}`);
		}
		return existing;
	}

	#ensureBackupsRoot() {
		this.#ensurePurgeRoot();
		if (this.#existingBackupsRoot() === null) {
			try {
				mkdirSync(this.backupsRoot, { mode: DIR_MODE });
			} catch (error) {
				if (error.code !== "EEXIST") {
					fail("PURGE_STATE_UNREADABLE", `Cannot prepare purge snapshots directory ${this.backupsRoot}: ${error.message}`, { cause: error });
				}
			}
		}
		const existing = this.#existingBackupsRoot();
		if (existing === null) fail("PURGE_STATE_UNREADABLE", `Purge snapshots directory was not created: ${this.backupsRoot}`);
		chmodSync(this.backupsRoot, DIR_MODE);
		return this.#canonicalRoot();
	}

	#canonicalHome() {
		try {
			return realpathSync(this.agentDir);
		} catch (error) {
			fail("PURGE_STATE_UNREADABLE", `Purge home could not be resolved as a real directory: ${this.agentDir}`, { cause: error });
		}
	}

	#canonicalRoot() {
		this.#existingBackupsRoot();
		return join(this.#canonicalHome(), PURGE_DIR, BACKUPS_DIR);
	}

	#readRegularBytes(path, label, code = "PURGE_STATE_UNREADABLE") {
		let stat;
		try {
			stat = lstatSync(path);
		} catch (error) {
			fail(code, `Cannot inspect ${label} at ${path}: ${error.message}`, { cause: error });
		}
		if (stat.isSymbolicLink() || !stat.isFile()) {
			fail(code, `${label} must be a regular file owned by this home: ${path}`);
		}
		try {
			return readFileSync(path);
		} catch (error) {
			fail(code, `Cannot read ${label} at ${path}: ${error.message}`, { cause: error });
		}
	}

	#readOwnedState() {
		const files = new Map();
		if (this.#existingPurgeRoot() === null) return files;
		for (const name of TRACKED_TOP_FILES) {
			const path = join(this.purgeRoot, name);
			const stat = lstatOrNull(path);
			if (stat === null) continue;
			if (stat.isSymbolicLink() || !stat.isFile()) {
				fail("PURGE_STATE_UNREADABLE", `${name} must be a regular file owned by this home: ${path}`);
			}
			files.set(name, this.#readRegularBytes(path, name));
		}
		const rulesRoot = join(this.purgeRoot, "rules");
		const rulesStat = lstatOrNull(rulesRoot);
		if (rulesStat === null) return files;
		if (rulesStat.isSymbolicLink() || !rulesStat.isDirectory()) {
			fail("PURGE_STATE_UNREADABLE", `Purge rules root must be a real directory owned by this home: ${rulesRoot}`);
		}
		let names;
		try {
			names = readdirSync(rulesRoot);
		} catch (error) {
			fail("PURGE_STATE_UNREADABLE", `Cannot list purge rules at ${rulesRoot}: ${error.message}`, { cause: error });
		}
		names.sort();
		for (const name of names) {
			if (!isRuleFile(name)) continue;
			const path = join(rulesRoot, name);
			const stat = lstatOrNull(path);
			if (stat === null) continue;
			if (stat.isSymbolicLink() || !stat.isFile()) {
				fail("PURGE_STATE_UNREADABLE", `Rule state ${name} must be a regular file owned by this home: ${path}`);
			}
			files.set(`rules/${name}`, this.#readRegularBytes(path, `rule state ${name}`));
		}
		return files;
	}

	#writePrivate(path, bytes) {
		let fd = null;
		let created = false;
		try {
			fd = openSync(path, "wx", FILE_MODE);
			created = true;
			writeFileSync(fd, bytes);
			fsyncSync(fd);
			closeSync(fd);
			fd = null;
		} catch (error) {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {}
			}
			if (created) {
				try {
					unlinkSync(path);
				} catch {}
			}
			fail("PURGE_SNAPSHOT_WRITE_FAILED", `Cannot write snapshot file ${path}: ${error.message}`, { cause: error });
		}
	}

	#stageFile(stage, bucket, relative, bytes) {
		const target = join(stage, bucket, ...relative.split("/"));
		mkdirSync(dirname(target), { recursive: true, mode: DIR_MODE });
		this.#writePrivate(target, bytes);
		return target;
	}

	#loadSnapshotState(root, id) {
		const directory = join(root, id);
		const loaded = this.#loadMarker(directory, id);
		if (loaded === null) fail("PURGE_SNAPSHOT_INVALID", `Owned snapshot marker is missing or invalid: ${id}`);
		const stateRoot = join(directory, STATE_DIR);
		let stateStat;
		try {
			stateStat = lstatSync(stateRoot);
		} catch (error) {
			fail("PURGE_SNAPSHOT_INVALID", `Owned snapshot state is missing for ${id}: ${error.message}`, { cause: error });
		}
		if (stateStat.isSymbolicLink() || !stateStat.isDirectory()) {
			fail("PURGE_SNAPSHOT_INVALID", `Owned snapshot state must be a real directory for ${id}`);
		}
		const actual = new Map();
		const walk = (directoryPath, prefix) => {
			let names;
			try {
				names = readdirSync(directoryPath);
			} catch (error) {
				fail("PURGE_SNAPSHOT_INVALID", `Cannot inspect snapshot state for ${id}: ${error.message}`, { cause: error });
			}
			for (const name of names) {
				const relative = prefix === "" ? name : `${prefix}/${name}`;
				const path = join(directoryPath, name);
				let stat;
				try {
					stat = lstatSync(path);
				} catch (error) {
					fail("PURGE_SNAPSHOT_INVALID", `Cannot inspect snapshot state entry ${relative} for ${id}: ${error.message}`, { cause: error });
				}
				if (stat.isSymbolicLink()) fail("PURGE_SNAPSHOT_INVALID", `Snapshot state cannot contain symlinks: ${relative}`);
				if (stat.isDirectory()) {
					walk(path, relative);
					continue;
				}
				if (!stat.isFile() || !isOwnedRelative(relative)) {
					fail("PURGE_SNAPSHOT_INVALID", `Snapshot state contains an unowned or non-regular entry: ${relative}`);
				}
				let bytes;
				try {
					bytes = readFileSync(path);
				} catch (error) {
					fail("PURGE_SNAPSHOT_INVALID", `Cannot read snapshot state entry ${relative} for ${id}: ${error.message}`, { cause: error });
				}
				actual.set(relative, bytes);
			}
		};
		walk(stateRoot, "");
		if (actual.size !== loaded.marker.files.length) {
			fail("PURGE_SNAPSHOT_INVALID", `Snapshot state does not match its marker file list for ${id}`);
		}
		const files = new Map();
		for (const descriptor of loaded.marker.files) {
			const bytes = actual.get(descriptor.path);
			if (bytes === undefined || bytes.length !== descriptor.size || sha256(bytes) !== descriptor.sha256) {
				fail("PURGE_SNAPSHOT_INVALID", `Snapshot state failed its size or checksum verification: ${descriptor.path}`);
			}
			files.set(descriptor.path, bytes);
		}
		return files;
	}

	#treeFileCount(root) {
		const stat = lstatOrNull(root);
		if (stat === null) return 0;
		if (!stat.isDirectory() || stat.isSymbolicLink()) return 1;
		let count = 0;
		for (const name of readdirSync(root)) count += this.#treeFileCount(join(root, name));
		return count;
	}

	#rollbackRevert(journal, current, stage, purgeRoot) {
		const errors = [];
		for (const entry of [...journal].reverse()) {
			const live = join(purgeRoot, ...entry.rel.split("/"));
			const saved = join(stage, "old", ...entry.rel.split("/"));
			if (entry.newPublished) {
				try {
					const rollbackPath = join(stage, "rollback", ...entry.rel.split("/"));
					mkdirSync(dirname(rollbackPath), { recursive: true, mode: DIR_MODE });
					if (lstatOrNull(live) !== null) renameSync(live, rollbackPath);
					entry.newPublished = false;
				} catch (error) {
					errors.push(`could not withdraw restored ${entry.rel}: ${error.message}`);
					continue;
				}
			}
			if (!entry.old) continue;
			try {
				const savedStat = lstatOrNull(saved);
				if (entry.oldMoved && savedStat !== null) {
					mkdirSync(dirname(live), { recursive: true, mode: DIR_MODE });
					if (lstatOrNull(live) !== null) throw new Error(`live path is unexpectedly occupied: ${entry.rel}`);
					renameSync(saved, live);
					entry.oldMoved = false;
					continue;
				}
				if (entry.oldTrashed || (entry.oldMoved && savedStat === null)) {
					const original = current.get(entry.rel);
					if (!Buffer.isBuffer(original) || lstatOrNull(live) !== null) {
						throw new Error(`original contents are unavailable for ${entry.rel}`);
					}
					const restore = join(stage, "restore", ...entry.rel.split("/"));
					mkdirSync(dirname(restore), { recursive: true, mode: DIR_MODE });
					this.#writePrivate(restore, original);
					mkdirSync(dirname(live), { recursive: true, mode: DIR_MODE });
					renameSync(restore, live);
					continue;
				}
				if (entry.oldMoved) throw new Error(`saved original is unavailable for ${entry.rel}`);
			} catch (error) {
				errors.push(`could not restore ${entry.rel}: ${error.message}`);
			}
		}
		return errors;
	}

	#parseMarker(raw, id) {
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return null;
		}
		if (!isPlainObject(parsed) || parsed.schema !== PURGE_SNAPSHOT_SCHEMA || parsed.kind !== PURGE_SNAPSHOT_KIND || parsed.id !== id) return null;
		if (typeof parsed.createdAt !== "string" || !Number.isFinite(Date.parse(parsed.createdAt))) return null;
		if (parsed.reason !== undefined && (typeof parsed.reason !== "string" || parsed.reason.length > MAX_SNAPSHOT_REASON_CHARS)) return null;
		if (parsed.files === undefined) return { ...parsed, files: [] };
		if (!Array.isArray(parsed.files) || parsed.files.length > MAX_MARKER_FILES) return null;
		const seen = new Set();
		const files = [];
		for (const item of parsed.files) {
			if (!isPlainObject(item) || !isOwnedRelative(item.path) || seen.has(item.path)) return null;
			if (!Number.isSafeInteger(item.size) || item.size < 0 || typeof item.sha256 !== "string" || !HASH_PATTERN.test(item.sha256)) return null;
			seen.add(item.path);
			files.push({ path: item.path, size: item.size, sha256: item.sha256 });
		}
		return { schema: PURGE_SNAPSHOT_SCHEMA, kind: PURGE_SNAPSHOT_KIND, id, createdAt: parsed.createdAt, ...(parsed.reason === undefined ? {} : { reason: parsed.reason }), files };
	}

	#loadMarker(directory, id) {
		const markerPath = join(directory, PURGE_SNAPSHOT_MARKER);
		let stat;
		try {
			stat = lstatSync(markerPath);
		} catch {
			return null;
		}
		if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_MARKER_BYTES) return null;
		let raw;
		try {
			raw = readFileSync(markerPath, "utf8");
		} catch {
			return null;
		}
		const marker = this.#parseMarker(raw, id);
		return marker === null ? null : { marker, markerDigest: sha256(Buffer.from(raw, "utf8")) };
	}

	#treeBytes(root) {
		let total = 0;
		for (const name of readdirSync(root)) {
			const path = join(root, name);
			let stat;
			try {
				stat = lstatSync(path);
			} catch {
				continue;
			}
			if (stat.isSymbolicLink()) continue;
			if (stat.isDirectory()) total += this.#treeBytes(path);
			else if (stat.isFile()) total += stat.size;
		}
		return total;
	}

	#treeFingerprint(root) {
		let bytes = 0;
		const records = [];
		const walk = (directory, prefix) => {
			const names = readdirSync(directory).sort();
			for (const name of names) {
				const path = join(directory, name);
				const relative = prefix === "" ? name : `${prefix}/${name}`;
				let stat;
				try {
					stat = lstatSync(path);
				} catch {
					continue;
				}
				if (stat.isSymbolicLink()) continue;
				if (stat.isDirectory()) {
					walk(path, relative);
					continue;
				}
				if (!stat.isFile()) continue;
				const content = readFileSync(path);
				bytes += content.length;
				records.push(`${relative}\0${content.length}\0${sha256(content)}\n`);
			}
		};
		walk(root, "");
		return { bytes, digest: sha256(Buffer.from(records.join(""), "utf8")) };
	}

	#scanOwned(root) {
		let entries;
		try {
			entries = readdirSync(root, { withFileTypes: true });
		} catch (error) {
			fail("PURGE_STATE_UNREADABLE", `Cannot list purge snapshots at ${root}: ${error.message}`, { cause: error });
		}
		const owned = [];
		for (const entry of entries) {
			if (!isSnapshotId(entry.name)) continue;
			const directory = join(root, entry.name);
			let stat;
			try {
				stat = lstatSync(directory);
			} catch {
				continue;
			}
			if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
			const loaded = this.#loadMarker(directory, entry.name);
			if (loaded === null) continue;
			const fingerprint = this.#treeFingerprint(directory);
			owned.push({
				id: entry.name,
				createdAt: loaded.marker.createdAt,
				bytes: fingerprint.bytes,
				treeDigest: fingerprint.digest,
				markerDigest: loaded.markerDigest,
				directory,
			});
		}
		owned.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || (right.id < left.id ? -1 : right.id > left.id ? 1 : 0));
		return owned;
	}

	#publicEntry(entry) {
		return { id: entry.id, createdAt: entry.createdAt, bytes: entry.bytes };
	}

	async #moveToTrash(target, override) {
		const trash = typeof override === "function" ? override : this.#trash;
		try {
			if (trash) await trash(target);
			else
				await execFileAsync(this.#trashExecutable, [target], {
					encoding: "utf8",
					timeout: 30000,
					maxBuffer: 1024 * 1024,
				});
		} catch (error) {
			const detail = error?.stderr?.trim?.() || error?.message || String(error);
			const failure = new Error(`The OS trash helper could not move ${target} to the real trash: ${detail}`, { cause: error });
			failure.trashTargetGone = lstatOrNull(target) === null;
			throw failure;
		}
		if (lstatOrNull(target) !== null) {
			const failure = new Error(`The OS trash helper reported success but ${basename(target)} is still present at ${target}.`);
			failure.trashTargetGone = false;
			throw failure;
		}
	}

	#assertPlannedTarget(entry, expected) {
		const directory = join(expected.root, entry.id);
		const stat = lstatOrNull(directory);
		if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) {
			fail("PURGE_CONFIRMATION_MISMATCH", `Planned snapshot is no longer an owned directory: ${entry.id}`);
		}
		const loaded = this.#loadMarker(directory, entry.id);
		if (loaded === null) fail("PURGE_CONFIRMATION_MISMATCH", `Planned snapshot marker is no longer valid: ${entry.id}`);
		const fingerprint = this.#treeFingerprint(directory);
		if (
			loaded.marker.createdAt !== entry.createdAt ||
			loaded.markerDigest !== expected.markerDigest ||
			fingerprint.bytes !== entry.bytes ||
			fingerprint.digest !== expected.treeDigest
		) {
			fail("PURGE_CONFIRMATION_MISMATCH", `Planned snapshot changed before it could be moved: ${entry.id}`);
		}
	}

	#checkBackupsState() {
		const existing = this.#existingBackupsRoot();
		if (existing === null) return { exists: false, root: this.#canonicalRoot(), owned: [] };
		const root = this.#canonicalRoot();
		return { exists: true, root, owned: this.#scanOwned(root) };
	}

	createSnapshot(reason) {
		const normalizedReason = normalizeReason(reason);
		const files = [...this.#readOwnedState()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
		const createdAt = this.#timestamp();
		const root = this.#ensureBackupsRoot();
		let id;
		do {
			id = `${createdAt.replace(/[-:.]/g, "")}-${randomUUID().slice(0, 8)}`;
		} while (lstatOrNull(join(root, id)) !== null);
		const staging = join(root, `.pending-${process.pid}-${randomUUID()}`);
		const descriptors = files.map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) }));
		const marker = {
			schema: PURGE_SNAPSHOT_SCHEMA,
			kind: PURGE_SNAPSHOT_KIND,
			id,
			createdAt,
			reason: normalizedReason,
			files: descriptors,
		};
		try {
			mkdirSync(staging, { mode: DIR_MODE });
			mkdirSync(join(staging, STATE_DIR), { mode: DIR_MODE });
			for (const [path, bytes] of files) {
				const target = join(staging, STATE_DIR, ...path.split("/"));
				mkdirSync(dirname(target), { recursive: true, mode: DIR_MODE });
				this.#writePrivate(target, bytes);
			}
			this.#writePrivate(join(staging, PURGE_SNAPSHOT_MARKER), Buffer.from(`${JSON.stringify(marker, null, 2)}\n`, "utf8"));
			renameSync(staging, join(root, id));
		} catch (error) {
			try {
				removeGeneratedTree(staging);
			} catch {}
			if (error instanceof PurgeSnapshotError) throw error;
			fail("PURGE_SNAPSHOT_WRITE_FAILED", `Cannot create purge snapshot: ${error.message}`, { cause: error });
		}
		const directory = join(root, id);
		const bytes = this.#treeBytes(directory);
		return { id, createdAt, bytes };
	}

	usage() {
		const state = this.#checkBackupsState();
		const backups = state.owned.map((entry) => this.#publicEntry(entry));
		return {
			root: state.root,
			backups,
			totalBytes: backups.reduce((total, entry) => total + entry.bytes, 0),
		};
	}

	#buildPrunePlan(keepLatest) {
		const state = this.#checkBackupsState();
		const retained = state.owned.slice(0, keepLatest).map((entry) => ({
			...this.#publicEntry(entry),
			reason: "keep_latest",
		}));
		const remove = state.owned.slice(keepLatest).map((entry) => this.#publicEntry(entry));
		const totalBytes = state.owned.reduce((total, entry) => total + entry.bytes, 0);
		const bound = {
			schema: PURGE_SNAPSHOT_SCHEMA,
			kind: "pi-purge-prune-plan",
			root: state.root,
			keepLatest,
			retained: retained.map((entry, index) => ({ ...entry, markerDigest: state.owned[index].markerDigest, treeDigest: state.owned[index].treeDigest })),
			remove: remove.map((entry, index) => ({ ...entry, markerDigest: state.owned[keepLatest + index].markerDigest, treeDigest: state.owned[keepLatest + index].treeDigest })),
		};
		return {
			plan: {
			root: state.root,
			keepLatest,
			totalBytes,
			retained,
			remove,
			confirmation: sha256(Buffer.from(JSON.stringify(bound), "utf8")),
			},
			owned: state.owned,
		};
	}

	createPrunePlan(options = {}) {
		const keepLatest = normalizeKeepLatest(options?.keepLatest);
		return this.#buildPrunePlan(keepLatest).plan;
	}

	async applyPrune(options = {}) {
		const confirmation = options?.confirmation;
		if (typeof confirmation !== "string" || confirmation.trim() === "") {
			fail("PURGE_CONFIRMATION_REQUIRED", "Prune apply requires the exact confirmation token returned by its read-only plan.");
		}
		const keepLatest = normalizeKeepLatest(options?.keepLatest);
		const { plan, owned } = this.#buildPrunePlan(keepLatest);
		if (confirmation !== plan.confirmation) {
			fail("PURGE_CONFIRMATION_MISMATCH", "The owned snapshot set or retention policy changed after preview; create and confirm a new prune plan.");
		}
		const removed = [];
		const signal = options.signal;
		for (let index = 0; index < plan.remove.length; index += 1) {
			if (signal?.aborted) {
				return {
					status: "cancelled",
					removed,
					remaining: plan.remove.slice(index).map((entry) => entry.id),
				};
			}
			const entry = plan.remove[index];
			const target = join(plan.root, entry.id);
			const expected = { ...owned[keepLatest + index], root: plan.root };
			try {
				this.#assertPlannedTarget(entry, expected);
				await this.#moveToTrash(target, options.trash);
			} catch (error) {
				if (error?.trashTargetGone === true && lstatOrNull(target) === null) {
					removed.push(this.#publicEntry(entry));
					return {
						status: "failed",
						removed,
						remaining: plan.remove.slice(index + 1).map((item) => item.id),
						failed: {
							id: entry.id,
							code: "trash_failed",
							message: error instanceof Error ? error.message : String(error),
							moved: true,
						},
					};
				}
				return {
					status: "failed",
					removed,
					remaining: plan.remove.slice(index).map((item) => item.id),
					failed: {
						id: entry.id,
						code: error instanceof PurgeSnapshotError ? error.code : "trash_failed",
						message: error instanceof Error ? error.message : String(error),
					},
				};
			}
			removed.push(this.#publicEntry(entry));
		}
		return { status: "completed", removed, remaining: [] };
	}

	async revert(id, options = {}) {
		if (!isSnapshotId(id)) fail("PURGE_INVALID_SNAPSHOT_ID", "Snapshot id must start with a letter or digit, use only letters, digits, dot, underscore or dash, and be at most 64 characters.");
		const root = this.#canonicalRoot();
		const directory = join(root, id);
		const directoryStat = lstatOrNull(directory);
		if (directoryStat === null) fail("PURGE_SNAPSHOT_NOT_FOUND", `Owned purge snapshot not found: ${id}`);
		if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
			fail("PURGE_SNAPSHOT_INVALID", `Purge snapshot must be a real marked directory owned by this home: ${id}`);
		}
		const target = this.#loadSnapshotState(root, id);
		const current = this.#readOwnedState();
		const allPaths = new Set([...current.keys(), ...target.keys()]);
		const changed = [...allPaths]
			.filter((relative) => {
				const before = current.get(relative);
				const after = target.get(relative);
				return before === undefined || after === undefined || !before.equals(after);
			})
			.sort();
		if (changed.length === 0) {
			return { status: "unchanged", id, restored: [], removed: [], safetySnapshot: null };
		}
		const safety = this.createSnapshot(`pre_revert:${id}`);
		const stage = join(this.purgeRoot, `.purge-revert-${process.pid}-${randomUUID()}`);
		const rulesRoot = join(this.purgeRoot, "rules");
		const journal = [];
		let createdRulesDir = false;
		try {
			mkdirSync(stage, { mode: DIR_MODE });
			for (const relative of changed) {
				if (target.has(relative)) this.#stageFile(stage, "new", relative, target.get(relative));
				if (current.has(relative)) mkdirSync(dirname(join(stage, "old", ...relative.split("/"))), { recursive: true, mode: DIR_MODE });
			}
			if ([...target.keys()].some((relative) => relative.startsWith("rules/")) && lstatOrNull(rulesRoot) === null) {
				mkdirSync(rulesRoot, { mode: DIR_MODE });
				chmodSync(rulesRoot, DIR_MODE);
				createdRulesDir = true;
			}
			for (const relative of changed) {
				const entry = {
					rel: relative,
					old: current.has(relative),
					oldMoved: false,
					oldTrashed: false,
					newPublished: false,
				};
				journal.push(entry);
				const live = join(this.purgeRoot, ...relative.split("/"));
				if (entry.old) {
					const saved = join(stage, "old", ...relative.split("/"));
					renameSync(live, saved);
					entry.oldMoved = true;
				}
				if (target.has(relative)) {
					const staged = join(stage, "new", ...relative.split("/"));
					renameSync(staged, live);
					entry.newPublished = true;
				}
			}
			for (const entry of journal) {
				if (!entry.oldMoved) continue;
				const saved = join(stage, "old", ...entry.rel.split("/"));
				let moveError = null;
				try {
					await this.#moveToTrash(saved, options?.trash);
				} catch (error) {
					moveError = error;
				}
				if (lstatOrNull(saved) === null) {
					entry.oldMoved = false;
					entry.oldTrashed = true;
				}
				if (moveError !== null) throw moveError;
			}
		} catch (error) {
			const rollbackErrors = this.#rollbackRevert(journal, current, stage, this.purgeRoot);
			if (rollbackErrors.length === 0 && this.#treeFileCount(join(stage, "old")) === 0) {
				try {
					removeGeneratedTree(stage);
				} catch {}
				if (createdRulesDir) {
					try {
						rmdirSync(rulesRoot);
					} catch (cleanupError) {
						if (cleanupError.code !== "ENOENT" && cleanupError.code !== "ENOTEMPTY") rollbackErrors.push(`could not remove newly created rules directory: ${cleanupError.message}`);
					}
				}
			}
			if (rollbackErrors.length > 0) {
				fail(
					"PURGE_REVERT_ROLLBACK_FAILED",
					`Revert failed (${error.message}) and rollback was incomplete: ${rollbackErrors.join("; ")}. Recovery snapshot ${safety.id} is intact and staged state remains at ${stage}.`,
					{ cause: error },
				);
			}
			fail("PURGE_REVERT_FAILED", `Revert could not complete; the preceding usable state was restored. ${error.message}`, { cause: error });
		}
		try {
			removeGeneratedTree(stage);
		} catch {}
		return {
			status: "reverted",
			id,
			restored: changed.filter((relative) => target.has(relative)),
			removed: changed.filter((relative) => !target.has(relative)),
			safetySnapshot: safety.id,
		};
	}
}
