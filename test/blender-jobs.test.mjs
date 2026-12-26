import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { canManageJob, jobOwnerFromCaller, LOG_CAP, MAX_JOBS, SNAPSHOT_SCHEMA, transition } from "../assets/blender/job-model.mjs";
import { JobQueue, QueueError } from "../assets/blender/job-queue.mjs";
import { JobStore } from "../assets/blender/job-store.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const MAIN = { hostId: "host-a", sessionId: "dsh-1", agentId: "main", role: "main" };
const PEER = { hostId: "host-a", sessionId: "dsh-1", agentId: "helper", role: "subagent", parentAgentId: "main" };
const OTHER = { hostId: "host-a", sessionId: "dsh-2", agentId: "main", role: "main" };

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-jobs-${label}-`));
	fixtures.add(root);
	return root;
}

class FakeExecutor {
	constructor() {
		this.starts = [];
		this.cancels = 0;
	}
	start(job) {
		let resolveDone;
		const done = new Promise((resolve) => {
			resolveDone = resolve;
		});
		const start = {
			job,
			cancel: async () => {
				this.cancels += 1;
				resolveDone({ exitCode: null, signal: "SIGKILL", stdout: "", stderr: "", canceled: true });
			},
			resolve: resolveDone,
		};
		this.starts.push(start);
		return { pid: 2000 + this.starts.length, done, cancel: () => start.cancel() };
	}
	finish(index = 0, result = {}) {
		this.starts[index].resolve({ exitCode: 0, signal: null, stdout: "ok\n", stderr: "", ...result });
	}
}

function setup(label = "queue", options = {}) {
	const home = join(fixture(label), "pi-blender");
	mkdirSync(home, { recursive: true });
	const clock = { value: 1000 };
	let sequence = 0;
	const now = () => clock.value;
	const id = () => `job-${++sequence}`;
	const store = new JobStore({ homeDir: home, id, now, ...(options.store || {}) });
	const executor = options.executor || new FakeExecutor();
	const queue = new JobQueue({
		executor,
		store,
		now,
		sleep: async (ms) => {
			clock.value += ms;
		},
		...(options.queue || {}),
	});
	return { home, clock, store, executor, queue, queueFile: join(home, "queue", "queue.json") };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("job model transitions and ownership are pure and fail closed", () => {
	assert.equal(SNAPSHOT_SCHEMA, 2);
	assert.equal(transition({ state: "queued" }, "assigned").state, "assigned");
	assert.equal(transition({ state: "queued" }, "running"), null);
	assert.equal(transition({ state: "completed" }, "canceled"), null);
	assert.equal(transition({ state: "running" }, "failed", { restore: "gateway_restart" }).restore, "gateway_restart");
	assert.equal(transition({ state: "queued" }, "failed", { restore: "gateway_restart" }), null);
	const owner = jobOwnerFromCaller(MAIN);
	assert.deepEqual(owner, { hostId: "host-a", dshSessionId: "dsh-1", agentId: "main", role: "main" });
	assert.equal(canManageJob(MAIN, owner).allowed, true);
	assert.equal(canManageJob(PEER, jobOwnerFromCaller({ ...PEER, agentId: "sibling" })).allowed, false);
	assert.equal(canManageJob({ ...PEER, parentAgentId: "main" }, jobOwnerFromCaller({ ...PEER, agentId: "sub", parentAgentId: "main" })).allowed, false);
	assert.equal(canManageJob(MAIN, jobOwnerFromCaller({ ...PEER, agentId: "sub", parentAgentId: "main" })).allowed, true);
	assert.equal(canManageJob(OTHER, owner).allowed, false);
});

test("submit returns a job id immediately and drives queued→assigned→running→completed", async () => {
	const { queue, executor, store } = setup("lifecycle");
	const job = queue.submit(MAIN, { kind: "headless", script: "print('hello')" });
	assert.equal(job.id, "job-1");
	assert.equal(job.state, "running");
	assert.equal(executor.starts.length, 1);
	assert.equal(queue.status(MAIN, job.id).id, job.id);
	assert.throws(() => queue.status(OTHER, job.id), (error) => error instanceof QueueError && error.code === "job_forbidden");
	assert.deepEqual(queue.list(MAIN).map((row) => row.id), [job.id]);
	assert.deepEqual(queue.list(OTHER), []);
	executor.finish(0, { stdout: "hello\n" });
	await flush();
	const done = queue.status(job.id);
	assert.equal(done.state, "completed");
	assert.equal(done.result.exitCode, 0);
	assert.equal(done.logs.stdout, "hello\n");
	assert.equal(done.finishedAt, 1000);
	assert.deepEqual(done.events.map((event) => event.to), ["queued", "assigned", "running", "completed"]);
	const disk = JSON.parse(readFileSync(join(store.queueFile), "utf8"));
	assert.equal(disk.schema, 2);
	assert.equal(disk.jobs[0].state, "completed");
});

test("submit rejects unknown kinds, render scripts and malformed work before queueing", () => {
	const { queue, executor } = setup("validation");
	for (const [payload, code] of [
		[{ kind: "video", script: "x" }, "invalid_params"],
		[{ kind: "render", script: "print(1)" }, "render_script_forbidden"],
		[{ kind: "render", script_file: "x.py" }, "render_script_forbidden"],
		[{ kind: "headless", script: 42 }, "invalid_params"],
		[{ kind: "headless", script: "x", timeout_ms: 1 }, "invalid_params"],
		[{ kind: "headless", script: "x", priority: "urgent" }, "invalid_params"],
	]) {
		assert.throws(() => queue.submit(MAIN, payload), (error) => error instanceof QueueError && error.code === code && error.failure?.code === code, JSON.stringify(payload));
	}
	assert.equal(executor.starts.length, 0);
});

test("queue enforces GPU/CPU capacity, priority, FIFO and per-owner quota", async () => {
	const { queue, executor } = setup("admission");
	const render = queue.submit(MAIN, { kind: "render", file: "a.blend" });
	const firstCpu = queue.submit(MAIN, { kind: "headless", script: "a" });
	const secondCpu = queue.submit(MAIN, { kind: "headless", script: "b" });
	const low = queue.submit(MAIN, { kind: "headless", script: "low", priority: 1 });
	const high = queue.submit(MAIN, { kind: "headless", script: "high", priority: 10 });
	const queuedRender = queue.submit(MAIN, { kind: "render", file: "b.blend" });
	assert.equal(render.slot, "gpu");
	assert.equal(firstCpu.slot, "cpu");
	assert.equal(secondCpu.slot, "cpu");
	assert.equal(low.state, "queued");
	assert.equal(high.state, "queued");
	assert.equal(queuedRender.state, "queued");
	const perf = queue.perf();
	assert.deepEqual(perf.capacity, { pending: 64, gpu: 1, cpu: 2, ownerQuota: 8 });
	assert.equal(perf.slots.gpu.used, 1);
	assert.equal(perf.slots.cpu.used, 2);
	executor.finish(1);
	await flush();
	assert.equal(queue.status(high.id).state, "running");
	assert.equal(queue.status(low.id).state, "queued");
	executor.finish(2);
	await flush();
	assert.equal(queue.status(low.id).state, "running");
	executor.finish(0);
	await flush();
	assert.equal(queue.status(queuedRender.id).state, "running");
});

test("pending capacity and owner quota keep excess work queued without losing ids", async () => {
	const { queue, executor } = setup("quota", { queue: { capacity: { pending: 4, gpu: 1, cpu: 2, ownerQuota: 1 } } });
	const first = queue.submit(MAIN, { kind: "headless", script: "a" });
	const sameOwner = queue.submit(MAIN, { kind: "headless", script: "b" });
	const peer = queue.submit(OTHER, { kind: "headless", script: "c" });
	const fourth = queue.submit(OTHER, { kind: "headless", script: "d" });
	assert.equal(first.state, "running");
	assert.equal(sameOwner.state, "queued");
	assert.equal(peer.state, "running");
	assert.equal(fourth.state, "queued");
	assert.throws(() => queue.submit(OTHER, { kind: "headless", script: "overflow" }), (error) => error instanceof QueueError && error.code === "queue_full");
	executor.finish(0);
	await flush();
	assert.equal(queue.status(sameOwner.id).state, "running");
	assert.equal(queue.status(peer.id).state, "running");
});

test("wait times out without canceling, and collect bounds log tails", async () => {
	const { queue, executor } = setup("wait");
	const job = queue.submit(MAIN, { kind: "headless", script: "long" });
	executor.starts[0].resolve({ exitCode: 0, stdout: "x".repeat(LOG_CAP + 5000) + "END", stderr: "warn\n", artifacts: ["/tmp/frame_0001.png"] });
	await new Promise((resolve) => setImmediate(resolve));
	assert.ok(queue.status(job.id).logs.stdout.length <= LOG_CAP);
	assert.ok(queue.status(job.id).logs.stdout.endsWith("END"));
	const collected = queue.collect(MAIN, job.id, 12);
	assert.equal(collected.job.logs.stdout.length, 12);
	assert.ok(collected.job.logs.stdout.endsWith("END"));
	assert.deepEqual(collected.job.artifacts, ["/tmp/frame_0001.png"]);
	const running = queue.submit(MAIN, { kind: "headless", script: "still" });
	const waited = await queue.wait(MAIN, running.id, 120000);
	assert.equal(waited.waitTimedOut, true);
	assert.equal(waited.waitedMs, 120000);
	assert.equal(queue.status(running.id).state, "running");
	executor.finish(1);
	await flush();
	const complete = await queue.wait(MAIN, running.id, 1000);
	assert.equal(complete.waitTimedOut, false);
	assert.equal(complete.job.state, "completed");
});

test("cancel is idempotent, wins against late completion and keeps canceled artifacts and logs", async () => {
	const { queue, executor } = setup("cancel-running");
	const job = queue.submit(MAIN, { kind: "headless", script: "render" });
	executor.starts[0].cancel = async () => {
		executor.cancels += 1;
		executor.finish(0, { exitCode: null, signal: "SIGKILL", stdout: "late finish\n", stderr: "", canceled: true, artifacts: ["/out/user.png"] });
	};
	const pending = queue.cancel(MAIN, job.id);
	await flush();
	const canceled = await pending;
	assert.equal(canceled.alreadyFinished, false);
	assert.equal(canceled.canceled, true);
	assert.equal(canceled.job.state, "canceled");
	assert.equal(queue.status(job.id).state, "canceled");
	assert.equal(queue.status(job.id).artifacts[0], "/out/user.png");
	assert.equal(queue.status(job.id).logs.stdout, "late finish\n");
	assert.equal(executor.cancels, 1);
	const again = await queue.cancel(MAIN, job.id);
	assert.equal(again.alreadyFinished, true);
	assert.equal(again.canceled, false);
	assert.equal(executor.cancels, 1);
});

test("cancel removes queued work and rejects foreign callers", async () => {
	const { queue, executor } = setup("cancel-queued");
	queue.submit(MAIN, { kind: "render", file: "a.blend" });
	const queued = queue.submit(MAIN, { kind: "render", file: "b.blend" });
	assert.equal(queued.state, "queued");
	await assert.rejects(queue.cancel(OTHER, queued.id), (error) => error instanceof QueueError && error.code === "job_forbidden");
	const result = await queue.cancel(MAIN, queued.id);
	assert.equal(result.canceled, true);
	assert.equal(result.job.state, "canceled");
	assert.equal(executor.starts.length, 1);
	const missing = await assert.rejects(queue.cancel(MAIN, "job-nope"), (error) => error.code === "queue_unknown_job");
});

test("failed cancellation keeps the running job and staging retryable, then removes only owned staging", async () => {
	const { queue, executor, store, home } = setup("cancel-retry");
	const job = queue.submit(MAIN, { kind: "headless", script: "print(1)" });
	const staged = join(home, "queue", "staging", `${job.id}-owned`);
	const valuable = join(home, "valuable");
	mkdirSync(staged, { recursive: true });
	mkdirSync(valuable, { recursive: true });
	writeFileSync(join(staged, "input.py"), "print(1)");
	writeFileSync(join(valuable, "keep.txt"), "keep");
	store.update(job.id, (record) => ({ ...record, tempDir: staged }));
	const originalCancel = executor.starts[0].cancel;
	executor.starts[0].cancel = async () => {
		throw Object.assign(new Error("still alive"), { code: "EPERM" });
	};
	await assert.rejects(queue.cancel(MAIN, job.id), (error) => error.code === "cancel_failed" && error.failure.stage === "cancel");
	assert.equal(queue.status(job.id).state, "running");
	assert.equal(queue.status(job.id).tempDir, staged);
	assert.equal(existsSync(join(staged, "input.py")), true);
	executor.starts[0].cancel = originalCancel;
	const canceled = await queue.cancel(MAIN, job.id);
	assert.equal(canceled.canceled, true);
	assert.equal(existsSync(staged), false);
	assert.equal(existsSync(join(valuable, "keep.txt")), true);
	const dirty = queue.submit(MAIN, { kind: "headless", script: "print(2)" });
	store.update(dirty.id, (record) => ({ ...record, tempDir: join(home, "queue", "staging", "..", "..", "valuable") }));
	await queue.cancel(MAIN, dirty.id);
	assert.equal(existsSync(join(valuable, "keep.txt")), true);
});

test("executor failures and non-zero exits terminate failed with structured errors and bounded results", async () => {
	const { queue, executor } = setup("failures");
	const crashed = queue.submit(MAIN, { kind: "headless", script: "raise" });
	executor.starts[0].resolve({ exitCode: 2, signal: null, stdout: "a".repeat(LOG_CAP * 2), stderr: "Traceback\nValueError: bad\n", error: { code: "script_error", stage: "run", root_cause: "ValueError: bad", fix: "fix script" } });
	await flush();
	const failed = queue.status(crashed.id);
	assert.equal(failed.state, "failed");
	assert.equal(failed.result.exitCode, 2);
	assert.equal(failed.error.code, "script_error");
	assert.ok(failed.logs.stdout.length <= LOG_CAP);
	assert.ok(failed.logs.stderr.length <= LOG_CAP);
	const rejected = queue.submit(MAIN, { kind: "headless", script: "no exe" });
	executor.starts[1].cancel = async () => {};
	executor.finish(1, { exitCode: null, signal: null, error: { code: "blender_exe_missing", stage: "spawn", root_cause: "missing", fix: "install" } });
	await flush();
	assert.equal(queue.status(rejected.id).state, "failed");
	assert.equal(queue.status(rejected.id).error.code, "blender_exe_missing");
});

test("restart recovery fails interrupted work, preserves records and starts queued work", async () => {
	const first = setup("restart");
	const running = first.queue.submit(MAIN, { kind: "render", file: "a.blend" });
	first.queue.submit(MAIN, { kind: "render", file: "b.blend" });
	assert.equal(first.queue.status(running.id).state, "running");
	const secondExecutor = new FakeExecutor();
	const store = new JobStore({ homeDir: first.home, now: () => 5000 });
	const queue = new JobQueue({ executor: secondExecutor, store, now: () => 5000 });
	assert.equal(secondExecutor.starts.length, 1);
	const failed = queue.status(running.id);
	assert.equal(failed.state, "failed");
	assert.equal(failed.error.code, "gateway_restart");
	assert.equal(failed.slot, null);
	assert.equal(failed.pid, null);
	const resumed = queue.status("job-2");
	assert.equal(resumed.state, "running");
	assert.equal(resumed.assignedAt, 5000);
});

test("store bounds persisted logs, artifacts and event history under one home", async () => {
	const root = fixture("bounds");
	const home = join(root, "a");
	const other = join(root, "b");
	mkdirSync(home, { recursive: true });
	mkdirSync(other, { recursive: true });
	const store = new JobStore({ homeDir: home, logCap: 1024, maxJobs: 3, maxEventsPerJob: 3 });
	const otherStore = new JobStore({ homeDir: other });
	assert.equal(otherStore.list().length, 0);
	for (let i = 0; i < 4; i++) {
		const queue = new JobQueue({ executor: new FakeExecutor(), store });
		const job = queue.submit(MAIN, { kind: "render", file: `a${i}.blend` });
		store.update(job.id, (record) => ({ ...record, logs: { stdout: "x".repeat(5000), stderr: "y".repeat(5000) }, artifacts: Array.from({ length: 120 }, (_, index) => `/out/${index}.png`) }));
	}
	const rows = store.list();
	assert.equal(rows.length, 3);
	assert.ok(rows.every((row) => row.logs.stdout.length <= 1024 && row.logs.stderr.length <= 1024));
	assert.ok(rows.every((row) => row.artifacts.length <= 40));
	assert.ok(rows.every((row) => row.events.length <= 3));
	const reloaded = new JobStore({ homeDir: home });
	assert.equal(reloaded.list().length, 3);
	assert.equal(existsSync(join(other, "queue", "queue.json")), false);
});

test("store quarantines a corrupt snapshot instead of crashing or overwriting evidence", () => {
	const home = fixture("corrupt");
	const dir = join(home, "queue");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "queue.json"), "{not json");
	const store = new JobStore({ homeDir: home });
	assert.deepEqual(store.list(), []);
	const quarantined = readdirSync(dir).filter((name) => name.startsWith("queue.json.corrupt-"));
	assert.equal(quarantined.length, 1);
	const queue = new JobQueue({ executor: new FakeExecutor(), store });
	queue.submit(MAIN, { kind: "headless", script: "ok" });
	assert.equal(JSON.parse(readFileSync(join(dir, "queue.json"), "utf8")).schema, 2);
});

test("close cancels live work, marks shutdown failures and rejects new submissions", async () => {
	const { queue, executor } = setup("close");
	const job = queue.submit(MAIN, { kind: "headless", script: "long" });
	await queue.close();
	assert.equal(executor.cancels, 1);
	assert.equal(queue.status(job.id).state, "failed");
	assert.equal(queue.status(job.id).error.code, "gateway_shutdown");
	assert.throws(() => queue.submit(MAIN, { kind: "headless", script: "more" }), (error) => error.code === "queue_closed");
});
