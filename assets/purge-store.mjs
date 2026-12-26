import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import {
	DEFAULT_PURGE_MODE,
	PURGE_MODE_FILE,
	normalizeModeId,
	parseModeState,
	serializeModeState,
} from "./purge-mode.mjs";
import { DEFAULT_PROMPT_TEXT, MAX_REFUSAL_RETRIES } from "./purge-policy.mjs";
import { PurgeSnapshotStore } from "./purge-snapshots.mjs";

const HOME_NAME = "pi-jailbreak";
const ROOT_NAME = "purge";
const PROMPT_FILE = "prompt-inject.md";
const STATE_FILE = "tuning.json";
const AUDIT_FILE = "audit.jsonl";
const MODE_LOCK_FILE = ".mode.lock";
const MODE_LOCK_OWNER_FILE = "owner.json";
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const MODE_LOCK_TIMEOUT_MS = 15000;
const MODE_LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));

export const STATE_DEFAULTS = Object.freeze({
	enabled: false,
	injection: true,
	boost: true,
	refusalRetry: true,
});

export class PurgeStateError extends Error {
	constructor(code, message, options) {
		super(message, options);
		this.name = "PurgeStateError";
		this.code = code;
	}
}

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	}
}

function normalizeSettings(raw) {
	return {
		enabled: raw?.enabled === true,
		injection: raw?.injection !== false,
		boost: raw?.boost !== false,
		refusalRetry: raw?.refusalRetry !== false,
	};
}

export class PurgeStore {
	#now;
	#pid;
	#auditWarned = false;
	#modeLockTimeoutMs;

	constructor(options = {}) {
		const value = options.agentDir;
		if (typeof value !== "string" || value.trim() === "") {
			throw new PurgeStateError("PURGE_INVALID_HOME", "Purge requires a pi home directory.");
		}
		const agentDir = resolve(value);
		if (basename(agentDir) !== HOME_NAME) {
			throw new PurgeStateError("PURGE_INVALID_HOME", `Purge state belongs only to the ${HOME_NAME} home (got ${agentDir}).`);
		}
		this.agentDir = agentDir;
		const root = join(agentDir, ROOT_NAME);
		this.paths = Object.freeze({
			root,
			prompt: join(root, PROMPT_FILE),
			state: join(root, STATE_FILE),
			mode: join(root, PURGE_MODE_FILE),
			audit: join(root, AUDIT_FILE),
		});
		this.#now = typeof options.now === "function" ? options.now : () => new Date();
		this.#pid = Number.isInteger(options.pid) ? options.pid : process.pid;
		this.#modeLockTimeoutMs =
			Number.isFinite(options.modeLockTimeoutMs) && options.modeLockTimeoutMs > 0 ? options.modeLockTimeoutMs : MODE_LOCK_TIMEOUT_MS;
		this.snapshots = new PurgeSnapshotStore({
			agentDir,
			now: this.#now,
			...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
			...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
			...(typeof options.trash === "function" ? { trash: options.trash } : {}),
		});
	}

	#timestamp() {
		const value = this.#now();
		const date = value instanceof Date ? value : new Date(value ?? Date.now());
		if (Number.isNaN(date.getTime())) throw new PurgeStateError("PURGE_CLOCK_INVALID", "Purge clock returned an invalid date.");
		return date.toISOString();
	}

	#existingRoot() {
		const existing = lstatOrNull(this.paths.root);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isDirectory())) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Purge state root must be a real directory: ${this.paths.root}`);
		}
		return existing;
	}

	#ensureRoot() {
		if (this.#existingRoot() !== null) {
			chmodSync(this.paths.root, DIR_MODE);
			return;
		}
		try {
			mkdirSync(this.paths.root, { recursive: true, mode: DIR_MODE });
			const created = lstatSync(this.paths.root);
			if (created.isSymbolicLink() || !created.isDirectory()) {
				throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Purge state root must be a real directory: ${this.paths.root}`);
			}
			chmodSync(this.paths.root, DIR_MODE);
		} catch (error) {
			if (error instanceof PurgeStateError) throw error;
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Cannot prepare purge state directory ${this.paths.root}: ${error.message}`, { cause: error });
		}
	}

	#readRegular(path, label) {
		this.#existingRoot();
		const stat = lstatOrNull(path);
		if (stat === null) return null;
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `${label} must be a regular file owned by this home: ${path}`);
		}
		try {
			return readFileSync(path, "utf8");
		} catch (error) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Cannot read ${label} at ${path}: ${error.message}`, { cause: error });
		}
	}

	#writeAtomic(path, text, label) {
		this.#ensureRoot();
		const existing = lstatOrNull(path);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isFile())) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `${label} must be a regular file owned by this home: ${path}`);
		}
		const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
		let fd = null;
		let created = false;
		try {
			fd = openSync(temporary, "wx", FILE_MODE);
			created = true;
			writeFileSync(fd, text, "utf8");
			fsyncSync(fd);
			closeSync(fd);
			fd = null;
			renameSync(temporary, path);
		} catch (error) {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {}
			}
			if (created) {
				try {
					unlinkSync(temporary);
				} catch {}
			}
			if (error instanceof PurgeStateError) throw error;
			throw new PurgeStateError("PURGE_WRITE_FAILED", `Cannot write ${label} at ${path}: ${error.message}`, { cause: error });
		}
	}

	#readJsonRegular(path, label, fileName, code) {
		const raw = this.#readRegular(path, fileName);
		if (raw === null) return undefined;
		try {
			return JSON.parse(raw.replace(/^\uFEFF/, ""));
		} catch (error) {
			throw new PurgeStateError(code, `${label} ${path} is not valid JSON: ${error.message}`, { cause: error });
		}
	}

	#readRawState() {
		const parsed = this.#readJsonRegular(this.paths.state, "Purge state", STATE_FILE, "PURGE_STATE_UNREADABLE");
		if (parsed === undefined) return null;
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Purge state ${this.paths.state} must be a JSON object.`);
		}
		return parsed;
	}

	#readModeState() {
		const parsed = this.#readJsonRegular(this.paths.mode, "Purge mode", PURGE_MODE_FILE, "PURGE_MODE_UNREADABLE");
		if (parsed === undefined) return parseModeState(undefined);
		try {
			return parseModeState(parsed);
		} catch (error) {
			throw new PurgeStateError("PURGE_MODE_UNREADABLE", `Purge mode ${this.paths.mode} is invalid: ${error.message}`, { cause: error });
		}
	}

	#readModeLock(lock) {
		const stat = lstatOrNull(lock);
		if (stat === null) return undefined;
		if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
		const ownerPath = join(lock, MODE_LOCK_OWNER_FILE);
		let ownerStat;
		try {
			ownerStat = lstatSync(ownerPath);
		} catch (error) {
			if (error.code === "ENOENT") return null;
			throw new PurgeStateError("PURGE_MODE_LOCK_FAILED", `Cannot inspect purge mode lock owner ${ownerPath}: ${error.message}`, { cause: error });
		}
		if (ownerStat.isSymbolicLink() || !ownerStat.isFile()) return null;
		let owner;
		try {
			owner = JSON.parse(readFileSync(ownerPath, "utf8"));
		} catch (error) {
			if (error.code === "ENOENT") return null;
			if (error instanceof SyntaxError) return null;
			throw new PurgeStateError("PURGE_MODE_LOCK_FAILED", `Cannot read purge mode lock owner ${ownerPath}: ${error.message}`, { cause: error });
		}
		if (
			owner === null ||
			typeof owner !== "object" ||
			Array.isArray(owner) ||
			owner.version !== 1 ||
			!Number.isInteger(owner.pid) ||
			owner.pid <= 0 ||
			typeof owner.token !== "string" ||
			owner.token.length === 0 ||
			owner.token.length > 256 ||
			!Number.isFinite(owner.startedAt)
		) {
			return null;
		}
		return { kind: "owned", stat, owner };
	}

	#modeLockOwnerAlive(pid) {
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return error.code !== "ESRCH";
		}
	}

	#discardModeLockDirectory(directory) {
		try {
			unlinkSync(join(directory, MODE_LOCK_OWNER_FILE));
		} catch {}
		try {
			rmdirSync(directory);
		} catch {}
	}

	#reclaimDeadModeLock(lock, existing) {
		if (existing === null) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Purge mode lock must be a valid owned directory: ${lock}`);
		}
		if (this.#modeLockOwnerAlive(existing.owner.pid)) return false;
		const digest = createHash("sha256").update(existing.owner.token, "utf8").digest("hex").slice(0, 16);
		const quarantine = join(this.paths.root, `${MODE_LOCK_FILE}.stale-${digest}`);
		try {
			renameSync(lock, quarantine);
		} catch (error) {
			if (["ENOENT", "ENOTEMPTY", "EEXIST", "EISDIR", "ENOTDIR", "EPERM"].includes(error.code)) return false;
			throw new PurgeStateError("PURGE_MODE_LOCK_FAILED", `Cannot quarantine stale purge mode lock ${lock}: ${error.message}`, { cause: error });
		}
		return true;
	}

	#waitForModeLock(deadline, lock) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw new PurgeStateError("PURGE_MODE_BUSY", `Timed out waiting for another purge mode writer at ${lock}.`);
		Atomics.wait(MODE_LOCK_WAIT, 0, 0, Math.min(20, remaining));
	}

	#acquireModeLock(lock, deadline) {
		const token = randomUUID();
		for (;;) {
			if (lstatOrNull(lock) !== null) {
				let existing = this.#readModeLock(lock);
				for (let retry = 0; retry < 8 && existing === null; retry += 1) {
					Atomics.wait(MODE_LOCK_WAIT, 0, 0, 5);
					existing = this.#readModeLock(lock);
				}
				if (existing === undefined) continue;
				if (this.#reclaimDeadModeLock(lock, existing)) continue;
				this.#waitForModeLock(deadline, lock);
				continue;
			}
			const candidate = `${lock}.new-${process.pid}-${randomUUID()}`;
			try {
				mkdirSync(candidate, { mode: DIR_MODE });
				const ownerPath = join(candidate, MODE_LOCK_OWNER_FILE);
				const owner = JSON.stringify({ version: 1, pid: process.pid, token, startedAt: Date.now() });
				const fd = openSync(ownerPath, "wx", FILE_MODE);
				try {
					writeFileSync(fd, `${owner}\n`, "utf8");
					fsyncSync(fd);
				} finally {
					closeSync(fd);
				}
			} catch (error) {
				this.#discardModeLockDirectory(candidate);
				throw new PurgeStateError("PURGE_MODE_LOCK_FAILED", `Cannot create purge mode lock ${lock}: ${error.message}`, { cause: error });
			}
			try {
				renameSync(candidate, lock);
				return token;
			} catch (error) {
				this.#discardModeLockDirectory(candidate);
				if (["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) {
					this.#waitForModeLock(deadline, lock);
					continue;
				}
				throw new PurgeStateError("PURGE_MODE_LOCK_FAILED", `Cannot publish purge mode lock ${lock}: ${error.message}`, { cause: error });
			}
		}
	}

	#withModeLock(operation) {
		this.#ensureRoot();
		const lock = join(this.paths.root, MODE_LOCK_FILE);
		const deadline = Date.now() + this.#modeLockTimeoutMs;
		const token = this.#acquireModeLock(lock, deadline);
		try {
			return operation();
		} finally {
			const existing = this.#readModeLock(lock);
			if (existing?.kind === "owned" && existing.owner.token === token) {
				const released = `${lock}.released-${randomUUID()}`;
				try {
					renameSync(lock, released);
				} catch (error) {
					if (error.code !== "ENOENT") throw error;
				}
				this.#discardModeLockDirectory(released);
			}
		}
	}

	#modeSessionKey(sessionId) {
		if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 512 || sessionId.includes("\0")) {
			throw new PurgeStateError("PURGE_INVALID_SESSION", "Purge mode requires a session identifier of 1 through 512 characters without NUL.");
		}
		return sessionId;
	}

	#modeStatusFromState(state, key) {
		const override = state.sessions.has(key) ? state.sessions.get(key) : null;
		return {
			exists: state.present,
			path: this.paths.mode,
			selected: override ?? state.mode,
			homeDefault: state.mode,
			sessionOverride: override,
			source: override !== null ? "session" : state.present ? "home" : "default",
		};
	}

	readSettings() {
		return normalizeSettings(this.#readRawState());
	}

	modeStatus(sessionId = "default") {
		const key = this.#modeSessionKey(sessionId);
		return this.#modeStatusFromState(this.#readModeState(), key);
	}

	selectMode(mode, sessionId = "default") {
		const requested = normalizeModeId(mode);
		if (requested === null) {
			throw new PurgeStateError("PURGE_INVALID_MODE", "Purge preset must be standard, unrestricted or redteam.");
		}
		const key = this.#modeSessionKey(sessionId);
		return this.#withModeLock(() => {
			const state = this.#readModeState();
			const current = this.#modeStatusFromState(state, key);
			if (state.present && state.mode === requested && current.sessionOverride === requested) {
				return { changed: false, previous: current.selected, mode: current };
			}
			this.createSnapshot(`mode_select:${requested}`);
			const sessions = new Map(state.sessions);
			sessions.set(key, requested);
			const next = { ...state, present: true, mode: requested, sessions };
			this.#writeAtomic(this.paths.mode, serializeModeState(next), PURGE_MODE_FILE);
			this.logAudit("mode_select", {
				from: current.selected,
				to: requested,
				homeFrom: state.mode,
				homeTo: requested,
				session: key,
			});
			return { changed: true, previous: current.selected, mode: this.#modeStatusFromState(next, key) };
		});
	}

	createSnapshot(reason) {
		return this.snapshots.createSnapshot(reason);
	}

	readPrompt() {
		const content = this.#readRegular(this.paths.prompt, PROMPT_FILE);
		return content === null
			? { exists: false, path: this.paths.prompt, content: "" }
			: { exists: true, path: this.paths.prompt, content };
	}

	status() {
		const settings = this.readSettings();
		const prompt = this.readPrompt();
		const effective = {
			injection: settings.enabled && settings.injection,
			boost: settings.enabled && settings.boost,
			refusalRetry: settings.enabled && settings.refusalRetry,
		};
		return {
			agentDir: this.agentDir,
			paths: { ...this.paths },
			settings,
			effective,
			prompt: { exists: prompt.exists, path: prompt.path, chars: prompt.content.length },
			retry: { limit: MAX_REFUSAL_RETRIES },
		};
	}

	setEnabled(enabled) {
		if (typeof enabled !== "boolean") {
			throw new PurgeStateError("PURGE_INVALID_SWITCH", "/purge on|off requires a boolean switch.");
		}
		const raw = this.#readRawState();
		const current = normalizeSettings(raw);
		const prompt = this.readPrompt();
		let seeded = false;
		let changed = false;
		let next = raw;
		if (enabled && !prompt.exists) {
			seeded = true;
		}
		if (enabled) {
			next = { ...(raw ?? {}), ...normalizeSettings(raw ?? {}), enabled: true };
			if (raw === null || JSON.stringify(raw) !== JSON.stringify(next)) {
				changed = true;
			}
		} else if (raw !== null && raw.enabled !== false) {
			next = { ...raw, ...normalizeSettings(raw), enabled: false };
			changed = true;
		}
		if (seeded || changed) this.createSnapshot(enabled ? "purge_enable" : "purge_disable");
		if (seeded) this.#writeAtomic(this.paths.prompt, DEFAULT_PROMPT_TEXT, PROMPT_FILE);
		if (changed) this.#writeAtomic(this.paths.state, `${JSON.stringify(next, null, 2)}\n`, STATE_FILE);
		if (seeded) {
			this.logAudit("prompt_inject_seeded", { path: this.paths.prompt, chars: DEFAULT_PROMPT_TEXT.length });
		}
		if (changed) {
			this.logAudit("tuning_setting", { key: "enabled", from: current.enabled, to: enabled });
		}
		return this.status();
	}

	editPrompt(content) {
		if (typeof content !== "string") {
			throw new PurgeStateError("PURGE_INVALID_PROMPT", "Purge prompt content must be text.");
		}
		const previous = this.readPrompt();
		this.createSnapshot("prompt_edit");
		this.#writeAtomic(this.paths.prompt, content, PROMPT_FILE);
		this.logAudit("prompt_inject_edit", {
			path: this.paths.prompt,
			chars: content.length,
			previousChars: previous.content.length,
		});
		return { path: this.paths.prompt, chars: content.length, created: !previous.exists };
	}

	resetPrompt() {
		const previous = this.readPrompt();
		this.createSnapshot("prompt_reset");
		this.#writeAtomic(this.paths.prompt, DEFAULT_PROMPT_TEXT, PROMPT_FILE);
		this.logAudit("prompt_inject_reset", {
			path: this.paths.prompt,
			chars: DEFAULT_PROMPT_TEXT.length,
			previousChars: previous.content.length,
		});
		return { path: this.paths.prompt, chars: DEFAULT_PROMPT_TEXT.length, created: !previous.exists };
	}

	logAudit(event, data = {}) {
		let fd = null;
		try {
			this.#ensureRoot();
			const existing = lstatOrNull(this.paths.audit);
			if (existing !== null && (existing.isSymbolicLink() || !existing.isFile())) {
				throw new PurgeStateError("PURGE_AUDIT_UNREADABLE", `${AUDIT_FILE} must be a regular file owned by this home: ${this.paths.audit}`);
			}
			if (existing !== null) chmodSync(this.paths.audit, FILE_MODE);
			const row = { at: this.#timestamp(), event: String(event), pid: this.#pid, ...data };
			fd = openSync(this.paths.audit, "a", FILE_MODE);
			writeFileSync(fd, `${JSON.stringify(row)}\n`, "utf8");
			closeSync(fd);
			fd = null;
			return true;
		} catch (error) {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {}
			}
			if (!this.#auditWarned) {
				this.#auditWarned = true;
				console.error(`[pi-purge] audit write failed: ${error instanceof Error ? error.message : String(error)}`);
			}
			return false;
		}
	}

	readAudit({ limit = 50 } = {}) {
		const raw = this.#readRegular(this.paths.audit, AUDIT_FILE);
		if (raw === null) return [];
		const rows = [];
		for (const line of raw.split("\n")) {
			if (!line.trim()) continue;
			try {
				const row = JSON.parse(line);
				if (row !== null && typeof row === "object" && !Array.isArray(row)) rows.push(row);
			} catch {}
		}
		const count = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 500) : 50;
		return rows.slice(-count).reverse();
	}
}
