import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import { GRANT_TTL_MS, OWNER_TTL_MS, SessionRegistry, parseScope, scopesCover, scopesOverlap } from "../assets/blender/session.mjs";
import { createBlenderSessionTool } from "../assets/blender/session-tool.mjs";
import { TXN_OPS } from "../assets/blender/txn.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const running = new Set();

after(async () => {
	for (const gateway of [...running]) await gateway.stop();
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-session-${label}-`));
	fixtures.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome };
}

function makeGateway(paths, options = {}) {
	const gateway = createBlenderGateway({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		...options,
	});
	running.add(gateway);
	return gateway;
}

async function waitFor(predicate, { timeout = 2500, interval = 10, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	let lastError;
	while (Date.now() < deadline) {
		try {
			const value = await predicate();
			if (value) return value;
		} catch (error) {
			lastError = error;
		}
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
	throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function dial(port) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/addon`);
	const addon = { ws, messages: [], closed: null, onMessage: null };
	ws.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data));
		addon.messages.push(message);
		addon.onMessage?.(message);
	});
	ws.addEventListener("close", (event) => {
		addon.closed = { code: event.code, reason: event.reason };
	});
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("WebSocket open timed out")), 2000);
		ws.addEventListener("open", () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error("WebSocket open failed"));
		}, { once: true });
	});
	addon.send = (message) => ws.send(JSON.stringify(message));
	return addon;
}

function waitMessage(addon, predicate, label = "message") {
	return waitFor(() => addon.messages.find(predicate), { label, interval: 5 });
}

function handshake(overrides = {}) {
	return {
		type: "handshake",
		instanceId: "inst-primary",
		kind: "user-gui",
		version: "2.1.1",
		protocol: 13,
		project: "Synthetic Studio",
		capabilities: ["scene.read", "scene.write", "python.eval"],
		...overrides,
	};
}

function settingsAck(settings) {
	const runtime = settings.runtime;
	return {
		applied: ["runtime", "env", "engine", "capture", "diagnostics", "features"],
		pending: [],
		ignored: [],
		failed: [],
		blocked: [],
		loaded_versions: { ...runtime.versions },
		runtime: { root: runtime.root, form: runtime.form, manifest_mismatch: [], stale_tree: [], manifest_ms: runtime.manifest_ms, import_ms: 3 },
	};
}

async function connectReady(gateway, overrides = {}) {
	const addon = await dial(gateway.port);
	addon.send(handshake(overrides));
	const ok = await waitMessage(addon, (message) => message.type === "handshake_ok");
	addon.send({ type: "settings_ack", settings: settingsAck(ok.settings) });
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === (overrides.instanceId ?? "inst-primary") && instance.ready), { label: "addon readiness" });
	return addon;
}

function httpJson(port, method, path, body, headers = {}, mapCaller = true) {
	if (mapCaller && body && typeof body === "object" && body.caller) {
		headers = {
			...headers,
			"X-PI-Host-Id": body.caller.hostId,
			"X-PI-Session-Id": body.caller.sessionId,
			"X-PI-Agent-Id": body.caller.agentId,
			"X-PI-Agent-Role": body.caller.role || "subagent",
		};
		body = { ...body };
		delete body.caller;
	}
	return new Promise((resolve, reject) => {
		const data = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
		const request = httpRequest(
			{
				hostname: "127.0.0.1",
				port,
				path,
				method,
				headers: { ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}), ...headers },
			},
			(response) => {
				const chunks = [];
				response.on("data", (chunk) => chunks.push(chunk));
				response.on("end", () => {
					const text = Buffer.concat(chunks).toString("utf8");
					let parsed = null;
					try {
						parsed = JSON.parse(text);
					} catch {}
					resolve({ status: response.statusCode, body: parsed, text });
				});
			},
		);
		request.on("error", reject);
		if (data) request.write(data);
		request.end();
	});
}

const MAIN = { hostId: "host-test", sessionId: "session-a", agentId: "main", role: "main" };
const SUB = { hostId: "host-test", sessionId: "session-a", agentId: "sub-1", role: "subagent" };
const OTHER = { hostId: "host-test", sessionId: "session-b", agentId: "main", role: "main" };

function registryHarness() {
	let now = 1000;
	let instances = [{ instanceId: "inst-1", kind: "user-gui", ready: true }];
	const registry = new SessionRegistry({ listInstances: () => instances, now: () => now });
	return {
		registry,
		advance(ms) {
			now += ms;
		},
		setInstances(next) {
			instances = next;
		},
	};
}

test("scope grammar parses, overlaps and covers like the reference contract", () => {
	assert.deepEqual(parseScope("exclusive"), { kind: "exclusive" });
	assert.deepEqual(parseScope("collection:COL_Lights"), { kind: "collection", value: "COL_Lights" });
	assert.deepEqual(parseScope("prefix:LGT-"), { kind: "prefix", value: "LGT-" });
	assert.deepEqual(parseScope("object:Cube"), { kind: "object", value: "Cube" });
	assert.deepEqual(parseScope("COL_Bare"), { kind: "collection", value: "COL_Bare" });
	assert.equal(parseScope(""), null);
	assert.equal(parseScope("bogus:value"), null);
	assert.equal(scopesOverlap({ kind: "exclusive" }, { kind: "object", value: "Cube" }), true);
	assert.equal(scopesOverlap({ kind: "prefix", value: "LGT-" }, { kind: "object", value: "LGT-1" }), true);
	assert.equal(scopesOverlap({ kind: "collection", value: "A" }, { kind: "collection", value: "B" }), false);
	assert.equal(scopesCover([{ kind: "prefix", value: "LGT-" }], [{ kind: "object", value: "LGT-1" }]), true);
	assert.equal(scopesCover([{ kind: "collection", value: "A" }], [{ kind: "exclusive" }]), false);
});

test("attach claims ownership, lists visibility and refuses a second owner", () => {
	const { registry, setInstances } = registryHarness();
	assert.deepEqual(registry.listFor(MAIN), []);
	setInstances([]);
	const missing = registry.attach(MAIN);
	assert.equal(missing.ok, false);
	assert.equal(missing.code, "session_unavailable");
	setInstances([{ instanceId: "inst-1", kind: "user-gui", ready: true }]);
	const attached = registry.attach(MAIN);
	assert.equal(attached.ok, true);
	assert.equal(attached.session.id, "user-gui:inst-1");
	assert.equal(attached.session.owner.agentId, "main");
	const again = registry.claim(MAIN);
	assert.equal(again.ok, true);
	assert.equal(again.session.id, attached.session.id);
	const other = registry.attach(OTHER);
	assert.equal(other.ok, false);
	assert.equal(other.code, "session_in_use");
	const sub = registry.attach(SUB);
	assert.equal(sub.ok, true);
	assert.equal(sub.session.agents.length, 2);
	assert.equal(registry.listFor(OTHER).length, 0);
	assert.equal(registry.listFor(MAIN).length, 1);
	const status = registry.status(MAIN, attached.session.id);
	assert.equal(status.ok, true);
	assert.equal(status.session.owner.agentId, "main");
	const foreign = registry.status(OTHER, attached.session.id);
	assert.equal(foreign.ok, false);
	assert.equal(foreign.code, "session_in_use");
});

test("a subagent may attach to an owned session but never claim an unowned one", () => {
	const { registry } = registryHarness();
	const first = registry.attach(SUB);
	assert.equal(first.ok, false);
	assert.equal(first.code, "owner_required");
	assert.equal(registry.attach(MAIN).ok, true);
	assert.equal(registry.attach(SUB).ok, true);
});

test("grant, scope checks and revoke gate subagent writes; main writes conflict with live grants", () => {
	const { registry } = registryHarness();
	const attached = registry.attach(MAIN);
	const sessionId = attached.session.id;
	assert.equal(registry.attach(SUB).ok, true);
	const granted = registry.grant(MAIN, sessionId, ["collection:COL_Lights"], { agentId: "sub-1" });
	assert.equal(granted.ok, true);
	assert.equal(granted.grant.holder.agentId, "sub-1");
	assert.equal(registry.grants(SUB, sessionId).grants.length, 1);
	const okWrite = registry.authorizeWrite(SUB, sessionId, ["collection:COL_Lights"]);
	assert.equal(okWrite.ok, true);
	assert.equal(okWrite.mode, "grant");
	const deniedWrite = registry.authorizeWrite(SUB, sessionId, ["exclusive"]);
	assert.equal(deniedWrite.ok, false);
	assert.equal(deniedWrite.code, "scope_required");
	const mainConflict = registry.authorizeWrite(MAIN, sessionId, ["collection:COL_Lights"]);
	assert.equal(mainConflict.ok, false);
	assert.equal(mainConflict.code, "scope_conflict");
	const revoked = registry.revoke(MAIN, sessionId);
	assert.equal(revoked.ok, true);
	assert.equal(revoked.revoked.length, 1);
	assert.equal(registry.authorizeWrite(SUB, sessionId, ["collection:COL_Lights"]).code, "scope_required");
	assert.equal(registry.revoke(SUB, sessionId).code, "scope_forbidden");
});

test("grant TTL expiry and owner TTL expiry prune stale ownership while claimants stay visible", () => {
	const { registry, advance } = registryHarness();
	const attached = registry.attach(MAIN);
	const sessionId = attached.session.id;
	registry.attach(SUB);
	registry.grant(MAIN, sessionId, ["exclusive"], { agentId: "sub-1" }, 1000);
	advance(1001);
	const afterGrantExpiry = registry.authorizeWrite(SUB, sessionId, ["exclusive"]);
	assert.equal(afterGrantExpiry.code, "scope_required", "expired grant is pruned on the next call");
	advance(GRANT_TTL_MS + OWNER_TTL_MS + 10);
	const status = registry.status(MAIN, sessionId);
	assert.equal(status.ok, true);
	assert.equal(status.session.owner, null);
	assert.equal(status.session.status, "ready");
	const reclaim = registry.heartbeat(MAIN, sessionId);
	assert.equal(reclaim.ok, true);
	assert.equal(reclaim.session.owner.agentId, "main");
});

test("a disconnected user-gui instance releases ownership and clears agents, grants and pause", () => {
	const { registry, setInstances } = registryHarness();
	const attached = registry.attach(MAIN);
	const sessionId = attached.session.id;
	registry.attach(SUB);
	registry.grant(MAIN, sessionId, ["exclusive"], { agentId: "sub-1" });
	registry.applyHumanPause("inst-1", true);
	setInstances([]);
	const status = registry.status(MAIN, sessionId);
	assert.equal(status.ok, true);
	assert.equal(status.session.status, "stopped");
	assert.equal(status.session.owner, null);
	assert.equal(status.session.agents.length, 0);
	assert.equal(status.session.grants.length, 0);
	assert.equal(status.session.paused, false);
});

test("human pause blocks writes until resumed; agent pause and resume always require a human", () => {
	const { registry } = registryHarness();
	const sessionId = registry.attach(MAIN).session.id;
	assert.equal(registry.pause(MAIN).code, "human_action_required");
	assert.equal(registry.resume(MAIN).code, "human_action_required");
	registry.applyHumanPause("inst-1", true);
	assert.equal(registry.status(MAIN, sessionId).session.paused, true);
	assert.equal(registry.authorizeWrite(MAIN, sessionId, ["exclusive"]).code, "human_paused");
	registry.applyHumanPause("inst-1", false);
	assert.equal(registry.authorizeWrite(MAIN, sessionId, ["exclusive"]).ok, true);
});

test("human edits turn writes into human_modified until mark_read clears the scope", () => {
	const { registry } = registryHarness();
	const sessionId = registry.attach(MAIN).session.id;
	registry.applyHumanEdits("inst-1", [{ kind: "object", name: "Cube", revision: 1 }]);
	const blocked = registry.authorizeWrite(MAIN, sessionId, ["object:Cube"]);
	assert.equal(blocked.ok, false);
	assert.equal(blocked.code, "human_modified");
	const read = registry.markRead(MAIN, sessionId, "object:Cube");
	assert.equal(read.ok, true);
	assert.equal(read.cleared, 1);
	assert.equal(registry.authorizeWrite(MAIN, sessionId, ["object:Cube"]).ok, true);
});

test("presence returns attached rows and readGate rejects foreign and missing sessions", () => {
	const { registry } = registryHarness();
	const sessionId = registry.attach(MAIN).session.id;
	registry.attach(SUB);
	const presence = registry.presence(MAIN, sessionId);
	assert.equal(presence.ok, true);
	assert.equal(presence.presence.length, 2);
	assert.equal(registry.presence(OTHER, sessionId).code, "session_in_use");
	assert.equal(registry.readGate(OTHER, { sessionId }).code, "session_in_use");
	assert.equal(registry.readGate(OTHER, {}).code, "session_unavailable");
	assert.equal(registry.readGate(MAIN, {}), null);
});

test("detach and release have distinct authority over the session record", () => {
	const { registry } = registryHarness();
	const sessionId = registry.attach(MAIN).session.id;
	registry.attach(SUB);
	const subRelease = registry.release(SUB, sessionId);
	assert.equal(subRelease.ok, false);
	assert.equal(subRelease.code, "session_in_use");
	const subDetach = registry.detach(SUB, sessionId);
	assert.equal(subDetach.ok, true);
	assert.equal(subDetach.released, false);
	assert.equal(registry.authorizeWrite(SUB, sessionId, ["exclusive"]).code, "session_in_use");
	const mainRelease = registry.release(MAIN, sessionId);
	assert.equal(mainRelease.ok, true);
	assert.equal(mainRelease.released, true);
	assert.equal(registry.status(MAIN, sessionId).session.status, "stopped");
	assert.equal(registry.status(MAIN, sessionId).session.owner, null);
});

function sceneTxn() {
	const snapshots = new Map();
	let scene = "scene-v1";
	const calls = [];
	return {
		calls,
		get scene() {
			return scene;
		},
		set scene(value) {
			scene = value;
		},
		async execute(op, args = {}) {
			calls.push({ op, args });
			if (op === "snapshot") {
				const label = args.label || "snap";
				snapshots.set(label, scene);
				return { ok: true, snapshot: { label, bytes: 2048, ms: 3, objects: 3, path: `/snapshots/${label}.blend` } };
			}
			if (op === "restore") {
				if (!snapshots.has(args.label)) return { ok: false, error: "unknown snapshot" };
				scene = snapshots.get(args.label);
				return { ok: true, restored: { label: args.label }, warning: "" };
			}
			if (op === "list") return { ok: true, snapshots: [...snapshots.keys()].map((label) => ({ label, bytes: 2048 })), marks: [], snapshot_dir: "/snapshots" };
			if (op === "mark") return { ok: true, mark: args.label || "mark", objects: (args.objects || []).length };
			if (op === "revert") return { ok: true, reverted: true, changed_count: 1, blocked: [] };
			if (op === "help") return { ok: true, usage: "txn help" };
			return { ok: true };
		},
	};
}

test("HTTP /lease exposes list, attach, status, doctor, presence, grants, pause and error states", async () => {
	const paths = fixture("http");
	const gateway = makeGateway(paths);
	await gateway.start();
	await connectReady(gateway);

	const noCaller = await httpJson(gateway.port, "POST", "/lease", { action: "list" });
	assert.equal(noCaller.status, 400);
	assert.equal(noCaller.body.code, "caller_identity_required");
	const bodyOnlyCaller = await httpJson(gateway.port, "POST", "/lease", { action: "list", caller: MAIN }, {}, false);
	assert.equal(bodyOnlyCaller.status, 400);
	assert.equal(bodyOnlyCaller.body.code, "caller_identity_required");

	const empty = await httpJson(gateway.port, "POST", "/lease", { action: "list", caller: MAIN });
	assert.equal(empty.status, 200);
	assert.deepEqual(empty.body.sessions, []);

	const attach = await httpJson(gateway.port, "POST", "/lease", { action: "attach", caller: MAIN });
	assert.equal(attach.status, 200);
	assert.equal(attach.body.ok, true);
	assert.equal(attach.body.session.id, "user-gui:inst-primary");
	const sessionId = attach.body.session.id;
	const claim = await httpJson(gateway.port, "POST", "/lease", { action: "claim", caller: MAIN });
	assert.equal(claim.status, 200);
	assert.equal(claim.body.session.id, sessionId);
	const heartbeat = await httpJson(gateway.port, "POST", "/lease", { action: "heartbeat", caller: MAIN, sessionId });
	assert.equal(heartbeat.status, 200);
	const markRead = await httpJson(gateway.port, "POST", "/lease", { action: "mark_read", caller: MAIN, sessionId, scopes: ["exclusive"] });
	assert.equal(markRead.status, 200);
	assert.equal(markRead.body.cleared, 0);

	const status = await httpJson(gateway.port, "POST", "/lease", { action: "status", caller: MAIN, sessionId });
	assert.equal(status.status, 200);
	assert.equal(status.body.session.owner.agentId, "main");
	const doctor = await httpJson(gateway.port, "POST", "/lease", { action: "doctor", caller: MAIN });
	assert.equal(doctor.status, 200);
	assert.equal(doctor.body.readiness.ready, true);

	const conflict = await httpJson(gateway.port, "POST", "/lease", { action: "attach", caller: OTHER });
	assert.equal(conflict.status, 409);
	assert.equal(conflict.body.code, "session_in_use");

	const sub = await httpJson(gateway.port, "POST", "/lease", { action: "attach", caller: SUB });
	assert.equal(sub.status, 200);
	assert.equal(sub.body.session.agents.length, 2);
	const detached = await httpJson(gateway.port, "POST", "/lease", { action: "detach", caller: SUB, sessionId });
	assert.equal(detached.status, 200);
	assert.equal(detached.body.released, false);
	const resub = await httpJson(gateway.port, "POST", "/lease", { action: "attach", caller: SUB });
	assert.equal(resub.status, 200);

	const presence = await httpJson(gateway.port, "POST", "/lease", { action: "presence", caller: MAIN, sessionId });
	assert.equal(presence.status, 200);
	assert.equal(presence.body.presence.length, 2);

	const grant = await httpJson(gateway.port, "POST", "/lease", {
		action: "grant",
		caller: MAIN,
		sessionId,
		scopes: ["exclusive"],
		targetAgentId: "sub-1",
	});
	assert.equal(grant.status, 200);
	assert.equal(grant.body.grant.holder.agentId, "sub-1");
	const grants = await httpJson(gateway.port, "POST", "/lease", { action: "grants", caller: MAIN, sessionId });
	assert.equal(grants.body.grants.length, 1);
	const revoked = await httpJson(gateway.port, "POST", "/lease", { action: "revoke", caller: MAIN, sessionId, grantId: grant.body.grant.id });
	assert.equal(revoked.status, 200);
	assert.equal(revoked.body.revoked.length, 1);

	const pause = await httpJson(gateway.port, "POST", "/lease", { action: "pause", caller: MAIN, sessionId });
	assert.equal(pause.status, 409);
	assert.equal(pause.body.code, "human_action_required");
	const resume = await httpJson(gateway.port, "POST", "/lease", { action: "resume", caller: MAIN, sessionId });
	assert.equal(resume.status, 409);
	assert.equal(resume.body.code, "human_action_required");

	const unknown = await httpJson(gateway.port, "POST", "/lease", { action: "bogus", caller: MAIN });
	assert.equal(unknown.status, 400);
	assert.equal(unknown.body.code, "invalid_params");

	const missing = await httpJson(gateway.port, "POST", "/lease", { action: "status", caller: MAIN, sessionId: "user-gui:nope" });
	assert.equal(missing.status, 404);
	assert.equal(missing.body.code, "session_not_found");

	const headerCaller = await httpJson(gateway.port, "GET", "/who", undefined, {
		"X-PI-Host-Id": MAIN.hostId,
		"X-PI-Session-Id": MAIN.sessionId,
		"X-PI-Agent-Id": MAIN.agentId,
		"X-PI-Agent-Role": "main",
	});
	assert.equal(headerCaller.status, 200);
	assert.equal(headerCaller.body.sessions.length, 1);
	const anonymous = await httpJson(gateway.port, "GET", "/who");
	assert.deepEqual(anonymous.body.sessions, []);

	const released = await httpJson(gateway.port, "POST", "/lease", { action: "release", caller: MAIN, sessionId });
	assert.equal(released.status, 200);
	assert.equal(released.body.released, true);
	const afterRelease = await httpJson(gateway.port, "POST", "/lease", { action: "status", caller: MAIN });
	assert.equal(afterRelease.status, 404);
});

test("pause and human-edit addon events reach the session registry, and disconnect clears state", async () => {
	const paths = fixture("events");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectReady(gateway);
	await gateway.sessionAction(MAIN, "attach", {});
	const sessionId = "user-gui:inst-primary";

	addon.send({ type: "event", name: "pause", paused: true });
	await waitFor(() => gateway.sessions.status(MAIN, sessionId).session.paused === true, { label: "pause event applied" });
	assert.equal(gateway.sessions.authorizeWrite(MAIN, sessionId, ["exclusive"]).code, "human_paused");
	addon.send({ type: "event", name: "pause", paused: false });
	await waitFor(() => gateway.sessions.status(MAIN, sessionId).session.paused === false, { label: "resume event applied" });
	assert.equal(gateway.sessions.authorizeWrite(MAIN, sessionId, ["exclusive"]).ok, true);

	addon.send({ type: "event", name: "human_edit", objects: [{ kind: "object", name: "Cube", revision: 1 }], collections: [] });
	await waitFor(() => gateway.sessions.status(MAIN, sessionId).session.humanModified !== null, { label: "human edit applied" });
	assert.equal(gateway.sessions.authorizeWrite(MAIN, sessionId, ["object:Cube"]).code, "human_modified");

	addon.ws.close();
	await waitFor(() => gateway.status().addon.instances.length === 0, { label: "addon disconnect" });
	await waitFor(() => gateway.sessions.status(MAIN, sessionId).session.status === "stopped", { label: "disconnect clears session state" });
	assert.equal(gateway.sessions.status(MAIN, sessionId).session.owner, null);
});

test("POST /txn enforces the exclusive write gate, audits every attempt and rolls a fake scene back", async () => {
	const paths = fixture("txn");
	const scene = sceneTxn();
	const gateway = makeGateway(paths, { txnExecute: scene.execute });
	await gateway.start();
	await connectReady(gateway);
	await gateway.sessionAction(MAIN, "attach", {});
	await gateway.sessionAction(SUB, "attach", {});
	const sessionId = "user-gui:inst-primary";

	const snapshot = await httpJson(gateway.port, "POST", "/txn", { op: "snapshot", args: { label: "before" }, caller: MAIN, sessionId });
	assert.equal(snapshot.status, 200);
	assert.equal(snapshot.body.ok, true);
	assert.equal(snapshot.body.result.snapshot.label, "before");
	assert.equal(snapshot.body.audit.decision, "allowed");
	assert.equal(snapshot.body.audit.seq, 1);

	scene.scene = "scene-v2";
	const denied = await httpJson(gateway.port, "POST", "/txn", { op: "snapshot", args: { label: "x" }, caller: SUB, sessionId });
	assert.equal(denied.status, 409);
	assert.equal(denied.body.code, "scope_required");

	const narrow = await gateway.sessionAction(MAIN, "grant", { sessionId, scopes: ["object:Cube"], targetAgentId: "sub-1" });
	assert.equal(narrow.ok, true);
	const narrowed = await httpJson(gateway.port, "POST", "/txn", { op: "snapshot", args: { label: "narrow" }, caller: SUB, sessionId, writeScope: "object:Cube" });
	assert.equal(narrowed.status, 409);
	assert.equal(narrowed.body.code, "scope_required");
	assert.equal((await gateway.sessionAction(MAIN, "revoke", { sessionId })).ok, true);

	const grant = await gateway.sessionAction(MAIN, "grant", { sessionId, scopes: ["exclusive"], targetAgentId: "sub-1" });
	assert.equal(grant.ok, true);

	const subSnapshot = await httpJson(gateway.port, "POST", "/txn", { op: "snapshot", args: { label: "sub" }, caller: SUB, sessionId });
	assert.equal(subSnapshot.status, 200);
	assert.equal(subSnapshot.body.ok, true);

	const conflict = await httpJson(gateway.port, "POST", "/txn", { op: "snapshot", args: { label: "x" }, caller: MAIN, sessionId });
	assert.equal(conflict.status, 409);
	assert.equal(conflict.body.code, "scope_conflict");

	const revoked = await gateway.sessionAction(MAIN, "revoke", { sessionId });
	assert.equal(revoked.ok, true);

	const restored = await httpJson(gateway.port, "POST", "/txn", { op: "restore", args: { label: "before" }, caller: MAIN, sessionId });
	assert.equal(restored.status, 200);
	assert.equal(restored.body.ok, true);
	assert.equal(scene.scene, "scene-v1");

	const list = await httpJson(gateway.port, "POST", "/txn", { op: "list", caller: MAIN, sessionId });
	assert.equal(list.status, 200);
	assert.equal(list.body.result.snapshots.length, 2);
	for (const op of TXN_OPS.filter((name) => !["snapshot", "restore", "list"].includes(name))) {
		const response = await httpJson(gateway.port, "POST", "/txn", { op, args: { label: "all" }, caller: MAIN, sessionId });
		assert.equal(response.status, 200, `${op} status`);
		assert.equal(response.body.ok, true, `${op} ok`);
		assert.equal(typeof response.body.audit.seq, "number", `${op} audit`);
	}

	const afterRevoke = await httpJson(gateway.port, "POST", "/txn", { op: "snapshot", args: { label: "y" }, caller: SUB, sessionId });
	assert.equal(afterRevoke.status, 409);
	assert.equal(afterRevoke.body.code, "scope_required");

	const bogus = await httpJson(gateway.port, "POST", "/txn", { op: "bogus", caller: MAIN, sessionId });
	assert.equal(bogus.status, 400);
	assert.equal(bogus.body.code, "invalid_params");
	assert.equal(typeof bogus.body.audit.seq, "number");

	const noCaller = await httpJson(gateway.port, "POST", "/txn", { op: "list" });
	assert.equal(noCaller.status, 400);
	assert.equal(noCaller.body.code, "caller_identity_required");

	const auditFile = join(gateway.paths.dirs.txn, "audit.jsonl");
	assert.equal(existsSync(auditFile), true);
	const entries = readFileSync(auditFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	assert.ok(entries.some((entry) => entry.decision === "allowed" && entry.op === "snapshot"));
	assert.ok(entries.some((entry) => entry.decision === "denied" && entry.code === "scope_required"));
	assert.equal(entries.at(-1).seq, entries.length);

	const audit = await httpJson(gateway.port, "GET", "/txn/audit");
	assert.equal(audit.status, 200);
	assert.equal(audit.body.entries.length, entries.length);
});

test("the blender_session tool maps all actions through the gateway and renders text results", async () => {
	const paths = fixture("tool");
	const scene = sceneTxn();
	const gateway = makeGateway(paths, { txnExecute: scene.execute });
	await gateway.start();
	await connectReady(gateway);
	const tool = createBlenderSessionTool({ ensureHost: async () => gateway, callerFor: () => MAIN });
	assert.equal(tool.name, "blender_session");
	assert.deepEqual(tool.parameters.properties.action.enum.includes("txn"), true);

	const help = await tool.execute("t1", { action: "help" });
	assert.match(help.content[0].text, /blender_session actions/);
	assert.equal(help.isError, false);

	const list = await tool.execute("t2", { action: "list" });
	assert.match(list.content[0].text, /SESSION list · 0 sessions/);

	const attach = await tool.execute("t3", { action: "attach" });
	assert.match(attach.content[0].text, /SESSION attach ok/);
	assert.equal(attach.details.session.id, "user-gui:inst-primary");

	const status = await tool.execute("t4", { action: "status" });
	assert.match(status.content[0].text, /SESSION status/);
	assert.match(status.content[0].text, /SESSION list · 1 session/);

	const doctor = await tool.execute("t5", { action: "doctor" });
	assert.match(doctor.content[0].text, /SESSION doctor/);

	const bad = await tool.execute("t6", { action: "nope" });
	assert.equal(bad.isError, true);
	assert.match(bad.content[0].text, /invalid_params/);

	const pause = await tool.execute("t7", { action: "pause", session_id: "user-gui:inst-primary" });
	assert.equal(pause.isError, true);
	assert.match(pause.content[0].text, /human_action_required/);

	const grant = await tool.execute("t8", { action: "grant", session_id: "user-gui:inst-primary", scopes: "exclusive", target_agent_id: "sub-1" });
	assert.match(grant.content[0].text, /SESSION grant ok/);
	const revoke = await tool.execute("t9", { action: "revoke", session_id: "user-gui:inst-primary", grant_id: grant.details.grant.id });
	assert.match(revoke.content[0].text, /SESSION revoke ok/);

	const snapshot = await tool.execute("t10", { action: "txn", op: "snapshot", label: "tool-snap" });
	assert.match(snapshot.content[0].text, /TXN snapshot ok/);
	assert.match(snapshot.content[0].text, /audit: seq=/);
	const txnList = await tool.execute("t11", { action: "txn", op: "list" });
	assert.match(txnList.content[0].text, /TXN list ok/);

	const start = await tool.execute("t12", { action: "start", kind: "virtual-gui" });
	assert.equal(start.isError, true);
	assert.match(start.content[0].text, /virtual_gui_not_allowed/);

	const missing = await tool.execute("t13", { action: "grant", session_id: "user-gui:inst-primary" });
	assert.equal(missing.isError, true);
	assert.match(missing.content[0].text, /grant requires scopes/);
});
