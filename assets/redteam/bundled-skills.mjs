import { chmodSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { movePathToTrashSync } from "./trash.mjs";

const manifestUrl = new URL("./skills-manifest.json", import.meta.url);
const assetsDir = fileURLToPath(new URL("./", import.meta.url));
const bundledSkillsDir = fileURLToPath(new URL("./skills/", import.meta.url));
const NOTICE_FILES = Object.freeze(["LICENSE", "UPSTREAM-LICENSE", "DISCLOSURE", "NOTICE.md"]);
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function syncError(code, message) {
	const error = new Error(message);
	error.code = code;
	return error;
}

function inspectExisting(path, label, directory) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (stat === undefined) return undefined;
	if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile()) || (!directory && stat.nlink !== 1)) {
		throw syncError("REDTEAM_SKILL_SYNC_UNSAFE", `${label} must be a private ${directory ? "directory" : "regular file"}: ${path}`);
	}
	return stat;
}

function ensureDirectory(path, label) {
	const existing = inspectExisting(path, label, true);
	if (existing === undefined) mkdirSync(path, { mode: DIR_MODE });
	chmodSync(path, DIR_MODE);
}

export const REDTEAM_SKILL_MANIFEST = Object.freeze(JSON.parse(readFileSync(manifestUrl, "utf8")));
export const REDTEAM_BUNDLED_SKILL_NAMES = Object.freeze(
	REDTEAM_SKILL_MANIFEST.skills.map((entry) => entry.name),
);
export const REDTEAM_BUNDLED_SKILL_FILES = Object.freeze(
	Object.fromEntries(REDTEAM_SKILL_MANIFEST.skills.map((entry) => [entry.name, entry.file])),
);

export function syncBundledRedteamSkills(options = {}) {
	if (typeof options.agentDir !== "string" || options.agentDir.trim() === "") {
		throw syncError("REDTEAM_SKILL_SYNC_UNSAFE", "agentDir is required to sync bundled redteam skills");
	}
	const agentDir = resolve(options.agentDir);
	if (basename(agentDir) !== "pi-jailbreak") {
		throw syncError("REDTEAM_SKILL_SYNC_UNSAFE", `redteam skill sync only targets a pi-jailbreak home: ${agentDir}`);
	}
	const homeStat = lstatSync(agentDir, { throwIfNoEntry: false });
	if (homeStat === undefined || homeStat.isSymbolicLink() || !homeStat.isDirectory()) {
		throw syncError("REDTEAM_SKILL_SYNC_UNSAFE", `pi-jailbreak home must be a real directory: ${agentDir}`);
	}
	if (REDTEAM_SKILL_MANIFEST.total !== REDTEAM_SKILL_MANIFEST.skills.length || REDTEAM_SKILL_MANIFEST.total !== 23) {
		throw syncError("REDTEAM_SKILL_MANIFEST_INVALID", "bundled redteam skill manifest must contain exactly 23 entries");
	}
	const planned = REDTEAM_SKILL_MANIFEST.skills.map((entry) => ({
		name: entry.name,
		dest: join(agentDir, "redteam", "skills", entry.file),
		bytes: readFileSync(join(bundledSkillsDir, entry.file)),
	}));
	const notices = NOTICE_FILES.map((name) => ({
		name,
		dest: join(agentDir, "redteam", name),
		bytes: readFileSync(join(assetsDir, name)),
	}));
	ensureDirectory(join(agentDir, "redteam"), "redteam root");
	ensureDirectory(join(agentDir, "redteam", "skills"), "redteam skill root");
	const existing = new Map();
	for (const entry of [...planned, ...notices]) {
		existing.set(entry.dest, inspectExisting(entry.dest, `redteam asset ${entry.name}`, false));
	}
	const written = [];
	const unchanged = [];
	const attribution = [];
	const attributionWritten = [];
	const discard = (temporary) => movePathToTrashSync(temporary, {});
	for (const entry of planned) {
		const stat = existing.get(entry.dest);
		if (stat !== undefined && (stat.mode & 0o777) === FILE_MODE && readFileSync(entry.dest).equals(entry.bytes)) {
			unchanged.push(entry.name);
			continue;
		}
		atomicWriteFileSync(entry.dest, entry.bytes, discard);
		chmodSync(entry.dest, FILE_MODE);
		written.push(entry.name);
	}
	for (const entry of notices) {
		attribution.push(entry.dest);
		const stat = existing.get(entry.dest);
		if (stat !== undefined && (stat.mode & 0o777) === FILE_MODE && readFileSync(entry.dest).equals(entry.bytes)) continue;
		atomicWriteFileSync(entry.dest, entry.bytes, discard);
		chmodSync(entry.dest, FILE_MODE);
		attributionWritten.push(entry.name);
	}
	return {
		root: join(agentDir, "redteam", "skills"),
		total: REDTEAM_SKILL_MANIFEST.total,
		written,
		unchanged,
		attribution,
		attributionWritten,
	};
}
