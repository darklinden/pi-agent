import { TXN_TOOL_OPS } from "./txn.mjs";

export const SESSION_ACTIONS = ["list", "status", "doctor", "attach", "claim", "detach", "release", "grant", "revoke", "grants", "pause", "resume", "mark_read", "presence", "heartbeat", "start", "stop", "txn", "help"];

export const SESSION_TOOL_NAME = "blender_session";
export const SESSION_TOOL_DESCRIPTION = "Blender GUI session lifecycle: list/status/doctor, attach/claim/release, scope grants, pause state, presence and transaction snapshots.";
export const SESSION_TOOL_PROMPT_SNIPPET = "Inspect and manage Blender GUI sessions: ownership, grants, pause state, presence, transaction snapshots";
export const SESSION_TOOL_PROMPT_GUIDELINES = [
	"Use blender_session action=list to discover a live Blender GUI session, then action=attach with instance_id when more than one instance is connected.",
	"Use blender_session action=txn for snapshot, restore, mark and revert of the Blender scene state; snapshot and restore need an exclusive write scope.",
	"blender_session action=pause and action=resume are human-only and always answer human_action_required to an agent.",
];

export const SESSION_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		action: { type: "string", enum: SESSION_ACTIONS, description: "list | status | doctor | attach | claim | detach | release | grant | revoke | grants | pause | resume | mark_read | presence | heartbeat | start | stop | txn | help" },
		session_id: { type: "string", description: "Target GUI session id (required by most session-level actions)" },
		instance_id: { type: "string", description: "addon instance id for attach/claim (required when multiple instances are ready)" },
		kind: { type: "string", description: "start session kind; only virtual-gui is accepted" },
		scopes: { type: "string", description: "grant / mark_read scope list: exclusive, collection:COL, prefix:OBJ_, object:Cube; comma separated" },
		target_agent_id: { type: "string", description: "grant target agent id (same session)" },
		target_dsh_session_id: { type: "string", description: "grant target session id" },
		target_host_id: { type: "string", description: "grant target host id" },
		grant_id: { type: "string", description: "grant id to revoke" },
		ttl_ms: { type: "integer", description: "grant time to live in milliseconds" },
		op: { type: "string", description: "txn sub-action: snapshot | restore | list | prune | mark | revert | marks | drop | help (default list)" },
		label: { type: "string", description: "txn snapshot / mark label" },
		note: { type: "string", description: "txn snapshot note" },
		objects: { type: "string", description: "txn mark object names (comma separated)" },
		keep: { type: "integer", description: "txn prune: keep the most recent N snapshots" },
		into: { type: "string", description: "txn restore: auto | snapshot | original" },
		backup: { type: "boolean", description: "txn restore: keep a pre_restore backup" },
		force: { type: "boolean", description: "reserved field decided by the Gateway" },
	},
	required: ["action"],
	additionalProperties: false,
};

const CAMEL = {
	session_id: "sessionId",
	instance_id: "instanceId",
	kind: "kind",
	grant_id: "grantId",
	ttl_ms: "ttlMs",
	target_agent_id: "targetAgentId",
	target_dsh_session_id: "targetDshSessionId",
	target_host_id: "targetHostId",
	force: "force",
};

const NEED_SESSION = ["detach", "release", "stop", "pause", "resume", "mark_read", "presence", "heartbeat", "grants", "grant", "revoke"];

function text(value) {
	return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function present(value) {
	return value !== undefined && value !== null && String(value).trim() !== "";
}

export function parseScopesArg(raw) {
	if (raw === undefined || raw === null) return undefined;
	if (Array.isArray(raw)) return raw.map((item) => String(item)).filter(Boolean);
	const value = String(raw).trim();
	if (!value) return undefined;
	if (value.startsWith("[")) {
		try {
			const parsed = JSON.parse(value);
			if (Array.isArray(parsed)) return parsed.map((item) => String(item)).filter(Boolean);
		} catch {}
	}
	return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export function validateSessionArgs(action, args) {
	if (!SESSION_ACTIONS.includes(action)) return `unknown session action: ${action}`;
	if (action === "start") {
		const kind = present(args.kind) ? text(args.kind) : "virtual-gui";
		if (kind !== "virtual-gui") return "start only starts virtual-gui; user-gui is opened by the human in Blender and attached with action=attach";
		return null;
	}
	if (NEED_SESSION.includes(action) && !present(args.session_id)) return `${action} requires session_id`;
	if (action === "grant" && parseScopesArg(args.scopes ?? args.scope) === undefined) return "grant requires scopes (exclusive | collection:NAME | prefix:NAME | object:NAME)";
	if (action === "revoke" && !present(args.grant_id)) return "revoke requires grant_id";
	if (action === "mark_read" && parseScopesArg(args.scopes ?? args.scope) === undefined) return "mark_read requires scopes (exclusive | collection:NAME | prefix:NAME | object:NAME)";
	if (action === "txn" && args.op !== undefined && !TXN_TOOL_OPS.includes(text(args.op).trim())) return `unknown txn op: ${text(args.op)}`;
	return null;
}

export function buildSessionPayload(action, args) {
	const payload = {};
	for (const [snake, camel] of Object.entries(CAMEL)) {
		if (present(args[snake])) payload[camel] = args[snake];
	}
	const scopes = parseScopesArg(args.scopes ?? args.scope);
	if (scopes !== undefined) payload.scopes = scopes;
	if (action === "start") payload.kind = present(args.kind) ? text(args.kind) : "virtual-gui";
	return payload;
}

export function buildTxnArgs(args) {
	const built = {};
	if (args.label !== undefined && args.label !== null) built.label = text(args.label);
	if (args.note !== undefined && args.note !== null) built.note = text(args.note);
	if (args.keep !== undefined && args.keep !== null) built.keep = Number(args.keep);
	if (args.into !== undefined && args.into !== null) built.into = text(args.into);
	if (typeof args.backup === "boolean") built.backup = args.backup;
	if (args.objects !== undefined && args.objects !== null) built.objects = text(args.objects).split(",").map((item) => item.trim()).filter(Boolean);
	return built;
}

function clip(value, max = 6000) {
	const output = typeof value === "string" ? value : JSON.stringify(value);
	return output.length > max ? `${output.slice(0, max)} …` : output;
}

export function formatSessionList(sessions) {
	if (!Array.isArray(sessions) || !sessions.length) {
		return "SESSION list · 0 sessions\nNo visible session: open Blender with the bundled addon and connect, then blender_session action=attach (pass instance_id with multiple instances).";
	}
	const lines = [`SESSION list · ${sessions.length} session(s)`];
	for (const session of sessions) {
		const owner = session.owner ? text(session.owner.agentId) || "-" : "-";
		const agents = Array.isArray(session.agents) ? session.agents.length : 0;
		lines.push(`· ${text(session.id)} · ${text(session.kind)} · ${text(session.status)} · instance=${text(session.instanceId) || "-"} · owner=${owner} · agents=${agents}${session.paused ? " · PAUSED(human)" : ""}${session.humanModified ? " · human_modified" : ""}`);
	}
	return lines.join("\n");
}

export function formatSessionResult(action, body) {
	const head = `SESSION ${action} ok`;
	const session = body.session && typeof body.session === "object" ? body.session : {};
	if (action === "grants") return `${head}\n${clip(body.grants ?? [])}`;
	if (action === "presence") return `${head}\n${clip(body.presence ?? [])}`;
	if (["attach", "claim", "start", "stop", "detach", "release"].includes(action)) {
		if (session.id) return `${head}\nsession=${text(session.id)} · kind=${text(session.kind)} · status=${text(session.status)} · instance=${text(session.instanceId) || "-"} · owner=${session.owner ? text(session.owner.agentId) : "-"}`;
		return `${head}\n${clip(body)}`;
	}
	if (action === "grant") return `${head}\n${clip(body.grant ?? body)}`;
	if (action === "revoke") return `${head} · revoked=${clip(body.revoked ?? [])}`;
	if (action === "mark_read") return `${head} · cleared=${body.cleared ?? 0}`;
	if (action === "status") return `${head}\n${clip(body.session ?? null)}`;
	const rest = {};
	for (const key of Object.keys(body)) if (key !== "ok") rest[key] = body[key];
	return `${head}${Object.keys(rest).length ? `\n${clip(rest)}` : ""}`;
}

export function formatSessionFailure(action, body) {
	const code = text(body.code) || text(body.error) || "unknown";
	const message = text(body.message) || text(body.root_cause) || code;
	const lines = [`SESSION ${action} failed · ${code} · ${message}`];
	if (body.fix) lines.push(`fix: ${text(body.fix)}`);
	return lines.join("\n");
}

export function formatSessionStatus(status, sessions) {
	const instances = Array.isArray(status.addon?.instances) ? status.addon.instances : [];
	const readyCount = instances.filter((instance) => instance.ready).length;
	const lines = ["SESSION status"];
	lines.push(`gateway  ${status.ok ? "up" : "down"} · ${text(status.gateway?.address || `127.0.0.1:${status.gateway?.port}`)}`);
	lines.push(`addon    ${status.addon?.ready ? "ready" : status.addon?.connected ? "connected" : "disconnected"} · ready_instances=${readyCount} · protocol ${text(status.addon?.protocol)} · ${text(status.addon?.version)}`);
	for (const instance of instances) lines.push(`  - ${text(instance.instanceId)} [${text(instance.kind)}] ${instance.ready ? "ready" : "not ready"} · project "${text(instance.project)}"`);
	if (status.addon?.lastHandshakeError) lines.push(`last handshake error: ${text(status.addon.lastHandshakeError.code)}: ${text(status.addon.lastHandshakeError.message)}`);
	lines.push(`blender  ${status.blender?.available ? "available" : "not found"}`);
	lines.push(formatSessionList(sessions));
	return lines.join("\n");
}

export function formatSessionDoctor(report, sessionDoctor) {
	const lines = [`SESSION doctor · ok=${report.ok === true} · kind=${text(report.kind)}`];
	for (const check of report.checks || []) lines.push(`· ${text(check.id)} ${check.ok === false ? "FAIL" : "ok"}${check.detail ? ` · ${text(check.detail)}` : ""}`);
	if (sessionDoctor && sessionDoctor.ok) {
		const readiness = sessionDoctor.readiness || {};
		lines.push(`· session.ready ${readiness.ready ? "ok" : "FAIL"} · session_ready=${readiness.session_ready} · instances=${readiness.instances} · paused=${readiness.paused}`);
		if (readiness.sessionId) lines.push(`  sessionId=${text(readiness.sessionId)}`);
	}
	if (report.warnings?.length) for (const warning of report.warnings) lines.push(`warning: ${text(warning)}`);
	return lines.join("\n");
}

export function formatTxnResult(op, body) {
	const result = body.result && typeof body.result === "object" ? body.result : {};
	const lines = [`TXN ${op} ${body.ok === false ? "FAILED" : "ok"}`];
	if (op === "snapshot" && result.snapshot) {
		const snapshot = result.snapshot;
		lines.push(`snapshot ${text(snapshot.label)} · ${text(snapshot.bytes)}B · ${text(snapshot.ms)}ms · ${text(snapshot.objects)} objects`);
		lines.push(`path: ${text(snapshot.path)}`);
	} else if (op === "restore") {
		lines.push(`restored: ${clip(result.restored ?? {}, 200)}`);
		if (result.warning) lines.push(text(result.warning));
	} else if (op === "list") {
		const snapshots = Array.isArray(result.snapshots) ? result.snapshots : [];
		lines.push(`snapshots: ${snapshots.length} · ${snapshots.map((snapshot) => `${text(snapshot.label)}(${text(snapshot.bytes)}B)`).join(" · ")}`);
		lines.push(`marks: ${clip(result.marks ?? [])}`);
		lines.push(`dir: ${text(result.snapshot_dir)}`);
	} else if (op === "mark") {
		lines.push(`mark ${text(result.mark)} · ${text(result.objects)} objects`);
	} else if (op === "revert") {
		lines.push(`revert ${text(result.reverted)} · changed=${text(result.changed_count)}${Array.isArray(result.blocked) && result.blocked.length ? ` · blocked=${clip(result.blocked, 200)}` : ""}`);
	} else {
		lines.push(clip(result));
	}
	if (body.audit) lines.push(`audit: seq=${text(body.audit.seq)} · ${text(body.audit.decision)} · ${text(body.audit.file || "")}`);
	return lines.join("\n");
}

export function sessionHelp() {
	return [
		"blender_session actions (session lifecycle and ownership; no Gateway operations):",
		"  list | status | doctor | attach | claim | detach | release",
		"  grant / revoke / grants (write scope: exclusive | collection:NAME | prefix:NAME | object:NAME)",
		"  pause / resume (human only; an agent call returns human_action_required)",
		"  mark_read (clear human_modified conflicts) | presence | heartbeat",
		"  start / stop (virtual-gui only; requires the human's virtual-gui permission)",
		"  txn (op=snapshot|restore|list|prune|mark|revert|marks|drop|help; snapshot/restore need an exclusive grant)",
	].join("\n");
}

export function toolResult(textValue, details, isError = false) {
	return { content: [{ type: "text", text: textValue }], details, isError };
}

export function createBlenderSessionTool(deps) {
	const ensureHost = deps.ensureHost;
	const callerFor = deps.callerFor;
	const virtualGuiPermission = deps.virtualGuiPermission;
	return {
		name: SESSION_TOOL_NAME,
		label: "Blender session",
		description: SESSION_TOOL_DESCRIPTION,
		promptSnippet: SESSION_TOOL_PROMPT_SNIPPET,
		promptGuidelines: SESSION_TOOL_PROMPT_GUIDELINES,
		parameters: SESSION_TOOL_PARAMETERS,
		async execute(_toolCallId, rawArgs, _signal, _onUpdate, ctx) {
			const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
			const action = text(args.action).trim() || "list";
			if (!SESSION_ACTIONS.includes(action)) return toolResult(`SESSION ${action || "?"} failed · invalid_params · unknown session action: ${action}\nfix: use action=help`, { ok: false, code: "invalid_params" }, true);
			const problem = validateSessionArgs(action, args);
			if (problem) return toolResult(`SESSION ${action} failed · invalid_params · ${problem}\nfix: use action=help`, { ok: false, code: "invalid_params" }, true);
			if (action === "help") return toolResult(sessionHelp(), { ok: true, action: "help" });
			if (action === "start" && virtualGuiPermission?.allowed?.() !== true) {
				const permission = virtualGuiPermission?.view?.() ?? { allowed: false, source: "default", updatedAt: null };
				const denied = {
					ok: false,
					code: "virtual_gui_not_allowed",
					stage: "session",
					message: "virtual-gui is denied by default; only the human can grant runtime permission",
					fix: "ask the human to run /blender virtual-gui allow in this session; permission is runtime-only and resets to denied when the host stops or reloads",
					evidence: { permission },
				};
				return toolResult(formatSessionFailure("start", denied), denied, true);
			}
			let gateway;
			try {
				gateway = await ensureHost(ctx);
			} catch (error) {
				return toolResult(`SESSION ${action} failed · gateway_unreachable · ${error.message}`, { ok: false, code: "gateway_unreachable" }, true);
			}
			const caller = callerFor(ctx, gateway);
			if (!caller) return toolResult(`SESSION ${action} failed · caller_identity_required · no caller identity is available for this tool call`, { ok: false, code: "caller_identity_required" }, true);
			if (action === "status") {
				const status = gateway.status();
				const sessions = gateway.sessions.listFor(caller);
				return toolResult(formatSessionStatus(status, sessions), { ok: true, action, status, sessions });
			}
			if (action === "doctor") {
				const report = await gateway.doctor();
				const sessionDoctor = gateway.sessions.doctor(caller);
				return toolResult(formatSessionDoctor(report, sessionDoctor), { ok: true, action, doctor: report, session: sessionDoctor });
			}
			if (action === "txn") {
				const body = { op: text(args.op).trim() || "list", args: buildTxnArgs(args), writeScope: "exclusive" };
				if (present(args.session_id)) body.sessionId = text(args.session_id).trim();
				const result = await gateway.txnAction(caller, body);
				if (result.ok === false) return toolResult(formatSessionFailure("txn", result), result, true);
				return toolResult(formatTxnResult(body.op, result), result);
			}
			const result = await gateway.sessionAction(caller, action, buildSessionPayload(action, args));
			if (result.ok === false) return toolResult(formatSessionFailure(action, result), result, true);
			if (action === "list") return toolResult(formatSessionList(result.sessions), result);
			return toolResult(formatSessionResult(action, result), result);
		},
	};
}
