export const SNAPSHOT_SCHEMA = 2;

export const JOB_STATES = Object.freeze([
	"queued",
	"assigned",
	"running",
	"completed",
	"failed",
	"canceled",
]);

export const TERMINAL_STATES = new Set(["completed", "failed", "canceled"]);

export const TRANSITIONS = Object.freeze({
	queued: Object.freeze(["assigned", "canceled"]),
	assigned: Object.freeze(["running", "failed", "canceled"]),
	running: Object.freeze(["completed", "failed", "canceled"]),
});

export const DEFAULT_CAPACITY = Object.freeze({
	pending: 64,
	gpu: 1,
	cpu: 2,
	ownerQuota: 8,
});

export const LOG_CAP = 65536;
export const PROCESS_LOG_CAP = 262144;
export const MAX_JOBS = 200;
export const MAX_EVENTS_PER_JOB = 50;
export const MAX_ARTIFACTS = 40;
export const MAX_RESULT_JSON = 8192;
export const EVENTS_MAX_BYTES = 8 * 1024 * 1024;
export const CANCEL_TIMEOUT_MS = 5000;
export const WAIT_DEFAULT_MS = 120000;
export const WAIT_MAX_MS = 600000;

export function isTerminalState(state) {
	return TERMINAL_STATES.has(state);
}

export function canTransition(from, to) {
	return Array.isArray(TRANSITIONS[from]) && TRANSITIONS[from].includes(to);
}

export function transition(record, to, meta = {}) {
	if (!record || typeof record !== "object") return null;
	const from = record.state;
	if (!canTransition(from, to)) return null;
	const at = Number.isFinite(meta.at) ? meta.at : Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now();
	const next = { ...record, state: to, updatedAt: at };
	if (meta.restore !== undefined) {
		if (meta.restore !== "gateway_restart" || to !== "failed" || (from !== "assigned" && from !== "running")) return null;
		next.restore = "gateway_restart";
		next.slot = null;
		next.pid = null;
		delete next.tempDir;
	}
	for (const key of ["slot", "pid", "decision", "reason"]) {
		if (Object.prototype.hasOwnProperty.call(meta, key)) next[key] = meta[key];
	}
	if (Object.prototype.hasOwnProperty.call(meta, "tempDir")) {
		if (meta.tempDir === null || meta.tempDir === undefined || meta.tempDir === "") delete next.tempDir;
		else next.tempDir = meta.tempDir;
	}
	if (to === "assigned" && next.assignedAt === null) next.assignedAt = at;
	if (to === "running") next.startedAt = at;
	if (TERMINAL_STATES.has(to)) next.finishedAt = at;
	return next;
}

export function tailText(value, limit = LOG_CAP) {
	const text = value === undefined || value === null ? "" : String(value);
	const cap = Math.max(0, Math.trunc(Number(limit) || 0));
	if (text.length <= cap) return text;
	return text.slice(text.length - cap);
}

export function clipLog(value, limit = LOG_CAP) {
	return tailText(value, Math.max(1, Number(limit) || LOG_CAP));
}

export function jobFailure(code, stage, rootCause, fix, evidence = {}, extra = {}) {
	return {
		ok: false,
		code: String(code || "job_execution_failed"),
		stage: String(stage || "job"),
		root_cause: String(rootCause || "job execution failed"),
		fix: String(fix || "Inspect the job logs and retry."),
		evidence,
		...extra,
	};
}

export function failureForRestart() {
	return jobFailure(
		"gateway_restart",
		"recovery",
		"The Gateway restarted while this job was running.",
		"Submit the job again; completed artifacts from earlier jobs were preserved.",
		{ reason: "gateway_restart" },
	);
}

export function failureForShutdown() {
	return jobFailure(
		"gateway_shutdown",
		"shutdown",
		"The Gateway shut down while this job was active.",
		"Submit the job again after the Gateway is running.",
		{ reason: "gateway_shutdown" },
	);
}

export function failureForCancelTimeout() {
	return jobFailure(
		"cancel_timeout",
		"cancel",
		"The job process tree did not exit before the cancel watchdog expired.",
		"Inspect the process tree and logs before retrying.",
		{ reason: "cancel_timeout" },
	);
}

export function jobOwnerFromCaller(caller) {
	if (!caller || typeof caller !== "object") return null;
	const hostId = caller.hostId === undefined || caller.hostId === null ? "" : String(caller.hostId);
	const dshSessionId = caller.sessionId === undefined || caller.sessionId === null ? String(caller.dshSessionId ?? "") : String(caller.sessionId);
	const agentId = caller.agentId === undefined || caller.agentId === null ? "" : String(caller.agentId);
	if (!hostId || !dshSessionId || !agentId) return null;
	const owner = { hostId, dshSessionId, agentId };
	if (caller.parentAgentId !== undefined && caller.parentAgentId !== null && String(caller.parentAgentId) !== "") owner.parentAgentId = String(caller.parentAgentId);
	if (caller.role === "main" || caller.role === "subagent") owner.role = caller.role;
	return owner;
}

export function canManageJob(caller, owner) {
	if (!caller || !owner || typeof caller !== "object" || typeof owner !== "object") return { allowed: false, reason: "not_owner" };
	if (String(caller.hostId ?? "") !== String(owner.hostId ?? "")) return { allowed: false, reason: "other_session" };
	if (String(caller.sessionId ?? caller.dshSessionId ?? "") !== String(owner.dshSessionId ?? "")) return { allowed: false, reason: "other_session" };
	if (String(caller.agentId ?? "") === String(owner.agentId ?? "")) return { allowed: true };
	if (owner.parentAgentId !== undefined && String(owner.parentAgentId) === String(caller.agentId ?? "")) return { allowed: true };
	if (caller.role === "main") return { allowed: true };
	return { allowed: false, reason: "not_owner" };
}

export function jobPermissionFailure(caller, owner) {
	const permission = canManageJob(caller, owner);
	if (permission.allowed) return null;
	return jobFailure(
		"job_forbidden",
		"jobs",
		permission.reason === "other_session" ? "This job belongs to another session." : "This job belongs to a different agent in the same session.",
		"Use action=list to find jobs owned by this session and agent.",
		{ reason: permission.reason },
	);
}

export function slotFor(kind, params = {}) {
	if (kind === "render") return "gpu";
	return params.gpu === true ? "gpu" : "cpu";
}

export function pendingCount(jobs) {
	return jobs.filter((job) => job.state === "queued" || job.state === "assigned" || job.state === "running").length;
}

export function slotUse(jobs, slot) {
	return jobs.filter((job) => job.slot === slot && !isTerminalState(job.state)).length;
}

export function ownerKeyOf(job) {
	return [job.owner?.hostId, job.owner?.dshSessionId, job.owner?.agentId].join("\u0000");
}

export function clampPriority(value) {
	const number = Number(value);
	if (!Number.isFinite(number)) return 0;
	return Math.max(-100, Math.min(100, Math.trunc(number)));
}
