import { spawn as nodeSpawn } from "node:child_process";
import { DisplayProviderError } from "./errors.mjs";
import { isHelperFile, resolveHiddenDesktopHelper } from "./helper-path.mjs";
import { buildDisplayCapabilities } from "./prerequisites.mjs";

const READY_TIMEOUT_MS = 20000;
const STOP_TIMEOUT_MS = 10000;
const LOG_LINES = 80;
const HELPER_FIX = "provide the reviewed dsh-blender-hidden-desktop.exe via PIA_HIDDEN_DESKTOP_HELPER or under assets/blender/vendor/win-hidden-desktop/ (or assets/blender/native/win-hidden-desktop/out/)";
const BLENDER_FIX = "set PIA_BLENDER_EXE or install Blender 4.2.10 LTS";
const SELF_TEST_FIX = "run the helper manually with --self-test and inspect its error event (code + win32 field)";

function pushTail(lines, line) {
	lines.push(line);
	if (lines.length > LOG_LINES) lines.shift();
}

function parseHelperEvent(line) {
	const text = line.trim();
	if (!text.startsWith("{")) return null;
	try {
		const value = JSON.parse(text);
		if (!value || typeof value !== "object" || Array.isArray(value)) return null;
		return value.event === "ready" || value.event === "error" ? value : null;
	} catch {
		return null;
	}
}

function pidOf(value) {
	const n = Number(value);
	return Number.isInteger(n) && n > 0 ? n : null;
}

function attachLines(child, onLine) {
	const detach = [];
	const bind = (stream, name) => {
		if (!stream) return;
		let buffer = "";
		const onData = (chunk) => {
			buffer += chunk.toString();
			let index = buffer.indexOf("\n");
			while (index >= 0) {
				onLine(buffer.slice(0, index), name);
				buffer = buffer.slice(index + 1);
				index = buffer.indexOf("\n");
			}
		};
		stream.on("data", onData);
		detach.push(() => stream.removeListener("data", onData));
	};
	bind(child.stdout, "stdout");
	bind(child.stderr, "stderr");
	return () => {
		for (const fn of detach) fn();
	};
}

function desktopName(sessionId, counter) {
	const clean = String(sessionId || "session").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 96) || "session";
	return `dsh-vgui-${clean}-${counter}-${process.pid}`;
}

function runnableFile(file) {
	try {
		return isHelperFile(file);
	} catch {
		return false;
	}
}

function hasExited(child) {
	return child.exitCode != null || child.signalCode != null;
}

export class WinHiddenDesktopProvider {
	constructor(options) {
		this.kind = "win-hidden-desktop";
		this.options = options || {};
		this.records = new Map();
		this.counter = 0;
	}

	capabilities() {
		return buildDisplayCapabilities({
			platform: "win32",
			configured: this.options.config?.features?.virtualGui,
			source: this.options.config?.features?.source,
			env: this.options.env,
			providerImplemented: true,
			blenderExe: this.options.blenderExe,
			pkgRoot: this.options.pkgRoot,
			checks: this.options.checks,
			fileExists: this.options.fileExists,
		});
	}

	resolveHelper() {
		const explicit = this.options.helperPath;
		if (explicit === undefined) return resolveHiddenDesktopHelper({ env: this.options.env, pkgRoot: this.options.pkgRoot });
		if (!explicit) return { path: null, source: "option", checked: [], detail: "no helper path configured" };
		if (!isHelperFile(explicit)) return { path: null, source: "option", checked: [explicit], detail: `configured helper path is not a file: ${explicit}` };
		return { path: explicit, source: "option", checked: [explicit], detail: `${explicit} (option)` };
	}

	spawnEnv(request) {
		const env = { ...process.env, ...(this.options.env || {}) };
		env.DSHBB_GATEWAY_PORT = String(this.options.config?.gatewayPort);
		env.DSHBB_SESSION_KIND = "virtual-gui";
		delete env.DSHBB_INSTANCE_ID;
		if (request?.instanceId) env.DSHBB_INSTANCE_ID = String(request.instanceId);
		return env;
	}

	commandSpec(request) {
		const platform = this.options.platform || process.platform;
		if (!this.options.spawnImpl && platform !== "win32") {
			throw new DisplayProviderError(
				"config",
				"unsupported_platform",
				`the Windows hidden-desktop provider can only run on Windows (platform=${platform})`,
				"virtual-gui is Windows-only on this provider; on macOS use user-gui or headless render",
			);
		}
		const helper = this.resolveHelper();
		if (!helper.path) {
			throw new DisplayProviderError("config", "helper_missing", helper.detail, HELPER_FIX, { checked: helper.checked });
		}
		const blender = String(this.options.blenderExe || this.options.config?.blenderExe || "");
		if (!blender || !runnableFile(blender)) {
			throw new DisplayProviderError(
				"config",
				"blender_exe_missing",
				blender ? `blender executable does not exist: ${blender}` : "blender executable not configured",
				BLENDER_FIX,
				{ blenderExe: blender || null, source: this.options.config?.source?.blenderExe ?? null },
			);
		}
		const desktop = desktopName(request?.sessionId, this.counter + 1);
		const args = ["--exe", blender, "--desktop", desktop, "--parent-pid", String(process.pid)];
		if (this.options.workDir) args.push("--cwd", this.options.workDir);
		args.push("--", ...(Array.isArray(request?.blenderArgs) ? request.blenderArgs.map(String) : []));
		return {
			command: helper.path,
			args,
			options: {
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
				env: this.spawnEnv(request),
			},
		};
	}

	onReadyLine(state, line, stream, finish) {
		if (!line) return;
		const text = line.endsWith("\r") ? line.slice(0, -1) : line;
		if (stream === "stdout") pushTail(state.stdout, text);
		else pushTail(state.stderr, text);
		this.options.onOutput?.(text, stream);
		if (state.settled || stream !== "stdout") return;
		const event = parseHelperEvent(text);
		if (!event) return;
		if (event.event === "ready") {
			finish(null, {
				display: String(event.display || ""),
				blenderPid: pidOf(event.blender),
				stdout: state.stdout,
				stderr: state.stderr,
			});
			return;
		}
		finish(new DisplayProviderError(
			String(event.stage || "spawn"),
			String(event.code || "helper_error"),
			String(event.message || "the hidden-desktop helper failed"),
			SELF_TEST_FIX,
			{ win32: event.win32 === undefined ? null : event.win32, stdout: state.stdout.slice(), stderr: state.stderr.slice() },
		));
	}

	waitForReady(child) {
		const timeoutMs = this.options.readyTimeoutMs ?? READY_TIMEOUT_MS;
		return new Promise((resolve, reject) => {
			const state = { stdout: [], stderr: [], settled: false };
			let timer = null;
			let detach = () => {};
			const finish = (failure, info) => {
				if (state.settled) return;
				state.settled = true;
				if (timer) clearTimeout(timer);
				if (failure) {
					detach();
					child.removeListener("exit", onExit);
					child.removeListener("error", onError);
					reject(failure);
					return;
				}
				if (info) resolve(info);
			};
			const onExit = (code, signal) => {
				finish(new DisplayProviderError(
					"spawn",
					"helper_exited",
					`the hidden-desktop helper exited before its ready event (exit ${code ?? signal})`,
					SELF_TEST_FIX,
					{ exitCode: code ?? null, signal: signal ?? null, stdout: state.stdout.slice(), stderr: state.stderr.slice() },
				));
			};
			const onError = (error) => {
				finish(new DisplayProviderError("config", "helper_spawn_failed", `cannot start the hidden-desktop helper: ${error?.message || error}`, HELPER_FIX, {}));
			};
			detach = attachLines(child, (line, stream) => this.onReadyLine(state, line, stream, finish));
			child.once("exit", onExit);
			child.once("error", onError);
			timer = setTimeout(() => {
				finish(new DisplayProviderError(
					"spawn",
					"provider_timeout",
					`the hidden-desktop helper did not report ready within ${timeoutMs}ms`,
					SELF_TEST_FIX,
					{ timeoutMs, stdout: state.stdout.slice(), stderr: state.stderr.slice() },
				));
			}, timeoutMs);
			timer.unref?.();
		});
	}

	async start(request = {}) {
		const spec = this.commandSpec(request);
		const spawn = this.options.spawnImpl || nodeSpawn;
		let child;
		try {
			child = spawn(spec.command, spec.args, spec.options);
			if (!child) throw new Error("spawn returned no child");
		} catch (error) {
			throw error instanceof DisplayProviderError
				? error
				: new DisplayProviderError("spawn", "helper_spawn_failed", `the hidden-desktop helper could not be spawned: ${error?.message || error}`, HELPER_FIX, {});
		}
		let ready;
		try {
			ready = await this.waitForReady(child);
		} catch (error) {
			if (!hasExited(child)) {
				this.terminate(child);
				try {
					await this.killTree(child);
				} catch {}
			}
			throw error;
		}
		const id = `display_${++this.counter}`;
		const handle = { id, display: ready.display, pid: ready.blenderPid, provider: this.kind };
		const record = {
			handle,
			child,
			desktop: ready.display,
			blenderPid: ready.blenderPid,
			stdout: ready.stdout,
			stderr: ready.stderr,
			exitCode: null,
			signalCode: null,
			startedAt: Date.now(),
		};
		this.records.set(id, record);
		child.once("exit", (code, signal) => {
			record.exitCode = code;
			record.signalCode = signal ?? null;
			this.options.onExit?.(handle, code);
		});
		return handle;
	}

	terminate(child) {
		try {
			if (!hasExited(child)) child.kill();
		} catch {}
	}

	waitExit(child, timeoutMs) {
		if (hasExited(child)) return Promise.resolve(true);
		return new Promise((resolve) => {
			let timer = null;
			const done = (value) => {
				if (timer) clearTimeout(timer);
				child.removeListener("exit", onExit);
				resolve(value);
			};
			const onExit = () => done(true);
			child.once("exit", onExit);
			timer = setTimeout(() => done(hasExited(child)), timeoutMs);
			timer.unref?.();
		});
	}

	async killTree(child) {
		const timeoutMs = this.options.treeKillTimeoutMs ?? 5000;
		if (this.options.killTree) {
			let timer = null;
			try {
				await Promise.race([
					Promise.resolve().then(() => this.options.killTree(child)),
					new Promise((resolve) => {
						timer = setTimeout(resolve, timeoutMs);
						timer.unref?.();
					}),
				]);
			} finally {
				if (timer) clearTimeout(timer);
			}
			return;
		}
		const platform = this.options.platform || process.platform;
		if (platform === "win32" && child.pid) {
			await new Promise((resolve) => {
				let settled = false;
				let killer = null;
				let timer = null;
				const done = () => {
					if (settled) return;
					settled = true;
					if (timer) clearTimeout(timer);
					resolve();
				};
				timer = setTimeout(() => {
					try {
						killer?.kill("SIGKILL");
					} catch {}
					done();
				}, timeoutMs);
				timer.unref?.();
				try {
					killer = nodeSpawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
					killer.once("error", done);
					killer.once("close", done);
				} catch {
					done();
				}
			});
			return;
		}
		try {
			child.kill("SIGKILL");
		} catch {}
	}

	async stop(instance) {
		const record = this.records.get(instance?.id);
		if (!record) return;
		const timeoutMs = this.options.stopTimeoutMs ?? STOP_TIMEOUT_MS;
		this.terminate(record.child);
		let gone = await this.waitExit(record.child, timeoutMs);
		if (!gone) {
			await this.killTree(record.child).catch(() => undefined);
			gone = await this.waitExit(record.child, Math.min(1000, timeoutMs));
		}
		if (!gone) {
			throw new DisplayProviderError(
				"session",
				"provider_stop_failed",
				"the hidden-desktop helper is still running after bounded stop",
				"inspect the helper process and stop it before retrying",
				{ provider: this.kind, instanceId: instance.id, pid: record.child.pid ?? null },
			);
		}
		this.records.delete(instance.id);
	}

	async health(instance) {
		const record = this.records.get(instance?.id);
		if (!record) return { ok: false, detail: "display handle is not owned by this Gateway (already stopped)" };
		if (record.exitCode != null) return { ok: false, detail: `hidden-desktop helper exited with code ${record.exitCode}` };
		if (record.signalCode != null) return { ok: false, detail: `hidden-desktop helper exited with signal ${String(record.signalCode)}` };
		return {
			ok: true,
			detail: `helper pid=${String(record.child.pid || "?")} blender pid=${String(record.blenderPid || "?")} desktop=${record.desktop}`,
		};
	}

	output(instance) {
		const record = this.records.get(instance?.id);
		if (!record) return null;
		return {
			stdout: record.stdout.slice(),
			stderr: record.stderr.slice(),
			exitCode: record.exitCode,
			startedAt: record.startedAt,
		};
	}
}
