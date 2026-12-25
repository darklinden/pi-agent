import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";

export const HOME_DIRNAME = "pi-blender";
export const STATE_DIRNAME = "blender";
export const HOME_LAYOUT_DIRS = ["logs", "state", "jobs", "sessions", "queue", "cache", "vision", "txn", "snapshots", "runtime"];
export const ENDPOINT_SCHEMA_VERSION = 1;
export const ENDPOINT_TTL_MS = 20_000;
export const ENDPOINT_MAX_BYTES = 4096;
const SAFE_HOST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ENDPOINT_FILE = /^host-[0-9a-f]{16}\.json$/;
const ENDPOINT_KEYS = new Set(["schemaVersion", "hostId", "profile", "pid", "port", "address", "startedAt", "heartbeatAt", "gatewayId"]);

export class BlenderHomeError extends Error {
	constructor(code, message, details = {}) {
		super(message);
		this.name = "BlenderHomeError";
		this.code = code;
		this.details = details;
	}
}

export function resolveBlenderPaths(agentDir) {
	if (typeof agentDir !== "string" || agentDir.trim() === "") {
		throw new BlenderHomeError("invalid_home", "pi-blender requires a pi home directory");
	}
	const home = resolve(agentDir);
	if (basename(home) !== HOME_DIRNAME) {
		throw new BlenderHomeError("invalid_home", `Blender state is owned only by the ${HOME_DIRNAME} home (got ${home})`);
	}
	const stateDir = join(home, STATE_DIRNAME);
	const dirs = Object.fromEntries(HOME_LAYOUT_DIRS.map((name) => [name, join(stateDir, name)]));
	const hostId = `host-${createHash("sha256").update(`pi-blender|${stateDir}`, "utf8").digest("hex").slice(0, 16)}`;
	const endpointFile = `host-${createHash("sha256").update(hostId, "utf8").digest("hex").slice(0, 16)}.json`;
	return {
		home,
		homeName: HOME_DIRNAME,
		stateDir,
		dirs,
		runtimeDir: dirs.runtime,
		configFile: join(stateDir, "dsh-blender.config.json"),
		lockFile: join(stateDir, ".pi-blender.lock"),
		migrationMarker: join(stateDir, ".pi-blender-migration.json"),
		endpointFile: join(dirs.runtime, endpointFile),
		hostId,
	};
}

function ensurePrivateDirectory(path) {
	const existing = (() => {
		try {
			return lstatSync(path);
		} catch (error) {
			if (error.code === "ENOENT") return null;
			throw error;
		}
	})();
	if (existing === null) {
		mkdirSync(path, { recursive: true, mode: 0o700 });
	} else if (existing.isSymbolicLink() || !existing.isDirectory()) {
		throw new BlenderHomeError("invalid_home", `${path} must be a real directory`);
	}
	chmodSync(path, 0o700);
}

export function ensureBlenderHomeLayout(paths) {
	ensurePrivateDirectory(paths.home);
	ensurePrivateDirectory(paths.stateDir);
	for (const directory of Object.values(paths.dirs)) ensurePrivateDirectory(directory);
	return paths;
}

export function processAlive(pid) {
	const value = Number(pid);
	if (!Number.isInteger(value) || value <= 0) return false;
	try {
		process.kill(value, 0);
		return true;
	} catch (error) {
		return error?.code === "EPERM";
	}
}

function readLock(path) {
	let stat;
	try {
		stat = lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		return null;
	}
	if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
	try {
		const raw = readFileSync(join(path, "owner.json"), "utf8");
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		if (parsed.version !== 1 || typeof parsed.token !== "string" || parsed.token === "") return null;
		if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
		return parsed;
	} catch {
		return null;
	}
}

function discardLockDirectory(directory) {
	try {
		unlinkSync(join(directory, "owner.json"));
	} catch {}
	try {
		rmdirSync(directory);
	} catch {}
}

export function acquireHomeLock(paths, options = {}) {
	const now = options.now ?? Date.now;
	const pid = options.pid ?? process.pid;
	const hostId = options.hostId ?? paths.hostId;
	const token = options.token ?? randomUUID();
	ensurePrivateDirectory(paths.stateDir);
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const record = { version: 1, hostId, pid, startedAt: now(), token };
		const candidate = `${paths.lockFile}.tmp-${pid}-${randomUUID()}`;
		try {
			mkdirSync(candidate, { mode: 0o700 });
			writeFileSync(join(candidate, "owner.json"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
			renameSync(candidate, paths.lockFile);
		} catch {
			if (existsSync(candidate)) discardLockDirectory(candidate);
			const existing = readLock(paths.lockFile);
			if (existing === null) {
				throw new BlenderHomeError("home_lock_invalid", `Blender home lock is unreadable or invalid: ${paths.lockFile}`);
			}
			if (existing === undefined) continue;
			if (processAlive(existing.pid)) {
				throw new BlenderHomeError("home_in_use", `the pi-blender home is already owned by pid ${existing.pid} (${paths.lockFile})`, { holder: existing });
			}
			const quarantine = `${paths.lockFile}.stale-${createHash("sha256").update(existing.token, "utf8").digest("hex").slice(0, 16)}`;
			try {
				renameSync(paths.lockFile, quarantine);
			} catch (quarantineError) {
				if (["ENOENT", "ENOTEMPTY", "EEXIST", "EISDIR", "ENOTDIR"].includes(quarantineError.code)) continue;
				throw new BlenderHomeError("home_lock_failed", `cannot quarantine stale Blender home lock: ${quarantineError.message}`);
			}
			continue;
		}
		let released = false;
		return {
			...record,
			release() {
				if (released) return;
				released = true;
				const current = readLock(paths.lockFile);
				if (current && current.token === token) {
					const releasedDirectory = `${paths.lockFile}.released-${randomUUID()}`;
					try {
						renameSync(paths.lockFile, releasedDirectory);
					} catch (error) {
						if (error.code === "ENOENT") return;
						throw error;
					}
					discardLockDirectory(releasedDirectory);
				}
			},
		};
	}
	throw new BlenderHomeError("home_lock_failed", `cannot acquire Blender home lock after contention or stale-lock reclamation: ${paths.lockFile}`);
}

function writeAtomic(path, text) {
	const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
	try {
		writeFileSync(temporary, text, { mode: 0o600 });
		renameSync(temporary, path);
	} catch (error) {
		try {
			unlinkSync(temporary);
		} catch {}
		throw error;
	}
}

export function ensureBlenderHomeMigration(paths, options = {}) {
	let stat;
	try {
		stat = lstatSync(paths.migrationMarker);
	} catch (error) {
		if (error.code !== "ENOENT") throw new BlenderHomeError("migration_failed", `cannot inspect Blender home migration marker: ${error.message}`);
	}
	if (stat) {
		if (!stat.isFile() || stat.isSymbolicLink()) throw new BlenderHomeError("migration_invalid", `Blender home migration marker must be a regular file: ${paths.migrationMarker}`);
		let record;
		try {
			record = JSON.parse(readFileSync(paths.migrationMarker, "utf8"));
		} catch (error) {
			throw new BlenderHomeError("migration_invalid", `Blender home migration marker is unreadable or invalid: ${error.message}`);
		}
		const valid = record && typeof record === "object" && !Array.isArray(record) && record.version === 1 && record.homeId === paths.hostId && record.layoutVersion === 1 && typeof record.initializedAt === "number" && Array.isArray(record.directories) && record.directories.length === HOME_LAYOUT_DIRS.length && record.directories.every((name, index) => name === HOME_LAYOUT_DIRS[index]);
		if (!valid) throw new BlenderHomeError("migration_invalid", `Blender home migration marker is not valid for ${paths.hostId}: ${paths.migrationMarker}`);
		return { status: "existing", record };
	}
	const record = {
		version: 1,
		homeId: paths.hostId,
		layoutVersion: 1,
		initializedAt: (options.now ?? Date.now)(),
		directories: [...HOME_LAYOUT_DIRS],
	};
	try {
		writeAtomic(paths.migrationMarker, `${JSON.stringify(record)}\n`);
	} catch (error) {
		throw new BlenderHomeError("migration_failed", `cannot write Blender home migration marker: ${error.message}`);
	}
	return { status: "initialized", record };
}

export function writeEndpointRecord(paths, record) {
	ensurePrivateDirectory(paths.runtimeDir);
	writeAtomic(paths.endpointFile, `${JSON.stringify(record)}\n`);
}

export function removeEndpointRecord(paths, gatewayId) {
	try {
		const current = JSON.parse(readFileSync(paths.endpointFile, "utf8"));
		if (current?.gatewayId !== gatewayId) return false;
		unlinkSync(paths.endpointFile);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		return false;
	}
}

function isPositiveInteger(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function validateEndpointRecord(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	for (const key of Object.keys(value)) if (!ENDPOINT_KEYS.has(key)) return null;
	if (value.schemaVersion !== ENDPOINT_SCHEMA_VERSION) return null;
	if (typeof value.hostId !== "string" || !SAFE_HOST_ID.test(value.hostId) || value.hostId.includes("..")) return null;
	if (!value.profile || typeof value.profile !== "object" || Array.isArray(value.profile)) return null;
	if (Object.keys(value.profile).length !== 1 || typeof value.profile.label !== "string") return null;
	const label = value.profile.label.trim();
	if (!label || label.length > 128) return null;
	if (!isPositiveInteger(value.pid) || !isPositiveInteger(value.port) || value.port > 65535) return null;
	if (value.address !== "127.0.0.1") return null;
	if (!isPositiveInteger(value.startedAt) || !isPositiveInteger(value.heartbeatAt)) return null;
	if (value.gatewayId !== undefined && (typeof value.gatewayId !== "string" || value.gatewayId.length === 0 || value.gatewayId.length > 128)) return null;
	return { ...value, profile: { label } };
}

export function discoverBlenderGateways(paths, options = {}) {
	const now = options.now ?? Date.now();
	const ttlMs = options.ttlMs ?? ENDPOINT_TTL_MS;
	const runtimeDir = typeof paths === "string" ? paths : paths.runtimeDir;
	let names;
	try {
		names = readdirSync(runtimeDir);
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const records = [];
	for (const name of names.filter((entry) => ENDPOINT_FILE.test(entry)).sort()) {
		const file = join(runtimeDir, name);
		try {
			const stat = lstatSync(file);
			if (!stat.isFile() || stat.size > ENDPOINT_MAX_BYTES) continue;
			const record = validateEndpointRecord(JSON.parse(readFileSync(file, "utf8")));
			if (!record) continue;
			if (now - record.heartbeatAt > ttlMs || record.heartbeatAt - now > ttlMs) continue;
			if (!processAlive(record.pid)) continue;
			records.push(record);
		} catch {}
	}
	return records.sort((left, right) => left.startedAt - right.startedAt || left.hostId.localeCompare(right.hostId));
}
