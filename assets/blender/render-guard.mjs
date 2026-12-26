import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_RENDER_STALE_MS = 15 * 60 * 1000;
export const RENDER_GUARD_TIMEOUT_MS = 120000;
const MAX_FLAG_BYTES = 64 * 1024;
const RENDER_WAIT_POLL_MS = 400;

function plain(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bounded(value, limit) {
	return String(value ?? "").slice(0, limit);
}

function regularFlagStat(flagPath, maxBytes = Infinity) {
	try {
		const directory = lstatSync(dirname(flagPath));
		if (directory.isSymbolicLink() || !directory.isDirectory()) return null;
		const stat = lstatSync(flagPath);
		if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return null;
		return stat;
	} catch {
		return null;
	}
}

export function readRenderFlag(flagPath, options = {}) {
	const absent = { present: false, stale: false, ageMs: null, info: null };
	const stat = regularFlagStat(flagPath, MAX_FLAG_BYTES);
	if (!stat) return absent;
	const now = options.now ?? Date.now;
	const staleMs = Number.isFinite(options.staleMs) && options.staleMs > 0 ? options.staleMs : DEFAULT_RENDER_STALE_MS;
	try {
		const info = JSON.parse(readFileSync(flagPath, "utf8"));
		if (!plain(info)) return absent;
		const since = Number(info.since);
		const ageMs = Number.isFinite(since) && since > 0 ? Math.round(now() - since * 1000) : Math.round(now() - stat.mtimeMs);
		return { present: true, stale: ageMs > staleMs, ageMs, info };
	} catch {
		return absent;
	}
}

export function clearRenderFlag(flagPath) {
	if (!regularFlagStat(flagPath)) return false;
	try {
		unlinkSync(flagPath);
		return true;
	} catch {
		return false;
	}
}

export function createRenderGuardRuntime(options = {}) {
	if (typeof options.flagPath !== "string" || options.flagPath.trim() === "") {
		throw new TypeError("render guard runtime requires a flagPath");
	}
	const flagPath = options.flagPath;
	const runtimeFlagPath = typeof options.runtimeFlagPath === "string" && options.runtimeFlagPath ? options.runtimeFlagPath : flagPath;
	const staleMs = Number.isFinite(options.staleMs) && options.staleMs > 0 ? options.staleMs : DEFAULT_RENDER_STALE_MS;
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const readFlag = options.readFlag ?? (() => readRenderFlag(flagPath, { now, staleMs }));
	const clearFlag = options.clearFlag ?? (() => clearRenderFlag(flagPath));
	const callBlender = options.callBlender;

	function unavailable() {
		return {
			ok: false,
			code: "render_guard_unavailable",
			stage: "addon",
			error: "render_guard Blender pipeline is unavailable",
			message: "render_guard Blender pipeline is unavailable",
			retryable: false,
		};
	}

	async function callRemote(modOp, payload, context = {}) {
		if (typeof callBlender !== "function") return unavailable();
		return await callBlender(modOp, payload, { timeoutMs: RENDER_GUARD_TIMEOUT_MS, instanceId: context.instanceId });
	}

	async function op(opName, payload = {}, context = {}) {
		const p = plain(payload) ? payload : {};
		if (opName === "render_state") {
			const g = readFlag();
			const out = {
				ok: true,
				busy: Boolean(g.present && !g.stale),
				stale: Boolean(g.stale),
				ageMs: g.ageMs,
				flag: g.info,
				flagPath,
				staleMs,
				note: 'busy=true ⇒ 主线程命令会被秒拒；用 op="render_wait" 等它，或 op="render_reset" 清陈标记',
			};
			if (p.probe) {
				try {
					out.blender = await callRemote("state", {}, context);
				} catch (error) {
					out.probe_error = bounded(error?.message ?? error, 200);
				}
			}
			return out;
		}
		if (opName === "render_wait") {
			const cap = Math.max(1000, Math.min(600000, Number(p.timeout_ms) || 120000));
			const started = now();
			for (;;) {
				const g = readFlag();
				if (!g.present || g.stale) {
					let staleCleared = false;
					if (g.stale) {
						try {
							staleCleared = Boolean(clearFlag());
						} catch {
							staleCleared = false;
						}
					}
					return {
						ok: true,
						idle: true,
						waitedMs: Math.max(0, now() - started),
						stale_cleared: staleCleared,
						last: g.info,
					};
				}
				const elapsed = now() - started;
				if (elapsed >= cap) {
					return {
						ok: false,
						idle: false,
						timeout: true,
						waitedMs: elapsed,
						flag: g.info,
						hint: '仍在渲染：用 render_wait 等待完成。blender_run(kind="render") 仍走 GUI 主线程，不能绕过此门禁；若任务适合无头，可改用 blender_run(action="submit", kind="headless")。',
					};
				}
				await sleep(RENDER_WAIT_POLL_MS);
			}
		}
		if (opName === "render_reset") {
			const had = readFlag();
			const removed = Boolean(clearFlag());
			let blender;
			try {
				blender = await callRemote("clear", { why: String(p.why || "reset") }, context);
			} catch (error) {
				blender = { ...unavailable(), error: bounded(error?.message ?? error, 160) };
			}
			if (!plain(blender)) blender = unavailable();
			if (blender.ok !== true) {
				const failure =
					typeof blender.code === "string"
						? { ...blender, ok: false, error: bounded(blender.error ?? blender.message ?? "render_guard clear failed", 160) }
						: {
								...unavailable(),
								code: "render_guard_failed",
								stage: "blender",
								error: bounded(blender.error ?? blender.message ?? "render_guard clear failed", 160),
								...blender,
								ok: false,
							};
				return { ...failure, cleared: removed, previous: had.info, blender };
			}
			return {
				ok: true,
				cleared: removed,
				previous: had.info,
				blender,
				note: '只在"标记是陈的/渲染其实已崩"时用；真在渲染时清了会让写命令排队',
			};
		}
		if (opName === "render_guard_install") {
			let installed;
			try {
				installed = await callRemote("install", { force: Boolean(p.force) }, context);
			} catch (error) {
				installed = { ...unavailable(), error: bounded(error?.message ?? error, 160) };
			}
			if (!plain(installed) || installed.ok !== true) {
				const failure = plain(installed) ? installed : unavailable();
				return { ...failure, ok: false, install: failure, flagPath };
			}
			return { ok: true, install: installed, flagPath };
		}
		if (opName === "render_guard_selftest") {
			let result;
			try {
				result = await callRemote("selftest", {}, context);
			} catch (error) {
				return { ...unavailable(), error: bounded(error?.message ?? error, 160) };
			}
			return plain(result) ? result : unavailable();
		}
		return { ok: false, code: "invalid_params", error: `unsupported render guard op: ${opName}` };
	}

	return {
		op,
		flagPath,
		runtimeFlagPath,
		staleMs,
		readFlag,
		clearFlag,
	};
}
