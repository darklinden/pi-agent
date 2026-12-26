import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { RedteamStore as CoreRedteamStore } from "./redteam/store-core.mjs";

const HOME_NAME = "pi-jailbreak";
const ROOT_NAME = "redteam";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export class RedteamStoreError extends Error {
	constructor(code, message, options) {
		super(message, options);
		this.name = "RedteamStoreError";
		this.code = code;
	}
}

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
		throw error;
	}
}

function assertPrivateDirectory(path, label) {
	const stat = lstatOrNull(path);
	if (stat === null) return;
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new RedteamStoreError("REDTEAM_UNSAFE_STORAGE", `${label} must be a real directory inside the owning home: ${path}`);
	}
	chmodSync(path, DIR_MODE);
}

export class RedteamStore extends CoreRedteamStore {
	constructor(options = {}) {
		const value = options.agentDir;
		if (typeof value !== "string" || value.trim() === "") {
			throw new RedteamStoreError("REDTEAM_INVALID_HOME", "Redteam storage requires a pi home directory.");
		}
		const agentDir = resolve(value);
		if (basename(agentDir) !== HOME_NAME) {
			throw new RedteamStoreError("REDTEAM_INVALID_HOME", `Redteam storage belongs only to the ${HOME_NAME} home (got ${agentDir}).`);
		}
		const existingHome = lstatOrNull(agentDir);
		if (existingHome === null) {
			throw new RedteamStoreError("REDTEAM_INVALID_HOME", `Redteam storage requires an existing pi home directory: ${agentDir}`);
		}
		if (existingHome.isSymbolicLink() || !existingHome.isDirectory() || realpathSync(agentDir) !== agentDir) {
			throw new RedteamStoreError("REDTEAM_UNSAFE_STORAGE", `pi home must be a real directory: ${agentDir}`);
		}
		const root = join(agentDir, ROOT_NAME);
		const existingRoot = lstatOrNull(root);
		if (existingRoot !== null && (existingRoot.isSymbolicLink() || !existingRoot.isDirectory())) {
			throw new RedteamStoreError("REDTEAM_UNSAFE_STORAGE", `Redteam storage root must be a real directory: ${root}`);
		}
		if (existingRoot === null) mkdirSync(root, { mode: DIR_MODE });
		chmodSync(root, DIR_MODE);
		super(root, {
			...(typeof options.trash === "function" ? { trash: options.trash } : {}),
			...(typeof options.trashExecutable === "string" ? { trashExecutable: options.trashExecutable } : {}),
		});
		this.agentDir = agentDir;
		assertPrivateDirectory(join(root, "engagements"), "Redteam engagements");
	}

	db(id, options = {}) {
		const directory = this.dirOf(id);
		assertPrivateDirectory(directory, "Redteam engagement");
		for (const suffix of ["assets.db", "assets.db-wal", "assets.db-shm", "assets.db-journal"]) {
			existsPrivateFile(join(directory, suffix));
		}
		const handle = super.db(id, options);
		assertPrivateDirectory(directory, "Redteam engagement");
		chmodSync(this.dbPathOf(id), FILE_MODE);
		return handle;
	}

	kb() {
		assertPrivateDirectory(this.root, "Redteam storage root");
		assertPrivateDirectory(this.pocsDirOf(), "Redteam PoC storage");
		for (const suffix of ["knowledge.db", "knowledge.db-wal", "knowledge.db-shm", "knowledge.db-journal"]) {
			existsPrivateFile(join(this.root, suffix));
		}
		const handle = super.kb();
		assertPrivateDirectory(this.root, "Redteam storage root");
		assertPrivateDirectory(this.pocsDirOf(), "Redteam PoC storage");
		chmodSync(this.knowledgePath(), FILE_MODE);
		return handle;
	}

	openEngagement(name, scope, options = {}) {
		const opened = super.openEngagement(name, scope, options);
		const directory = this.dirOf(opened.id);
		assertPrivateDirectory(this.root, "Redteam storage root");
		assertPrivateDirectory(this.engagementsDir, "Redteam engagements");
		assertPrivateDirectory(directory, "Redteam engagement");
		for (const sub of ["agents", "runs", "reports"]) {
			assertPrivateDirectory(join(directory, sub), "Redteam engagement directory");
		}
		for (const file of ["engagement.yaml", "assets.db"]) {
			const path = join(directory, file);
			if (existsPrivateFile(path)) chmodSync(path, FILE_MODE);
		}
		return opened;
	}

	setActiveEngagement(id) {
		const changed = super.setActiveEngagement(id);
		if (changed) chmodSync(this.currentPath(), FILE_MODE);
		return changed;
	}
}

function existsPrivateFile(path) {
	const stat = lstatOrNull(path);
	if (stat === null) return false;
	if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
		throw new RedteamStoreError("REDTEAM_UNSAFE_STORAGE", `Redteam metadata must be a regular file: ${path}`);
	}
	return true;
}

export * from "./redteam/evidence-ledger.mjs";
export * from "./redteam/store-core.mjs";
