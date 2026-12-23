import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const BACKUP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_MARKER_BYTES = 4096;
const DEFAULT_TRASH = fileURLToPath(new URL("../bin/trash", import.meta.url));

export const COMMUNITY_BACKUP_MARKER = ".pia-community-backup.json";
export const DEFAULT_KEEP_LATEST = 5;

export class PurgeError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "PurgeError";
		this.code = code;
	}
}

function publicEntry(entry) {
	return { id: entry.id, createdAt: entry.createdAt, bytes: entry.bytes };
}

function normalizedRoot(backupRoot) {
	if (typeof backupRoot !== "string" || backupRoot.trim() === "") {
		throw new PurgeError("missing_backup_root", "PIA_COMMUNITY_BACKUP_DIR must name an owned community backup directory.");
	}
	const root = resolve(backupRoot);
	let stats;
	try {
		stats = lstatSync(root);
	} catch {
		throw new PurgeError("missing_backup_root", `The configured community backup directory does not exist: ${root}`);
	}
	if (!stats.isDirectory() || stats.isSymbolicLink()) {
		throw new PurgeError("invalid_backup_root", "The configured community backup path must be a real directory, not a file or symbolic link.");
	}
	try {
		return realpathSync(root);
	} catch {
		throw new PurgeError("invalid_backup_root", "The configured community backup directory could not be resolved as a real directory.");
	}
}

function normalizeKeepLatest(keepLatest) {
	if (keepLatest === undefined) return DEFAULT_KEEP_LATEST;
	if (!Number.isInteger(keepLatest) || keepLatest < 0 || keepLatest > 100) {
		throw new PurgeError("invalid_policy", "keepLatest must be an integer from 0 through 100.");
	}
	return keepLatest;
}

function treeBytes(directory) {
	let total = 0;
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		let stats;
		try {
			stats = lstatSync(path);
		} catch {
			continue;
		}
		if (stats.isSymbolicLink()) continue;
		if (stats.isDirectory()) total += treeBytes(path);
		else if (stats.isFile()) total += stats.size;
	}
	return total;
}

function readMarker(directory, id) {
	const markerPath = join(directory, COMMUNITY_BACKUP_MARKER);
	let stats;
	try {
		stats = lstatSync(markerPath);
	} catch {
		return null;
	}
	if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_MARKER_BYTES) return null;
	let marker;
	try {
		marker = JSON.parse(readFileSync(markerPath, "utf8"));
	} catch {
		return null;
	}
	if (!marker || typeof marker !== "object" || marker.schema !== 1 || marker.id !== id) return null;
	if (typeof marker.createdAt !== "string" || !Number.isFinite(Date.parse(marker.createdAt))) return null;
	return { schema: 1, id, createdAt: marker.createdAt };
}

function scanOwnedBackups(backupRoot) {
	const root = normalizedRoot(backupRoot);
	const owned = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.isSymbolicLink() || !BACKUP_ID.test(entry.name)) continue;
		const directory = join(root, entry.name);
		let stats;
		try {
			stats = lstatSync(directory);
		} catch {
			continue;
		}
		if (!stats.isDirectory() || stats.isSymbolicLink()) continue;
		const marker = readMarker(directory, entry.name);
		if (!marker) continue;
		owned.push({ ...marker, bytes: treeBytes(directory), directory });
	}
	owned.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id));
	return { root, owned };
}

function planFromScan(scan, keepLatest) {
	const retained = scan.owned.slice(0, keepLatest).map((entry) => ({ ...publicEntry(entry), reason: "keep_latest" }));
	const remove = scan.owned.slice(keepLatest).map(publicEntry);
	const confirmation = createHash("sha256")
		.update(JSON.stringify({ schema: 1, root: scan.root, keepLatest, remove }))
		.digest("hex");
	return {
		root: scan.root,
		keepLatest,
		totalBytes: scan.owned.reduce((total, entry) => total + entry.bytes, 0),
		retained,
		remove,
		confirmation,
	};
}

export function inspectCommunityBackups({ backupRoot } = {}) {
	const scan = scanOwnedBackups(backupRoot);
	const backups = scan.owned.map(publicEntry);
	return { root: scan.root, backups, totalBytes: backups.reduce((total, entry) => total + entry.bytes, 0) };
}

export function createCommunityPrunePlan({ backupRoot, keepLatest } = {}) {
	const limit = normalizeKeepLatest(keepLatest);
	return planFromScan(scanOwnedBackups(backupRoot), limit);
}

async function moveToRepositoryTrash(path) {
	await execFileAsync(DEFAULT_TRASH, [path], { encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 });
}

export async function applyCommunityPrune({ backupRoot, keepLatest, confirmation, signal, trash = moveToRepositoryTrash } = {}) {
	if (typeof confirmation !== "string" || confirmation.trim() === "") {
		throw new PurgeError("confirmation_required", "Inspect and confirm a prune plan before applying it.");
	}
	const limit = normalizeKeepLatest(keepLatest);
	const scan = scanOwnedBackups(backupRoot);
	const plan = planFromScan(scan, limit);
	if (confirmation !== plan.confirmation) {
		throw new PurgeError("confirmation_mismatch", "The owned backup set changed after preview; create and confirm a new plan.");
	}
	const removed = [];
	for (let index = 0; index < plan.remove.length; index += 1) {
		if (signal?.aborted) {
			return { status: "cancelled", removed, remaining: plan.remove.slice(index).map((entry) => entry.id) };
		}
		const entry = plan.remove[index];
		try {
			await trash(join(plan.root, entry.id));
		} catch (error) {
			return {
				status: "failed",
				removed,
				remaining: plan.remove.slice(index).map((item) => item.id),
				failed: {
					id: entry.id,
					code: "trash_failed",
					message: error instanceof Error ? error.message : String(error),
				},
			};
		}
		removed.push(entry);
	}
	return { status: "completed", removed, remaining: [] };
}
