import { MAX_INLINE_IMAGE_BYTES, clampFrameSize, formatActText, redactSecrets, sanitizeReceipt, text } from "./python-kernel.mjs";

export const PYTHON_TOOL_NAME = "blender_py";
export const PYTHON_TOOL_DESCRIPTION = "Execute Python in the attached live GUI Blender session under the session-wide exclusive Python lock. The kernel namespace persists across calls until reset, release or reconnect; no GUI session or a missing exclusive grant is refused and never falls back to headless Blender. Returns stdout, stderr and traceback receipts, plus a viewport frame by default when see is true.";
export const PYTHON_TOOL_PROMPT_SNIPPET = "Run Python in the attached GUI Blender session with a persistent kernel namespace and optional viewport frame";
export const PYTHON_TOOL_PROMPT_GUIDELINES = [
	"Attach a live GUI session with blender_session before calling blender_py; there is no headless fallback.",
	"Variables, imports and definitions persist in the same session kernel across calls; use gateway reset or a new session lifecycle for a fresh namespace.",
	"Subagents need an exclusive grant for Python; overlapping calls return py_busy and can wait with wait_ms up to 5000.",
	"see defaults to true. Identical consecutive frames at the same max_size are deduplicated unless force is true; oversized frames are saved to disk and only the path is returned.",
];

export const PYTHON_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		code: { type: "string", description: "Python source to execute (provide code or file)" },
		file: { type: "string", description: "Path of a .py file to execute in the kernel namespace (provide code or file)" },
		see: { type: "boolean", description: "Capture one current viewport frame after execution (default true)" },
		max_size: { type: "integer", description: "Longest edge of the see frame in pixels, default 560, clamped to 120-1600" },
		force: { type: "boolean", description: "see: resend an identical frame instead of deduplicating it" },
		wait_ms: { type: "integer", description: "Milliseconds to wait for another Python call to release the session lock (0-5000, default 0)" },
		session_id: { type: "string", description: "Target GUI session id; required when more than one session is visible" },
	},
	additionalProperties: false,
};

const PY_ERROR_NEXT = "看 traceback/stderr 修脚本；脚本可以重跑。需要后台执行时用 blender_run(kind=headless)。";

function toolResult(textValue, details, isError = false) {
	return { content: [{ type: "text", text: textValue }], details, isError };
}

export function frameDedupe(cache, key, hash, force = false, now = Date.now()) {
	const normalizedKey = String(key || "default");
	const digest = String(hash || "");
	const current = cache.get(normalizedKey);
	if (!force && current && digest && current.hash === digest) {
		current.repeats += 1;
		return { duplicate: true, repeats: current.repeats, firstAt: current.firstAt };
	}
	const firstAt = now;
	cache.set(normalizedKey, { hash: digest, firstAt, repeats: 0 });
	if (cache.size > 32) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined && oldest !== normalizedKey) cache.delete(oldest);
	}
	return { duplicate: false, repeats: 0, firstAt };
}

export function dedupeNote(repeats) {
	return ` · **与上一张完全相同**（第 ${String(repeats + 1)} 次）⇒ 未重复附图；要重发传 force:true`;
}

export function formatPyFailure(body) {
	const code = text(body?.code) || text(body?.error) || "unknown";
	const message = text(body?.message) || text(body?.root_cause) || code;
	const lines = [`PY failed · ${code} · ${message}`];
	if (body?.fix) lines.push(`fix: ${text(body.fix)}`);
	return lines.join("\n");
}

function executionFailure(result, fallback = "unknown") {
	const message = redactSecrets(`PY 执行失败 · ${text(result?.error || result?.message || fallback)}`).slice(0, 500);
	const safe = result && typeof result === "object" ? sanitizeReceipt(result) : { ok: false, code: "py_error" };
	return toolResult(`${message}\ncode: py_error\nnext_action: ${PY_ERROR_NEXT}`, safe, true);
}

async function appendSee(gateway, args, result, output, frameCache, maxInlineImageBytes) {
	if (!result.sessionId || !result.instanceId) return { images: [], frame: null };
	const size = clampFrameSize(args.max_size);
	let frame;
	try {
		frame = await gateway.captureFrame({ size, instanceId: result.instanceId });
	} catch (error) {
		output.text += `\n⚠ frame unavailable: ${redactSecrets(error?.message || error)}`;
		return { images: [], frame: null };
	}
	const details = { path: frame.path, hash: frame.hash, bytes: frame.png.byteLength, requestedSize: size, inline: false, duplicate: false, repeats: 0 };
	output.text += `\nSEE ${String(size)}px · ${String(frame.ms)}ms · hash ${frame.hash}`;
	if (frame.png.byteLength > maxInlineImageBytes) {
		output.text += `\n⚠ frame saved to disk only: inline budget of ${String(maxInlineImageBytes)} bytes exceeded by ${String(frame.png.byteLength)} bytes · path: ${frame.path}`;
		return { images: [], frame: details };
	}
	const namespace = result.kernelKey || `${result.sessionId}:${result.instanceId}`;
	const dedupe = frameDedupe(frameCache, `${namespace}:py-see:${String(size)}`, frame.hash, args.force === true);
	details.duplicate = dedupe.duplicate;
	details.repeats = dedupe.repeats;
	if (dedupe.duplicate) {
		output.text += dedupeNote(dedupe.repeats);
		return { images: [], frame: details };
	}
	details.inline = true;
	return { images: [{ type: "image", data: frame.png.toString("base64"), mimeType: "image/png" }], frame: details };
}

export function createBlenderPythonTool(deps = {}) {
	const ensureHost = deps.ensureHost;
	const callerFor = deps.callerFor;
	const frameCache = new Map();
	const maxInlineImageBytes = Number.isFinite(Number(deps.maxInlineImageBytes)) && Number(deps.maxInlineImageBytes) > 0 ? Number(deps.maxInlineImageBytes) : MAX_INLINE_IMAGE_BYTES;
	return {
		name: PYTHON_TOOL_NAME,
		label: "Blender Python",
		description: PYTHON_TOOL_DESCRIPTION,
		promptSnippet: PYTHON_TOOL_PROMPT_SNIPPET,
		promptGuidelines: PYTHON_TOOL_PROMPT_GUIDELINES,
		parameters: PYTHON_TOOL_PARAMETERS,
		async execute(_toolCallId, rawArgs, _signal, _onUpdate, ctx) {
			const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
			const code = args.code === undefined || args.code === null ? "" : String(args.code);
			const file = args.file === undefined || args.file === null || args.file === false || args.file === "" ? null : String(args.file);
			if (!code && !file) return toolResult("PY failed · invalid_params · code or file is required\nfix: pass Python source in code or a .py file path in file", { ok: false, code: "invalid_params" }, true);
			let gateway;
			try {
				gateway = await ensureHost(ctx);
			} catch (error) {
				return toolResult(`PY failed · gateway_unreachable · ${redactSecrets(error?.message || error)}`, { ok: false, code: "gateway_unreachable" }, true);
			}
			const caller = callerFor(ctx, gateway);
			if (!caller) return toolResult("PY failed · caller_identity_required · no caller identity is available for this tool call", { ok: false, code: "caller_identity_required" }, true);
			const payload = { code, file, py: true, waitMs: Number(args.wait_ms) || 0 };
			if (args.session_id !== undefined && args.session_id !== null && String(args.session_id).trim()) payload.sessionId = String(args.session_id).trim();
			let result;
			try {
				result = await gateway.actAction(caller, payload);
			} catch (error) {
				return toolResult(`PY failed · gateway_unreachable · ${redactSecrets(error?.message || error)}`, { ok: false, code: "gateway_unreachable" }, true);
			}
			if (!result || typeof result !== "object") return executionFailure(null, "empty gateway response");
			if (result.ok === false) {
				if (result.code) return toolResult(formatPyFailure(result), result, true);
				return executionFailure(result);
			}
			const output = { text: formatActText(result).join("\n") };
			const details = { ...sanitizeReceipt(result), frame: null };
			let images = [];
			if (args.see !== false) {
				const seen = await appendSee(gateway, args, result, output, frameCache, maxInlineImageBytes);
				images = seen.images;
				details.frame = seen.frame;
			}
			return { content: [{ type: "text", text: output.text }, ...images], details, isError: false };
		},
	};
}
