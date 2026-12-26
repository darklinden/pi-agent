import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PurgeStateError, PurgeStore } from "./purge-store.mjs";

const HOME_NAME = "pi-jailbreak";
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const RULE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?![\s\S])/;

export const MAX_RULE_BYTES = 256 * 1024;

export function isValidRuleId(id) {
	return typeof id === "string" && RULE_ID_PATTERN.test(id) && id.toLowerCase() !== "state";
}

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	}
}

export class PurgeRuleStore {
	#store;
	#trashExecutable;

	constructor(options = {}) {
		const value = options.agentDir;
		if (typeof value !== "string" || value.trim() === "") {
			throw new PurgeStateError("PURGE_INVALID_HOME", "Purge rules require a pi home directory.");
		}
		const agentDir = resolve(value);
		if (basename(agentDir) !== HOME_NAME) {
			throw new PurgeStateError("PURGE_INVALID_HOME", `Purge rules belong only to the ${HOME_NAME} home (got ${agentDir}).`);
		}
		this.agentDir = agentDir;
		const purgeRoot = join(agentDir, "purge");
		const rulesRoot = join(purgeRoot, "rules");
		this.paths = Object.freeze({ purgeRoot, rulesRoot });
		this.#store = options.store ?? new PurgeStore({
			agentDir,
			...(options.now ? { now: options.now } : {}),
			...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
		});
		this.#trashExecutable = resolve(options.trashExecutable ?? join(PROJECT_ROOT, "bin", "trash"));
	}

	#assertId(id) {
		if (!isValidRuleId(id)) {
			throw new PurgeStateError("PURGE_INVALID_RULE_ID", "Rule id must start with a letter or digit, use only letters, digits, dot, underscore or dash, be at most 64 characters, and not be reserved.");
		}
	}

	#rulePaths(id) {
		this.#assertId(id);
		return {
			document: join(this.paths.rulesRoot, `${id}.md`),
			metadata: join(this.paths.rulesRoot, `${id}.json`),
		};
	}

	#audit(event, data) {
		try {
			this.#store.logAudit(event, data);
		} catch {}
	}

	#existingPurgeRoot() {
		const existing = lstatOrNull(this.paths.purgeRoot);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isDirectory())) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Purge state root must be a real directory: ${this.paths.purgeRoot}`);
		}
		return existing;
	}

	#existingRulesRoot() {
		this.#existingPurgeRoot();
		const existing = lstatOrNull(this.paths.rulesRoot);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isDirectory())) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Purge rules root must be a real directory owned by this home: ${this.paths.rulesRoot}`);
		}
		return existing;
	}

	#ensureRulesRoot() {
		const purge = this.#existingPurgeRoot();
		if (purge === null) {
			try {
				mkdirSync(this.paths.purgeRoot, { recursive: true, mode: DIR_MODE });
			} catch (error) {
				throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Cannot prepare purge state directory ${this.paths.purgeRoot}: ${error.message}`, { cause: error });
			}
			this.#existingPurgeRoot();
		}
		chmodSync(this.paths.purgeRoot, DIR_MODE);
		const rules = this.#existingRulesRoot();
		if (rules === null) {
			try {
				mkdirSync(this.paths.rulesRoot, { mode: DIR_MODE });
			} catch (error) {
				if (error.code !== "EEXIST") {
					throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Cannot prepare purge rules directory ${this.paths.rulesRoot}: ${error.message}`, { cause: error });
				}
			}
			this.#existingRulesRoot();
		}
		chmodSync(this.paths.rulesRoot, DIR_MODE);
	}

	#readRegular(path, label) {
		const root = this.#existingRulesRoot();
		if (root === null) return null;
		const stat = lstatOrNull(path);
		if (stat === null) return null;
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `${label} must be a regular file owned by this home: ${path}`);
		}
		if (stat.size > MAX_RULE_BYTES) {
			throw new PurgeStateError("PURGE_RULE_TOO_LARGE", `${label} exceeds the 256 KiB limit: ${path}`);
		}
		try {
			return readFileSync(path, "utf8");
		} catch (error) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Cannot read ${label} at ${path}: ${error.message}`, { cause: error });
		}
	}

	#writeAtomic(path, text, label) {
		this.#ensureRulesRoot();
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

	#readMetadata(id) {
		const { metadata } = this.#rulePaths(id);
		const raw = this.#readRegular(metadata, "rule metadata");
		if (raw === null) return { path: metadata, raw: null, enabled: false };
		let parsed;
		try {
			parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
		} catch (error) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Rule metadata ${metadata} is not valid JSON: ${error.message}`, { cause: error });
		}
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.enabled !== "boolean") {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Rule metadata ${metadata} must be a JSON object with a boolean enabled field.`);
		}
		return { path: metadata, raw: parsed, enabled: parsed.enabled };
	}

	list() {
		const root = this.#existingRulesRoot();
		if (root === null) return [];
		let entries;
		try {
			entries = readdirSync(this.paths.rulesRoot, { withFileTypes: true });
		} catch (error) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Cannot list purge rules at ${this.paths.rulesRoot}: ${error.message}`, { cause: error });
		}
		const out = [];
		for (const entry of entries) {
			if (!entry.name.endsWith(".md")) continue;
			const id = entry.name.slice(0, -3);
			if (!isValidRuleId(id)) continue;
			const { document } = this.#rulePaths(id);
			const stat = lstatOrNull(document);
			if (stat === null) continue;
			if (stat.isSymbolicLink() || !stat.isFile()) {
				throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Rule document must be a regular file owned by this home: ${document}`);
			}
			const metadata = this.#readMetadata(id);
			out.push({ id, enabled: metadata.enabled, size: stat.size, path: document });
		}
		out.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
		return out;
	}

	read(id) {
		const { document } = this.#rulePaths(id);
		const content = this.#readRegular(document, "rule document");
		if (content === null) throw new PurgeStateError("PURGE_RULE_NOT_FOUND", `Purge rule not found: ${id}`);
		const metadata = this.#readMetadata(id);
		return {
			id,
			enabled: metadata.enabled,
			size: Buffer.byteLength(content, "utf8"),
			content,
			path: document,
		};
	}

	create(id, content) {
		const paths = this.#rulePaths(id);
		if (typeof content !== "string") throw new PurgeStateError("PURGE_INVALID_RULE", "Rule content must be text.");
		if (Buffer.byteLength(content, "utf8") > MAX_RULE_BYTES) {
			throw new PurgeStateError("PURGE_RULE_TOO_LARGE", "Rule is too large (maximum 256 KiB).");
		}
		this.#ensureRulesRoot();
		if (lstatOrNull(paths.document) !== null || lstatOrNull(paths.metadata) !== null) {
			throw new PurgeStateError("PURGE_RULE_EXISTS", `Purge rule already exists: ${id}`);
		}
		this.#store.createSnapshot("rule_create");
		this.#writeAtomic(paths.document, content, "rule document");
		try {
			this.#writeAtomic(paths.metadata, `${JSON.stringify({ enabled: false }, null, 2)}\n`, "rule metadata");
		} catch (error) {
			try {
				this.#moveToTrash([paths.document]);
			} catch (cleanupError) {
				throw new PurgeStateError(
					"PURGE_WRITE_ROLLBACK_FAILED",
					`Cannot create metadata for rule "${id}": ${error.message}; the newly published document could not be rolled back to OS trash: ${cleanupError.message}`,
					{ cause: error },
				);
			}
			throw error;
		}
		this.#audit("rule_create", { id, chars: content.length });
		return this.read(id);
	}

	edit(id, content) {
		const paths = this.#rulePaths(id);
		if (typeof content !== "string") throw new PurgeStateError("PURGE_INVALID_RULE", "Rule content must be text.");
		if (Buffer.byteLength(content, "utf8") > MAX_RULE_BYTES) {
			throw new PurgeStateError("PURGE_RULE_TOO_LARGE", "Rule is too large (maximum 256 KiB).");
		}
		const previous = this.read(id);
		this.#store.createSnapshot("rule_edit");
		this.#writeAtomic(paths.document, content, "rule document");
		this.#audit("rule_edit", { id, chars: content.length, previousChars: previous.content.length });
		return this.read(id);
	}

	setEnabled(id, enabled) {
		if (typeof enabled !== "boolean") {
			throw new PurgeStateError("PURGE_INVALID_SWITCH", "Rule enablement requires a boolean switch.");
		}
		const paths = this.#rulePaths(id);
		const current = this.read(id);
		if (current.enabled === enabled) return current;
		const next = { ...(this.#readMetadata(id).raw ?? {}), enabled };
		this.#store.createSnapshot(enabled ? "rule_enable" : "rule_disable");
		this.#writeAtomic(paths.metadata, `${JSON.stringify(next, null, 2)}\n`, "rule metadata");
		this.#audit(enabled ? "rule_enable" : "rule_disable", { id, from: current.enabled, to: enabled });
		return this.read(id);
	}

	#moveToTrash(paths) {
		let result;
		try {
			result = spawnSync(this.#trashExecutable, paths, {
				encoding: "utf8",
				timeout: 30000,
				maxBuffer: 1024 * 1024,
			});
		} catch (error) {
			throw new PurgeStateError("PURGE_TRASH_FAILED", `The OS trash helper could not move the purge rule: ${error.message}`, { cause: error });
		}
		if (result.error || result.status !== 0) {
			const detail = result.error?.message || String(result.stderr || "").trim() || `exit ${result.status}`;
			throw new PurgeStateError("PURGE_TRASH_FAILED", `The OS trash helper could not move the purge rule to the real trash: ${detail}`);
		}
		for (const path of paths) {
			if (lstatOrNull(path) !== null) {
				throw new PurgeStateError("PURGE_TRASH_FAILED", `The OS trash helper reported success but ${basename(path)} is still present.`);
			}
		}
	}

	delete(id) {
		const paths = this.#rulePaths(id);
		const root = this.#existingRulesRoot();
		if (root === null) throw new PurgeStateError("PURGE_RULE_NOT_FOUND", `Purge rule not found: ${id}`);
		const document = lstatOrNull(paths.document);
		if (document === null) throw new PurgeStateError("PURGE_RULE_NOT_FOUND", `Purge rule not found: ${id}`);
		if (document.isSymbolicLink() || !document.isFile()) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Rule document must be a regular file owned by this home: ${paths.document}`);
		}
		const metadata = lstatOrNull(paths.metadata);
		if (metadata !== null && (metadata.isSymbolicLink() || !metadata.isFile())) {
			throw new PurgeStateError("PURGE_STATE_UNREADABLE", `Rule metadata must be a regular file owned by this home: ${paths.metadata}`);
		}
		const targets = metadata === null ? [paths.document] : [paths.document, paths.metadata];
		this.#store.createSnapshot("rule_delete");
		this.#moveToTrash(targets);
		this.#audit("rule_delete", { id });
		return { id, paths: targets };
	}

	enabledDocuments() {
		const documents = [];
		for (const item of this.list()) {
			if (!item.enabled) continue;
			const rule = this.read(item.id);
			documents.push({ id: rule.id, content: rule.content, path: rule.path });
		}
		return documents;
	}
}
