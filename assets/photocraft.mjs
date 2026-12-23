import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import {
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
	win32 as pathWin32,
} from "node:path";

export const PHOTOCRAFT_VERSION = "0.24.6";
export const PHOTOCRAFT_PROTOCOL_VERSION = "2025-06-18";
export const PHOTOCRAFT_ALLOWED_MCP_TOOLS = Object.freeze(["doc_open", "doc_inspect", "doc_save", "doc_close"]);
export const PHOTOCRAFT_CHILD_ENV_KEYS = Object.freeze([
	"PATH",
	"Path",
	"path",
	"HOME",
	"USERPROFILE",
	"SystemRoot",
	"SYSTEMROOT",
	"WINDIR",
	"PATHEXT",
	"COMSPEC",
	"LOCALAPPDATA",
	"PROGRAMFILES",
	"ProgramFiles",
	"ProgramW6432",
	"TMPDIR",
	"TMP",
	"TEMP",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"XDG_CACHE_HOME",
	"XDG_CONFIG_HOME",
	"XDG_RUNTIME_DIR",
]);

const ALLOWED_TOOL_SET = new Set(PHOTOCRAFT_ALLOWED_MCP_TOOLS);
const INPUT_FORMATS = new Set(["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif", "psd", "psb", "pcraft", "tga"]);
const OUTPUT_FORMATS = new Set(["png", "jpg", "jpeg", "webp"]);
const MAX_PROTOCOL_BUFFER = 8 * 1024 * 1024;
const PERMISSION_DENIAL = /not granted|denied|not permitted|unauthori[sz]ed|forbidden|permission/i;

export class PhotocraftError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "PhotocraftError";
		this.code = code;
	}
}

function childEnvironment(env) {
	const allowed = {};
	if (!env || typeof env !== "object") return allowed;
	for (const key of PHOTOCRAFT_CHILD_ENV_KEYS) {
		if (typeof env[key] === "string") allowed[key] = env[key];
	}
	return allowed;
}

export function resolvePhotocraftExecutable({ env = process.env, platform = process.platform, exists = existsSync, pathDelimiter } = {}) {
	const windows = platform === "win32";
	const override = env.PIA_PHOTOCRAFT_CLI?.trim();
	if (override) {
		const absolute = windows ? pathWin32.resolve(override) : resolve(override);
		if (exists(absolute)) return absolute;
		throw new PhotocraftError("missing_client", "The configured PIA_PHOTOCRAFT_CLI executable does not exist. Nothing was downloaded.");
	}
	const candidates = [];
	const pathValue = env.PATH ?? env.Path ?? env.path ?? "";
	const delimiter = pathDelimiter ?? (windows ? ";" : ":");
	for (const part of pathValue.split(delimiter)) {
		const directory = part.trim().replace(/^"|"$/g, "");
		if (!directory) continue;
		candidates.push(windows ? pathWin32.join(directory, "photocraft-cli.exe") : join(directory, "photocraft-cli"));
	}
	if (windows) {
		if (env.LOCALAPPDATA) candidates.push(pathWin32.join(env.LOCALAPPDATA, "Programs", "ArtCraft", "PhotoCraft", "photocraft-cli.exe"));
		for (const key of ["ProgramFiles", "ProgramW6432"]) {
			if (env[key]) candidates.push(pathWin32.join(env[key], "ArtCraft", "PhotoCraft", "photocraft-cli.exe"));
		}
	}
	for (const candidate of candidates) {
		if (exists(candidate)) return candidate;
	}
	throw new PhotocraftError(
		"missing_client",
		"PhotoCraft CLI is unavailable. Prepare the reviewed photocraft-cli 0.24.6 separately and put it on PATH or set PIA_PHOTOCRAFT_CLI. Nothing was downloaded.",
	);
}

export function parsePhotocraftVersion(output) {
	const match = /\bphotocraft-cli\s+([0-9]+\.[0-9]+\.[0-9]+)\b/.exec(String(output ?? ""));
	return match ? match[1] : null;
}

export function checkPhotocraftVersion(executable, { spawnSyncImpl = spawnSync, env = process.env } = {}) {
	let result;
	try {
		result = spawnSyncImpl(executable, ["--version"], { encoding: "utf8", timeout: 10000, windowsHide: true, env: childEnvironment(env) });
	} catch {
		throw new PhotocraftError("missing_client", "PhotoCraft CLI could not be executed. Nothing was downloaded.");
	}
	if (result?.error) {
		const unavailable = ["ENOENT", "EACCES", "ENOEXEC", "EINVAL"].includes(result.error.code);
		throw new PhotocraftError(unavailable ? "missing_client" : "client_failed", unavailable ? "PhotoCraft CLI could not be executed. Nothing was downloaded." : "PhotoCraft CLI version check failed to start.");
	}
	if (result?.status !== 0) {
		throw new PhotocraftError("client_failed", `PhotoCraft CLI version check exited with status ${result?.status ?? "none"}.`);
	}
	const version = parsePhotocraftVersion(result.stdout);
	if (!version) throw new PhotocraftError("invalid_client_version", "PhotoCraft CLI did not report a semantic client version.");
	if (version !== PHOTOCRAFT_VERSION) {
		throw new PhotocraftError("unsupported_version", `PhotoCraft CLI ${version} is not reviewed; this adapter supports only ${PHOTOCRAFT_VERSION}.`);
	}
	return { executable, version };
}

function rejectedServerMessage(text) {
	let detail = text;
	try {
		const parsed = JSON.parse(text);
		if (parsed && typeof parsed === "object" && typeof parsed.error === "string") detail = parsed.error;
	} catch {
		detail = text;
	}
	if (!detail) detail = "PhotoCraft reported a tool error.";
	const permission = PERMISSION_DENIAL.test(detail);
	return new PhotocraftError(permission ? "permission_denied" : "tool_error", String(detail).slice(0, 1000));
}

export class PhotocraftClient {
	#executable;
	#readRoot;
	#writeRoot;
	#cwd;
	#env;
	#timeoutMs;
	#spawnImpl;
	#child = null;
	#initialized = false;
	#nextId = 1;
	#pending = new Map();
	#stdoutBuffer = "";
	#serverInfo = null;

	constructor({ executable, readRoot = null, writeRoot = null, cwd = process.cwd(), env = process.env, timeoutMs = 30000, spawnImpl = spawn } = {}) {
		if (typeof executable !== "string" || executable.trim() === "") {
			throw new PhotocraftError("missing_client", "PhotoCraft CLI is unavailable. Nothing was downloaded.");
		}
		if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new PhotocraftError("invalid_configuration", "PhotoCraft timeoutMs must be positive.");
		this.#executable = executable;
		this.#readRoot = typeof readRoot === "string" && readRoot.trim() !== "" ? resolve(readRoot) : null;
		this.#writeRoot = typeof writeRoot === "string" && writeRoot.trim() !== "" ? resolve(writeRoot) : null;
		this.#cwd = resolve(cwd);
		this.#env = env;
		this.#timeoutMs = timeoutMs;
		this.#spawnImpl = spawnImpl;
	}

	get connected() {
		return Boolean(this.#initialized && this.#child && this.#child.exitCode === null && this.#child.signalCode === null);
	}

	get serverInfo() {
		return this.#serverInfo;
	}

	get executable() {
		return this.#executable;
	}

	async start(signal) {
		if (signal?.aborted) throw new PhotocraftError("cancelled", "PhotoCraft operation was cancelled.");
		if (this.connected) return { protocolVersion: PHOTOCRAFT_PROTOCOL_VERSION, serverInfo: this.#serverInfo };
		if (this.#child) await this.close();
		const args = ["mcp", "--headless"];
		if (this.#readRoot !== null) args.push("--automation-read-root", this.#readRoot);
		if (this.#writeRoot !== null) args.push("--automation-write-root", this.#writeRoot);
		let child;
		try {
			child = this.#spawnImpl(this.#executable, args, {
				cwd: this.#cwd,
				env: childEnvironment(this.#env),
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch {
			throw new PhotocraftError("client_failed", "PhotoCraft CLI could not be started. Nothing was downloaded.");
		}
		this.#child = child;
		this.#initialized = false;
		this.#stdoutBuffer = "";
		this.#serverInfo = null;
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => this.#onStdout(child, chunk));
		child.stderr.on("data", () => {});
		child.stdin.on("error", () => {});
		child.on("error", (error) => {
			if (this.#child !== child) return;
			this.#initialized = false;
			const code = error?.code === "ENOENT" ? "missing_client" : "client_failed";
			this.#rejectPending(new PhotocraftError(code, "PhotoCraft CLI could not be started. Nothing was downloaded."));
		});
		child.on("exit", (code, exitSignal) => {
			if (this.#child !== child) return;
			this.#initialized = false;
			this.#rejectPending(new PhotocraftError("client_exited", `PhotoCraft MCP exited before replying (code ${code ?? "none"}, signal ${exitSignal ?? "none"}).`));
		});
		try {
			const result = await this.#request(
				"initialize",
				{ protocolVersion: PHOTOCRAFT_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "pi-agent-photocraft", version: "1.0.0" } },
				signal,
			);
			if (!result || result.protocolVersion !== PHOTOCRAFT_PROTOCOL_VERSION || !result.capabilities?.tools || result.serverInfo?.name !== "photocraft") {
				throw new PhotocraftError("protocol_error", "PhotoCraft MCP did not complete the reviewed initialize handshake.");
			}
			this.#serverInfo = { name: result.serverInfo.name, version: result.serverInfo.version };
			this.#notify("notifications/initialized");
			this.#initialized = true;
			return { protocolVersion: result.protocolVersion, serverInfo: this.#serverInfo };
		} catch (error) {
			await this.close();
			throw error;
		}
	}

	async close() {
		const child = this.#child;
		if (!child) return;
		this.#initialized = false;
		this.#rejectPending(new PhotocraftError("closed", "PhotoCraft MCP client was closed."));
		if (child.exitCode === null && child.signalCode === null) {
			try {
				child.stdin.end();
			} catch {
				this.#initialized = false;
			}
			await new Promise((resolveExit) => {
				let settled = false;
				let forceTimer;
				const finish = () => {
					if (settled) return;
					settled = true;
					clearTimeout(graceTimer);
					clearTimeout(forceTimer);
					resolveExit();
				};
				const graceTimer = setTimeout(() => {
					if (settled) return;
					try {
						child.kill("SIGTERM");
					} catch {
						this.#initialized = false;
					}
					forceTimer = setTimeout(() => {
						try {
							child.kill("SIGKILL");
						} catch {
							this.#initialized = false;
						}
						finish();
					}, 1000);
				}, 1000);
				child.once("exit", finish);
				child.once("error", finish);
				if (child.exitCode !== null || child.signalCode !== null) finish();
			});
		}
		if (this.#child === child) this.#child = null;
		this.#serverInfo = null;
	}

	async callTool(name, args = {}, signal) {
		if (!ALLOWED_TOOL_SET.has(name)) {
			throw new PhotocraftError("unsupported_tool", `PhotoCraft MCP tool ${String(name)} is outside the fixed inspection/export allowlist.`);
		}
		if (!this.connected) throw new PhotocraftError("not_started", "PhotoCraft MCP client is not initialized.");
		const result = await this.#request("tools/call", { name, arguments: args }, signal);
		const texts = Array.isArray(result?.content)
			? result.content
					.filter((entry) => entry?.type === "text" && typeof entry.text === "string")
					.map((entry) => entry.text)
					.join("\n")
			: "";
		if (result?.isError) throw rejectedServerMessage(texts);
		if (result?.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
		if (!texts) return {};
		try {
			return JSON.parse(texts);
		} catch {
			return { text: texts };
		}
	}

	#notify(method, params) {
		const message = { jsonrpc: "2.0", method };
		if (params !== undefined) message.params = params;
		this.#write(message);
	}

	#write(message) {
		const child = this.#child;
		if (!child || child.exitCode !== null || child.signalCode !== null || !child.stdin.writable) {
			throw new PhotocraftError("client_exited", "PhotoCraft MCP client is no longer writable.");
		}
		try {
			child.stdin.write(`${JSON.stringify(message)}\n`);
		} catch {
			throw new PhotocraftError("client_exited", "PhotoCraft MCP client could not accept the request.");
		}
	}

	#request(method, params, signal) {
		if (signal?.aborted) return Promise.reject(new PhotocraftError("cancelled", "PhotoCraft operation was cancelled."));
		const child = this.#child;
		if (!child || child.exitCode !== null || child.signalCode !== null) {
			return Promise.reject(new PhotocraftError("client_exited", "PhotoCraft MCP client is not running."));
		}
		const id = this.#nextId;
		this.#nextId += 1;
		return new Promise((resolveRequest, rejectRequest) => {
			const cleanup = () => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
			};
			const finish = (handler, value) => {
				if (!this.#pending.has(id)) return;
				this.#pending.delete(id);
				cleanup();
				handler(value);
			};
			const onAbort = () => {
				this.#pending.delete(id);
				cleanup();
				try {
					this.#notify("notifications/cancelled", { requestId: id, reason: "cancelled by caller" });
				} catch {
					this.#pending.delete(id);
				}
				rejectRequest(new PhotocraftError("cancelled", `PhotoCraft MCP ${method} was cancelled.`));
			};
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				cleanup();
				try {
					this.#notify("notifications/cancelled", { requestId: id, reason: "request timed out" });
				} catch {
					this.#pending.delete(id);
				}
				rejectRequest(new PhotocraftError("timeout", `PhotoCraft MCP ${method} timed out after ${this.#timeoutMs} ms.`));
			}, this.#timeoutMs);
			timer.unref?.();
			this.#pending.set(id, {
				method,
				resolve: (value) => finish(resolveRequest, value),
				reject: (error) => finish(rejectRequest, error),
				cleanup,
			});
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				this.#write({ jsonrpc: "2.0", id, method, params });
			} catch (error) {
				finish(rejectRequest, error);
			}
		});
	}

	#onStdout(child, chunk) {
		if (this.#child !== child) return;
		this.#stdoutBuffer += chunk;
		if (this.#stdoutBuffer.length > MAX_PROTOCOL_BUFFER) {
			this.#protocolFailure("PhotoCraft MCP exceeded the protocol line buffer limit.");
			return;
		}
		let newline = this.#stdoutBuffer.indexOf("\n");
		while (newline >= 0) {
			const line = this.#stdoutBuffer.slice(0, newline).trim();
			this.#stdoutBuffer = this.#stdoutBuffer.slice(newline + 1);
			if (line) this.#onLine(line);
			newline = this.#stdoutBuffer.indexOf("\n");
		}
	}

	#onLine(line) {
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			this.#protocolFailure("PhotoCraft MCP wrote an invalid protocol line.");
			return;
		}
		if (!message || typeof message !== "object") {
			this.#protocolFailure("PhotoCraft MCP wrote an invalid protocol message.");
			return;
		}
		if (message.id === undefined) return;
		const entry = this.#pending.get(message.id);
		if (!entry) return;
		if (message.error) {
			const detail = typeof message.error.message === "string" ? message.error.message.slice(0, 1000) : "PhotoCraft MCP reported an error.";
			const permission = PERMISSION_DENIAL.test(detail);
			entry.reject(new PhotocraftError(permission ? "permission_denied" : "mcp_error", detail));
			return;
		}
		entry.resolve(message.result);
	}

	#protocolFailure(message) {
		this.#rejectPending(new PhotocraftError("protocol_error", message));
		try {
			this.#child?.kill("SIGTERM");
		} catch {
			this.#initialized = false;
		}
	}

	#rejectPending(error) {
		const entries = [...this.#pending.values()];
		this.#pending.clear();
		for (const entry of entries) {
			entry.cleanup();
			entry.reject(error);
		}
	}
}

function isInside(root, target) {
	const path = relative(root, target);
	return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function normalizeRelative(root, target) {
	return relative(root, target).split(sep).join("/");
}

export class PhotocraftAdapter {
	#root;
	#realRoot;
	#env;
	#platform;
	#spawnSyncImpl;
	#spawnImpl;
	#pathDelimiter;
	#exists;
	#timeoutMs;
	#client = null;

	constructor({
		workspaceRoot,
		env = process.env,
		platform = process.platform,
		spawnSyncImpl = spawnSync,
		spawnImpl = spawn,
		pathDelimiter,
		exists = existsSync,
		timeoutMs = 30000,
	} = {}) {
		if (typeof workspaceRoot !== "string" || workspaceRoot.trim() === "") {
			throw new PhotocraftError("invalid_workspace", "PhotoCraft adapter requires an explicit workspace root directory.");
		}
		const root = resolve(workspaceRoot);
		try {
			if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) throw new Error("not a real directory");
			this.#realRoot = realpathSync(root);
		} catch {
			throw new PhotocraftError("invalid_workspace", "PhotoCraft workspace root must be an existing real directory.");
		}
		this.#root = root;
		this.#env = env;
		this.#platform = platform;
		this.#spawnSyncImpl = spawnSyncImpl;
		this.#spawnImpl = spawnImpl;
		this.#pathDelimiter = pathDelimiter;
		this.#exists = exists;
		this.#timeoutMs = timeoutMs;
	}

	status() {
		if (this.#client?.connected) {
			return {
				available: true,
				executable: this.#client.executable,
				version: PHOTOCRAFT_VERSION,
				reviewedVersion: PHOTOCRAFT_VERSION,
				workspaceRoot: this.#root,
				operations: ["inspect", "export"],
			};
		}
		const executable = resolvePhotocraftExecutable({ env: this.#env, platform: this.#platform, exists: this.#exists, pathDelimiter: this.#pathDelimiter });
		const checked = checkPhotocraftVersion(executable, { spawnSyncImpl: this.#spawnSyncImpl, env: this.#env });
		return {
			available: true,
			executable: checked.executable,
			version: checked.version,
			reviewedVersion: PHOTOCRAFT_VERSION,
			workspaceRoot: this.#root,
			operations: ["inspect", "export"],
		};
	}

	async close() {
		const client = this.#client;
		this.#client = null;
		if (client) await client.close();
	}

	#existingInput(inputPath) {
		if (typeof inputPath !== "string" || inputPath.trim() === "" || inputPath.includes("\0")) {
			throw new PhotocraftError("invalid_path", "inputPath must be a non-empty path inside the workspace.");
		}
		const absolute = resolve(this.#root, inputPath);
		if (!isInside(this.#root, absolute)) throw new PhotocraftError("invalid_path", "The input path must remain inside the workspace root.");
		let stats;
		try {
			stats = lstatSync(absolute);
		} catch {
			throw new PhotocraftError("input_not_found", "The input file does not exist inside the workspace.");
		}
		if (stats.isSymbolicLink()) throw new PhotocraftError("invalid_path", "Symbolic links are not accepted as PhotoCraft inputs.");
		if (!stats.isFile()) throw new PhotocraftError("invalid_path", "The PhotoCraft input must be a regular file.");
		let real;
		try {
			real = realpathSync(absolute);
		} catch {
			throw new PhotocraftError("input_not_found", "The input file could not be resolved inside the workspace.");
		}
		if (!isInside(this.#realRoot, real)) throw new PhotocraftError("invalid_path", "The input path must resolve inside the workspace root.");
		const format = extname(absolute).slice(1).toLowerCase();
		if (!INPUT_FORMATS.has(format)) throw new PhotocraftError("unsupported_format", "The input extension is not in PhotoCraft's supported inspection/export formats.");
		return { relative: normalizeRelative(this.#root, absolute), absolute };
	}

	#newOutput(outputPath) {
		if (typeof outputPath !== "string" || outputPath.trim() === "" || outputPath.includes("\0")) {
			throw new PhotocraftError("invalid_path", "outputPath must be a non-empty path inside the workspace.");
		}
		const absolute = resolve(this.#root, outputPath);
		if (!isInside(this.#root, absolute)) throw new PhotocraftError("invalid_path", "The output path must remain inside the workspace root.");
		const format = extname(absolute).slice(1).toLowerCase();
		if (!OUTPUT_FORMATS.has(format)) throw new PhotocraftError("unsupported_format", "PhotoCraft exports are limited to new png, jpg, jpeg or webp files.");
		let exists = true;
		try {
			lstatSync(absolute);
		} catch (error) {
			if (error?.code === "ENOENT") exists = false;
			else throw new PhotocraftError("invalid_path", "The output path could not be inspected safely.");
		}
		if (exists) throw new PhotocraftError("output_exists", "PhotoCraft export refuses to overwrite an existing path or follow a dangling link.");
		const parent = dirname(absolute);
		let parentStats;
		try {
			parentStats = lstatSync(parent);
		} catch {
			throw new PhotocraftError("invalid_path", "The output parent directory must already exist inside the workspace.");
		}
		if (!parentStats.isDirectory() || parentStats.isSymbolicLink()) {
			throw new PhotocraftError("invalid_path", "The output parent must be a real directory inside the workspace.");
		}
		let realParent;
		try {
			realParent = realpathSync(parent);
		} catch {
			throw new PhotocraftError("invalid_path", "The output parent directory could not be resolved safely.");
		}
		if (realParent !== this.#realRoot && !isInside(this.#realRoot, realParent)) {
			throw new PhotocraftError("invalid_path", "The output path must resolve inside the workspace root.");
		}
		return { relative: normalizeRelative(this.#root, absolute), absolute };
	}

	async #connect(signal) {
		if (signal?.aborted) throw new PhotocraftError("cancelled", "PhotoCraft operation was cancelled.");
		if (this.#client?.connected) return this.#client;
		if (this.#client) {
			await this.#client.close();
			this.#client = null;
		}
		const executable = resolvePhotocraftExecutable({ env: this.#env, platform: this.#platform, exists: this.#exists, pathDelimiter: this.#pathDelimiter });
		const checked = checkPhotocraftVersion(executable, { spawnSyncImpl: this.#spawnSyncImpl, env: this.#env });
		const client = new PhotocraftClient({
			executable: checked.executable,
			readRoot: this.#realRoot,
			writeRoot: this.#realRoot,
			cwd: this.#realRoot,
			env: this.#env,
			timeoutMs: this.#timeoutMs,
			spawnImpl: this.#spawnImpl,
		});
		try {
			await client.start(signal);
		} catch (error) {
			await client.close();
			throw error;
		}
		this.#client = client;
		return client;
	}

	async #withDocument(client, input, signal, action) {
		let opened = false;
		try {
			const opening = await client.callTool("doc_open", { path: input.relative }, signal);
			opened = true;
			return { opening, result: await action() };
		} finally {
			if (opened) {
				try {
					await client.callTool("doc_close", {});
				} catch {
					await this.close();
				}
			}
		}
	}

	async inspect({ inputPath, signal } = {}) {
		if (signal?.aborted) throw new PhotocraftError("cancelled", "PhotoCraft operation was cancelled.");
		const input = this.#existingInput(inputPath);
		const client = await this.#connect(signal);
		const { opening, result: inspection } = await this.#withDocument(client, input, signal, () => client.callTool("doc_inspect", {}, signal));
		return { input: input.relative, opened: opening, inspection };
	}

	async exportImage({ inputPath, outputPath, signal } = {}) {
		if (signal?.aborted) throw new PhotocraftError("cancelled", "PhotoCraft operation was cancelled.");
		const input = this.#existingInput(inputPath);
		const output = this.#newOutput(outputPath);
		const client = await this.#connect(signal);
		const { opening, result: saved } = await this.#withDocument(client, input, signal, () => client.callTool("doc_save", { path: output.relative }, signal));
		return { input: input.relative, output: output.relative, opened: opening, saved };
	}
}
