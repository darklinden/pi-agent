import { MAX_INLINE_IMAGE_BYTES, redactSecrets } from "./python-kernel.mjs";
import { dedupeNote, frameDedupe } from "./python-tool.mjs";

export const SEE_TOOL_NAME = "blender_see";
export const SEE_TOOL_DESCRIPTION =
	"【看 GUI】只服务 GUI 会话：viewpoint=viewport（当前视口）/ camera（当前帧相机）/ custom（from+look_at 自定义机位），mode=frame（默认单帧）或 sequence（固定机位序列帧，只 viewport/custom）。" +
	"固定档位 aspect=1:1（544/768/1024/1280）、4:3（640/960/1280）、16:9（1024/1152/1280），默认 16:9+1024；只给 aspect 取该比例最小档；非法值直接报错不夹取。" +
	"camera 只取当前帧求值（不改 scene.camera / 帧 / 选择 / 用户视口）；PANO 不支持、DOF/运动模糊只给 preview_only。" +
	"sequence 不执行 code、不改场景、失败不回落无头 worker。动画、帧区间、批量出图和最终渲染请用 blender_run(kind=render)，不要用 blender_see。";
export const SEE_TOOL_PROMPT_SNIPPET = "Capture a GUI Blender frame or fixed-viewpoint sequence; use blender_run(kind=render) for animation and final batch renders";
export const SEE_TOOL_PROMPT_GUIDELINES = [
	"blender_see only captures a ready GUI session; attach with blender_session first. Missing sessions fail with session_required and never spawn Blender or fall back to headless.",
	"GUI frames are previews: viewport/custom sizes use the fixed aspect tiers, camera uses the evaluated scene camera at the current frame, and full=true grabs a window area with a 1024px longest edge.",
	"mode=sequence samples one fixed viewport or custom pose at seconds/fps; it never executes code or changes the scene and attaches at most six distinct inline frames.",
	"Animation, frame ranges, batch output and final renders belong to blender_run(kind=render); PANO cameras are unsupported by camera capture and also need final render.",
	"Identical consecutive frames are deduplicated unless force is true; oversized frames stay on disk and the result reports their path instead of embedding them.",
	"Successful captures publish real observer poses to Gateway presence so the bundled addon draws agent frusta; full captures publish a notice without a pose.",
];

const ASPECT_SIZES = { "1:1": [1, 1], "4:3": [4, 3], "16:9": [16, 9] };
const MAX_SIZES = { "1:1": [544, 768, 1024, 1280], "4:3": [640, 960, 1280], "16:9": [1024, 1152, 1280] };
const CAMERA_MAX_SIZES = [544, 768, 1024, 1280];
const DEFAULT_ASPECT = "16:9";
const ASPECT_FIX = "aspect=1:1|4:3|16:9；max_size 必须是对应比例的固定档位（1:1: 544/768/1024/1280；4:3: 640/960/1280；16:9: 1024/1152/1280）";
const RENDER_NEXT = "动画、帧区间、批量出图和最终渲染请用 blender_run(kind=render)；GUI 序列帧请用 mode=sequence + viewpoint=viewport|custom";
const BACKEND_HINT = "先 blender_session action=status 看 Gateway/addon 状态；确认 Blender GUI 仍连接后重试。";
const RENDER_ONLY_FIELDS = ["kind", "frames", "frame", "start_frame", "end_frame", "frame_step", "frame_start", "frame_end", "frame_range", "animation", "animation_data", "render", "render_animation", "render_batch", "batch", "final_render", "samples", "engine", "resolution", "resolution_x", "resolution_y", "quality", "denoise", "output", "format", "passes", "camera_path"];

export const SEE_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		viewpoint: { type: "string", description: "viewport（默认，当前 GUI 视口）| camera（当前帧相机）| custom（from+look_at）" },
		mode: { type: "string", description: "frame（默认，单帧）| sequence（固定机位序列帧）；动画/最终渲染用 blender_run(kind=render)" },
		camera: { oneOf: [{ type: "boolean" }, { type: "string" }], description: "viewpoint=camera 时可选相机名；省略或 true = scene.camera。其他 viewpoint 不接受" },
		aspect: { type: "string", description: "1:1 | 4:3 | 16:9（默认 16:9）。viewport/custom/sequence 用；camera 不接受" },
		max_size: { type: "integer", description: "固定档位：1:1 544/768/1024/1280；4:3 640/960/1280；16:9 1024/1152/1280；camera 544/768/1024/1280。默认 1024" },
		from: { type: "string", description: "【custom】相机位置 \"x,y,z\"（世界坐标）" },
		look_at: { type: "string", description: "【custom】看向的点 \"x,y,z\"（世界坐标）" },
		lens: { type: "number", description: "【custom】焦距 mm，默认 50" },
		ortho: { type: "boolean", description: "【custom】正交投影（配合 ortho_scale）" },
		ortho_scale: { type: "number", description: "【custom】正交尺度（贴长边），默认 10" },
		full: { type: "boolean", description: "frame+viewport：整窗口/区域截图（固定 1024 长边，看 Blender UI 时用）" },
		area: { type: "integer", description: "full=true 时的区域序号，默认 0（第 1 个区域）" },
		shading: { type: "string", description: "【custom/sequence】临时着色 WIREFRAME/SOLID/MATERIAL/RENDERED，出图后还原" },
		overlays: { type: "boolean", description: "【custom/sequence】临时开关覆盖物，出图后还原" },
		diagnostics: { type: "boolean", description: "【frame+custom】强制跑覆盖率/空帧诊断（默认按需）" },
		seconds: { type: "number", description: "【sequence】采样时长，0.2–20 秒，默认 2" },
		fps: { type: "number", description: "【sequence】采样频率，0.5–8，默认 4；帧数 round(seconds*fps) ≤32" },
		force: { type: "boolean", description: "同画面默认不重复附图；true 强制重发" },
		session_id: { type: "string", description: "目标 GUI 会话 id；多实例必填，blender_session action=list 可看" },
	},
	additionalProperties: false,
};

function textValue(value) {
	return value === undefined || value === null ? "" : String(value);
}

function has(value) {
	if (value === undefined || value === null || value === false) return false;
	return textValue(value).trim() !== "";
}

function cameraName(value) {
	return value === true || value === false || value === undefined || value === null ? "" : String(value).trim();
}

function invalidParams(message, fix) {
	return { ok: false, code: "invalid_params", message, nextAction: fix };
}

export function dimsFor(aspect, maxSize) {
	const sizes = MAX_SIZES[aspect];
	if (!sizes) return null;
	let size;
	if (maxSize === undefined || maxSize === null) {
		if (aspect === DEFAULT_ASPECT) return { aspect, maxSize: 1024, width: 1024, height: 576 };
		size = sizes[0];
	} else {
		size = Number(maxSize);
		if (!sizes.includes(size)) return null;
	}
	const [aw, ah] = ASPECT_SIZES[aspect];
	return { aspect, maxSize: size, width: size, height: Math.round((size * ah) / aw) };
}

function dimsOrFailure(aspect, maxSize) {
	const dims = dimsFor(aspect, maxSize);
	return dims || invalidParams("aspect/max_size 组合不合法", ASPECT_FIX);
}

function rejected(failure) {
	return failure && failure.ok === false;
}

function rejectCustomOnly(viewpoint, args) {
	for (const key of ["lens", "ortho", "ortho_scale"]) {
		if (!has(args[key])) continue;
		return invalidParams(`viewpoint=${viewpoint} 不接受 ${key}`, "要指定机位请用 viewpoint=custom + from/look_at");
	}
	return null;
}

function validateSequenceWindow(args) {
	const seconds = args.seconds === undefined ? 2 : Number(args.seconds);
	const fps = args.fps === undefined ? 4 : Number(args.fps);
	if (!(seconds >= 0.2 && seconds <= 20)) return invalidParams("seconds 超出范围：0.2–20", "按需要缩短采样窗口");
	if (!(fps >= 0.5 && fps <= 8)) return invalidParams("fps 超出范围：0.5–8", "降低采样频率");
	const frames = Math.round(seconds * fps);
	if (!(frames >= 1 && frames <= 32)) return invalidParams("sequence 帧数超出 1–32（round(seconds*fps)）", "调整 seconds/fps，让 round(seconds*fps) 落在 1..32");
	return { seconds, fps };
}

function sequenceRejections(args) {
	if (has(args.full) || has(args.area)) return invalidParams("sequence 不支持 full/area", "整窗口截图只在 mode=frame + viewpoint=viewport 可用");
	if (args.diagnostics === true) return invalidParams("sequence 不支持 diagnostics", "要逐帧诊断请拆成多次 mode=frame");
	if (has(args.code) || has(args.command)) return invalidParams("sequence 不执行 code/命令", "要边跑脚本边看，用 blender_py 的 see:true，或分两步：blender_py → blender_see mode=sequence");
	if (has(args.camera)) return invalidParams("sequence 不支持 camera", "相机动画请用 blender_run(kind=render)");
	if (args.force === true) return invalidParams("sequence 不支持 force", "每一帧都会按 hash 去重后附图，无需 force");
	return null;
}

function sequenceView(args, viewpoint) {
	if (viewpoint === "custom") {
		if (!has(args.from) || !has(args.look_at)) return invalidParams("custom 视角必须同时给 from 与 look_at", '例如 from="4,-4,3" look_at="0,0,1"');
		return null;
	}
	if (has(args.from) || has(args.look_at)) return invalidParams("viewpoint=viewport 不接受 from/look_at", "要指定机位请用 viewpoint=custom + from/look_at");
	return rejectCustomOnly("viewport", args);
}

function buildSequence(args, viewpoint) {
	const rejection = sequenceRejections(args);
	if (rejection) return rejection;
	const window = validateSequenceWindow(args);
	if (rejected(window)) return window;
	const dims = dimsOrFailure(textValue(args.aspect).trim() || DEFAULT_ASPECT, args.max_size);
	if (rejected(dims)) return dims;
	const viewRejection = sequenceView(args, viewpoint);
	if (viewRejection) return viewRejection;
	return {
		ok: true,
		plan: {
			kind: "sequence",
			viewpoint,
			dims,
			from: textValue(args.from) || undefined,
			lookAt: textValue(args.look_at) || undefined,
			lens: args.lens === undefined ? undefined : Number(args.lens),
			ortho: args.ortho === undefined ? undefined : !!args.ortho,
			orthoScale: args.ortho_scale === undefined ? undefined : Number(args.ortho_scale),
			shading: textValue(args.shading) || undefined,
			overlays: args.overlays === undefined ? undefined : !!args.overlays,
			seconds: window.seconds,
			fps: window.fps,
		},
	};
}

function cameraFrame(args) {
	if (has(args.from) || has(args.look_at) || has(args.full) || has(args.area) || has(args.aspect)) {
		return invalidParams("camera 视角不接受 from/look_at/full/area/aspect", "camera 用当前帧相机与渲染比例；max_size 只作长边上限（544/768/1024/1280）");
	}
	const rejection = rejectCustomOnly("camera", args);
	if (rejection) return rejection;
	const size = args.max_size === undefined ? 1024 : Number(args.max_size);
	if (!CAMERA_MAX_SIZES.includes(size)) return invalidParams("max_size 只接受 544 / 768 / 1024 / 1280", "camera 按渲染比例缩放；改 max_size 控制长边");
	const camera = cameraName(args.camera);
	return { ok: true, plan: { kind: "frame", viewpoint: "camera", camera: camera || undefined, force: !!args.force } };
}

function viewportFrame(args) {
	if (has(args.camera)) return invalidParams("viewpoint=viewport 不接受 camera", "要跟场景相机请用 viewpoint=camera");
	if (has(args.from) || has(args.look_at)) return invalidParams("viewpoint=viewport 不接受 from/look_at", "要指定机位请用 viewpoint=custom + from/look_at");
	const rejection = rejectCustomOnly("viewport", args);
	if (rejection) return rejection;
	if (has(args.aspect) && args.full === true) return invalidParams("full=true 不与 aspect 组合", "full=true 固定 1024 长边的整窗口截图");
	if (args.full === true) return { ok: true, plan: { kind: "frame", viewpoint: "viewport", full: true, area: Number(args.area) || 0, force: !!args.force } };
	const dims = has(args.aspect) ? dimsOrFailure(textValue(args.aspect).trim(), args.max_size) : dimsOrFailure(DEFAULT_ASPECT, args.max_size);
	if (rejected(dims)) return dims;
	return { ok: true, plan: { kind: "frame", viewpoint: "viewport", dims, force: !!args.force } };
}

function customFrame(args) {
	if (has(args.full) || has(args.area)) return invalidParams("custom 不支持 full/area", "整窗口截图只在 viewpoint=viewport + full=true");
	if (has(args.camera)) return invalidParams("custom 不接受 camera", "要跟场景相机请用 viewpoint=camera");
	if (!has(args.from) || !has(args.look_at)) return invalidParams("custom 视角必须同时给 from 与 look_at", '例如 from="4,-4,3" look_at="0,0,1"');
	const dims = dimsOrFailure(textValue(args.aspect).trim() || DEFAULT_ASPECT, args.max_size);
	if (rejected(dims)) return dims;
	return {
		ok: true,
		plan: {
			kind: "frame",
			viewpoint: "custom",
			dims,
			from: textValue(args.from),
			lookAt: textValue(args.look_at),
			lens: args.lens === undefined ? undefined : Number(args.lens),
			ortho: args.ortho === undefined ? undefined : !!args.ortho,
			orthoScale: args.ortho_scale === undefined ? undefined : Number(args.ortho_scale),
			shading: textValue(args.shading) || undefined,
			overlays: args.overlays === undefined ? undefined : !!args.overlays,
			diagnostics: args.diagnostics === undefined ? undefined : !!args.diagnostics,
			force: !!args.force,
		},
	};
}

function framePlan(args, viewpoint) {
	if (has(args.seconds) || has(args.fps)) return invalidParams("frame 不接受 seconds/fps", "要序列帧请用 mode=sequence");
	if (has(args.command)) return invalidParams("blender_see 不执行命令", "只读命令请用 blender_inspect；执行写命令用 blender_py");
	if (viewpoint === "camera") return cameraFrame(args);
	if (viewpoint === "viewport") return viewportFrame(args);
	return customFrame(args);
}

export function validateSeeArgs(rawArgs = {}) {
	if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return invalidParams("blender_see 参数必须是对象", "传 JSON 对象参数；默认取 viewport 单帧");
	const args = rawArgs;
	if (has(args.view_size)) return invalidParams("view_size 已删除：blender_see 用 aspect + max_size 固定档位", "给 aspect=1:1|4:3|16:9 与 max_size（1:1: 544/768/1024/1280；4:3: 640/960/1280；16:9: 1024/1152/1280）");
	const rawMode = textValue(args.mode).trim();
	if (["animation", "render", "video", "movie"].includes(rawMode.toLowerCase())) return invalidParams("mode 只能是 frame 或 sequence；动画和最终渲染不由 blender_see 执行", RENDER_NEXT);
	const renderOnly = RENDER_ONLY_FIELDS.filter((key) => has(args[key]));
	if (renderOnly.length > 0) return invalidParams(`blender_see 只抓 GUI 帧，不执行动画/批量最终渲染（收到 ${renderOnly.join(", ")}）`, RENDER_NEXT);
	const rawView = textValue(args.viewpoint).trim();
	const mode = rawMode || "frame";
	const hasAngles = has(args.from) || has(args.look_at);
	if (mode !== "frame" && mode !== "sequence") return invalidParams("mode 只能是 frame 或 sequence", "mode=frame 取单帧，mode=sequence 取固定机位序列帧；动画、批量最终渲染请用 blender_run(kind=render)");
	if (mode === "sequence" && !rawView) return invalidParams("sequence 必须显式给 viewpoint=viewport 或 custom", "sequence 不从 from/look_at 推断机位；相机动画请用 blender_run(kind=render)");
	const viewpoint = rawView || (hasAngles ? "custom" : "viewport");
	if (viewpoint !== "viewport" && viewpoint !== "custom" && viewpoint !== "camera") return invalidParams("viewpoint 只能是 viewport / camera / custom", "viewport=当前 GUI 视口；camera=当前帧相机；custom=from+look_at");
	if (mode === "sequence") {
		if (viewpoint !== "viewport" && viewpoint !== "custom") {
			return invalidParams("sequence 只支持 viewpoint=viewport 或 custom", "相机动画请用 blender_run(kind=render)（camera=..., frames=[start,end]）；sequence 必须显式给 viewpoint");
		}
		return buildSequence(args, viewpoint);
	}
	return framePlan(args, viewpoint);
}

function asRecord(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function vec3(value) {
	const parts = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : null;
	if (!parts || parts.length !== 3) return undefined;
	const numbers = parts.map((part) => (typeof part === "string" && part.trim() === "" ? Number.NaN : Number(part)));
	return numbers.every(Number.isFinite) ? [numbers[0], numbers[1], numbers[2]] : undefined;
}

function mat4(value) {
	if (!Array.isArray(value)) return undefined;
	if (value.length === 16 && value.every((item) => typeof item === "number")) {
		const flat = value.map(Number);
		return [0, 4, 8, 12].map((index) => flat.slice(index, index + 4));
	}
	if (value.length !== 4) return undefined;
	const rows = [];
	for (const row of value) {
		if (!Array.isArray(row) || row.length !== 4) return undefined;
		rows.push(row.map(Number));
	}
	return rows;
}

export function poseFromMeta(rawMeta, viewpoint, extra = {}) {
	const meta = asRecord(rawMeta);
	return {
		viewpoint,
		viewMatrix: mat4(meta.view_matrix),
		projection: mat4(meta.proj_matrix),
		width: Number(meta.width) || undefined,
		height: Number(meta.height) || undefined,
		from: vec3(meta.from),
		lookAt: vec3(meta.look_at),
		lens: typeof meta.lens === "number" ? meta.lens : undefined,
		ortho: meta.ortho === true,
		orthoScale: typeof meta.ortho_scale === "number" ? meta.ortho_scale : undefined,
		followUser: false,
		...extra,
	};
}

export function pngSize(png) {
	if (!png || png.length < 24 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return [0, 0];
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	return [view.getUint32(16), view.getUint32(20)];
}

export function formatViewText(label, dims, frame) {
	const meta = asRecord(frame.meta);
	const extras = [];
	if (label === "camera") {
		if (meta.camera) extras.push(`camera=${textValue(meta.camera)}`);
		if (meta.frame !== undefined && meta.frame !== null) extras.push(`frame=${textValue(meta.frame)}`);
		if (meta.preview_only) extras.push("preview_only");
		if (meta.dof_ignored) extras.push("dof_ignored");
		if (meta.motion_blur_ignored) extras.push("motion_blur_ignored");
	}
	if (meta.fallback_from) extras.push(`fallback=${textValue(meta.fallback_from)}`);
	const coverage = meta.coverage_estimate === undefined || meta.coverage_estimate === null ? "" : ` · 覆盖 ${(Number(meta.coverage_estimate) * 100).toFixed(2)}%`;
	return (
		`SEE ${label} · ${String(dims.width)}x${String(dims.height)} · ${String(frame.ms)}ms · ${String(frame.png.length)}B · hash ${String(frame.hash)}` +
		(extras.length ? ` · ${extras.join(" · ")}` : "") +
		coverage +
		(label === "camera" ? " · 当前帧求值，未改 scene.camera / 帧 / 选择 / 用户视口" : " · 场景与用户视口均未改动")
	);
}

export function appendCaptureWarning(text, raw) {
	if (typeof raw === "string" && raw.trim()) return `${text}\n⚠ ${raw.trim()}`;
	const warning = asRecord(raw);
	if (warning.code !== "frame_looks_empty") return text;
	const sceneBbox = asRecord(warning.scene_bbox);
	const suggest = asRecord(warning.suggest);
	return (
		`${text}\n⚠ frame_looks_empty：${textValue(warning.why || "画面里几乎只剩底色")}` +
		(warning.scene_bbox ? `\n  场景 bbox：center=${JSON.stringify(sceneBbox.center)} span=${textValue(sceneBbox.span)} objects=${textValue(sceneBbox.objects)}` : "") +
		(warning.suggest ? `\n  建议照这组再出一次：from=${JSON.stringify(suggest.from)} look_at=${JSON.stringify(suggest.look_at)}` : `\n  ${textValue(warning.hint)}`)
	);
}

export function formatSequenceText(label, seconds, fps, shots, distinct) {
	const average = shots.length ? Math.round(shots.reduce((total, shot) => total + Number(shot.ms || 0), 0) / shots.length) : 0;
	const parts = [`SEE sequence(${label}) · ${String(seconds)}s @${String(fps)}fps → ${String(shots.length)} 帧 · 平均 ${String(average)}ms/帧 · 不同画面 ${String(distinct)}/${String(shots.length)}${distinct <= 1 ? " · static=true" : ""}`];
	const timeline = shots.map((shot, index) => `${String(index)}@${String(shot.t)}ms:${shot.hash}`).join(" ");
	if (timeline) parts.push(`timeline ${timeline}`);
	return parts.join("\n");
}

function failure(code, message, nextAction, extra = {}) {
	const safeMessage = redactSecrets(message).slice(0, 600);
	const safeNext = nextAction || "先 blender_session action=status / action=doctor 查看 Gateway 与环境";
	return {
		content: [{ type: "text", text: `${safeMessage}\ncode: ${code}\nnext_action: ${safeNext}` }],
		details: { ok: false, code, message: safeMessage, next_action: safeNext, ...extra },
		isError: true,
	};
}

function validateFailure(result) {
	return failure(result.code, result.message, result.nextAction);
}

function viewSpec(plan, maxSize) {
	if (plan.viewpoint === "camera") return { mode: "camera", camera: plan.camera || "", max_size: Number(maxSize) || 1024 };
	const dims = plan.dims;
	if (plan.viewpoint === "custom") {
		return {
			mode: "viewport",
			from: plan.from,
			look_at: plan.lookAt,
			lens: plan.lens,
			ortho: plan.ortho,
			ortho_scale: plan.orthoScale,
			width: dims.width,
			height: dims.height,
			shading: plan.shading,
			overlays: plan.overlays,
			diagnostics: plan.diagnostics,
		};
	}
	return { mode: "current", width: dims.width, height: dims.height };
}

function sequenceSpec(plan) {
	const dims = plan.dims;
	if (plan.viewpoint === "custom") {
		return {
			mode: "viewport",
			from: plan.from,
			look_at: plan.lookAt,
			lens: plan.lens,
			ortho: plan.ortho,
			ortho_scale: plan.orthoScale,
			width: dims.width,
			height: dims.height,
			shading: plan.shading,
			overlays: plan.overlays,
		};
	}
	return { mode: "current", width: dims.width, height: dims.height };
}

function frameRecord(frame, width, height, inline, duplicate, repeats, extra = {}) {
	return { path: frame.path, hash: frame.hash, bytes: frame.png.byteLength, width, height, ms: frame.ms, mimeType: "image/png", inline, duplicate, repeats, ...extra };
}

function imageBlock(frame) {
	return { type: "image", data: frame.png.toString("base64"), mimeType: "image/png" };
}

function defaultSleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function publishView(gateway, caller, sessionId, view) {
	if (!sessionId) return;
	try {
		await gateway.sessionAction(caller, "update_view", { sessionId, view });
	} catch {}
}

async function publishNotice(gateway, caller, sessionId, text) {
	if (!sessionId) return;
	try {
		await gateway.sessionAction(caller, "presence_notice", { sessionId, text });
	} catch {}
}

async function captureFull(gateway, caller, plan, sessionId, instanceId, options, cache) {
	let frame;
	try {
		frame = await gateway.captureFrame({ size: 1024, full: true, area: plan.area, instanceId, timeoutMs: options.captureTimeoutMs });
	} catch (error) {
		return failure("backend_error", `SEE full 失败 · ${textValue(error?.message || error)}`, BACKEND_HINT);
	}
	const [width, height] = pngSize(frame.png);
	const area = plan.area === undefined || plan.area === null ? null : Number(plan.area);
	const key = `see:full:${String(area ?? "window")}`;
	let text = `SEE full · ${String(width)}x${String(height)} · ${String(frame.ms)}ms · ${String(frame.png.byteLength)}B · hash ${String(frame.hash)}\n${area === null ? "整窗 screen.screenshot：" : `单个编辑器 area=${String(area)}：`}抓的是窗口帧缓冲，Blender 窗口不在前台/被遮挡时可能缺内容；要可信画面请用 viewpoint=custom 或 camera。`;
	let inline = false;
	let duplicate = false;
	let repeats = 0;
	let images = [];
	if (frame.png.byteLength > options.maxInlineImageBytes) {
		text += `\n⚠ frame saved to disk only: inline budget of ${String(options.maxInlineImageBytes)} bytes exceeded by ${String(frame.png.byteLength)} bytes · path: ${frame.path}`;
	} else {
		const dedupe = frameDedupe(cache, key, frame.hash, plan.force === true, options.now());
		duplicate = dedupe.duplicate;
		repeats = dedupe.repeats;
		if (duplicate) text += dedupeNote(repeats);
		else {
			inline = true;
			images = [imageBlock(frame)];
		}
	}
	await publishNotice(gateway, caller, sessionId, "SEE full · 整窗口截图，未记录观察位姿");
	return {
		content: [{ type: "text", text }, ...images],
		details: {
			ok: true,
			kind: "frame",
			mode: "frame",
			viewpoint: "viewport",
			full: true,
			area,
			sessionId,
			instanceId,
			frame: frameRecord(frame, width, height, inline, duplicate, repeats),
		},
		isError: false,
	};
}

async function captureView(gateway, caller, plan, sessionId, instanceId, options, cache, maxSize) {
	const spec = viewSpec(plan, maxSize);
	let frame;
	try {
		frame = await gateway.captureView(spec, { instanceId, timeoutMs: options.captureTimeoutMs });
	} catch (error) {
		const message = textValue(error?.message || error);
		if (plan.viewpoint === "camera") {
			if (/unsupported|pano|panorama/i.test(message)) return failure("unsupported", `相机视角不支持：${message}`, "PANO 相机请用 blender_run(kind=render) 走最终渲染");
			return failure("backend_error", `SEE camera 失败 · ${message}`, BACKEND_HINT);
		}
		return failure("backend_error", `SEE ${plan.viewpoint} 失败 · ${message}`, BACKEND_HINT);
	}
	const meta = asRecord(frame.meta);
	const dims = plan.viewpoint === "camera" ? { width: Number(meta.width) || pngSize(frame.png)[0], height: Number(meta.height) || pngSize(frame.png)[1] } : plan.dims;
	let text = formatViewText(plan.viewpoint, dims, frame);
	const key = plan.viewpoint === "custom" ? `see:custom:${JSON.stringify(spec)}` : plan.viewpoint === "camera" ? "see:camera" : `see:current:${String(plan.dims.width)}x${String(plan.dims.height)}`;
	let inline = false;
	let duplicate = false;
	let repeats = 0;
	let images = [];
	if (frame.png.byteLength > options.maxInlineImageBytes) {
		text += `\n⚠ frame saved to disk only: inline budget of ${String(options.maxInlineImageBytes)} bytes exceeded by ${String(frame.png.byteLength)} bytes · path: ${frame.path}`;
	} else {
		const dedupe = frameDedupe(cache, key, frame.hash, plan.force === true, options.now());
		duplicate = dedupe.duplicate;
		repeats = dedupe.repeats;
		if (duplicate) text += dedupeNote(repeats);
		else {
			inline = true;
			images = [imageBlock(frame)];
		}
	}
	text = appendCaptureWarning(text, meta.warning);
	const view =
		plan.viewpoint === "camera"
			? poseFromMeta(meta, "camera", { camera: textValue(meta.camera) || plan.camera || "", frame: meta.frame })
			: poseFromMeta(meta, plan.viewpoint);
	await publishView(gateway, caller, sessionId, view);
	return {
		content: [{ type: "text", text }, ...images],
		details: {
			ok: true,
			kind: "frame",
			mode: "frame",
			viewpoint: plan.viewpoint,
			sessionId,
			instanceId,
			frame: frameRecord(frame, dims.width, dims.height, inline, duplicate, repeats),
			meta,
		},
		isError: false,
	};
}

async function captureSequence(gateway, caller, plan, sessionId, instanceId, options) {
	const spec = sequenceSpec(plan);
	const total = Math.max(1, Math.min(32, Math.round(plan.seconds * plan.fps)));
	const interval = (plan.seconds * 1000) / total;
	const shots = [];
	const started = options.now();
	let lastError = "";
	let firstMeta = null;
	let attempts = 0;
	for (let index = 0; index < total; index += 1) {
		const cycleStarted = options.now();
		try {
			const frame = await gateway.captureView(spec, { instanceId, timeoutMs: options.captureTimeoutMs });
			if (!firstMeta) firstMeta = asRecord(frame.meta);
			shots.push({ index, t: Math.max(0, options.now() - started), ms: frame.ms, hash: frame.hash, png: frame.png, path: frame.path });
			attempts += 1;
		} catch (error) {
			lastError = textValue(error?.message || error);
			attempts += 1;
		}
		const spent = options.now() - cycleStarted;
		if (index < total - 1) await options.sleep(interval - spent);
	}
	if (!shots.length) {
		return failure("backend_error", `SEE sequence 失败 · 全部帧采集失败 · ${lastError || "unknown"}`, "先 blender_session action=status 看 Gateway/addon 状态；sequence 只走 GUI，不会降级 headless");
	}
	if (firstMeta && sessionId) await publishView(gateway, caller, sessionId, poseFromMeta(firstMeta, plan.viewpoint));
	const seen = new Set();
	const images = [];
	const notes = [];
	const records = [];
	let distinctCount = 0;
	let inlineBytes = 0;
	let inlineImages = 0;
	for (const shot of shots) {
		const duplicate = seen.has(shot.hash);
		let inline = false;
		let reason = null;
		if (duplicate) {
			reason = "duplicate";
		} else {
			seen.add(shot.hash);
			distinctCount += 1;
			if (distinctCount > 6) {
				reason = "image_limit";
				if (!notes.some((note) => note.includes("图像结果上限"))) notes.push(`其余不同画面已保存到磁盘（图像结果上限 6 张）· path: ${shot.path}`);
			} else if (shot.png.byteLength > options.maxInlineImageBytes - inlineBytes) {
				reason = "inline_budget";
				notes.push(`frame saved to disk only: inline budget of ${String(options.maxInlineImageBytes)} bytes reached (frame ${String(shot.png.byteLength)}B, remaining ${String(Math.max(0, options.maxInlineImageBytes - inlineBytes))}B) · path: ${shot.path}`);
			} else {
				inline = true;
				inlineBytes += shot.png.byteLength;
				inlineImages += 1;
				images.push(imageBlock(shot));
				reason = "inlined";
			}
		}
		records.push({ index: shot.index, t: shot.t, ms: shot.ms, hash: shot.hash, bytes: shot.png.byteLength, path: shot.path, mimeType: "image/png", inline, duplicate, reason });
	}
	const distinct = new Set(shots.map((shot) => shot.hash)).size;
	let text = formatSequenceText(plan.viewpoint, plan.seconds, plan.fps, shots.map((shot) => ({ t: shot.t, ms: shot.ms, hash: shot.hash })), distinct);
	for (const note of notes) text += `\n⚠ ${note}`;
	return {
		content: [{ type: "text", text }, ...images],
		details: {
			ok: true,
			kind: "sequence",
			mode: "sequence",
			viewpoint: plan.viewpoint,
			sessionId,
			instanceId,
			seconds: plan.seconds,
			fps: plan.fps,
			total,
			attempted: attempts,
			distinct,
			inlineImages,
			inlineBytes,
			shots: records,
			frames: records,
		},
		isError: false,
	};
}

function readyRows(sessions) {
	return sessions.filter((session) => String(session.status || "") === "ready" && !!String(session.instanceId || ""));
}

function sessionChoice(row) {
	return `${textValue(row.id)} · ${textValue(row.kind)} · instance=${textValue(row.instanceId || "-")}`;
}

function resolveSession(rows, requestedId) {
	const ready = readyRows(rows);
	if (requestedId) {
		const selected = ready.find((row) => String(row.id) === requestedId);
		if (selected) return { ok: true, session: selected, instanceId: String(selected.instanceId) };
		const any = rows.find((row) => String(row.id) === requestedId);
		if (!any) return { ok: false, code: "session_not_found", message: `会话不存在：${requestedId}`, nextAction: "blender_session action=list 查看当前会话 id，再用 session_id 指定；单实例可省略。" };
		return { ok: false, code: "session_not_ready", message: `会话未就绪：${sessionChoice(any)}`, nextAction: "在 Blender N 面板重新 Connect，或 blender_session action=status 确认实例已连接后重试。" };
	}
	if (!ready.length) {
		return {
			ok: false,
			code: "session_required",
			message: "Blender 未附着：没有 ready 的 GUI 会话（不会自动启动 Blender 或转 headless）",
			nextAction: "先让用户打开 Blender 并连接（blender_session action=attach），或经用户同意启动 virtual-gui（blender_session action=start kind=virtual-gui）。",
			detail: JSON.stringify({
				choices: [
					{ action: "attach", tool: "blender_session", summary: "在 Blender 里打开 GUI，然后在 N 面板点 Connect，再 blender_session action=attach" },
					{ action: "start", tool: "blender_session", kind: "virtual-gui", summary: "由用户在 Blender Presence 面板允许后启动 virtual-gui（默认不允许）" },
				],
			}),
		};
	}
	if (ready.length > 1) {
		return { ok: false, code: "session_ambiguous", message: `有 ${String(ready.length)} 个 ready 的 GUI 会话，必须用 session_id 明确选择：${ready.map(sessionChoice).join(" | ")}`, nextAction: "先 blender_session action=list 查看会话 id，再在调用里传 session_id=<id>；单实例可省略。" };
	}
	return { ok: true, session: ready[0], instanceId: String(ready[0].instanceId) };
}

function numberOption(value, fallback) {
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : fallback;
}

function budgetOption(value, fallback) {
	if (value === undefined || value === null || value === "") return fallback;
	const number = Number(value);
	return Number.isFinite(number) && number >= 0 ? number : fallback;
}

export function createBlenderSeeTool(deps = {}) {
	const ensureHost = deps.ensureHost;
	const callerFor = deps.callerFor;
	const frameCache = new Map();
	const options = {
		maxInlineImageBytes: budgetOption(deps.maxInlineImageBytes, MAX_INLINE_IMAGE_BYTES),
		captureTimeoutMs: numberOption(deps.captureTimeoutMs, 180000),
		sleep: typeof deps.sleep === "function" ? deps.sleep : defaultSleep,
		now: typeof deps.now === "function" ? deps.now : Date.now,
	};
	return {
		name: SEE_TOOL_NAME,
		label: "Blender See",
		description: SEE_TOOL_DESCRIPTION,
		promptSnippet: SEE_TOOL_PROMPT_SNIPPET,
		promptGuidelines: SEE_TOOL_PROMPT_GUIDELINES,
		parameters: SEE_TOOL_PARAMETERS,
		async execute(_toolCallId, rawArgs, _signal, _onUpdate, ctx) {
			const validation = validateSeeArgs(rawArgs === undefined || rawArgs === null ? {} : rawArgs);
			if (!validation.ok) return validateFailure(validation);
			const plan = validation.plan;
			let gateway;
			try {
				gateway = await ensureHost(ctx);
			} catch (error) {
				return failure("gateway_unreachable", `Gateway 不可达：${textValue(error?.message || error)}`, "检查 pi-blender Gateway 是否正在运行，再调用 blender_session action=status。");
			}
			const caller = callerFor(ctx, gateway);
			if (!caller) return failure("caller_identity_required", "blender_see requires a caller identity to select a GUI session and publish presence", "Call through the pi extension tool or provide caller headers.");
			let rows;
			try {
				rows = gateway.sessions.listFor(caller);
			} catch (error) {
				return failure("gateway_unreachable", `Gateway 会话列表不可用：${textValue(error?.message || error)}`, "检查 pi-blender Gateway 是否正在运行，再调用 blender_session action=status。");
			}
			const requestedId = has(rawArgs?.session_id) ? String(rawArgs.session_id).trim() : "";
			const resolved = resolveSession(rows, requestedId);
			if (!resolved.ok) return failure(resolved.code, resolved.message, resolved.nextAction, resolved.detail ? { detail: resolved.detail } : {});
			const sessionId = String(resolved.session.id);
			const instanceId = String(resolved.instanceId);
			if (plan.kind === "sequence") return captureSequence(gateway, caller, plan, sessionId, instanceId, options);
			if (plan.full) return captureFull(gateway, caller, plan, sessionId, instanceId, options, frameCache);
			return captureView(gateway, caller, plan, sessionId, instanceId, options, frameCache, rawArgs?.max_size);
		},
	};
}
