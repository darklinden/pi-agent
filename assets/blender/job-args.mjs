import { chmodSync, closeSync, constants as fsConstants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assertGuardedPath } from "./path-guard.mjs";

const ASSET_ROOT = dirname(fileURLToPath(import.meta.url));
const RUNTIME_ROOT = join(ASSET_ROOT, "python");
const RUNTIME_PACKAGE = join(RUNTIME_ROOT, "dsh_blender_runtime");

export class HeadlessParamError extends Error {
	constructor(message, field = "params", code = "invalid_params") {
		super(message);
		this.name = "HeadlessParamError";
		this.field = field;
		this.code = code;
	}
}

export class RenderOutputError extends HeadlessParamError {
	constructor(message, field = "output", code = "render_output_invalid") {
		super(message, field, code);
		this.name = "RenderOutputError";
	}
}

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function present(value) {
	return value !== undefined && value !== null;
}

function stringValue(value, field, { allowEmpty = false } = {}) {
	if (typeof value !== "string" || (!allowEmpty && value.trim() === "")) throw new HeadlessParamError(`${field} must be a non-empty string`, field);
	return value;
}

function optionalString(raw, key, field = key) {
	if (!present(raw[key])) return null;
	return stringValue(raw[key], field, { allowEmpty: field === "script" });
}

function boolValue(value, field, fallback) {
	if (!present(value)) return fallback;
	if (typeof value === "boolean") return value;
	if (typeof value === "string" && /^(true|false)$/i.test(value.trim())) return value.trim().toLowerCase() === "true";
	throw new HeadlessParamError(`${field} must be true or false`, field);
}

function integerValue(value, field, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
	const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
	if (!Number.isSafeInteger(number) || number < min || number > max) throw new HeadlessParamError(`${field} must be an integer between ${min} and ${max}`, field);
	return number;
}

export function tokenizeCommandArgs(input) {
	if (Array.isArray(input)) return input.map((item, index) => {
		if (typeof item === "string") return item;
		if (typeof item === "number" || typeof item === "boolean") return String(item);
		throw new HeadlessParamError(`args[${index}] must be a string`, "args");
	});
	if (typeof input !== "string") throw new HeadlessParamError("args must be an array or a command string", "args");
	const tokens = [];
	let token = "";
	let quoted = null;
	let started = false;
	let escaped = false;
	for (let index = 0; index < input.length; index += 1) {
		const char = input[index];
		if (escaped) {
			token += char;
			started = true;
			escaped = false;
			continue;
		}
		if (char === "\\" && quoted !== "'") {
			escaped = true;
			started = true;
			continue;
		}
		if (quoted) {
			if (char === quoted) quoted = null;
			else token += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quoted = char;
			started = true;
			continue;
		}
		if (/\s/.test(char)) {
			if (started) {
				tokens.push(token);
				token = "";
				started = false;
			}
			continue;
		}
		token += char;
		started = true;
	}
	if (escaped) throw new HeadlessParamError("args ends with an incomplete escape", "args");
	if (quoted) throw new HeadlessParamError("args contains an unterminated quote", "args");
	if (started) tokens.push(token);
	return tokens;
}

function normalizeEnv(value) {
	if (!present(value)) return {};
	let record = value;
	if (typeof value === "string") {
		try {
			record = JSON.parse(value);
		} catch {
			throw new HeadlessParamError("env must be a JSON object string", "env");
		}
	}
	if (!isRecord(record)) throw new HeadlessParamError("env must be an object", "env");
	const result = {};
	for (const [key, item] of Object.entries(record)) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new HeadlessParamError(`env key ${JSON.stringify(key)} is invalid`, "env");
		if (!["string", "number", "boolean"].includes(typeof item)) throw new HeadlessParamError(`env.${key} must be a string, number or boolean`, "env");
		result[key] = String(item);
	}
	return result;
}

export function planEngine(value) {
	if (!present(value) || value === "") return null;
	if (typeof value !== "string") throw new HeadlessParamError("engine must be a string", "engine");
	const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, "");
	if (["eevee", "eeveenext", "blendereevee", "blendereeveenext"].includes(normalized)) return "eevee";
	if (["cycles", "blendercycles"].includes(normalized)) return "cycles";
	if (["workbench", "blenderworkbench"].includes(normalized)) return "workbench";
	throw new HeadlessParamError(`unknown render engine ${JSON.stringify(value)}; use eevee, cycles or workbench`, "engine");
}

export function frameRange(value) {
	if (!present(value)) return null;
	if (typeof value === "number") {
		const frame = integerValue(value, "frames", { min: 0, max: 2147483647 });
		return { start: frame, end: frame };
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (/^\d+$/.test(trimmed)) {
			const frame = integerValue(trimmed, "frames", { min: 0, max: 2147483647 });
			return { start: frame, end: frame };
		}
		const match = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
		if (!match) throw new HeadlessParamError('frames must be N, "A-B", or [A, B]', "frames");
		const start = integerValue(match[1], "frames", { min: 0, max: 2147483647 });
		const end = integerValue(match[2], "frames", { min: 0, max: 2147483647 });
		if (start > end) throw new HeadlessParamError("frames start must be less than or equal to end", "frames");
		return { start, end };
	}
	if (Array.isArray(value) && value.length === 2) {
		if (!Number.isInteger(value[0]) || !Number.isInteger(value[1])) throw new HeadlessParamError('frames array entries must be integers', "frames");
		const start = integerValue(value[0], "frames", { min: 0, max: 2147483647 });
		const end = integerValue(value[1], "frames", { min: 0, max: 2147483647 });
		if (start > end) throw new HeadlessParamError("frames start must be less than or equal to end", "frames");
		return { start, end };
	}
	throw new HeadlessParamError('frames must be N, "A-B", or [A, B]', "frames");
}

function normalizedResolution(value) {
	if (!present(value)) return null;
	let width;
	let height;
	if (Array.isArray(value) && value.length === 2) {
		width = integerValue(value[0], "resolution", { min: 4, max: 65535 });
		height = integerValue(value[1], "resolution", { min: 4, max: 65535 });
	} else if (typeof value === "string") {
		const match = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(value.trim());
		if (!match) throw new HeadlessParamError("resolution must be [width, height] or WIDTHxHEIGHT", "resolution");
		width = integerValue(match[1], "resolution", { min: 4, max: 65535 });
		height = integerValue(match[2], "resolution", { min: 4, max: 65535 });
	} else {
		throw new HeadlessParamError("resolution must be [width, height] or WIDTHxHEIGHT", "resolution");
	}
	return [width, height];
}

function normalizedTimeout(value, fallback) {
	if (!present(value)) return fallback;
	const timeout = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
	if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 86400000) throw new HeadlessParamError("timeout_ms must be an integer between 1000 and 86400000", "timeout_ms");
	return timeout;
}

export function normalizeHeadlessRequest(input = {}) {
	if (!isRecord(input)) throw new HeadlessParamError("headless parameters must be an object");
	const raw = { ...input };
	for (const [snake, camel] of [
		["script_file", "scriptFile"],
		["outdir", "outDir"],
		["out_json", "outJson"],
		["include_noise", "includeNoise"],
		["factory_startup", "factoryStartup"],
		["hard_exit", "hardExit"],
		["run_id", "runId"],
		["timeout_ms", "timeoutMs"],
	]) {
		if (!present(raw[snake]) && present(raw[camel])) raw[snake] = raw[camel];
	}
	const script = present(raw.script) ? stringValue(raw.script, "script", { allowEmpty: true }) : "";
	const file = optionalString(raw, "file");
	let scriptFile = optionalString(raw, "script_file", "script_file");
	if (!scriptFile && file && /\.py$/i.test(file)) scriptFile = file;
	if (present(raw.script) && typeof raw.script !== "string") throw new HeadlessParamError("script must be a string", "script");
	const args = present(raw.args) ? tokenizeCommandArgs(raw.args) : [];
	const env = normalizeEnv(raw.env);
	const timeoutMs = normalizedTimeout(raw.timeout_ms ?? raw.timeoutMs, 180000);
	const engine = planEngine(raw.engine);
	const frames = present(raw.frames) ? frameRange(raw.frames) : null;
	const outdir = optionalString(raw, "outdir");
	const workdir = optionalString(raw, "workdir");
	const outJson = optionalString(raw, "out_json", "out_json");
	const runId = optionalString(raw, "run_id", "run_id");
	const includeNoise = boolValue(raw.include_noise ?? raw.includeNoise, "include_noise", false);
	const factoryStartup = boolValue(raw.factory_startup ?? raw.factoryStartup, "factory_startup", true);
	const hardExit = boolValue(raw.hard_exit ?? raw.hardExit, "hard_exit", true);
	const bootstrap = boolValue(raw.bootstrap, "bootstrap", true);
	const gpu = boolValue(raw.gpu, "gpu", false);
	const preload = present(raw.preload) ? (Array.isArray(raw.preload) ? raw.preload.map(String) : [String(raw.preload)]) : [];
	return {
		script,
		script_file: scriptFile,
		file,
		outdir,
		out_json: outJson,
		workdir,
		run_id: runId,
		timeout_ms: timeoutMs,
		engine,
		frames,
		args,
		env,
		include_noise: includeNoise,
		factory_startup: factoryStartup,
		hard_exit: hardExit,
		bootstrap,
		gpu,
		preload,
	};
}

export function normalizeRenderRequest(input = {}) {
	if (!isRecord(input)) throw new HeadlessParamError("render parameters must be an object");
	if (Object.prototype.hasOwnProperty.call(input, "script") || Object.prototype.hasOwnProperty.call(input, "script_file")) {
		throw new HeadlessParamError("declarative render jobs do not accept script or script_file", "script", "render_script_forbidden");
	}
	if (present(input.passes)) throw new HeadlessParamError("render passes are not available in this runtime; omit passes for a standard render", "passes", "render_config_invalid");
	const file = optionalString(input, "file");
	const output = optionalString(input, "output");
	const outdir = optionalString(input, "outdir");
	if (present(input.file) && typeof input.file !== "string") throw new HeadlessParamError("file must be a path string", "file");
	const frames = present(input.frames) ? frameRange(input.frames) : null;
	const resolution = normalizedResolution(input.resolution);
	const samples = present(input.samples) ? integerValue(input.samples, "samples", { min: 1, max: 1000000 }) : null;
	const engine = planEngine(input.engine);
	let format = null;
	if (present(input.format)) {
		format = stringValue(input.format, "format").trim().toUpperCase();
		if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(format)) throw new HeadlessParamError("format must be a Blender image format name such as PNG or JPEG", "format");
	}
	let camera = null;
	if (present(input.camera) && input.camera !== true) {
		if (typeof input.camera !== "string" || input.camera.trim() === "") throw new HeadlessParamError("camera must be a camera object name or true to keep the current camera", "camera");
		camera = input.camera.trim();
	}
	const timeoutMs = normalizedTimeout(input.timeout_ms ?? input.timeoutMs, 3600000);
	return { file, output, outdir, frames, resolution, samples, engine, format, camera, timeout_ms: timeoutMs };
}

function relativeInside(root, target) {
	const rel = relative(root, target);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function resolveRenderOutput({ file = null, output = null, outdir = null, fallbackDir, cwd = process.cwd(), guardRoot = null } = {}) {
	if (!fallbackDir) throw new RenderOutputError("render output requires a fallback directory", "outdir");
	const explicitOutdir = present(outdir) ? resolve(cwd, stringValue(outdir, "outdir")) : null;
	let hostOutdir;
	let blenderOutput;
	if (present(output)) {
		const rawOutput = stringValue(output, "output");
		if (rawOutput.startsWith("//")) {
			if (!present(file)) throw new RenderOutputError("output starting with // needs file so the relative directory is known", "output");
			const blendDir = dirname(resolve(cwd, file));
			if (/[\\/]$/.test(rawOutput)) {
				hostOutdir = resolve(blendDir, rawOutput.slice(2));
				blenderOutput = join(hostOutdir, "frame_####");
			} else {
				blenderOutput = resolve(blendDir, rawOutput.slice(2));
				hostOutdir = dirname(blenderOutput);
			}
		} else if (/[\\/]$/.test(rawOutput)) {
			hostOutdir = resolve(cwd, rawOutput);
			blenderOutput = join(hostOutdir, "frame_####");
		} else {
			blenderOutput = resolve(cwd, rawOutput);
			hostOutdir = dirname(blenderOutput);
		}
		if (explicitOutdir && hostOutdir !== explicitOutdir) {
			throw new RenderOutputError(`output directory ${hostOutdir} does not match outdir ${explicitOutdir}`, "outdir", "render_output_mismatch");
		}
	} else {
		hostOutdir = explicitOutdir || resolve(cwd, fallbackDir);
		blenderOutput = join(hostOutdir, "frame_####");
	}
	if (guardRoot && (present(output) || present(outdir))) {
		assertGuardedPath(guardRoot, hostOutdir, "render outdir");
		assertGuardedPath(guardRoot, blenderOutput, "render output");
	}
	mkdirSync(hostOutdir, { recursive: true, mode: 0o700 });
	return { hostOutdir, blenderOutput };
}

function noiseName(name, directory) {
	if (name === ".DS_Store" || name.startsWith("tmp")) return true;
	if (directory && name === "__pycache__") return true;
	if (!directory && /\.(pyc|pyo|blend1|blend2|blend@)$/i.test(name)) return true;
	return false;
}

export function artifactBaseline(root, options = {}) {
	const entries = scanEntries(root, options);
	return Object.fromEntries(entries.map((entry) => [entry.path, `${entry.size}:${entry.mtimeMs}`]));
}

function scanEntries(root, options = {}) {
	const includeNoise = options.includeNoise === true;
	const maxDepth = Math.max(0, Math.min(8, Math.trunc(Number(options.maxDepth ?? 4))));
	const maxEntries = Math.max(1, Math.min(20000, Math.trunc(Number(options.maxEntries ?? 10000))));
	const found = [];
	let visited = 0;
	const walk = (directory, depth) => {
		if (depth > maxDepth || found.length >= maxEntries) return;
		let entries;
		try {
			entries = readdirSync(directory, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((left, right) => left.name.localeCompare(right.name));
		for (const entry of entries) {
			if (found.length >= maxEntries || visited >= maxEntries * 2) return;
			visited += 1;
			if (!includeNoise && noiseName(entry.name, entry.isDirectory())) continue;
			if (entry.isSymbolicLink()) continue;
			const full = join(directory, entry.name);
			if (entry.isDirectory()) {
				if (includeNoise && noiseName(entry.name, true)) {
					const nested = scanEntries(full, { ...options, includeNoise: true, maxDepth: maxDepth - depth - 1 });
					for (const item of nested) {
						if (found.length >= maxEntries) return;
						found.push(item);
					}
					continue;
				}
				walk(full, depth + 1);
				continue;
			}
			if (!entry.isFile()) continue;
			try {
				const stat = statSync(full);
				found.push({ path: full, size: stat.size, mtimeMs: stat.mtimeMs });
			} catch {}
		}
	};
	walk(root, 0);
	return found;
}

export function scanArtifacts(root, options = {}) {
	if (!root) return [];
	return scanEntries(root, options).map((entry) => entry.path);
}

export function collectArtifacts(root, options = {}) {
	if (!root) return [];
	const baseline = options.baseline && typeof options.baseline === "object" && !Array.isArray(options.baseline) ? options.baseline : null;
	const old = baseline || new Set(Array.isArray(options.baseline) ? options.baseline : []);
	const limit = Math.max(1, Math.min(1000, Math.trunc(Number(options.limit) || 40)));
	const entries = scanEntries(root, options).filter((entry) => {
		if (baseline) {
			const previous = baseline[entry.path];
			if (previous !== undefined && previous === `${entry.size}:${entry.mtimeMs}`) return false;
		} else if (old.has(entry.path)) {
			return false;
		}
		if (Number.isFinite(options.since) && entry.mtimeMs < options.since) return false;
		return true;
	});
	entries.sort((left, right) => right.mtimeMs - left.mtimeMs || right.path.localeCompare(left.path));
	return entries.slice(0, limit).map((entry) => entry.path);
}

function pyList(values) {
	return `[${values.map((value) => JSON.stringify(String(value))).join(", ")}]`;
}

function pyJson(value) {
	return JSON.stringify(JSON.stringify(value));
}

function renderEngineSetup(engine, variable = "_dsh_render_scene") {
	if (!engine) return "";
	if (engine === "cycles") return `${variable}.render.engine = "CYCLES"`;
	if (engine === "workbench") return `${variable}.render.engine = "BLENDER_WORKBENCH"`;
	return [
		"_dsh_engine_set = False",
		`for _dsh_engine_name in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):`,
		"    try:",
		`        ${variable}.render.engine = _dsh_engine_name`,
		"        _dsh_engine_set = True",
		"        break",
		"    except (TypeError, ValueError):",
		"        continue",
		"if not _dsh_engine_set:",
		'    raise RuntimeError("no supported EEVEE render engine is available")',
	].join("\n");
}

const OUTPUT_HELPERS = [
	"def _dsh_render_output(template, frame, extension, multiple):",
	"    import os as _dsh_os, re as _dsh_re",
	"    if template.endswith(('/', _dsh_os.sep)):",
	"        return _dsh_os.path.join(template, f'frame_{frame:04d}.{extension}')",
	"    if '####' in template:",
	"        resolved = template.replace('####', str(frame).zfill(4))",
	"        if not _dsh_os.path.splitext(resolved)[1]:",
	"            resolved += '.' + extension",
	"        return resolved",
	"    if _dsh_re.search(r'%0?\\d*d', template):",
	"        resolved = template % frame",
	"        if not _dsh_os.path.splitext(resolved)[1]:",
	"            resolved += '.' + extension",
	"        return resolved",
	"    root, ext = _dsh_os.path.splitext(template)",
	"    if ext:",
	"        if multiple:",
	"            return f'{root}_{frame:04d}{ext}'",
	"        return template",
	"    return f'{template}{frame:04d}.{extension}'",
].join("\n");

const FORMAT_EXTENSIONS = {
	PNG: "png",
	JPEG: "jpg",
	JPG: "jpg",
	WEBP: "webp",
	TIFF: "tif",
	BMP: "bmp",
	OPEN_EXR: "exr",
	OPEN_EXR_MULTILAYER: "exr",
	TARGA: "tga",
	TARGA_RAW: "tga",
	JPEG2000: "jp2",
	HDR: "hdr",
	CINEON: "cin",
	DPX: "dpx",
};

export function buildRenderPython(normalized, plan) {
	const lines = [
		"import os as _dsh_render_os, json as _dsh_render_json",
		"import bpy as _dsh_render_bpy",
	];
	if (normalized.file) {
		lines.push(`_dsh_render_open = ${JSON.stringify(normalized.file)}`, "_dsh_render_open_result = _dsh_render_bpy.ops.wm.open_mainfile(filepath=_dsh_render_open)", "_dsh_render_scene = _dsh_render_bpy.context.scene");
	} else {
		lines.push("_dsh_render_scene = _dsh_render_bpy.context.scene");
	}
	if (normalized.resolution) {
		lines.push(`_dsh_render_scene.render.resolution_x = ${normalized.resolution[0]}`, `_dsh_render_scene.render.resolution_y = ${normalized.resolution[1]}`, "_dsh_render_scene.render.resolution_percentage = 100");
	}
	const engineSetup = renderEngineSetup(normalized.engine);
	if (engineSetup) lines.push(engineSetup);
	if (normalized.samples !== null) {
		lines.push(
			"if hasattr(_dsh_render_scene, 'cycles'):",
			`    _dsh_render_scene.cycles.samples = ${normalized.samples}`,
			"if hasattr(_dsh_render_scene, 'eevee'):",
			`    if hasattr(_dsh_render_scene.eevee, 'taa_render_samples'): _dsh_render_scene.eevee.taa_render_samples = ${normalized.samples}`,
		);
	}
	if (normalized.format) lines.push(`_dsh_render_scene.render.image_settings.file_format = ${JSON.stringify(normalized.format)}`);
	if (normalized.camera) {
		lines.push(
			`_dsh_render_camera = _dsh_render_bpy.data.objects.get(${JSON.stringify(normalized.camera)})`,
			"if _dsh_render_camera is None or _dsh_render_camera.type != 'CAMERA':",
			`    raise RuntimeError('camera ' + ${pyJson(normalized.camera)} + ' was not found')`,
			"_dsh_render_scene.camera = _dsh_render_camera",
		);
	}
	lines.push(
		OUTPUT_HELPERS,
		"_dsh_render_format = str(_dsh_render_scene.render.image_settings.file_format)",
		`_dsh_render_ext = ${JSON.stringify(FORMAT_EXTENSIONS)}.get(_dsh_render_format, _dsh_render_format.lower())`,
		`_dsh_render_template = ${JSON.stringify(plan.blenderOutput)}`,
	);
	if (normalized.frames) {
		lines.push(
			`_dsh_render_frames = list(range(${normalized.frames.start}, ${normalized.frames.end} + 1))`,
		);
	} else {
		lines.push("_dsh_render_frames = [int(_dsh_render_scene.frame_current)]");
	}
	lines.push(
		"_dsh_render_multiple = len(_dsh_render_frames) > 1",
		"_dsh_render_written = []",
		"for _dsh_render_frame in _dsh_render_frames:",
		"    _dsh_render_scene.frame_set(_dsh_render_frame)",
		"    _dsh_render_path = _dsh_render_output(_dsh_render_template, _dsh_render_frame, _dsh_render_ext, _dsh_render_multiple)",
		"    _dsh_render_os.makedirs(_dsh_render_os.path.dirname(_dsh_render_path), exist_ok=True)",
		"    _dsh_render_scene.render.filepath = _dsh_render_path",
		"    _dsh_render_result = _dsh_render_bpy.ops.render.render(write_still=True)",
		"    if 'FINISHED' not in _dsh_render_result:",
		"        raise RuntimeError('Blender did not finish frame ' + str(_dsh_render_frame))",
		"    if _dsh_render_os.path.isfile(_dsh_render_path):",
		"        _dsh_render_written.append(_dsh_render_path)",
		'    print("RENDERED " + str(_dsh_render_frame) + " " + _dsh_render_path)',
		'print("RENDER_DONE " + _dsh_render_json.dumps({"frames": _dsh_render_frames, "files": _dsh_render_written, "outdir": ' + JSON.stringify(plan.hostOutdir) + '}))',
	);
	return `${lines.join("\n")}\n`;
}

function kernelEnvironment(platform, env, homedir) {
	const wsl = platform === "linux" && Boolean(env?.WSL_DISTRO_NAME || env?.WSL_INTEROP);
	return { os: platform === "darwin" ? "macos" : platform === "win32" ? "windows" : wsl ? "wsl" : "linux", distro: env?.WSL_DISTRO_NAME || "Ubuntu", home: homedir || env?.HOME || "" };
}

export function buildHeadlessWrapper({ normalized, outdir, scriptPath, scriptName, winTmp, jobId = "", platform = process.platform, env = {}, homedir = "" }) {
	const environment = {
		DSH_RUN_ID: normalized.run_id || jobId || "",
		DSH_OUTDIR: outdir,
		DSH_ARGS: JSON.stringify(normalized.args),
		DSH_TIMEOUT_MS: String(normalized.timeout_ms),
		...normalized.env,
	};
	const lines = [
		"import os as _dsh_os, sys as _dsh_sys, json as _dsh_json",
		"_dsh_sys.dont_write_bytecode = True",
		`_dsh_env = _dsh_json.loads(${pyJson(environment)})`,
		"_dsh_os.environ.update({str(_k): str(_v) for _k, _v in _dsh_env.items()})",
	];
	if (normalized.bootstrap) {
		const payload = { runtime_dir: RUNTIME_ROOT, win_tmp: winTmp, env: kernelEnvironment(platform, env, homedir) };
		lines.push(
			`if ${JSON.stringify(RUNTIME_ROOT)} not in _dsh_sys.path:`,
			`    _dsh_sys.path.insert(0, ${JSON.stringify(RUNTIME_ROOT)})`,
			"from dsh_blender_runtime.kernel import boot as _dsh_boot",
			`_dsh_boot.invoke(_dsh_json.loads(${pyJson(payload)}), globals())`,
		);
	}
	if (normalized.engine) {
		lines.push(
			"import bpy as _dsh_bpy",
			"_dsh_headless_scene = _dsh_bpy.context.scene",
			renderEngineSetup(normalized.engine, "_dsh_headless_scene"),
		);
	}
	if (normalized.workdir) lines.push(`_dsh_os.chdir(${JSON.stringify(normalized.workdir)})`);
	if (scriptPath) {
		const argvLine = normalized.args ? `_dsh_sys.argv = [_dsh_script_name] + _dsh_json.loads(${pyJson(normalized.args)})` : "_dsh_sys.argv = [_dsh_script_name]";
		lines.push(
			`_dsh_script_path = ${JSON.stringify(scriptPath)}`,
			`_dsh_script_name = ${JSON.stringify(scriptName || scriptPath)}`,
			"_dsh_script_dir = _dsh_os.path.dirname(_dsh_script_name)",
			"if _dsh_script_dir and _dsh_script_dir not in _dsh_sys.path:",
			"    _dsh_sys.path.insert(0, _dsh_script_dir)",
			argvLine,
			"__file__ = _dsh_script_name",
			"with open(_dsh_script_path, 'rb') as _dsh_source_file:",
			"    _dsh_source = _dsh_source_file.read()",
			"_dsh_code = compile(_dsh_source, _dsh_script_name, 'exec')",
			"exec(_dsh_code, globals())",
		);
	}
	if (normalized.hard_exit) {
		lines.push(
			"_dsh_sys.stdout.flush()",
			"_dsh_sys.stderr.flush()",
			"_dsh_os._exit(0)",
		);
	} else {
		lines.push("_dsh_sys.stdout.flush()", "_dsh_sys.stderr.flush()");
	}
	return `${lines.join("\n")}\n`;
}

export function writePrivateFile(path, content, mode = 0o600) {
	const existing = lstatSync(path, { throwIfNoEntry: false });
	if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) throw new Error(`private output must be a regular non-linked file: ${path}`);
	const flags = fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW | (existing ? fsConstants.O_TRUNC : fsConstants.O_CREAT | fsConstants.O_EXCL);
	const fd = openSync(path, flags, mode);
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile() || opened.nlink !== 1) throw new Error(`private output changed while opening: ${path}`);
		fchmodSync(fd, mode);
		writeFileSync(fd, content, { encoding: "utf8" });
	} finally {
		closeSync(fd);
	}
}

export { ASSET_ROOT, RUNTIME_PACKAGE, RUNTIME_ROOT, FORMAT_EXTENSIONS, kernelEnvironment };
