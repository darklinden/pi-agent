import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_EXT_DIR = join(MODULE_DIR, "../../pi-home/pi-blender/blender/runtime/ext");
const DEFAULT_GLTF_RUNNER = join(MODULE_DIR, "ext/gltf-validate-runner.mjs");
const DEFAULT_OPEN3D_RUNNER = join(MODULE_DIR, "python/dsh_blender_runtime/export/open3d_check.py");
export const DEFAULT_EXT_TIMEOUT_MS = 120000;
const MAX_EXT_OUTPUT_BYTES = 8 * 1024 * 1024;

function bounded(value, limit) {
	return String(value ?? "").slice(0, limit);
}

export function toWslPath(winPath) {
	return /^[A-Za-z]:[\\/]/.test(winPath)
		? `/mnt/${winPath[0].toLowerCase()}${winPath.slice(2).replace(/\\/g, "/")}`
		: winPath;
}

export function resolveExtPaths(input = {}) {
	const extDir = resolve(input.extDir ?? DEFAULT_EXT_DIR);
	const gltfRunner = resolve(input.gltfRunner ?? DEFAULT_GLTF_RUNNER);
	const open3dRunner = resolve(input.open3dRunner ?? DEFAULT_OPEN3D_RUNNER);
	return {
		extDir,
		gltfRunner,
		open3dRunner,
		gltfRunnerExists: existsSync(gltfRunner),
		open3dRunnerExists: existsSync(open3dRunner),
	};
}

export function extCandidates(input) {
	const { op, extDir, runner, winPath, wslPath, isWin } = input;
	const nodeBin = input.nodeBin ?? "node";
	if (op === "gltf_validate") {
		if (isWin) {
			return [
				[nodeBin, runner, winPath, extDir],
				["wsl.exe", "-e", "node", toWslPath(runner), wslPath, toWslPath(extDir)],
			];
		}
		return [
			[nodeBin, runner, wslPath, extDir],
			[nodeBin, runner, winPath, extDir],
		];
	}
	if (isWin) {
		return [
			[win32.join(extDir, "venv", "Scripts", "python.exe"), runner, winPath],
			["wsl.exe", "-e", toWslPath(win32.join(extDir, "venv", "bin", "python")), toWslPath(runner), wslPath],
		];
	}
	const venvBin = posix.join(extDir, "venv", "bin", "python");
	return [
		[venvBin, runner, wslPath],
		[venvBin, runner, winPath],
	];
}

function launchCandidate(cp, candidate, timeoutMs, maxOutputBytes) {
	return new Promise((resolveResult) => {
		let child;
		try {
			child = cp.spawn(candidate[0], candidate.slice(1), {
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
				shell: false,
				detached: process.platform !== "win32",
			});
		} catch (error) {
			resolveResult({ status: null, signal: null, error, stdout: "", stderr: "", timedOut: false, overflow: false });
			return;
		}
		let stdout = "";
		let stderr = "";
		let bytes = 0;
		let settled = false;
		let timedOut = false;
		let overflow = false;
		let timer = null;
		let terminating = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			resolveResult({ ...result, timedOut, overflow, stdout, stderr });
		};
		const terminate = (signal) => {
			if (settled || terminating) return;
			terminating = true;
			const pid = child.pid;
			if (process.platform === "win32" && Number.isInteger(pid) && pid > 0) {
				execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, (error) => {
					if (error && Number(error.code) !== 128) {
						try {
							child.kill("SIGKILL");
						} catch {}
					}
					finish({ status: null, signal, error: null });
				});
				return;
			}
			let groupKilled = false;
			if (Number.isInteger(pid) && pid > 0) {
				try {
					process.kill(-pid, "SIGKILL");
					groupKilled = true;
				} catch {}
			}
			if (!groupKilled) {
				try {
					child.kill("SIGKILL");
				} catch {}
			}
			finish({ status: null, signal, error: null });
		};
		const collect = (chunk, target) => {
			if (overflow) return;
			const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			bytes += Buffer.byteLength(chunk);
			if (bytes > maxOutputBytes) {
				overflow = true;
				terminate("SIGKILL");
				return;
			}
			if (target === "stdout") stdout += text;
			else stderr += text;
		};
		child.stdout?.setEncoding?.("utf8");
		child.stderr?.setEncoding?.("utf8");
		child.stdout?.on("data", (chunk) => collect(chunk, "stdout"));
		child.stderr?.on("data", (chunk) => collect(chunk, "stderr"));
		child.on("error", (error) => {
			if (!terminating) finish({ status: null, signal: null, error });
		});
		child.on("close", (status, signal) => {
			if (!terminating) finish({ status, signal, error: null });
		});
		timer = setTimeout(() => {
			timedOut = true;
			terminate("SIGKILL");
		}, timeoutMs);
		timer.unref?.();
	});
}

export async function runExtCandidates(cp, candidates, options = {}) {
	const tried = [];
	let raw = null;
	let used = null;
	let launched = false;
	const timeout = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_EXT_TIMEOUT_MS;
	const maxOutputBytes = Number(options.maxOutputBytes) > 0 ? Number(options.maxOutputBytes) : MAX_EXT_OUTPUT_BYTES;
	for (const candidate of candidates) {
		const label = candidate.slice(0, 2).join(" ");
		const result = await launchCandidate(cp, candidate, timeout, maxOutputBytes);
		const launchedProcess = !result.error && (result.status !== null || Boolean(result.signal) || result.timedOut || result.overflow);
		if (launchedProcess) launched = true;
		const error = result.error
			? bounded(result.error.message ?? result.error, 80)
			: result.timedOut
				? `timed out after ${timeout}ms`
				: result.overflow
					? `output exceeded ${maxOutputBytes} bytes`
					: null;
		tried.push({ cmd: label, status: result.status ?? null, err: error });
		if (result.error || result.timedOut || result.overflow || result.signal !== null || result.status !== 0) continue;
		const output = `${result.stdout}${result.stderr}`;
		const match = output.match(/^(RAW|EXT) (.+)$/m);
		if (match) {
			raw = match[2].trim();
			used = label;
			break;
		}
	}
	return { raw, used, tried, launched };
}

export function extInstallHint(input) {
	const { op, extDir, winPath, isWin, tried } = input;
	const extAbs = resolve(extDir);
	const gltf = op === "gltf_validate";
	const install = gltf
		? `cd "${extAbs}" && npm i gltf-validator`
		: isWin
			? `cd /d "${extAbs}" && py -3 -m venv venv && venv\\Scripts\\pip install open3d`
			: `cd "${extAbs}" && python3 -m venv venv && venv/bin/pip install open3d`;
	return {
		ok: false,
		code: "validator_unavailable",
		installed: false,
		path: winPath,
		tried,
		install,
		hint: `外部校验依赖必须安装在 ${extAbs} 下；上面是带绝对路径的显式安装命令，可在任意 cwd 执行。启动和调用都不会自动下载。`,
	};
}

export function gltfResult(parsed, winPath, run) {
	const issues = parsed?.issues ?? {};
	const rawMessages = Array.isArray(issues.messages) ? issues.messages : [];
	const messages = rawMessages.slice(0, 12).map((item) => ({
		code: item?.code,
		severity: item?.severity,
		pointer: item?.pointer,
		message: bounded(item?.message, 160),
	}));
	const info = parsed?.info
		? {
				version: parsed.info.version,
				generator: parsed.info.generator,
				drawCallCount: parsed.info.drawCallCount,
				totalVertexCount: parsed.info.totalVertexCount,
				totalTriangleCount: parsed.info.totalTriangleCount,
				maxUVs: parsed.info.maxUVs,
			}
		: null;
	return {
		ok: Number(issues.numErrors) === 0 && Boolean(parsed?.issues),
		tool: "gltf-validator",
		validatorVersion: parsed?.validatorVersion,
		path: winPath,
		errors: issues.numErrors,
		warnings: issues.numWarnings,
		infos: issues.numInfos,
		hints: issues.numHints,
		messages,
		used: run.used,
		info,
		note: "规则码（messages[].code）可直接写进 gate spec 的 pass_if；numErrors==0 才算过",
	};
}

export function open3dResult(parsed, run) {
	return Object.assign({ tool: "open3d", used: run.used, tried: run.tried }, parsed ?? {});
}

export function createExtCheckRuntime(options = {}) {
	const paths = resolveExtPaths(options);
	const platform = options.platform ?? process.platform;
	const cp = options.cp ?? { spawn };
	const timeoutMs = options.timeoutMs ?? DEFAULT_EXT_TIMEOUT_MS;
	const nodeBin = options.nodeBin ?? process.execPath;
	async function op(opName, payload = {}) {
		const gltf = opName === "gltf_validate";
		if (!gltf && opName !== "ext_mesh_check" && opName !== "open3d_check") {
			return { ok: false, code: "invalid_params", error: `unsupported external validator op: ${opName}` };
		}
		const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
		const winPath = String(body.path || "");
		const wslPath = toWslPath(winPath);
		const runner = gltf ? paths.gltfRunner : paths.open3dRunner;
		const isWin = platform === "win32";
		const candidates = extCandidates({
			op: gltf ? "gltf_validate" : "open3d_check",
			extDir: paths.extDir,
			runner,
			winPath,
			wslPath,
			isWin,
			nodeBin,
		});
		const run = await runExtCandidates(cp, candidates, { timeoutMs });
		if (run.raw === null) {
			if (run.launched) {
				return {
					ok: false,
					code: "validator_failed",
					tool: gltf ? "gltf-validator" : "open3d",
					path: winPath,
					error: "validator process launched but emitted no RAW/EXT report",
					tried: run.tried,
					hint: "检查 tried 中的退出码、错误与校验器安装完整性；这不是可重装解决的缺依赖结果。",
				};
			}
			return extInstallHint({
				op: gltf ? "gltf_validate" : "open3d",
				extDir: paths.extDir,
				winPath,
				isWin,
				tried: run.tried,
			});
		}
		let parsed;
		try {
			parsed = JSON.parse(run.raw);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("validator output must be a JSON object");
		} catch (error) {
			return {
				ok: false,
				code: "validator_result_invalid",
				tool: gltf ? "gltf-validator" : "open3d",
				path: winPath,
				parse_error: bounded(error?.message ?? error, 120),
				raw: bounded(run.raw, 400),
				used: run.used,
				tried: run.tried,
			};
		}
		if (gltf) {
			if (parsed.issues === undefined && (parsed.ok === false || parsed.error || parsed.stage)) {
				if (parsed.installed === false || parsed.stage === "load") {
					const hint = extInstallHint({
						op: "gltf_validate",
						extDir: paths.extDir,
						winPath,
						isWin,
						tried: run.tried,
					});
					return {
						...hint,
						tool: "gltf-validator",
						error: bounded(parsed.error || "gltf-validator is unavailable", 300),
						used: run.used,
					};
				}
				return {
					ok: false,
					code: parsed.stage === "read" ? "validator_input_invalid" : "validator_failed",
					tool: "gltf-validator",
					path: winPath,
					installed: parsed.installed !== false,
					error: bounded(parsed.error || "glTF validator failed", 300),
					used: run.used,
					tried: run.tried,
				};
			}
			return gltfResult(parsed, winPath, run);
		}
		const result = open3dResult(parsed, run);
		if (result.ok === false && result.installed === false && result.code === undefined) result.code = "validator_unavailable";
		return result;
	}
	return { ...paths, op };
}
