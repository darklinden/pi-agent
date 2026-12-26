import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callerView, fail } from "./session.mjs";

export const TXN_OPS = ["snapshot", "restore", "list", "prune", "mark", "revert", "marks", "drop", "help", "edit_begin", "edit_check", "edit_accept", "edit_revert", "edit_status"];
export const TXN_READ_OPS = new Set(["list", "marks", "help", "edit_status"]);
export const TXN_TOOL_OPS = ["snapshot", "restore", "list", "prune", "mark", "revert", "marks", "drop", "help"];

export class TransactionService {
	constructor(options = {}) {
		this.dir = options.dir ?? null;
		this.now = typeof options.now === "function" ? options.now : Date.now;
		this.execute = typeof options.execute === "function" ? options.execute : null;
		this.auditFile = this.dir ? join(this.dir, "audit.jsonl") : null;
		this.seq = 0;
		if (this.auditFile && existsSync(this.auditFile)) {
			try {
				this.seq = readFileSync(this.auditFile, "utf8").split("\n").filter(Boolean).length;
			} catch {
				this.seq = 0;
			}
		}
	}

	audit(entry) {
		const record = { seq: this.seq + 1, at: this.now(), ...entry };
		this.seq = record.seq;
		if (this.auditFile) {
			try {
				mkdirSync(this.dir, { recursive: true, mode: 0o700 });
				appendFileSync(this.auditFile, `${JSON.stringify(record)}\n`, { mode: 0o600 });
			} catch {}
		}
		return record;
	}

	readAudit(limit = 100) {
		if (!this.auditFile || !existsSync(this.auditFile)) return [];
		try {
			const lines = readFileSync(this.auditFile, "utf8").split("\n").filter(Boolean);
			return lines.slice(-Math.max(1, Number(limit) || 100)).map((line) => JSON.parse(line));
		} catch {
			return [];
		}
	}

	async run(op, args) {
		if (!this.execute) {
			return fail("txn_unavailable", "txn", "no transaction executor is configured for this gateway", "check that the bundled Blender runtime is reachable from the addon", { op });
		}
		try {
			const result = await this.execute(op, args || {});
			return { ok: true, result };
		} catch (error) {
			return fail("txn_failed", "txn", String(error?.message ?? error), "use blender_session action=txn op=list to inspect snapshots, then retry", { op, code: error?.code ?? null });
		}
	}
}

function auditView(record, service) {
	return { seq: record.seq, at: record.at, file: service.auditFile, decision: record.decision, code: record.code ?? null };
}

export async function dispatchTxnAction(registry, service, caller, body) {
	const payload = body && typeof body === "object" ? body : {};
	const op = String(payload.op || "list").trim() || "list";
	const args = payload.args && typeof payload.args === "object" && !Array.isArray(payload.args) ? payload.args : {};
	const sessionId = payload.sessionId === undefined ? undefined : String(payload.sessionId);
	const base = { caller: callerView(caller), sessionId: sessionId ?? null, op, args };
	if (!TXN_OPS.includes(op)) {
		const result = fail("invalid_params", "txn", `unknown txn op: ${op}`, `use one of ${TXN_TOOL_OPS.join(", ")}`, { op });
		const record = service.audit({ ...base, decision: "denied", code: "invalid_params" });
		return { ...result, audit: auditView(record, service) };
	}
	let gate = null;
	if (TXN_READ_OPS.has(op)) gate = registry.readGate(caller, { sessionId, instanceId: payload.instanceId });
	else {
		const write = registry.authorizeWrite(caller, sessionId, "exclusive", {});
		if (!write.ok) gate = write;
	}
	if (gate) {
		const record = service.audit({ ...base, decision: "denied", code: gate.code });
		return { ...gate, audit: auditView(record, service) };
	}
	const record = service.audit({ ...base, decision: "allowed" });
	const outcome = await service.run(op, args);
	if (!outcome.ok) return { ...outcome, op, audit: auditView(record, service) };
	const result = outcome.result ?? null;
	const resultOk = !(result && typeof result === "object" && result.ok === false);
	return { ok: resultOk, op, result, audit: auditView(record, service) };
}
