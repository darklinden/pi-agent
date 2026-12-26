import { readFileSync } from "node:fs";
import { OP_TOOL_PARAMETERS } from "./op-catalog.mjs";
import { actionOpError, buildPresetArgs, formatLoopResponse, formatOptResponse, formatPlanResponse, formatPresetResponse, invalidParams, opFailure, opHelpText, opToolResult, parseArgsObject, planImagePaths, planRequestBody, redactValue, shouldAttachImages } from "./op-response.mjs";
import { MAX_INLINE_IMAGE_BYTES, redactSecrets } from "./python-kernel.mjs";

export const OP_TOOL_NAME = "blender_op";
export const OP_TOOL_DESCRIPTION = "【catalog 算子与参数搜索】action=plan（默认）执行 36 family / 239 op 的参考 catalog 算子；op=\"catalog\" 查目录（支持 family、query/op、capability、write_scope、view、limit/offset/page/page_size）。写操作先经会话归属、状态、写 scope 授权；只读/session-free 按 op-policy 免写授权，host-local 与专用路由未装配时明确报不可用。dry_run 只做参数解析，不解析会话、不申请授权、不向 Blender 发送请求。action=loop 是 kernel.runner 内环（start/status/stop/board/export/bench/help），action=opt 是对象精简（analyze/join），action=preset 是配方库（list/get/apply/save/delete/export/import）。回执统一 plan 信封 receipt.v2，附图按需本地 inline；未知 op/参数错误结构化返回。";
export const OP_TOOL_PROMPT_SNIPPET = "Run the validated 36-family Blender op catalog plus loop, opt and preset actions with receipt.v2 result shaping";
export const OP_TOOL_PROMPT_GUIDELINES = [
	"Call blender_op action=plan op=catalog first when unsure about family, op names, parameters or write scopes; args={full:true} returns structured caps and route metadata.",
	"Catalog and help are session-free. Dry-run returns a local dry-run result without resolving a session, requesting write authorization or dispatching to Blender; read-only plan ops still need a ready GUI session unless session-free or host-local.",
	"Writes require a ready owned session and a covering write_scope grant. Missing sessions, foreign ownership, pause, human edits and narrowing grants return structural failures and never fall back to headless.",
	"loop/opt/preset are separate actions with their own subactions; loop target=session needs a headless worker and returns worker_unavailable until that host channel is delivered.",
	"Plan receipts are verdict-first receipt.v2 with bounded text and inline PNG artifacts; do not treat degraded or ok=false as success.",
];

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function readPng(path) {
	try {
		const bytes = readFileSync(path);
		if (bytes.length < PNG_SIGNATURE.length || PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) return { ok: false, reason: "不是 PNG" };
		return { ok: true, bytes };
	} catch {
		return { ok: false, reason: "读不到" };
	}
}

function failure(error, prefix) {
	const code = typeof error?.code === "string" ? error.code : "gateway_unreachable";
	const message = redactSecrets(String(error?.message ?? error));
	const problem = { ok: false, code, error: `${prefix}失败 · ${message}`, message: `${prefix}失败 · ${message}`, next_action: "检查 pi-blender Gateway 是否运行（blender_session action=status），再重试。" };
	const shaped = opFailure(problem, prefix);
	return opToolResult(shaped.text, shaped.details, true);
}

function rejected(result, prefix) {
	const shaped = opFailure(result, prefix);
	return opToolResult(shaped.text, shaped.details, true);
}

async function attachPlanImages(result, paths, enabled, maxInlineBytes) {
	if (!enabled) return { content: [], used: [], failed: [], records: [] };
	const content = [];
	const used = [];
	const failed = [];
	const records = [];
	let usedBytes = 0;
	const seen = new Set();
	for (const path of paths) {
		if (content.length >= 2) break;
		if (!path || seen.has(path)) continue;
		seen.add(path);
		const loaded = readPng(path);
		if (!loaded.ok) {
			failed.push(`${path}（${loaded.reason}）`);
			continue;
		}
		if (loaded.bytes.length > maxInlineBytes - usedBytes) {
			failed.push(`${path}（超过 inline 预算 ${loaded.bytes.length}B）`);
			records.push({ path, bytes: loaded.bytes.length, inline: false });
			continue;
		}
		usedBytes += loaded.bytes.length;
		content.push({ type: "image", data: loaded.bytes.toString("base64"), mimeType: "image/png" });
		used.push(path);
		records.push({ path, bytes: loaded.bytes.length, inline: true });
	}
	return { content, used, failed, records };
}

export function createBlenderOpTool(deps = {}) {
	const ensureHost = deps.ensureHost;
	const callerFor = deps.callerFor;
	const configuredLimit = Number(deps.maxInlineImageBytes);
	const maxInlineBytes = Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : MAX_INLINE_IMAGE_BYTES;
	return {
		name: OP_TOOL_NAME,
		label: "Blender op catalog",
		description: OP_TOOL_DESCRIPTION,
		promptSnippet: OP_TOOL_PROMPT_SNIPPET,
		promptGuidelines: OP_TOOL_PROMPT_GUIDELINES,
		parameters: OP_TOOL_PARAMETERS,
		async execute(_toolCallId, rawArgs, _signal, _onUpdate, ctx) {
			const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
			const action = args.action === undefined || args.action === null ? "plan" : String(args.action).trim().toLowerCase() || "plan";
			if (action === "help") return opToolResult(opHelpText(), { ok: true, action: "help" }, false);
			if (!["plan", "loop", "opt", "preset"].includes(action)) {
				const problem = invalidParams(`未知 blender_op action：${action}`, "可用 action：plan | loop | opt | preset | help");
				const shaped = opFailure(problem);
				return opToolResult(shaped.text, shaped.details, true);
			}
			const actionError = actionOpError(action, args.op);
			if (actionError) {
				const shaped = opFailure(invalidParams(actionError, action === "plan" ? "用 catalog 查公开算子；loop/opt/preset 子动作须传对应 action" : "核对 action 与 op 组合"));
				return opToolResult(shaped.text, shaped.details, true);
			}
			let loopBody = null;
			if (action === "loop") {
				const target = args.target === undefined || args.target === null ? "gui" : String(args.target).trim() || "gui";
				if (target !== "gui" && target !== "session") {
					const shaped = opFailure(invalidParams("loop target 只能是 gui 或 session", "target=gui 走 GUI 内环；target=session 需要持久无头 worker"));
					return opToolResult(shaped.text, shaped.details, true);
				}
				let spec = args.spec === undefined || args.spec === null ? {} : args.spec;
				if (typeof spec === "string") {
					const parsedSpec = parseArgsObject(spec);
					if (!parsedSpec.ok) {
						const shaped = opFailure(invalidParams(`spec ${parsedSpec.error}`, "spec 传 JSON 对象，例如 {\"iterations\":100}"));
						return opToolResult(shaped.text, shaped.details, true);
					}
					spec = parsedSpec.value;
				} else if (typeof spec !== "object" || Array.isArray(spec)) {
					const shaped = opFailure(invalidParams("spec 必须是 JSON 对象"));
					return opToolResult(shaped.text, shaped.details, true);
				}
				const op = args.op === undefined || args.op === null ? "status" : String(args.op).trim() || "status";
				loopBody = {
					op,
					target,
					write_scope: args.write_scope === undefined || args.write_scope === null ? "exclusive" : String(args.write_scope).trim() || "exclusive",
					spec,
					history: args.history || 8,
					board: args.board || 0,
					limit: args.limit || 10,
					groups: !(args.groups === false),
					path: args.path,
					top: args.top || 1,
					include_variants: !!args.include_variants,
					note: args.note || "",
					iterations: args.iterations || 5000,
				};
			}
			let parsedArgs = null;
			let presetArgs = null;
			if (action === "plan" || action === "opt") {
				parsedArgs = parseArgsObject(args.args);
				if (!parsedArgs.ok) {
					const shaped = opFailure(invalidParams(parsedArgs.error, action === "plan" ? "args 传 JSON 对象，例如 {\"family\":\"audit\"}" : "opt args 传 JSON 对象"));
					return opToolResult(shaped.text, shaped.details, true);
				}
			}
			if (action === "preset") {
				presetArgs = buildPresetArgs(args);
				if (!presetArgs.ok) {
					const shaped = opFailure(invalidParams(presetArgs.error, "data 传 JSON 对象或对象字符串，例如 data={\"k\":1}"));
					return opToolResult(shaped.text, shaped.details, true);
				}
			}
			let gateway;
			try {
				gateway = await ensureHost(ctx);
			} catch (error) {
				return failure(error, "OP ");
			}
			const caller = typeof callerFor === "function" ? callerFor(ctx, gateway) : null;
			if (!caller) {
				const shaped = opFailure({ ok: false, code: "caller_identity_required", error: "no caller identity is available for blender_op", next_action: "通过 pi extension 调用，或提供调用者头后重试。" });
				return opToolResult(shaped.text, shaped.details, true);
			}
			if (action === "opt" && args.op !== undefined && args.op !== null && String(args.op).trim() === "help") {
				const text = "OPT help：analyze 分析对象精简候选；join 合并精简后的对象；help 显示本帮助。";
				return opToolResult(text, { ok: true, action: "opt", op: "help", result: { ok: true, help: text } }, false);
			}
			const sessionIdInput = args.session_id === undefined || args.session_id === null ? "" : String(args.session_id).trim();
			if (action === "plan") {
				const op = args.op === undefined || args.op === null ? "status" : String(args.op).trim() || "status";
				const payload = { ...parsedArgs.value };
				if (op === "report" && args.path !== undefined && args.path !== null && String(args.path).trim()) payload.path = String(args.path);
				let response;
				try {
					const body = planRequestBody(op, args, payload, sessionIdInput ? { sessionId: sessionIdInput } : {});
					response = await gateway.planAction(caller, body);
				} catch (error) {
					return failure(error, `OP ${op} `);
				}
				if (!response || response.ok !== true) return rejected(response ?? { ok: false, code: "backend_error", error: "empty gateway response" }, `OP ${op} `);
				const explicitAttach = args.attach_images === undefined ? undefined : args.attach_images === true;
				const attached = await attachPlanImages(response.result, planImagePaths(response.result), shouldAttachImages(op, explicitAttach), maxInlineBytes);
				const shaped = formatPlanResponse(op, response.result, { used: attached.used, failed: attached.failed });
				const logicalOk = !(response.result !== null && typeof response.result === "object" && !Array.isArray(response.result) && response.result.ok === false);
				return { content: [{ type: "text", text: shaped.text }, ...attached.content], details: { ok: logicalOk, action: "plan", op, result: shaped.result, envelope: shaped.envelope, ...(attached.records.length ? { images: attached.records } : {}) }, isError: !logicalOk };
			}
			if (action === "loop") {
				let response;
				try {
					if (sessionIdInput) loopBody.sessionId = sessionIdInput;
					response = await gateway.loopAction(caller, loopBody);
				} catch (error) {
					return failure(error, "LOOP ");
				}
				if (!response || response.ok !== true) return rejected(response ?? { ok: false, code: "backend_error", error: "empty gateway response" }, `LOOP ${loopBody.op} `);
				const logicalOk = !(response.result !== null && typeof response.result === "object" && !Array.isArray(response.result) && response.result.ok === false);
				const text = formatLoopResponse(loopBody.op, response.result);
				return opToolResult(text, { ok: logicalOk, action: "loop", op: loopBody.op, target: loopBody.target, result: redactValue(response.result) }, !logicalOk);
			}
			if (action === "opt") {
				const op = args.op === undefined || args.op === null ? "analyze" : String(args.op).trim() || "analyze";
				const body = { op, args: Object.keys(parsedArgs.value).length ? parsedArgs.value : undefined, write_scope: args.write_scope === undefined || args.write_scope === null ? "exclusive" : String(args.write_scope).trim() || "exclusive" };
				if (sessionIdInput) body.sessionId = sessionIdInput;
				let response;
				try {
					response = await gateway.optAction(caller, body);
				} catch (error) {
					return failure(error, `OPT ${op} `);
				}
				if (!response || response.ok !== true) return rejected(response ?? { ok: false, code: "backend_error", error: "empty gateway response" }, `OPT ${op} `);
				const logicalOk = !(response.result !== null && typeof response.result === "object" && !Array.isArray(response.result) && response.result.ok === false);
				return opToolResult(formatOptResponse(op, response.result), { ok: logicalOk, action: "opt", op, result: redactValue(response.result) }, !logicalOk);
			}
			const op = args.op === undefined || args.op === null ? "list" : String(args.op).trim() || "list";
			const body = { op, args: presetArgs.args, write_scope: args.write_scope === undefined || args.write_scope === null ? "exclusive" : String(args.write_scope).trim() || "exclusive" };
			if (sessionIdInput) body.sessionId = sessionIdInput;
			let response;
			try {
				response = await gateway.presetAction(caller, body);
			} catch (error) {
				return failure(error, `PRESET ${op} `);
			}
			if (!response || response.ok !== true) return rejected(response ?? { ok: false, code: "backend_error", error: "empty gateway response" }, `PRESET ${op} `);
			return opToolResult(formatPresetResponse(op, response.result), { ok: true, action: "preset", op, result: redactValue(response.result) }, false);
		},
	};
}
