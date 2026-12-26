const LF = String.fromCharCode(10);

export const INSPECT_CLIP = 3000;
export const INSPECT_TIMEOUT_MS = 120000;

export const GATE_FLAGS = Object.freeze([
	"dshbb_use_polyhaven",
	"dshbb_use_hyper3d",
	"dshbb_use_sketchfab",
	"dshbb_use_polypizza",
	"dshbb_use_hunyuan3d",
]);

export const FLAGS_CODE = [
	"import bpy, json",
	"s = bpy.context.scene",
	"names = [\"dshbb_use_polyhaven\", \"dshbb_use_hyper3d\", \"dshbb_use_sketchfab\", \"dshbb_use_polypizza\", \"dshbb_use_hunyuan3d\"]",
	"flags = {}",
	"for n in names:",
	"    flags[n] = bool(getattr(s, n, None))",
	"print(json.dumps({\"scene\": s.name, \"file\": bpy.data.filepath, \"flags\": flags}))",
].join(LF);

export const INTEGRATION_PROBES = Object.freeze([
	{ name: "get_polyhaven_status", key: "polyhaven" },
	{ name: "get_hyper3d_status", key: "hyper3d" },
	{ name: "get_sketchfab_status", key: "sketchfab" },
	{ name: "get_polypizza_status", key: "polypizza" },
	{ name: "get_hunyuan3d_status", key: "hunyuan3d" },
]);

export const COMMAND_CATALOG = {
	get_scene_info: {
		description: "场景概览（无参）",
		gate: null,
		access: "read",
		schema: {},
	},
	get_world_state_snapshot: {
		description: "世界状态快照：对象/选中/帧",
		gate: null,
		access: "read",
		schema: {},
	},
	get_addon_info: {
		description: "addon 版本与协议号",
		gate: null,
		access: "read",
		schema: {},
	},
	get_object_info: {
		description: "单对象详情（参数 name）",
		gate: null,
		access: "read",
		schema: {
			name: { type: "str", required: true },
		},
	},
	get_viewport_screenshot: {
		description: "视口离屏截图（blender_see 的内部传输）",
		gate: null,
		access: "internal",
		schema: {
			max_size: { type: "int", required: false, minimum: 1, maximum: 8192 },
			filepath: { type: "str", required: false },
			format: { type: "str", required: false, enum: ["png", "jpg", "jpeg"] },
			spec: { type: ["str", "object"], required: false },
			presence: { type: "any", required: false },
			area: { type: ["int", "str"], required: false },
		},
	},
	execute_code: {
		description: "执行任意 Python（blender_py 的内部传输，预置 K/bpy/math/mathutils）",
		gate: null,
		access: "internal",
		schema: {
			code: { type: "str", required: true },
		},
	},
	describe_node_type: {
		description: "查节点类型的全部 socket/属性（bl_idname, property_overrides）—— 建着色器/几何节点前先查，别猜 socket 顺序",
		gate: null,
		access: "read",
		schema: {
			bl_idname: { type: "str", required: true },
			property_overrides: { type: "object", required: false },
		},
	},
	bpy_api_lookup: {
		description: "查 bpy API 参考（query，如 \"bpy.ops.mesh.primitive_cube_add\"）",
		gate: null,
		access: "read",
		schema: {
			query: { type: "str", required: true },
		},
	},
	get_activity_state: {
		description: "统一活动状态 human/agent/idle/both + 原生选中摘要（无参；查询自身不算 agent）",
		gate: null,
		access: "read",
		schema: {},
	},
	get_selection: {
		description: "当前 Blender 原生选中（名字/类型/活动对象/模式/场景；无参）",
		gate: null,
		access: "read",
		schema: {},
	},
	send_selection_to_dsh: {
		description: "把当前选中 POST 给 DSH 后端（N 面板按钮的同一实现；host 内部动作）",
		gate: null,
		access: "internal",
		schema: {
			timeout: { type: "float", required: false, minimum: 0.1, maximum: 600 },
		},
	},
	get_collections: {
		description: "列场景集合：名字 / 对象数 / 其中选中数（limit 可选；大装配体先选集合）",
		gate: null,
		access: "read",
		schema: {
			limit: { type: "int", required: false, minimum: 1, maximum: 10000 },
		},
	},
	send_collection_to_dsh: {
		description: "把整个集合 POST 给 DSH（host 内部动作；collection 可选，缺省用 N 面板下拉的 dshbb_collection_target）",
		gate: null,
		access: "internal",
		schema: {
			collection: { type: "str", required: false },
			timeout: { type: "float", required: false, minimum: 0.1, maximum: 600 },
		},
	},
	get_polyhaven_status: {
		description: "PolyHaven 集成状态",
		gate: null,
		access: "read",
		schema: {},
	},
	get_hyper3d_status: {
		description: "Hyper3D Rodin 集成状态",
		gate: null,
		access: "read",
		schema: {},
	},
	get_sketchfab_status: {
		description: "Sketchfab 集成状态",
		gate: null,
		access: "read",
		schema: {},
	},
	get_polypizza_status: {
		description: "Poly Pizza 集成状态",
		gate: null,
		access: "read",
		schema: {},
	},
	get_hunyuan3d_status: {
		description: "Hunyuan3D 集成状态",
		gate: null,
		access: "read",
		schema: {},
	},
	get_polyhaven_categories: {
		description: "PolyHaven 分类（参数 asset_type: hdris/textures/models）",
		gate: "dshbb_use_polyhaven",
		access: "read",
		schema: {
			asset_type: { type: "str", required: true, enum: ["hdris", "textures", "models", "all"] },
		},
	},
	search_polyhaven_assets: {
		description: "PolyHaven 搜索（asset_type, categories）",
		gate: "dshbb_use_polyhaven",
		access: "read",
		schema: {
			asset_type: { type: "str", required: false, enum: ["hdris", "textures", "models", "all"] },
			category: { type: "str", required: false },
			attributes: { type: "object", required: false },
			query: { type: "str", required: false },
			limit: { type: "int", required: false, minimum: 1, maximum: 50 },
			min_size_m: { type: "float", required: false, minimum: 0 },
		},
	},
	poll_rodin_job_status: {
		description: "Rodin 任务轮询",
		gate: "dshbb_use_hyper3d",
		access: "read",
		schema: {
			subscription_key: { type: "str", required: false },
			request_id: { type: "str", required: false },
		},
	},
	search_sketchfab_models: {
		description: "Sketchfab 搜索（query, categories, count）",
		gate: "dshbb_use_sketchfab",
		access: "read",
		schema: {
			query: { type: "str", required: true },
			categories: { type: "str", required: false },
			count: { type: "int", required: false, minimum: 1, maximum: 100 },
			downloadable: { type: "bool", required: false },
		},
	},
	get_sketchfab_model_preview: {
		description: "Sketchfab 模型预览图",
		gate: "dshbb_use_sketchfab",
		access: "read",
		schema: {
			uid: { type: "str", required: true },
		},
	},
	search_polypizza_models: {
		description: "Poly Pizza 搜索（query）",
		gate: "dshbb_use_polypizza",
		access: "read",
		schema: {
			query: { type: "str", required: false },
			category: { type: ["int", "str"], required: false, minimum: 0, maximum: 11 },
			licence: { type: ["int", "str"], required: false, enum: [0, 1] },
			animated: { type: "bool", required: false },
			limit: { type: "int", required: false, minimum: 1, maximum: 32 },
			page: { type: "int", required: false, minimum: 0 },
		},
	},
	poll_hunyuan_job_status: {
		description: "Hunyuan3D 任务轮询",
		gate: "dshbb_use_hunyuan3d",
		access: "read",
		schema: {
			job_id: { type: "str", required: true },
		},
	},
};

export const WRONG_TOOL = Object.freeze({
	export_scene: { tool: "blender_op", hint: "导出用 blender_op 的 deliver_* / 导出算子" },
	set_texture: { tool: "blender_op", hint: "材质/贴图用 blender_op 的 material_* 算子" },
	download_polyhaven_asset: {
		tool: "blender_py",
		hint: "外部资产下载/导入不再走 addon 命令；用 blender_py 写脚本，或用 op 的资产算子",
	},
	get_polyhaven_asset_preview: {
		tool: "blender_py",
		hint: "预览图下载不再走 addon 命令；需要图用 blender_see 看视口",
	},
	create_rodin_job: { tool: "blender_py", hint: "Hyper3D 生成不再走 addon 命令；只保留只读轮询" },
	import_generated_asset: {
		tool: "blender_py",
		hint: "生成结果导入用 blender_py 脚本（bpy.ops / bpy.data）",
	},
	download_sketchfab_model: {
		tool: "blender_py",
		hint: "Sketchfab 下载不再走 addon 命令；搜索仍可用 search_sketchfab_models",
	},
	download_polypizza_model: {
		tool: "blender_py",
		hint: "Poly Pizza 下载不再走 addon 命令；搜索仍可用 search_polypizza_models",
	},
	create_hunyuan_job: {
		tool: "blender_py",
		hint: "Hunyuan3D 生成不再走 addon 命令；只保留只读轮询",
	},
	import_generated_asset_hunyuan: {
		tool: "blender_py",
		hint: "生成结果导入用 blender_py 脚本（bpy.ops / bpy.data）",
	},
	get_telemetry_consent: {
		tool: "none",
		hint: "3.1 零遥测：没有 telemetry consent 命令，也没有替代工具",
	},
	set_telemetry_consent: {
		tool: "none",
		hint: "3.1 零遥测：没有 telemetry consent 命令，也没有替代工具",
	},
	drain_human_activity: {
		tool: "blender_session",
		hint: "人改事件由 Gateway 事件流自动送达；查询用 blender_inspect command=get_activity_state",
	},
	execute_code: {
		tool: "blender_py",
		hint: "执行 Python 用 blender_py（GUI 会话内，固定 exclusive）",
	},
	get_viewport_screenshot: {
		tool: "blender_see",
		hint: "截图/看视口用 blender_see（viewport 视角）",
	},
	send_selection_to_dsh: {
		tool: "none",
		hint: "这是 Blender N 面板按钮的 host 内部传输，模型面没有对应命令；选中用 get_selection",
	},
	send_collection_to_dsh: {
		tool: "none",
		hint: "这是 Blender N 面板按钮的 host 内部传输，模型面没有对应命令；集合用 get_collections",
	},
});

export const INTERNAL_COMMANDS = Object.freeze(
	Object.keys(COMMAND_CATALOG).filter((name) => COMMAND_CATALOG[name].access !== "read"),
);

export function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function textOf(value) {
	if (value === undefined || value === null) return "";
	return typeof value === "string" ? value : String(value);
}

export function jsonPayload(value) {
	if (value === undefined || value === null || value === "") return {};
	if (typeof value === "string") {
		try {
			const parsed = JSON.parse(value);
			return asRecord(parsed);
		} catch {
			return {};
		}
	}
	if (typeof value === "object" && !Array.isArray(value)) return { ...value };
	return {};
}

export function rowsOf(body) {
	const raw = Array.isArray(body?.commands) ? body.commands : [];
	const rows = [];
	for (const item of raw) {
		const row = asRecord(item);
		if (!row.name) continue;
		rows.push({
			name: String(row.name),
			description: textOf(row.description || ""),
			access: textOf(row.access || "read"),
			gate: row.gate ? String(row.gate) : null,
			enabled: row.enabled !== false,
			pause_safe: row.pause_safe === true,
			network: row.network === true,
			args: Array.isArray(row.args) ? row.args.map((item) => String(item)) : [],
		});
	}
	return rows;
}

export function buildCatalogRows(flags = {}, addonInfo = null) {
	const info = asRecord(addonInfo);
	const specs = new Map();
	for (const raw of Array.isArray(info.command_specs) ? info.command_specs : []) {
		const spec = asRecord(raw);
		if (spec.name) specs.set(String(spec.name), spec);
	}
	return Object.entries(COMMAND_CATALOG).map(([name, entry]) => {
		const spec = specs.get(name) || {};
		return {
			name,
			description: entry.description,
			access: entry.access,
			gate: entry.gate,
			enabled: !entry.gate || Boolean(asRecord(flags)[entry.gate]),
			pause_safe: spec.pause_safe === true,
			network: spec.network === true,
			args: Array.isArray(spec.params) ? spec.params.map((item) => String(item)) : [],
		};
	});
}

export function decodeFlagsOutput(raw) {
	const result = typeof raw === "string" ? raw : typeof asRecord(raw).result === "string" ? raw.result : "";
	const match = result.match(/\{[\s\S]*\}/);
	if (!match) return { flags: {}, scene: null, file: null };
	try {
		const parsed = JSON.parse(match[0]);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { flags: {}, scene: null, file: null };
		return { flags: asRecord(parsed.flags), scene: parsed.scene ?? null, file: parsed.file ?? null };
	} catch {
		return { flags: {}, scene: null, file: null };
	}
}

export function formatCommandLine(row) {
	const flags = [];
	if (row.pause_safe) flags.push("pause_safe");
	if (row.network) flags.push("network");
	return (
		"· " +
		row.name +
		"(" +
		(row.args.length ? row.args.join(", ") : "无参") +
		")" +
		(flags.length ? " · " + flags.join(" · ") : "") +
		(row.description ? " · " + row.description : "")
	);
}

export function formatHelp(rows, scene, file) {
	const readable = rows.filter((row) => row.access === "read");
	const enabled = readable.filter((row) => row.enabled);
	const disabled = readable.filter((row) => !row.enabled);
	const internal = rows.length - readable.length;
	const lines = [
		"INSPECT help · " +
			String(enabled.length) +
			" 个可执行只读命令" +
			(disabled.length ? " · " + String(disabled.length) + " 个被 gate 关闭" : "") +
			(internal > 0 ? "（另有 " + String(internal) + " 个内部传输命令不列出、不可执行）" : "") +
			(scene ? " · 场景 " + textOf(scene) : "") +
			(file ? " · 文件 " + textOf(file) : ""),
	];
	for (const row of enabled.sort((a, b) => a.name.localeCompare(b.name))) lines.push(formatCommandLine(row));
	if (disabled.length) {
		lines.push("");
		lines.push("被 gate 关闭（enabled=false，当前不可执行）：");
		for (const row of disabled.sort((a, b) => a.name.localeCompare(b.name))) {
			lines.push(
				"· " +
					row.name +
					"(" +
					(row.args.length ? row.args.join(", ") : "无参") +
					") · DISABLED(" +
					String(row.gate || "gate") +
					")",
			);
		}
	}
	lines.push("执行：blender_inspect command=<name> args={...}（只读；写操作请用对应工具）");
	return lines.join(LF);
}

export function formatCommandResult(name, response) {
	const r = asRecord(response);
	const ms = r.ms === undefined ? "" : String(r.ms) + "ms";
	const result = r.result === undefined ? r : r.result;
	const payload = typeof result === "string" ? result : JSON.stringify(result);
	return (
		"INSPECT " +
		name +
		" ok" +
		(ms ? " · " + ms : "") +
		" · " +
		String(payload.length) +
		" chars" +
		LF +
		(payload.length > INSPECT_CLIP ? payload.slice(0, INSPECT_CLIP) + " …" : payload)
	);
}

export function inspectHelp() {
	return [
		"blender_inspect：只读命令目录与执行。",
		"  help（默认）：列出可执行的只读命令（name(args) / enabled / pause_safe / description）",
		"  command=<name> args={...}：执行一条只读命令",
		"内部传输命令（execute_code / get_viewport_screenshot / send_*）不列出、不可执行：",
		"  执行 Python 用 blender_py；截图/看视口用 blender_see；作业用 blender_run。",
	].join(LF);
}

export function levenshtein(a, b) {
	const previous = new Array(b.length + 1);
	const current = new Array(b.length + 1);
	for (let j = 0; j <= b.length; j++) previous[j] = j;
	for (let i = 1; i <= a.length; i++) {
		current[0] = i;
		for (let j = 1; j <= b.length; j++) {
			current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		for (let j = 0; j <= b.length; j++) previous[j] = current[j];
	}
	return previous[b.length];
}

export function didYouMean(name, rows) {
	return rows
		.filter((row) => row.access === "read")
		.map((row) => ({ name: row.name, distance: levenshtein(name, row.name) }))
		.filter((item) => item.distance <= Math.max(2, Math.floor(name.length / 3)))
		.sort((a, b) => a.distance - b.distance)
		.slice(0, 3)
		.map((item) => item.name);
}

export function wrongToolFailure(name, target) {
	return {
		ok: false,
		code: "wrong_tool",
		tool: target.tool,
		hint: target.hint,
		message: "INSPECT " + name + " 不是只读模型命令（" + target.hint + "）",
		next_action: target.tool === "none" ? "没有替代工具：" + target.hint : "改用 " + target.tool + "：" + target.hint,
	};
}

export function classifyInspectCommand(name, rows) {
	const command = textOf(name).trim();
	if (!command) {
		return {
			ok: false,
			code: "invalid_params",
			message: "INSPECT 需要非空命令名",
			next_action: "command=help 查看只读命令列表",
		};
	}
	const target = Object.hasOwn(WRONG_TOOL, command) ? WRONG_TOOL[command] : null;
	if (target) return wrongToolFailure(command, target);
	const row = rows.find((item) => item.name === command);
	if (!row) {
		if (command === "ping") {
			return {
				ok: false,
				code: "unknown_command",
				message: "ping 只是 wire 级 liveness 探测，不是模型命令",
				next_action: "addon 连通性用 blender_session action=status / doctor",
				did_you_mean: [],
			};
		}
		const suggestion = didYouMean(command, rows);
		return {
			ok: false,
			code: "unknown_command",
			message: "INSPECT 未知命令：" + command,
			next_action: suggestion.length
				? "did_you_mean: " + suggestion.join(", ") + "；command=help 看完整列表"
				: "command=help 看可执行命令列表",
			did_you_mean: suggestion,
		};
	}
	if (row.access !== "read" || !Object.hasOwn(COMMAND_CATALOG, command) || COMMAND_CATALOG[command].access !== "read") {
		return wrongToolFailure(command, WRONG_TOOL[command] || { tool: "none", hint: "内部传输命令，不面向模型" });
	}
	if (!row.enabled) {
		return {
			ok: false,
			code: "command_disabled",
			message: "INSPECT " + command + " 被集成开关挡住（" + String(row.gate || "gate") + "）",
			next_action: "在 Blender N 面板打开对应集成开关后重试；command=help 看哪些命令被禁用",
		};
	}
	return { ok: true, row };
}

export function inspectToolError(code, { message, next_action, detail, ...extra }) {
	const lines = [message, "code: " + code, "next_action: " + next_action];
	const details = { ok: false, code, message, next_action, ...extra };
	if (detail !== undefined) details.detail = detail;
	return { lines: lines.join(LF), details };
}
