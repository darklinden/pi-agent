import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { systemVirtualGuiLimits } from "./display/limits.mjs";
import { VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS, VirtualGuiLifecycle } from "./virtual-gui.mjs";

export const OWNER_TTL_MS = 120000;
export const GRANT_TTL_MS = 30000;
export const NOTICE_TTL_MS = 15000;
export const PY_WAIT_MAX_MS = 5000;
const MAX_AGENTS = 8;
const COLORS = ["#4C8DFF", "#2F7FF9", "#5AA9FF", "#7B61FF", "#00A6ED", "#2FBF71"];
const SCOPE_KINDS = ["exclusive", "collection", "prefix", "object"];

export function fail(code, stage, message, fix, evidence = {}) {
	return { ok: false, code, stage, message, fix, evidence };
}

export function parseScope(value) {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		const kind = String(value.kind || "");
		if (!SCOPE_KINDS.includes(kind)) return null;
		const text = value.value === undefined || value.value === null ? "" : String(value.value).trim();
		if (kind === "exclusive") return { kind: "exclusive" };
		if (!text) return null;
		return { kind, value: text };
	}
	const raw = String(value === undefined || value === null ? "" : value).trim();
	if (!raw) return null;
	const at = raw.indexOf(":");
	if (at > 0) {
		const kind = raw.slice(0, at);
		const rest = raw.slice(at + 1).trim();
		if (kind === "exclusive") return { kind: "exclusive" };
		if (SCOPE_KINDS.includes(kind) && rest) return { kind, value: rest };
		return null;
	}
	if (raw === "exclusive") return { kind: "exclusive" };
	return { kind: "collection", value: raw };
}

export function parseScopes(value) {
	const list = Array.isArray(value) ? value : [value];
	const out = [];
	for (const item of list) {
		const parsed = parseScope(item);
		if (parsed) out.push(parsed);
	}
	return out;
}

export function scopesOverlap(left, right) {
	if (left.kind === "exclusive" || right.kind === "exclusive") return true;
	const a = String(left.value || "");
	const b = String(right.value || "");
	if (left.kind === "prefix" && right.kind === "object") return b.startsWith(a);
	if (left.kind === "object" && right.kind === "prefix") return a.startsWith(b);
	if (left.kind !== right.kind) return false;
	if (left.kind === "prefix") return a.startsWith(b) || b.startsWith(a);
	return a === b;
}

export function anyOverlap(left, right) {
	for (const a of left) for (const b of right) if (scopesOverlap(a, b)) return true;
	return false;
}

export function scopeCovers(grant, write) {
	if (grant.kind === "exclusive") return true;
	if (write.kind === "exclusive") return false;
	const a = String(grant.value || "");
	const b = String(write.value || "");
	if (grant.kind === "prefix" && write.kind === "object") return b.startsWith(a);
	if (grant.kind !== write.kind) return false;
	if (grant.kind === "prefix") return b.startsWith(a);
	return a === b;
}

export function scopesCover(granted, writes) {
	return writes.every((write) => granted.some((grant) => scopeCovers(grant, write)));
}

export function normalizeCaller(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const hostId = typeof raw.hostId === "string" ? raw.hostId.trim() : "";
	const sessionId = typeof raw.sessionId === "string" ? raw.sessionId.trim() : typeof raw.dshSessionId === "string" ? raw.dshSessionId.trim() : "";
	const agentId = typeof raw.agentId === "string" ? raw.agentId.trim() : "";
	if (!hostId || !sessionId || !agentId) return null;
	const caller = { hostId, sessionId, agentId };
	if (raw.parentAgentId) caller.parentAgentId = String(raw.parentAgentId);
	if (raw.role === "main" || raw.role === "subagent") caller.role = raw.role;
	if (raw.displayName) caller.displayName = String(raw.displayName);
	return caller;
}

export function callerKey(caller) {
	return [caller.hostId, caller.sessionId, caller.agentId].map((value) => String(value || "")).join("|");
}

export function callerView(caller) {
	return {
		hostId: caller.hostId,
		sessionId: caller.sessionId,
		agentId: caller.agentId,
		parentAgentId: caller.parentAgentId || null,
		role: caller.role || "subagent",
	};
}

export function ownerOf(caller, now = Date.now()) {
	return {
		hostId: String(caller.hostId || ""),
		sessionId: String(caller.sessionId || ""),
		agentId: String(caller.agentId || ""),
		claimedAt: now,
		heartbeatAt: now,
	};
}

export function ownerMatches(owner, caller) {
	return !!owner && owner.hostId === caller.hostId && owner.sessionId === caller.sessionId;
}

export function isMain(session, caller) {
	return caller.role === "main" && !!session.owner && session.owner.agentId === caller.agentId && ownerMatches(session.owner, caller);
}

export function heartbeatOwner(session, caller, now = Date.now()) {
	if (!isMain(session, caller)) return false;
	if (session.owner) session.owner.heartbeatAt = now;
	return true;
}

export function colourFor(key) {
	let hash = 0;
	for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
	return COLORS[hash % COLORS.length];
}

export function presenceId(caller) {
	return createHash("sha1").update(callerKey(caller)).digest("hex").slice(0, 12);
}

function nextShortId(session) {
	const used = new Set([...session.agents.values()].map((agent) => agent.shortId));
	for (let index = 1; index <= MAX_AGENTS; index += 1) {
		const id = `A${index}`;
		if (!used.has(id)) return id;
	}
	let next = MAX_AGENTS + 1;
	while (used.has(`A${next}`)) next += 1;
	return `A${next}`;
}

export function touchAgent(session, caller, now = Date.now()) {
	const key = callerKey(caller);
	session.claimants.add(key);
	session.orphanedAt = null;
	let agent = session.agents.get(key);
	if (!agent) {
		agent = {
			caller: { ...caller },
			id: presenceId(caller),
			shortId: nextShortId(session),
			attachedAt: now,
			lastSeen: now,
			view: null,
			selected: [],
			activity: "attached",
			lastActivityAt: now,
			lastActivity: "attached",
			color: String(caller.color || colourFor(key)),
			displayName: String(caller.displayName || caller.agentId || "agent"),
		};
		session.agents.set(key, agent);
	} else {
		agent.caller = { ...agent.caller, ...caller };
		agent.lastSeen = now;
	}
	session.lastActivityAt = now;
	return agent;
}

export function grantView(grant, now = Date.now()) {
	return {
		id: grant.id,
		holder: callerView(grant.holder),
		grantedBy: callerView(grant.grantedBy),
		scopes: grant.scopes,
		createdAt: grant.createdAt,
		expiresAt: grant.expiresAt,
		expiresInMs: Math.max(0, grant.expiresAt - now),
	};
}

export function sessionView(session, now = Date.now()) {
	return {
		id: session.id,
		kind: session.kind,
		instanceId: session.instanceId,
		status: session.status,
		owner: session.owner
			? {
					hostId: session.owner.hostId,
					sessionId: session.owner.sessionId,
					agentId: session.owner.agentId,
					claimedAt: session.owner.claimedAt,
					heartbeatAt: session.owner.heartbeatAt,
					expiresInMs: Math.max(0, session.owner.heartbeatAt + OWNER_TTL_MS - now),
				}
			: null,
		paused: session.paused,
		pausedAt: session.pausedAt,
		agents: [...session.agents.values()].map((agent) => ({
			agent: callerView(agent.caller),
			displayName: agent.displayName,
			id: agent.id,
			shortId: agent.shortId,
			color: agent.color,
			attachedAt: agent.attachedAt,
			lastSeen: agent.lastSeen,
			view: agent.view,
			selected: agent.selected,
			activity: agent.activity,
			lastActivityAt: agent.lastActivityAt,
			lastActivity: agent.lastActivity,
		})),
		grants: [...session.grants.values()].map((grant) => grantView(grant, now)),
		activePy: session.activePy ? { holder: callerView(session.activePy.caller), startedAt: session.activePy.startedAt } : null,
		display: session.display
			? {
					id: session.display.id,
					provider: session.display.provider,
					display: session.display.display,
					pid: session.display.pid ?? null,
				}
			: null,
		humanModified: session.humanEdits.size
			? {
					at: session.humanModifiedAt,
					objects: [...session.humanEdits.values()].filter((edit) => edit.kind === "object").map((edit) => ({ name: edit.name, revision: edit.revision })),
					collections: [...session.humanEdits.values()].filter((edit) => edit.kind === "collection").map((edit) => ({ name: edit.name, revision: edit.revision })),
				}
			: null,
		notice: session.notice,
		createdAt: session.createdAt,
		lastActivityAt: session.lastActivityAt,
	};
}

export function claimExisting(session, caller, now = Date.now()) {
	if (session.owner && !ownerMatches(session.owner, caller)) {
		return fail("session_in_use", "session", "another session owns this GUI session", "wait for the owner to release it, or attach another Blender instance", { sessionId: session.id, owner: session.owner });
	}
	if (!session.owner) {
		if (caller.role !== "main") {
			return fail("owner_required", "session", "only the main agent may claim a GUI session", "ask the main agent to call blender_session action=attach first", { sessionId: session.id });
		}
		session.owner = ownerOf(caller, now);
	}
	session.status = "ready";
	if (isMain(session, caller) && session.owner) session.owner.heartbeatAt = now;
	return { ok: true, session };
}

export function pickInstance(instances, opts = {}) {
	const ready = instances.filter((instance) => instance.ready);
	if (!ready.length) {
		return fail("session_unavailable", "session", "no ready GUI session is attached to the Gateway", "start Blender with the bundled Blender Bridge addon", { ready_instances: 0 });
	}
	if (!opts.instanceId && ready.length > 1) {
		return fail("session_ambiguity", "session", "multiple Blender instances are connected", "pass instanceId to choose one; omitting it is allowed only with exactly one ready instance", { instances: ready.map((instance) => instance.instanceId) });
	}
	const instance = opts.instanceId ? ready.find((candidate) => candidate.instanceId === opts.instanceId) : ready[0];
	if (!instance) {
		return fail("session_not_found", "session", "the requested Blender instance is not connected", "call blender_session list and attach an instanceId that is ready", { instanceId: opts.instanceId, ready: ready.map((candidate) => candidate.instanceId) });
	}
	return { ok: true, instance };
}

export function createSession(instance, caller, now = Date.now()) {
	return {
		id: `user-gui:${instance.instanceId}`,
		kind: "user-gui",
		instanceId: instance.instanceId,
		status: "ready",
		owner: ownerOf(caller, now),
		agents: new Map(),
		claimants: new Set(),
		grants: new Map(),
		paused: false,
		pausedAt: null,
		activePy: null,
		kernelGeneration: 0,
		humanEdits: new Map(),
		humanModifiedAt: null,
		orphanedAt: null,
		notice: null,
		display: null,
		provider: null,
		createdAt: now,
		lastActivityAt: now,
	};
}

export function pruneSessions(sessions, listInstances, now = Date.now()) {
	const instances = listInstances();
	for (const session of sessions.values()) {
		if (session.owner && now - session.owner.heartbeatAt > OWNER_TTL_MS) {
			session.kernelGeneration = (session.kernelGeneration || 0) + 1;
			session.owner = null;
			session.orphanedAt = now;
			session.grants.clear();
		}
		if (session.notice && now - session.notice.at > NOTICE_TTL_MS) session.notice = null;
		for (const [id, grant] of session.grants) {
			if (grant.expiresAt > now) continue;
			if (session.activePy && callerKey(grant.holder) === callerKey(session.activePy.caller)) continue;
			session.grants.delete(id);
		}
		if (session.kind === "user-gui" && session.instanceId) {
			const instance = instances.find((candidate) => candidate.instanceId === session.instanceId);
			if (!instance || !instance.ready) {
				if (session.status === "ready" || session.owner || session.activePy) {
					session.kernelGeneration = (session.kernelGeneration || 0) + 1;
				}
				session.owner = null;
				session.agents.clear();
				session.grants.clear();
				session.activePy = null;
				session.paused = false;
				session.status = instance ? "starting" : "stopped";
			}
		}
	}
	return instances;
}

export function findCallerSession(sessions, caller) {
	for (const session of sessions.values()) {
		if (session.owner && session.owner.hostId === caller.hostId && session.owner.sessionId === caller.sessionId) return session;
		if (session.agents.has(callerKey(caller))) return session;
	}
	return null;
}

export async function waitForAddonInstance(listInstances, instanceId, timeoutMs = VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS) {
	const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
	while (true) {
		const list = typeof listInstances === "function" ? listInstances() : [];
		if (Array.isArray(list) && list.some((instance) => instance?.instanceId === instanceId && instance.ready !== false)) return true;
		if (Date.now() >= deadline) return false;
		await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
	}
}

export function visibleCaller(session, caller) {
	return ownerMatches(session.owner, caller) || session.agents.has(callerKey(caller)) || session.claimants.has(callerKey(caller));
}

export function heartbeatSession(session, caller, now = Date.now()) {
	if (!session) return fail("session_not_found", "session", "the session does not exist", "re-attach the GUI session", {});
	if (session.owner && !ownerMatches(session.owner, caller)) {
		return fail("session_in_use", "session", "another session owns this GUI session", "wait for the owner to release it", { sessionId: session.id });
	}
	if (session.owner && !isMain(session, caller)) {
		return fail("session_in_use", "session", "only the owning main agent may heartbeat this GUI session", "ask the main agent to heartbeat", { sessionId: session.id });
	}
	if (!session.owner) {
		if (caller.role !== "main") {
			return fail("owner_required", "session", "only the main agent may reclaim a heartbeat-expired GUI session", "ask the main agent to heartbeat or re-attach first", { sessionId: session.id });
		}
		session.owner = ownerOf(caller, now);
	}
	session.owner.heartbeatAt = now;
	touchAgent(session, caller, now);
	return { ok: true, session: sessionView(session, now) };
}

export function doctorFor(caller, session, instances) {
	const ready = instances.filter((instance) => instance.ready);
	return {
		readiness: {
			ready: !!session && session.status === "ready" && !!session.owner && session.owner.hostId === caller.hostId && session.owner.sessionId === caller.sessionId,
			session_ready: !!session && session.status === "ready",
			instances: ready.length,
			sessionId: session ? session.id : null,
			owner: session ? session.owner : null,
			paused: session ? session.paused : false,
			activePy: session && session.activePy ? callerView(session.activePy.caller) : null,
		},
		session: session ? sessionView(session) : null,
	};
}

export function presenceRows(session) {
	return [...session.agents.values()].map((agent) => ({
		agent: callerView(agent.caller),
		id: agent.id,
		shortId: agent.shortId,
		displayName: agent.displayName,
		color: agent.color,
		attachedAt: agent.attachedAt,
		lastSeen: agent.lastSeen,
		view: agent.view,
		selected: agent.selected,
		activity: agent.activity,
		lastActivityAt: agent.lastActivityAt,
		lastActivity: agent.lastActivity,
		heldScopes: [...session.grants.values()].filter((grant) => callerKey(grant.holder) === callerKey(agent.caller)).map((grant) => grant.scopes),
	}));
}

export function presenceFor(sessions, caller, sessionId, now = Date.now()) {
	let session = sessionId ? sessions.get(String(sessionId)) : null;
	if (!session) {
		for (const candidate of sessions.values()) {
			if (ownerMatches(candidate.owner, caller) || candidate.agents.has(callerKey(caller))) {
				session = candidate;
				break;
			}
		}
	}
	if (!session) return fail("session_not_found", "session", "the session does not exist", "call blender_session list to see live sessions", { sessionId: sessionId || null });
	if (!session.agents.has(callerKey(caller)) && !ownerMatches(session.owner, caller)) {
		return fail("session_in_use", "session", "the caller cannot observe this GUI session", "attach this agent to the session first", {});
	}
	return { ok: true, presence: presenceRows(session) };
}

function editKey(kind, name) {
	return `${kind}:${name}`;
}

export function recordHumanEdits(session, edits, now = Date.now()) {
	let recorded = 0;
	for (const edit of edits || []) {
		const kind = edit.kind === "collection" ? "collection" : edit.kind === "object" ? "object" : null;
		const name = String(edit.name || "").trim();
		if (!kind || !name) continue;
		const key = editKey(kind, name);
		const previous = session.humanEdits.get(key);
		const revision = Number.isFinite(Number(edit.revision)) ? Number(edit.revision) : previous ? previous.revision + 1 : 1;
		if (previous && previous.revision > revision) continue;
		session.humanEdits.set(key, { kind, name, revision, at: now });
		recorded += 1;
	}
	if (recorded) session.humanModifiedAt = now;
	return recorded;
}

function editOverlapsScope(edit, scope) {
	if (scope.kind === "exclusive") return true;
	const value = String(scope.value || "");
	if (!value) return false;
	if (scope.kind === "object") return edit.kind === "object" && edit.name === value;
	if (scope.kind === "collection") return edit.kind === "collection" && edit.name === value;
	return edit.kind === "object" && edit.name.startsWith(value);
}

export function conflictingHumanEdits(session, scopes) {
	if (!session.humanEdits.size) return [];
	const out = new Map();
	for (const edit of session.humanEdits.values()) {
		if (scopes.some((scope) => editOverlapsScope(edit, scope))) out.set(editKey(edit.kind, edit.name), edit);
	}
	return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function noteHumanConflict(session, scopes, caller) {
	for (const edit of conflictingHumanEdits(session, scopes)) {
		const editors = edit.editors || (edit.editors = []);
		if (!editors.includes(caller)) editors.push(caller);
	}
}

export function clearHumanEdits(session, scopes, caller) {
	if (!scopes.length) return 0;
	let cleared = 0;
	for (const [key, edit] of session.humanEdits) {
		if (caller && !(edit.editors || []).includes(caller)) continue;
		if (scopes.some((scope) => editOverlapsScope(edit, scope))) {
			session.humanEdits.delete(key);
			cleared += 1;
		}
	}
	if (!session.humanEdits.size) session.humanModifiedAt = null;
	return cleared;
}

export function applyHumanEditsToSessions(sessions, instanceId, edits, now = Date.now()) {
	const id = String(instanceId || "");
	if (!id) return 0;
	let recorded = 0;
	for (const session of sessions.values()) {
		if (session.instanceId === id) recorded += recordHumanEdits(session, edits, now);
	}
	return recorded;
}

export function evaluateWriteGate(session, caller, scopes, opts = {}) {
	if (session.paused) {
		return fail("human_paused", "session", "the human paused agent writes in Blender", "wait for the human to resume writes in the Blender addon panel", { sessionId: session.id, pausedAt: session.pausedAt });
	}
	const effectiveScopes = parseScopes(scopes);
	const humanEdits = conflictingHumanEdits(session, effectiveScopes);
	if (humanEdits.length) {
		noteHumanConflict(session, effectiveScopes, callerKey(caller));
		return fail("human_modified", "session", "the human changed objects covered by this write scope", "re-read the changed objects, then call blender_session mark_read with the same scope before writing", {
			sessionId: session.id,
			humanModifiedAt: session.humanModifiedAt,
			changed: humanEdits.map((edit) => ({ kind: edit.kind, name: edit.name, revision: edit.revision })),
		});
	}
	if (opts.py && opts.pyLock !== false && session.activePy) {
		return fail("py_busy", "session", "another Python call is already running in this session", "retry after the active Python call finishes, or pass wait_ms to wait for it", {
			holder: callerView(session.activePy.caller),
			startedAt: session.activePy.startedAt,
			retryAfterMs: 250,
		});
	}
	const writes = parseScopes(scopes);
	if (opts.py && !writes.some((scope) => scope.kind === "exclusive")) {
		return fail("invalid_params", "session", "blender_py requires an exclusive scope", "declare exclusive for Python execution", {});
	}
	return { ok: true, effective: writes.length ? writes : [{ kind: "exclusive" }] };
}

export function authorizeMainWrite(session, caller, effective) {
	for (const grant of session.grants.values()) {
		if (callerKey(grant.holder) === callerKey(caller)) continue;
		if (!anyOverlap(grant.scopes, effective)) continue;
		return fail("scope_conflict", "session", "the write overlaps a live grant held by another agent", "revoke the grant or wait for it to expire, then retry", { grant: grantView(grant), requested: effective });
	}
	return { ok: true, mode: "main" };
}

export function coveringGrant(session, caller, effective) {
	for (const grant of session.grants.values()) {
		if (callerKey(grant.holder) !== callerKey(caller)) continue;
		if (scopesCover(grant.scopes, effective)) return grant;
	}
	return null;
}

function grantHolder(caller, target) {
	if (!target) return { ...caller };
	return {
		hostId: String(target.hostId || caller.hostId),
		sessionId: String(target.sessionId || caller.sessionId),
		agentId: String(target.agentId || ""),
		parentAgentId: String(target.parentAgentId || ""),
		role: "subagent",
	};
}

function grantConflict(session, holder, parsed) {
	for (const existing of session.grants.values()) {
		if (callerKey(existing.holder) === callerKey(holder)) continue;
		if (!anyOverlap(existing.scopes, parsed)) continue;
		return fail("scope_conflict", "session", "the scope overlaps a live grant held by another agent", "wait for the holder to release it, or grant a non-overlapping scope", { grant: grantView(existing), requested: parsed });
	}
	return null;
}

export function resolveGrantContext(session, caller, scopes, target) {
	if (!isMain(session, caller)) {
		return fail("scope_forbidden", "session", "only the main agent recorded at owner claim may grant scopes", "ask the main agent to grant the scope", { sessionId: session.id });
	}
	const parsed = parseScopes(scopes);
	if (!parsed.length) {
		return fail("invalid_params", "session", "grant requires at least one scope", "pass scopes such as exclusive or collection:COL_Lights", {});
	}
	const holder = grantHolder(caller, target);
	if (!holder.agentId) {
		return fail("invalid_params", "session", "grant target must name an agentId", "pass target agentId", {});
	}
	if (holder.sessionId !== String(caller.sessionId)) {
		return fail("scope_forbidden", "session", "a grant cannot cross sessions", "grant only to agents in this session", {});
	}
	const conflict = grantConflict(session, holder, parsed);
	if (conflict) return conflict;
	return { ok: true, parsed, holder };
}

export function grantTo(sessions, caller, sessionId, scopes, target, ttlMs, now = Date.now(), nextId = null) {
	const session = sessions.get(String(sessionId));
	if (!session) return fail("session_not_found", "session", "the session does not exist", "attach first", {});
	const context = resolveGrantContext(session, caller, scopes, target);
	if (!("holder" in context)) return context;
	const requestedTtl = Number(ttlMs);
	const ttl = Number.isFinite(requestedTtl) && requestedTtl > 0 ? Math.min(GRANT_TTL_MS, requestedTtl) : GRANT_TTL_MS;
	const grant = {
		id: nextId ? nextId() : `grant_${Math.random().toString(16).slice(2, 10)}`,
		sessionId: session.id,
		holder: context.holder,
		grantedBy: { ...caller },
		scopes: context.parsed,
		createdAt: now,
		heartbeatAt: now,
		expiresAt: now + ttl,
	};
	for (const [existingId, existing] of session.grants) {
		if (callerKey(existing.holder) === callerKey(context.holder)) session.grants.delete(existingId);
	}
	session.grants.set(grant.id, grant);
	session.lastActivityAt = now;
	return { ok: true, grant: grantView(grant, now) };
}

export function revokeFrom(sessions, caller, sessionId, grantId) {
	const session = sessions.get(String(sessionId));
	if (!session) return fail("session_not_found", "session", "the session does not exist", "attach first", {});
	if (!isMain(session, caller)) {
		return fail("scope_forbidden", "session", "only the main agent may revoke scopes", "ask the main agent to revoke", {});
	}
	const revoked = [];
	for (const [id, grant] of session.grants) {
		if (grantId && id !== String(grantId)) continue;
		if (!grantId && callerKey(grant.holder) === callerKey(caller)) continue;
		session.grants.delete(id);
		revoked.push(id);
	}
	return { ok: true, revoked };
}

export function listGrants(sessions, caller, sessionId, findForCaller, now = Date.now()) {
	const session = sessionId ? sessions.get(String(sessionId)) : findForCaller(caller);
	if (!session) return { ok: true, grants: [] };
	if (!ownerMatches(session.owner, caller)) {
		return fail("session_in_use", "session", "another session owns this GUI session", "wait for the owner to release it", { sessionId: session.id });
	}
	const all = [...session.grants.values()];
	const visible = isMain(session, caller) ? all : all.filter((grant) => callerKey(grant.holder) === callerKey(caller));
	return { ok: true, grants: visible.map((grant) => grantView(grant, now)) };
}

export function markHumanRead(sessions, caller, sessionId, scopes) {
	let session = sessionId ? sessions.get(String(sessionId)) || null : null;
	if (!session) session = findCallerSession(sessions, caller);
	if (!session) return fail("session_not_found", "session", "the session does not exist", "attach first", {});
	if (!ownerMatches(session.owner, caller)) {
		return fail("session_in_use", "session", "another session owns this GUI session", "wait for the owner to release it", { sessionId: session.id });
	}
	return { ok: true, cleared: clearHumanEdits(session, parseScopes(scopes), callerKey(caller)) };
}

export class SessionRegistry {
	constructor(options = {}) {
		this.sessions = new Map();
		this.humanPaused = new Map();
		this.listInstances = typeof options.listInstances === "function" ? options.listInstances : () => [];
		this.now = typeof options.now === "function" ? options.now : Date.now;
		this.grantSeq = 0;
		this.grantId = typeof options.grantId === "function" ? options.grantId : () => `grant_${(++this.grantSeq).toString(16).padStart(4, "0")}`;
		this.presencePublisher = null;
		this.lastVirtualGuiDisposeFailure = null;
		this.virtualGuiOptions = options;
		const permission = options.virtualGuiPermission;
		const host = {
			now: () => this.now(),
			allowed: () => (typeof options.virtualGuiAllowed === "function" ? options.virtualGuiAllowed() === true : permission?.allowed?.() === true),
			permissionView: () => (permission && typeof permission.view === "function" ? permission.view() : { allowed: typeof options.virtualGuiAllowed === "function" ? options.virtualGuiAllowed() === true : false, source: "default", updatedAt: null }),
			display: () => (typeof options.display === "function" ? options.display() : { platform: process.platform, provider: null, provider_implemented: false, feature: "off", feature_source: "default", enabled: false, preview: false, hardware_gl: false, ready: false, needs_approval: false, prerequisites: [], missing: [], reason: "provider_unavailable", fix: "display provider unavailable" }),
			limits: () => {
				if (typeof options.limits === "function") return options.limits();
				if (options.limits && typeof options.limits === "object") return options.limits;
				return systemVirtualGuiLimits(options.config?.features?.virtualGuiMax, options.env);
			},
			existingForCaller: (caller) => this.findForCaller(caller),
			getSession: (sessionId) => this.sessions.get(String(sessionId)) ?? null,
			virtualSessions: () => [...this.sessions.values()].filter((session) => session.kind === "virtual-gui"),
			virtualGuiCount: () => [...this.sessions.values()].filter((session) => session.kind === "virtual-gui" && session.status === "ready").length + (this.lifecycle?.failedDisposals?.size ?? 0),
			ownerMatches: (owner, caller) => ownerMatches(owner, caller),
			callerKey: (caller) => callerKey(caller),
			sessionView: (session, now) => sessionView(session, now),
			removeSession: (sessionId) => {
				this.sessions.delete(String(sessionId));
			},
			createVirtualSession: (caller, instanceId, display, provider, now) => this.createVirtualSession(caller, instanceId, display, provider, now),
			waitForInstance: (instanceId, timeoutMs) => (typeof options.waitForInstance === "function" ? options.waitForInstance(instanceId, timeoutMs) : waitForAddonInstance(this.listInstances, instanceId, timeoutMs)),
			handshakeTimeoutMs: options.handshakeTimeoutMs ?? VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS,
			onDisposeFailure: (session, failure) => {
				this.lastVirtualGuiDisposeFailure = { sessionId: session.id, ...failure };
			},
		};
		this.lifecycle = new VirtualGuiLifecycle(host, (capabilities) => (typeof options.selectProvider === "function" ? options.selectProvider(capabilities) : null));
	}

	createVirtualSession(caller, instanceId, display, provider, now = this.now()) {
		const session = {
			id: `virtual-gui:${instanceId}`,
			kind: "virtual-gui",
			instanceId,
			status: "ready",
			owner: ownerOf(caller, now),
			agents: new Map(),
			claimants: new Set(),
			grants: new Map(),
			paused: false,
			pausedAt: null,
			activePy: null,
			kernelGeneration: 0,
			humanEdits: new Map(),
			humanModifiedAt: null,
			orphanedAt: null,
			notice: null,
			display,
			provider,
			createdAt: now,
			lastActivityAt: now,
		};
		touchAgent(session, caller, now);
		this.sessions.set(session.id, session);
		return session;
	}

	async startVirtualGui(caller, opts = {}) {
		this.prune();
		return this.lifecycle.start(caller, opts);
	}

	async stopVirtualGui(caller, sessionId) {
		this.prune();
		return this.lifecycle.stop(caller, sessionId);
	}

	async stopAllVirtualGui() {
		return this.lifecycle.stopAll();
	}

	beginVirtualGuiShutdown() {
		this.lifecycle.beginShutdown();
	}

	virtualGuiPendingCount() {
		return this.lifecycle.pending.size;
	}

	bindPresence(publisher) {
		this.presencePublisher = typeof publisher === "function" ? publisher : null;
	}

	publishPresence(session, rows = presenceRows(session)) {
		if (typeof this.presencePublisher !== "function" || session.kind !== "user-gui" || !session.instanceId) return;
		try {
			this.presencePublisher({ instanceId: session.instanceId, agents: rows, paused: session.paused === true, notice: session.notice ?? null });
		} catch {}
	}

	observableSession(caller, sessionId) {
		this.prune();
		const session = this.sessions.get(String(sessionId));
		if (!session) return fail("session_not_found", "session", "the session does not exist", "attach first", {});
		if (!session.agents.has(callerKey(caller))) return fail("session_in_use", "session", "the caller is not attached to this GUI session", "attach this agent to the session first", {});
		return { ok: true, session };
	}

	updateView(caller, sessionId, view) {
		const target = this.observableSession(caller, sessionId);
		if (!target.ok) return target;
		const session = target.session;
		const now = this.now();
		const agent = touchAgent(session, caller, now);
		agent.view = { ...(view && typeof view === "object" && !Array.isArray(view) ? view : {}), updatedAt: now };
		agent.activity = `see:${String(agent.view.viewpoint || "")}`;
		agent.lastActivityAt = now;
		agent.lastActivity = agent.activity;
		const rows = presenceRows(session);
		this.publishPresence(session, rows);
		return { ok: true, presence: rows };
	}

	notice(caller, sessionId, text) {
		const target = this.observableSession(caller, sessionId);
		if (!target.ok) return target;
		const session = target.session;
		const at = this.now();
		session.notice = { seq: (session.notice?.seq || 0) + 1, text: String(text).slice(0, 200), at };
		session.lastActivityAt = at;
		const rows = presenceRows(session);
		this.publishPresence(session, rows);
		return { ok: true, presence: rows };
	}

	updateSelection(caller, sessionId, selected, activity) {
		const target = this.observableSession(caller, sessionId);
		if (!target.ok) return target;
		const session = target.session;
		const now = this.now();
		const agent = touchAgent(session, caller, now);
		agent.selected = (Array.isArray(selected) ? selected : []).map(String).slice(0, 256);
		agent.activity = activity ? String(activity) : "selection";
		agent.lastActivityAt = now;
		agent.lastActivity = agent.activity;
		const rows = presenceRows(session);
		this.publishPresence(session, rows);
		return { ok: true, presence: rows };
	}

	prune() {
		const now = this.now();
		const instances = pruneSessions(this.sessions, this.listInstances, now);
		this.lifecycle.reapOrphaned(now);
		return instances;
	}

	findForCaller(caller) {
		return findCallerSession(this.sessions, caller);
	}

	visible(caller, session) {
		return visibleCaller(session, caller);
	}

	getSession(sessionId) {
		return this.sessions.get(String(sessionId)) ?? null;
	}

	list() {
		this.prune();
		return [...this.sessions.values()].map((session) => sessionView(session, this.now()));
	}

	listFor(caller) {
		this.prune();
		return [...this.sessions.values()].filter((session) => this.visible(caller, session)).map((session) => sessionView(session, this.now()));
	}

	status(caller, sessionId) {
		this.prune();
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		if (session && !this.visible(caller, session)) {
			return fail("session_in_use", "session", "this session belongs to another caller and cannot be read by id", "use your own sessionId, or release it from the owning session; list only returns visible sessions", { sessionId: session.id, owner: session.owner ? { ...session.owner } : null });
		}
		if (!session) return fail("session_not_found", "session", "the session does not exist", "call blender_session list to see live sessions", { sessionId: sessionId || null });
		if (ownerMatches(session.owner, caller)) heartbeatOwner(session, caller, this.now());
		if (ownerMatches(session.owner, caller) || session.agents.has(callerKey(caller))) touchAgent(session, caller, this.now());
		return { ok: true, session: sessionView(session, this.now()) };
	}

	adopt(result, caller) {
		if (result.ok) touchAgent(result.session, caller, this.now());
		return result;
	}

	ensureAttached(caller, opts = {}) {
		this.prune();
		const requested = opts.instanceId ? `user-gui:${String(opts.instanceId)}` : "";
		const existing = requested ? this.sessions.get(requested) ?? null : this.findForCaller(caller);
		if (existing) return this.adopt(claimExisting(existing, caller, this.now()), caller);
		const picked = pickInstance(this.listInstances(), opts);
		if (!("instance" in picked)) return picked;
		const knownVirtual = this.sessions.get(`virtual-gui:${picked.instance.instanceId}`);
		if (knownVirtual) {
			if (knownVirtual.status !== "ready") return fail("session_unavailable", "session", "the virtual-gui session is not ready yet", "wait for the addon handshake, or check blender_session status", { sessionId: knownVirtual.id });
			if (!ownerMatches(knownVirtual.owner, caller)) return fail("session_in_use", "session", "another session owns this virtual-gui session", "ask the owner to release it", { sessionId: knownVirtual.id });
			return this.adopt(claimExisting(knownVirtual, caller, this.now()), caller);
		}
		const known = this.sessions.get(`user-gui:${picked.instance.instanceId}`);
		if (known) return this.adopt(claimExisting(known, caller, this.now()), caller);
		if (caller.role !== "main") return fail("owner_required", "session", "only the main agent may claim a GUI session", "ask the main agent to call blender_session action=attach first", { instanceId: picked.instance.instanceId });
		if (picked.instance.kind === "virtual-gui") return fail("session_unavailable", "session", "the virtual-gui instance has no live session record", "call blender_session action=start kind=virtual-gui again, or action=stop to clean it up", { instanceId: picked.instance.instanceId, kind: "virtual-gui" });
		const created = createSession(picked.instance, caller, this.now());
		created.paused = this.humanPaused.get(picked.instance.instanceId) === true;
		if (created.paused) created.pausedAt = this.now();
		this.sessions.set(created.id, created);
		touchAgent(created, caller, this.now());
		return { ok: true, session: created };
	}

	attach(caller, opts = {}) {
		if (opts.kind && opts.kind !== "user-gui") {
			return fail("invalid_params", "session", "attach only applies to user-gui; virtual-gui sessions are started by the Gateway", "use blender_session start kind=virtual-gui", { kind: opts.kind });
		}
		const result = this.ensureAttached(caller, opts);
		if (!result.ok) return result;
		return { ok: true, session: sessionView(result.session, this.now()) };
	}

	claim(caller, opts = {}) {
		return this.attach(caller, opts);
	}

	detach(caller, sessionId) {
		this.prune();
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		if (!session) return { ok: true, released: false };
		if (session.owner && ownerMatches(session.owner, caller) && isMain(session, caller)) {
			this.releaseSession(session);
			return { ok: true, released: true };
		}
		session.agents.delete(callerKey(caller));
		for (const [id, grant] of session.grants) {
			if (callerKey(grant.holder) === callerKey(caller)) session.grants.delete(id);
		}
		this.publishPresence(session);
		return { ok: true, released: false };
	}

	release(caller, sessionId) {
		this.prune();
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		if (!session) return { ok: true, released: false };
		const attachedMain = caller.role === "main" && session.agents.has(callerKey(caller)) && !session.owner;
		if (!isMain(session, caller) && !attachedMain) {
			return fail("session_in_use", "session", "only the main agent may release this GUI session", "ask the main agent to release it", { sessionId: session.id, owner: session.owner });
		}
		this.releaseSession(session);
		return { ok: true, released: true };
	}

	releaseSession(session) {
		if (session.agents.size > 0) this.publishPresence(session, []);
		session.owner = null;
		session.agents.clear();
		session.grants.clear();
		session.activePy = null;
		session.kernelGeneration = (session.kernelGeneration || 0) + 1;
		session.paused = false;
		session.pausedAt = null;
		session.humanEdits.clear();
		session.humanModifiedAt = null;
		session.status = "stopped";
		if (session.kind === "virtual-gui") {
			this.sessions.delete(session.id);
			this.lifecycle.disposeInBackground(session);
		}
	}

	heartbeat(caller, sessionId) {
		this.prune();
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		return heartbeatSession(session ?? null, caller, this.now());
	}

	doctor(caller, sessionId) {
		this.prune();
		const session = sessionId ? this.sessions.get(String(sessionId)) ?? null : this.findForCaller(caller);
		if (session && !this.visible(caller, session)) {
			return fail("session_in_use", "session", "this session belongs to another caller and cannot be read by id", "use your own sessionId, or release it from the owning session", { sessionId: session.id, owner: session.owner ? { ...session.owner } : null });
		}
		return { ok: true, ...doctorFor(caller, session, this.listInstances()) };
	}

	grant(caller, sessionId, scopes, target, ttlMs) {
		this.prune();
		return grantTo(this.sessions, caller, String(sessionId || ""), scopes, target, ttlMs, this.now(), this.grantId);
	}

	revoke(caller, sessionId, grantId) {
		this.prune();
		return revokeFrom(this.sessions, caller, String(sessionId || ""), grantId);
	}

	grants(caller, sessionId) {
		this.prune();
		return listGrants(this.sessions, caller, sessionId, (who) => this.findForCaller(who), this.now());
	}

	pause(caller) {
		return fail("human_action_required", "session", "agent calls cannot pause Blender writes", "ask the human to pause AI operations in the Blender addon panel", { caller: callerView(caller) });
	}

	resume(caller) {
		return fail("human_action_required", "session", "only the human can resume agent writes in Blender", "resume AI operations in the Blender addon panel", { caller: callerView(caller) });
	}

	presence(caller, sessionId) {
		this.prune();
		return presenceFor(this.sessions, caller, sessionId, this.now());
	}

	markRead(caller, sessionId, scopes) {
		this.prune();
		return markHumanRead(this.sessions, caller, sessionId, scopes);
	}

	applyHumanPause(instanceId, paused) {
		const id = String(instanceId || "");
		if (id) this.humanPaused.set(id, paused);
		let changed = 0;
		for (const session of this.sessions.values()) {
			if (session.instanceId !== id) continue;
			session.paused = paused;
			session.pausedAt = paused ? this.now() : null;
			this.publishPresence(session);
			changed += 1;
		}
		return changed;
	}

	applyHumanEdits(instanceId, edits) {
		return applyHumanEditsToSessions(this.sessions, instanceId, edits, this.now());
	}

	handleInstanceGone(instanceId) {
		const virtual = this.sessions.get(`virtual-gui:${String(instanceId)}`);
		if (virtual) {
			this.sessions.delete(virtual.id);
			virtual.status = "stopped";
			this.lifecycle.disposeInBackground(virtual);
		}
		this.prune();
	}

	readGate(caller, options = {}) {
		this.prune();
		const requested = options.sessionId === undefined ? "" : String(options.sessionId);
		const instanceId = options.instanceId === undefined ? "" : String(options.instanceId);
		const byInstance = instanceId ? this.getSession(`user-gui:${instanceId}`) ?? this.getSession(`virtual-gui:${instanceId}`) : null;
		const session = requested ? this.getSession(requested) : byInstance || this.findForCaller(caller);
		if (!session) {
			return fail("session_unavailable", "session", requested ? "the requested GUI session does not exist" : "no GUI session is attached for this caller", "call blender_session action=list, then action=attach with an instanceId", { sessionId: requested || null });
		}
		if (session.owner && !ownerMatches(session.owner, caller) && !session.agents.has(callerKey(caller))) {
			return fail("session_in_use", "session", "another session owns this GUI session", "ask the owner to detach or release this session, then retry", { sessionId: session.id, owner: { hostId: session.owner.hostId, sessionId: session.owner.sessionId, agentId: session.owner.agentId, expiresInMs: Math.max(0, session.owner.heartbeatAt + OWNER_TTL_MS - this.now()) } });
		}
		return null;
	}

	authorizeWrite(caller, sessionId, scopes, opts = {}) {
		this.prune();
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		if (!session) return fail("session_unavailable", "session", "no GUI session is attached for this caller", "attach a ready Blender session first", {});
		const attached = session.agents.has(callerKey(caller));
		const ownerAgent = !!session.owner && ownerMatches(session.owner, caller) && session.owner.agentId === caller.agentId;
		if (!ownerMatches(session.owner, caller) || (!attached && !ownerAgent)) {
			if (!session.owner && caller.role === "main" && session.agents.has(callerKey(caller))) {
				session.owner = ownerOf(caller, this.now());
				touchAgent(session, caller, this.now());
			} else if (ownerMatches(session.owner, caller) && !attached) {
				return fail("session_in_use", "session", "this agent is not attached to the GUI session (a detached agent cannot write)", "call blender_session action=attach for this session first", { sessionId: session.id, caller: callerView(caller) });
			} else {
				return fail("session_in_use", "session", "another session owns this GUI session", "wait for the owner to release it", { sessionId: session.id, owner: session.owner });
			}
		}
		const gate = evaluateWriteGate(session, caller, scopes, opts);
		if (!gate.ok) return gate;
		const effective = gate.effective;
		if (isMain(session, caller)) {
			const main = authorizeMainWrite(session, caller, effective);
			if (!main.ok) return main;
			heartbeatOwner(session, caller, this.now());
			return { ok: true, sessionId: session.id, mode: "main" };
		}
		const grant = coveringGrant(session, caller, effective);
		if (grant) {
			const now = this.now();
			grant.heartbeatAt = now;
			grant.expiresAt = Math.max(grant.expiresAt, now + 30000);
			return { ok: true, sessionId: session.id, mode: "grant", grantId: grant.id };
		}
		return fail("scope_required", "session", "the write scope was not granted to this agent", "ask the main agent to grant the declared scope", { requested: effective, held: [...session.grants.values()].filter((grant) => callerKey(grant.holder) === callerKey(caller)).map((grant) => grantView(grant)) });
	}

	async beginPy(caller, sessionId, waitMs = 0) {
		const requested = Number(waitMs);
		const budget = Number.isFinite(requested) && requested > 0 ? Math.min(PY_WAIT_MAX_MS, requested) : 0;
		const deadline = Date.now() + budget;
		for (;;) {
			const result = this.authorizeWrite(caller, sessionId, [{ kind: "exclusive" }], { py: true });
			if (result.ok) {
				const session = this.sessions.get(result.sessionId);
				if (!session) return fail("session_not_found", "session", "the session disappeared", "re-attach the GUI session", {});
				if (session.activePy) {
					return fail("py_busy", "session", "another Python call is already running in this session", "retry after the active Python call finishes, or pass wait_ms to wait for it", { holder: callerView(session.activePy.caller), startedAt: session.activePy.startedAt, retryAfterMs: 250 });
				}
				session.activePy = { caller: { ...caller }, startedAt: this.now() };
				return { ok: true, sessionId: session.id };
			}
			if (result.code !== "py_busy" || Date.now() >= deadline) return result;
			await sleep(Math.min(250, Math.max(1, deadline - Date.now())));
		}
	}

	timeoutPy(caller, sessionId) {
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		if (!session || !session.activePy || callerKey(session.activePy.caller) !== callerKey(caller)) return { ok: true, running: false };
		return fail("py_still_running", "session", "Python is still running after the caller timeout", "wait for the call to finish or inspect the session before retrying", {
			holder: callerView(session.activePy.caller),
			startedAt: session.activePy.startedAt,
			retryAfterMs: 500,
		});
	}

	endPy(caller, sessionId) {
		const session = sessionId ? this.sessions.get(String(sessionId)) : this.findForCaller(caller);
		if (!session || !session.activePy) return { ok: true, released: false };
		if (callerKey(session.activePy.caller) !== callerKey(caller) && !isMain(session, caller)) {
			return fail("scope_forbidden", "session", "only the holder or the main agent can end Python execution", "ask the holder to finish", {});
		}
		session.activePy = null;
		return { ok: true, released: true };
	}
}

export function statusForResult(result) {
	if (!result || result.ok !== false) return 200;
	if (result.code === "invalid_params") return 400;
	if (result.code === "session_unavailable") return 503;
	if (result.code === "feature_disabled") return 503;
	if (result.code === "session_not_found") return 404;
	return 409;
}

function targetCaller(payload, base) {
	return {
		hostId: String(payload.targetHostId || base.hostId),
		sessionId: String(payload.targetDshSessionId || payload.targetSessionId || base.sessionId),
		agentId: String(payload.targetAgentId || payload.agentId || base.agentId),
		parentAgentId: String(payload.targetParentAgentId || ""),
		role: "subagent",
	};
}

export async function runSessionAction(registry, caller, action, payload = {}) {
	const sessionId = payload.sessionId === undefined ? undefined : String(payload.sessionId);
	switch (action) {
		case "start":
			return registry.startVirtualGui(caller, { kind: payload.kind === undefined ? undefined : String(payload.kind), args: payload.args });
		case "stop":
			return registry.stopVirtualGui(caller, sessionId);
		case "list":
			return { ok: true, sessions: registry.listFor(caller) };
		case "attach":
		case "claim":
			return registry.attach(caller, {
				instanceId: payload.instanceId === undefined ? undefined : String(payload.instanceId),
				kind: payload.kind === undefined ? undefined : String(payload.kind),
			});
		case "detach":
			return registry.detach(caller, sessionId);
		case "release":
			return registry.release(caller, sessionId);
		case "status":
			return registry.status(caller, sessionId);
		case "doctor":
			return registry.doctor(caller, sessionId);
		case "grant":
			return registry.grant(caller, String(sessionId || ""), payload.scopes === undefined ? payload.scope : payload.scopes, targetCaller(payload, caller), Number(payload.ttlMs));
		case "revoke":
			return registry.revoke(caller, String(sessionId || ""), payload.grantId === undefined ? undefined : String(payload.grantId));
		case "grants":
			return registry.grants(caller, sessionId);
		case "pause":
			return registry.pause(caller, sessionId);
		case "resume":
			return registry.resume(caller, sessionId);
		case "mark_read":
			return registry.markRead(caller, sessionId, payload.scopes === undefined ? payload.scope : payload.scopes);
		case "presence":
			return registry.presence(caller, sessionId);
		case "update_view":
			return registry.updateView(caller, sessionId, payload.view);
		case "presence_notice":
			return registry.notice(caller, sessionId, payload.text);
		case "update_selection":
			return registry.updateSelection(caller, sessionId, payload.selected, payload.activity);
		case "heartbeat":
			return registry.heartbeat(caller, sessionId);
		default:
			return fail("invalid_params", "config", `unknown session action: ${String(action)}`, "use list, attach, claim, detach, release, status, doctor, grant, revoke, grants, pause, resume, mark_read, presence, heartbeat", { action });
	}
}
