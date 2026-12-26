import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { detectBlenderExecutable } from "./config.mjs";
import {
	HeadlessParamError,
	RenderOutputError,
	artifactBaseline,
	buildHeadlessWrapper,
	buildRenderPython,
	collectArtifacts,
	normalizeHeadlessRequest,
	normalizeRenderRequest,
	resolveRenderOutput,
	tokenizeCommandArgs,
	writePrivateFile,
} from "./job-args.mjs";
import { MAX_RESULT_JSON, PROCESS_LOG_CAP, jobFailure } from "./job-model.mjs";
import { ProcessSupervisor } from "./process-supervisor.mjs";
import { assertGuardedPath } from "./path-guard.mjs";

export { normalizeHeadlessRequest, tokenizeCommandArgs };

function safeJobId(id) {
	const value = String(id || "job").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120);
	return value || "job";
}

function errorText(error) {
	return error instanceof Error ? error.message : String(error);
}

function configFailure(error) {
	if (error?.code === "path_outside_guard") {
		return jobFailure(error.code, "config", error.message, "Choose an output path inside the configured guard root without symbolic links, then resubmit.", { path: error.path });
	}
	if (error instanceof RenderOutputError) {
		return jobFailure(error.code, "config", error.message, "Correct output/outdir so both name the same directory, then resubmit.", { field: error.field });
	}
	if (error instanceof HeadlessParamError) {
		return jobFailure(error.code || "invalid_params", "config", error.message, `Fix ${error.field || "the parameters"} and resubmit.`, { field: error.field });
	}
	return jobFailure("job_config_invalid", "config", errorText(error), "Correct the job parameters and resubmit.", {});
}

function failedHandle(error) {
	const result = { exitCode: null, signal: null, stdout: "", stderr: String(error.root_cause || error.message || error), ms: 0, error };
	return {
		pid: null,
		tempDir: null,
		done: Promise.resolve(result),
		cancel: async () => result,
	};
}

function lastNonEmptyLine(text, limit = 500) {
	const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const last = lines.length ? lines[lines.length - 1] : "";
	return last.slice(0, limit);
}

function taggedJson(stdout, prefix) {
	const lines = String(stdout || "").split(/\r?\n/);
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = lines[index].trim();
		if (!line.startsWith(prefix)) continue;
		try {
			return { found: true, value: JSON.parse(line.slice(prefix.length).trim()) };
		} catch (error) {
			return { found: false, error: `invalid ${prefix.trim()} JSON: ${errorText(error)}` };
		}
	}
	return { found: false };
}

function writeLogs(jobDir, stdout, stderr) {
	mkdirSync(jobDir, { recursive: true, mode: 0o700 });
	const stdoutFile = join(jobDir, "stdout.log");
	const stderrFile = join(jobDir, "stderr.log");
	writePrivateFile(stdoutFile, String(stdout ?? ""));
	writePrivateFile(stderrFile, String(stderr ?? ""));
	return { stdout: stdoutFile, stderr: stderrFile };
}

function persistParsed(parsed, jobDir, outJson, cwd, guardRoot = null) {
	if (parsed === undefined) return {};
	let serialized;
	try {
		serialized = JSON.stringify(parsed);
	} catch {
		serialized = undefined;
	}
	if (outJson) {
		const target = resolve(cwd, outJson);
		if (guardRoot) assertGuardedPath(guardRoot, target, "out_json");
		mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
		writePrivateFile(target, `${JSON.stringify(parsed, null, 2)}\n`);
		return { resultFile: target };
	}
	if (serialized !== undefined && serialized.length > MAX_RESULT_JSON) {
		mkdirSync(jobDir, { recursive: true, mode: 0o700 });
		const target = join(jobDir, "result.json");
		writePrivateFile(target, `${JSON.stringify(parsed, null, 2)}\n`);
		return { resultFile: target };
	}
	return {};
}

function cleanupStage(directory) {
	if (!directory) return;
	try {
		rmSync(directory, { recursive: true, force: true });
	} catch {}
}

export class HeadlessJobExecutor {
	constructor(options = {}) {
		const stateDir = options.stateDir || options.homeDir;
		if (!stateDir) throw new TypeError("HeadlessJobExecutor requires stateDir");
		this.stateDir = resolve(stateDir);
		this.cwd = options.cwd ? resolve(options.cwd) : process.cwd();
		this.guardRoot = options.guardRoot ? resolve(options.guardRoot) : this.cwd;
		this.env = options.env || process.env;
		this.homedir = options.homedir || this.env.HOME || os.homedir();
		this.platform = options.platform || process.platform;
		this.blenderExe = options.blenderExe || null;
		this.detectBlender = typeof options.detectBlender === "function" ? options.detectBlender : () => detectBlenderExecutable({ env: this.env, platform: this.platform, homedir: this.homedir });
		this.logCap = Number.isFinite(options.logCap) && options.logCap > 0 ? options.logCap : PROCESS_LOG_CAP;
		this.artifactLimit = Number.isFinite(options.artifactLimit) && options.artifactLimit > 0 ? options.artifactLimit : 40;
		this.supervisor = options.supervisor || new ProcessSupervisor({
			logCap: this.logCap,
			platform: this.platform,
			now: options.now,
			pidFile: options.pidFile || join(this.stateDir, "queue", "supervisor-pids.json"),
			spawnImpl: options.spawnImpl,
			killTreeImpl: options.killTreeImpl,
			disposeTimeoutMs: options.disposeTimeoutMs,
		});
	}

	discoverExecutable() {
		if (typeof this.blenderExe === "string" && this.blenderExe.trim() !== "") return this.blenderExe;
		try {
			const detected = this.detectBlender();
			if (typeof detected === "string" && detected.trim()) return detected;
			if (detected && typeof detected.exe === "string" && detected.exe.trim()) return detected.exe;
		} catch {}
		return null;
	}

	async reapOrphans() {
		return typeof this.supervisor.reapOrphans === "function" ? this.supervisor.reapOrphans() : 0;
	}

	async dispose() {
		return typeof this.supervisor.dispose === "function" ? this.supervisor.dispose() : undefined;
	}

	start(job) {
		let normalized;
		try {
			normalized = normalizeHeadlessRequest(job.params || {});
		} catch (error) {
			return failedHandle(configFailure(error));
		}
		const executable = this.discoverExecutable();
		if (!executable) {
			return failedHandle(jobFailure("blender_exe_missing", "spawn", "No installed Blender executable was found for this headless job.", "Install Blender or set PIA_BLENDER_EXE to its executable path, then resubmit.", { path: this.blenderExe || null, source: "auto-discovery" }));
		}
		const id = safeJobId(job.id);
		const jobDir = join(this.stateDir, "jobs", id);
		let outdir;
		let cwd;
		let stage = null;
		try {
			mkdirSync(jobDir, { recursive: true, mode: 0o700 });
			outdir = normalized.outdir ? assertGuardedPath(this.guardRoot, resolve(this.cwd, normalized.outdir), "headless outdir").requested : join(jobDir, "frames");
			if (normalized.out_json) assertGuardedPath(this.guardRoot, resolve(this.cwd, normalized.out_json), "headless out_json");
			try {
				mkdirSync(outdir, { recursive: true });
				if (!statSync(outdir).isDirectory()) throw new Error("not a directory");
			} catch (error) {
				throw new HeadlessParamError(`outdir is not a writable directory: ${errorText(error)}`, "outdir");
			}
			cwd = this.cwd;
			if (normalized.workdir) {
				cwd = assertGuardedPath(this.guardRoot, resolve(this.cwd, normalized.workdir), "headless workdir").requested;
				if (!statSync(cwd).isDirectory()) throw new HeadlessParamError(`workdir is not a directory: ${cwd}`, "workdir");
				normalized.workdir = cwd;
			}
			if (normalized.file) assertGuardedPath(this.guardRoot, resolve(cwd, normalized.file), "headless file");
			let script = null;
			let scriptName = null;
			if (normalized.script_file) {
				const source = assertGuardedPath(this.guardRoot, resolve(cwd, normalized.script_file), "headless script_file").requested;
				try {
					script = readFileSync(source, "utf8");
				} catch (error) {
					return failedHandle(jobFailure("script_file_unreadable", "config", `Cannot read headless script ${source}: ${errorText(error)}`, "Check script_file exists, is readable and is a regular file.", { path: source }));
				}
				scriptName = source;
			} else if (normalized.script !== "") {
				script = normalized.script;
				scriptName = "script.py";
			}
			const baseline = artifactBaseline(outdir, { includeNoise: normalized.include_noise });
			const stagingRoot = join(this.stateDir, "queue", "staging");
			mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
			stage = mkdtempSync(join(stagingRoot, `${id}-`));
			let stagedScript = null;
			if (script !== null) {
				stagedScript = join(stage, "user-script.py");
				writePrivateFile(stagedScript, script);
			}
			const wrapper = buildHeadlessWrapper({
				normalized,
				outdir,
				scriptPath: stagedScript,
				scriptName,
				winTmp: jobDir,
				jobId: String(job.id),
				platform: this.platform,
				env: this.env,
				homedir: this.homedir,
			});
			const wrapperPath = join(stage, "headless.py");
			writePrivateFile(wrapperPath, wrapper);
			const args = ["-b"];
			if (normalized.file && !/\.py$/i.test(normalized.file)) args.push(resolve(cwd, normalized.file));
			if (normalized.factory_startup) args.push("--factory-startup");
			args.push("--python-exit-code", "2", "--python", wrapperPath, "--", outdir, ...normalized.args);
			const spawnEnv = {
				...process.env,
				...this.env,
				DSH_RUN_ID: normalized.run_id || String(job.id),
				DSH_OUTDIR: outdir,
				DSH_ARGS: JSON.stringify(normalized.args),
				DSH_TIMEOUT_MS: String(normalized.timeout_ms),
				...normalized.env,
			};
			const proc = this.supervisor.start({
				command: executable,
				args,
				cwd,
				env: spawnEnv,
				timeoutMs: normalized.timeout_ms,
				logCap: this.logCap,
			});
			const context = { id, normalized, jobDir, outdir, baseline, stage, started: Date.now() };
			const finalized = Promise.resolve(proc.done).then((result) => this.finalize(context, result), (error) => this.finalize(context, { code: null, signal: null, canceled: false, timedOut: false, stdout: "", stderr: errorText(error), failure: { code: "job_execution_failed", stage: "spawn", root_cause: errorText(error), fix: "Inspect the supervisor error and retry." }, ms: 0 }));
			stage = null;
			return {
				pid: Number.isInteger(proc.pid) ? proc.pid : null,
				tempDir: context.stage || join(stagingRoot, `${id}-`),
				done: finalized,
				cancel: async () => {
					await proc.cancel();
					return finalized;
				},
			};
		} catch (error) {
			cleanupStage(stage);
			return failedHandle(configFailure(error));
		}
	}

	finalize(context, raw) {
		const { normalized, jobDir, outdir, baseline, stage } = context;
		const result = raw && typeof raw === "object" ? raw : {};
		const stdout = String(result.stdout ?? "");
		const stderr = String(result.stderr ?? "");
		const artifacts = collectArtifacts(outdir, { baseline, includeNoise: normalized.include_noise, limit: this.artifactLimit });
		const logFiles = writeLogs(jobDir, stdout, stderr);
		const output = {
			exitCode: Number.isInteger(result.code) ? result.code : null,
			signal: result.signal || null,
			stdout,
			stderr,
			ms: Number.isFinite(result.ms) ? result.ms : Math.max(0, Date.now() - context.started),
			artifacts,
			logFiles,
		};
		const tag = taggedJson(stdout, "HEADLESS ");
		if (tag.found) output.parsed = tag.value;
		else if (tag.error) output.parseError = tag.error;
		if (result.canceled === true) output.canceled = true;
		if (result.timedOut === true) output.timedOut = true;
		let failure = null;
		if (result.failure) {
			const code = result.failure.code;
			if (code === "spawn_timeout") {
				failure = jobFailure("job_timeout", "run", `The Blender job exceeded ${normalized.timeout_ms}ms and was terminated.`, "Increase timeout_ms or reduce the workload, then resubmit.", { timeoutMs: normalized.timeout_ms, timedOut: true });
			} else if (code === "spawn_executable_missing" || code === "spawn_executable_denied") {
				failure = jobFailure(code === "spawn_executable_missing" ? "blender_exe_missing" : "blender_exe_denied", "spawn", result.failure.root_cause || "Blender executable could not be started.", code === "spawn_executable_missing" ? "Install Blender or point PIA_BLENDER_EXE at a real executable file, then resubmit." : "Fix executable permissions on the configured Blender binary, then resubmit.", { ...(result.failure.evidence || {}), path: result.failure.evidence?.command || null });
			} else {
				failure = jobFailure(code || "job_spawn_failed", result.failure.stage || "spawn", result.failure.root_cause || "The Blender worker failed to start.", result.failure.fix || "Inspect the worker error and retry.", result.failure.evidence || {});
			}
		} else if (result.canceled !== true && result.timedOut === true) {
			failure = jobFailure("job_timeout", "run", `The Blender job exceeded ${normalized.timeout_ms}ms and was terminated.`, "Increase timeout_ms or reduce the workload, then resubmit.", { timeoutMs: normalized.timeout_ms, timedOut: true });
		} else if (result.canceled !== true && (result.code !== 0 || result.signal)) {
			const traceback = /Traceback \(most recent call last\)|File "/.test(stderr);
			const detail = lastNonEmptyLine(stderr) || lastNonEmptyLine(stdout) || `Blender exited with code ${String(result.code)}`;
			failure = jobFailure(traceback ? "script_error" : "blender_error", "run", detail, traceback ? "Fix the Python error shown in the stderr log, then resubmit." : "Review stdout.log and stderr.log, then correct the scene or script and resubmit.", { exitCode: result.code ?? null, signal: result.signal || null });
		}
		if (failure) output.error = failure;
		if (output.parsed !== undefined && normalized.out_json) {
			try {
				Object.assign(output, persistParsed(output.parsed, jobDir, normalized.out_json, this.cwd, this.guardRoot));
			} catch (error) {
				output.error = jobFailure("out_json_write_failed", "output", `Could not write out_json: ${errorText(error)}`, "Choose a writable out_json path, then resubmit.", { path: normalized.out_json });
			}
		} else if (output.parsed !== undefined) {
			try {
				Object.assign(output, persistParsed(output.parsed, jobDir, null, this.cwd, this.guardRoot));
			} catch {}
		}
		cleanupStage(stage);
		return output;
	}
}

export class RenderJobExecutor {
	constructor(options = {}) {
		this.gateway = options.gateway;
		if (!options.stateDir) throw new TypeError("RenderJobExecutor requires stateDir");
		this.stateDir = resolve(options.stateDir);
		this.cwd = options.cwd ? resolve(options.cwd) : options.gateway?.options?.cwd || process.cwd();
		this.guardRoot = options.guardRoot ? resolve(options.guardRoot) : options.gateway?.config?.guardRoot ? resolve(options.gateway.config.guardRoot) : this.cwd;
		this.artifactLimit = Number.isFinite(options.artifactLimit) && options.artifactLimit > 0 ? options.artifactLimit : 40;
	}

	start(job) {
		let normalized;
		let plan;
		try {
			normalized = normalizeRenderRequest(job.params || {});
			if (normalized.file) normalized = { ...normalized, file: resolve(this.cwd, normalized.file) };
			const id = safeJobId(job.id);
			const jobDir = join(this.stateDir, "jobs", id);
			plan = resolveRenderOutput({
				file: normalized.file,
				output: normalized.output,
				outdir: normalized.outdir,
				fallbackDir: join(jobDir, "frames"),
				cwd: this.cwd,
				guardRoot: this.guardRoot,
			});
			const script = buildRenderPython(normalized, plan);
			const baseline = artifactBaseline(plan.hostOutdir, {});
			const controller = new AbortController();
			let settled = false;
			let canceled = false;
			let resolveDone;
			const done = new Promise((resolvePromise) => {
				resolveDone = resolvePromise;
			});
			const context = { id, jobDir, normalized, plan, baseline, started: Date.now(), controller };
			const finish = (receipt) => {
				if (settled) return done;
				settled = true;
				resolveDone(this.finalizeRender(context, receipt, canceled));
				return done;
			};
			const sessionId = job.params?.sessionId ?? job.params?.session_id ?? undefined;
			let pending;
			try {
				if (!this.gateway || typeof this.gateway.runGuiRender !== "function") throw Object.assign(new Error("Gateway GUI render support is unavailable"), { code: "gui_render_unavailable" });
				pending = Promise.resolve(this.gateway.runGuiRender(job.owner, {
					code: script,
					sessionId: sessionId === undefined || sessionId === null || sessionId === "" ? undefined : String(sessionId),
					timeoutMs: normalized.timeout_ms,
					signal: controller.signal,
				}));
			} catch (error) {
				pending = Promise.reject(error);
			}
			pending.then(
				(receipt) => finish(receipt && typeof receipt === "object" ? receipt : { ok: false, error: "empty GUI render response" }),
				(error) => finish({ ok: false, errorKind: error?.code || "gui_render_failed", error: errorText(error), stage: error?.stage || "gateway" }),
			);
			return {
				pid: null,
				done,
				cancel: async () => {
					if (settled) return done;
					canceled = true;
					controller.abort();
					return finish({ ok: false, canceled: true, errorKind: "job_canceled", stdout: "", stderr: "" });
				},
			};
		} catch (error) {
			return failedHandle(configFailure(error));
		}
	}

	finalizeRender(context, receipt, canceled) {
		const { normalized, plan, baseline, jobDir, started } = context;
		const value = receipt && typeof receipt === "object" ? receipt : {};
		const stdout = String(value.stdout ?? "");
		const reportedStderr = String(value.stderr ?? "");
		const stderr = reportedStderr.trim() ? reportedStderr : String(value.traceback || value.error || value.message || "");
		const logFiles = writeLogs(jobDir, stdout, stderr);
		const artifacts = collectArtifacts(plan.hostOutdir, { baseline, limit: this.artifactLimit });
		const output = {
			exitCode: 0,
			signal: null,
			stdout,
			stderr,
			ms: Math.max(0, Date.now() - started),
			artifacts,
			logFiles,
			outdir: plan.hostOutdir,
		};
		const tag = taggedJson(stdout, "RENDER_DONE ");
		if (tag.found) output.parsed = tag.value;
		if (value.sessionId) output.sessionId = value.sessionId;
		if (value.instanceId) output.instanceId = value.instanceId;
		if (canceled || value.canceled === true || value.errorKind === "job_canceled") {
			output.exitCode = null;
			output.canceled = true;
			cleanupStage(null);
			return output;
		}
		const failed = value.ok === false || Boolean(value.errorKind) || Boolean(value.error);
		if (failed) {
			const reported = typeof value.errorKind === "string" && value.errorKind ? value.errorKind : value.ok === false && typeof value.code === "string" ? value.code : "";
			const code = reported && reported !== "job_canceled" ? (reported === "execution" ? "render_failed" : reported) : "render_failed";
			const detail = lastNonEmptyLine(value.traceback || "") || lastNonEmptyLine(stderr) || lastNonEmptyLine(stdout) || String(value.error || value.message || "GUI render failed");
			const gatewayFailure = ["session_unavailable", "session_in_use", "session_not_found", "scope_required", "scope_forbidden", "py_busy", "addon_not_connected", "gateway_unreachable", "gateway_stopped", "addon_timeout", "gui_render_unavailable"].includes(code);
			output.exitCode = null;
			output.error = jobFailure(code, value.stage || (gatewayFailure ? "gateway" : "render"), detail, value.fix || (gatewayFailure ? "Attach a ready GUI Blender session for this caller (blender_session action=attach) and ensure its Python lease is free, then resubmit." : "Inspect the render logs and parameters, correct the scene or request, then resubmit."), { traceback: value.traceback || null, outdir: plan.hostOutdir });
		}
		if (output.parsed !== undefined) {
			try {
				Object.assign(output, persistParsed(output.parsed, jobDir, null, this.cwd, this.guardRoot));
			} catch {}
		}
		return output;
	}
}

export function createJobExecutor(options = {}) {
	const gateway = options.gateway;
	const stateDir = options.stateDir || gateway?.paths?.stateDir;
	const headless = options.headlessExecutor || new HeadlessJobExecutor({
		stateDir,
		blenderExe: options.blenderExe ?? gateway?.config?.blenderExe ?? null,
		detectBlender: options.detectBlender,
		cwd: options.cwd ?? gateway?.config?.cwd ?? process.cwd(),
		guardRoot: options.guardRoot ?? gateway?.config?.guardRoot ?? options.cwd ?? gateway?.config?.cwd,
		env: options.env ?? gateway?.env ?? process.env,
		homedir: options.homedir ?? gateway?.homedir ?? os.homedir(),
		platform: options.platform ?? gateway?.platform ?? process.platform,
		now: options.now ?? gateway?.clock,
		spawnImpl: options.spawnImpl,
		killTreeImpl: options.killTreeImpl,
		logCap: options.logCap,
		artifactLimit: options.artifactLimit,
		pidFile: options.pidFile || join(stateDir, "queue", "supervisor-pids.json"),
	});
	const render = options.renderExecutor || new RenderJobExecutor({
		gateway,
		stateDir,
		cwd: options.cwd ?? gateway?.config?.cwd ?? process.cwd(),
		guardRoot: options.guardRoot ?? gateway?.config?.guardRoot ?? options.cwd ?? gateway?.config?.cwd,
		artifactLimit: options.artifactLimit,
	});
	return {
		headless,
		render,
		start(job) {
			if (job.kind === "render") return render.start(job);
			if (job.kind === "headless") return headless.start(job);
			return failedHandle(jobFailure("invalid_params", "start", `Unknown job kind ${JSON.stringify(job.kind)}`, "Submit kind=render or kind=headless."));
		},
		async reapOrphans() {
			return typeof headless.reapOrphans === "function" ? headless.reapOrphans() : 0;
		},
		async dispose() {
			await Promise.allSettled([typeof headless.dispose === "function" ? headless.dispose() : undefined, typeof render.dispose === "function" ? render.dispose() : undefined]);
		},
	};
}
