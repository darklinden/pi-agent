import { lstatSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
	CANCEL_TIMEOUT_MS,
	clampPriority,
	DEFAULT_CAPACITY,
	failureForCancelTimeout,
	failureForRestart,
	failureForShutdown,
	isTerminalState,
	JOB_STATES,
	jobFailure,
	jobOwnerFromCaller,
	jobPermissionFailure,
	MAX_ARTIFACTS,
	LOG_CAP,
	ownerKeyOf,
	pendingCount,
	slotFor,
	slotUse,
	WAIT_DEFAULT_MS,
	WAIT_MAX_MS,
} from "./job-model.mjs";

export class QueueError extends Error {
	constructor(failure) {
		super(failure?.root_cause || failure?.message || failure?.code || "job queue error");
		this.name = "QueueError";
		this.failure = failure;
		this.code = failure?.code || "job_execution_failed";
		this.stage = failure?.stage || "jobs";
	}
}

function queueFailure(code, rootCause, fix, evidence = {}, stage = "jobs") {
	return jobFailure(code, stage, rootCause, fix, evidence);
}

function invalid(message, field = "params") {
	return new QueueError(queueFailure("invalid_params", message, `Fix ${field} and resubmit.`, { field }, "submit"));
}

function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

function boundedArtifacts(value) {
	if (!Array.isArray(value)) return [];
	const unique = [];
	const seen = new Set();
	for (const item of value) {
		if (typeof item !== "string" || !item || seen.has(item)) continue;
		seen.add(item);
		unique.push(item.slice(0, 4096));
		if (unique.length >= MAX_ARTIFACTS) break;
	}
	return unique;
}

function failureFromError(error, stage = "execution") {
	if (error && typeof error === "object" && error.failure && typeof error.failure === "object") return error.failure;
	if (error && typeof error === "object" && typeof error.code === "string" && error.root_cause) return error;
	const message = errorMessage(error);
	const code = error && typeof error === "object" && typeof error.code === "string" && /^[a-z][a-z0-9_]*$/.test(error.code) ? error.code : "job_execution_failed";
	return jobFailure(code, stage, message, "Inspect the job logs, then correct the cause and resubmit.", {});
}

function normalizedResult(result, job, now) {
	const value = result && typeof result === "object" ? result : {};
	const startedAt = Number.isFinite(job.startedAt) ? job.startedAt : now;
	const summary = {
		exitCode: Number.isFinite(value.exitCode) ? value.exitCode : value.exitCode === 0 ? 0 : null,
		signal: value.signal === undefined ? null : value.signal,
		ms: Number.isFinite(value.ms) && value.ms >= 0 ? Math.round(value.ms) : Math.max(0, Math.round(now - startedAt)),
	};
	if (Object.prototype.hasOwnProperty.call(value, "parsed")) summary.parsed = value.parsed;
	for (const key of ["timedOut", "canceled", "resultFile", "logFiles", "interrupted", "sessionId", "instanceId", "pid", "cancelled"]) {
		if (value[key] !== undefined) summary[key] = value[key];
	}
	return summary;
}

function resultPatch(result, job, now) {
	const value = result && typeof result === "object" ? result : {};
	const patch = {
		result: normalizedResult(value, job, now),
		logs: {
			stdout: boundedLog(value.stdout),
			stderr: boundedLog(value.stderr),
		},
		artifacts: boundedArtifacts(value.artifacts),
		pid: null,
	};
	if (value.error) patch.error = failureFromError(value.error, "execution");
	return patch;
}

function boundedLog(value) {
	return clip(value);
}

function clip(value) {
	const text = value === undefined || value === null ? "" : String(value);
	return text.length <= LOG_CAP ? text : text.slice(text.length - LOG_CAP);
}

function waiting(reason, detail) {
	return { outcome: "waiting", reason, detail };
}

function ownerUse(jobs, ownerKey) {
	return jobs.filter((job) => (job.state === "assigned" || job.state === "running") && ownerKeyOf(job) === ownerKey).length;
}

function canUseSlot(job, jobs, capacity, reservedGpu) {
	const slot = slotFor(job.kind, job.params);
	if (slot === "gpu") return slotUse(jobs, "gpu") < Math.max(0, capacity.gpu - reservedGpu);
	return slotUse(jobs, "cpu") < capacity.cpu;
}

export function nextAdmission(jobs, capacity, reservedGpu = 0) {
	const queued = jobs
		.map((job, index) => ({ job, index }))
		.filter((entry) => entry.job.state === "queued")
		.sort((left, right) => right.job.priority - left.job.priority || left.job.createdAt - right.job.createdAt || left.index - right.index);
	if (queued.length === 0) return { job: null, decision: waiting("capacity", "no queued jobs") };
	const fifoHead = queued.reduce((best, row) => (row.job.createdAt < best.job.createdAt || (row.job.createdAt === best.job.createdAt && row.index < best.index) ? row : best));
	let blocked = null;
	for (const row of queued) {
		const job = row.job;
		if (ownerUse(jobs, ownerKeyOf(job)) >= capacity.ownerQuota) {
			blocked = blocked || waiting("quota", "owner quota is full");
			continue;
		}
		if (!canUseSlot(job, jobs, capacity, reservedGpu)) {
			const reason = reservedGpu > 0 && slotFor(job.kind, job.params) === "gpu" ? "virtual_gui" : "capacity";
			blocked = blocked || waiting(reason, "target slot is busy");
			continue;
		}
		return {
			job,
			decision: {
				outcome: "admitted",
				reason: row === fifoHead ? "fifo" : "priority",
				detail: `${slotFor(job.kind, job.params)} slot admitted`,
			},
		};
	}
	return { job: null, decision: blocked || waiting("capacity", "no queued job fits the current slots") };
}

function explainWaiting(job, jobs, capacity, reservedGpu) {
	if (job.state !== "queued") return job.decision || waiting("capacity", "job is not queued");
	if (ownerUse(jobs, ownerKeyOf(job)) >= capacity.ownerQuota) return waiting("quota", "owner quota is full");
	if (!canUseSlot(job, jobs, capacity, reservedGpu)) {
		return waiting(reservedGpu > 0 && slotFor(job.kind, job.params) === "gpu" ? "virtual_gui" : "capacity", "target slot is busy");
	}
	return waiting("fifo", "waiting for an earlier job at the same priority");
}

function within(promise, ms) {
	let timer = null;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve({ ok: false, timeout: true }), Math.max(1, ms));
		timer.unref?.();
	});
	return Promise.race([Promise.resolve(promise).then((value) => ({ ok: true, value }), (error) => ({ ok: false, timeout: false, error })), timeout]).finally(() => {
		if (timer) clearTimeout(timer);
	});
}

function normalizeCapacity(raw = {}) {
	const result = { ...DEFAULT_CAPACITY };
	for (const key of Object.keys(DEFAULT_CAPACITY)) {
		if (raw[key] === undefined || raw[key] === null) continue;
		const value = Number(raw[key]);
		if (!Number.isFinite(value) || value < 0) throw new TypeError(`invalid queue capacity ${key}`);
		result[key] = Math.trunc(value);
	}
	return result;
}

export class JobQueue {
	constructor(options = {}) {
		if (!options.store) throw new TypeError("JobQueue requires a JobStore");
		if (!options.executor || typeof options.executor.start !== "function") throw new TypeError("JobQueue requires a JobExecutor");
		this.store = options.store;
		this.executor = options.executor;
		this.capacity = normalizeCapacity(options.capacity);
		this.reservedGpuFn = typeof options.reservedGpu === "function" ? options.reservedGpu : () => (Number.isFinite(Number(options.reservedGpu)) ? Number(options.reservedGpu) : 0);
		this.now = typeof options.now === "function" ? options.now : this.store.now;
		this.sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		this.pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : 100;
		this.cancelTimeoutMs = Number.isFinite(options.cancelTimeoutMs) && options.cancelTimeoutMs > 0 ? options.cancelTimeoutMs : CANCEL_TIMEOUT_MS;
		this.handles = new Map();
		this.canceling = new Set();
		this.cancelResults = new Map();
		this.closed = false;
		this.pumping = false;
		this.store.setCancelHandler((record) => this.cancelProcess(record));
		this.restore();
		this.pump();
	}

	reservedGpu() {
		const value = Number(this.reservedGpuFn());
		return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
	}

	restore() {
		for (const job of this.store.snapshot()) {
			if (job.state !== "assigned" && job.state !== "running") continue;
			this.discardRuntime(job);
			this.store.update(job.id, (record) => {
				const next = { ...record, error: failureForRestart(), slot: null, pid: null };
				delete next.tempDir;
				return next;
			});
			this.store.applyTransition(job.id, "failed", {
				at: this.now(),
				reason: "gateway_restart",
				restore: "gateway_restart",
				slot: null,
				pid: null,
				tempDir: null,
			});
		}
	}

	authorize(caller, job, action) {
		const failure = jobPermissionFailure(caller, job.owner);
		if (failure) throw new QueueError({ ...failure, evidence: { ...(failure.evidence || {}), action, jobId: job.id } });
	}

	submit(caller, input = {}) {
		if (this.closed) throw new QueueError(queueFailure("queue_closed", "The job queue is shutting down.", "Retry after the Gateway is running.", {}, "submit"));
		const owner = jobOwnerFromCaller(caller);
		if (!owner) throw new QueueError(queueFailure("caller_identity_required", "Job submission requires a caller identity.", "Call blender_run through the pi extension.", {}, "submit"));
		if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("submit payload must be an object");
		const kind = input.kind;
		if (kind !== "render" && kind !== "headless") throw invalid(`unknown job kind ${JSON.stringify(kind)}; use render or headless`, "kind");
		if (kind === "render" && (Object.prototype.hasOwnProperty.call(input, "script") && input.script !== undefined || Object.prototype.hasOwnProperty.call(input, "script_file") && input.script_file !== undefined)) {
			throw new QueueError(queueFailure("render_script_forbidden", "Declarative render jobs do not accept script or script_file.", "Remove the script fields, or submit kind=headless to run a script.", { fields: ["script", "script_file"] }, "submit"));
		}
		if (kind === "headless") {
			if (input.script !== undefined && input.script !== null && typeof input.script !== "string") throw invalid("headless script must be a string", "script");
			if (input.script_file !== undefined && input.script_file !== null && (typeof input.script_file !== "string" || input.script_file.trim() === "")) throw invalid("headless script_file must be a non-empty path", "script_file");
			if (input.file !== undefined && input.file !== null && typeof input.file !== "string") throw invalid("headless file must be a path string", "file");
			const hasScript = typeof input.script === "string" && input.script !== "";
			const hasScriptFile = typeof input.script_file === "string" && input.script_file.trim() !== "";
			const hasFile = typeof input.file === "string" && input.file.trim() !== "";
			if (!hasScript && !hasScriptFile && !hasFile) throw invalid("headless requires script, script_file or file", "script");
			if (input.outdir !== undefined && input.outdir !== null && typeof input.outdir !== "string") throw invalid("headless outdir must be a path string", "outdir");
			if (input.timeout_ms !== undefined && input.timeout_ms !== null) {
				const timeout = Number(input.timeout_ms);
				if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 86400000) throw invalid("headless timeout_ms must be a number between 1000 and 86400000", "timeout_ms");
			}
			if (input.args !== undefined && input.args !== null && !Array.isArray(input.args) && typeof input.args !== "string") throw invalid("headless args must be an array or command string", "args");
			if (input.env !== undefined && input.env !== null && (typeof input.env !== "object" || Array.isArray(input.env))) throw invalid("headless env must be an object", "env");
		}
		if (input.priority !== undefined && input.priority !== null && (typeof input.priority !== "number" || !Number.isFinite(input.priority))) throw invalid("priority must be a finite number", "priority");
		const jobs = this.store.snapshot();
		if (pendingCount(jobs) >= this.capacity.pending) {
			throw new QueueError(queueFailure("queue_full", `The job queue already holds ${this.capacity.pending} pending jobs.`, "Wait for a job to finish or cancel one, then resubmit.", { pending: pendingCount(jobs), capacity: this.capacity.pending }, "submit"));
		}
		const now = this.now();
		const id = this.store.newId();
		const event = { at: now, from: null, to: "queued", slot: null, pid: null, reason: "submitted" };
		const job = {
			id,
			kind,
			params: { ...input, kind },
			state: "queued",
			priority: clampPriority(input.priority),
			slot: null,
			owner,
			createdAt: now,
			updatedAt: now,
			assignedAt: null,
			startedAt: null,
			finishedAt: null,
			pid: null,
			decision: null,
			result: null,
			artifacts: [],
			logs: { stdout: "", stderr: "" },
			error: null,
			events: [event],
		};
		this.store.put(job, event);
		this.pump();
		return this.store.get(id);
	}

	pump() {
		if (this.closed || this.pumping) return;
		this.pumping = true;
		try {
			for (;;) {
				const jobs = this.store.snapshot();
				const reserved = this.reservedGpu();
				const admission = nextAdmission(jobs, this.capacity, reserved);
				for (const job of jobs) {
					if (job.state !== "queued") continue;
					const decision = explainWaiting(job, jobs, this.capacity, reserved);
					if (!job.decision || job.decision.reason !== decision.reason || job.decision.detail !== decision.detail) {
						this.store.update(job.id, (record) => ({ ...record, decision }));
					}
				}
				if (!admission.job) break;
				const queued = admission.job;
				const assigned = this.store.applyTransition(queued.id, "assigned", {
					at: this.now(),
					slot: slotFor(queued.kind, queued.params),
					pid: null,
					decision: admission.decision,
				});
				if (!assigned) continue;
				let handle;
				try {
					handle = this.executor.start(this.store.get(queued.id));
				} catch (error) {
					this.failStart(queued.id, failureFromError(error, "start"));
					continue;
				}
				if (!handle || typeof handle !== "object" || typeof handle.cancel !== "function" || !handle.done || typeof handle.done.then !== "function") {
					this.failStart(queued.id, jobFailure("job_executor_invalid", "start", "The job executor returned an invalid handle.", "Use an executor that returns pid, done and cancel."));
					continue;
				}
				this.handles.set(queued.id, handle);
				const running = this.store.applyTransition(queued.id, "running", {
					at: this.now(),
					slot: slotFor(queued.kind, queued.params),
					pid: Number.isInteger(handle.pid) ? handle.pid : null,
					...(handle.tempDir ? { tempDir: handle.tempDir } : {}),
				});
				if (!running) {
					this.handles.delete(queued.id);
					void Promise.resolve(handle.cancel()).catch(() => undefined);
					continue;
				}
				Promise.resolve(handle.done).then(
					(result) => this.finish(queued.id, result),
					(error) => this.finish(queued.id, { exitCode: null, signal: null, stdout: "", stderr: errorMessage(error), error: failureFromError(error) }),
				);
			}
		} finally {
			this.pumping = false;
		}
	}

	failStart(id, failure) {
		this.store.applyTransition(id, "failed", {
			at: this.now(),
			slot: null,
			pid: null,
			reason: failure.code,
			error: failure,
		});
	}

	finish(id, result) {
		const job = this.store.get(id);
		if (!job || isTerminalState(job.state)) return;
		if (this.canceling.has(id)) {
			this.cancelResults.set(id, result);
			return;
		}
		this.handles.delete(id);
		const now = this.now();
		const patch = resultPatch(result, job, now);
		let failure = patch.error || null;
		if (!failure && result?.timedOut === true) failure = jobFailure("job_timeout", "execution", "The job exceeded its timeout.", "Increase timeout_ms or reduce the workload, then resubmit.", { timedOut: true });
		if (!failure && patch.result.exitCode !== 0) failure = jobFailure("job_exit_nonzero", "execution", `The job exited with code ${String(patch.result.exitCode)}.`, "Inspect the stdout and stderr logs, then correct the cause and resubmit.", { exitCode: patch.result.exitCode, signal: patch.result.signal });
		this.store.update(id, (record) => ({ ...record, ...patch, ...(failure ? { error: failure } : {}) }));
		this.discardRuntime(job);
		if (failure) {
			this.store.applyTransition(id, "failed", { at: now, slot: null, pid: null, reason: failure.code, tempDir: null });
		} else {
			this.store.applyTransition(id, "completed", { at: now, slot: null, pid: null, reason: "completed", tempDir: null });
		}
		this.pump();
	}

	status(callerOrId, maybeId) {
		const id = typeof callerOrId === "string" ? callerOrId : String(maybeId || "");
		const job = this.store.get(id);
		if (!job) return null;
		if (typeof callerOrId !== "string") this.authorize(callerOrId, job, "status");
		return job;
	}

	async wait(caller, id, timeoutMs = WAIT_DEFAULT_MS) {
		const numeric = Number(timeoutMs);
		const budget = Math.max(1000, Math.min(WAIT_MAX_MS, Number.isFinite(numeric) && numeric > 0 ? numeric : WAIT_DEFAULT_MS));
		const started = this.now();
		for (;;) {
			const job = this.store.get(id);
			if (!job) throw new QueueError(queueFailure("queue_unknown_job", `No job has id ${id}.`, "Call op=list and use an existing job id."));
			this.authorize(caller, job, "status");
			if (isTerminalState(job.state)) return { job, waitedMs: Math.max(0, this.now() - started), waitTimedOut: false };
			const elapsed = Math.max(0, this.now() - started);
			if (elapsed >= budget) return { job, waitedMs: elapsed, waitTimedOut: true };
			await this.sleep(Math.min(this.pollMs, Math.max(1, budget - elapsed)));
		}
	}

	collect(caller, id, tail = 4000) {
		const job = this.store.get(id);
		if (!job) throw new QueueError(queueFailure("queue_unknown_job", `No job has id ${id}.`, "Call op=list and use an existing job id."));
		this.authorize(caller, job, "collect");
		const collected = this.store.collect(id, tail);
		if (!collected) throw new QueueError(queueFailure("queue_unknown_job", `No job has id ${id}.`, "Call op=list and use an existing job id."));
		return { job: collected };
	}

	async cancelProcess(record) {
		const handle = this.handles.get(record.id);
		if (!handle) return { status: "gone" };
		const first = await within(handle.cancel(), this.cancelTimeoutMs);
		if (!first.ok) {
			if (first.timeout) {
				throw new QueueError(failureForCancelTimeout());
			}
			return { status: "kill-failed", error: jobFailure("cancel_failed", "cancel", `The job process tree could not be terminated: ${errorMessage(first.error)}`, "Inspect the process tree and logs, then retry cancel.", { jobId: record.id, pid: record.pid ?? null }) };
		}
		const done = await within(handle.done.then((value) => ({ ok: true, value }), () => ({ ok: false, value: null })), this.cancelTimeoutMs);
		if (!done.ok) throw new QueueError(failureForCancelTimeout());
		this.cancelResults.set(record.id, done.value?.ok ? done.value.value : { exitCode: null, signal: null, stdout: "", stderr: "", canceled: true });
		this.handles.delete(record.id);
		return { status: "gone" };
	}

	async cancel(caller, id) {
		const before = this.store.get(id);
		if (!before) throw new QueueError(queueFailure("queue_unknown_job", `No job has id ${id}.`, "Call op=list and use an existing job id."));
		this.authorize(caller, before, "cancel");
		if (before.readOnly) throw new QueueError(queueFailure("job_read_only", `Job ${id} came from the legacy ledger and is read-only.`, "Use status, collect, or list; legacy rows cannot be canceled."));
		if (isTerminalState(before.state)) return { job: before, canceled: false, alreadyFinished: true };
		this.canceling.add(id);
		try {
			const marked = await this.store.cancel(id, caller);
			const result = this.cancelResults.get(id);
			if (result) {
				const current = this.store.get(id);
				if (current && current.state !== "completed" && current.state !== "failed") {
					const patch = resultPatch(result, current, this.now());
					this.store.update(id, (record) => ({ ...record, result: patch.result, logs: patch.logs, artifacts: patch.artifacts, pid: null }));
				}
				this.cancelResults.delete(id);
			}
			this.discardRuntime(before);
			const job = this.store.get(id) || marked;
			return { job, canceled: job?.state === "canceled", alreadyFinished: false };
		} finally {
			this.canceling.delete(id);
			this.cancelResults.delete(id);
			if (!this.closed) this.pump();
		}
	}

	list(callerOrFilter = {}, maybeFilter = {}) {
		const looksCaller = callerOrFilter && typeof callerOrFilter === "object" && typeof callerOrFilter.agentId === "string" && (typeof callerOrFilter.sessionId === "string" || typeof callerOrFilter.dshSessionId === "string");
		const caller = looksCaller ? callerOrFilter : null;
		const filter = caller ? maybeFilter : callerOrFilter || {};
		return this.store.list(filter).filter((job) => !caller || jobPermissionFailure(caller, job.owner) === null);
	}

	perf() {
		const jobs = this.store.snapshot();
		const byState = {};
		for (const state of JOB_STATES) byState[state] = jobs.filter((job) => job.state === state).length;
		const queued = jobs.filter((job) => job.state === "queued").map((job) => job.createdAt);
		return {
			pending: pendingCount(jobs),
			byState,
			capacity: { ...this.capacity },
			slots: {
				gpu: { used: slotUse(jobs, "gpu"), total: this.capacity.gpu, reserved: this.reservedGpu() },
				cpu: { used: slotUse(jobs, "cpu"), total: this.capacity.cpu },
			},
			oldestQueuedAt: queued.length ? Math.min(...queued) : null,
		};
	}

	discardRuntime(job) {
		if (!job || typeof job.tempDir !== "string" || !job.tempDir) return;
		const root = resolve(this.store.homeDir, "queue", "staging");
		const candidate = resolve(job.tempDir);
		if (candidate === root || !candidate.startsWith(`${root}${sep}`)) return;
		try {
			const entry = lstatSync(candidate);
			if (!entry.isDirectory() || entry.isSymbolicLink()) return;
			const realRoot = realpathSync(root);
			const realTarget = realpathSync(candidate);
			if (dirname(realTarget) !== realRoot) return;
			rmSync(realTarget, { recursive: true, force: true });
		} catch {}
	}

	async close() {
		if (this.closed) return;
		this.closed = true;
		const active = this.store.snapshot().filter((job) => job.state === "assigned" || job.state === "running");
		const collected = new Map();
		await Promise.all(
			active.map(async (job) => {
				this.canceling.add(job.id);
				const handle = this.handles.get(job.id);
				this.handles.delete(job.id);
				if (!handle) return;
				try {
					const canceled = await within(handle.cancel(), this.cancelTimeoutMs);
					if (!canceled.ok && canceled.timeout) return;
					const done = await within(handle.done.then((value) => value, () => null), Math.min(this.cancelTimeoutMs, 1000));
					if (done.ok && done.value) collected.set(job.id, done.value);
				} catch {}
			}),
		);
		for (const original of active) {
			const job = this.store.get(original.id);
			if (!job || isTerminalState(job.state)) continue;
			const result = collected.get(job.id);
			const now = this.now();
			if (result) {
				const patch = resultPatch(result, job, now);
				this.store.update(job.id, (record) => ({ ...record, ...patch }));
			}
			this.discardRuntime(job);
			this.store.update(job.id, (record) => ({ ...record, error: failureForShutdown(), slot: null, pid: null }));
			this.store.applyTransition(job.id, "failed", { at: now, slot: null, pid: null, reason: "gateway_shutdown", tempDir: null });
			this.canceling.delete(job.id);
		}
		this.handles.clear();
		this.cancelResults.clear();
	}
}
