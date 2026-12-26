import { chmodSync, lstatSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assertNoLinkedDescendants } from "./path-boundary.mjs";

const HOST = hostname();
const CHILD_REGISTRATION_GRACE_MS = 15000;

function ownerAlive(pid) {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error?.code !== "ESRCH";
	}
}

function supervisedChildAlive(pid) {
	if (ownerAlive(pid)) return true;
	if (process.platform === "win32") return false;
	try {
		process.kill(-pid, 0);
		return true;
	} catch (error) {
		return error?.code !== "ESRCH";
	}
}

export class RedteamCoordination {
	constructor(store) {
		this.store = store;
		this.root = store.root;
		this.path = join(this.root, "orchestration.db");
	}

	open() {
		assertNoLinkedDescendants(this.root, this.path);
		const existing = lstatSync(this.path, { throwIfNoEntry: false });
		if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) throw new Error("redteam orchestration state must be a private regular file: " + this.path);
		const db = new DatabaseSync(this.path);
		try {
			chmodSync(this.path, 0o600);
			db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
			db.exec([
				"CREATE TABLE IF NOT EXISTS bindings (session_key TEXT PRIMARY KEY, engagement TEXT NOT NULL, updated_at TEXT NOT NULL)",
				"CREATE TABLE IF NOT EXISTS session_parents (session_id TEXT PRIMARY KEY, parent_session TEXT NOT NULL, updated_at TEXT NOT NULL)",
				"CREATE TABLE IF NOT EXISTS reservations (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, engagement TEXT NOT NULL, label TEXT NOT NULL, at INTEGER NOT NULL, owner_pid INTEGER NOT NULL, owner_host TEXT NOT NULL)",
				"CREATE TABLE IF NOT EXISTS active_children (internal_id TEXT PRIMARY KEY, key TEXT NOT NULL, engagement TEXT NOT NULL, label TEXT NOT NULL, role TEXT, title TEXT, status TEXT NOT NULL, parent_session TEXT, root_session TEXT, child_id TEXT, child_pid INTEGER, session_file TEXT, started_at TEXT NOT NULL, started_ms INTEGER NOT NULL, owner_pid INTEGER NOT NULL, owner_host TEXT NOT NULL)",
				"CREATE INDEX IF NOT EXISTS reservations_by_engagement ON reservations (engagement, seq)",
				"CREATE INDEX IF NOT EXISTS active_by_engagement ON active_children (engagement)",
			].join(";"));
			const activeColumns = db.prepare("PRAGMA table_info(active_children)").all().map((column) => column.name);
			if (!activeColumns.includes("child_pid")) db.exec("ALTER TABLE active_children ADD COLUMN child_pid INTEGER");
			return db;
		} catch (error) {
			try {
				db.close();
			} catch {
			}
			throw error;
		}
	}

	transaction(operation) {
		const db = this.open();
		try {
			db.exec("BEGIN IMMEDIATE");
			try {
				const value = operation(db);
				db.exec("COMMIT");
				return value;
			} catch (error) {
				try {
					db.exec("ROLLBACK");
				} catch {
				}
				throw error;
			}
		} finally {
			db.close();
		}
	}

	prune(db) {
		const staleReservations = db.prepare("SELECT rowid AS row_id, owner_pid, owner_host FROM reservations").all();
		const removeReservation = db.prepare("DELETE FROM reservations WHERE rowid = ?");
		for (const row of staleReservations) {
			if (row.owner_host === HOST && !ownerAlive(Number(row.owner_pid))) removeReservation.run(row.row_id);
		}
		const staleChildren = db.prepare("SELECT rowid AS row_id, owner_pid, owner_host, child_pid, started_ms FROM active_children").all();
		const removeChild = db.prepare("DELETE FROM active_children WHERE rowid = ?");
		const now = Date.now();
		for (const row of staleChildren) {
			if (row.owner_host !== HOST || ownerAlive(Number(row.owner_pid))) continue;
			if (Number.isSafeInteger(row.child_pid) && row.child_pid > 0 && supervisedChildAlive(row.child_pid)) continue;
			if (!(Number.isSafeInteger(row.child_pid) && row.child_pid > 0) && now - Number(row.started_ms) < CHILD_REGISTRATION_GRACE_MS) continue;
			removeChild.run(row.row_id);
		}
	}

	getBinding(key) {
		return this.transaction((db) => db.prepare("SELECT engagement FROM bindings WHERE session_key = ?").get(String(key))?.engagement);
	}

	bindRoot(rootId, engagement, now) {
		return this.transaction((db) => {
			db.prepare("INSERT INTO bindings (session_key, engagement, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_key) DO UPDATE SET engagement = excluded.engagement, updated_at = excluded.updated_at").run(String(rootId), String(engagement), now);
		});
	}

	bindRootUnlessChildren(rootId, engagement, now) {
		return this.transaction((db) => {
			this.prune(db);
			const previous = db.prepare("SELECT engagement FROM bindings WHERE session_key = ?").get(String(rootId))?.engagement;
			if (previous !== undefined && previous !== engagement && db.prepare("SELECT 1 AS present FROM active_children WHERE root_session = ? LIMIT 1").get(String(rootId))) {
				return { bound: false, previous };
			}
			db.prepare("INSERT INTO bindings (session_key, engagement, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_key) DO UPDATE SET engagement = excluded.engagement, updated_at = excluded.updated_at").run(String(rootId), String(engagement), now);
			return { bound: true, previous };
		});
	}

	claimActiveBinding(rootId, keys, engagement, now) {
		return this.transaction((db) => {
			const readBinding = db.prepare("SELECT engagement FROM bindings WHERE session_key = ?");
			for (const key of keys) {
				const existing = readBinding.get(String(key))?.engagement;
				if (typeof existing === "string" && existing !== "") return { status: "bound", engagement: existing };
			}
			const holder = db.prepare("SELECT session_key FROM bindings WHERE engagement = ? ORDER BY session_key").all(String(engagement)).map((row) => row.session_key).find((key) => !keys.includes(key));
			if (holder !== undefined) return { status: "conflict", engagement, holder };
			if (rootId) db.prepare("INSERT INTO bindings (session_key, engagement, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_key) DO UPDATE SET engagement = excluded.engagement, updated_at = excluded.updated_at").run(String(rootId), String(engagement), now);
			return { status: "claimed", engagement };
		});
	}

	seedBinding(key, engagement, now) {
		return this.transaction((db) => {
			db.prepare("INSERT INTO bindings (session_key, engagement, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_key) DO NOTHING").run(String(key), String(engagement), now);
		});
	}

	activeHolder(engagement, callerKeys) {
		return this.transaction((db) => db.prepare("SELECT session_key FROM bindings WHERE engagement = ? ORDER BY session_key").all(String(engagement)).map((row) => row.session_key).find((key) => !callerKeys.includes(key)));
	}

	listBindings() {
		return this.transaction((db) => db.prepare("SELECT session_key AS session, engagement FROM bindings ORDER BY session_key").all());
	}

	getParent(sessionId) {
		return this.transaction((db) => db.prepare("SELECT parent_session FROM session_parents WHERE session_id = ?").get(String(sessionId))?.parent_session);
	}

	setParent(sessionId, parentId, now) {
		return this.transaction((db) => {
			db.prepare("INSERT INTO session_parents (session_id, parent_session, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET parent_session = excluded.parent_session, updated_at = excluded.updated_at").run(String(sessionId), String(parentId), now);
		});
	}

	reservations(db, engagement) {
		return db.prepare("SELECT key, label, at FROM reservations WHERE engagement = ? ORDER BY seq").all(String(engagement));
	}

	activeRows(db, engagement) {
		return db.prepare("SELECT key, engagement, label, role, title, status, parent_session, root_session, child_id, session_file, started_at, started_ms FROM active_children WHERE engagement = ? ORDER BY started_ms, rowid").all(String(engagement));
	}

	snapshot(engagement) {
		return this.transaction((db) => {
			this.prune(db);
			return { reservations: this.reservations(db, engagement), active: this.activeRows(db, engagement) };
		});
	}

	hasLiveChildrenForRoot(rootId) {
		return this.transaction((db) => {
			this.prune(db);
			return db.prepare("SELECT 1 AS present FROM active_children WHERE root_session = ? LIMIT 1").get(String(rootId)) !== undefined;
		});
	}

	acquireReservation(engagement, label, max, ownerPid) {
		return this.transaction((db) => {
			this.prune(db);
			const used = this.reservations(db, engagement).length + this.activeRows(db, engagement).length;
			if (used >= max) return null;
			const at = Date.now();
			let key = label + "#" + at;
			let suffix = 1;
			while (db.prepare("SELECT 1 AS present FROM reservations WHERE key = ?").get(key)) key = label + "#" + at + "-" + ++suffix;
			db.prepare("INSERT INTO reservations (key, engagement, label, at, owner_pid, owner_host) VALUES (?, ?, ?, ?, ?, ?)").run(key, String(engagement), label, at, ownerPid, HOST);
			return { key, label, at };
		});
	}

	releaseReservation(engagement, wanted) {
		return this.transaction((db) => {
			this.prune(db);
			let row;
			if (wanted !== undefined) row = db.prepare("SELECT seq, key FROM reservations WHERE engagement = ? AND key = ?").get(String(engagement), wanted);
			else row = db.prepare("SELECT seq, key FROM reservations WHERE engagement = ? ORDER BY seq LIMIT 1").get(String(engagement));
			let releasedKey = null;
			if (row) {
				db.prepare("DELETE FROM reservations WHERE seq = ?").run(row.seq);
				releasedKey = row.key;
			}
			return { released_key: releasedKey, state: { reservations: this.reservations(db, engagement), active: this.activeRows(db, engagement) } };
		});
	}

	reserveChild(record, requestedKey, max, ownerPid) {
		return this.transaction((db) => {
			this.prune(db);
			const bound = db.prepare("SELECT engagement FROM bindings WHERE session_key = ?").get(String(record.rootSessionId))?.engagement;
			if (bound !== undefined && bound !== record.engagementId) {
				const error = new Error("根会话靶标绑定在预留子会话前已变更");
				error.code = "REDTEAM_BINDING_CHANGED";
				throw error;
			}
			let reservation = null;
			if (requestedKey !== undefined) {
				reservation = db.prepare("SELECT seq, key FROM reservations WHERE engagement = ? AND key = ?").get(record.engagementId, requestedKey);
				if (!reservation) throw new Error("预留名额不存在或已释放：" + requestedKey);
				db.prepare("DELETE FROM reservations WHERE seq = ?").run(reservation.seq);
			} else {
				reservation = db.prepare("SELECT seq, key FROM reservations WHERE engagement = ? ORDER BY seq LIMIT 1").get(record.engagementId);
				if (reservation) db.prepare("DELETE FROM reservations WHERE seq = ?").run(reservation.seq);
			}
			if (!reservation && this.reservations(db, record.engagementId).length + this.activeRows(db, record.engagementId).length >= max) return null;
			record.key = reservation?.key ?? record.label + "#auto#" + record.internalId;
			db.prepare("INSERT INTO active_children (internal_id, key, engagement, label, role, title, status, parent_session, root_session, child_pid, started_at, started_ms, owner_pid, owner_host) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(record.internalId, record.key, record.engagementId, record.label, record.role, record.title, record.status, record.parentSessionId, record.rootSessionId, record.childPid ?? null, record.started_at, record.startedMs, ownerPid, HOST);
			return { reservations: this.reservations(db, record.engagementId), active: this.activeRows(db, record.engagementId) };
		});
	}

	updateChild(internalId, fields) {
		return this.transaction((db) => {
			db.prepare("UPDATE active_children SET status = ?, child_id = ?, child_pid = ?, session_file = ? WHERE internal_id = ?").run(fields.status, fields.childId ?? null, fields.childPid ?? null, fields.sessionFile ?? null, internalId);
		});
	}

	releaseChild(internalId) {
		return this.transaction((db) => {
			db.prepare("DELETE FROM active_children WHERE internal_id = ?").run(internalId);
		});
	}
}
