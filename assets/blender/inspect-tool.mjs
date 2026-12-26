import {
	asRecord,
	classifyInspectCommand,
	formatCommandResult,
	formatHelp,
	inspectToolError,
	INSPECT_TIMEOUT_MS,
	jsonPayload,
	rowsOf,
	textOf,
	WRONG_TOOL,
	wrongToolFailure,
} from "./inspect.mjs";

export const INSPECT_TOOL_NAME = "blender_inspect";
export const INSPECT_TOOL_DESCRIPTION =
	"【只读检查】help 列出 addon 的可执行只读命令（name(args) / enabled / pause_safe / description）；command=<name> args={...} 执行其中一条。" +
	"内部传输命令（execute_code / get_viewport_screenshot / send_*）不列出也不可执行：执行 Python 用 blender_py，截图/看视口用 blender_see，作业用 blender_run。" +
	"已知写命令返回 wrong_tool 并指向正确工具；未知命令返回 unknown_command + did_you_mean。" +
	"旧工具迁移：blender_rt_commands → action=help；blender_rt_cmd 的只读面 → command=<name>（写命令改走 blender_py / blender_op / blender_run / blender_session）。";
export const INSPECT_TOOL_PROMPT_SNIPPET =
	"List and run read-only Blender inspection commands; use blender_py, blender_see or blender_run for code, captures and jobs";
export const INSPECT_TOOL_PROMPT_GUIDELINES = [
	"blender_inspect help lists only enabled read-only addon commands; command=<name> args={...} runs one through the ready GUI session and never changes the scene.",
	"Internal transport commands are neither listed nor executable; use blender_py for Python, blender_see for viewport/camera frames and blender_run for render/headless jobs.",
	"Write commands return wrong_tool with migration guidance, unknown commands return unknown_command with did_you_mean, and gated integrations return command_disabled.",
	"Multi-session calls require session_id; missing or not-ready sessions fail structurally and never spawn Blender or fall back to headless.",
];

export const INSPECT_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		command: {
			type: "string",
			description: "只读命令名；省略=help（列目录）。参数见 help 的 name(args)",
		},
		args: {
			oneOf: [{ type: "object" }, { type: "string" }],
			description: '命令参数对象，例如 {"name":"Cube"}（可选；也接受 JSON 字符串）',
		},
		session_id: {
			type: "string",
			description: "目标 GUI 会话 id；多实例必填（action=list 可看）",
		},
	},
	additionalProperties: false,
};

const BACKEND_HINT =
	"先确认 Blender GUI 在运行且 bundled addon 已连接本地 Gateway；用 blender_session action=status 或 action=doctor 检查后重试。";

function toolResult(text, details, isError) {
	return { content: [{ type: "text", text }], details, isError };
}

function failure(problem) {
	const extra = {};
	for (const key of ["did_you_mean", "tool", "hint"]) {
		if (problem[key] !== undefined) extra[key] = problem[key];
	}
	const formatted = inspectToolError(problem.code, {
		message: problem.message,
		next_action: problem.next_action,
		detail: problem.detail,
		...extra,
	});
	return toolResult(formatted.lines, formatted.details, true);
}

function readyRows(sessions) {
	return sessions.filter((session) => String(session.status || "") === "ready" && !!String(session.instanceId || ""));
}

function sessionChoice(row) {
	return `${textOf(row.id)} · ${textOf(row.kind)} · instance=${textOf(row.instanceId || "-")}`;
}

export function resolveInspectSession(rows, requestedId) {
	const ready = readyRows(rows);
	if (requestedId) {
		const selected = ready.find((row) => String(row.id) === requestedId);
		if (selected) return { ok: true, session: selected, instanceId: String(selected.instanceId) };
		const any = rows.find((row) => String(row.id) === requestedId);
		if (!any) {
			return {
				ok: false,
				code: "session_not_found",
				message: `会话不存在：${requestedId}`,
				next_action: "blender_session action=list 查看当前会话 id，再用 session_id 指定；单实例可省略。",
			};
		}
		return {
			ok: false,
			code: "session_not_ready",
			message: `会话未就绪：${sessionChoice(any)}`,
			next_action: "在 Blender N 面板重新 Connect，或 blender_session action=status 确认实例已连接后重试。",
		};
	}
	if (!ready.length) {
		return {
			ok: false,
			code: "session_required",
			message: "Blender 未附着：没有 ready 的 GUI 会话（不会自动启动 Blender 或转 headless）",
			next_action: "先让用户打开 Blender 并连接（blender_session action=attach），或经用户同意启动 virtual-gui（blender_session action=start kind=virtual-gui）。",
			detail: JSON.stringify({
				choices: [
					{ action: "attach", tool: "blender_session", summary: "在 Blender 里打开 GUI，然后在 N 面板点 Connect，再 blender_session action=attach" },
					{ action: "start", tool: "blender_session", kind: "virtual-gui", summary: "由用户在 Blender Presence 面板允许后启动 virtual-gui（默认不允许）" },
				],
			}),
		};
	}
	if (ready.length > 1) {
		return {
			ok: false,
			code: "session_ambiguous",
			message: `有 ${String(ready.length)} 个 ready 的 GUI 会话，必须用 session_id 明确选择：${ready.map(sessionChoice).join(" | ")}`,
			next_action: "先 blender_session action=list 查看会话 id，再在调用里传 session_id=<id>；单实例可省略。",
		};
	}
	return { ok: true, session: ready[0], instanceId: String(ready[0].instanceId) };
}

function catalogFailure(error) {
	return failure({
		code: "addon_unreachable",
		message: "INSPECT help 失败 · " + textOf(error instanceof Error ? error.message : error),
		next_action: "先 blender_session action=status 看 Gateway 与 addon 连接；未连接时让用户在 Blender N 面板点 Connect，再用 action=doctor 检查。",
	});
}

export function createBlenderInspectTool(deps = {}) {
	const ensureHost = deps.ensureHost;
	const callerFor = deps.callerFor;
	return {
		name: INSPECT_TOOL_NAME,
		label: "Blender Inspect",
		description: INSPECT_TOOL_DESCRIPTION,
		promptSnippet: INSPECT_TOOL_PROMPT_SNIPPET,
		promptGuidelines: INSPECT_TOOL_PROMPT_GUIDELINES,
		parameters: INSPECT_TOOL_PARAMETERS,
		async execute(_toolCallId, rawArgs, _signal, _onUpdate, ctx) {
			const args = asRecord(rawArgs);
			const command = textOf(args.command).trim() || "help";
			let gateway;
			try {
				gateway = await ensureHost(ctx);
			} catch (error) {
				return failure({
					code: "gateway_unreachable",
					message: "INSPECT 无法连接 Gateway · " + textOf(error instanceof Error ? error.message : error),
					next_action: "检查 pi-blender Gateway 是否正在运行，再用 blender_session action=status 查看状态。",
				});
			}
			if (command === "help") {
				let body;
				try {
					body = await gateway.inspectCatalog();
				} catch (error) {
					return catalogFailure(error);
				}
				if (!body || (body.ok === false && !Array.isArray(body.commands))) {
					return failure({
						code: "addon_unreachable",
						message: "INSPECT help 失败 · " + textOf(body?.error || body?.message || "unknown"),
						next_action: "blender_session action=status 看 addon 是否 connected；未连接时让用户在 Blender N 面板点 Connect",
					});
				}
				const rows = rowsOf(body);
				return toolResult(
					formatHelp(rows, body.scene, body.file),
					{
						ok: true,
						command: "help",
						scene: body.scene ?? null,
						file: body.file ?? null,
						rows,
						total: body.total ?? rows.length,
						integrations: body.integrations ?? null,
					},
					false,
				);
			}
			const target = Object.hasOwn(WRONG_TOOL, command) ? WRONG_TOOL[command] : null;
			if (target) return failure(wrongToolFailure(command, target));
			let catalog;
			try {
				catalog = await gateway.inspectCatalog();
			} catch (error) {
				return catalogFailure(error);
			}
			if (!catalog || (catalog.ok === false && !Array.isArray(catalog.commands))) {
				return failure({
					code: "addon_unreachable",
					message: "INSPECT help 失败 · " + textOf(catalog?.error || catalog?.message || "unknown"),
					next_action: "blender_session action=status 看 addon 是否 connected；未连接时让用户在 Blender N 面板点 Connect",
				});
			}
			const rows = rowsOf(catalog);
			const classified = classifyInspectCommand(command, rows);
			if (!classified.ok) return failure(classified);
			const caller = callerFor(ctx, gateway);
			if (!caller) {
				return failure({
					code: "caller_identity_required",
					message: "blender_inspect 需要调用者身份才能选择 GUI 会话",
					next_action: "通过 pi extension 工具调用，或提供 caller 身份字段后重试。",
				});
			}
			let listed;
			try {
				listed = gateway.sessions.listFor(caller);
			} catch (error) {
				return failure({
					code: "gateway_unreachable",
					message: "INSPECT 会话列表不可用 · " + textOf(error instanceof Error ? error.message : error),
					next_action: "检查 pi-blender Gateway 是否正在运行，再用 blender_session action=status 查看状态。",
				});
			}
			const requestedId = textOf(args.session_id).trim();
			const resolved = resolveInspectSession(Array.isArray(listed) ? listed : [], requestedId);
			if (!resolved.ok) return failure(resolved);
			const params = jsonPayload(args.args);
			let response;
			try {
				response = await gateway.inspectCommand(caller, {
					name: command,
					params,
					timeoutMs: INSPECT_TIMEOUT_MS,
					sessionId: String(resolved.session.id || ""),
					instanceId: String(resolved.session.instanceId || ""),
				});
			} catch (error) {
				return failure({
					code: "addon_unreachable",
					message: "INSPECT " + command + " 失败 · " + textOf(error instanceof Error ? error.message : error),
					next_action: BACKEND_HINT,
				});
			}
			if (!response || response.ok !== true) {
				if (response?.code === "wrong_tool" || response?.code === "unknown_command" || response?.code === "command_disabled") {
					return failure({
						code: response.code,
						message: textOf(response.message || response.error || "INSPECT 被拒绝"),
						next_action: textOf(response.next_action || "command=help 查看只读命令列表"),
						did_you_mean: response.did_you_mean,
						tool: response.tool,
						hint: response.hint,
					});
				}
				return failure({
					code: "backend_error",
					message: "INSPECT " + command + " 失败 · " + textOf(response?.error || response?.message || response?.raw || "unknown"),
					next_action: "看参数名与 args（command=help 里有参数列表）；参数错时按命令自检修正",
					detail: response?.diagnosis || undefined,
				});
			}
			return toolResult(
				formatCommandResult(command, response),
				{
					ok: true,
					command,
					ms: response.ms,
					result: response.result,
				},
				false,
			);
		},
	};
}
