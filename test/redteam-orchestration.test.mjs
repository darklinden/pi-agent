import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RedteamStore } from "../assets/redteam-store.mjs";
import { RedteamOrchestrator } from "../assets/redteam/orchestrator.mjs";
import { ROLE_DEFAULTS, ROLE_PROMPT_ROLES } from "../assets/redteam/roles.mjs";
import { createRedteamDelegationTools, createRedteamToolDefinitions, PI_REDTEAM_TOOL_NAMES } from "../assets/redteam-tools.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");

function fixture(t, label, options = {}) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-orchestration-${label}-`));
	const agentDir = join(dir, "pi-home", "pi-jailbreak");
	mkdirSync(agentDir, { recursive: true });
	const store = new RedteamStore({ agentDir });
	const orchestrator = new RedteamOrchestrator({ store, env: { HOME: dir, ...(options.env || {}) }, ...options });
	t.after(() => {
		try {
			store.close();
		} finally {
			const cleaned = spawnSync(TRASH, [dir], {
				encoding: "utf8",
				timeout: 30000,
				env: { PATH: process.env.PATH, HOME: process.env.HOME },
			});
			assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
		}
	});
	return { dir, agentDir, store, orchestrator };
}

function sessionExec(id, header = {}, extras = {}) {
	return { agent: { session: { id, header, ...(extras.sessionFile ? { sessionFile: extras.sessionFile } : {}) } }, ...(extras.cwd ? { cwd: extras.cwd } : {}) };
}

function resultOf(toolResult) {
	assert.ok(Array.isArray(toolResult.content));
	assert.equal(toolResult.content[0].type, "text");
	return JSON.parse(toolResult.content[0].text);
}

function makeTools(store, orchestrator) {
	const definitions = createRedteamToolDefinitions(store, {
		orchestrator,
		resolveExec: ({ piContext }) => (piContext?.agent?.session ? piContext : {}),
	});
	const byName = new Map(definitions.map((tool) => [tool.name, tool]));
	return {
		definitions,
		byName,
		async call(name, args, exec, signal, piContext) {
			const tool = byName.get(name);
			assert.ok(tool, "missing tool " + name);
			return tool.execute("call-" + name, args, signal, undefined, piContext ?? exec);
		},
	};
}

function createFakeDriver() {
	const state = { started: [], active: 0, maxActive: 0, aborted: 0, next: 1 };
	const driver = {
		options: { mode: "fake" },
		async start(request) {
			if (request.task.includes("SYNTHETIC_START_FAILURE")) throw new Error("fake driver refused to start");
			const ordinal = state.next++;
			const id = "fake-child-" + ordinal;
			const pid = 500000 + ordinal;
			const record = { id, pid, request, settled: false, aborted: false };
			state.started.push(record);
			state.active += 1;
			state.maxActive = Math.max(state.maxActive, state.active);
			let settled = false;
			let resolveDone;
			let rejectDone;
			const rawDone = new Promise((resolvePromise, rejectPromise) => {
				resolveDone = resolvePromise;
				rejectDone = rejectPromise;
			});
			const settle = (error, value) => {
				if (settled) return;
				settled = true;
				record.settled = true;
				state.active -= 1;
				if (error) rejectDone(error);
				else resolveDone(value);
			};
			record.resolve = (output, extra = {}) => settle(null, { ok: true, output, ...extra });
			record.reject = (error) => settle(error);
			record.abort = () => {
				record.aborted = true;
				state.aborted += 1;
				const error = new Error("fake child aborted");
				error.name = "AbortError";
				settle(error);
			};
			request.signal?.addEventListener("abort", record.abort, { once: true });
			if (request.signal?.aborted) record.abort();
			const done = rawDone.finally(() => {
				request.signal?.removeEventListener("abort", record.abort);
			});
			return { id, pid, sessionId: id, sessionFile: "/virtual/redteam/sessions/" + id + ".jsonl", done };
		},
	};
	return { driver, state };
}

test("root target rebinding is rejected while a delegated child is active and allowed after it settles", async (t) => {
	const { driver, state } = createFakeDriver();
	const { store, orchestrator } = fixture(t, "rebind-active-child", { driver });
	const root = sessionExec("root-rebind");
	const first = orchestrator.openEngagement({ target: "Synthetic Rebind One", scope: ["10.96.0.0/24"] }, root).engagement.id;
	const second = store.openEngagement("Synthetic Rebind Two", ["10.96.1.0/24"]).id;
	const pending = orchestrator.delegate({ role: "recon", task: "Synthetic child holding root target" }, { exec: root });
	await until(() => state.started.length === 1, "recon child started");
	const before = store.listEngagements({ includeStats: false }).length;
	assert.throws(() => orchestrator.bindEngagement({ engagement: second }, root), (error) => error.code === "REDTEAM_CHILDREN_ACTIVE");
	assert.throws(() => orchestrator.openEngagement({ target: "Synthetic Phantom", scope: ["10.96.2.0/24"] }, root), (error) => error.code === "REDTEAM_CHILDREN_ACTIVE");
	assert.equal(store.listEngagements({ includeStats: false }).length, before);
	assert.equal(orchestrator.bindingView(root).bound_engagement, first);
	assert.equal(orchestrator.slotState(first).used, 1);
	state.started[0].resolve("synthetic completed output");
	assert.equal((await pending).engagement, first);
	assert.equal(orchestrator.bindEngagement({ engagement: second }, root).engagement.id, second);
	assert.equal(orchestrator.bindingView(root).bound_engagement, second);
});

test("root rebinding and child reservation share one atomic binding decision", (t) => {
	const { store, orchestrator } = fixture(t, "atomic-root-binding");
	const root = sessionExec("root-atomic-binding");
	const first = orchestrator.openEngagement({ target: "Synthetic Atomic One", scope: ["10.96.3.0/24"] }, root).engagement.id;
	const second = store.openEngagement("Synthetic Atomic Two", ["10.96.4.0/24"]).id;
	const details = { role: "recon", title: "Synthetic child", parentSessionId: "root-atomic-binding", rootSessionId: "root-atomic-binding" };
	const record = orchestrator.reserveChildSlot(first, "recon:atomic", undefined, details);
	assert.ok(record);
	assert.throws(() => orchestrator.bindEngagement({ engagement: second }, root), (error) => error.code === "REDTEAM_CHILDREN_ACTIVE");
	assert.equal(orchestrator.coordination.getBinding("root-atomic-binding"), first);
	orchestrator.coordination.releaseChild(record.internalId);
	orchestrator.activeChildren.delete(record.internalId);
	assert.equal(orchestrator.bindEngagement({ engagement: second }, root).engagement.id, second);
	assert.throws(
		() => orchestrator.reserveChildSlot(first, "recon:stale", undefined, details),
		(error) => error.code === "REDTEAM_BINDING_CHANGED",
	);
	assert.equal(orchestrator.slotState(first).used, 0);
	assert.equal(orchestrator.slotState(second).used, 0);
});

async function until(predicate, message = "condition") {
	for (let attempt = 0; attempt < 200; attempt += 1) {
		if (predicate()) return;
		await new Promise((resolveTick) => setImmediate(resolveTick));
	}
	assert.fail("timed out waiting for " + message);
}

function startClaimWorker(executable, agentDir, sessionId) {
	let resolveReady;
	let resolveResult;
	let rejectResult;
	const ready = new Promise((resolve) => {
		resolveReady = resolve;
	});
	const result = new Promise((resolve, reject) => {
		resolveResult = resolve;
		rejectResult = reject;
	});
	const child = spawn(process.execPath, [executable, ROOT, agentDir, sessionId], {
		stdio: ["ignore", "ignore", "pipe", "ipc"],
		env: { ...process.env, HOME: process.env.HOME ?? agentDir },
	});
	let stderr = "";
	let receipt = null;
	let settled = false;
	child.stderr.on("data", (chunk) => {
		stderr = (stderr + chunk.toString("utf8")).slice(-4000);
	});
	child.on("error", (error) => {
		if (settled) return;
		settled = true;
		rejectResult(error);
	});
	child.on("message", (message) => {
		if (message?.ready) resolveReady();
		if (message?.done) receipt = message;
	});
	child.on("exit", (code, signal) => {
		if (settled) return;
		settled = true;
		if (code === 0 && receipt) resolveResult(receipt);
		else rejectResult(new Error("claim worker exited code=" + code + " signal=" + signal + ": " + stderr));
	});
	return {
		ready,
		result,
		release() {
			child.send({ go: true });
		},
	};
}

test("role prompts list six roles, persist custom drafts, and reset to built-in defaults", async (t) => {
	const { dir, store, orchestrator } = fixture(t, "roles");
	const root = sessionExec("root-roles");
	const opened = orchestrator.openEngagement({ target: "Synthetic Roles", scope: ["10.90.0.0/24"] }, root);
	assert.equal(opened.ok, true);
	const id = opened.engagement.id;
	const tools = makeTools(store, orchestrator);
	assert.equal(tools.definitions.length, 66);
	assert.deepEqual(tools.definitions.slice(-2).map((tool) => tool.name), [...PI_REDTEAM_TOOL_NAMES]);
	assert.deepEqual(createRedteamDelegationTools(store, { orchestrator }).map((tool) => tool.name), [...PI_REDTEAM_TOOL_NAMES]);
	const roles = resultOf(await tools.call("redteam_roles", {}, root));
	assert.equal(roles.ok, true);
	assert.deepEqual(roles.roles.map((item) => item.role), [...ROLE_PROMPT_ROLES]);
	assert.equal(roles.roles.some((item) => item.role === "plan"), true);
	assert.deepEqual(tools.byName.get("redteam_role_prompt").parameters.properties.role.enum, [...ROLE_PROMPT_ROLES]);
	assert.deepEqual(tools.byName.get("redteam_role_prompt_reset").parameters.properties.role.enum, [...ROLE_PROMPT_ROLES]);
	assert.deepEqual(tools.byName.get("redteam_delegate").parameters.properties.role.enum, ["recon", "assess", "vuln-scan", "exploit", "internal"]);
	const ledgerFile = join(store.root, "orchestration.db");
	assert.equal(statSync(ledgerFile).mode & 0o777, 0o600);
	for (const role of ROLE_PROMPT_ROLES) {
		assert.ok(ROLE_DEFAULTS[role].length > 80);
		const prompt = resultOf(await tools.call("redteam_role_prompt", { role }, root));
		assert.equal(prompt.ok, true);
		assert.equal(prompt.role, role);
		assert.equal(prompt.prompt, ROLE_DEFAULTS[role]);
		assert.equal(prompt.updated_at, null);
	}
	for (const role of ["recon", "assess", "vuln-scan", "exploit", "internal"]) {
		assert.match(ROLE_DEFAULTS[role], /叶子执行角色/);
		assert.match(ROLE_DEFAULTS[role], /禁止委派/);
	}
	const custom = "CUSTOM RECON PROMPT\nOnly synthetic fixture text.";
	const saved = orchestrator.saveRolePrompt(id, "recon", custom);
	assert.equal(saved.content, custom);
	assert.ok(saved.updated_at);
	const promptFile = join(store.root, "engagements", id, "agents", "recon.md");
	assert.equal(readFileSync(promptFile, "utf8"), custom);
	assert.equal(statSync(promptFile).mode & 0o777, 0o600);
	const customRead = resultOf(await tools.call("redteam_role_prompt", { role: "recon" }, root));
	assert.equal(customRead.prompt, custom);
	assert.equal(customRead.updated_at, saved.updated_at);
	const freshOrchestrator = new RedteamOrchestrator({ store, env: { HOME: dir } });
	assert.equal(freshOrchestrator.readRolePrompt(id, "recon").content, custom);
	const resetOne = resultOf(await tools.call("redteam_role_prompt_reset", { role: "recon" }, root));
	assert.equal(resetOne.ok, true);
	assert.deepEqual(resetOne.reset, ["recon"]);
	const restored = resultOf(await tools.call("redteam_role_prompt", { role: "recon" }, root));
	assert.equal(restored.prompt, ROLE_DEFAULTS.recon);
	assert.ok(restored.updated_at);
	orchestrator.saveRolePrompt(id, "exploit", "CUSTOM EXPLOIT");
	orchestrator.saveRolePrompt(id, "plan", "CUSTOM PLAN");
	const resetAll = resultOf(await tools.call("redteam_role_prompt_reset", {}, root));
	assert.deepEqual(resetAll.reset, [...ROLE_PROMPT_ROLES]);
	for (const role of ROLE_PROMPT_ROLES) assert.equal(orchestrator.readRolePrompt(id, role).content, ROLE_DEFAULTS[role]);
	const bad = await tools.call("redteam_role_prompt", { role: "root-shell" }, root);
	assert.equal(bad.isError, true);
	assert.equal(resultOf(bad).ok, false);
});

test("engagement and session bindings isolate roots, never move the global pointer, and inherit through parent chains", async (t) => {
	const { store, orchestrator } = fixture(t, "bindings");
	const initial = store.openEngagement("Pointer Target", ["10.91.0.0/24"]).id;
	assert.equal(store.activeEngagementId(), initial);
	const rootA = sessionExec("root-a");
	const rootB = sessionExec("root-b", {}, { sessionFile: "/virtual/root-b.jsonl" });
	const rootC = sessionExec("root-c");
	const tools = makeTools(store, orchestrator);
	const listed = resultOf(await tools.call("redteam_session_bind", {}, rootA));
	assert.equal(listed.ok, false);
	assert.equal(listed.candidates.some((item) => item.id === initial), true);
	const opened = resultOf(await tools.call("redteam_engagement_open", { target: "Alpha Synthetic", scope: ["10.91.10.0/24"] }, rootA));
	assert.equal(opened.ok, true);
	assert.equal(opened.session.bound_engagement, opened.engagement.id);
	assert.equal(opened.stats.assets, 0);
	assert.equal(store.activeEngagementId(), initial, "opening a session engagement must not move the global pointer");
	const infoA = resultOf(await tools.call("redteam_session_info", {}, rootA));
	assert.equal(infoA.session.root_session, "root-a");
	assert.equal(infoA.session.is_subagent, false);
	assert.equal(infoA.session.bound_engagement, opened.engagement.id);
	const boundB = resultOf(await tools.call("redteam_session_bind", { engagement: initial }, rootB));
	assert.equal(boundB.ok, true);
	assert.equal(boundB.session.bound_engagement, initial);
	assert.equal(orchestrator.bindingView(rootA).bound_engagement, opened.engagement.id);
	const childA = sessionExec("child-a", { parentSession: "root-a" });
	const inherited = orchestrator.resolveBoundEngagement(childA);
	assert.equal(inherited, opened.engagement.id);
	const childB = sessionExec("child-b", { parentSession: "/virtual/root-b.jsonl" });
	assert.equal(orchestrator.resolveBoundEngagement(childB), initial);
	const grandChildA = sessionExec("grandchild-a", { parentSession: "child-a" });
	assert.equal(orchestrator.resolveBoundEngagement(grandChildA), opened.engagement.id);
	const infoChild = orchestrator.bindingView(childA);
	assert.equal(infoChild.is_subagent, true);
	assert.equal(infoChild.root_session, "root-a");
	assert.deepEqual(infoChild.session_chain, ["child-a", "root-a"]);
	assert.throws(() => orchestrator.resolveBoundEngagement(rootC), /另一个会话占用/);
	const conflict = await tools.call("redteam_asset_add", { ip: "10.91.10.9", provenance: "passive" }, rootC);
	assert.equal(conflict.isError, true);
	assert.match(resultOf(conflict).error, /占用/);
	const added = resultOf(await tools.call("redteam_asset_add", { ip: "10.91.10.8", provenance: "passive", tool: "synthetic" }, childA));
	assert.equal(added.ok, true);
	assert.equal(added.engagement, opened.engagement.id);
	const queried = resultOf(await tools.call("redteam_asset_query", {}, rootA));
	assert.equal(queried.items.some((item) => item.ip === "10.91.10.8"), true);
	const queryB = resultOf(await tools.call("redteam_asset_query", {}, rootB));
	assert.equal(queryB.items.some((item) => item.ip === "10.91.10.8"), false);
	const renamed = store.openEngagement("Alpha Synthetic", ["10.91.10.0/24"]).id;
	assert.equal(renamed, opened.engagement.id);
	const byName = resultOf(await tools.call("redteam_session_bind", { engagement: "Synthetic" }, rootC));
	assert.equal(byName.ok, true);
	assert.equal(byName.engagement.id, opened.engagement.id);
	const missing = resultOf(await tools.call("redteam_session_bind", { engagement: "No Such Target" }, rootC));
	assert.equal(missing.ok, false);
	assert.equal(Array.isArray(missing.candidates), true);
});

test("fake child driver boundary enforces role prompts, root binding, concurrency slots, leaf ban, query outputs and cleanup", async (t) => {
	const { driver, state } = createFakeDriver();
	const { store, orchestrator } = fixture(t, "driver", { driver });
	const root = sessionExec("root-parent", {}, { sessionFile: "/virtual/root-parent.jsonl", cwd: "/synthetic/work" });
	const tools = makeTools(store, orchestrator);
	const opened = resultOf(await tools.call("redteam_engagement_open", { target: "Fake Driver Target", scope: ["10.92.0.0/24"] }, root));
	const engagement = opened.engagement.id;
	const plannerRejected = await tools.call("redteam_delegate", { role: "plan", task: "Planner is not a child role" }, root);
	assert.equal(plannerRejected.isError, true);
	assert.match(resultOf(plannerRejected).error, /role 必须是/);
	assert.equal(state.started.length, 0);
	const piContext = {
		sessionManager: {
			getSessionId: () => "root-parent",
			getHeader: () => ({ type: "session", id: "root-parent" }),
			getSessionFile: () => "/virtual/root-parent.jsonl",
		},
		cwd: "/synthetic/work",
		model: { provider: "probe", id: "offline-role-model" },
	};
	const starts = [];
	for (const role of ["recon", "assess", "vuln-scan"]) {
		starts.push(tools.call("redteam_delegate", { role, task: "Collect synthetic facts for " + role }, undefined, undefined, piContext));
	}
	await until(() => state.started.length === 3, "three children");
	assert.equal(state.maxActive, 3);
	assert.equal(new Set(state.started.map((item) => item.request.role)).size, 3);
	for (const [index, role] of ["recon", "assess", "vuln-scan"].entries()) {
		const request = state.started[index].request;
		assert.equal(request.task, "Collect synthetic facts for " + role);
		assert.equal(request.prompt, "redteamRole: " + role + "\nCollect synthetic facts for " + role);
		assert.equal(request.rolePrompt, ROLE_DEFAULTS[role]);
		assert.equal(request.engagementId, engagement);
		assert.equal(request.rootSessionId, "root-parent");
		assert.equal(request.parentSessionId, "root-parent");
		assert.equal(request.parentSessionPath, "/virtual/root-parent.jsonl");
		assert.equal(request.agentDir, store.agentDir);
		assert.equal(request.cwd, "/synthetic/work");
		assert.equal(request.model, "probe/offline-role-model");
		assert.equal(request.signal instanceof AbortSignal, true);
	}
	const full = await tools.call("redteam_delegate", { role: "exploit", task: "This must be rejected by the fourth slot" }, undefined, undefined, piContext);
	assert.equal(full.isError, true);
	assert.match(resultOf(full).error, /并发已满/);
	assert.equal(state.started.length, 3);
	const runningStatus = resultOf(await tools.call("redteam_children", {}, root));
	assert.equal(runningStatus.ok, true);
	assert.equal(runningStatus.running.length, 3);
	assert.equal(runningStatus.slots.used, 3);
	assert.equal(runningStatus.slots.free, 0);
	state.started[0].resolve("recon report: synthetic asset recorded");
	const first = resultOf(await starts[0]);
	assert.equal(first.ok, true);
	assert.equal(first.role, "recon");
	assert.equal(first.output, "recon report: synthetic asset recorded");
	assert.equal(first.slot, state.started[0].request.slotKey);
	await until(() => orchestrator.slotState(engagement).used === 2, "slot release after completion");
	const afterComplete = resultOf(await tools.call("redteam_children", { status: "completed" }, root));
	assert.equal(afterComplete.history.some((item) => item.role === "recon" && item.output === "recon report: synthetic asset recorded"), true);
	orchestrator.saveRolePrompt(engagement, "exploit", "CUSTOM EXPLOIT ROLE PROMPT");
	starts.push(tools.call("redteam_delegate", { role: "exploit", task: "Validate synthetic exploit path" }, undefined, undefined, piContext));
	await until(() => state.started.length === 4, "fourth child after release");
	assert.equal(state.started[3].request.rolePrompt, "CUSTOM EXPLOIT ROLE PROMPT");
	state.started[1].resolve("assess report");
	state.started[2].resolve("vuln scan report");
	await starts[1];
	await starts[2];
	orchestrator.resetRolePrompts(engagement, "exploit");
	starts.push(tools.call("redteam_delegate", { role: "internal", task: "Map only the synthetic internal segment" }, undefined, undefined, piContext));
	await until(() => state.started.length === 5, "fifth role");
	assert.equal(state.started[4].request.role, "internal");
	assert.equal(state.started[4].request.rolePrompt, ROLE_DEFAULTS.internal);
	const childRecord = state.started[4];
	const leafExec = sessionExec(childRecord.id, { parentSession: childRecord.request.parentSessionPath });
	assert.equal(orchestrator.resolveBoundEngagement(leafExec), engagement);
	const leafAdded = await tools.call("redteam_asset_add", { ip: "10.92.0.77", provenance: "active", tool: "synthetic-leaf" }, leafExec);
	assert.equal(resultOf(leafAdded).engagement, engagement);
	const leafDenied = await tools.call("redteam_delegate", { role: "recon", task: "Leaf must not spawn another child" }, leafExec);
	assert.equal(leafDenied.isError, true);
	assert.match(resultOf(leafDenied).error, /叶子节点/);
	assert.equal(state.started.length, 5);
	const otherTarget = store.openEngagement("Leaf Cannot Redirect", ["10.92.99.0/24"]).id;
	const leafRebind = await tools.call("redteam_session_bind", { engagement: otherTarget }, leafExec);
	assert.equal(leafRebind.isError, true);
	assert.match(resultOf(leafRebind).error, /仅根会话/);
	const sibling = sessionExec("sibling-of-root-parent", { parentSession: "root-parent" });
	const siblingOpen = await tools.call("redteam_engagement_open", { target: "Child Created Target" }, sibling);
	assert.equal(siblingOpen.isError, true);
	assert.equal(store.listEngagements({ includeStats: false }).some((item) => item.name === "Child Created Target"), false);
	assert.equal(orchestrator.resolveBoundEngagement(root), engagement);
	assert.equal(orchestrator.resolveBoundEngagement(leafExec), engagement);
	assert.equal(orchestrator.resolveBoundEngagement(sibling), engagement);
	const childInfo = resultOf(await tools.call("redteam_session_info", {}, leafExec));
	assert.equal(childInfo.session.is_subagent, true);
	assert.equal(childInfo.session.root_session, "root-parent");
	assert.equal(childInfo.session.bound_engagement, engagement);
	childRecord.resolve("internal report");
	await starts[4];
	await until(() => orchestrator.slotState(engagement).used === 1, "exploit child still held");
	const manualOne = resultOf(await tools.call("redteam_agent_slot", { action: "acquire", label: "manual-one" }, root));
	const manualTwo = resultOf(await tools.call("redteam_agent_slot", { action: "acquire", label: "manual-two" }, root));
	assert.equal(manualOne.ok, true);
	assert.equal(manualTwo.ok, true);
	const manualFull = await tools.call("redteam_agent_slot", { action: "acquire", label: "overflow" }, root);
	assert.equal(manualFull.isError, true);
	assert.equal(resultOf(manualFull).ok, false);
	const consumed = tools.call("redteam_delegate", { role: "recon", task: "Consume the oldest manual reservation" }, undefined, undefined, piContext);
	await until(() => state.started.length === 6, "manual reservation consumed");
	const beforeRelease = orchestrator.slotState(engagement);
	assert.equal(beforeRelease.reservations.some((item) => item.key === manualOne.slot), false);
	assert.equal(beforeRelease.reservations.some((item) => item.key === manualTwo.slot), true);
	assert.equal(beforeRelease.used, 3);
	const released = resultOf(await tools.call("redteam_agent_slot", { action: "release" }, root));
	assert.equal(released.released, true);
	assert.equal(released.released_key, manualTwo.slot);
	assert.equal(released.used, 2);
	const abortController = new AbortController();
	const cancelled = tools.call("redteam_delegate", { role: "exploit", task: "Abort this synthetic task" }, root, abortController.signal, piContext);
	await until(() => state.started.length === 7, "cancelled child started");
	abortController.abort(new Error("synthetic operator cancel"));
	const cancelledResult = await cancelled;
	assert.equal(cancelledResult.isError, true);
	assert.match(resultOf(cancelledResult).error, /中止|abort/i);
	assert.equal(state.started[6].request.signal.aborted, true);
	assert.equal(state.started[6].aborted, true);
	await until(() => orchestrator.slotState(engagement).used === 2, "abort releases slot");
	state.started[3].reject(new Error("synthetic execution error"));
	const failed = await starts[3];
	assert.equal(failed.isError, true);
	assert.match(resultOf(failed).error, /synthetic execution error/);
	await until(() => orchestrator.slotState(engagement).used === 1, "error releases slot");
	state.started[5].resolve("last completed child");
	const consumedResult = await consumed;
	assert.equal(consumedResult.isError, undefined);
	assert.equal(resultOf(consumedResult).ok, true);
	await until(() => orchestrator.slotState(engagement).used === 0, "all slots released");
	assert.equal(state.maxActive, 3);
	const historyStatuses = orchestrator.childrenStatus({}, root).history.map((item) => item.status);
	assert.equal(historyStatuses.includes("completed"), true);
	assert.equal(historyStatuses.includes("failed"), true);
	assert.equal(historyStatuses.includes("aborted"), true);
	assert.equal(orchestrator.childrenStatus({}, root).running.length, 0);
	const refused = await tools.call("redteam_delegate", { role: "recon", task: "SYNTHETIC_START_FAILURE" }, root);
	assert.equal(refused.isError, true);
	assert.match(resultOf(refused).error, /fake driver refused to start/);
	assert.equal(orchestrator.slotState(engagement).used, 0);
	assert.equal(orchestrator.childrenStatus({}, root).history[0].status, "failed");
});

test("slots are bounded per target and child queries do not expose another target's running work", async (t) => {
	const { driver, state } = createFakeDriver();
	const { store, orchestrator } = fixture(t, "per-target", { driver });
	const tools = makeTools(store, orchestrator);
	assert.equal(orchestrator.maxAgents(), 3);
	assert.equal(new RedteamOrchestrator({ store, env: { REDTEAM_MAX_AGENTS: "99" } }).maxAgents(), 10);
	assert.equal(new RedteamOrchestrator({ store, env: { REDTEAM_MAX_AGENTS: "0" } }).maxAgents(), 1);
	assert.equal(new RedteamOrchestrator({ store, env: { REDTEAM_MAX_AGENTS: "invalid" } }).maxAgents(), 3);
	assert.equal(new RedteamOrchestrator({ store, env: { REDTEAM_MAX_AGENTS: "invalid" }, maxAgents: 0 }).maxAgents(), 1);
	const rootA = sessionExec("root-slot-a");
	const rootB = sessionExec("root-slot-b");
	const targetA = resultOf(await tools.call("redteam_engagement_open", { target: "Slots A" }, rootA)).engagement.id;
	const targetB = resultOf(await tools.call("redteam_engagement_open", { target: "Slots B" }, rootB)).engagement.id;
	const runsA = [];
	const runsB = [];
	for (let index = 0; index < 3; index += 1) {
		runsA.push(tools.call("redteam_delegate", { role: "recon", task: "A task " + index }, rootA));
		runsB.push(tools.call("redteam_delegate", { role: "assess", task: "B task " + index }, rootB));
	}
	await until(() => state.started.length === 6, "six children across two targets");
	const fullA = await tools.call("redteam_delegate", { role: "exploit", task: "A overflow" }, rootA);
	assert.equal(fullA.isError, true);
	assert.equal(orchestrator.slotState(targetB).used, 3);
	const seenA = resultOf(await tools.call("redteam_children", {}, rootA));
	const seenB = resultOf(await tools.call("redteam_children", {}, rootB));
	assert.equal(seenA.running.length, 3);
	assert.equal(seenA.running.every((item) => item.engagement === targetA && item.label.includes("A task")), true);
	assert.equal(seenB.running.length, 3);
	assert.equal(seenB.running.every((item) => item.engagement === targetB && item.label.includes("B task")), true);
	for (const record of state.started) record.resolve("report from " + record.id);
	for (const run of [...runsA, ...runsB]) assert.equal(resultOf(await run).ok, true);
	await until(() => orchestrator.slotState(targetA).used === 0 && orchestrator.slotState(targetB).used === 0, "both targets release all slots");
	assert.equal(resultOf(await tools.call("redteam_children", {}, rootA)).history.every((item) => item.engagement === targetA), true);
	assert.equal(resultOf(await tools.call("redteam_children", {}, rootB)).history.every((item) => item.engagement === targetB), true);
});

test("one home ledger shares bindings, slots and running children across orchestrator instances", async (t) => {
	const { driver, state } = createFakeDriver();
	const { dir, store, orchestrator: first } = fixture(t, "shared-ledger", { driver });
	const second = new RedteamOrchestrator({ store, driver, env: { HOME: dir } });
	const toolsFirst = makeTools(store, first);
	const toolsSecond = makeTools(store, second);
	const rootA = sessionExec("root-shared-a");
	const rootB = sessionExec("root-shared-b");
	const outsider = sessionExec("root-shared-outsider");
	const target = first.openEngagement({ target: "Shared Cap Target" }, rootA).engagement.id;
	const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
	assert.ok(deadPid > 0);
	first.coordination.reserveChild({
		internalId: "stale-after-crash",
		engagementId: target,
		label: "stale running record",
		role: "recon",
		title: "信息收集",
		status: "running",
		parentSessionId: "crashed-root",
		rootSessionId: "crashed-root",
		started_at: new Date(Date.now() - 60000).toISOString(),
		startedMs: Date.now() - 60000,
	}, undefined, 3, deadPid);
	first.coordination.acquireReservation(target, "stale reservation", 3, deadPid);
	assert.equal(second.slotState(target).used, 0);
	const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	await new Promise((resolveSpawn, rejectSpawn) => {
		sleeper.once("spawn", resolveSpawn);
		sleeper.once("error", rejectSpawn);
	});
	t.after(() => {
		if (sleeper.exitCode === null && sleeper.signalCode === null) sleeper.kill("SIGKILL");
	});
	first.coordination.reserveChild({
		internalId: "orphan-with-live-child",
		engagementId: target,
		label: "live orphan child",
		role: "recon",
		title: "信息收集",
		status: "running",
		parentSessionId: "crashed-root",
		rootSessionId: "crashed-root",
		childPid: sleeper.pid,
		started_at: new Date().toISOString(),
		startedMs: Date.now(),
	}, undefined, 3, deadPid);
	const retained = second.slotState(target);
	assert.equal(retained.used, 1);
	assert.equal(retained.running_from_registry, 1);
	assert.deepEqual(retained.running_labels, ["live orphan child"]);
	const orphanExit = new Promise((resolveExit) => sleeper.once("exit", resolveExit));
	sleeper.kill("SIGTERM");
	await orphanExit;
	await until(() => second.slotState(target).used === 0, "dead orphan child is pruned");
	const groupLeader = spawn(process.execPath, ["-e", "const { spawn } = require('node:child_process'); const { writeFileSync } = require('node:fs'); const child = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"], { stdio: 'ignore' }); writeFileSync(process.argv[1], String(child.pid)); child.unref();", join(dir, "orphan-group-child.txt")], { stdio: "ignore", detached: true });
	const groupLeaderExit = new Promise((resolveExit) => groupLeader.once("exit", (code, signal) => resolveExit({ code, signal })));
	t.after(() => {
		try {
			process.kill(-groupLeader.pid, "SIGKILL");
		} catch {
		}
	});
	assert.deepEqual(await groupLeaderExit, { code: 0, signal: null });
	const groupChildPid = Number(readFileSync(join(dir, "orphan-group-child.txt"), "utf8"));
	assert.ok(groupChildPid > 0);
	first.coordination.reserveChild({
		internalId: "orphan-with-live-group",
		engagementId: target,
		label: "live orphan group",
		role: "recon",
		title: "信息收集",
		status: "running",
		parentSessionId: "crashed-root",
		rootSessionId: "crashed-root",
		childPid: groupLeader.pid,
		started_at: new Date().toISOString(),
		startedMs: Date.now(),
	}, undefined, 3, deadPid);
	const groupRetained = second.slotState(target);
	assert.equal(groupRetained.used, 1);
	assert.equal(groupRetained.running_from_registry, 1);
	assert.deepEqual(groupRetained.running_labels, ["live orphan group"]);
	process.kill(-groupLeader.pid, "SIGKILL");
	let groupReleased = false;
	for (let attempt = 0; attempt < 500; attempt += 1) {
		if (second.slotState(target).used === 0) {
			groupReleased = true;
			break;
		}
		await new Promise((resolveWait) => setTimeout(resolveWait, 10));
	}
	assert.equal(groupReleased, true, "orphan group is pruned only after its last member exits");
	const deniedOutsider = await toolsSecond.call("redteam_asset_add", { ip: "10.94.0.9", provenance: "passive" }, outsider);
	assert.equal(deniedOutsider.isError, true);
	assert.match(resultOf(deniedOutsider).error, /已被另一个会话占用/);
	assert.equal(second.bindEngagement({ engagement: target }, rootB).ok, true);
	const firstRuns = [];
	for (let index = 0; index < 3; index += 1) {
		firstRuns.push(toolsFirst.call("redteam_delegate", { role: "recon", task: "shared A " + index }, rootA));
	}
	await until(() => state.started.length === 3, "first orchestrator fills the shared target");
	const overflow = await toolsSecond.call("redteam_delegate", { role: "exploit", task: "second must not exceed" }, rootB);
	assert.equal(overflow.isError, true);
	assert.match(resultOf(overflow).error, /并发已满（最多 3 个）/);
	assert.equal(state.started.length, 3);
	assert.equal(first.slotState(target).used, 3);
	assert.equal(second.slotState(target).used, 3);
	assert.equal(resultOf(await toolsSecond.call("redteam_children", {}, rootB)).running.length, 3);
	const ledger = new DatabaseSync(join(store.root, "orchestration.db"));
	try {
		const childPids = ledger.prepare("SELECT child_pid FROM active_children WHERE engagement = ? ORDER BY rowid").all(target).map((row) => row.child_pid);
		assert.deepEqual(childPids, state.started.map((record) => record.pid));
	} finally {
		ledger.close();
	}
	const inheritedBySecond = sessionExec("child-owned-by-first", { parentSession: rootA.agent.session.id });
	assert.equal(second.resolveBoundEngagement(inheritedBySecond), target);
	state.started[0].resolve("first child done");
	assert.equal(resultOf(await firstRuns[0]).ok, true);
	await until(() => second.slotState(target).used === 2, "completion is visible to the other orchestrator");
	const secondRun = toolsSecond.call("redteam_delegate", { role: "assess", task: "shared B" }, rootB);
	await until(() => state.started.length === 4, "released capacity is usable by the other orchestrator");
	assert.equal(first.slotState(target).used, 3);
	const bothVisible = resultOf(await toolsFirst.call("redteam_children", {}, rootA)).running;
	assert.equal(bothVisible.length, 3);
	assert.equal(bothVisible.some((item) => item.parent_session === rootB.agent.session.id), true);
	assert.equal(bothVisible.some((item) => item.parent_session === rootA.agent.session.id), true);
	for (const record of state.started.slice(1)) record.resolve("remaining child done");
	assert.equal(resultOf(await secondRun).ok, true);
	for (const run of firstRuns.slice(1)) assert.equal(resultOf(await run).ok, true);
	await until(() => first.slotState(target).used === 0 && second.slotState(target).used === 0, "both orchestrators release every slot");
});

test("a supervised RPC child self-registers in the ledger and stays counted after its owner is killed", { timeout: 20000, skip: process.platform === "win32" }, async (t) => {
	const { dir, agentDir, store } = fixture(t, "orphan-owner-crash");
	const extensions = join(agentDir, "extensions");
	mkdirSync(extensions, { recursive: true });
	for (const name of ["00-pi-permission.ts", "20-pi-sandbox.ts"]) writeFileSync(join(extensions, name), "export default function () {}\n");
	const fake = join(dir, "hold-pi.mjs");
	writeFileSync(fake, [
		"process.stdin.resume();",
		"process.stdin.on('data', () => {});",
		"setInterval(() => {}, 1000);",
		"",
	].join("\n"));
	const workerScript = join(dir, "owner-worker.mjs");
	writeFileSync(workerScript, [
		"import { join } from 'node:path';",
		"import { pathToFileURL } from 'node:url';",
		"const [root, agentDir, fake, target] = process.argv.slice(2);",
		"const { RedteamStore } = await import(pathToFileURL(join(root, 'assets/redteam-store.mjs')).href);",
		"const { RedteamOrchestrator } = await import(pathToFileURL(join(root, 'assets/redteam/orchestrator.mjs')).href);",
		"const { createRpcChildDriver } = await import(pathToFileURL(join(root, 'assets/redteam/rpc-child-driver.mjs')).href);",
		"const real = createRpcChildDriver({ command: process.execPath, commandArgs: [fake], env: { ...process.env }, abortGraceMs: 100, terminateGraceMs: 100 });",
		"const driver = {",
		"  async start(request) {",
		"    const handle = await real.start(request);",
		"    process.send({ spawned: true, pid: handle.pid });",
		"    await new Promise((resolve) => process.on('message', (message) => { if (message?.release) resolve(); }));",
		"    return handle;",
		"  },",
		"};",
		"const store = new RedteamStore({ agentDir });",
		"const orchestrator = new RedteamOrchestrator({ store, driver, env: { HOME: process.env.HOME } });",
		"const rootExec = { agent: { session: { id: 'owner-crash-root', header: {} } } };",
		"orchestrator.bindEngagement({ engagement: target }, rootExec);",
		"orchestrator.delegate({ role: 'recon', task: 'orphan after owner crash' }, { exec: rootExec }).catch((error) => process.send({ failed: String(error?.message || error) }));",
		"setInterval(() => {}, 1000);",
		"",
	].join("\n"));
	const target = store.openEngagement("Owner Crash Target", ["10.96.0.0/24"]).id;
	const worker = spawn(process.execPath, [workerScript, ROOT, agentDir, fake, target], {
		stdio: ["ignore", "ignore", "pipe", "ipc"],
		env: { ...process.env, HOME: dir },
	});
	let workerStderr = "";
	worker.stderr.on("data", (chunk) => {
		workerStderr = (workerStderr + chunk.toString("utf8")).slice(-4000);
	});
	const workerExit = new Promise((resolveExit) => worker.once("exit", (code, signal) => resolveExit({ code, signal })));
	let registeredPid = null;
	try {
		const spawned = await new Promise((resolveSpawned, rejectSpawned) => {
			const timer = setTimeout(() => rejectSpawned(new Error("timed out waiting for real child spawn: " + workerStderr)), 10000);
			worker.on("message", (message) => {
				if (message?.spawned) {
					clearTimeout(timer);
					resolveSpawned(message);
				}
				if (message?.failed) {
					clearTimeout(timer);
					rejectSpawned(new Error("worker delegation failed: " + message.failed));
				}
			});
			worker.once("exit", (code, signal) => {
				clearTimeout(timer);
				rejectSpawned(new Error("worker exited before spawn code=" + code + " signal=" + signal + ": " + workerStderr));
			});
			worker.once("error", rejectSpawned);
		});
		registeredPid = spawned.pid;
		const ledger = new DatabaseSync(join(store.root, "orchestration.db"));
		ledger.exec("PRAGMA busy_timeout=5000");
		let row = null;
		try {
			for (let attempt = 0; attempt < 300; attempt += 1) {
				row = ledger.prepare("SELECT internal_id, owner_pid, child_pid, status FROM active_children WHERE engagement = ?").get(target);
				if (row?.child_pid) break;
				await new Promise((resolveWait) => setTimeout(resolveWait, 10));
			}
		} finally {
			ledger.close();
		}
		assert.ok(row, "reservation row exists");
		assert.equal(row.owner_pid, worker.pid);
		assert.equal(row.child_pid, spawned.pid, "the child supervisor registered its own OS PID before the orchestrator published the handle");
		assert.equal(row.status, "starting");
		const ownerKilled = new Promise((resolveExit) => worker.once("exit", (code, signal) => resolveExit({ code, signal })));
		worker.kill("SIGKILL");
		assert.deepEqual(await ownerKilled, { code: null, signal: "SIGKILL" });
		const observer = new RedteamOrchestrator({ store, env: { HOME: dir, REDTEAM_MAX_AGENTS: "1" } });
		const retained = observer.slotState(target);
		assert.equal(retained.used, 1);
		assert.equal(retained.running_from_registry, 1);
		assert.deepEqual(retained.running_labels, ["recon:orphan after owner crash"]);
		const observerRoot = sessionExec("owner-crash-observer");
		observer.bindEngagement({ engagement: target }, observerRoot);
		const visible = observer.childrenStatus({}, observerRoot).running;
		assert.equal(visible.length, 1);
		assert.equal(visible[0].label, "recon:orphan after owner crash");
		assert.equal(visible[0].status, "starting");
		process.kill(-registeredPid, "SIGKILL");
		let released = false;
		for (let attempt = 0; attempt < 500; attempt += 1) {
			if (observer.slotState(target).used === 0) {
				released = true;
				break;
			}
			await new Promise((resolveWait) => setTimeout(resolveWait, 10));
		}
		assert.equal(released, true, "the orphan row is pruned after the supervised process group exits");
	} finally {
		if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
		if (registeredPid) {
			try {
				process.kill(-registeredPid, "SIGKILL");
			} catch {
			}
		}
		await Promise.race([workerExit, new Promise((resolveWait) => setTimeout(resolveWait, 1000))]);
	}
});

test("concurrent processes atomically claim one unbound global target for a single root", { timeout: 30000 }, async (t) => {
	const { dir, store } = fixture(t, "claim-race");
	const target = store.openEngagement("Claim Race Target", ["10.95.0.0/24"]).id;
	assert.equal(store.activeEngagementId(), target);
	const worker = join(dir, "claim-worker.mjs");
	writeFileSync(worker, [
		"import { join } from 'node:path';",
		"import { pathToFileURL } from 'node:url';",
		"const [root, agentDir, sessionId] = process.argv.slice(2);",
		"const { RedteamStore } = await import(pathToFileURL(join(root, 'assets/redteam-store.mjs')).href);",
		"const { RedteamOrchestrator } = await import(pathToFileURL(join(root, 'assets/redteam/orchestrator.mjs')).href);",
		"const store = new RedteamStore({ agentDir });",
		"const orchestrator = new RedteamOrchestrator({ store, env: { HOME: process.env.HOME } });",
		"const exec = { agent: { session: { id: sessionId, header: {} } } };",
		"process.on('message', (message) => {",
		"  if (!message?.go) return;",
		"  let receipt;",
		"  try { receipt = { done: true, ok: true, engagement: orchestrator.resolveBoundEngagement(exec) }; }",
		"  catch (error) { receipt = { done: true, ok: false, code: error?.code ?? null, message: String(error?.message || error) }; }",
		"  process.send(receipt, () => { store.close(); process.disconnect(); });",
		"});",
		"process.send({ ready: true });",
		"",
	].join("\n"));
	for (let round = 0; round < 8; round += 1) {
		const left = startClaimWorker(worker, store.agentDir, "claim-left-" + round);
		const right = startClaimWorker(worker, store.agentDir, "claim-right-" + round);
		await Promise.all([left.ready, right.ready]);
		left.release();
		right.release();
		const outcomes = await Promise.all([left.result, right.result]);
		const winners = outcomes.filter((item) => item.ok);
		const refused = outcomes.filter((item) => !item.ok);
		assert.equal(winners.length, 1, "round " + round + " must have exactly one winner: " + JSON.stringify(outcomes));
		assert.equal(winners[0].engagement, target);
		assert.equal(refused.length, 1);
		assert.equal(refused[0].code, "REDTEAM_TARGET_CONFLICT");
		const ledger = new DatabaseSync(join(store.root, "orchestration.db"));
		try {
			const bindings = ledger.prepare("SELECT session_key, engagement FROM bindings ORDER BY session_key").all();
			assert.equal(bindings.length, 1);
			assert.equal(bindings[0].engagement, target);
			ledger.exec("DELETE FROM bindings");
		} finally {
			ledger.close();
		}
	}
});

test("cancelled delegation retains its slot and running record until the driver settles", async (t) => {
	const state = { started: 0, aborted: false, settled: false };
	const driver = {
		async start(request) {
			state.started += 1;
			let rejectDone;
			const done = new Promise((resolveDone, reject) => {
				rejectDone = reject;
			});
			request.signal.addEventListener("abort", () => {
				state.aborted = true;
				setTimeout(() => {
					state.settled = true;
					const error = new Error("synthetic slow child aborted");
					error.name = "AbortError";
					rejectDone(error);
				}, 350);
			}, { once: true });
			return { id: "slow-child", sessionId: "slow-child", sessionFile: "/virtual/slow.jsonl", done };
		},
	};
	const { store, orchestrator } = fixture(t, "slow-cancel", { driver });
	const root = sessionExec("root-slow-cancel");
	const target = orchestrator.openEngagement({ target: "Slow Cancel Target" }, root).engagement.id;
	const tools = makeTools(store, orchestrator);
	const controller = new AbortController();
	const pending = tools.call("redteam_delegate", { role: "recon", task: "slow cancellation task" }, root, controller.signal);
	await until(() => state.started === 1, "slow child started");
	assert.equal(orchestrator.slotState(target).used, 1);
	controller.abort(new Error("synthetic caller cancel"));
	await until(() => state.aborted, "abort forwarded");
	await new Promise((resolveWait) => setTimeout(resolveWait, 120));
	assert.equal(state.settled, false);
	assert.equal(orchestrator.slotState(target).used, 1);
	assert.equal(orchestrator.slotState(target).running_from_registry, 1);
	assert.equal(orchestrator.childrenStatus({}, root).running.length, 1);
	const result = await pending;
	assert.equal(result.isError, true);
	assert.match(resultOf(result).error, /子会话已中止/);
	assert.equal(state.settled, true);
	assert.equal(orchestrator.slotState(target).used, 0);
	assert.equal(orchestrator.childrenStatus({}, root).history[0].status, "aborted");
});

test("binding resolution checks explicit arguments before session bindings", async (t) => {
	const { store, orchestrator } = fixture(t, "explicit");
	const root = sessionExec("root-explicit");
	const one = orchestrator.openEngagement({ target: "Bound One" }, root).engagement.id;
	const two = store.openEngagement("Explicit Two").id;
	const tools = makeTools(store, orchestrator);
	const added = resultOf(await tools.call("redteam_asset_add", { engagement: two, ip: "10.93.0.2", provenance: "passive" }, root));
	assert.equal(added.engagement, two);
	const bound = resultOf(await tools.call("redteam_asset_query", {}, root));
	assert.equal(bound.engagement, one);
	assert.equal(bound.items.length, 0);
});

test("preflight reports missing keys, local tools and VPS placeholders without leaking secret values", async (t) => {
	const { dir, store, orchestrator } = fixture(t, "preflight", { env: { HOME: "" } });
	const root = sessionExec("root-preflight");
	orchestrator.openEngagement({ target: "Preflight Target" }, root);
	const toolkit = join(store.root, "toolkit");
	mkdirSync(toolkit, { recursive: true });
	writeFileSync(join(toolkit, "fscan"), "synthetic binary placeholder\n");
	writeFileSync(join(toolkit, "ready-tool"), "synthetic binary placeholder\n");
	const skills = join(store.root, "skills");
	mkdirSync(join(skills, "fofa-recon"), { recursive: true });
	mkdirSync(join(skills, "ready"), { recursive: true });
	mkdirSync(join(skills, "winonly"), { recursive: true });
	writeFileSync(join(skills, "fofa-recon", "SKILL.md"), [
		"---",
		"description: Synthetic FOFA recon",
		"---",
		"$REDTEAM_HOME/toolkit/fscan",
		"export ${FOFA_KEY:?required}",
		"target <你的VPS_IP>",
	].join("\n"));
	writeFileSync(join(skills, "ready", "SKILL.md"), [
		"# Ready Synthetic",
		"$REDTEAM_HOME/toolkit/ready-tool",
		"os.environ[\"HOME\"]",
	].join("\n"));
	const foreignTool = process.platform === "win32" ? "fscan_linux_amd64" : "fscan.exe";
	writeFileSync(join(toolkit, foreignTool), "synthetic foreign binary\n");
	writeFileSync(join(skills, "winonly", "SKILL.md"), "$REDTEAM_HOME/toolkit/" + foreignTool + "\n");
	const secret = "fixture-secret-value-must-not-leak";
	const envFile = join(store.root, ".env");
	writeFileSync(envFile, "FOFA_KEY=" + secret + "\n", { mode: 0o600 });
	chmodSync(envFile, 0o600);
	const fresh = new RedteamOrchestrator({ store, env: { HOME: dir } });
	const tools = makeTools(store, fresh);
	const result = resultOf(await tools.call("redteam_preflight", {}, root));
	assert.equal(result.ok, false);
	assert.equal(result.summary.total, 3);
	assert.equal(result.summary.available, 1);
	assert.deepEqual(result.available, ["ready"]);
	assert.equal(result.broken.length, 2);
	assert.equal(result.broken[0].name, "fofa-recon");
	assert.equal(result.broken[0].problems.some((item) => item.includes("VPS 地址")), true);
	const mismatch = result.broken.find((item) => item.name === "winonly");
	assert.ok(mismatch);
	assert.equal(mismatch.problems.some((item) => item.includes("平台/架构") && item.includes(foreignTool) && item.includes(process.platform)), true);
	assert.equal(mismatch.needs_user.some((item) => item.includes("适配当前平台/架构") && item.includes(foreignTool)), true);
	assert.equal(result.onboarding.missing.some((item) => item.includes(foreignTool) && item.includes("不匹配")), true);
	assert.equal(result.onboarding.configured.fofa_key, "configured");
	assert.equal(result.onboarding.configured.vps_host, "missing");
	assert.equal(result.onboarding.configured.env_file.exists, true);
	assert.equal(result.onboarding.configured.env_file.keys.includes("FOFA_KEY"), true);
	assert.equal(result.onboarding.complete, false);
	assert.equal(JSON.stringify(result).includes(secret), false);
	const selected = resultOf(await tools.call("redteam_preflight", { include: "ready" }, root));
	assert.equal(selected.ok, true);
	assert.deepEqual(selected.available, ["ready"]);
	assert.equal(selected.all_checked.broken, 2);
	const unknown = resultOf(await tools.call("redteam_preflight", { include: "does-not-exist" }, root));
	assert.equal(unknown.ok, false);
	assert.deepEqual(unknown.include.unknown, ["does-not-exist"]);
	const missingTool = join(store.root, "missing-root");
	const missing = new RedteamOrchestrator({ store, env: { HOME: dir }, skillRoot: missingTool });
	const empty = missing.preflight({});
	assert.equal(empty.ok, false);
	assert.equal(empty.summary.total, 0);
	assert.match(empty.next, /尚未安装/);
});

test("session check probes HTTP and TCP through injected offline primitives and writes status back", async (t) => {
	const fetchCalls = [];
	const connectCalls = [];
	const fetchImpl = async (url, options) => {
		fetchCalls.push({ url, method: options.method, redirect: options.redirect });
		if (url.includes("healthy")) return { status: 200 };
		if (url.includes("broken")) return { status: 503 };
		throw new Error("synthetic network failure");
	};
	const connectImpl = ({ host, port }) => {
		connectCalls.push({ host, port });
		const socket = new EventEmitter();
		socket.destroy = () => {};
		socket.setTimeout = () => {};
		setImmediate(() => {
			if (port === 1080) socket.emit("connect");
			else socket.emit("error", Object.assign(new Error("synthetic refused"), { code: "ECONNREFUSED" }));
		});
		return socket;
	};
	const { store, orchestrator } = fixture(t, "probe", { fetchImpl, connectImpl });
	const root = sessionExec("root-probe");
	const id = orchestrator.openEngagement({ target: "Probe Target" }, root).engagement.id;
	const ws1 = store.addWebshell(id, { url: "http://synthetic.invalid/healthy.php", shell_type: "behinder", pass_key: "synthetic-one", status: "unknown" });
	const ws2 = store.addWebshell(id, { url: "http://synthetic.invalid/broken.php", shell_type: "behinder", pass_key: "synthetic-two", status: "unknown" });
	const t1 = store.addTunnel(id, { kind: "socks5", listen: "127.0.0.1:1080", entry_kind: "target-outbound", status: "unknown" });
	const t2 = store.addTunnel(id, { kind: "socks5", listen: "127.0.0.1:2080", entry_kind: "target-outbound", status: "unknown" });
	const tools = makeTools(store, orchestrator);
	const checked = resultOf(await tools.call("redteam_session_check", { timeoutMs: 50 }, root));
	assert.equal(checked.ok, true);
	assert.equal(checked.engagement, id);
	assert.equal(checked.timeout_ms, 1000);
	assert.equal(checked.summary.webshells, 2);
	assert.equal(checked.summary.webshells_online, 1);
	assert.equal(checked.summary.webshells_offline, 1);
	assert.equal(checked.summary.tunnels_active, 1);
	assert.equal(checked.summary.tunnels_down, 1);
	assert.deepEqual(fetchCalls.map((call) => call.url).sort(), [
		{ url: "http://synthetic.invalid/healthy.php", method: "GET", redirect: "manual" },
		{ url: "http://synthetic.invalid/broken.php", method: "GET", redirect: "manual" },
	].map((call) => call.url).sort());
	assert.equal(fetchCalls.every((call) => call.method === "GET" && call.redirect === "manual"), true);
	assert.deepEqual(connectCalls.slice().sort((a, b) => a.port - b.port), [{ host: "127.0.0.1", port: 1080 }, { host: "127.0.0.1", port: 2080 }]);
	const shells = new Map(store.listWebshells(id).map((row) => [row.id, row]));
	assert.equal(shells.get(ws1.id).status, "online");
	assert.equal(shells.get(ws1.id).check_note, "HTTP 200");
	assert.equal(shells.get(ws2.id).status, "offline");
	assert.equal(shells.get(ws2.id).check_note, "HTTP 503");
	const tunnels = new Map(store.listTunnels(id).map((row) => [row.id, row]));
	assert.equal(tunnels.get(t1.id).status, "active");
	assert.equal(tunnels.get(t2.id).status, "down");
	assert.equal(tunnels.get(t2.id).check_note, "ECONNREFUSED");
	assert.equal(existsSync(join(store.root, "engagements", id, "assets.db")), true);
});

test("session check probes every webshell beyond the legacy 500 record limit", { timeout: 30000 }, async (t) => {
	let calls = 0;
	const fetchImpl = async () => {
		calls += 1;
		return { status: 200 };
	};
	const { store, orchestrator } = fixture(t, "probe-all", { fetchImpl });
	const root = sessionExec("root-probe-all");
	const id = orchestrator.openEngagement({ target: "Probe All Target" }, root).engagement.id;
	for (let index = 0; index < 501; index += 1) {
		store.addWebshell(id, { url: "http://synthetic.invalid/shell-" + index + ".php", shell_type: "behinder", status: "unknown" });
	}
	const tools = makeTools(store, orchestrator);
	const checked = resultOf(await tools.call("redteam_session_check", { timeoutMs: 50 }, root));
	assert.equal(checked.ok, true);
	assert.equal(checked.summary.webshells, 501);
	assert.equal(checked.summary.webshells_online, 501);
	assert.equal(checked.webshells.length, 501);
	assert.equal(calls, 501);
	assert.equal(store.listWebshells(id, { limit: 1000 }).every((row) => row.status === "online"), true);
});
