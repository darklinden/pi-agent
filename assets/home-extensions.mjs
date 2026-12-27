#!/usr/bin/env node

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));

const SUBAGENT_AGENTS = ["planner", "reviewer", "scout", "worker"];
const SUBAGENT_PROMPTS = ["implement", "implement-and-review", "scout-and-plan"];
const SUBAGENT_RUNTIME_FILES = [
	"assets/subagent/agents.ts",
	"assets/subagent/LICENSE",
	"assets/subagent/NOTICE.md",
	...SUBAGENT_AGENTS.map((name) => `assets/subagent/agents/${name}.md`),
	...SUBAGENT_PROMPTS.map((name) => `assets/subagent/prompts/${name}.md`),
];
const RETIRED_MANAGED_SOURCE_PATHS = ["third-party/narumiruna-pi-extensions/packages/pi-plan-mode/src/index.ts"];

const SHARED_EXTENSIONS = [
	{
		id: "permission",
		role: "permission",
		linkName: "00-pi-permission.ts",
		source: "assets/pi-permission.ts",
	},
	{
		id: "plan-mode",
		role: "plan-mode",
		linkName: "10-pi-plan-mode.ts",
		source: "assets/plan-mode/index.ts",
		runtimeDependencies: ["assets/plan-mode/utils.ts", "assets/plan-mode/LICENSE", "assets/plan-mode/NOTICE.md"],
	},
	{
		id: "sandbox",
		role: "sandbox",
		linkName: "20-pi-sandbox.ts",
		source: "third-party/yandy-pi-packages/pi-sandbox/index.ts",
	},
	{
		id: "token-speed",
		role: "capability",
		linkName: "25-pi-tps.ts",
		source: "assets/pi-tps.ts",
	},
	{
		id: "subagent",
		role: "capability",
		linkName: "40-pi-subagent.ts",
		source: "assets/subagent/index.ts",
		runtimeDependencies: () => SUBAGENT_RUNTIME_FILES,
	},
];

function blenderRuntimeDependencies() {
	const manifest = JSON.parse(readFileSync(join(projectRoot, "assets/blender/manifest.json"), "utf8"));
	const runtime = manifest.components?.find((component) => component.id === "runtime-python");
	if (!runtime || runtime.path !== "assets/blender/python/dsh_blender_runtime" || !Array.isArray(runtime.files) || runtime.files.length === 0 || runtime.files.some((file) => typeof file?.path !== "string" || file.path === "" || isAbsolute(file.path) || file.path.split("/").includes(".."))) {
		throw new Error("assets/blender/manifest.json must list the bundled Blender Python runtime files");
	}
	return runtime.files.map((file) => `${runtime.path}/${file.path}`);
}

function blenderSkillDependencies() {
	const manifest = JSON.parse(readFileSync(join(projectRoot, "assets/blender/manifest.json"), "utf8"));
	const skill = manifest.components?.find((component) => component.id === "skill-blender-modeling");
	if (
		!skill ||
		skill.path !== "assets/blender/skills/blender-modeling" ||
		skill.license !== "MIT" ||
		!Array.isArray(skill.files) ||
		skill.files.length === 0 ||
		skill.files.some((file) => typeof file?.path !== "string" || file.path === "" || isAbsolute(file.path) || file.path.split("/").includes(".."))
	) {
		throw new Error("assets/blender/manifest.json must list the bundled MIT Blender modeling skill files");
	}
	const listed = new Set(skill.files.map((file) => file.path));
	for (const required of ["SKILL.md", "LICENSE", "NOTICE.md"]) {
		if (!listed.has(required)) {
			throw new Error(`assets/blender/manifest.json skill-blender-modeling must include ${required}`);
		}
	}
	return skill.files.map((file) => `${skill.path}/${file.path}`);
}

function redteamRuntimeDependencies() {
	const manifest = JSON.parse(readFileSync(join(projectRoot, "assets/redteam/skills-manifest.json"), "utf8"));
	if (manifest.schema !== "pi-jailbreak.redteam-skill-catalog.v1" || manifest.total !== 23 || !Array.isArray(manifest.skills) || manifest.skills.length !== 23) {
		throw new Error("assets/redteam/skills-manifest.json must pin exactly 23 bundled redteam skills");
	}
	const names = new Set();
	const skillFiles = manifest.skills.map((entry) => {
		if (typeof entry?.name !== "string" || !/^[a-z0-9-]+$/.test(entry.name) || entry.file !== `${entry.name}.md` || names.has(entry.name)) {
			throw new Error("assets/redteam/skills-manifest.json contains an invalid or duplicate skill entry");
		}
		names.add(entry.name);
		return `assets/redteam/skills/${entry.file}`;
	});
	const modules = [
		"assets/redteam-tools.mjs",
		"assets/redteam-store.mjs",
		"assets/redteam/atomic-write.mjs",
		"assets/redteam/bundled-skills.mjs",
		"assets/redteam/checked-path.mjs",
		"assets/redteam/child-bootstrap.mjs",
		"assets/redteam/coordination.mjs",
		"assets/redteam/evidence-ledger.mjs",
		"assets/redteam/ip-utils.mjs",
		"assets/redteam/maintenance-lock.mjs",
		"assets/redteam/mode.mjs",
		"assets/redteam/orchestrator.mjs",
		"assets/redteam/path-boundary.mjs",
		"assets/redteam/platform-config.mjs",
		"assets/redteam/preflight.mjs",
		"assets/redteam/report-replay.mjs",
		"assets/redteam/roles.mjs",
		"assets/redteam/rpc-child-driver.mjs",
		"assets/redteam/schema.mjs",
		"assets/redteam/score-rules.mjs",
		"assets/redteam/session-probe.mjs",
		"assets/redteam/store-core.mjs",
		"assets/redteam/trash.mjs",
		"assets/redteam/validate.mjs",
		"assets/redteam/catalog.json",
		"assets/redteam/skills-manifest.json",
		"assets/redteam/LICENSE",
		"assets/redteam/UPSTREAM-LICENSE",
		"assets/redteam/DISCLOSURE",
		"assets/redteam/NOTICE.md",
	];
	return [...modules, ...skillFiles];
}

const HOME_CAPABILITIES = new Map([
	["pi-sillytavern", [
		{
			id: "capability:pi-sillytavern",
			role: "capability",
			linkName: "30-pi-sillytavern.ts",
			source: "assets/pi-sillytavern.ts",
			runtimeDependencies: [
				"assets/sillytavern-extension.mjs",
				"assets/sillytavern-commands.mjs",
				"assets/sillytavern-presets.mjs",
			],
		},
	]],
	["pi-jailbreak", [
		{
			id: "capability:pi-jailbreak",
			role: "capability",
			linkName: "30-pi-jailbreak.ts",
			source: "assets/pi-jailbreak.ts",
			runtimeDependencies: () => [
				"assets/purge-extension.mjs",
				"assets/purge-commands.mjs",
				"assets/purge-rules.mjs",
				"assets/purge-skills.mjs",
				"assets/purge-store.mjs",
				"assets/purge-snapshots.mjs",
				"assets/purge-policy.mjs",
				"assets/purge-mode.mjs",
				"assets/purge/LICENSE",
				"assets/purge/NOTICE.md",
				...redteamRuntimeDependencies(),
			],
		},
	]],
	["pi-blender", [
		{
			id: "capability:pi-blender",
			role: "capability",
			linkName: "30-pi-blender.ts",
			source: "assets/pi-blender.ts",
			runtimeDependencies: () => [
				"assets/blender/extension.mjs",
				"assets/blender/config.mjs",
				"assets/blender/gateway.mjs",
				"assets/blender/home.mjs",
				"assets/blender/inspect.mjs",
				"assets/blender/inspect-tool.mjs",
				"assets/blender/path-guard.mjs",
				"assets/blender/protocol.mjs",
				"assets/blender/settings.mjs",
				"assets/blender/ws.mjs",
				"assets/blender/manifest.json",
				"assets/blender/LICENSE",
				"assets/blender/NOTICE.md",
				"assets/blender/addon/dsh_blender_bridge.zip",
				"assets/blender/addon/LICENSE",
				"assets/blender/addon/NOTICE",
				...blenderRuntimeDependencies(),
				...blenderSkillDependencies(),
			],
		},
	]],
]);

const HOME_SKILLS = new Map([
	[
		"pi-blender",
		[
			{
				name: "blender-modeling",
				source: "assets/blender/skills/blender-modeling",
			},
		],
	],
]);

const HOME_SCOPED_CAPABILITY_SOURCES = new Map(
	[...HOME_CAPABILITIES].flatMap(([homeName, specs]) => specs.map((spec) => [spec.source, { homeName, linkName: spec.linkName }])),
);

const ROLE_ORDER = {
	permission: 0,
	"plan-mode": 1,
	sandbox: 2,
	capability: 3,
};

let temporaryCounter = 0;

export class HomeExtensionError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "HomeExtensionError";
		this.code = code;
	}
}

function fail(code, message) {
	throw new HomeExtensionError(code, message);
}

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	}
}

function repositoryRelative(root, value, label) {
	if (typeof value !== "string" || value.length === 0 || isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) {
		fail("invalid_source", `${label} must be a repository-relative path`);
	}
	const parts = value.split("/");
	if (parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) {
		fail("invalid_source", `${label} contains an unsafe path segment`);
	}
	const source = resolve(root, value);
	const prefix = `${resolve(root)}${sep}`;
	if (!source.startsWith(prefix)) fail("invalid_source", `${label} escapes the repository root`);
	return source;
}

function validLinkName(value, label) {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		basename(value) !== value ||
		value === "." ||
		value === ".." ||
		value.includes("\\") ||
		!/^[A-Za-z0-9._-]+$/.test(value)
	) {
		fail("invalid_source", `${label} must be a plain file name`);
	}
	return value;
}

function validHomeName(value) {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.startsWith("-") ||
		value.startsWith(".") ||
		!/^[A-Za-z0-9._-]+$/.test(value)
	) {
		fail("invalid_home", "home name must use letters, digits, '.', '_' or '-' and must not start with '.' or '-'");
	}
	return value;
}

export function extensionEntries(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const capabilities = options.capabilities ?? [];
	const entries = [];
	for (const spec of SHARED_EXTENSIONS) {
		const runtimeDependencies = typeof spec.runtimeDependencies === "function" ? spec.runtimeDependencies() : spec.runtimeDependencies;
		const entry = {
			id: spec.id,
			role: spec.role,
			linkName: validLinkName(spec.linkName, `${spec.id} link name`),
			relativeSource: spec.source,
			sourcePath: repositoryRelative(root, spec.source, `${spec.id} source`),
		};
		if (Array.isArray(runtimeDependencies)) {
			entry.runtimeDependencies = runtimeDependencies.map((dependency) => ({
				relative: dependency,
				path: repositoryRelative(root, dependency, `${spec.id} runtime dependency`),
			}));
		}
		entries.push(entry);
	}
	for (const spec of HOME_CAPABILITIES.get(options.homeName) ?? []) {
		const runtimeDependencies = typeof spec.runtimeDependencies === "function" ? spec.runtimeDependencies() : spec.runtimeDependencies;
		entries.push({
			id: spec.id,
			role: spec.role,
			linkName: validLinkName(spec.linkName, `${spec.id} link name`),
			relativeSource: spec.source,
			sourcePath: repositoryRelative(root, spec.source, `${spec.id} source`),
			runtimeDependencies: runtimeDependencies.map((dependency) => ({
				relative: dependency,
				path: repositoryRelative(root, dependency, `${spec.id} runtime dependency`),
			})),
		});
	}
	for (const [index, capability] of capabilities.entries()) {
		if (!capability || typeof capability !== "object") {
			fail("invalid_source", `capability ${index} must be an object`);
		}
		const id = capability.id ?? `capability-${index}`;
		entries.push({
			id: String(id),
			role: "capability",
			linkName: validLinkName(capability.linkName, `${id} link name`),
			relativeSource: String(capability.source ?? ""),
			sourcePath: repositoryRelative(root, capability.source, `${id} source`),
		});
	}
	const names = new Set();
	const ids = new Set();
	for (const entry of entries) {
		if (names.has(entry.linkName)) fail("invalid_source", `duplicate managed extension link ${entry.linkName}`);
		if (ids.has(entry.id)) fail("invalid_source", `duplicate managed extension id ${entry.id}`);
		names.add(entry.linkName);
		ids.add(entry.id);
	}
	return entries.sort(compareEntries);
}

export function skillEntries(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const entries = [];
	for (const spec of HOME_SKILLS.get(options.homeName) ?? []) {
		const name = validLinkName(spec.name, "skill name");
		entries.push({
			id: `skill:${name}`,
			name,
			relativeSource: spec.source,
			sourcePath: repositoryRelative(root, spec.source, `skill ${name} source`),
		});
	}
	return entries;
}

export function agentEntries(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	return SUBAGENT_AGENTS.map((name) => ({
		id: `agent:${name}`,
		name: `${name}.md`,
		relativeSource: `assets/subagent/agents/${name}.md`,
		sourcePath: repositoryRelative(root, `assets/subagent/agents/${name}.md`, `bundled agent ${name}`),
	})).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

export function promptEntries(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	return SUBAGENT_PROMPTS.map((name) => ({
		id: `prompt:${name}`,
		name: `${name}.md`,
		relativeSource: `assets/subagent/prompts/${name}.md`,
		sourcePath: repositoryRelative(root, `assets/subagent/prompts/${name}.md`, `bundled prompt ${name}`),
	})).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function compareEntries(left, right) {
	const role = ROLE_ORDER[left.role] - ROLE_ORDER[right.role];
	if (role !== 0) return role;
	return left.linkName < right.linkName ? -1 : left.linkName > right.linkName ? 1 : 0;
}

function requireRegularFile(path, label, errors) {
	if (!existsSync(path)) {
		errors.push(`missing ${label}: ${path}`);
		return false;
	}
	let stat;
	try {
		stat = statSync(path);
	} catch (error) {
		errors.push(`unreadable ${label}: ${path} (${error.message})`);
		return false;
	}
	if (!stat.isFile()) {
		errors.push(`${label} is not a regular file: ${path}`);
		return false;
	}
	return true;
}

function requireDirectory(path, label, errors) {
	if (!existsSync(path)) {
		errors.push(`missing ${label}: ${path}`);
		return false;
	}
	let stat;
	try {
		stat = statSync(path);
	} catch (error) {
		errors.push(`unreadable ${label}: ${path} (${error.message})`);
		return false;
	}
	if (!stat.isDirectory()) {
		errors.push(`${label} is not a directory: ${path}`);
		return false;
	}
	return true;
}

function requireSkillAssets(entries, errors) {
	for (const entry of entries) {
		const label = `bundled skill ${entry.name}`;
		if (!requireDirectory(entry.sourcePath, label, errors)) continue;
		for (const file of ["SKILL.md", "LICENSE", "NOTICE.md"]) {
			requireRegularFile(join(entry.sourcePath, file), `${label} ${file}`, errors);
		}
	}
}

function collectRuntimeTargets(value, targets) {
	if (typeof value === "string") {
		targets.push(value);
		return;
	}
	if (!value || typeof value !== "object") return;
	for (const [condition, target] of Object.entries(value)) {
		if (condition === "types") continue;
		if (condition === "import" || condition === "default" || condition === "require" || condition === "node") {
			collectRuntimeTargets(target, targets);
		}
	}
}

function runtimeTargetsFromManifest(manifest, rootOnly = false) {
	const targets = [];
	const exported = manifest?.exports;
	if (typeof exported === "string") {
		collectRuntimeTargets(exported, targets);
	} else if (exported && typeof exported === "object") {
		if (Object.hasOwn(exported, ".")) {
			collectRuntimeTargets(exported["."], targets);
		} else if (!rootOnly) {
			for (const [subpath, target] of Object.entries(exported)) {
				if (subpath !== "./package.json") collectRuntimeTargets(target, targets);
			}
		}
	}
	if (rootOnly && targets.length === 0) {
		for (const field of ["main", "module"]) {
			if (typeof manifest?.[field] === "string") targets.push(manifest[field]);
		}
	}
	return [...new Set(targets)];
}

function requireManifestRuntimeTargets(packageDir, manifestPath, label, errors, rootOnly = false) {
	if (!requireRegularFile(manifestPath, `${label} manifest`, errors)) return;
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		errors.push(`unreadable ${label} manifest: ${error.message}`);
		return;
	}
	const targets = runtimeTargetsFromManifest(manifest, rootOnly);
	if (targets.length === 0) {
		errors.push(`${label} manifest exposes no runtime entry`);
		return;
	}
	for (const target of targets) {
		requireRegularFile(join(packageDir, target), `${label} runtime ${target}`, errors);
	}
}

function verifySameDirectory(linkPath, expectedPath, label, errors) {
	if (!existsSync(linkPath)) return;
	let actual;
	let expected;
	try {
		actual = realpathSync(linkPath);
		expected = realpathSync(expectedPath);
	} catch (error) {
		errors.push(`unusable ${label}: ${error.message}`);
		return;
	}
	if (actual !== expected) errors.push(`${label} resolves to ${actual}, expected ${expected}`);
}

function configuredPath(root, value, fallback, cwd = process.cwd()) {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) return join(root, fallback);
	return isAbsolute(trimmed) ? resolve(trimmed) : resolve(cwd, trimmed);
}

export function validateSharedPlumbing(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const entries = options.entries ?? extensionEntries({ root });
	const errors = [];
	for (const entry of entries) {
		if (entry.role === "capability") {
			requireRegularFile(entry.sourcePath, `capability extension ${entry.id}`, errors);
			for (const dependency of entry.runtimeDependencies ?? []) {
				requireRegularFile(dependency.path, `capability ${entry.id} runtime dependency ${dependency.relative}`, errors);
			}
			continue;
		}
		requireRegularFile(entry.sourcePath, `${entry.role} extension`, errors);
		if (entry.role === "permission") {
			const rules = configuredPath(root, env.PIA_PERMISSION_RULES, "assets/permission-rules.json");
			const defaultEngine = join(root, "third-party/pi-permission-rules/lib/rules.js");
			const engine = configuredPath(
				root,
				env.PIA_PERMISSION_ENGINE,
				"third-party/pi-permission-rules/lib/rules.js",
			);
			requireRegularFile(rules, "permission rule table", errors);
			if (requireRegularFile(engine, "permission rule engine", errors) && resolve(engine) === resolve(defaultEngine)) {
				for (const moduleName of ["surfaces.js", "shell.js"]) {
					requireRegularFile(join(dirname(engine), moduleName), `permission rule engine module ${moduleName}`, errors);
				}
			}
		}
		if (entry.role === "plan-mode") {
			for (const dependency of entry.runtimeDependencies ?? []) {
				requireRegularFile(dependency.path, `plan mode runtime dependency ${dependency.relative}`, errors);
			}
		}
		if (entry.role === "sandbox") {
			if (platform !== "darwin" && platform !== "linux") {
				errors.push(`pi-sandbox has no workspace confinement backend for platform ${platform}`);
				continue;
			}
			const sandboxDir = join(root, "third-party/yandy-pi-packages/pi-sandbox");
			const sharedDir = join(root, "third-party/yandy-pi-packages/pi-shared");
			const sharedLink = join(sandboxDir, "node_modules/@yandy0725/pi-shared");
			if (requireDirectory(sharedLink, "sandbox runtime dependency @yandy0725/pi-shared", errors)) {
				verifySameDirectory(sharedLink, sharedDir, "sandbox runtime dependency @yandy0725/pi-shared", errors);
				requireManifestRuntimeTargets(
					sharedDir,
					join(sharedDir, "package.json"),
					"sandbox shared runtime @yandy0725/pi-shared",
					errors,
				);
			}
			const addonDir = join(sandboxDir, "node_modules/@deepseek-ai/node-addon-system");
			if (requireDirectory(addonDir, "sandbox runtime dependency @deepseek-ai/node-addon-system", errors)) {
				requireManifestRuntimeTargets(
					addonDir,
					join(addonDir, "package.json"),
					"sandbox addon @deepseek-ai/node-addon-system",
					errors,
				);
			}
			const variantDir = join(
				sandboxDir,
				"node_modules/@deepseek-ai",
				`node-addon-system-${platform}-${arch}`,
			);
			if (requireDirectory(variantDir, `sandbox native dependency for ${platform}-${arch}`, errors)) {
				requireRegularFile(join(variantDir, "package.json"), "sandbox native package metadata", errors);
				if (platform === "darwin") {
					requireRegularFile(
						join(variantDir, "bin/system.node"),
						`sandbox native addon binary for ${platform}-${arch}`,
						errors,
					);
				} else if (platform === "linux") {
					requireRegularFile(
						join(variantDir, "bin/landlock-run"),
						`sandbox native launcher for ${platform}-${arch}`,
						errors,
					);
					const libcBinaries = ["bin/glibc/system.node", "bin/musl/system.node"];
					if (!libcBinaries.some((target) => existsSync(join(variantDir, target)))) {
						errors.push(
							`missing sandbox native addon binary for ${platform}-${arch}: expected one of ${libcBinaries.join(", ")} under ${variantDir}`,
						);
					}
				}
			}
		}
	}
	if (errors.length > 0) {
		fail(
			"missing_shared_plumbing",
			`shared plumbing or dependencies are incomplete; launch refused:\n  ${errors.join("\n  ")}`,
		);
	}
}

function resolves(path) {
	try {
		realpathSync(path);
		return true;
	} catch {
		return false;
	}
}

function linkDestination(linkPath) {
	const raw = readlinkSync(linkPath);
	return isAbsolute(raw) ? resolve(raw) : resolve(dirname(linkPath), raw);
}

function normalizedReal(path) {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function sameLinkTarget(linkPath, sourcePath) {
	return normalizedReal(linkPath) === normalizedReal(sourcePath) || linkDestination(linkPath) === resolve(sourcePath);
}

function backupDestination(backupsRoot, homeName, label, stamp = new Date().toISOString().replace(/[:.]/g, "-"), kind = "extensions") {
	const directory = join(backupsRoot, kind, homeName);
	let candidate = join(directory, `${stamp}-${label}`);
	let suffix = 1;
	while (lstatOrNull(candidate) !== null) {
		candidate = join(directory, `${stamp}-${label}-${suffix}`);
		suffix += 1;
	}
	return candidate;
}

function moveToBackup(path, destination) {
	try {
		mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
		renameSync(path, destination);
	} catch (error) {
		fail("backup_failed", `could not back up ${path} to ${destination}: ${error.message}`);
	}
}

function linkAtomically(sourcePath, destination, directory, type = "file") {
	const temporary = join(directory, `.${basename(destination)}.pi-link-${process.pid}-${temporaryCounter}`);
	temporaryCounter += 1;
	symlinkSync(sourcePath, temporary, type);
	renameSync(temporary, destination);
}

function ensureManagedDirectory(path) {
	const stat = lstatOrNull(path);
	if (stat === null) {
		mkdirSync(path, { recursive: true, mode: 0o700 });
		return;
	}
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		fail("invalid_directory", `${path} must be a real directory, not a file or symlink`);
	}
}

const CAPABILITY_LINK_NAME = /^(?:3\d|[4-9]\d)-[A-Za-z0-9][A-Za-z0-9._-]*\.ts$/;

function discoveredCapability(root, linkPath, homeName) {
	const linkName = basename(linkPath);
	if (!CAPABILITY_LINK_NAME.test(linkName)) return null;
	const destination = linkDestination(linkPath);
	const repositoryRoot = resolve(root);
	const prefix = `${repositoryRoot}${sep}`;
	if (!destination.startsWith(prefix)) return null;
	const relativeSource = relative(repositoryRoot, destination).split(sep).join("/");
	if (!relativeSource.startsWith("assets/") && !relativeSource.startsWith("third-party/")) return null;
	const owner = HOME_SCOPED_CAPABILITY_SOURCES.get(relativeSource);
	if (owner === undefined || owner.homeName !== homeName || owner.linkName !== linkName) return null;
	try {
		if (!statSync(linkPath).isFile()) return null;
	} catch {
		return null;
	}
	return {
		id: `capability:${linkName}`,
		role: "capability",
		linkName,
		relativeSource,
		sourcePath: destination,
	};
}

function reconcileLinkedDirectory({ agentDir, homeName, entries, dryRun, backupsRoot, directory, linkType, prefix, unit }) {
	if (entries.length === 0) return { actions: [], warnings: [] };
	const targetDir = join(agentDir, directory);
	const actions = [];
	const warnings = [];
	const directoryStat = lstatOrNull(targetDir);
	const directoryIsReal = directoryStat !== null && directoryStat.isDirectory() && !directoryStat.isSymbolicLink();
	const directoryReplaced = directoryStat !== null && !directoryIsReal;
	if (directoryStat !== null && !directoryIsReal) {
		const backup = backupDestination(backupsRoot, homeName, directory, undefined, directory);
		warnings.push(`${targetDir} conflicts with the managed ${directory} directory; backed up to ${backup}`);
		if (!dryRun) {
			moveToBackup(targetDir, backup);
			mkdirSync(targetDir, { recursive: true, mode: 0o700 });
		}
		actions.push({
			entry: directory,
			state: dryRun ? "planned-conflict-backed-up" : "conflict-backed-up",
			backup,
		});
	}
	const planned = entries.map((entry) => {
		const linkPath = join(targetDir, entry.name);
		if (dryRun && directoryReplaced) return { entry, linkPath, state: "missing" };
		const stat = lstatOrNull(linkPath);
		if (stat === null) return { entry, linkPath, state: "missing" };
		if (stat.isSymbolicLink() && sameLinkTarget(linkPath, entry.sourcePath)) return { entry, linkPath, state: "unchanged" };
		return { entry, linkPath, state: "conflict" };
	});
	if (!dryRun) {
		mkdirSync(agentDir, { recursive: true, mode: 0o700 });
		ensureManagedDirectory(targetDir);
	}
	for (const { entry, linkPath, state } of planned) {
		if (state === "unchanged") {
			actions.push({ entry: `${prefix}${entry.name}`, state: "unchanged", target: entry.sourcePath });
			continue;
		}
		if (dryRun) {
			actions.push({
				entry: `${prefix}${entry.name}`,
				state: state === "missing" ? "planned-created" : "planned-conflict-backed-up",
				target: entry.sourcePath,
			});
			continue;
		}
		if (state === "conflict") {
			const backup = backupDestination(backupsRoot, homeName, entry.name, undefined, directory);
			moveToBackup(linkPath, backup);
			warnings.push(`${linkPath} conflicts with a managed ${unit} link; backed up to ${backup}`);
			linkAtomically(entry.sourcePath, linkPath, targetDir, linkType);
			actions.push({
				entry: `${prefix}${entry.name}`,
				state: "conflict-backed-up",
				target: entry.sourcePath,
				backup,
			});
			continue;
		}
		linkAtomically(entry.sourcePath, linkPath, targetDir, linkType);
		actions.push({
			entry: `${prefix}${entry.name}`,
			state: "created",
			target: entry.sourcePath,
		});
	}
	return { actions, warnings };
}

export function reconcileHomeExtensions(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const agentDir = resolve(options.agentDir ?? fail("invalid_home", "an agent directory is required"));
	const homeName = validHomeName(options.homeName ?? basename(agentDir));
	const dryRun = Boolean(options.dryRun);
	const backupsRoot = resolve(options.backupsRoot ?? join(root, "backups"));
	const entries = extensionEntries({
		root,
		capabilities: options.capabilities,
		homeName,
	});
	const skills = skillEntries({ root, homeName });
	const agents = agentEntries({ root });
	const prompts = promptEntries({ root });
	if (options.skipValidation !== true) {
		const skillErrors = [];
		requireSkillAssets(skills, skillErrors);
		if (skillErrors.length > 0) {
			fail(
				"missing_shared_plumbing",
				`bundled skill assets are incomplete; launch refused:\n  ${skillErrors.join("\n  ")}`,
			);
		}
		validateSharedPlumbing({
			root,
			entries,
			env: options.env ?? process.env,
			platform: options.platform,
			arch: options.arch,
		});
	}
	const extensionsDir = join(agentDir, "extensions");
	const skillsDir = join(agentDir, "skills");
	const agentsDir = join(agentDir, "agents");
	const promptsDir = join(agentDir, "prompts");
	const desired = new Map(entries.map((entry) => [entry.linkName, entry]));
	const actions = [];
	const warnings = [];
	const discovered = [];
	const directoryStat = lstatOrNull(extensionsDir);
	let directoryIsReal = directoryStat !== null && directoryStat.isDirectory() && !directoryStat.isSymbolicLink();
	if (directoryStat !== null && !directoryIsReal) {
		const backup = backupDestination(backupsRoot, homeName, "extensions");
		warnings.push(`${extensionsDir} conflicts with the managed extensions directory; backed up to ${backup}`);
		if (!dryRun) {
			moveToBackup(extensionsDir, backup);
			mkdirSync(extensionsDir, { recursive: true, mode: 0o700 });
		}
		actions.push({
			entry: "extensions",
			state: dryRun ? "planned-conflict-backed-up" : "conflict-backed-up",
			backup,
		});
		if (!dryRun) directoryIsReal = true;
	}
	if (directoryIsReal) {
		for (const name of readdirSync(extensionsDir).sort()) {
			if (desired.has(name)) continue;
			const path = join(extensionsDir, name);
			const stat = lstatSync(path);
			if (stat.isSymbolicLink()) {
				if (!resolves(path)) fail("broken_link", `broken extension link ${path} -> ${readlinkSync(path)}`);
				const capability = discoveredCapability(root, path, homeName);
				if (capability) {
					discovered.push(capability);
					continue;
				}
				fail("unknown_link", `unknown extension link ${path} -> ${readlinkSync(path)}`);
			}
			warnings.push(`ignoring non-link extension entry not owned by this launcher: ${path}`);
		}
	}
	entries.push(...discovered);
	entries.sort(compareEntries);
	const retiredSources = new Set(RETIRED_MANAGED_SOURCE_PATHS.map((relativePath) => resolve(root, relativePath)));
	const knownSources = new Set([
		...entries.flatMap((entry) => [resolve(entry.sourcePath), normalizedReal(entry.sourcePath)]),
		...[...retiredSources].flatMap((sourcePath) => [sourcePath, normalizedReal(sourcePath)]),
	]);
	const planned = entries.map((entry) => {
		const linkPath = join(extensionsDir, entry.linkName);
		const stat = lstatOrNull(linkPath);
		if (stat === null) return { entry, linkPath, state: "missing" };
		if (stat.isSymbolicLink()) {
			const destination = linkDestination(linkPath);
			if (!resolves(linkPath) && !retiredSources.has(destination)) {
				fail("broken_link", `broken extension link ${linkPath} -> ${readlinkSync(linkPath)}`);
			}
			if (sameLinkTarget(linkPath, entry.sourcePath)) return { entry, linkPath, state: "unchanged" };
			if (!knownSources.has(destination) && !knownSources.has(normalizedReal(linkPath))) {
				fail("unknown_link", `unknown extension link ${linkPath} -> ${readlinkSync(linkPath)}`);
			}
			return { entry, linkPath, state: "updated" };
		}
		return { entry, linkPath, state: "conflict" };
	});
	if (!dryRun) {
		mkdirSync(agentDir, { recursive: true, mode: 0o700 });
		ensureManagedDirectory(extensionsDir);
	}
	for (const item of planned) {
		const { entry, linkPath, state } = item;
		if (state === "unchanged") {
			actions.push({ entry: entry.linkName, state: "unchanged", target: entry.sourcePath });
			continue;
		}
		if (dryRun) {
			actions.push({
				entry: entry.linkName,
				state: state === "missing" ? "planned-created" : state === "conflict" ? "planned-conflict-backed-up" : "planned-updated",
				target: entry.sourcePath,
			});
			continue;
		}
		if (state === "conflict") {
			const backup = backupDestination(backupsRoot, homeName, entry.linkName);
			moveToBackup(linkPath, backup);
			warnings.push(`${linkPath} conflicts with a managed extension link; backed up to ${backup}`);
			linkAtomically(entry.sourcePath, linkPath, extensionsDir);
			actions.push({
				entry: entry.linkName,
				state: "conflict-backed-up",
				target: entry.sourcePath,
				backup,
			});
			continue;
		}
		linkAtomically(entry.sourcePath, linkPath, extensionsDir);
		actions.push({
			entry: entry.linkName,
			state: state === "missing" ? "created" : "updated",
			target: entry.sourcePath,
		});
	}
	const skillResult = reconcileLinkedDirectory({
		agentDir,
		homeName,
		entries: skills,
		dryRun,
		backupsRoot,
		directory: "skills",
		linkType: "dir",
		prefix: "skill:",
		unit: "skill",
	});
	const agentResult = reconcileLinkedDirectory({
		agentDir,
		homeName,
		entries: agents,
		dryRun,
		backupsRoot,
		directory: "agents",
		linkType: "file",
		prefix: "agent:",
		unit: "agent",
	});
	const promptResult = reconcileLinkedDirectory({
		agentDir,
		homeName,
		entries: prompts,
		dryRun,
		backupsRoot,
		directory: "prompts",
		linkType: "file",
		prefix: "prompt:",
		unit: "prompt",
	});
	actions.push(...skillResult.actions, ...agentResult.actions, ...promptResult.actions);
	warnings.push(...skillResult.warnings, ...agentResult.warnings, ...promptResult.warnings);
	return {
		dryRun,
		home: homeName,
		agentDir,
		extensionsDir,
		skillsDir,
		agentsDir,
		promptsDir,
		extensions: entries
			.filter((entry) => options.includePermission !== false || entry.role !== "permission")
			.map((entry) => join(extensionsDir, entry.linkName)),
		skills: skills.map((entry) => join(skillsDir, entry.name)),
		skillActions: skillResult.actions,
		agents: agents.map((entry) => join(agentsDir, entry.name)),
		agentActions: agentResult.actions,
		prompts: prompts.map((entry) => join(promptsDir, entry.name)),
		promptActions: promptResult.actions,
		actions,
		warnings,
	};
}

const HELP = [
	"Usage: home-extensions.mjs --root <repo> --agent-dir <home> --home <name> [options]",
	"",
	"Reconcile the selected home's managed extension symlinks, home-scoped",
	"bundled skills, bundled agent definitions and prompt templates, and report",
	"the explicit, permission-first extension order.",
	"",
	"Options:",
	"  --root <dir>       repository root",
	"  --agent-dir <dir>  selected pi home",
	"  --home <name>      validated home name",
	"  --backups <dir>    conflict backup root (default: <root>/backups)",
	"  --dry-run          inspect and plan without writing any file",
	"  --permission-off   keep managing the hook link but omit it from the mounted order",
	"  --skip-validation  reconcile links without requiring full shared plumbing (upgrade only)",
	"  -h, --help         show this help",
	"",
].join("\n");

function parseArguments(argv) {
	const options = {
		root: projectRoot,
		agentDir: null,
		homeName: null,
		backupsRoot: null,
		dryRun: false,
		includePermission: true,
		skipValidation: false,
		help: false,
	};
	const value = (index) => {
		if (index + 1 >= argv.length) fail("usage", `${argv[index]} requires a value`);
		return argv[index + 1];
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--dry-run") options.dryRun = true;
		else if (arg === "--skip-validation") options.skipValidation = true;
		else if (arg === "--permission-off") options.includePermission = false;
		else if (arg === "--root") options.root = resolve(value(index++));
		else if (arg === "--agent-dir") options.agentDir = resolve(value(index++));
		else if (arg === "--home") options.homeName = value(index++);
		else if (arg === "--backups") options.backupsRoot = resolve(value(index++));
		else fail("usage", `unknown argument: ${arg}`);
	}
	return options;
}

async function main(argv) {
	try {
		const options = parseArguments(argv);
		if (options.help) {
			process.stdout.write(HELP);
			return 0;
		}
		if (!options.agentDir) fail("usage", "--agent-dir is required");
		const result = reconcileHomeExtensions(options);
		for (const warning of result.warnings) process.stderr.write(`home-extensions: WARNING - ${warning}\n`);
		process.stdout.write(`${JSON.stringify(result)}\n`);
		return 0;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`home-extensions: ${message}\n`);
		return error instanceof HomeExtensionError && error.code === "usage" ? 2 : 1;
	}
}

if (resolve(process.argv[1] ?? "") === resolve(scriptPath)) {
	process.exitCode = await main(process.argv.slice(2));
}
