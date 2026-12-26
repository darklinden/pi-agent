import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { assertNoLinkedDescendants } from "./path-boundary.mjs";

const MAX_STDERR = 8192;
const BOOTSTRAP = fileURLToPath(new URL("./child-bootstrap.mjs", import.meta.url));

function abortError(message = "redteam child aborted") {
	const error = new Error(message);
	error.name = "AbortError";
	error.code = "REDTEAM_CHILD_ABORTED";
	return error;
}

function writePrivateFile(root, file, text) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const checked = assertNoLinkedDescendants(root, file);
	let existing = null;
	try {
		existing = lstatSync(checked);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
	}
	if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) {
		throw new Error("redteam child file must be a private regular file: " + checked);
	}
	atomicWriteFileSync(checked, text);
	chmodSync(checked, 0o600);
	return checked;
}

function assertPrivateDirectory(root, directory) {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const checked = assertNoLinkedDescendants(root, directory);
	const stat = lstatSync(checked);
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("redteam child storage must be a real directory: " + checked);
	chmodSync(checked, 0o700);
	return checked;
}

function loadHomeExtensions(agentDir) {
	const extensionsDir = join(agentDir, "extensions");
	const checked = assertNoLinkedDescendants(agentDir, extensionsDir);
	const stat = lstatSync(checked);
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("pi home extensions directory is unavailable: " + checked);
	const entries = readdirSync(checked, { withFileTypes: true })
		.filter((entry) => /\.(?:ts|js|mjs|cjs)$/.test(entry.name))
		.sort((a, b) => a.name.localeCompare(b.name));
	const paths = entries.map((entry) => {
		const path = join(checked, entry.name);
		try {
			statSync(path);
		} catch {
			throw new Error("pi home extension target is missing: " + path);
		}
		return path;
	});
	const names = paths.map((path) => basename(path));
	for (const required of ["00-pi-permission.ts", "20-pi-sandbox.ts"]) {
		if (!names.includes(required)) throw new Error("redteam child requires the installed home extension " + required);
	}
	return paths;
}

function assistantText(message) {
	if (!message || message.role !== "assistant") return "";
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}

export function createRpcChildDriver(options = {}) {
	const command = options.command || options.piBin || process.env.REDTEAM_PI_BIN || "pi";
	const commandArgs = Array.isArray(options.commandArgs) ? options.commandArgs : [];
	const baseEnv = options.env || process.env;
	const abortGraceMs = Number.isFinite(options.abortGraceMs) ? Math.max(50, options.abortGraceMs) : 1500;
	const terminateGraceMs = Number.isFinite(options.terminateGraceMs) ? Math.max(50, options.terminateGraceMs) : 500;
	const onEvent = typeof options.onEvent === "function" ? options.onEvent : null;

	return {
		async start(request) {
			if (!request || typeof request !== "object") throw new TypeError("child driver requires a request");
			if (typeof request.prompt !== "string" || request.prompt.trim() === "") throw new Error("child driver requires a non-empty prompt");
			if (typeof request.agentDir !== "string" || request.agentDir === "") throw new Error("child driver requires the pi home agentDir");
			if (request.signal?.aborted) throw abortError();
			const agentDir = request.agentDir;
			const homeStat = lstatSync(agentDir);
			if (homeStat.isSymbolicLink() || !homeStat.isDirectory()) throw new Error("pi home must be a real directory: " + agentDir);
			const extensions = loadHomeExtensions(agentDir);
			const sessionsDir = assertPrivateDirectory(agentDir, join(agentDir, "redteam", "sessions"));
			const childId = randomUUID();
			const cwd = request.cwd || process.cwd();
			const sessionFile = join(sessionsDir, childId + ".jsonl");
			const parentSession = request.parentSessionPath || request.parentSessionId;
			const header = {
				type: "session",
				version: 3,
				id: childId,
				timestamp: new Date().toISOString(),
				cwd,
				...(parentSession ? { parentSession: String(parentSession) } : {}),
			};
			writePrivateFile(agentDir, sessionFile, JSON.stringify(header) + "\n");
			let rolePromptFile = null;
			if (typeof request.rolePrompt === "string" && request.rolePrompt.trim() !== "") {
				rolePromptFile = writePrivateFile(agentDir, join(sessionsDir, childId + ".role.md"), request.rolePrompt.endsWith("\n") ? request.rolePrompt : request.rolePrompt + "\n");
			}
			const argv = [
				...commandArgs,
				"--mode",
				"rpc",
				"--agent-dir",
				agentDir,
				"--no-extensions",
				...extensions.flatMap((extension) => ["--extension", extension]),
				"--no-skills",
				"--session",
				sessionFile,
			];
			if (request.model) argv.push("--model", String(request.model));
			if (rolePromptFile) argv.push("--append-system-prompt", rolePromptFile);
			const env = { ...baseEnv, PI_CODING_AGENT_DIR: agentDir };
			for (const [key, value] of Object.entries({
				REDTEAM_CHILD_ID: childId,
				REDTEAM_MODE: "redteam",
				REDTEAM_CHILD_ROLE: request.role,
				REDTEAM_PARENT_SESSION: request.parentSessionId,
				REDTEAM_ROOT_SESSION: request.rootSessionId,
				REDTEAM_ENGAGEMENT_ID: request.engagementId,
			})) {
				if (value !== undefined && value !== null) env[key] = String(value);
			}
			if (request.ledgerRecord) env.REDTEAM_LEDGER_RECORD = JSON.stringify(request.ledgerRecord);
			const supervised = process.platform !== "win32";
			const child = supervised
				? spawn(process.execPath, [BOOTSTRAP, command, ...argv], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true })
				: spawn(command, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
			const exitPromise = new Promise((resolveExit) => child.once("exit", () => resolveExit()));
			let exitNoted = false;
			let stdoutBuffer = Buffer.alloc(0);
			let stderr = "";
			let lastAssistant = null;
			let lastAssistantText = "";
			let finishing = false;
			let stopping = null;
			let abortRequested = false;
			let abortTimer = null;
			const stopChild = () => {
				if (stopping) return stopping;
				stopping = (async () => {
					const signalChild = (signal) => {
						try {
							if (supervised) process.kill(-child.pid, signal);
							else child.kill(signal);
						} catch {
						}
					};
					const groupAlive = () => {
						if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return false;
						try {
							process.kill(-child.pid, 0);
							return true;
						} catch (error) {
							return error?.code !== "ESRCH";
						}
					};
					const waitTick = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
					if (supervised) {
						if (!groupAlive()) return;
					} else if (exitNoted || child.exitCode !== null || child.signalCode !== null) {
						return;
					}
					try {
						child.stdin.end();
					} catch {
					}
					if (supervised) {
						signalChild("SIGTERM");
						const termDeadline = Date.now() + terminateGraceMs;
						while (groupAlive() && Date.now() < termDeadline) await waitTick(Math.min(10, Math.max(1, termDeadline - Date.now())));
						if (groupAlive()) signalChild("SIGKILL");
						const killDeadline = Date.now() + Math.max(terminateGraceMs * 4, 2000);
						while (groupAlive() && Date.now() < killDeadline) await waitTick(10);
						await exitPromise;
						return;
					}
					let killer = null;
					const escalate = () => {
						signalChild("SIGKILL");
					};
					signalChild("SIGTERM");
					killer = setTimeout(escalate, terminateGraceMs);
					killer.unref?.();
					let stopTimer = null;
					await Promise.race([exitPromise, new Promise((resolveWait) => {
						stopTimer = setTimeout(resolveWait, terminateGraceMs * 2);
						stopTimer.unref?.();
					})]);
					if (killer) clearTimeout(killer);
					if (stopTimer) clearTimeout(stopTimer);
					if (!exitNoted) {
						escalate();
						await exitPromise;
					}
				})();
				return stopping;
			};
			let settleDone;
			const done = new Promise((resolveDone, rejectDone) => {
				settleDone = { resolveDone, rejectDone };
			});
			const finish = async (error, value) => {
				if (finishing) return;
				finishing = true;
				if (abortTimer) clearTimeout(abortTimer);
				request.signal?.removeEventListener?.("abort", onAbort);
				if (child.pid !== undefined) await stopChild();
				if (error) settleDone.rejectDone(error);
				else settleDone.resolveDone(value);
			};
			const fail = (message) => {
				const tail = stderr.trim().slice(-MAX_STDERR / 2);
				return new Error(message + (tail === "" ? "" : ": " + tail));
			};
			const onAbort = () => {
				if (finishing || abortRequested) return;
				abortRequested = true;
				try {
					if (child.stdin.writable) child.stdin.write(JSON.stringify({ type: "abort" }) + "\n");
				} catch {
				}
				if (!abortTimer) {
					abortTimer = setTimeout(() => void finish(abortError()), abortGraceMs);
					abortTimer.unref?.();
				}
			};
			request.signal?.addEventListener?.("abort", onAbort, { once: true });
			child.stdin.on("error", () => {});
			child.stderr.on("data", (chunk) => {
				stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR);
			});
			child.on("error", (error) => {
				void finish(new Error("could not start pi child: " + (error?.message || String(error))));
			});
			child.on("exit", (code, signal) => {
				exitNoted = true;
				if (finishing) return;
				if (abortRequested) void finish(abortError());
				else void finish(fail("pi child exited before agent_settled (code=" + code + ", signal=" + signal + ")"));
			});
			const handleRecord = (record) => {
				if (!record || typeof record !== "object") return;
				try {
					onEvent?.(record, { childId, sessionFile });
					request.onEvent?.(record);
				} catch {
				}
				if (record.type === "message_end" && record.message?.role === "assistant") {
					lastAssistant = record.message;
					lastAssistantText = assistantText(record.message);
					return;
				}
				if (record.type === "response" && record.command === "prompt" && record.success === false) {
					void finish(fail("pi child rejected prompt: " + String(record.error || "unknown error")));
					return;
				}
				if (record.type === "agent_settled") {
					if (abortRequested || record.aborted === true) {
						void finish(abortError());
						return;
					}
					if (lastAssistant?.stopReason === "error") {
						void finish(fail("pi child model error: " + String(lastAssistant.errorMessage || "unknown error")));
						return;
					}
					void finish(null, {
						ok: true,
						status: "completed",
						child_id: childId,
						session_id: childId,
						session_file: sessionFile,
						role: request.role,
						output: lastAssistantText,
						stderr: stderr.trim() === "" ? undefined : stderr.trim().slice(-MAX_STDERR / 2),
					});
				}
			};
			child.stdout.on("data", (chunk) => {
				stdoutBuffer = Buffer.concat([stdoutBuffer, chunk]);
				for (;;) {
					const index = stdoutBuffer.indexOf(0x0a);
					if (index < 0) break;
					let line = stdoutBuffer.subarray(0, index).toString("utf8");
					stdoutBuffer = stdoutBuffer.subarray(index + 1);
					if (line.endsWith("\r")) line = line.slice(0, -1);
					if (line.trim() === "") continue;
					let record;
					try {
						record = JSON.parse(line);
					} catch {
						continue;
					}
					handleRecord(record);
				}
			});
			try {
				child.stdin.write(JSON.stringify({ type: "prompt", message: request.prompt }) + "\n");
			} catch {
			}
			return { id: childId, sessionId: childId, sessionFile, role: request.role, pid: child.pid, done, abort: onAbort };
		},
	};
}
