import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { jobFailure, PROCESS_LOG_CAP, tailText } from "./job-model.mjs";

function errorCode(error) {
	return error && typeof error === "object" && typeof error.code === "string" ? error.code : "";
}

function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

function spawnFailure(code, message, evidence) {
	return jobFailure(code, "spawn", message, code === "spawn_executable_denied" ? "Fix executable permissions, then retry." : "Install Blender or point PIA_BLENDER_EXE at an executable file.", evidence);
}

export class ProcessSupervisor {
	constructor(options = {}) {
		this.logCap = Math.max(1, Math.trunc(options.logCap ?? PROCESS_LOG_CAP));
		this.spawnImpl = typeof options.spawnImpl === "function" ? options.spawnImpl : (command, args, spawnOptions) => spawn(command, args, spawnOptions);
		this.platform = options.platform ?? process.platform;
		this.now = typeof options.now === "function" ? options.now : () => Date.now();
		this.pidFile = options.pidFile ?? null;
		this.disposeTimeoutMs = Math.max(1, Number(options.disposeTimeoutMs) || 5000);
		this.killTreeImpl = typeof options.killTreeImpl === "function" ? options.killTreeImpl : (pid) => this.defaultKillTree(pid);
		this.verifyProcessImpl = typeof options.verifyProcessImpl === "function" ? options.verifyProcessImpl : null;
		this.handles = new Set();
		this.pids = new Map();
		this.closed = false;
	}

	start(spec = {}) {
		if (this.closed) throw new Error("process supervisor is disposed");
		const command = String(spec.command ?? "");
		const args = Array.isArray(spec.args) ? spec.args.map(String) : [];
		if (!command) throw new TypeError("process supervisor requires a command");
		let resolveDone;
		let resolveSpawn;
		const done = new Promise((resolve) => {
			resolveDone = resolve;
		});
		const spawnFailurePromise = new Promise((resolve) => {
			resolveSpawn = resolve;
		});
		const state = {
			spec,
			cap: Math.max(1, Math.trunc(Number(spec.logCap) || this.logCap)),
			child: null,
			stdout: "",
			stderr: "",
			settled: false,
			timedOut: false,
			canceled: false,
			spawnError: null,
			timer: null,
			startedAt: this.now(),
			resolveDone,
			resolveSpawn,
		};
		const handle = {
			pid: null,
			done,
			spawnFailure: spawnFailurePromise,
			cancel: () => this.cancelState(state),
		};
		state.handle = handle;
		let child;
		try {
			child = this.spawnImpl(command, args, {
				detached: this.platform !== "win32",
				windowsHide: true,
				stdio: spec.stdio === "pipe-all" ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
				cwd: spec.cwd,
				env: spec.env,
				shell: false,
			});
		} catch (error) {
			this.finish(state, null, null, error);
			return handle;
		}
		state.child = child;
		handle.pid = Number.isInteger(child?.pid) && child.pid > 0 ? child.pid : null;
		if (handle.pid !== null) this.registerPid(handle.pid, command);
		child?.stdout?.on?.("data", (chunk) => {
			state.stdout = tailText(state.stdout + String(chunk), state.cap);
			try {
				spec.onStdout?.(String(chunk));
			} catch {}
		});
		child?.stderr?.on?.("data", (chunk) => {
			state.stderr = tailText(state.stderr + String(chunk), state.cap);
			try {
				spec.onStderr?.(String(chunk));
			} catch {}
		});
		child?.on?.("error", (error) => {
			state.spawnError = error;
			this.finish(state, null, null, error);
		});
		child?.on?.("close", (code, signal) => {
			this.finish(state, code, signal, state.spawnError);
		});
		const timeoutMs = Number(spec.timeoutMs);
		if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
			state.timer = setTimeout(() => {
				if (state.settled || state.timedOut) return;
				state.timedOut = true;
				void this.terminate(state);
			}, timeoutMs);
			state.timer.unref?.();
		}
		if (child?.unref && spec.unref === true) child.unref();
		this.handles.add(state);
		return handle;
	}

	registerPid(pid, command) {
		this.pids.set(pid, { pid, startedAt: this.now(), command });
		this.writePidFile();
	}

	unregisterPid(pid) {
		if (pid === null || pid === undefined) return;
		if (!this.pids.delete(pid)) return;
		this.writePidFile();
	}

	finish(state, code, signal, error) {
		if (state.settled) return;
		state.settled = true;
		if (state.timer) clearTimeout(state.timer);
		state.timer = null;
		this.handles.delete(state);
		this.unregisterPid(state.handle.pid);
		let failure = null;
		if (state.timedOut) {
			failure = jobFailure("spawn_timeout", "spawn", "The process exceeded its timeout.", "Increase timeout_ms or reduce the workload, then retry.", { timeoutMs: state.spec.timeoutMs, command: state.spec.command });
		} else if (error) {
			const codeName = errorCode(error);
			if (codeName === "EACCES" || codeName === "EPERM") {
				failure = spawnFailure("spawn_executable_denied", `The executable could not be started: ${errorMessage(error)}`, { command: state.spec.command, code: codeName });
			} else {
				failure = spawnFailure("spawn_executable_missing", `The executable could not be started: ${errorMessage(error)}`, { command: state.spec.command, code: codeName || "ENOENT" });
			}
		}
		state.resolveSpawn(failure);
		state.resolveDone({
			code: Number.isInteger(code) ? code : null,
			signal: signal || null,
			timedOut: state.timedOut,
			canceled: state.canceled,
			stdout: state.stdout,
			stderr: state.stderr,
			failure,
			ms: Math.max(0, Math.round(this.now() - state.startedAt)),
		});
	}

	async terminate(state) {
		const pid = state.handle.pid;
		if (!state.settled && pid !== null) {
			try {
				await this.killTreeImpl(pid);
			} catch (error) {
				let killed = false;
				try {
					killed = state.child?.kill?.("SIGKILL") === true;
				} catch {}
				if (!killed) throw error;
			}
		}
	}

	async cancelState(state) {
		if (state.settled) return state.handle.done;
		state.canceled = true;
		if (state.timer) clearTimeout(state.timer);
		state.timer = null;
		await this.terminate(state);
		return state.handle.done;
	}

	defaultKillTree(pid) {
		if (this.platform === "win32") {
			return new Promise((resolve, reject) => {
				execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error) => {
					if (!error || Number(error.code) === 128) return resolve();
					reject(error);
				});
			});
		}
		try {
			process.kill(-pid, "SIGKILL");
			return Promise.resolve();
		} catch (error) {
			if (error?.code !== "ESRCH") return Promise.reject(error);
		}
		try {
			process.kill(pid, "SIGKILL");
			return Promise.resolve();
		} catch (error) {
			return error?.code === "ESRCH" ? Promise.resolve() : Promise.reject(error);
		}
	}

	verifyRecordedProcess(entry) {
		const pid = Number(entry?.pid);
		if (!Number.isInteger(pid) || pid <= 0 || typeof entry.command !== "string" || !entry.command) return Promise.resolve(false);
		if (this.verifyProcessImpl) {
			try {
				return Promise.resolve(Boolean(this.verifyProcessImpl(entry)));
			} catch {
				return Promise.resolve(false);
			}
		}
		const expected = basename(entry.command);
		if (this.platform === "win32") {
			return new Promise((resolve) => {
				execFile("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true }, (error, stdout) => {
					if (error) return resolve(false);
					const match = /^"([^"]+)"/.exec(String(stdout).trim());
					if (!match) return resolve(false);
					const normalize = (name) => name.toLowerCase().replace(/\.exe$/, "");
					resolve(normalize(match[1]) === normalize(expected));
				});
			});
		}
		return new Promise((resolve) => {
			execFile("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8", windowsHide: true }, (error, stdout) => {
				if (error) return resolve(false);
				const observed = String(stdout).trim();
				if (!observed) return resolve(false);
				resolve(observed === entry.command || basename(observed) === expected);
			});
		});
	}

	writePidFile() {
		if (!this.pidFile) return;
		const temporary = `${this.pidFile}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
		try {
			mkdirSync(dirname(this.pidFile), { recursive: true, mode: 0o700 });
			writeFileSync(temporary, `${JSON.stringify({ supervisorId: randomUUID(), pids: [...this.pids.values()] })}\n`, { encoding: "utf8", mode: 0o600 });
			renameSync(temporary, this.pidFile);
		} catch {
			try {
				unlinkSync(temporary);
			} catch {}
		}
	}

	removePidFile() {
		if (!this.pidFile) return;
		try {
			unlinkSync(this.pidFile);
		} catch {}
	}

	async reapOrphans() {
		if (!this.pidFile) return 0;
		let entries = [];
		try {
			const parsed = JSON.parse(readFileSync(this.pidFile, "utf8"));
			entries = Array.isArray(parsed?.pids) ? parsed.pids : [];
		} catch {
			entries = [];
		}
		let reaped = 0;
		for (const entry of entries) {
			const pid = Number(entry?.pid);
			if (!Number.isInteger(pid) || pid <= 0 || this.pids.has(pid)) continue;
			if (!(await this.verifyRecordedProcess(entry))) continue;
			try {
				await this.killTreeImpl(pid);
				reaped += 1;
			} catch {}
		}
		this.pids.clear();
		this.removePidFile();
		return reaped;
	}

	async dispose() {
		if (this.closed) return;
		this.closed = true;
		const live = [...this.handles];
		await Promise.all(
			live.map(async (state) => {
				let timer = null;
				try {
					await Promise.race([
						this.cancelState(state),
						new Promise((resolve) => {
							timer = setTimeout(resolve, this.disposeTimeoutMs);
							timer.unref?.();
						}),
					]);
				} catch {
				} finally {
					if (timer) clearTimeout(timer);
				}
			}),
		);
		this.pids.clear();
		this.removePidFile();
	}
}

export function createProcessSupervisor(options = {}) {
	return new ProcessSupervisor(options);
}
