import { getOp, planGateMode } from "./op-catalog.mjs";
import { redactSecrets, scrubSecrets } from "./python-kernel.mjs";

const NL = String.fromCharCode(10);
const PLAN_TEXT_LIMIT = 12000;
const ATTACH_DEFAULT_OPS = new Set(["img_digest", "qc_compare", "visualreport_report", "qc_visual_report", "shapesolve_solve"]);

export function opHelpText() {
	return [
		"blender_op 动作（catalog 算子与参数搜索；执行型需要 GUI 会话）：",
		"  action=plan   op=<catalog op> args={...}：36 family / 239 op 的主入口（op=catalog 看目录）",
		"  action=loop   op=start|status|stop|board|export|help|bench：参数搜索内环（target=gui|session）",
		"  action=opt    op=analyze|join|help：对象精简分析/合并",
		"  action=preset op=list|get|apply|save|delete|export|import|help：配方库",
		"旧工具迁移：blender_rt_plan → action=plan；blender_rt_loop → action=loop；",
		"  blender_rt_opt → action=opt；blender_rt_preset → action=preset。",
	].join(NL);
}

function plainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function redactValue(value, seen = new WeakSet()) {
	if (typeof value === "string") return scrubSecrets(value);
	if (value === null || typeof value !== "object") return value;
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	if (Array.isArray(value)) return value.map((item) => redactValue(item, seen));
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item, seen)]));
}

export function parseArgsObject(raw) {
	if (raw === undefined || raw === null) return { ok: true, value: {} };
	if (typeof raw === "string") {
		const input = raw.trim();
		if (!input || input === "{}") return { ok: true, value: {} };
		let parsed;
		try {
			parsed = JSON.parse(input);
		} catch {
			return { ok: false, error: `args 不是合法 JSON 对象：${redactSecrets(raw).slice(0, 200)}` };
		}
		if (!plainObject(parsed)) return { ok: false, error: `args 必须是 JSON 对象：${redactSecrets(raw).slice(0, 200)}` };
		return { ok: true, value: parsed };
	}
	if (!plainObject(raw)) return { ok: false, error: "args 必须是 JSON 对象" };
	return { ok: true, value: raw };
}

export function buildOptArgs(raw) {
	return parseArgsObject(raw);
}

export function buildPresetArgs(args) {
	const input = plainObject(args) ? args : {};
	const textValue = (value) => value === undefined || value === null ? "" : String(value);
	const splitList = (value) => textValue(value).split(",").map((part) => part.trim()).filter(Boolean);
	const result = {};
	if (textValue(input.name)) result.name = textValue(input.name);
	if (textValue(input.kind)) result.kind = textValue(input.kind);
	if (textValue(input.note)) result.note = textValue(input.note);
	if (textValue(input.path)) result.path = textValue(input.path);
	if (textValue(input.tags)) result.tags = splitList(input.tags);
	if (textValue(input.names)) result.names = splitList(input.names);
	if (textValue(input.targets)) result.targets = splitList(input.targets);
	if (input.data !== undefined && input.data !== null) {
		let parsed = input.data;
		if (typeof input.data === "string") {
			try {
				parsed = JSON.parse(input.data);
			} catch (error) {
				return { ok: false, error: `data 不是合法 JSON: ${String(error?.message ?? error).slice(0, 120)}` };
			}
		}
		if (!plainObject(parsed)) return { ok: false, error: "data 必须是 JSON 对象，不能是数组或标量" };
		result.data = { ...parsed };
	}
	if (input.overwrite === false) result.overwrite = false;
	return { ok: true, args: result };
}

export function actionOpError(action, raw) {
	const op = raw === undefined || raw === null ? "" : String(raw).trim();
	if (!op) return null;
	if (action === "plan") {
		if (["loop", "opt", "preset"].includes(op)) {
			const routes = { loop: "start|status|stop|board|export|bench|help", opt: "analyze|join|help", preset: "list|get|apply|save|delete|export|import|help" };
			return `op "${op}" 不属于 action=plan；应改用 action=${op}，可用：${routes[op]}`;
		}
		return null;
	}
	const allowed = action === "loop" ? ["start", "status", "stop", "board", "export", "bench", "help"] : action === "opt" ? ["analyze", "join", "help"] : ["list", "get", "apply", "save", "delete", "export", "import", "help"];
	if (allowed.includes(op)) return null;
	for (const other of ["loop", "opt", "preset"]) {
		if (other === action) continue;
		const otherAllowed = other === "loop" ? ["start", "status", "stop", "board", "export", "bench", "help"] : other === "opt" ? ["analyze", "join", "help"] : ["list", "get", "apply", "save", "delete", "export", "import", "help"];
		if (otherAllowed.includes(op)) return `op "${op}" 不属于 action=${action}；应改用 action=${other}。action=${action} 可用：${allowed.join(" | ")}`;
	}
	if (getOp(op)) return `op "${op}" 不属于 action=${action}；它是 catalog op，应改用 action=plan。action=${action} 可用：${allowed.join(" | ")}`;
	return `未知 ${action} 子动作 op="${op}"；可用：${allowed.join(" | ")}`;
}

export function planRequestBody(op, argsIn, payload, routed = {}) {
	const mode = planGateMode(op, payload?.dry_run === true);
	const body = { op, args: payload };
	if (!mode.sessionRead && !mode.readOnly) body.write_scope = String(argsIn?.write_scope ?? "").trim() || "exclusive";
	if (routed.sessionId) body.sessionId = String(routed.sessionId);
	if (routed.instanceId) body.instanceId = String(routed.instanceId);
	return body;
}

export function shouldAttachImages(op, explicit) {
	if (explicit !== undefined) return explicit === true;
	return ATTACH_DEFAULT_OPS.has(op);
}

function imagePathOf(value) {
	if (typeof value === "string") return value;
	if (!plainObject(value)) return "";
	for (const key of ["path", "crop", "out", "file"]) if (typeof value[key] === "string" && value[key]) return value[key];
	return "";
}

export function planImagePaths(result) {
	const rows = [];
	const push = (value) => {
		const path = imagePathOf(value);
		if (path) rows.push(path);
	};
	if (plainObject(result)) {
		if (Array.isArray(result.images)) result.images.forEach(push);
		else if (plainObject(result.images)) {
			for (const key of ["overlay", "sheet", "crops", "per_view"]) {
				const value = result.images[key];
				if (Array.isArray(value)) value.forEach(push);
				else if (value) push(value);
			}
		}
		for (const key of ["overlay", "sheet", "diff_heat", "annotated", "atlas", "out"]) push(result[key]);
		if (Array.isArray(result.crops)) result.crops.forEach(push);
		if (Array.isArray(result.views)) result.views.forEach(push);
		if (plainObject(result.overlay)) push(result.overlay);
		if (plainObject(result.sheet)) push(result.sheet);
	}
	return [...new Set(rows.filter(Boolean))];
}

export function planEnvelope(op, result) {
	const source = plainObject(result) ? result : { value: result };
	const verdict = source.verdict || source.state || (source.ok === false ? "fail" : source.ok === true ? (source.clean === false ? "degraded" : "pass") : null);
	const limitText = (value, max) => String(value ?? "").slice(0, max);
	let defects = [];
	for (const key of ["top_defects", "offenders", "defects", "failures", "errors"]) {
		if (Array.isArray(source[key])) {
			defects = source[key];
			break;
		}
	}
	const top = defects.slice(0, 5).map((raw, index) => {
		if (!plainObject(raw)) return { id: `D${index + 1}`, code: limitText(raw, 80) };
		return {
			id: raw.id || `D${index + 1}`,
			code: limitText(raw.code || raw.kind || raw.class || raw.error || "issue", 60),
			severity: raw.severity || null,
			object: raw.object || raw.a || raw.name || null,
			measured: raw.measured || (raw.volume_mm3 !== undefined ? { volume_mm3: raw.volume_mm3 } : raw.depth_mm !== undefined ? { depth_mm: raw.depth_mm } : null),
			fix_hint: raw.fix_hint || raw.repair || null,
		};
	});
	const rawNext = Array.isArray(source.next) ? source.next : Array.isArray(source.repairs) ? source.repairs : [];
	const next = rawNext.slice(0, 3).map((item) => {
		if (typeof item === "string") return { op: limitText(item, 120) };
		const row = plainObject(item) ? item : {};
		return { op: limitText(row.op || row.name || "next", 80), args: plainObject(row.args) ? row.args : null, why: limitText(row.why || "", 120) };
	});
	const envelope = {
		contract: "receipt.v2",
		op,
		verdict,
		summary: limitText(source.summary || source.note || source.error || source.hint || "", 160),
		top_defects: top,
		next,
		images: planImagePaths(source).slice(0, 2),
		provenance: { ms: typeof source.ms === "number" ? source.ms : null },
	};
	const counts = source.counts || source.totals || null;
	if (plainObject(counts)) envelope.counts = counts;
	if (plainObject(source.detail)) envelope.detail = { path: source.detail.path || null, bytes: source.detail.bytes || null, id: source.detail.id || null };
	try {
		if (JSON.stringify(envelope).length > 2000) {
			envelope.top_defects = top.slice(0, 3);
			envelope.next = next.slice(0, 2);
			delete envelope.counts;
			if (!(plainObject(envelope.detail) && Number(envelope.detail.bytes) > 0)) delete envelope.detail;
		}
	} catch {}
	return envelope;
}

export function formatPlanResponse(op, result, attachment = {}) {
	const safeResult = redactValue(result);
	const serialized = typeof safeResult === "string" ? safeResult : JSON.stringify(safeResult, null, 1) ?? "";
	const envelope = planEnvelope(op, safeResult);
	const used = Array.isArray(attachment?.used) ? attachment.used.filter(Boolean) : [];
	const failed = Array.isArray(attachment?.failed) ? attachment.failed.filter(Boolean) : [];
	let attachNote = "";
	if (used.length) attachNote += `${NL}附图：${used.length} 张（${used.join(" · ")}）`;
	if (failed.length) attachNote += `${NL}⚠ 部分图未附：${failed.slice(0, 2).join(" · ")}`;
	const head = `OP ${op} ok · ${serialized.length} chars · verdict=${String(envelope.verdict ?? "")}${envelope.summary ? ` · ${envelope.summary}` : ""}${attachNote}${NL}`;
	const clipped = serialized.length > PLAN_TEXT_LIMIT ? `${serialized.slice(0, PLAN_TEXT_LIMIT)}${NL}…[已截断，共 ${serialized.length} 字符；结构化全量见后端 results/ 目录或用 blender_run(kind=headless, out_json=…) 落盘]` : serialized;
	return { text: head + clipped, envelope, result: safeResult };
}

function asArray(value) {
	return Array.isArray(value) ? value : [];
}

export function formatPresetResponse(op, result) {
	const sanitized = redactValue(result);
	const source = plainObject(sanitized) ? sanitized : {};
	const lines = [`PRESET ${op} ok`];
	if (op === "list") {
		const presets = asArray(source.presets).map((row) => plainObject(row) ? { name: String(row.name ?? ""), kind: String(row.kind ?? ""), keys: Number(row.keys ?? 0) } : { name: "", kind: "", keys: 0 });
		lines.push(`共 ${String(source.count ?? presets.length)} 个：${presets.map((preset) => `${preset.name}(${preset.kind},${preset.keys}键)`).join(" · ")}`);
		lines.push(`目录：${String(source.dir ?? "")}`);
	} else if (op === "apply") {
		const report = plainObject(source.report) ? source.report : {};
		const applied = asArray(report.applied);
		const skipped = asArray(report.skipped);
		const errors = asArray(report.errors);
		lines.push(`配方 ${String(source.preset ?? "")} · 目标 ${JSON.stringify(source.targets)} · 写入 ${applied.length} 项`);
		if (skipped.length) lines.push(`跳过：${JSON.stringify(skipped).slice(0, 300)}`);
		if (errors.length) lines.push(`错误：${JSON.stringify(errors).slice(0, 300)}`);
	} else {
		lines.push(JSON.stringify(source).slice(0, 900));
	}
	return lines.join(NL);
}

export function formatLoopResponse(op, result, sessionName = "") {
	const sanitized = redactValue(result);
	if (sessionName) return `LOOP ${op} (session=${sessionName}) ok · ${JSON.stringify(sanitized).slice(0, 6000)}`;
	return `LOOP ${op} ${JSON.stringify(sanitized)}`;
}

export function formatOptResponse(op, result) {
	return `OPT ${op} ${JSON.stringify(redactValue(result))}`;
}

export function opFailure(result, fallback = "操作失败") {
	const code = String(result?.code || result?.errorKind || "backend_error");
	const message = redactSecrets(String(result?.message || result?.error || result?.failure?.message || fallback));
	const lines = [`${code}: ${message}`];
	const next = result?.next_action || result?.fix || result?.failure?.fix;
	if (next) lines.push(`next_action: ${redactSecrets(String(next))}`);
	if (result?.hint) lines.push(`hint: ${redactSecrets(String(result.hint))}`);
	if (result?.did_you_mean) lines.push(`did_you_mean: ${plainObject(result.did_you_mean) ? `${String(result.did_you_mean.op ?? "")} (family=${String(result.did_you_mean.family ?? "")})` : String(result.did_you_mean)}`);
	const safeResult = redactValue(result);
	return { text: lines.join(NL), details: { ok: false, ...(plainObject(safeResult) ? safeResult : {}), code, error: message }, isError: true };
}

export function invalidParams(message, next_action) {
	return { ok: false, code: "invalid_params", error: message, message, next_action: next_action || "核对 action、op 与 args；用 blender_op action=plan op=catalog args={full:true} 查可用算子", stage: "params" };
}

export function opToolResult(text, details, isError = false) {
	return { content: [{ type: "text", text }], details, isError };
}
