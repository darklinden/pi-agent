import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const UNITY_TESTED_VERSION = "2021.3.40f1";
export const UNITY_SUPPORTED_SERIES = "2021.3";
const BRIDGE_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "unity-bridge", "PiAgentUnityBridge.cs");
const PRIMITIVES = new Set(["CUBE", "SPHERE", "CAPSULE", "CYLINDER", "PLANE", "QUAD"]);
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export class UnityError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "UnityError";
		this.code = code;
	}
}

export { BRIDGE_SOURCE };

export function isUnityVersionSupported(version) {
	return typeof version === "string" && version.startsWith(`${UNITY_SUPPORTED_SERIES}.`) && /^\d{4}\.\d+\.\d+[abpf]\d+$/i.test(version);
}

export function resolveUnityEditor({ env = process.env, platform = process.platform, exists = existsSync, list = readdirSync } = {}) {
	const configured = env.PIA_UNITY_EDITOR?.trim() || env.UNITY_PATH?.trim();
	if (configured) {
		if (!exists(configured)) throw new UnityError("missing_editor", `Unity Editor was not found at ${configured}.`);
		return configured;
	}
	if (platform === "darwin") {
		const hubRoot = "/Applications/Unity/Hub/Editor";
		let versions = [];
		try {
			versions = list(hubRoot).filter((version) => isUnityVersionSupported(version)).sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
		} catch {
			versions = [];
		}
		for (const version of versions) {
			const candidate = join(hubRoot, version, "Unity.app", "Contents", "MacOS", "Unity");
			if (exists(candidate)) return candidate;
		}
		const legacy = "/Applications/Unity/Unity.app/Contents/MacOS/Unity";
		if (exists(legacy)) return legacy;
	}
	for (const directory of String(env.PATH ?? "").split(delimiter)) {
		if (!directory) continue;
		for (const name of ["unity-editor", "Unity", "unity"]) {
			const candidate = join(directory, name);
			if (exists(candidate)) return candidate;
		}
	}
	throw new UnityError("missing_editor", `Unity Editor ${UNITY_SUPPORTED_SERIES}.x is required. Install it or set PIA_UNITY_EDITOR to the editor executable.`);
}

export function readUnityVersion(executable) {
	const result = spawnSync(executable, ["-version"], { encoding: "utf8", timeout: 20000, maxBuffer: 1024 * 1024 });
	if (result.error || result.status !== 0) throw new UnityError("missing_editor", `Unity Editor could not be started from ${executable}.`);
	const match = /\b(\d{4}\.\d+\.\d+[abpf]\d+)\b/i.exec(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
	if (!match) throw new UnityError("unreadable_version", "Unity Editor did not report a recognizable version.");
	return match[1];
}

function canonicalWorkspace(workspaceRoot) {
	if (typeof workspaceRoot !== "string" || workspaceRoot.trim() === "") throw new UnityError("invalid_project", "A workspace root is required.");
	try {
		const root = realpathSync(workspaceRoot);
		if (!statSync(root).isDirectory()) throw new Error("not directory");
		return root;
	} catch {
		throw new UnityError("invalid_project", "The workspace root is not an accessible directory.");
	}
}

function projectInsideWorkspace(workspaceRoot, projectPath = ".") {
	const workspace = canonicalWorkspace(workspaceRoot);
	if (typeof projectPath !== "string" || projectPath.trim() === "" || projectPath.includes("\0")) throw new UnityError("invalid_project", "project_path must be a non-empty workspace-relative or workspace-contained path.");
	const candidate = isAbsolute(projectPath) ? resolve(projectPath) : resolve(workspace, projectPath);
	const relativePath = relative(workspace, candidate);
	if (relativePath.startsWith("..") || isAbsolute(relativePath)) throw new UnityError("invalid_project", "project_path must stay inside the workspace.");
	try {
		const root = realpathSync(candidate);
		if (!statSync(root).isDirectory()) throw new Error("not directory");
		const canonicalRelative = relative(workspace, root);
		if (canonicalRelative.startsWith("..") || isAbsolute(canonicalRelative)) throw new Error("escaped workspace");
		return { workspace, root };
	} catch {
		throw new UnityError("invalid_project", "The selected path is not an accessible Unity project directory.");
	}
}

function regularFile(path) {
	try {
		return lstatSync(path).isFile();
	} catch {
		return false;
	}
}

export function validateUnityProject({ projectPath, editorVersion }) {
	if (typeof projectPath !== "string" || projectPath.trim() === "") throw new UnityError("invalid_project", "A Unity project directory is required.");
	let root;
	try {
		root = realpathSync(projectPath);
		if (!statSync(root).isDirectory()) throw new Error("not directory");
	} catch {
		throw new UnityError("invalid_project", "The selected path is not an accessible Unity project directory.");
	}
	for (const required of ["Assets", "ProjectSettings", "Packages"]) {
		const candidate = join(root, required);
		try {
			if (!statSync(candidate).isDirectory()) throw new Error("not directory");
		} catch {
			throw new UnityError("invalid_project", `Not a Unity project: the ${required} directory is missing.`);
		}
	}
	const versionFile = join(root, "ProjectSettings", "ProjectVersion.txt");
	let projectVersion;
	try {
		const match = /^m_EditorVersion:\s*(\S+)\s*$/m.exec(readFileSync(versionFile, "utf8"));
		if (!match) throw new Error("missing version");
		projectVersion = match[1];
	} catch {
		throw new UnityError("invalid_project", "Not a Unity project: ProjectSettings/ProjectVersion.txt does not declare m_EditorVersion.");
	}
	if (typeof editorVersion === "string" && projectVersion !== editorVersion) {
		throw new UnityError("project_version_mismatch", `The project requires Unity ${projectVersion}, but the configured editor is ${editorVersion}. Automatic project upgrades are not performed.`);
	}
	const manifest = join(root, "Packages", "manifest.json");
	try {
		if (!regularFile(manifest)) throw new Error("missing manifest");
		JSON.parse(readFileSync(manifest, "utf8"));
	} catch {
		throw new UnityError("invalid_project", "Not a Unity project: Packages/manifest.json is missing or invalid.");
	}
	const bridge = join(root, "Assets", "Editor", "PiAgentUnityBridge.cs");
	if (!regularFile(bridge)) {
		throw new UnityError("bridge_missing", `Install PiAgentUnityBridge.cs at ${bridge} before using Unity actions. The reviewed source is ${BRIDGE_SOURCE}.`);
	}
	return { root, projectVersion, bridge };
}

function editorPrerequisites({ env = process.env, platform = process.platform, workspaceRoot = process.cwd(), projectPath = "." } = {}) {
	const executable = resolveUnityEditor({ env, platform });
	const version = readUnityVersion(executable);
	if (!isUnityVersionSupported(version)) throw new UnityError("unsupported_version", `Unity Editor ${version} is not supported. This integration is tested with ${UNITY_TESTED_VERSION} on the ${UNITY_SUPPORTED_SERIES}.x line.`);
	const location = projectInsideWorkspace(workspaceRoot, projectPath);
	const project = validateUnityProject({ projectPath: location.root, editorVersion: version });
	return { executable, editorVersion: version, workspace: location.workspace, ...project };
}

export function unityProjectStatus(options = {}) {
	const prerequisites = editorPrerequisites(options);
	return {
		state: "ready",
		projectPath: prerequisites.root,
		projectVersion: prerequisites.projectVersion,
		editorVersion: prerequisites.editorVersion,
		bridgeInstalled: true,
	};
}

function sceneLocation(root, scenePath, mustExist) {
	if (typeof scenePath !== "string" || scenePath.trim() === "" || scenePath.includes("\0")) throw new UnityError("invalid_scene", "scene_path must be a project-relative Unity scene path.");
	const segments = scenePath.replace(/\\/g, "/").split("/");
	if (segments.length < 2 || segments[0] !== "Assets" || segments.some((segment) => segment === "" || segment === "." || segment === "..") || !segments.at(-1).endsWith(".unity")) {
		throw new UnityError("invalid_scene", "scene_path must be a normalized Assets/.../*.unity path without parent traversal.");
	}
	const candidate = resolve(root, ...segments);
	const rel = relative(root, candidate);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new UnityError("invalid_scene", "scene_path must stay inside the Unity project's Assets directory.");
	const parent = dirname(candidate);
	try {
		const realParent = realpathSync(parent);
		const parentRel = relative(root, realParent);
		if (parentRel.startsWith("..") || isAbsolute(parentRel) || !statSync(realParent).isDirectory()) throw new Error("escape");
		const realCandidate = join(realParent, segments.at(-1));
		try {
			const info = lstatSync(realCandidate);
			if (!info.isFile() || info.isSymbolicLink()) throw new UnityError("invalid_scene", "scene_path must identify a regular scene asset, not a symlink or directory.");
		} catch (error) {
			if (error instanceof UnityError) throw error;
			if (error?.code !== "ENOENT" || mustExist) throw new UnityError("invalid_scene", mustExist ? "The requested Unity scene does not exist." : "The scene path cannot be inspected safely.");
		}
		return { full: realCandidate, relative: segments.join("/") };
	} catch (error) {
		if (error instanceof UnityError) throw error;
		throw new UnityError("invalid_scene", "scene_path must have an existing non-symlink parent directory inside the project.");
	}
}

function numericVector(value, key, minimum, maximum, allowMinimum) {
	if (!Array.isArray(value) || value.length !== 3) throw new UnityError("invalid_input", `${key} must be an array of three numbers.`);
	return value.map((entry) => {
		if (typeof entry !== "number" || !Number.isFinite(entry)) throw new UnityError("invalid_input", `${key} must contain finite numbers.`);
		if (entry > maximum || entry < minimum || (entry === minimum && !allowMinimum)) throw new UnityError("invalid_input", `${key} is outside the allowed range.`);
		return entry;
	});
}

function launchEditor(executable, args, { root, env, timeoutMs, signal }) {
	return new Promise((resolvePromise) => {
		let child;
		let settled = false;
		let timedOut = false;
		let aborted = false;
		let spawnError = null;
		const finish = (code, exitSignal) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolvePromise({ code, exitSignal, timedOut, aborted, spawnError });
		};
		const onAbort = () => {
			aborted = true;
			child?.kill("SIGKILL");
		};
		const timer = setTimeout(() => {
			timedOut = true;
			child?.kill("SIGKILL");
		}, timeoutMs);
		if (signal?.aborted) {
			aborted = true;
			finish(null, null);
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			child = spawn(executable, args, { cwd: root, env: { ...process.env, ...env }, stdio: "ignore", windowsHide: true });
		} catch (error) {
			spawnError = error;
			finish(null, null);
			return;
		}
		child.once("error", (error) => {
			spawnError = error;
			finish(null, null);
		});
		child.once("close", (code, exitSignal) => finish(code, exitSignal));
	});
}

function removeKnownFile(path) {
	try {
		if (lstatSync(path).isFile()) unlinkSync(path);
	} catch {}
}

export async function runUnityAction({ workspaceRoot = process.cwd(), env = process.env, platform = process.platform, projectPath = ".", action, params = {}, timeoutMs = 180000, signal } = {}) {
	const prerequisites = editorPrerequisites({ env, platform, workspaceRoot, projectPath });
	if (action !== "inspect_scene" && action !== "create_primitive") throw new UnityError("invalid_action", "Supported Unity actions are inspect_scene and create_primitive.");
	let request;
	if (action === "inspect_scene") {
		const scene = sceneLocation(prerequisites.root, params.scene_path, true);
		request = { action, scene: scene.relative };
	} else {
		const primitive = typeof params.primitive === "string" ? params.primitive.toUpperCase() : "";
		if (!PRIMITIVES.has(primitive)) throw new UnityError("invalid_input", "primitive must be CUBE, SPHERE, CAPSULE, CYLINDER, PLANE or QUAD.");
		const name = params.name;
		if (typeof name !== "string" || !NAME_PATTERN.test(name)) throw new UnityError("invalid_input", "name must be 1 to 64 letters, digits, spaces, dots, underscores or hyphens, starting with a letter or digit.");
		const position = numericVector(params.position ?? [0, 0, 0], "position", -10000, 10000, true);
		const scale = numericVector(params.scale ?? [1, 1, 1], "scale", 0, 1000, false);
		const scene = sceneLocation(prerequisites.root, params.scene_path, false);
		request = { action, scene: scene.relative, primitive, name, position, scale };
	}
	const tempRoot = join(prerequisites.workspace, "tmp", "pi-agent-unity");
	const runDirectory = join(tempRoot, randomUUID());
	const requestPath = join(runDirectory, "request.json");
	const responsePath = join(runDirectory, "response.json");
	const logPath = join(runDirectory, "editor.log");
	mkdirSync(runDirectory, { recursive: true, mode: 0o700 });
	writeFileSync(requestPath, JSON.stringify(request), { encoding: "utf8", mode: 0o600 });
	const args = [
		"-batchmode",
		"-quit",
		"-nographics",
		"-projectPath",
		prerequisites.root,
		"-executeMethod",
		"PiAgent.UnityBridge.Run",
		"-piAgentRequest",
		requestPath,
		"-piAgentResponse",
		responsePath,
		"-logFile",
		logPath,
	];
	try {
		const outcome = await launchEditor(prerequisites.executable, args, { root: prerequisites.root, env, timeoutMs, signal });
		if (outcome.timedOut) throw new UnityError("editor_timeout", `Unity Editor did not finish the ${action} action within ${timeoutMs} ms.`);
		if (outcome.aborted) throw new UnityError("aborted", "The Unity Editor action was cancelled.");
		if (outcome.spawnError) throw new UnityError(outcome.spawnError.code === "ENOENT" ? "missing_editor" : "editor_failed", `Unity Editor could not be launched: ${outcome.spawnError.code || "spawn error"}.`);
		let response = null;
		try {
			const parsed = JSON.parse(readFileSync(responsePath, "utf8"));
			if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) response = parsed;
		} catch {}
		if (response) {
			if (response.ok === true && outcome.code === 0) {
				return { ...response, action, projectPath: prerequisites.root, editorVersion: prerequisites.editorVersion };
			}
			if (response.ok === false) {
				const code = typeof response.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(response.code) ? response.code : "editor_action_failed";
				throw new UnityError(code, typeof response.message === "string" && response.message.trim() !== "" ? response.message : "Unity Editor rejected the action.");
			}
		}
		const exit = outcome.code === null ? `signal ${outcome.exitSignal || "unknown"}` : `code ${outcome.code}`;
		throw new UnityError("editor_failed", `Unity Editor exited with ${exit} without a successful bridge response.`);
	} finally {
		removeKnownFile(requestPath);
		removeKnownFile(responsePath);
		removeKnownFile(logPath);
		try {
			rmdirSync(runDirectory);
		} catch {}
		try {
			rmdirSync(tempRoot);
		} catch {}
	}
}

export async function inspectUnityScene({ scenePath, projectPath = ".", workspaceRoot = process.cwd(), env = process.env, platform = process.platform, timeoutMs, signal } = {}) {
	return await runUnityAction({ workspaceRoot, env, platform, projectPath, action: "inspect_scene", params: { scene_path: scenePath }, timeoutMs, signal });
}

export async function createUnityPrimitive({ scenePath, primitive, name, position, scale, projectPath = ".", workspaceRoot = process.cwd(), env = process.env, platform = process.platform, timeoutMs, signal } = {}) {
	return await runUnityAction({
		workspaceRoot,
		env,
		platform,
		projectPath,
		action: "create_primitive",
		params: { scene_path: scenePath, primitive, name, position, scale },
		timeoutMs,
		signal,
	});
}
