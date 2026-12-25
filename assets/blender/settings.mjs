import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { captureDefaultsFrom, diagnosticsDefaultsFrom, featuresListFrom } from "./config.mjs";
import { isPlainObject } from "./protocol.mjs";

export const PYTHON_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "python");
export const PY_PACKAGE_DIR = join(PYTHON_ROOT, "dsh_blender_runtime");
const VERSION_PATTERN = /^__version__\s*=\s*["']([^"'\s]+)["']\s*$/m;

export function settingsFormOf(root) {
	if (/^[A-Za-z]:[\\/]/.test(root)) return "drive";
	if (root.startsWith("\\\\")) return "unc";
	return "posix";
}

function readVersion(file) {
	try {
		const match = VERSION_PATTERN.exec(readFileSync(file, "utf8"));
		return match ? match[1] : "";
	} catch {
		return "";
	}
}

function hashFile(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function walkPython(packageDir) {
	const out = [];
	const visit = (directory, prefix) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			if (entry.name === "__pycache__") continue;
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
			const full = join(directory, entry.name);
			if (entry.isDirectory()) visit(full, relative);
			else if (entry.isFile() && entry.name.endsWith(".py")) out.push(relative);
		}
	};
	visit(packageDir, "");
	return out.sort();
}

export function buildManifest(packageDir = PY_PACKAGE_DIR) {
	const started = Date.now();
	const manifest = {};
	const versions = {};
	let files;
	try {
		files = walkPython(packageDir);
	} catch {
		return { manifest, versions, manifest_ms: Date.now() - started };
	}
	for (const key of files) {
		const file = join(packageDir, ...key.split("/"));
		try {
			manifest[key] = hashFile(file);
		} catch {
			continue;
		}
		const version = readVersion(file);
		if (version) {
			const parts = key.split("/");
			const name = parts[parts.length - 1] === "__init__.py" && parts.length > 1 ? parts[parts.length - 2] : parts[parts.length - 1].slice(0, -3);
			versions[name] = version;
		}
	}
	return { manifest, versions, manifest_ms: Date.now() - started };
}

function envSettings(options) {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const wsl = platform === "linux" && Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
	const osName = platform === "darwin" ? "macos" : platform === "win32" ? "windows" : wsl ? "wsl" : "linux";
	return { os: osName, distro: env.WSL_DISTRO_NAME || "Ubuntu", home: options.homedir ?? process.env.HOME ?? "" };
}

export function toBlenderPath(hostPath, options = {}) {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	if (platform !== "linux") return hostPath;
	const windowsExe = typeof options.blenderExe === "string" && (/^[A-Za-z]:[\\/]/.test(options.blenderExe) || options.blenderExe.includes("\\"));
	const mount = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(hostPath);
	if (mount) return `${mount[1].toUpperCase()}:\\${(mount[2] ?? "").replace(/\//g, "\\")}`;
	if (windowsExe || env.WSL_DISTRO_NAME || env.WSL_INTEROP) {
		const distro = env.WSL_DISTRO_NAME || "Ubuntu";
		return `\\\\wsl.localhost\\${distro}\\${hostPath.replace(/^\/+/, "").replace(/\//g, "\\")}`;
	}
	return hostPath;
}

function compactCapture(value) {
	const out = {};
	if (value.overlays !== null) out.overlays = value.overlays;
	if (value.shading !== null) out.shading = value.shading;
	out.background = value.background;
	out.color_management = value.colorManagement;
	return out;
}

export function buildSettings(runtime) {
	const root = runtime.pythonRoot ?? PYTHON_ROOT;
	const packageDir = join(root, "dsh_blender_runtime");
	const built = buildManifest(packageDir);
	const mapped = toBlenderPath(root, { platform: runtime.platform, env: runtime.env, blenderExe: runtime.config.blenderExe });
	const settings = {
		runtime: {
			root: mapped,
			form: settingsFormOf(mapped),
			manifest: built.manifest,
			versions: built.versions,
			manifest_ms: built.manifest_ms,
		},
		env: envSettings(runtime),
		engine: { default: runtime.config.engineDefault },
		capture: compactCapture(runtime.config.capture ?? captureDefaultsFrom(runtime.config.fileConfig ?? {})),
		diagnostics: runtime.config.diagnostics ?? diagnosticsDefaultsFrom(runtime.config.fileConfig ?? {}),
		features: featuresListFrom(runtime.config.fileConfig ?? {}),
	};
	return { settings, packageDir };
}

export function validateSettings(value) {
	if (!isPlainObject(value)) return { ok: false, code: "invalid_field", key: "settings", message: "settings must be an object" };
	const runtime = value.runtime;
	if (!isPlainObject(runtime)) return { ok: false, code: "missing_field", key: "settings.runtime", message: "settings.runtime is required" };
	if (typeof runtime.root !== "string" || runtime.root.trim() === "") return { ok: false, code: "invalid_field", key: "settings.runtime.root", message: "runtime.root must be a non-empty string" };
	if (!["posix", "drive", "unc"].includes(runtime.form)) return { ok: false, code: "invalid_field", key: "settings.runtime.form", message: "runtime.form must be posix, drive or unc" };
	if (!isPlainObject(runtime.manifest) || Object.values(runtime.manifest).some((item) => typeof item !== "string")) return { ok: false, code: "invalid_field", key: "settings.runtime.manifest", message: "runtime.manifest must be a string map" };
	if (!isPlainObject(runtime.versions) || Object.values(runtime.versions).some((item) => typeof item !== "string")) return { ok: false, code: "invalid_field", key: "settings.runtime.versions", message: "runtime.versions must be a string map" };
	if (typeof runtime.manifest_ms !== "number" || runtime.manifest_ms < 0) return { ok: false, code: "invalid_field", key: "settings.runtime.manifest_ms", message: "runtime.manifest_ms must be non-negative" };
	if (!isPlainObject(value.env) || !["windows", "wsl", "macos", "linux"].includes(value.env.os) || typeof value.env.distro !== "string" || typeof value.env.home !== "string") return { ok: false, code: "invalid_field", key: "settings.env", message: "settings.env is invalid" };
	if (!isPlainObject(value.engine) || typeof value.engine.default !== "string") return { ok: false, code: "invalid_field", key: "settings.engine", message: "settings.engine is invalid" };
	if (!isPlainObject(value.capture)) return { ok: false, code: "invalid_field", key: "settings.capture", message: "settings.capture is invalid" };
	if (!isPlainObject(value.diagnostics)) return { ok: false, code: "invalid_field", key: "settings.diagnostics", message: "settings.diagnostics is invalid" };
	if (!Array.isArray(value.features) || value.features.some((item) => typeof item !== "string")) return { ok: false, code: "invalid_field", key: "settings.features", message: "settings.features is invalid" };
	return { ok: true, settings: value };
}

function numberField(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function stringArray(value) {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return null;
	return value.slice();
}

function staleEntries(value) {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return null;
	const out = [];
	for (const item of value) {
		if (!isPlainObject(item) || typeof item.key !== "string" || typeof item.disk !== "string" || typeof item.loaded !== "string" || !item.key) return null;
		out.push({ key: item.key, disk: item.disk, loaded: item.loaded });
	}
	return out;
}

function recordOfStrings(value) {
	if (!isPlainObject(value)) return null;
	const out = {};
	for (const [key, item] of Object.entries(value)) {
		if (typeof item !== "string") return null;
		out[key] = item;
	}
	return out;
}

function failuresOf(value) {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return null;
	const out = [];
	for (const item of value) {
		if (!isPlainObject(item) || typeof item.key !== "string" || typeof item.error !== "string") return null;
		out.push({ key: item.key, error: item.error });
	}
	return out;
}

export function validateSettingsAck(value) {
	if (!isPlainObject(value)) return { ok: false, message: "settings_ack 必须是 JSON 对象。" };
	const raw = value;
	const applied = stringArray(raw.applied);
	const pending = stringArray(raw.pending);
	const loaded = recordOfStrings(raw.loaded_versions);
	const failed = failuresOf(raw.failed);
	const runtime = raw.runtime;
	if (!applied) return { ok: false, message: "settings_ack.applied 必须是字符串数组。" };
	if (!pending) return { ok: false, message: "settings_ack.pending 必须是字符串数组。" };
	if (!loaded) return { ok: false, message: "settings_ack.loaded_versions 必须是字符串表。" };
	if (!failed) return { ok: false, message: "settings_ack.failed 必须是 {key,error} 数组。" };
	if (!isPlainObject(runtime)) return { ok: false, message: "settings_ack.runtime 必须是对象。" };
	if (typeof runtime.root !== "string" || runtime.root.trim() === "") return { ok: false, message: "settings_ack.runtime.root 必须是非空字符串。" };
	if (!["posix", "drive", "unc"].includes(runtime.form)) return { ok: false, message: "settings_ack.runtime.form 必须是 posix / drive / unc。" };
	const stale = staleEntries(runtime.stale_tree);
	if (stale === null) return { ok: false, message: "settings_ack.runtime.stale_tree 必须是 {key,disk,loaded} 表。" };
	const mismatch = stringArray(runtime.manifest_mismatch);
	if (!mismatch) return { ok: false, message: "settings_ack.runtime.manifest_mismatch 必须是字符串数组。" };
	if (numberField(runtime.manifest_ms) === undefined) return { ok: false, message: "settings_ack.runtime.manifest_ms 必须是 ≥ 0 的数字。" };
	if (numberField(runtime.import_ms) === undefined) return { ok: false, message: "settings_ack.runtime.import_ms 必须是 ≥ 0 的数字。" };
	const ignoredRaw = raw.ignored === undefined ? [] : raw.ignored;
	const blockedRaw = raw.blocked === undefined ? [] : raw.blocked;
	if (!Array.isArray(ignoredRaw)) return { ok: false, message: "settings_ack.ignored 必须是数组。" };
	if (!Array.isArray(blockedRaw)) return { ok: false, message: "settings_ack.blocked 必须是数组。" };
	const ignored = [];
	for (const item of ignoredRaw) {
		if (!isPlainObject(item) || typeof item.key !== "string" || typeof item.reason !== "string") return { ok: false, message: "settings_ack.ignored 项必须是 {key,reason}。" };
		ignored.push({ key: item.key, reason: item.reason });
	}
	const blocked = [];
	for (const item of blockedRaw) {
		if (!isPlainObject(item) || typeof item.key !== "string" || typeof item.by !== "string") return { ok: false, message: "settings_ack.blocked 项必须是 {key,by}。" };
		blocked.push({ key: item.key, by: item.by });
	}
	return {
		ok: true,
		ack: {
			applied,
			pending,
			ignored,
			failed,
			blocked,
			runtime: {
				root: runtime.root,
				form: runtime.form,
				manifest_mismatch: mismatch,
				...(stale.length ? { stale_tree: stale } : {}),
				manifest_ms: runtime.manifest_ms,
				import_ms: runtime.import_ms,
			},
			loaded_versions: loaded,
		},
	};
}

export function validateSettingsUpdateAck(value) {
	if (!isPlainObject(value)) return { ok: false, message: "settings_update_ack 必须是 JSON 对象。" };
	const applied = stringArray(value.applied);
	if (!applied) return { ok: false, message: "settings_update_ack.applied 必须是字符串数组。" };
	const failed = failuresOf(value.failed);
	if (!failed) return { ok: false, message: "settings_update_ack.failed 必须是 {key,error} 数组。" };
	let loaded;
	if (value.loaded_versions !== undefined) {
		loaded = recordOfStrings(value.loaded_versions);
		if (!loaded) return { ok: false, message: "settings_update_ack.loaded_versions 必须是字符串表。" };
	}
	const revision = numberField(value.settings_rev) ?? 0;
	const epoch = numberField(value.epoch) ?? 0;
	return { ok: true, ack: { applied, failed, ...(loaded ? { loaded_versions: loaded } : {}), settings_rev: revision, epoch } };
}

export function settingsViewOf(ack, epoch = 0) {
	return {
		settings_rev: 0,
		epoch,
		root: ack.runtime.root,
		form: ack.runtime.form,
		manifest_mismatch: ack.runtime.manifest_mismatch,
		stale_tree: (ack.runtime.stale_tree || []).slice(),
		manifest_ms: ack.runtime.manifest_ms,
		import_ms: ack.runtime.import_ms,
		applied: ack.applied.slice(),
		pending: ack.pending.slice(),
		ignored: ack.ignored.slice(),
		failed: ack.failed.slice(),
		blocked: ack.blocked.slice(),
		loaded_versions: { ...ack.loaded_versions },
		updated_at: 0,
	};
}

export function mergeSettings(view, update) {
	for (const key of update.applied) if (!view.applied.includes(key)) view.applied.push(key);
	view.pending = view.pending.filter((key) => !update.applied.includes(key));
	for (const failure of update.failed) if (!view.failed.some((item) => item.key === failure.key)) view.failed.push(failure);
	if (update.loaded_versions) view.loaded_versions = { ...update.loaded_versions };
	view.updated_at = Date.now();
}
