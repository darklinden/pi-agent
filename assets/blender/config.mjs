import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { resolveBlenderPaths } from "./home.mjs";
import { clampVirtualGuiLimit, VIRTUAL_GUI_DEFAULT_MAX } from "./display/limits.mjs";

export const DEFAULT_GATEWAY_PORT = 29877;
export const DEFAULT_ADDON_HOST = "127.0.0.1";
export const DEFAULT_ADDON_PORT = 9876;
export const DEFAULT_WORKER_PORT = 9879;
export const DEFAULT_LAUNCH_AGENT_URL = "http://127.0.0.1:9878";
export const DEFAULT_LEASE_TTL_MS = 600000;
export const DEFAULT_HOLDER = "pi-blender";
export const DEFAULT_VISION_MODEL = "yolov5n";
export const HOST_FEATURES = ["settings.runtime", "settings.engine", "settings.capture", "settings.diagnostics", "reload"];
const ENGINE_CHOICES = ["", "eevee", "cycles", "workbench"];
const SHADING_CHOICES = ["WIREFRAME", "SOLID", "MATERIAL", "RENDERED"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function clone(value) {
	if (Array.isArray(value)) return value.map(clone);
	if (isRecord(value)) {
		const out = {};
		for (const [key, item] of Object.entries(value)) if (!DANGEROUS_KEYS.has(key)) out[key] = clone(item);
		return out;
	}
	return value;
}

function envString(env, name) {
	const value = env[name];
	return typeof value === "string" ? value.trim() : "";
}

function nonEmpty(value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : "";
}

function parsePort(value) {
	const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
	return Number.isInteger(number) && number >= 1 && number <= 65535 ? number : null;
}

function parsePositiveNumber(value) {
	const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
	return Number.isFinite(number) && number > 0 ? number : null;
}

function readLayer(file, id, warnings, explicit) {
	const absolute = resolve(file);
	let raw;
	try {
		raw = readFileSync(absolute, "utf8");
	} catch (error) {
		if (explicit && error.code === "ENOENT") warnings.push(`PIA_BLENDER_CONFIG file does not exist: ${absolute}`);
		return null;
	}
	try {
		const parsed = JSON.parse(raw);
		if (!isRecord(parsed)) {
			warnings.push(`Blender config layer ${id}:${absolute} is not a JSON object and was ignored`);
			return null;
		}
		return { id, path: absolute, label: `file:${absolute}`, priority: id === "file" ? 3 : id === "pin" ? 2 : 1, cfg: parsed };
	} catch (error) {
		warnings.push(`Blender config layer ${id}:${absolute} is not valid JSON and was ignored: ${error.message}`);
		return null;
	}
}

function mergeRecord(target, source, prefix, label, sources) {
	for (const [key, value] of Object.entries(source)) {
		if (DANGEROUS_KEYS.has(key)) continue;
		const path = prefix ? `${prefix}.${key}` : key;
		if (isRecord(value) && isRecord(target[key])) {
			mergeRecord(target[key], value, path, label, sources);
			continue;
		}
		target[key] = clone(value);
		if (!isRecord(value)) sources[path] = label;
		else {
			delete sources[path];
			for (const existing of Object.keys(sources)) if (existing.startsWith(`${path}.`)) delete sources[existing];
			for (const [childKey, childValue] of Object.entries(value)) {
				if (DANGEROUS_KEYS.has(childKey)) continue;
				if (!isRecord(childValue)) sources[`${path}.${childKey}`] = label;
			}
		}
	}
}

function configuredFileLayers(paths, projectRoot, env, warnings) {
	const candidates = [];
	const home = readLayer(paths.configFile, "home", warnings, false);
	if (home) candidates.push(home);
	const pinFile = join(projectRoot, "dsh-blender.config.json");
	if (existsSync(pinFile)) {
		const pin = readLayer(pinFile, "pin", warnings, false);
		if (pin) candidates.push(pin);
	}
	const explicitValue = envString(env, "PIA_BLENDER_CONFIG");
	if (explicitValue) {
		const explicit = readLayer(explicitValue, "file", warnings, true);
		if (explicit) candidates.push(explicit);
	}
	const unique = new Map();
	for (const layer of candidates) {
		const previous = unique.get(layer.path);
		if (!previous || layer.priority > previous.priority) unique.set(layer.path, layer);
	}
	return [...unique.values()].sort((left, right) => left.priority - right.priority);
}

export function engineDefaultFrom(config) {
	const raw = isRecord(config.engine) ? config.engine.default ?? config.engineDefault : config.engineDefault;
	const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	const alias = text === "blender_eevee" || text === "blender_eevee_next" ? "eevee" : text;
	return ENGINE_CHOICES.includes(alias) ? alias : "";
}

export function captureDefaultsFrom(config) {
	const raw = isRecord(config.capture) ? config.capture : {};
	const shadingText = typeof raw.shading === "string" ? raw.shading.trim().toUpperCase() : "";
	return {
		overlays: typeof raw.overlays === "boolean" ? raw.overlays : null,
		background: typeof raw.background === "boolean" ? raw.background : true,
		colorManagement: typeof (raw.colorManagement ?? raw.color_management) === "boolean" ? (raw.colorManagement ?? raw.color_management) : true,
		shading: SHADING_CHOICES.includes(shadingText) ? shadingText : null,
	};
}

export function diagnosticsDefaultsFrom(config) {
	const raw = isRecord(config.diagnostics) ? config.diagnostics : {};
	const probe = raw.readbackProbe ?? raw.readback_probe;
	return { readback_probe: probe === "always" ? "always" : "once", timings: typeof raw.timings === "boolean" ? raw.timings : false };
}

export function featuresListFrom(config) {
	const raw = config.features;
	const extra = Array.isArray(raw)
		? raw.filter((item) => typeof item === "string")
		: isRecord(raw) && Array.isArray(raw.supported)
			? raw.supported.filter((item) => typeof item === "string")
			: [];
	return [...new Set([...HOST_FEATURES, ...extra])].sort();
}

function safeList(root) {
	try {
		return readdirSync(root);
	} catch {
		return [];
	}
}

export function detectBlenderExecutable(options = {}) {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const homedir = options.homedir ?? os.homedir();
	const exists = options.exists ?? existsSync;
	const list = options.listDir ?? safeList;
	const candidates = [];
	if (platform === "darwin") {
		for (const base of ["/Applications", join(homedir, "Applications")]) {
			for (const directory of list(base)) {
				if (/^Blender.*\.app$/i.test(directory)) candidates.push({ exe: join(base, directory, "Contents/MacOS/Blender"), from: "auto:install" });
			}
			candidates.push({ exe: join(base, "Blender.app/Contents/MacOS/Blender"), from: "auto:install" });
		}
	} else if (platform === "win32") {
		const roots = [nonEmpty(env.ProgramFiles) || "C:\\Program Files", nonEmpty(env["ProgramFiles(x86)"]), nonEmpty(env.ProgramW6432)].filter(Boolean);
		for (const root of roots) {
			const foundation = join(root, "Blender Foundation");
			for (const directory of list(foundation)) {
				if (/^Blender/i.test(directory)) candidates.push({ exe: join(foundation, directory, "blender.exe"), from: "auto:install" });
			}
			candidates.push({ exe: join(foundation, "Blender/blender.exe"), from: "auto:install" });
		}
	} else {
		for (const candidate of ["/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender", "/opt/blender/blender"]) {
			candidates.push({ exe: candidate, from: "auto:install" });
		}
	}
	for (const candidate of candidates) if (exists(candidate.exe)) return candidate;
	try {
		const command = platform === "win32" ? "where.exe" : "which";
		const output = spawnSync(command, ["blender"], { encoding: "utf8", timeout: 5000, env, stdio: ["ignore", "pipe", "ignore"] });
		if (output.status === 0) {
			const first = output.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
			if (first) return { exe: first, from: "auto:path" };
		}
	} catch {}
	return { exe: null, from: "not-found" };
}

function sourceLabelForFile(sources, key, layers) {
	const label = sources[key];
	if (typeof label !== "string" || !label.startsWith("file:")) return null;
	const path = label.slice(5);
	const layer = layers.find((candidate) => candidate.path === path);
	if (!layer) return "config:file";
	return `config:${layer.id}`;
}

export function loadBlenderConfig(options = {}) {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const homedir = options.homedir ?? os.homedir();
	const cwd = resolve(options.cwd ?? process.cwd());
	const projectRoot = resolve(options.projectRoot ?? process.env.PIA_BLENDER_ROOT ?? process.cwd());
	const paths = resolveBlenderPaths(options.agentDir ?? env.PI_CODING_AGENT_DIR);
	const warnings = [];
	const layers = configuredFileLayers(paths, projectRoot, env, warnings);
	const merged = {};
	const sources = {};
	for (const layer of layers) mergeRecord(merged, layer.cfg, "", layer.label, sources);
	const pluginRaw = envString(env, "PIA_BLENDER_PLUGIN_CONFIG");
	if (pluginRaw) {
		try {
			const parsed = JSON.parse(pluginRaw);
			if (isRecord(parsed)) mergeRecord(merged, parsed, "", "plugin:PIA_BLENDER_PLUGIN_CONFIG", sources);
			else warnings.push("PIA_BLENDER_PLUGIN_CONFIG is not a JSON object and was ignored");
		} catch (error) {
			warnings.push(`PIA_BLENDER_PLUGIN_CONFIG is not valid JSON and was ignored: ${error.message.slice(0, 160)}`);
		}
	}

	let gatewayPort = null;
	let gatewaySource = "default";
	const envGateway = envString(env, "PIA_BLENDER_GATEWAY_PORT");
	if (envGateway) {
		const port = parsePort(envGateway);
		if (port !== null) {
			gatewayPort = port;
			gatewaySource = "env:PIA_BLENDER_GATEWAY_PORT";
		} else warnings.push(`PIA_BLENDER_GATEWAY_PORT must be an integer 1-65535; got ${envGateway}`);
	}
	const envHttp = envString(env, "PIA_BLENDER_HTTP_PORT");
	if (gatewayPort === null && envHttp) {
		const port = parsePort(envHttp);
		if (port !== null) {
			gatewayPort = port;
			gatewaySource = "env:PIA_BLENDER_HTTP_PORT";
		} else warnings.push(`PIA_BLENDER_HTTP_PORT must be an integer 1-65535; got ${envHttp}`);
	}
	if (gatewayPort === null) {
		for (const key of ["gatewayPort", "httpPort"]) {
			if (merged[key] === undefined) continue;
			const port = parsePort(merged[key]);
			if (port !== null) {
				gatewayPort = port;
				gatewaySource = sources[key] ?? "file";
				break;
			}
			warnings.push(`Blender config ${key} must be an integer 1-65535; got ${JSON.stringify(merged[key])}`);
		}
	}
	if (gatewayPort === null) gatewayPort = DEFAULT_GATEWAY_PORT;

	const envAddonHost = envString(env, "PIA_BLENDER_ADDON_HOST");
	const envAddonPort = envString(env, "PIA_BLENDER_ADDON_PORT");
	let addonPort = envAddonPort ? parsePort(envAddonPort) : null;
	if (envAddonPort && addonPort === null) warnings.push(`PIA_BLENDER_ADDON_PORT must be an integer 1-65535; got ${envAddonPort}`);
	if (addonPort === null) addonPort = parsePort(merged.addonPort) ?? DEFAULT_ADDON_PORT;
	const envWorkerPort = envString(env, "PIA_BLENDER_WORKER_PORT");
	let workerPort = envWorkerPort ? parsePort(envWorkerPort) : null;
	if (envWorkerPort && workerPort === null) warnings.push(`PIA_BLENDER_WORKER_PORT must be an integer 1-65535; got ${envWorkerPort}`);
	if (workerPort === null) workerPort = parsePort(merged.workerPort) ?? DEFAULT_WORKER_PORT;

	const envLease = envString(env, "PIA_BLENDER_LEASE_TTL_MS");
	let leaseTtlMs = envLease ? parsePositiveNumber(envLease) : null;
	if (envLease && leaseTtlMs === null) warnings.push(`PIA_BLENDER_LEASE_TTL_MS must be a positive number; got ${envLease}`);
	if (leaseTtlMs === null) leaseTtlMs = parsePositiveNumber(merged.leaseTtlMs) ?? DEFAULT_LEASE_TTL_MS;

	const holder = envString(env, "PIA_BLENDER_HOLDER") || nonEmpty(merged.holder) || DEFAULT_HOLDER;
	const launchAgentUrl = envString(env, "PIA_BLENDER_LAUNCH_AGENT_URL") || nonEmpty(merged.launchAgentUrl) || DEFAULT_LAUNCH_AGENT_URL;

	let blenderExe = null;
	let blenderExeSource = "not-found";
	const envExe = envString(env, "PIA_BLENDER_EXE");
	if (envExe) {
		blenderExe = envExe;
		blenderExeSource = "env:PIA_BLENDER_EXE";
	} else if (nonEmpty(merged.blenderExe)) {
		blenderExe = nonEmpty(merged.blenderExe);
		blenderExeSource = sourceLabelForFile(sources, "blenderExe", layers) ?? "config:plugin";
	} else {
		const detected = (options.detectBlender ?? detectBlenderExecutable)({ env, platform, homedir });
		blenderExe = detected.exe;
		blenderExeSource = detected.from;
	}

	const workDirValue = envString(env, "PIA_BLENDER_WORKDIR") || nonEmpty(merged.workDir);
	if (envString(env, "PIA_BLENDER_WORKDIR")) warnings.push("PIA_BLENDER_WORKDIR is deprecated; persistent data stays in pi-home/pi-blender");
	const workDir = workDirValue ? resolve(cwd, workDirValue) : paths.stateDir;

	let guardRoot = cwd;
	let guardRootSource = "cwd";
	for (const [name, key] of [
		["PIA_WORKSPACE", null],
		["PIA_BLENDER_GUARD_ROOT", null],
		["PIA_BLENDER_WORKSPACE", null],
	]) {
		const value = envString(env, name);
		if (!value) continue;
		guardRoot = resolve(cwd, value);
		guardRootSource = `env:${name}`;
		break;
	}
	if (guardRootSource === "cwd") {
		for (const key of ["guardRoot", "workspaceRoot"]) {
			if (!nonEmpty(merged[key])) continue;
			guardRoot = resolve(cwd, merged[key]);
			guardRootSource = sources[key] ?? "file";
			break;
		}
	}

	let visionBackend = "yolov5";
	if (isRecord(merged.vision) && typeof merged.vision.backend === "string" && merged.vision.backend !== "yolov5") {
		warnings.push(`Blender vision backend ${merged.vision.backend} is not supported; YOLOv5 remains the only backend`);
	}
	const visionModel = envString(env, "PIA_BLENDER_VISION_MODEL") || nonEmpty(merged.vision?.model) || nonEmpty(merged.visionModel) || DEFAULT_VISION_MODEL;

	const fileConfig = clone(merged);
	const featureText = (value) => {
		if (typeof value === "string") return value.trim();
		if (typeof value === "number" || typeof value === "boolean") return String(value);
		return "";
	};
	const fileVirtualGui = featureText(merged.features?.virtualGui);
	const envVirtualGui = envString(env, "PIA_BLENDER_VIRTUAL_GUI");
	const virtualGui = envVirtualGui || fileVirtualGui;
	const virtualGuiSource = envVirtualGui ? "env:PIA_BLENDER_VIRTUAL_GUI" : fileVirtualGui ? sources["features.virtualGui"] ?? "file" : "default";
	const envVirtualGuiMax = envString(env, "PIA_BLENDER_VIRTUAL_GUI_MAX");
	const acceptsVirtualGuiMax = (value) => {
		const number = Number(value);
		return Number.isFinite(number) && number >= 1;
	};
	const fileVirtualGuiMax = merged.features?.virtualGuiMax;
	const virtualGuiMax = clampVirtualGuiLimit(fileVirtualGuiMax, VIRTUAL_GUI_DEFAULT_MAX);
	const envVirtualGuiMaxAccepted = envVirtualGuiMax !== "" && acceptsVirtualGuiMax(envVirtualGuiMax);
	const effectiveVirtualGuiMax = envVirtualGuiMaxAccepted ? clampVirtualGuiLimit(envVirtualGuiMax, virtualGuiMax) : virtualGuiMax;
	const virtualGuiMaxSource = envVirtualGuiMaxAccepted
		? "env:PIA_BLENDER_VIRTUAL_GUI_MAX"
		: acceptsVirtualGuiMax(fileVirtualGuiMax)
			? sources["features.virtualGuiMax"] ?? "file"
			: "default";
	const effectiveSources = {
		...sources,
		gatewayPort: gatewaySource,
		leaseTtlMs: envLease && leaseTtlMs !== null ? "env:PIA_BLENDER_LEASE_TTL_MS" : sources.leaseTtlMs ?? "default",
		holder: envString(env, "PIA_BLENDER_HOLDER") ? "env:PIA_BLENDER_HOLDER" : sources.holder ?? "default",
		blenderExe: blenderExe ? blenderExeSource : "not-found",
		guardRoot: guardRootSource,
	};
	const configFile = layers.length > 0 ? layers[layers.length - 1].path : null;
	const config = {
		gatewayPort,
		httpPort: gatewayPort,
		addonHost: envAddonHost || nonEmpty(merged.addonHost) || DEFAULT_ADDON_HOST,
		addonPort,
		workerPort,
		launchAgentUrl,
		holder,
		leaseTtlMs,
		blenderExe,
		blenderExeSource,
		workDir,
		guardRoot,
		engineDefault: engineDefaultFrom(fileConfig),
		capture: captureDefaultsFrom(fileConfig),
		diagnostics: diagnosticsDefaultsFrom(fileConfig),
		vision: { backend: visionBackend, model: visionModel, autoDownload: false },
		features: {
			virtualGui,
			source: virtualGuiSource,
			virtualGuiMax: effectiveVirtualGuiMax,
			virtualGuiMaxSource,
		},
		fileConfig,
		projectRoot,
		cwd,
		platform,
		home: { ...paths, source: "pi-home/pi-blender" },
		source: {
			configFile,
			layers: layers.map(({ id, path, label }) => ({ id, path, label })),
			sources: effectiveSources,
			home: { agentDir: paths.home, stateDir: paths.stateDir, source: "pi-home/pi-blender" },
			env: {
				PIA_BLENDER_CONFIG: env.PIA_BLENDER_CONFIG ? "<set>" : null,
				PIA_BLENDER_EXE: env.PIA_BLENDER_EXE ? "<set>" : null,
				PIA_BLENDER_GATEWAY_PORT: env.PIA_BLENDER_GATEWAY_PORT ? "<set>" : null,
				PIA_BLENDER_PLUGIN_CONFIG: env.PIA_BLENDER_PLUGIN_CONFIG ? "<set>" : null,
				PIA_BLENDER_VIRTUAL_GUI: env.PIA_BLENDER_VIRTUAL_GUI ? "<set>" : null,
				PIA_BLENDER_VIRTUAL_GUI_MAX: env.PIA_BLENDER_VIRTUAL_GUI_MAX ? "<set>" : null,
				PIA_HIDDEN_DESKTOP_HELPER: env.PIA_HIDDEN_DESKTOP_HELPER ? "<set>" : null,
				PIA_WORKSPACE: env.PIA_WORKSPACE ? "<set>" : null,
			},
		},
		warnings,
	};
	if (env.PIA_DRY_RUN) config.dryRun = true;
	return config;
}
