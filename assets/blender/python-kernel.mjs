import { PY_WAIT_MAX_MS } from "./session.mjs";

export { PY_WAIT_MAX_MS };
export const PY_DEFAULT_TIMEOUT_MS = 180000;
export const PY_FRAME_TIMEOUT_MS = 120000;
export const MAX_INLINE_IMAGE_BYTES = 512 * 1024;
export const PY_OUTPUT_LIMITS = Object.freeze({ stdout: 16000, stderr: 8000, traceback: 6000, diagnostic: 600 });

const OK_MARKER = "DSH_ACT_OK ";
const ERR_MARKER = "DSH_ACT_ERR ";
const SECRET_PATTERNS = [
	[/\bsk-[A-Za-z0-9_-]{10,}\b/g, "sk-***"],
	[/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "$1***"],
	[/((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi, "$1***"],
	[/((?:COMFY_API_KEY|HF_TOKEN|DEEPSEEK_API_KEY|ANTHROPIC_API_KEY)\s*[:=]\s*)[^\s,;]+/g, "$1***"],
];

function pyLiteral(value) {
	return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function tail(value, max) {
	const input = value === undefined || value === null ? "" : String(value);
	return input.length > max ? input.slice(-max) : input;
}

export function clampFrameSize(value) {
	const requested = Number(value || 560);
	if (!Number.isFinite(requested)) return 560;
	return Math.max(120, Math.min(1600, requested));
}

export function buildPythonInvocation({ runtimeDir, winTmp, env, key, code = "", file = null, reset = false }) {
	const payload = JSON.stringify({ runtime_dir: String(runtimeDir), win_tmp: String(winTmp), env: env && typeof env === "object" ? env : {} });
	const source = reset ? null : file ? `K.paths.run(${JSON.stringify(String(file))})` : String(code ?? "");
	return [
		"import sys as _pi_sys, json as _pi_json, io as _pi_io, contextlib as _pi_ctx, traceback as _pi_tb",
		`_pi_runtime = ${pyLiteral(String(runtimeDir))}`,
		"if _pi_runtime not in _pi_sys.path:",
		"    _pi_sys.path.insert(0, _pi_runtime)",
		"from dsh_blender_runtime.kernel import boot as _pi_boot",
		`_pi_payload = _pi_json.loads(${pyLiteral(payload)})`,
		`_pi_key = ${pyLiteral(String(key))}`,
		`_pi_reset = ${reset ? "True" : "False"}`,
		`_pi_source = ${source === null ? "None" : pyLiteral(source)}`,
		"_pi_out = _pi_io.StringIO()",
		"_pi_err = _pi_io.StringIO()",
		"def _pi_epoch():",
		"    import bpy as _pi_bpy",
		"    try:",
		"        h = 0",
		"        for _pi_o in _pi_bpy.data.objects:",
		"            for _pi_c in _pi_o.name:",
		"                h = (h * 131 + ord(_pi_c)) & 4294967295",
		"            if _pi_o.type == 'MESH' and getattr(_pi_o, 'data', None) is not None:",
		"                h = (h * 131 + len(_pi_o.data.vertices)) & 4294967295",
		"        return {'objects': len(_pi_bpy.data.objects), 'meshes': len(_pi_bpy.data.meshes), 'materials': len(_pi_bpy.data.materials), 'nameHash': h}",
		"    except Exception as _pi_e:",
		"        return {'error': str(_pi_e)[:60]}",
		"try:",
		"    _pi_existing = _pi_sys.modules.get('dsh_rt_kernel')",
		"    if _pi_reset or _pi_existing is None or getattr(_pi_existing, '_pi_python_kernel_key', None) != _pi_key:",
		"        _pi_sys.modules.pop('dsh_rt_kernel', None)",
		"        _pi_boot_ns = {}",
		"        _pi_boot.invoke(_pi_payload, _pi_boot_ns)",
		"        _pi_K = _pi_boot_ns['K']",
		"        _pi_K.__dict__.update(_pi_boot_ns)",
		"    else:",
		"        _pi_K = _pi_existing",
		"        _pi_boot.invoke(_pi_payload, _pi_K.__dict__)",
		"    setattr(_pi_K, '_pi_python_kernel_key', _pi_key)",
		"    _pi_ns = vars(_pi_K)",
		"    if _pi_source is not None:",
		"        with _pi_ctx.redirect_stdout(_pi_out), _pi_ctx.redirect_stderr(_pi_err):",
		"            exec(compile(_pi_source, '<blender_py>', 'exec'), _pi_ns)",
		"except BaseException as _pi_exc:",
		"    print('DSH_ACT_ERR ' + _pi_json.dumps({'error': '%s: %s' % (type(_pi_exc).__name__, _pi_exc), 'traceback': _pi_tb.format_exc()[-6000:], 'stdout': _pi_out.getvalue()[-16000:], 'stderr': _pi_err.getvalue()[-8000:], 'epoch': _pi_epoch()}, ensure_ascii=False))",
		"else:",
		"    print('DSH_ACT_OK ' + _pi_json.dumps({'stdout': _pi_out.getvalue()[-16000:], 'stderr': _pi_err.getvalue()[-8000:], 'epoch': _pi_epoch()}, ensure_ascii=False))",
	].join("\n");
}

function rawAddonText(out) {
	if (typeof out === "string") return out;
	if (!out || typeof out !== "object") return "";
	if (typeof out.result === "string") return out.result;
	if (out.result && typeof out.result === "object" && typeof out.result.result === "string") return out.result.result;
	return "";
}

export function parseActOutput(out) {
	const raw = rawAddonText(out);
	const markerMissing = () => ({ ok: true, executed: true, stdout: tail(raw, PY_OUTPUT_LIMITS.stdout), stderr: "", error: null, traceback: null, marker_missing: true, sceneEpoch: null, errorKind: null });
	const okAt = raw.lastIndexOf(OK_MARKER);
	const errAt = raw.lastIndexOf(ERR_MARKER);
	const index = Math.max(okAt, errAt);
	if (index < 0) return markerMissing();
	const failed = errAt > okAt;
	const line = raw.slice(index + (failed ? ERR_MARKER.length : OK_MARKER.length)).split(/\r?\n/, 1)[0].trim();
	let payload;
	try {
		payload = JSON.parse(line);
	} catch {
		return markerMissing();
	}
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return markerMissing();
	}
	const stdout = tail(payload.stdout, PY_OUTPUT_LIMITS.stdout);
	const stderr = tail(payload.stderr, PY_OUTPUT_LIMITS.stderr);
	if (failed) {
		return {
			ok: false,
			executed: true,
			stdout,
			stderr,
			error: String(payload.error || "Python execution failed"),
			traceback: tail(payload.traceback, PY_OUTPUT_LIMITS.traceback),
			marker_missing: false,
			sceneEpoch: payload.epoch ?? null,
			errorKind: "execution",
		};
	}
	return { ok: true, executed: true, stdout, stderr, error: null, traceback: null, marker_missing: false, sceneEpoch: payload.epoch ?? null, errorKind: null };
}

function scrubSecretPatterns(input) {
	let value = String(input === undefined || input === null ? "" : input);
	for (const [pattern, replacement] of SECRET_PATTERNS) value = value.replace(pattern, replacement);
	return value;
}

export function scrubSecrets(input) {
	return scrubSecretPatterns(input);
}

export function redactSecrets(input) {
	const value = String(input === undefined || input === null ? "" : input)
		.split(/\r?\n/)
		.filter((line) => !/^\s*(?:Traceback \(most recent call last\)|File "|at .+\(.+:\d+:\d+\))/.test(line))
		.join("\n");
	return scrubSecretPatterns(value).slice(0, PY_OUTPUT_LIMITS.diagnostic);
}

export function text(value) {
	return value === undefined || value === null ? "" : String(value);
}

export function formatActText(receipt) {
	const parts = [`PY ok · ${text(receipt.ms)}ms`];
	if (Number(receipt.mainThreadMs) > 1000) {
		parts.push(`⚠️ 本次占用 Blender 主线程约 ${text(receipt.mainThreadMs)}ms —— 超过 ~1s 的重活改走 blender_run(kind=headless)（不卡 GUI）`);
	}
	if (receipt.stderr && String(receipt.stderr).trim()) parts.push(`stderr: ${redactSecrets(receipt.stderr).slice(0, 1200)}`);
	if (receipt.traceback) parts.push(`--- traceback ---\n${redactSecrets(receipt.traceback).slice(0, 2000)}`);
	if (receipt.stdout) parts.push(`stdout: ${redactSecrets(receipt.stdout).slice(0, 3000)}`);
	return parts;
}

export function sanitizeReceipt(receipt) {
	const sanitized = { ...receipt };
	for (const key of ["stdout", "stderr", "traceback", "error"]) {
		if (typeof sanitized[key] === "string") sanitized[key] = scrubSecretPatterns(sanitized[key]);
	}
	return sanitized;
}
