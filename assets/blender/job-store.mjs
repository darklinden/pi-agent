import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
	clipLog,
	EVENTS_MAX_BYTES,
	JOB_STATES,
	LOG_CAP,
	MAX_ARTIFACTS,
	MAX_EVENTS_PER_JOB,
	MAX_JOBS,
	MAX_RESULT_JSON,
	SNAPSHOT_SCHEMA,
	tailText,
	transition,
} from "./job-model.mjs";

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function numberOrNull(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function numberOr(value, fallback = 0) {
	const number = Number(value);
	return Number.isFinite(number) ? number : fallback;
}

function text(value) {
	return value === undefined || value === null ? "" : String(value);
}

function snapshot(record) {
	return structuredClone(record);
}

function sanitizeOwner(value) {
	if (!isRecord(value)) return null;
	const hostId = text(value.hostId);
	const dshSessionId = text(value.dshSessionId ?? value.sessionId);
	const agentId = text(value.agentId);
	if (!hostId || !dshSessionId || !agentId) return null;
	const owner = { hostId, dshSessionId, agentId };
	if (typeof value.parentAgentId === "string" && value.parentAgentId) owner.parentAgentId = value.parentAgentId;
	if (value.role === "main" || value.role === "subagent") owner.role = value.role;
	return owner;
}

function boundResult(value) {
	if (!isRecord(value)) return null;
	const result = {};
	for (const [key, item] of Object.entries(value)) {
		if (key === "stdout" || key === "stderr" || key === "artifacts") continue;
		if (key === "parsed") {
			let serialized;
			try {
				serialized = JSON.stringify(item);
			} catch {
				serialized = undefined;
			}
			if (serialized !== undefined && serialized.length > MAX_RESULT_JSON) {
				result.parsed = { truncated: true, preview: serialized.slice(0, MAX_RESULT_JSON) };
				result.resultTruncated = true;
			} else if (serialized !== undefined) {
				result.parsed = item;
			}
			continue;
		}
		if (typeof item === "string") {
			result[key] = item.length > 4096 ? item.slice(0, 4096) : item;
			continue;
		}
		if (item === null || typeof item === "boolean" || typeof item === "number") {
			result[key] = item;
			continue;
		}
		if (key === "logFiles" || key === "error") {
			try {
				const serialized = JSON.stringify(item);
				if (serialized !== undefined && serialized.length <= 16384) result[key] = JSON.parse(serialized);
			} catch {}
		}
	}
	return Object.keys(result).length ? result : null;
}

function sanitizeEvent(value) {
	if (!isRecord(value)) return null;
	const event = {
		at: numberOr(value.at, 0),
		from: value.from === null || value.from === undefined ? null : text(value.from),
		to: text(value.to),
		slot: value.slot === "gpu" || value.slot === "cpu" ? value.slot : null,
		pid: numberOrNull(value.pid),
		reason: text(value.reason || value.to),
	};
	return JOB_STATES.includes(event.to) ? event : null;
}

function sanitizeRow(value, limits) {
	if (!isRecord(value)) return null;
	const id = text(value.id);
	const kind = value.kind === "render" || value.kind === "headless" ? value.kind : null;
	const state = JOB_STATES.includes(value.state) ? value.state : null;
	const params = isRecord(value.params) ? structuredClone(value.params) : null;
	const owner = sanitizeOwner(value.owner);
	if (!id || !kind || !state || !params || !owner) return null;
	const logs = isRecord(value.logs) ? value.logs : {};
	const artifacts = Array.isArray(value.artifacts)
		? value.artifacts.filter((item) => typeof item === "string").slice(-MAX_ARTIFACTS).map((item) => item.slice(0, 4096))
		: [];
	const events = Array.isArray(value.events)
		? value.events.map(sanitizeEvent).filter(Boolean).slice(-limits.maxEventsPerJob)
		: [];
	const row = {
		id,
		kind,
		params,
		state,
		priority: Math.max(-100, Math.min(100, Math.trunc(numberOr(value.priority, 0)))),
		slot: value.slot === "gpu" || value.slot === "cpu" ? value.slot : null,
		owner,
		createdAt: numberOr(value.createdAt, 0),
		updatedAt: numberOr(value.updatedAt, 0),
		assignedAt: numberOrNull(value.assignedAt),
		startedAt: numberOrNull(value.startedAt),
		finishedAt: numberOrNull(value.finishedAt),
		pid: numberOrNull(value.pid),
		decision: isRecord(value.decision) ? structuredClone(value.decision) : null,
		result: boundResult(value.result),
		artifacts,
		logs: {
			stdout: clipLog(logs.stdout, limits.logCap),
			stderr: clipLog(logs.stderr, limits.logCap),
		},
		error: isRecord(value.error) ? structuredClone(value.error) : null,
		events,
	};
	if (typeof value.tempDir === "string" && value.tempDir) row.tempDir = value.tempDir;
	if (value.readOnly === true) row.readOnly = true;
	if (typeof value.reason === "string") row.reason = value.reason;
	if (value.restore === "gateway_restart") row.restore = "gateway_restart";
	return row;
}

export class JobStore {
	constructor(options = {}) {
		this.homeDir = options.homeDir || options.stateDir || process.cwd();
		this.queueFile = options.queueFile || join(this.homeDir, "queue", "queue.json");
		this.eventsFile = join(dirname(this.queueFile), "events.jsonl");
		this.now = typeof options.now === "function" ? options.now : () => Date.now();
		this.newIdFactory = typeof options.id === "function" ? options.id : () => `job-${randomUUID()}`;
		this.limits = {
			logCap: Math.max(1, Math.trunc(options.logCap ?? LOG_CAP)),
			maxJobs: Math.max(1, Math.trunc(options.maxJobs ?? MAX_JOBS)),
			maxEventsPerJob: Math.max(1, Math.trunc(options.maxEventsPerJob ?? MAX_EVENTS_PER_JOB)),
			eventsMaxBytes: Math.max(1024, Math.trunc(options.eventsMaxBytes ?? EVENTS_MAX_BYTES)),
		};
		this.eventsBytes = 0;
		this.cancelRunning = typeof options.cancelRunning === "function" ? options.cancelRunning : null;
		this.records = new Map();
		this.loadNow();
	}

	newId() {
		return this.newIdFactory();
	}

	setCancelHandler(handler) {
		this.cancelRunning = handler;
	}

	load() {
		this.loadNow();
		return Promise.resolve();
	}

	loadNow() {
		this.records.clear();
		this.eventsBytes = 0;
		try {
			this.eventsBytes = statSync(this.eventsFile).size;
		} catch {}
		if (!existsSync(this.queueFile)) return;
		let parsed;
		try {
			parsed = JSON.parse(readFileSync(this.queueFile, "utf8"));
		} catch {
			this.quarantine();
			return;
		}
		const raw = Array.isArray(parsed) ? parsed : isRecord(parsed) ? (Array.isArray(parsed.jobs) ? parsed.jobs : isRecord(parsed.jobs) ? Object.values(parsed.jobs) : []) : [];
		for (const candidate of raw) {
			const row = sanitizeRow(candidate, this.limits);
			if (!row) continue;
			this.records.delete(row.id);
			this.records.set(row.id, row);
		}
		this.prune();
	}

	quarantine() {
		try {
			const target = `${this.queueFile}.corrupt-${this.now()}-${randomUUID().slice(0, 8)}`;
			renameSync(this.queueFile, target);
		} catch {}
	}

	prune() {
		if (this.records.size <= this.limits.maxJobs) return;
		const ordered = [...this.records.values()].sort((left, right) => {
			const leftTerminal = left.state === "completed" || left.state === "failed" || left.state === "canceled";
			const rightTerminal = right.state === "completed" || right.state === "failed" || right.state === "canceled";
			if (leftTerminal !== rightTerminal) return leftTerminal ? -1 : 1;
			return (left.finishedAt ?? left.createdAt) - (right.finishedAt ?? right.createdAt);
		});
		while (this.records.size > this.limits.maxJobs && ordered.length) {
			const target = ordered.shift();
			this.records.delete(target.id);
		}
	}

	ensureDir() {
		mkdirSync(dirname(this.queueFile), { recursive: true, mode: 0o700 });
	}

	writeSnapshot() {
		this.ensureDir();
		const jobs = [...this.records.values()].map((record) => {
			const clean = sanitizeRow(record, this.limits);
			return clean ?? record;
		});
		const body = `${JSON.stringify({ schema: SNAPSHOT_SCHEMA, updatedAt: this.now(), jobs }, null, 2)}\n`;
		const temporary = `${this.queueFile}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
		try {
			writeFileSync(temporary, body, { encoding: "utf8", mode: 0o600 });
			renameSync(temporary, this.queueFile);
		} catch (error) {
			try {
				unlinkSync(temporary);
			} catch {}
			throw error;
		}
	}

	appendEvent(event) {
		if (!event) return;
		this.ensureDir();
		const line = `${JSON.stringify(event)}\n`;
		appendFileSync(this.eventsFile, line, { encoding: "utf8", mode: 0o600 });
		this.eventsBytes += Buffer.byteLength(line);
		if (this.eventsBytes <= this.limits.eventsMaxBytes) return;
		let content = "";
		try {
			content = readFileSync(this.eventsFile, "utf8");
		} catch {
			content = "";
		}
		const keep = Math.max(0, Math.floor(this.limits.eventsMaxBytes / 2));
		let tail = content.slice(Math.max(0, content.length - keep));
		const firstNewline = tail.indexOf("\n");
		if (tail.length > 0 && content.length > keep && firstNewline >= 0) tail = tail.slice(firstNewline + 1);
		const temporary = `${this.eventsFile}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
		try {
			writeFileSync(temporary, tail, { encoding: "utf8", mode: 0o600 });
			renameSync(temporary, this.eventsFile);
			this.eventsBytes = Buffer.byteLength(tail);
		} catch {
			try {
				unlinkSync(temporary);
			} catch {}
		}
	}

	get(id) {
		const record = this.records.get(String(id));
		return record ? snapshot(record) : null;
	}

	snapshot() {
		return [...this.records.values()].map(snapshot);
	}

	list(filter = {}) {
		const state = filter && typeof filter.state === "string" && filter.state ? filter.state : null;
		const kind = filter && typeof filter.kind === "string" && filter.kind ? filter.kind : null;
		const owner = filter && typeof filter.owner === "string" && filter.owner ? filter.owner : null;
		return [...this.records.values()]
			.filter((job) => !state || job.state === state)
			.filter((job) => !kind || job.kind === kind)
			.filter((job) => !owner || job.owner.dshSessionId === owner || job.owner.agentId === owner || `${job.owner.hostId}:${job.owner.dshSessionId}` === owner)
			.map(snapshot);
	}

	collect(id, tail = 4000) {
		const record = this.records.get(String(id));
		if (!record) return null;
		const limit = Math.max(0, Math.min(LOG_CAP, Number(tail) || 4000));
		const copy = snapshot(record);
		copy.logs = { stdout: tailText(record.logs.stdout, limit), stderr: tailText(record.logs.stderr, limit) };
		return copy;
	}

	put(record, event = null) {
		const row = sanitizeRow(record, this.limits);
		if (!row) throw new TypeError("JobStore.put requires a valid job record");
		this.records.set(row.id, row);
		this.prune();
		this.writeSnapshot();
		this.appendEvent(event);
		return snapshot(row);
	}

	update(id, updater) {
		const key = String(id);
		const current = this.records.get(key);
		if (!current) return null;
		const draft = snapshot(current);
		const changed = updater(draft);
		const source = changed === undefined ? draft : changed;
		if (!isRecord(source)) return null;
		const next = sanitizeRow({ ...source, id: key }, this.limits);
		if (!next) return null;
		next.updatedAt = this.now();
		this.records.set(key, next);
		this.prune();
		this.writeSnapshot();
		return snapshot(next);
	}

	applyTransition(id, to, meta = {}) {
		const key = String(id);
		const current = this.records.get(key);
		if (!current) return null;
		const at = Number.isFinite(meta.at) ? meta.at : this.now();
		const next = transition(current, to, { ...meta, at });
		if (!next) return null;
		if (Object.prototype.hasOwnProperty.call(meta, "error")) next.error = meta.error;
		const from = current.state;
		const reason = meta.restore === "gateway_restart" ? "gateway_restart" : String(meta.reason || to);
		const event = sanitizeEvent({ at, from, to, slot: next.slot ?? null, pid: next.pid ?? null, reason });
		next.events = [...(Array.isArray(current.events) ? current.events : []), ...(event ? [event] : [])].slice(-this.limits.maxEventsPerJob);
		const row = sanitizeRow(next, this.limits);
		if (!row) return null;
		this.records.set(key, row);
		this.prune();
		this.writeSnapshot();
		this.appendEvent(event);
		return snapshot(row);
	}

	async cancel(id, _caller) {
		const key = String(id);
		const current = this.records.get(key);
		if (!current) return null;
		if (current.state === "completed" || current.state === "failed" || current.state === "canceled") return snapshot(current);
		const from = current.state;
		let outcome = null;
		let failure = null;
		if ((from === "assigned" || from === "running") && this.cancelRunning) {
			try {
				outcome = await this.cancelRunning(snapshot(current));
				if (outcome && outcome.status === "kill-failed") failure = outcome.error || { ok: false, code: "cancel_failed", stage: "cancel", root_cause: "Process tree cancellation failed.", fix: "Inspect the process tree and retry.", evidence: {} };
			} catch (error) {
				failure = error?.failure || { ok: false, code: "cancel_timeout", stage: "cancel", root_cause: String(error?.message || error), fix: "Inspect the process tree and logs before retrying.", evidence: {} };
			}
		}
		const latest = this.records.get(key);
		if (!latest || latest.state === "canceled" || latest.state === "completed" || latest.state === "failed") return snapshot(latest);
		if (failure) {
			const error = new Error(failure.root_cause || failure.code || "job cancellation failed");
			error.failure = failure;
			error.code = failure.code || "cancel_failed";
			throw error;
		}
		return this.applyTransition(key, "canceled", {
			at: this.now(),
			slot: null,
			pid: null,
			reason: from === "queued" ? "canceled_before_start" : "canceled",
			tempDir: null,
		});
	}

	async close() {}
}

export { sanitizeRow };
