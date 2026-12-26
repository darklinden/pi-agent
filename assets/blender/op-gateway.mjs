import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertGuardedPath, guardRootOf } from "./path-guard.mjs";
import { catalogHelpPayload, catalogPayload, getOp, helpAllText, OP_PLAN_META_OPS, planGateMode, planOpSuggestion } from "./op-catalog.mjs";
import { buildOptArgs, buildPresetArgs, invalidParams, redactValue } from "./op-response.mjs";
import { runShapeSearch } from "./op-shape-search.mjs";
import { callerKey, fail, normalizeCaller, ownerMatches, statusForResult } from "./session.mjs";
import { toBlenderPath } from "./settings.mjs";

const PLAN_TIMEOUT_MS = 300000;
const LOOP_TIMEOUT_MS = 60000;
const PRESET_TIMEOUT_MS = 300000;
const OPT_OPS = new Set(["opt_analyze", "opt_join", "analyze", "join", "help"]);

function plain(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function runtimeEnvironment(gateway) {
	const platform = gateway.platform ?? process.platform;
	const env = gateway.env ?? process.env;
	const homedir = gateway.homedir ?? "";
	const wsl = platform === "linux" && Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
	return {
		os: platform === "darwin" ? "macos" : platform === "win32" ? "windows" : wsl ? "wsl" : "linux",
		distro: env.WSL_DISTRO_NAME || "Ubuntu",
		home: homedir || env.HOME || "",
	};
}

function runtimePaths(gateway) {
	const runtimeRoot = dirname(gateway.runtimePackageDir);
	const mapping = { platform: gateway.platform, env: gateway.env, blenderExe: gateway.config?.blenderExe };
	const mappedRoot = toBlenderPath(runtimeRoot, mapping);
	const mappedTmp = toBlenderPath(gateway.paths?.dirs?.snapshots ?? "", mapping);
	return { mappedRoot, mappedTmp };
}

function runtimeBootstrap(gateway) {
	const { mappedRoot, mappedTmp } = runtimePaths(gateway);
	const payload = JSON.stringify({ runtime_dir: mappedRoot, win_tmp: mappedTmp, env: runtimeEnvironment(gateway) });
	return [
		"import sys as _pi_op_sys, json as _pi_op_json",
		`if ${JSON.stringify(mappedRoot)} not in _pi_op_sys.path:`,
		`    _pi_op_sys.path.insert(0, ${JSON.stringify(mappedRoot)})`,
		"from dsh_blender_runtime.kernel import kit as _pi_op_kit",
		"if not getattr(_pi_op_kit.api, \"_pi_op_legacy_module_aliases\", False):",
		"    _pi_op_kit_api = _pi_op_kit.api",
		"    def _pi_op_compat_api(address, *args, **kwargs):",
		"        if isinstance(address, str):",
		"            address = {\"vehicle\": \"assembly.vehicle\", \"img\": \"render.imgtools\", \"gate\": \"workflow.gate\"}.get(address, address)",
		"        return _pi_op_kit_api(address, *args, **kwargs)",
		"    _pi_op_compat_api._pi_op_legacy_module_aliases = True",
		"    _pi_op_kit.api = _pi_op_compat_api",
		"for _pi_op_module in list(_pi_op_sys.modules.values()):",
		"    if getattr(_pi_op_module, \"__name__\", \"\").startswith(\"dsh_blender_runtime.\") and hasattr(_pi_op_module, \"_api\"):",
		"        _pi_op_module._api = _pi_op_kit.api",
		"from dsh_blender_runtime.kernel import boot as _pi_op_boot",
		`_pi_op_boot.invoke(_pi_op_json.loads(${JSON.stringify(payload)}), globals())`,
	].join("\n");
}

async function sendRuntimeCode(gateway, code, timeoutMs, instanceId) {
	const options = { timeoutMs };
	if (instanceId) options.instanceId = instanceId;
	const raw = await gateway.send("execute_code", { code: `${runtimeBootstrap(gateway)}\n${code}` }, options);
	return raw;
}

function extractLoopResult(raw) {
	const text = typeof raw === "string" ? raw : typeof raw?.result === "string" ? raw.result : typeof raw?.raw === "string" ? raw.raw : "";
	const lines = text.split(/\r?\n/);
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = lines[index].trim();
		if (!line.startsWith("LOOP ")) continue;
		try {
			return { ok: true, value: JSON.parse(line.slice(5).trim()) };
		} catch {}
	}
	return { ok: false, error: `addon returned no parseable LOOP result: ${text.slice(0, 240)}` };
}

export const RENDER_BUSY_NEXT_ACTION =
	'Blender 仍在渲染；用 blender_op(op="render_wait", args={timeout_ms:…}) 等空闲后再发。blender_run(kind="render") 仍走 GUI 主线程，不能绕过此门禁；若任务适合无头，可改用 blender_run(action="submit", kind="headless")。';

export async function renderGuardModuleCall(gateway, modOp, payload = {}, options = {}) {
	const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 120000;
	const argsJson = JSON.stringify(plain(payload) ? payload : {});
	const code = [
		`K.paths.render_flag_win = ${JSON.stringify(gateway.renderGuard?.runtimeFlagPath ?? "")}`,
		`print("LOOP " + K.api("render.render_guard")["dispatch"](${JSON.stringify(modOp)}, ${JSON.stringify(argsJson)}))`,
	].join("\n");
	const raw = await sendRuntimeCode(gateway, code, timeoutMs, options.instanceId);
	const parsed = extractLoopResult(raw);
	if (parsed.ok) return parsed.value;
	return {
		ok: false,
		code: "addon_result_invalid",
		stage: "addon",
		error: parsed.error,
		raw: raw?.result ?? raw,
	};
}

function pyString(value) {
	return JSON.stringify(String(value));
}

function moduleDispatchCode(address, subOp, args) {
	return [
		"import json as _pi_op_json",
		`_pi_op_out = K.api(${pyString(address)})["dispatch"](${pyString(subOp)}, ${pyString(JSON.stringify(args ?? {}))})`,
		'print("LOOP " + (_pi_op_out if isinstance(_pi_op_out, str) else _pi_op_json.dumps(_pi_op_out, ensure_ascii=False)))',
	].join("\n");
}

function moduleAliasCode(address, name, args) {
	const payload = plain(args) && plain(args.args) ? args.args : args;
	return moduleDispatchCode(address, name, payload ?? {});
}

function directModuleCode(address, name, args) {
	return [
		"import json as _pi_op_json",
		`_pi_op_args = _pi_op_json.loads(${pyString(JSON.stringify(args ?? {}))})`,
		`_pi_op_out = K.api(${pyString(address)})[${pyString(name)}](**_pi_op_args)`,
		'print("LOOP " + (_pi_op_out if isinstance(_pi_op_out, str) else _pi_op_json.dumps(_pi_op_out, ensure_ascii=False)))',
	].join("\n");
}

function generatorDispatchCode(address, subOp, args, runtimeRoot) {
	return [
		"import json as _pi_op_json, os as _pi_op_os, subprocess as _pi_op_subprocess",
		"_pi_op_old_pythonpath = _pi_op_os.environ.get(\"PYTHONPATH\")",
		"_pi_op_original_run = _pi_op_subprocess.run",
		"def _pi_op_generator_run(cmd, *args, **kwargs):",
		"    if isinstance(cmd, (list, tuple)) and cmd and _pi_op_os.path.basename(str(cmd[0])).lower().startswith(\"blender\") and \"-b\" in cmd and \"--factory-startup\" in cmd and \"--python-use-system-env\" not in cmd:",
		"        cmd = list(cmd)",
		"        cmd.insert(cmd.index(\"--factory-startup\") + 1, \"--python-use-system-env\")",
		"    return _pi_op_original_run(cmd, *args, **kwargs)",
		"try:",
		`    _pi_op_os.environ["PYTHONPATH"] = ${pyString(runtimeRoot)} + ((_pi_op_os.pathsep + _pi_op_old_pythonpath) if _pi_op_old_pythonpath else "")`,
		"    _pi_op_subprocess.run = _pi_op_generator_run",
		`    _pi_op_out = K.api(${pyString(address)})["dispatch"](${pyString(subOp)}, ${pyString(JSON.stringify(args ?? {}))})`,
		"finally:",
		"    _pi_op_subprocess.run = _pi_op_original_run",
		"    if _pi_op_old_pythonpath is None:",
		"        _pi_op_os.environ.pop(\"PYTHONPATH\", None)",
		"    else:",
		"        _pi_op_os.environ[\"PYTHONPATH\"] = _pi_op_old_pythonpath",
		'print("LOOP " + (_pi_op_out if isinstance(_pi_op_out, str) else _pi_op_json.dumps(_pi_op_out, ensure_ascii=False)))',
	].join("\n");
}

async function executeCode(gateway, code, timeoutMs, instanceId) {
	const raw = await sendRuntimeCode(gateway, code, timeoutMs, instanceId);
	const parsed = extractLoopResult(raw);
	if (!parsed.ok) return { ok: false, code: "addon_result_invalid", stage: "addon", error: parsed.error, raw: raw?.result ?? raw };
	return { ok: true, value: parsed.value };
}

async function executeModule(gateway, address, subOp, args, timeoutMs, instanceId) {
	const code = address === "geometry.generator" && ["run", "selftest"].includes(subOp)
		? generatorDispatchCode(address, subOp, args, runtimePaths(gateway).mappedRoot)
		: moduleDispatchCode(address, subOp, args);
	return executeCode(gateway, code, timeoutMs, instanceId);
}

const MONTAGE_KEYS = ["cols", "tile", "out", "labels", "grid", "scale_m"];

function montageInvalid(error) {
	return { ok: false, op: "montage", code: "invalid_params", error: `montage: ${error}` };
}

export function montageKwargs(args) {
	if (!plain(args)) return montageInvalid("args 必须是对象");
	const unknown = Object.keys(args).filter((key) => key !== "images" && key !== "paths" && !MONTAGE_KEYS.includes(key));
	if (unknown.length) return montageInvalid(`未知参数：${unknown.join(", ")}`);
	if (args.images !== undefined && !Array.isArray(args.images)) return montageInvalid("images 必须是路径数组");
	if (args.paths !== undefined && !Array.isArray(args.paths)) return montageInvalid("paths 必须是路径数组");
	if (args.images !== undefined && args.paths !== undefined && JSON.stringify(args.images) !== JSON.stringify(args.paths)) {
		return montageInvalid("images 与 paths 别名冲突，不能同时给不同列表");
	}
	const paths = args.images !== undefined ? args.images : args.paths;
	if (!Array.isArray(paths) || paths.length === 0) return montageInvalid("必须提供非空的 images（或 paths）数组");
	if (!paths.every((item) => typeof item === "string" && item.trim().length > 0)) return montageInvalid("images/paths 中每项必须是非空字符串路径");
	if (args.cols !== undefined && (!Number.isInteger(args.cols) || args.cols < 1)) return montageInvalid("cols 必须是正整数");
	if (args.tile !== undefined && (!Number.isInteger(args.tile) || args.tile < 48 || args.tile > 2048)) return montageInvalid("tile 必须是 48 到 2048 的整数");
	if (args.out !== undefined && (typeof args.out !== "string" || args.out.trim().length === 0)) return montageInvalid("out 必须是非空字符串路径");
	if (args.labels !== undefined && (!Array.isArray(args.labels) || !args.labels.every((item) => typeof item === "string"))) return montageInvalid("labels 必须是字符串数组");
	if (args.grid !== undefined && (!Number.isInteger(args.grid) || args.grid < 0)) return montageInvalid("grid 必须是非负整数");
	if (args.scale_m !== undefined && (typeof args.scale_m !== "number" || !Number.isFinite(args.scale_m) || args.scale_m <= 0)) return montageInvalid("scale_m 必须是正的有限数值");
	const payload = { paths: [...paths] };
	for (const key of MONTAGE_KEYS) {
		if (args[key] !== undefined) payload[key] = args[key];
	}
	return { ok: true, kwargs: payload };
}

function headlessPrint(value) {
	return `print("HEADLESS " + (${value} if isinstance(${value}, str) else _pi_op_json.dumps(${value}, ensure_ascii=False)))`;
}

function jobScriptFor(entry, args) {
	const payload = plain(args) ? { ...args } : {};
	delete payload.asJob;
	if (entry.route.kind === "qc-render") {
		return [
			"import json as _pi_op_json",
			`_pi_op_args = _pi_op_json.loads(${pyString(JSON.stringify(payload))})`,
			'_pi_op_out = K.api("render.qc_render")["render_views"](_pi_op_args)',
			headlessPrint("_pi_op_out"),
		].join("\n");
	}
	delete payload.file;
	delete payload.timeoutMs;
	return [
		"import json as _pi_op_json",
		`_pi_op_args = _pi_op_json.loads(${pyString(JSON.stringify(payload))})`,
		'_pi_op_out = K.api("geometry.blockout")["turntable"](**_pi_op_args)',
		headlessPrint("_pi_op_out"),
	].join("\n");
}

async function submitOpJob(gateway, identity, entry, op, args) {
	if (!gateway.jobQueue || typeof gateway.jobQueue.submit !== "function") {
		return {
			ok: false,
			op,
			code: "job_queue_unavailable",
			stage: "job",
			error: `${op} asJob requires the Gateway job queue`,
			message: "当前 Gateway 未装配作业队列，无法提交无头渲染作业",
			retryable: false,
		};
	}
	const payload = plain(args) ? args : {};
	const outdir = String(payload.outdir || payload.out_dir || gateway.paths?.dirs?.snapshots || "");
	const timeoutMs = Number(payload.timeoutMs) > 0 ? Number(payload.timeoutMs) : entry.route.timeoutMs || 3600000;
	const input = {
		kind: "headless",
		script: jobScriptFor(entry, payload),
		outdir,
		timeout_ms: timeoutMs,
	};
	if (typeof payload.file === "string" && payload.file.trim()) input.file = payload.file;
	if (entry.route.kind === "qc-render") input.engine = payload.engine && String(payload.engine) !== "keep" ? String(payload.engine) : "eevee";
	try {
		const job = await gateway.jobQueue.submit(identity, input);
		const jsonl = entry.route.kind === "qc-render" ? join(outdir, "render_views.jsonl") : null;
		return {
			ok: true,
			op,
			result: {
				ok: true,
				mode: "job",
				jobId: job.id,
				ms: 0,
				outdir,
				logDir: null,
				...(jsonl ? { jsonl } : {}),
				job,
				hint: `长活已转作业层：用 blender_run(action="status", id="${job.id}") 跟进；不要当作已完成渲染`,
			},
		};
	} catch (error) {
		const message = redactValue(String(error?.message || error));
		return {
			ok: false,
			op,
			code: error?.code || "job_submit_failed",
			stage: error?.stage || "job",
			error: message,
			message,
			next_action: redactValue(String(error?.failure?.fix || "检查作业队列容量与参数后重试。")),
			...(error?.failure?.evidence ? { evidence: redactValue(error.failure.evidence) } : {}),
			retryable: false,
		};
	}
}

function shapeSearchTransport(gateway, gate) {
	const invokeLoop = async (op, body) => {
		const response = await buildLoopInvocation(gateway, op, body, gate);
		if (!response?.ok) throw new Error(response?.message || response?.error || "loop action failed");
		return response.result;
	};
	return {
		loopStart: (spec) => invokeLoop("start", { spec }),
		loopStatus: (history) => invokeLoop("status", { history }),
		loopStop: () => invokeLoop("stop", {}),
		loopBoard: (limit, groups) => invokeLoop("board", { limit, groups }),
		loopExport: (query) => invokeLoop("export", { path: query.path, top: query.top, include_variants: query.includeVariants, note: query.note }),
		executeCode: async (code, timeoutMs) => {
			const raw = await sendRuntimeCode(gateway, code, timeoutMs, gate.instanceId);
			return typeof raw === "string" ? raw : typeof raw?.result === "string" ? raw.result : typeof raw?.raw === "string" ? raw.raw : "";
		},
		now: () => Date.now(),
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	};
}

function transportFailure(error, op) {
	const rawMessage = error instanceof Error ? error.message : String(error);
	const message = redactValue(rawMessage);
	if (error?.code === "render_busy" && error?.stage === "render_guard") {
		return {
			ok: false,
			op,
			code: "render_busy",
			stage: "render_guard",
			busy: true,
			error: message,
			message,
			retryable: true,
			next_action: RENDER_BUSY_NEXT_ACTION,
		};
	}
	return {
		ok: false,
		op,
		code: typeof error?.code === "string" ? error.code : "addon_error",
		stage: error?.stage ?? "transport",
		error: message,
		message,
		retryable: true,
		...(error?.raw === undefined ? {} : { raw: redactValue(error.raw) }),
		next_action: "确认 Blender GUI 与 bundled addon 保持连接、会话仍 ready，再重试；不要改用未授权后端。",
	};
}

function requireIdentity(caller, op) {
	const identity = normalizeCaller(caller);
	if (identity) return { ok: true, identity };
	return { ok: false, op, code: "caller_identity_required", stage: "session", error: "A caller identity is required for blender_op.", message: "A caller identity is required for blender_op.", next_action: "通过 extension 调用或提供 X-PI-* / X-DSH-* 调用者头。", httpStatus: 400 };
}

function instanceReady(gateway, instanceId) {
	if (typeof gateway.listInstances !== "function") return true;
	const instance = gateway.listInstances().find((row) => String(row.instanceId) === String(instanceId));
	return !!instance && instance.ready === true;
}

function selectCallerSession(gateway, identity, body) {
	const requested = body.sessionId ?? body.session_id;
	const sessionId = requested === undefined || requested === null || requested === "" ? undefined : String(requested);
	const instanceId = body.instanceId === undefined || body.instanceId === null || body.instanceId === "" ? undefined : String(body.instanceId);
	if (sessionId) return { ok: true, session: gateway.sessions.getSession(sessionId) };
	if (instanceId) return { ok: true, session: gateway.sessions.getSession(`user-gui:${instanceId}`) ?? gateway.sessions.getSession(`virtual-gui:${instanceId}`) };
	gateway.sessions.prune?.();
	const candidates = [...gateway.sessions.sessions.values()].filter((session) => (session.owner && ownerMatches(session.owner, identity)) || session.agents.has(callerKey(identity)));
	const ready = candidates.filter((session) => session.status === "ready" && session.instanceId && instanceReady(gateway, session.instanceId));
	if (ready.length > 1) return fail("session_ambiguous", "session", "多个就绪 GUI 会话均可由当前调用方写入，无法自动选择", "用 session_id 明确指定目标会话；先 blender_session list 查看会话", { sessions: ready.map((session) => ({ id: session.id, instanceId: session.instanceId })) });
	if (ready.length === 1) return { ok: true, session: ready[0] };
	if (candidates.length) return fail("session_not_ready", "session", "调用方的 GUI 会话或其 Blender 实例尚未就绪", "等待会话与实例 ready 后重试；blender_session list 查看状态", { sessions: candidates.map((session) => ({ id: session.id, instanceId: session.instanceId ?? null, status: session.status })) });
	return { ok: true, session: null };
}

function resolveReadSession(gateway, identity, body) {
	const requestedSession = body.sessionId ?? body.session_id;
	const sessionId = requestedSession === undefined || requestedSession === null ? undefined : String(requestedSession);
	const instanceId = body.instanceId === undefined || body.instanceId === null || body.instanceId === "" ? undefined : String(body.instanceId);
	const selected = selectCallerSession(gateway, identity, body);
	if (!selected.ok) return selected;
	const gate = gateway.sessions.readGate(identity, { sessionId: selected.session?.id ?? sessionId, instanceId: selected.session ? undefined : instanceId });
	if (gate) return gate;
	let session = sessionId ? gateway.sessions.getSession(sessionId) : null;
	if (!session && instanceId) session = gateway.sessions.getSession(`user-gui:${instanceId}`) ?? gateway.sessions.getSession(`virtual-gui:${instanceId}`);
	if (!session) session = selected.session;
	if (!session) return fail("session_unavailable", "session", "no ready GUI session is attached for this caller", "使用 blender_session attach 到就绪的 Blender GUI 会话后重试", { sessionId: sessionId ?? null });
	if (session.status !== "ready") return fail("session_not_ready", "session", "the selected GUI session is not ready", "等待会话 ready 后重试；blender_session list 查看状态", { sessionId: session.id, status: session.status });
	if (!session.instanceId || !instanceReady(gateway, session.instanceId)) return fail("session_not_ready", "session", "the GUI instance behind this session is not ready", "确认 Blender GUI 与 bundled addon 已连接后重试", { sessionId: session.id, instanceId: session.instanceId ?? null });
	return { ok: true, session, instanceId: String(session.instanceId) };
}

function gatePlan(gateway, identity, body, entry, mode) {
	if (!mode.needsSession) return { ok: true, session: null, instanceId: undefined };
	if (mode.sessionRead || mode.readOnly) return resolveReadSession(gateway, identity, body);
	const requested = body.sessionId ?? body.session_id;
	const selected = selectCallerSession(gateway, identity, body);
	if (!selected.ok) return selected;
	const sessionId = selected.session?.id ?? (requested === undefined || requested === null || requested === "" ? undefined : String(requested));
	const rawScope = body.write_scope ?? body.write_scopes;
	const scopes = rawScope === undefined || rawScope === null || rawScope === "" ? "exclusive" : rawScope;
	if (scopes !== "exclusive") return { ...invalidParams("该操作在 catalog 中声明 write_scope=exclusive，不能自报更窄的 scope", "移除 write_scope 或传 exclusive；按声明的授权范围申请 grant"), stage: "session", httpStatus: 400 };
	const authorized = gateway.sessions.authorizeWrite(identity, sessionId, scopes, {});
	if (!authorized.ok) return authorized;
	const session = gateway.sessions.getSession(authorized.sessionId);
	if (!session) return fail("session_unavailable", "session", "the authorized GUI session no longer exists", "重新 attach 就绪会话", { sessionId: authorized.sessionId });
	if (session.status !== "ready" || !instanceReady(gateway, session.instanceId)) return fail("session_not_ready", "session", "the authorized GUI session is not ready", "等待 GUI 会话 ready 后重试", { sessionId: session.id, instanceId: session.instanceId ?? null });
	return { ok: true, session, instanceId: String(session.instanceId), authorization: authorized };
}

function finishGatewayResult(op, outcome) {
	if (!outcome.ok) {
		const error = redactValue(String(outcome.error || "addon dispatch failed"));
		return { ok: false, op, code: outcome.code || "addon_error", stage: outcome.stage || "addon", error, message: error, ...(outcome.raw === undefined ? {} : { raw: redactValue(outcome.raw) }) };
	}
	return { ok: true, op, result: outcome.value };
}

export async function planAction(gateway, caller, rawBody = {}) {
	const identityCheck = requireIdentity(caller, "plan");
	if (!identityCheck.ok) return identityCheck;
	const identity = identityCheck.identity;
	const body = plain(rawBody) ? rawBody : {};
	const op = String(body.op ?? "").trim() || "status";
	const entry = getOp(op);
	if (!entry && !OP_PLAN_META_OPS.includes(op)) {
		const suggestion = planOpSuggestion(op);
		return { ok: false, op, code: "invalid_params", stage: "params", error: `unknown plan op: ${op}`, message: `unknown plan op: ${op}`, next_action: "先调用 blender_op action=plan op=catalog args={full:true} 查 239 个可用算子；按 did_you_mean 修正拼写。", ...(suggestion ? { did_you_mean: suggestion } : {}) };
	}
	const parsedArgs = buildOptArgs(body.args);
	if (!parsedArgs.ok) return { ok: false, op, ...invalidParams(parsedArgs.error) };
	const args = parsedArgs.value;
	if (op === "catalog") return { ok: true, op, result: catalogPayload(args) };
	if (op === "catalog_help") return { ok: true, op, result: catalogHelpPayload() };
	if (op === "help_all") return { ok: true, op, result: { ok: true, op, text: helpAllText() } };
	const dryRun = body.dry_run === true || args.dry_run === true;
	const mode = planGateMode(op, dryRun);
	const gate = gatePlan(gateway, identity, body, entry, mode);
	if (!gate.ok) return { ...gate, op };
	if (dryRun && entry.fullName !== "shape_search") {
		return {
			ok: true,
			op,
			result: {
				ok: true,
				op,
				dry_run: true,
				summary: `dry-run: ${op} 仅本地检查参数，不解析会话、不申请写授权、未向 Blender 发送请求`,
				gate: { readOnly: mode.readOnly, sessionRead: mode.sessionRead, needsSession: mode.needsSession, sessionId: gate.instanceId ? gate.session?.id ?? null : null, authorization: null },
				route: { kind: entry.route.kind, address: entry.route.address ?? null, subOp: entry.route.subOp ?? null, timeoutMs: entry.route.timeoutMs ?? null },
			},
		};
	}
	if (entry.route.kind === "host-local") {
		if (entry.route.handler === "vision" && gateway.vision && typeof gateway.vision.op === "function") {
			const result = await gateway.vision.op(entry.fullName ?? op, args);
			if (result?.ok === false && result.code === "vision_unavailable") {
				return {
					...result,
					ok: false,
					op: entry.fullName ?? op,
					next_action: result.fix,
					retryable: result.retryable === true,
				};
			}
			return { ok: true, op: entry.fullName ?? op, result };
		}
		if (entry.route.handler === "ext" && gateway.extCheck && typeof gateway.extCheck.op === "function") {
			try {
				const result = await gateway.extCheck.op(entry.fullName ?? op, args);
				return { ok: true, op: entry.fullName ?? op, result };
			} catch (error) {
				return transportFailure(error, op);
			}
		}
		if (entry.route.handler === "render_guard" && gateway.renderGuard && typeof gateway.renderGuard.op === "function") {
			try {
				const result = await gateway.renderGuard.op(entry.fullName ?? op, args, { instanceId: gate.instanceId });
				return { ok: true, op: entry.fullName ?? op, result };
			} catch (error) {
				return transportFailure(error, op);
			}
		}
		const code = entry.route.handler === "vision" ? "vision_unavailable" : "host_local_unavailable";
		return {
			ok: false,
			op,
			stage: entry.route.handler,
			code,
			error: `${op} requires the ${entry.route.handler} host-local dispatcher`,
			message: `${op} 由 Gateway 本地 ${entry.route.handler} 处理器承载；当前 pi Gateway 尚未装配该处理器`,
			next_action: "该算子的交付归属见 assets/blender/op-coverage.json；不要把它误判为成功，也不要发送给 Blender 模块。",
			retryable: false,
			evidence: { op, route: entry.route.handler },
		};
	}
	if (entry.route.kind === "host-orchestration") {
		if (entry.route.handler === "shape_search") {
			const searchArgs = dryRun ? { ...args, dry_run: true } : args;
			const value = await runShapeSearch(searchArgs, shapeSearchTransport(gateway, gate));
			return { ok: true, op, result: redactValue(value) };
		}
		return {
			ok: false,
			op,
			stage: "orchestration",
			code: "orchestration_unavailable",
			error: `${op} host orchestration is not installed`,
			message: `${op} 需要 Gateway 多步编排（loop + addon），当前未装配`,
			next_action: "该算子仍处于 pending 交付范围，见 assets/blender/op-coverage.json。",
			retryable: false,
		};
	}
	if ((op === "qc_render_views" || op === "blockout_turntable") && args.asJob) {
		return await submitOpJob(gateway, identity, entry, op, args);
	}
	if (entry.route.kind === "montage") {
		const kwargs = montageKwargs(args);
		if (!kwargs.ok) return { ok: true, op, result: kwargs };
		const cwd = gateway.config?.cwd ?? process.cwd();
		const guardRoot = guardRootOf(gateway.config, cwd);
		let outputPath;
		if (kwargs.kwargs.out !== undefined) {
			try {
				outputPath = assertGuardedPath(guardRoot, resolve(cwd, kwargs.kwargs.out), "montage out").requested;
			} catch (error) {
				if (error?.code !== "path_outside_guard") throw error;
				return fail(error.code, "params", error.message, "将 montage out 指向 guardRoot 内的非链接路径，或省略 out 写入 pi-blender 私有 home。", { path: error.path });
			}
		} else {
			outputPath = join(gateway.paths?.stateDir ?? gateway.config?.home?.stateDir ?? join(cwd, ".pi-blender"), "montage", "dsh_montage.png");
		}
		mkdirSync(dirname(outputPath), { recursive: true, mode: 0o700 });
		kwargs.kwargs.out = outputPath;
		try {
			const outcome = await executeCode(gateway, directModuleCode(entry.route.address, "montage", kwargs.kwargs), entry.route.timeoutMs || PLAN_TIMEOUT_MS, gate.instanceId);
			if (!outcome.ok) return finishGatewayResult(op, outcome);
			return { ok: true, op, result: redactValue(outcome.value) };
		} catch (error) {
			return transportFailure(error, op);
		}
	}
	if (entry.route.kind !== "dispatch" && !["deliver", "render", "qc-render"].includes(entry.route.kind)) {
		return {
			ok: false,
			op,
			stage: entry.route.kind,
			code: "route_unimplemented",
			error: `route kind ${entry.route.kind} is not implemented for ${op}`,
			message: `${op} 的 ${entry.route.kind} 专用路由尚未实现`,
			next_action: "检查 assets/blender/op-coverage.json 的 owner_ticket 与 reference route；不要当作成功回执。",
			retryable: false,
		};
	}
	try {
		const timeoutMs = entry.route.timeoutMs || PLAN_TIMEOUT_MS;
		const rest = op.slice(entry.route.strip);
		let outcome;
		if (entry.route.kind === "deliver") {
			outcome = await executeCode(gateway, moduleAliasCode(entry.route.address, rest, args), timeoutMs, gate.instanceId);
		} else if (entry.route.kind === "render") {
			outcome = await executeModule(gateway, entry.route.address, entry.route.subAliases?.[rest] || rest, args, timeoutMs, gate.instanceId);
		} else if (entry.route.kind === "qc-render") {
			outcome = await executeModule(gateway, entry.route.address, rest, args, timeoutMs, gate.instanceId);
		} else {
			outcome = await executeModule(gateway, entry.route.address, entry.route.subOp, args, timeoutMs, gate.instanceId);
		}
		if (!outcome.ok) return finishGatewayResult(op, outcome);
		const value = outcome.value;
		if (value && typeof value === "object" && Array.isArray(value.ops) && value.error === "unknown fix op") {
			const suggestion = planOpSuggestion(op);
			if (suggestion) value.did_you_mean = suggestion;
		}
		return { ok: true, op, result: redactValue(value) };
	} catch (error) {
		return transportFailure(error, op);
	}
}

function gatedLoop(gateway, caller, body) {
	const op = String(body.op ?? "").trim() || "status";
	if (!["start", "status", "stop", "board", "export", "bench", "help"].includes(op)) return { ok: false, op, ...invalidParams(`未知 loop op ${op}`, "action=loop 可用：start | status | stop | board | export | help | bench") };
	const target = String(body.target ?? "gui");
	if (target !== "gui" && target !== "session") return { ok: false, op, ...invalidParams("loop target 只能是 gui 或 session", "target=gui 走 GUI 内环；target=session 需要持久无头 worker 支持") };
	if (target === "session") return { ok: false, op, code: "worker_unavailable", stage: "worker", error: "loop target=session 需要 Gateway 持久无头 worker；当前 pi Gateway 未装配该通道", message: "loop target=session 需要 Gateway 持久无头 worker；当前 pi Gateway 未装配该通道", next_action: "改用 target=gui（需就绪 GUI 会话）；无头 worker 的交付见 coverage manifest", retryable: false };
	const readOnly = ["status", "board", "help"].includes(op);
	const gate = readOnly ? resolveReadSession(gateway, caller, body) : gatePlan(gateway, caller, body, null, { readOnly: false, sessionRead: false, needsSession: true });
	if (!gate.ok) return { ...gate, op };
	return buildLoopInvocation(gateway, op, body, gate);
}

function loopCode(op, body) {
	const preload = "import json as _pi_op_json";
	if (op === "start") return `${preload}\n_pi_op_out = K.api("kernel.runner")["start"](_pi_op_json.loads(${pyString(JSON.stringify(body.spec ?? {}))}))`;
	if (op === "status") return `${preload}\n_pi_op_out = K.api("kernel.runner")["status"](${Number(body.history) || 8}, ${Number(body.board) || 0})`;
	if (op === "stop") return `${preload}\n_pi_op_out = K.api("kernel.runner")["stop"]()`;
	if (op === "bench") return `${preload}\n_pi_op_out = K.api("kernel.runner")["bench"](${Number(body.iterations) || 5000})`;
	if (op === "board") return `${preload}\n_pi_op_out = K.api("kernel.runner")["board"](${Number(body.limit) || 10}, ${body.groups === false ? "False" : "True"})`;
	if (op === "export") return `${preload}\n_pi_op_out = K.api("kernel.runner")["export"](${body.path ? pyString(body.path) : "None"}, ${Number(body.top) || 1}, ${body.include_variants ? "True" : "False"}, ${pyString(body.note ?? "")})`;
	return `${preload}\n_pi_op_out = K.api("kernel.runner")["help"]()`;
}

async function buildLoopInvocation(gateway, op, body, gate) {
	try {
		const code = `${loopCode(op, body)}\nprint("LOOP " + (_pi_op_out if isinstance(_pi_op_out, str) else _pi_op_json.dumps(_pi_op_out, ensure_ascii=False)))`;
		const raw = await sendRuntimeCode(gateway, code, LOOP_TIMEOUT_MS, gate.instanceId);
		const parsed = extractLoopResult(raw);
		if (!parsed.ok) return finishGatewayResult(op, { ok: false, code: "addon_result_invalid", stage: "addon", error: parsed.error, raw: raw?.result ?? raw });
		return { ok: true, op, result: redactValue(parsed.value) };
	} catch (error) {
		return transportFailure(error, op);
	}
}

export async function loopAction(gateway, caller, rawBody = {}) {
	const identity = normalizeCaller(caller);
	if (!identity) return requireIdentity(caller, "loop");
	const body = plain(rawBody) ? rawBody : {};
	return gatedLoop(gateway, identity, body);
}

export async function optAction(gateway, caller, rawBody = {}) {
	const identityCheck = requireIdentity(caller, "opt");
	if (!identityCheck.ok) return identityCheck;
	const body = plain(rawBody) ? rawBody : {};
	const rawOp = String(body.op ?? "").trim() || "opt_analyze";
	if (!OPT_OPS.has(rawOp)) return { ok: false, op: rawOp, ...invalidParams(`未知 opt op ${rawOp}`, "action=opt 可用：analyze | join | help") };
	const op = rawOp === "analyze" ? "opt_analyze" : rawOp === "join" ? "opt_join" : rawOp;
	if (op === "help") return { ok: true, op: "help", result: "OPT help：analyze 分析对象精简候选；join 合并精简后的对象；help 显示本帮助。" };
	const args = buildOptArgs(body.args);
	if (!args.ok) return { ok: false, op: rawOp, ...invalidParams(args.error) };
	const readOnly = op === "opt_analyze";
	const gate = readOnly ? resolveReadSession(gateway, identityCheck.identity, body) : gatePlan(gateway, identityCheck.identity, body, null, { readOnly: false, sessionRead: false, needsSession: true });
	if (!gate.ok) return { ...gate, op: rawOp };
	try {
		const outcome = await executeModule(gateway, "render.perf", op, args.value, PLAN_TIMEOUT_MS, gate.instanceId);
		if (!outcome.ok) return { ...finishGatewayResult(rawOp, outcome) };
		return { ok: true, op: rawOp, result: redactValue(outcome.value) };
	} catch (error) {
		return transportFailure(error, rawOp);
	}
}

export async function presetAction(gateway, caller, rawBody = {}) {
	const identityCheck = requireIdentity(caller, "preset");
	if (!identityCheck.ok) return identityCheck;
	const body = plain(rawBody) ? rawBody : {};
	const op = String(body.op ?? "").trim() || "list";
	if (!["list", "get", "apply", "save", "delete", "export", "import", "help"].includes(op)) return { ok: false, op, ...invalidParams(`未知 preset op ${op}`, "action=preset 可用：list | get | apply | save | delete | export | import | help") };
	if (op === "help") return { ok: true, op, result: { ok: true, help: "preset list/get/apply/save/delete/export/import/help" } };
	if (body.args !== undefined && body.args !== null && !plain(body.args)) return { ok: false, op, ...invalidParams("preset args 必须是 JSON 对象") };
	const built = buildPresetArgs(plain(body.args) ? body.args : {});
	if (!built.ok) return { ok: false, op, ...invalidParams(built.error, "data 传 JSON 对象或对象字符串，例如 data={\"k\":1}") };
	const readOnly = ["list", "get"].includes(op);
	const gate = readOnly ? resolveReadSession(gateway, identityCheck.identity, body) : gatePlan(gateway, identityCheck.identity, body, null, { readOnly: false, sessionRead: false, needsSession: true });
	if (!gate.ok) return { ...gate, op };
	try {
		const outcome = await executeModule(gateway, "workflow.presets", op, built.args, PRESET_TIMEOUT_MS, gate.instanceId);
		if (!outcome.ok) return { ...finishGatewayResult(op, outcome) };
		const value = redactValue(outcome.value);
		if (value && typeof value === "object" && value.ok === false) return { ok: false, op, code: "preset_failed", stage: "preset", error: redactValue(String(value.error || "preset action failed")), message: redactValue(String(value.message || value.error || "preset action failed")), result: value };
		return { ok: true, op, result: value };
	} catch (error) {
		return transportFailure(error, op);
	}
}

export function opHttpStatus(result) {
	if (result?.httpStatus) return result.httpStatus;
	if (result?.ok === true) return 200;
	if (["invalid_params", "caller_identity_required", "path_outside_guard"].includes(result?.code)) return 400;
	if (result?.code === "session_not_found") return 404;
	if (["session_ambiguous", "session_in_use", "session_not_ready", "render_busy"].includes(result?.code)) return 409;
	if (["vision_unavailable", "host_local_unavailable", "orchestration_unavailable", "worker_unavailable", "session_unavailable"].includes(result?.code)) return 503;
	if (result?.code === "route_unimplemented") return 501;
	if (["addon_timeout", "addon_unreachable", "addon_send_failed", "addon_result_invalid", "gateway_unreachable"].includes(result?.code)) return 503;
	if (result?.stage === "transport" || result?.stage === "addon") return 502;
	return statusForResult(result);
}
