import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, linkSync, lstatSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BLENDER_MIN_VERSION = "4.2.0";
const RESPONSE_PREFIX = "PIA_BRIDGE_RESPONSE ";
const DEFAULT_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "blender-bridge.py");
const PRIMITIVES = new Set(["CUBE", "SPHERE", "CYLINDER", "CONE", "PLANE"]);
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export class BlenderError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "BlenderError";
		this.code = code;
	}
}

export function parseBlenderVersion(output) {
	const match = /Blender\s+(\d+)\.(\d+)\.(\d+)/i.exec(String(output ?? ""));
	return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

function versionParts(version) {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? ""));
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function isBlenderVersionSupported(version, floor = BLENDER_MIN_VERSION) {
	const current = versionParts(version);
	const minimum = versionParts(floor);
	if (!current || !minimum) return false;
	for (let index = 0; index < 3; index += 1) {
		if (current[index] !== minimum[index]) return current[index] > minimum[index];
	}
	return true;
}

function pathExecutable(path) {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function resolveBlenderExecutable({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
	const configured = env.PIA_BLENDER_PATH?.trim();
	if (configured) {
		if (!exists(configured)) throw new BlenderError("missing_app", `Blender was not found at PIA_BLENDER_PATH: ${configured}`);
		return configured;
	}
	if (platform === "darwin") {
		const macDefault = "/Applications/Blender.app/Contents/MacOS/Blender";
		if (exists(macDefault)) return macDefault;
	}
	const executableName = platform === "win32" ? "blender.exe" : "blender";
	for (const directory of String(env.PATH ?? "").split(delimiter)) {
		if (!directory) continue;
		const candidate = join(directory, executableName);
		if (exists(candidate)) return candidate;
	}
	throw new BlenderError("missing_app", `Blender >= ${BLENDER_MIN_VERSION} is required. Install Blender or set PIA_BLENDER_PATH to its executable.`);
}

export function readBlenderVersion(executable) {
	const result = spawnSync(executable, ["--version"], { encoding: "utf8", timeout: 15000, maxBuffer: 1024 * 1024 });
	if (result.error || result.status !== 0) throw new BlenderError("missing_app", `Blender could not be started from ${executable}.`);
	const version = parseBlenderVersion(result.stdout);
	if (!version) throw new BlenderError("unreadable_version", "Blender did not report a recognizable version.");
	return version;
}

function normalizeVector(value, key, minimum, maximum, allowMinimum) {
	if (!Array.isArray(value) || value.length !== 3) throw new BlenderError("invalid_input", `${key} must be an array of three numbers.`);
	return value.map((entry) => {
		if (typeof entry !== "number" || !Number.isFinite(entry)) throw new BlenderError("invalid_input", `${key} must contain finite numbers.`);
		if (entry > maximum || entry < minimum || (entry === minimum && !allowMinimum)) throw new BlenderError("invalid_input", `${key} is outside the allowed range.`);
		return entry;
	});
}

function outputTarget(workspaceRoot, outputPath) {
	if (typeof outputPath !== "string" || outputPath.trim() === "" || outputPath.includes("\0")) throw new BlenderError("invalid_output", "output_path must be a new workspace-relative .blend path.");
	if (isAbsolute(outputPath)) throw new BlenderError("invalid_output", "output_path must be relative to the workspace.");
	const segments = outputPath.split(/[\\/]+/);
	if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) throw new BlenderError("invalid_output", "output_path must not contain empty, current or parent segments.");
	const fileName = segments.at(-1);
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.blend$/i.test(fileName) || fileName.startsWith(".")) throw new BlenderError("invalid_output", "output_path must name a visible .blend file.");
	let root;
	let parent;
	try {
		root = realpathSync(workspaceRoot);
		const candidate = resolve(root, ...segments);
		if (relative(root, candidate) === "" || relative(root, candidate).startsWith("..") || isAbsolute(relative(root, candidate))) throw new Error("escape");
		parent = root;
		for (const directory of segments.slice(0, -1)) {
			parent = join(parent, directory);
			const info = lstatSync(parent);
			if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("parent");
		}
		const relativeParent = relative(root, parent);
		if (relativeParent.startsWith("..") || isAbsolute(relativeParent)) throw new Error("escape");
		const target = join(parent, fileName);
		try {
			lstatSync(target);
			throw new BlenderError("output_exists", "The output already exists and is never overwritten.");
		} catch (error) {
			if (error instanceof BlenderError) throw error;
			if (error?.code !== "ENOENT") throw new BlenderError("invalid_output", "The output path cannot be inspected safely.");
		}
		return { target, parent, fileName };
	} catch (error) {
		if (error instanceof BlenderError) throw error;
		throw new BlenderError("invalid_output", "output_path must stay inside the workspace, with existing non-symlink parent directories.");
	}
}

export class BlenderBridge {
	constructor({ executable, scriptPath = DEFAULT_SCRIPT, timeoutMs = 30000, spawnImpl = spawn } = {}) {
		if (typeof executable !== "string" || executable.trim() === "") throw new BlenderError("missing_app", "A Blender executable is required.");
		this.executable = executable;
		this.scriptPath = scriptPath;
		this.timeoutMs = timeoutMs;
		this.spawnImpl = spawnImpl;
		this.child = null;
		this.buffer = "";
		this.pending = new Map();
		this.nextId = 1;
		this.connecting = null;
		this.serverInfo = null;
	}

	isAlive() {
		return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
	}

	async connect() {
		if (this.isAlive()) return this.serverInfo;
		if (this.connecting) return await this.connecting;
		this.connecting = this.#start();
		try {
			return await this.connecting;
		} finally {
			this.connecting = null;
		}
	}

	async #start() {
		const child = this.spawnImpl(this.executable, ["--background", "--factory-startup", "--python", this.scriptPath], {
			stdio: ["pipe", "pipe", "pipe"],
			env: process.env,
			windowsHide: true,
		});
		this.child = child;
		this.buffer = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => this.#consume(chunk));
		child.stderr.on("data", () => {});
		child.on("error", () => {
			if (this.child !== child) return;
			this.child = null;
			this.#rejectPending(new BlenderError("bridge_disconnected", "The Blender bridge could not start."));
		});
		child.on("exit", () => {
			if (this.child !== child) return;
			this.child = null;
			this.#rejectPending(new BlenderError("bridge_disconnected", "The Blender bridge disconnected before completing the request."));
		});
		try {
			const info = await this.#dispatch("ping", {});
			if (!info || info.ready !== true) throw new BlenderError("bridge_disconnected", "The Blender bridge did not become ready.");
			this.serverInfo = info;
			return info;
		} catch (error) {
			await this.close();
			throw error;
		}
	}

	#consume(chunk) {
		this.buffer += chunk;
		for (;;) {
			const newline = this.buffer.indexOf("\n");
			if (newline < 0) break;
			const line = this.buffer.slice(0, newline);
			this.buffer = this.buffer.slice(newline + 1);
			const marker = line.lastIndexOf(RESPONSE_PREFIX);
			if (marker < 0) continue;
			let response;
			try {
				response = JSON.parse(line.slice(marker + RESPONSE_PREFIX.length));
			} catch {
				continue;
			}
			const entry = this.pending.get(response.id);
			if (!entry) continue;
			this.pending.delete(response.id);
			entry.cleanup();
			if (response.ok) entry.resolve(response.result);
			else entry.reject(new BlenderError(response.error?.code || "blender_action_failed", response.error?.message || "Blender rejected the action."));
		}
	}

	#rejectPending(error) {
		for (const [id, entry] of this.pending) {
			this.pending.delete(id);
			entry.cleanup();
			entry.reject(error);
		}
	}

	#dispatch(action, params, { signal, timeoutMs = this.timeoutMs } = {}) {
		const child = this.child;
		if (!this.isAlive() || !child?.stdin?.writable) return Promise.reject(new BlenderError("bridge_disconnected", "The Blender bridge is not connected."));
		if (signal?.aborted) return Promise.reject(new BlenderError("aborted", "The Blender request was cancelled."));
		const id = `${process.pid}-${this.nextId++}`;
		return new Promise((resolvePromise, rejectPromise) => {
			let timer;
			const onAbort = () => {
				const entry = this.pending.get(id);
				if (!entry) return;
				this.pending.delete(id);
				entry.cleanup();
				entry.reject(new BlenderError("aborted", "The Blender request was cancelled."));
			};
			const cleanup = () => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
			};
			this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, cleanup });
			signal?.addEventListener("abort", onAbort, { once: true });
			timer = setTimeout(() => {
				const entry = this.pending.get(id);
				if (!entry) return;
				this.pending.delete(id);
				entry.cleanup();
				const error = new BlenderError("bridge_timeout", `The Blender bridge did not respond within ${timeoutMs} ms.`);
				entry.reject(error);
				if (this.child === child) this.child = null;
				this.#rejectPending(error);
				child.kill("SIGKILL");
			}, timeoutMs);
			child.stdin.write(`${JSON.stringify({ id, action, params })}\n`, (error) => {
				if (!error) return;
				const entry = this.pending.get(id);
				if (!entry) return;
				this.pending.delete(id);
				entry.cleanup();
				entry.reject(new BlenderError("bridge_disconnected", "The Blender bridge input closed before the request was delivered."));
			});
		});
	}

	async request(action, params = {}, options = {}) {
		await this.connect();
		return await this.#dispatch(action, params, options);
	}

	async close() {
		const child = this.child;
		this.child = null;
		this.#rejectPending(new BlenderError("bridge_closed", "The Blender bridge was closed."));
		if (!child || child.exitCode !== null || child.signalCode !== null) return;
		const exited = new Promise((resolveExit) => {
			let timer;
			child.once("exit", () => {
				clearTimeout(timer);
				resolveExit();
			});
			timer = setTimeout(() => {
				child.kill("SIGKILL");
				resolveExit();
			}, 1500);
		});
		child.stdin?.end();
		child.kill("SIGTERM");
		await exited;
	}
}

export class BlenderAdapter {
	constructor({ executable, env = process.env, workspaceRoot = process.cwd(), scriptPath = DEFAULT_SCRIPT, timeoutMs = 30000, spawnImpl = spawn, platform = process.platform } = {}) {
		this.explicitExecutable = executable;
		this.env = env;
		this.workspaceRoot = workspaceRoot;
		this.scriptPath = scriptPath;
		this.timeoutMs = timeoutMs;
		this.spawnImpl = spawnImpl;
		this.platform = platform;
		this.bridge = null;
		this.connecting = null;
		this.executable = null;
		this.version = null;
	}

	async #ensureBridge() {
		if (this.bridge) {
			if (this.bridge.isAlive()) return this.bridge;
			throw new BlenderError("bridge_disconnected", "The Blender bridge disconnected. Close this capability and start a fresh disposable session.");
		}
		if (this.connecting) return await this.connecting;
		this.connecting = (async () => {
			const executable = this.explicitExecutable ?? resolveBlenderExecutable({ env: this.env, platform: this.platform });
			const version = readBlenderVersion(executable);
			if (!isBlenderVersionSupported(version)) throw new BlenderError("unsupported_version", `Blender ${version} is installed, but this integration requires Blender >= ${BLENDER_MIN_VERSION}.`);
			let bridge;
			try {
				bridge = new BlenderBridge({ executable, scriptPath: this.scriptPath, timeoutMs: this.timeoutMs, spawnImpl: this.spawnImpl });
				const info = await bridge.connect();
				this.executable = executable;
				this.version = info.version ?? version;
				this.bridge = bridge;
				return bridge;
			} catch (error) {
				if (bridge) await bridge.close();
				throw error;
			}
		})();
		try {
			return await this.connecting;
		} finally {
			this.connecting = null;
		}
	}

	async status() {
		const bridge = await this.#ensureBridge();
		const info = await bridge.request("ping", {});
		return { state: "ready", executable: this.executable, version: info.version ?? this.version, scene: info.scene };
	}

	async sceneInfo() {
		const bridge = await this.#ensureBridge();
		const result = await bridge.request("inspect_scene", {});
		return { state: "ready", ...result };
	}

	async createPrimitive(input = {}) {
		const primitive = typeof input.primitive === "string" ? input.primitive.toUpperCase() : "";
		if (!PRIMITIVES.has(primitive)) throw new BlenderError("invalid_input", "primitive must be CUBE, SPHERE, CYLINDER, CONE or PLANE.");
		const name = input.name;
		if (typeof name !== "string" || !NAME_PATTERN.test(name)) throw new BlenderError("invalid_input", "name must be 1 to 64 letters, digits, spaces, dots, underscores or hyphens, starting with a letter or digit.");
		const location = normalizeVector(input.location ?? [0, 0, 0], "location", -10000, 10000, true);
		const scale = normalizeVector(input.scale ?? [1, 1, 1], "scale", 0, 1000, false);
		const bridge = await this.#ensureBridge();
		const result = await bridge.request("create_primitive", { primitive, name, location, scale });
		return { state: "ready", ...result };
	}

	async saveScene({ outputPath } = {}) {
		const { target, parent, fileName } = outputTarget(this.workspaceRoot, outputPath);
		const bridge = await this.#ensureBridge();
		const staging = join(parent, `.${fileName}.${randomUUID()}.tmp.blend`);
		try {
			const result = await bridge.request("save_scene", { filepath: staging });
			const temporaryInfo = lstatSync(staging);
			if (!temporaryInfo.isFile() || temporaryInfo.size <= 0) throw new BlenderError("publish_failed", "Blender did not produce a valid scene artifact.");
			try {
				lstatSync(target);
				throw new BlenderError("output_exists", "The output already exists and is never overwritten.");
			} catch (error) {
				if (error instanceof BlenderError) throw error;
				if (error?.code !== "ENOENT") throw new BlenderError("publish_failed", "The output path cannot be published safely.");
			}
			try {
				linkSync(staging, target);
			} catch (error) {
				if (error?.code === "EEXIST") throw new BlenderError("output_exists", "The output already exists and is never overwritten.");
				throw new BlenderError("publish_failed", "The verified Blender scene could not be published without overwriting.");
			}
			unlinkSync(staging);
			return { state: "ready", path: target, bytes: statSync(target).size, scene: result.scene ?? null };
		} catch (error) {
			try {
				if (lstatSync(staging).isFile()) unlinkSync(staging);
			} catch {}
			throw error;
		}
	}

	async close() {
		const bridge = this.bridge;
		this.bridge = null;
		if (bridge) await bridge.close();
	}
}

function verifiedObjectsExpression() {
	return [
		"import bpy,json",
		"objects=[{'name':o.name,'type':o.type,'primitive':str(o.get('pia_primitive','')),'location':[float(v) for v in o.location],'scale':[float(v) for v in o.scale]} for o in bpy.context.scene.objects]",
		"print('PIA_VERIFY '+json.dumps({'version':'.'.join(str(p) for p in bpy.app.version),'file':bpy.data.filepath,'scene':bpy.context.scene.name,'objects':objects}))",
	].join("; ");
}

export async function inspectSavedBlend({ executable, filePath, timeoutMs = 60000 } = {}) {
	if (typeof executable !== "string" || typeof filePath !== "string") throw new BlenderError("invalid_input", "executable and filePath are required.");
	return await new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(executable, ["--background", "--factory-startup", filePath, "--python-exit-code", "1", "--python-expr", verifiedObjectsExpression()], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (error, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) rejectPromise(error);
			else resolvePromise(value);
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(new BlenderError("verification_failed", `Blender verification exceeded ${timeoutMs} ms.`));
		}, timeoutMs);
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr = (stderr + chunk).slice(-4096);
		});
		child.on("error", () => finish(new BlenderError("verification_failed", "Could not launch Blender to verify the saved scene.")));
		child.on("close", (code) => {
			if (code !== 0) {
				finish(new BlenderError("verification_failed", `Blender verification exited with code ${code}.`));
				return;
			}
			const line = stdout.split(/\r?\n/).reverse().find((entry) => entry.includes("PIA_VERIFY "));
			if (!line) {
				finish(new BlenderError("verification_failed", "Blender did not return a verification record."));
				return;
			}
			try {
				finish(null, JSON.parse(line.slice(line.indexOf("PIA_VERIFY ") + "PIA_VERIFY ".length)));
			} catch {
				finish(new BlenderError("verification_failed", "Blender returned an unreadable verification record."));
			}
		});
	});
}
