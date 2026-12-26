import fs from "node:fs";
import { spawn as nodeSpawn } from "node:child_process";
import { DisplayProviderError } from "./errors.mjs";
import { resolveVirtualGuiFeature } from "./feature.mjs";
import { buildDisplayCapabilities, canReadLinuxGpu, onPath } from "./prerequisites.mjs";

const READY_TIMEOUT_MS = 15000;
const READY_GRACE_MS = 750;
const STOP_TIMEOUT_MS = 10000;
const LOG_LINES = 80;
const RESERVED_DISPLAYS = new Set();
const XVFB_FIX = "Ubuntu/Debian: sudo apt-get install -y xvfb; Fedora: sudo dnf install -y xorg-x11-server-Xvfb; or run /blender doctor --fix on a supported release";
const BLENDER_FIX = "set PIA_BLENDER_EXE or install Blender 4.2.10 LTS";

function pushTail(lines, line) {
	lines.push(line);
	if (lines.length > LOG_LINES) lines.shift();
}

function attachLines(child, onLine) {
	const bind = (stream, name) => {
		if (!stream) return;
		let buffer = "";
		stream.on("data", (chunk) => {
			buffer += chunk.toString();
			let index = buffer.indexOf("\n");
			while (index >= 0) {
				onLine(buffer.slice(0, index), name);
				buffer = buffer.slice(index + 1);
				index = buffer.indexOf("\n");
			}
		});
	};
	bind(child.stdout, "stdout");
	bind(child.stderr, "stderr");
}

function displayPath(number, dir = "/tmp/.X11-unix") {
	return `${dir}/X${number}`;
}

function lockPath(number, dir = "/tmp") {
	return `${dir}/.X${number}-lock`;
}

function exited(child) {
	return child.exitCode != null || child.signalCode != null;
}

function signalTree(child, signal, custom) {
	if (custom) {
		try {
			custom(child, signal);
		} catch {}
		return;
	}
	const pid = child.pid;
	try {
		if (pid) process.kill(-pid, signal);
		else child.kill(signal);
	} catch {
		try {
			child.kill(signal);
		} catch {}
	}
}

function waitExit(child, timeoutMs) {
	if (exited(child)) return Promise.resolve(true);
	return new Promise((resolve) => {
		let timer = null;
		const done = (value) => {
			if (timer) clearTimeout(timer);
			child.removeListener("exit", onExit);
			resolve(value);
		};
		const onExit = () => done(true);
		child.once("exit", onExit);
		timer = setTimeout(() => done(exited(child)), timeoutMs);
	});
}

export class LinuxXvfbVirtualGlProvider {
	constructor(options) {
		this.kind = "linux-xvfb-virtualgl";
		this.options = options || {};
		this.records = new Map();
		this.usedDisplays = new Set();
		this.counter = 0;
	}

	env() {
		return { ...process.env, ...(this.options.env || {}) };
	}

	exists(file) {
		return (this.options.fileExists || fs.existsSync)(file);
	}

	capabilities() {
		return buildDisplayCapabilities({
			platform: "linux",
			configured: this.options.feature === undefined ? this.options.config?.features?.virtualGui : this.options.feature,
			source: this.options.featureSource === undefined ? this.options.config?.features?.source : this.options.featureSource,
			env: this.options.env,
			checks: this.options.checks,
			blenderExe: this.options.blenderExe,
			fileExists: this.options.fileExists,
			gpuReadable: this.options.gpuReadable,
			providerImplemented: true,
		});
	}

	assertPlatform() {
		const platform = this.options.platform || process.platform;
		if (!this.options.spawnImpl && platform !== "linux") {
			throw new DisplayProviderError(
				"config",
				"unsupported_platform",
				`the Linux Xvfb provider can only run on Linux (platform=${platform})`,
				"virtual-gui on Windows uses the hidden-desktop provider; on macOS use user-gui or headless render",
			);
		}
	}

	assertFeatureEnabled() {
		const feature = resolveVirtualGuiFeature({
			platform: "linux",
			configured: this.options.feature === undefined ? this.options.config?.features?.virtualGui : this.options.feature,
			source: this.options.featureSource === undefined ? this.options.config?.features?.source : this.options.featureSource,
			v0Released: true,
		});
		if (feature.value !== "on") {
			throw new DisplayProviderError(
				"config",
				"feature_disabled",
				`Linux virtual-gui is preview-only and disabled (features.virtualGui=${feature.value})`,
				"set features.virtualGui=on in dsh-blender.config.json (or PIA_BLENDER_VIRTUAL_GUI=on) to opt into the preview",
				{ feature: feature.value, feature_source: feature.source },
			);
		}
	}

	resolvePrograms(env) {
		const xvfb = this.options.xvfbPath === undefined ? onPath("Xvfb", env, "linux") : this.options.xvfbPath;
		if (!xvfb) {
			throw new DisplayProviderError("config", "xvfb_missing", "Xvfb is not on PATH", XVFB_FIX, { path: String(env.PATH || "") });
		}
		const blender = String(this.options.blenderExe || this.options.config?.blenderExe || "");
		if (!blender || !this.exists(blender)) {
			throw new DisplayProviderError(
				"config",
				"blender_exe_missing",
				blender ? `blender executable does not exist: ${blender}` : "blender executable not configured",
				BLENDER_FIX,
				{ blenderExe: blender || null, source: this.options.config?.source?.blenderExe ?? null },
			);
		}
		const vglrun = this.options.vglrunPath === undefined ? onPath("vglrun", env, "linux") : this.options.vglrunPath;
		const gpuOk = (this.options.gpuReadable || (() => canReadLinuxGpu().ok))();
		return { xvfb, blender, vglrun: vglrun || null, hardwareGl: Boolean(vglrun) && gpuOk };
	}

	buildSpawnEnv(env, display, instanceId) {
		const spawnEnv = {
			...env,
			DISPLAY: display,
			XDG_SESSION_TYPE: "x11",
			GDK_BACKEND: "x11",
			DSHBB_GATEWAY_PORT: String(this.options.config?.gatewayPort),
			DSHBB_SESSION_KIND: "virtual-gui",
		};
		delete spawnEnv.WAYLAND_DISPLAY;
		delete spawnEnv.DSHBB_INSTANCE_ID;
		if (instanceId) spawnEnv.DSHBB_INSTANCE_ID = String(instanceId);
		return spawnEnv;
	}

	buildSpawnOptions(spawnEnv) {
		return {
			stdio: ["ignore", "pipe", "pipe"],
			env: spawnEnv,
			detached: true,
			...(this.options.workDir ? { cwd: this.options.workDir } : {}),
		};
	}

	pickDisplay() {
		let number = this.options.displayBase || 90;
		while (RESERVED_DISPLAYS.has(number) || this.usedDisplays.has(number) || this.exists(this.lockFile(number)) || this.exists(this.socketFile(number))) number += 1;
		RESERVED_DISPLAYS.add(number);
		this.usedDisplays.add(number);
		return number;
	}

	socketFile(number) {
		return displayPath(number, this.options.socketDir);
	}

	lockFile(number) {
		return lockPath(number, this.options.lockDir);
	}

	releaseDisplay(number) {
		this.usedDisplays.delete(number);
		RESERVED_DISPLAYS.delete(number);
	}

	displayReady(display, xvfb) {
		if (this.options.displayReady) return this.options.displayReady(display, xvfb);
		const number = Number(display.slice(1));
		const socket = this.socketFile(number);
		const timeoutMs = this.options.readyTimeoutMs || READY_TIMEOUT_MS;
		return new Promise((resolve, reject) => {
			const deadline = Date.now() + timeoutMs;
			let timer = null;
			let settled = false;
			const finish = (error, ok = false) => {
				if (settled) return;
				settled = true;
				if (timer) clearInterval(timer);
				xvfb.removeListener("error", onError);
				if (error) reject(error);
				else resolve(ok);
			};
			const onError = (error) => {
				finish(new DisplayProviderError("spawn", "provider_spawn_failed", `cannot start Xvfb: ${error?.message || error}`, XVFB_FIX, { display, code: error?.code ?? null }));
			};
			xvfb.once("error", onError);
			timer = setInterval(() => {
				if (this.exists(socket)) {
					finish(null, true);
					return;
				}
				if (exited(xvfb)) {
					finish(new DisplayProviderError("spawn", "xvfb_exited", `Xvfb exited before ${display} became ready (exit ${xvfb.exitCode ?? xvfb.signalCode})`, XVFB_FIX, { display, exitCode: xvfb.exitCode ?? null, signal: xvfb.signalCode ?? null }));
					return;
				}
				if (Date.now() >= deadline) {
					finish(new DisplayProviderError("spawn", "provider_timeout", `Xvfb did not create ${display} within ${timeoutMs}ms`, XVFB_FIX, { display, timeoutMs }));
				}
			}, 25);
			timer.unref?.();
		});
	}

	grace(blender, stdout, stderr, display) {
		const delay = this.options.readyGraceMs === undefined ? READY_GRACE_MS : this.options.readyGraceMs;
		return new Promise((resolve, reject) => {
			let settled = false;
			let timer = null;
			const cleanup = () => {
				if (timer) clearTimeout(timer);
				blender.removeListener("exit", onExit);
				blender.removeListener("error", onError);
			};
			const finish = (error) => {
				if (settled) return;
				settled = true;
				cleanup();
				if (error) reject(error);
				else resolve();
			};
			const onError = (error) => {
				finish(new DisplayProviderError(
					"spawn",
					"provider_spawn_failed",
					`cannot start Blender: ${error?.message || error}`,
					"check blenderExe, its execute permission and architecture, and the vglrun executable",
					{ display, code: error?.code ?? null },
				));
			};
			const onExit = (code, signal) => {
				finish(new DisplayProviderError(
					"spawn",
					"blender_exited",
					`Blender exited before the display became usable (exit ${code ?? signal})`,
					"inspect the provider output; a missing X connection or add-on error is the usual cause",
					{ display, exitCode: code ?? null, signal: signal ?? null, stdout: stdout.slice(), stderr: stderr.slice() },
				));
			};
			blender.once("error", onError);
			blender.once("exit", onExit);
			timer = setTimeout(() => {
				if (exited(blender)) onExit(blender.exitCode, blender.signalCode);
				else finish(null);
			}, delay);
			timer.unref?.();
		});
	}

	cleanupWaitMs() {
		const configured = Number(this.options.cleanupTimeoutMs ?? 250);
		return Number.isFinite(configured) ? Math.max(0, configured) : 250;
	}

	async terminateChild(child, timeoutMs) {
		if (!child || child.pid == null) return true;
		if (!exited(child)) signalTree(child, "SIGKILL", this.options.signalGroup);
		if (exited(child)) return true;
		return waitExit(child, timeoutMs);
	}

	async abortXvfb(number, xvfb) {
		if (!xvfb || xvfb.pid == null) {
			this.releaseDisplay(number);
			return { ok: true, removed: [], detail: "Xvfb never acquired a pid" };
		}
		const timeoutMs = this.cleanupWaitMs();
		const gone = await this.terminateChild(xvfb, timeoutMs);
		if (!gone) return { ok: false, removed: [], detail: `Xvfb pid ${xvfb.pid} did not exit after SIGKILL within ${timeoutMs}ms` };
		const cleanup = this.cleanupDisplay(number, xvfb);
		if (cleanup.ok) this.releaseDisplay(number);
		return cleanup;
	}

	commandSpec(request) {
		this.assertPlatform();
		this.assertFeatureEnabled();
		const env = this.env();
		const programs = this.resolvePrograms(env);
		const number = this.pickDisplay();
		const display = `:${number}`;
		const spawnEnv = this.buildSpawnEnv(env, display, request?.instanceId);
		const options = this.buildSpawnOptions(spawnEnv);
		const width = this.options.width || 1280;
		const height = this.options.height || 720;
		const extra = Array.isArray(request?.blenderArgs) ? request.blenderArgs.map(String) : [];
		const hardwareGl = programs.hardwareGl && programs.vglrun !== null;
		const blenderArgs = hardwareGl && programs.vglrun ? ["-d", "egl", programs.blender, ...extra] : extra;
		return {
			display,
			xvfb: {
				command: programs.xvfb,
				args: [display, "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp", "-ac"],
				options,
			},
			blender: {
				command: hardwareGl && programs.vglrun ? programs.vglrun : programs.blender,
				args: blenderArgs,
				options,
			},
			hardwareGl,
			glTransport: hardwareGl ? "vglrun -d egl" : "xvfb software GL (preview-only)",
		};
	}

	async start(request = {}) {
		const spec = this.commandSpec(request);
		const spawn = this.options.spawnImpl || nodeSpawn;
		const number = Number(spec.display.slice(1));
		const stdout = [];
		const stderr = [];
		let record = null;
		let xvfbError = null;
		let blenderError = null;
		let xvfb;
		try {
			xvfb = spawn(spec.xvfb.command, spec.xvfb.args, spec.xvfb.options);
		} catch (error) {
			this.releaseDisplay(number);
			throw error instanceof DisplayProviderError
				? error
				: new DisplayProviderError("spawn", "provider_spawn_failed", `the display provider could not spawn ${spec.xvfb.command}: ${error?.message || error}`, "install xvfb and Blender, or check xvfbPath and blenderExe", { command: spec.xvfb.command });
		}
		if (!xvfb) {
			this.releaseDisplay(number);
			throw new DisplayProviderError("spawn", "provider_spawn_failed", `the display provider could not spawn ${spec.xvfb.command}`, "install xvfb and Blender, or check xvfbPath and blenderExe", { command: spec.xvfb.command });
		}
		xvfb.on("error", (error) => {
			xvfbError ??= error;
			if (record) record.xvfbError ??= error;
		});
		attachLines(xvfb, (line, stream) => {
			if (line) pushTail(stream === "stdout" ? stdout : stderr, `[xvfb] ${line}`);
			this.options.onOutput?.(line, stream);
		});
		try {
			await this.displayReady(spec.display, xvfb);
		} catch (error) {
			const cleanup = await this.abortXvfb(number, xvfb);
			if (error && typeof error === "object") error.evidence = { ...(error.evidence || {}), cleanup };
			throw error;
		}
		if (xvfbError) {
			const cleanup = await this.abortXvfb(number, xvfb);
			throw new DisplayProviderError("spawn", "provider_spawn_failed", `cannot start Xvfb: ${xvfbError?.message || xvfbError}`, XVFB_FIX, { display: spec.display, code: xvfbError?.code ?? null, cleanup });
		}
		let blender;
		try {
			blender = spawn(spec.blender.command, spec.blender.args, spec.blender.options);
			if (!blender) throw new Error("spawn returned no child");
		} catch (error) {
			const cleanup = await this.abortXvfb(number, xvfb);
			const failure = error instanceof DisplayProviderError
				? error
				: new DisplayProviderError("spawn", "provider_spawn_failed", `the display provider could not spawn ${spec.blender.command}: ${error?.message || error}`, "check blenderExe and the display prerequisites", { command: spec.blender.command });
			failure.evidence = { ...(failure.evidence || {}), cleanup };
			throw failure;
		}
		blender.on("error", (error) => {
			blenderError ??= error;
			if (record) record.error ??= error;
		});
		attachLines(blender, (line, stream) => {
			if (line) pushTail(stream === "stdout" ? stdout : stderr, line);
			this.options.onOutput?.(line, stream);
		});
		try {
			await this.grace(blender, stdout, stderr, spec.display);
			if (xvfbError) {
				throw new DisplayProviderError("spawn", "provider_spawn_failed", `cannot run Xvfb: ${xvfbError?.message || xvfbError}`, XVFB_FIX, { display: spec.display, code: xvfbError?.code ?? null });
			}
			if (blenderError) {
				throw new DisplayProviderError("spawn", "provider_spawn_failed", `cannot start Blender: ${blenderError?.message || blenderError}`, "check blenderExe, its execute permission and architecture, and the vglrun executable", { display: spec.display, code: blenderError?.code ?? null });
			}
		} catch (error) {
			const timeoutMs = this.cleanupWaitMs();
			const blenderStopped = await this.terminateChild(blender, timeoutMs);
			const xvfbCleanup = await this.abortXvfb(number, xvfb);
			const cleanup = blenderStopped
				? xvfbCleanup
				: { ...xvfbCleanup, ok: false, detail: `Blender pid ${String(blender?.pid ?? "unknown")} did not exit after SIGKILL within ${timeoutMs}ms; ${String(xvfbCleanup.detail || "")}` };
			if (error && typeof error === "object") error.evidence = { ...(error.evidence || {}), cleanup };
			throw error;
		}
		const id = `display_${++this.counter}`;
		const handle = { id, display: spec.display, pid: blender.pid || null, provider: this.kind };
		record = {
			handle,
			xvfb,
			blender,
			number,
			hardwareGl: spec.hardwareGl,
			glTransport: spec.glTransport,
			stdout,
			stderr,
			exitCode: null,
			signalCode: null,
			xvfbError: null,
			error: null,
			startedAt: Date.now(),
		};
		this.records.set(id, record);
		blender.once("exit", (code, signal) => {
			record.exitCode = code;
			record.signalCode = signal ?? null;
			this.options.onExit?.(handle, code);
		});
		return handle;
	}

	cleanupDisplay(number, xvfb) {
		const ownerPid = xvfb?.pid;
		const fail = (detail) => ({ ok: false, removed: [], detail });
		if (!Number.isInteger(ownerPid) || ownerPid <= 0) return fail("cannot verify the Xvfb lock owner without an owned Xvfb pid");
		if (!exited(xvfb)) return fail(`Xvfb pid ${ownerPid} has not exited`);
		const lock = this.lockFile(number);
		const socket = this.socketFile(number);
		let lockText = null;
		let readError = null;
		try {
			lockText = fs.readFileSync(lock, "utf8").trim();
		} catch (error) {
			if (error?.code !== "ENOENT") readError = error;
		}
		const socketExists = fs.existsSync(socket);
		if (readError) return fail(`cannot read Xvfb lock ${lock}: ${String(readError?.message || readError)}`);
		if (lockText === null) {
			if (socketExists) return fail(`display socket ${socket} exists without an Xvfb lock for owned pid ${ownerPid}`);
			return { ok: true, removed: [] };
		}
		if (!/^[0-9]+$/.test(lockText)) return fail(`Xvfb lock ${lock} has no valid owner pid`);
		const lockPid = Number(lockText);
		if (!Number.isSafeInteger(lockPid) || lockPid <= 0) return fail(`Xvfb lock ${lock} has no valid owner pid`);
		if (lockPid !== ownerPid) return fail(`Xvfb lock ${lock} is owned by pid ${lockPid}, not owned pid ${ownerPid}`);
		const removed = [];
		for (const file of [socket, lock]) {
			try {
				if (fs.existsSync(file)) {
					fs.unlinkSync(file);
					removed.push(file);
				}
			} catch (error) {
				return { ok: false, removed, detail: `cannot remove owned Xvfb file ${file}: ${String(error?.message || error)}` };
			}
		}
		return { ok: true, removed };
	}

	async stop(instance) {
		const record = this.records.get(instance?.id);
		if (!record) return;
		const timeoutMs = this.options.stopTimeoutMs || STOP_TIMEOUT_MS;
		signalTree(record.blender, "SIGTERM", this.options.signalGroup);
		signalTree(record.xvfb, "SIGTERM", this.options.signalGroup);
		const [blenderExit, xvfbExit] = await Promise.all([waitExit(record.blender, timeoutMs), waitExit(record.xvfb, timeoutMs)]);
		if (!blenderExit) signalTree(record.blender, "SIGKILL", this.options.signalGroup);
		if (!xvfbExit) signalTree(record.xvfb, "SIGKILL", this.options.signalGroup);
		const finalWaitMs = Math.min(1000, timeoutMs);
		const [blenderGone, xvfbGone] = await Promise.all([waitExit(record.blender, finalWaitMs), waitExit(record.xvfb, finalWaitMs)]);
		if (!blenderGone || !xvfbGone) {
			throw new DisplayProviderError(
				"session",
				"provider_stop_failed",
				`a display child is still running after bounded stop: blender=${String(blenderGone)} xvfb=${String(xvfbGone)}`,
				"inspect the Xvfb/Blender process tree and stop it before retrying",
				{ provider: this.kind, instanceId: instance.id, blenderPid: record.blender.pid ?? null, xvfbPid: record.xvfb.pid ?? null },
			);
		}
		const cleanup = this.cleanupDisplay(record.number, record.xvfb);
		if (!cleanup.ok) {
			throw new DisplayProviderError(
				"session",
				"provider_stop_failed",
				`display children exited but owned display cleanup was not confirmed: ${cleanup.detail}`,
				"inspect the stale Xvfb lock/socket and foreign owners, then retry stop only after the owned artifacts are safe to remove",
				{ provider: this.kind, instanceId: instance.id, display: record.handle.display, blenderPid: record.blender.pid ?? null, xvfbPid: record.xvfb.pid ?? null, cleanup },
			);
		}
		this.releaseDisplay(record.number);
		this.records.delete(instance.id);
	}

	async health(instance) {
		const record = this.records.get(instance?.id);
		if (!record) return { ok: false, detail: "display handle is not owned by this Gateway (already stopped)" };
		if (record.xvfbError) return { ok: false, detail: `Xvfb process error: ${String(record.xvfbError?.message || record.xvfbError)}` };
		if (record.xvfb.exitCode != null) return { ok: false, detail: `Xvfb exited with code ${String(record.xvfb.exitCode)}` };
		if (record.xvfb.signalCode != null) return { ok: false, detail: `Xvfb exited with signal ${String(record.xvfb.signalCode)}` };
		if (record.error) return { ok: false, detail: `Blender process error: ${String(record.error?.message || record.error)}` };
		if (record.exitCode != null) return { ok: false, detail: `Blender exited with code ${String(record.exitCode)}` };
		if (record.signalCode != null) return { ok: false, detail: `Blender exited with signal ${String(record.signalCode)}` };
		return {
			ok: true,
			detail: `xvfb pid=${String(record.xvfb.pid || "?")} blender pid=${String(record.blender.pid || "?")} display=${record.handle.display} gl=${record.glTransport}`,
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
			hardware_gl: record.hardwareGl,
			gl_transport: record.glTransport,
		};
	}
}
