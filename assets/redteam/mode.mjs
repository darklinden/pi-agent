import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, matchesGlob, relative, resolve, sep } from "node:path";
import { REDTEAM_MODE, sessionIdFromContext } from "../purge-mode.mjs";
import { PurgeStore } from "../purge-store.mjs";
import {
	REDTEAM_BUNDLED_SKILL_NAMES,
	REDTEAM_SKILL_MANIFEST,
	syncBundledRedteamSkills,
} from "./bundled-skills.mjs";
import { createRedteamOrchestrator } from "./orchestrator.mjs";
import { defaultRolePrompt } from "./roles.mjs";
import { RedteamStore } from "../redteam-store.mjs";
import {
	PI_REDTEAM_TOOL_NAMES,
	REDTEAM_TOOL_NAMES,
	createRedteamToolDefinitions,
} from "../redteam-tools.mjs";

const HOME_NAME = "pi-jailbreak";
const PLAN_PROMPT_SECTION = "redteam_role_plan";
const REDTEAM_ACTIVE_TOOL_NAMES = Object.freeze([...REDTEAM_TOOL_NAMES, ...PI_REDTEAM_TOOL_NAMES]);
const REDTEAM_ACTIVE_TOOL_NAME_SET = new Set(REDTEAM_ACTIVE_TOOL_NAMES);

export { REDTEAM_ACTIVE_TOOL_NAMES, REDTEAM_BUNDLED_SKILL_NAMES };

function homeDirectory(env) {
	return typeof env?.HOME === "string" && env.HOME !== "" ? env.HOME : homedir();
}

function skillOverrides(settingsFile) {
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(settingsFile, "utf8"));
	} catch {
		return { excludes: [], forceIncludes: [], forceExcludes: [] };
	}
	const entries = Array.isArray(parsed?.skills) ? parsed.skills.filter((entry) => typeof entry === "string") : [];
	return {
		excludes: entries.filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1)),
		forceIncludes: entries.filter((entry) => entry.startsWith("+")).map((entry) => entry.slice(1)),
		forceExcludes: entries.filter((entry) => entry.startsWith("-")).map((entry) => entry.slice(1)),
	};
}

function hasSkillOverrides(overrides) {
	return overrides.excludes.length > 0 || overrides.forceIncludes.length > 0 || overrides.forceExcludes.length > 0;
}

function globMatches(value, pattern) {
	try {
		return matchesGlob(value, pattern);
	} catch {
		return false;
	}
}

function normalizedExact(value) {
	const stripped = value.startsWith("./") || value.startsWith(".\\") ? value.slice(2) : value;
	return (sep === "\\" ? stripped.replaceAll("\\", "/") : stripped).replace(/\/+/g, "/").replace(/\/\.\//g, "/").replace(/\/$/g, "");
}

function skillPatternMatches(filePath, pattern, baseDir, exact) {
	const slashPath = filePath.split(sep).join("/");
	const rel = relative(baseDir, filePath).split(sep).join("/");
	const candidates = [rel, basename(filePath), slashPath];
	if (basename(filePath) === "SKILL.md") {
		const parent = dirname(filePath);
		candidates.push(relative(baseDir, parent).split(sep).join("/"), basename(parent), parent.split(sep).join("/"));
	}
	if (exact) {
		const normalized = normalizedExact(pattern);
		return candidates.some((candidate) => normalizedExact(candidate) === normalized);
	}
	return candidates.some((candidate) => globMatches(candidate, pattern));
}

function skillsEnabledByOverrides(filePath, overrides, baseDir) {
	let enabled = true;
	if (overrides.excludes.length > 0 && overrides.excludes.some((pattern) => skillPatternMatches(filePath, pattern, baseDir, false))) {
		enabled = false;
	}
	if (overrides.forceIncludes.length > 0 && overrides.forceIncludes.some((pattern) => skillPatternMatches(filePath, pattern, baseDir, true))) {
		enabled = true;
	}
	if (overrides.forceExcludes.length > 0 && overrides.forceExcludes.some((pattern) => skillPatternMatches(filePath, pattern, baseDir, true))) {
		enabled = false;
	}
	return enabled;
}

function discoveredSkillFiles(root, mode) {
	if (!existsSync(root)) return [];
	const found = [];
	const visit = (dir) => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name !== "SKILL.md") continue;
			const path = join(dir, entry.name);
			try {
				if (statSync(path).isFile()) {
					found.push(path);
					return;
				}
			} catch {}
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const path = join(dir, entry.name);
			let kind;
			try {
				kind = statSync(path);
			} catch {
				continue;
			}
			if (kind.isFile() && entry.name.endsWith(".md") && ((mode === "pi" && dir === root) || (mode === "agents" && dir !== root))) {
				found.push(path);
			} else if (kind.isDirectory()) {
				visit(path);
			}
		}
	};
	visit(root);
	return found;
}

function skillRootPaths(root, mode, overrides, baseDir) {
	if (!existsSync(root)) return [];
	if (!hasSkillOverrides(overrides)) return [root];
	return discoveredSkillFiles(root, mode).filter((filePath) => skillsEnabledByOverrides(filePath, overrides, baseDir));
}

function findGitRoot(start) {
	let current = start;
	while (true) {
		if (existsSync(join(current, ".git"))) return current;
		const parent = dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

function ancestorAgentsSkillPaths(cwd) {
	const root = findGitRoot(cwd);
	const paths = [];
	let current = cwd;
	while (true) {
		paths.push(join(current, ".agents", "skills"));
		if (root !== null && current === root) break;
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return paths;
}

export function ordinarySkillPaths(options = {}) {
	const agentDir = resolve(options.agentDir);
	const cwd = resolve(options.cwd ?? process.cwd());
	const env = options.env ?? process.env;
	const trusted = options.trusted === true;
	const home = homeDirectory(env);
	const globalAgentsSkills = join(home, ".agents", "skills");
	const userOverrides = skillOverrides(join(agentDir, "settings.json"));
	const ordered = [];
	if (trusted) {
		const projectBase = join(cwd, ".pi");
		const projectOverrides = skillOverrides(join(projectBase, "settings.json"));
		ordered.push(...skillRootPaths(join(projectBase, "skills"), "pi", projectOverrides, projectBase));
		for (const directory of ancestorAgentsSkillPaths(cwd)) {
			if (directory !== globalAgentsSkills) {
				ordered.push(...skillRootPaths(directory, "agents", projectOverrides, dirname(directory)));
			}
		}
	}
	ordered.push(...skillRootPaths(join(agentDir, "skills"), "pi", userOverrides, agentDir));
	ordered.push(...skillRootPaths(globalAgentsSkills, "agents", userOverrides, dirname(globalAgentsSkills)));
	const seen = new Set();
	const existing = [];
	for (const path of ordered) {
		if (seen.has(path) || !existsSync(path)) continue;
		seen.add(path);
		existing.push(path);
	}
	return existing;
}

export function redteamSkillPaths(agentDir, includeBundled = true) {
	const ordered = [join(resolve(agentDir), "skills")];
	if (includeBundled) ordered.push(join(resolve(agentDir), "redteam", "skills"));
	const seen = new Set();
	const existing = [];
	for (const path of ordered) {
		if (seen.has(path) || !existsSync(path)) continue;
		seen.add(path);
		existing.push(path);
	}
	return existing;
}

function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}

export function createRedteamMode(options = {}) {
	if (typeof options.agentDir !== "string" || options.agentDir.trim() === "") {
		throw new Error("redteam mode requires options.agentDir");
	}
	const agentDir = resolve(options.agentDir);
	if (basename(agentDir) !== HOME_NAME) {
		throw new Error(`redteam mode belongs only to the ${HOME_NAME} home (got ${agentDir})`);
	}
	const env = options.env ?? process.env;
	const purgeStore = options.purgeStore ?? new PurgeStore({
		agentDir,
		...(options.now ? { now: options.now } : {}),
		...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
		...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
		...(typeof options.trash === "function" ? { trash: options.trash } : {}),
	});
	const skillRoot = join(agentDir, "redteam", "skills");
	const storeRoot = join(agentDir, "redteam");
	let backend = null;
	let registered = false;
	let registeredNames = [];
	let attached = false;

	function warn(ctx, error) {
		ctx?.ui?.notify?.(`pi-jailbreak redteam warning: ${messageOf(error)}`, "warning");
	}

	function isChildSession() {
		return env.REDTEAM_MODE === REDTEAM_MODE && typeof env.REDTEAM_CHILD_ID === "string" && env.REDTEAM_CHILD_ID.trim() !== "";
	}

	function modeInfo(ctx) {
		const childExplicit = isChildSession();
		try {
			const state = purgeStore.modeStatus(sessionIdFromContext(ctx));
			const active = childExplicit || state.selected === REDTEAM_MODE;
			return {
				...state,
				active,
				childExplicit,
				effective: childExplicit ? REDTEAM_MODE : state.selected,
				source: childExplicit ? "explicit-child-env" : state.source,
			};
		} catch (error) {
			return {
				exists: false,
				path: null,
				selected: REDTEAM_MODE,
				homeDefault: REDTEAM_MODE,
				sessionOverride: null,
				source: childExplicit ? "explicit-child-env" : "fail-closed",
				active: childExplicit,
				childExplicit,
				effective: childExplicit ? REDTEAM_MODE : "standard",
				error: messageOf(error),
			};
		}
	}

	function ensureBackend() {
		if (backend !== null) return backend;
		const store = options.redteamStore ?? new RedteamStore({
			agentDir,
			...(options.trashExecutable ? { trashExecutable: options.trashExecutable } : {}),
			...(typeof options.trash === "function" ? { trash: options.trash } : {}),
		});
		const orchestrator = options.orchestrator ?? createRedteamOrchestrator({
			store,
			driver: options.driver ?? null,
			env,
			agentDir,
			...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
			...(options.connectImpl ? { connectImpl: options.connectImpl } : {}),
			...(options.skills ? { skills: options.skills } : {}),
			...(
				options.includeBundledSkillsInPreflight === false
					? {}
					: { skillRoot }
			),
			...(Number.isFinite(options.maxAgents) ? { maxAgents: options.maxAgents } : {}),
		});
		const definitions = createRedteamToolDefinitions(store, {
			orchestrator,
			includePiTools: true,
		});
		backend = { store, orchestrator, definitions };
		return backend;
	}

	function ensureRegistered(pi) {
		if (registered) return backend?.definitions ?? [];
		if (!pi || typeof pi.registerTool !== "function") return null;
		const current = ensureBackend();
		const names = current.definitions.map((definition) => definition.name);
		for (const expected of REDTEAM_ACTIVE_TOOL_NAMES) {
			if (!names.includes(expected)) throw new Error(`redteam tool registration is missing ${expected}`);
		}
		for (const definition of current.definitions) {
			pi.registerTool({
				...definition,
				defaultActive: false,
				execute: async (...args) => {
					if (!isActive(args[4])) {
						throw new Error("pi-jailbreak: redteam tools are available only in an explicitly selected redteam mode.");
					}
					return definition.execute(...args);
				},
			});
		}
		registered = true;
		registeredNames = names;
		return current.definitions;
	}

	function applyActiveTools(pi, active) {
		if (!pi || typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return null;
		if (active) {
			const definitions = ensureRegistered(pi);
			if (definitions === null) return null;
		}
		const current = pi.getActiveTools();
		const base = current.filter((name) => !REDTEAM_ACTIVE_TOOL_NAME_SET.has(name));
		const next = [...new Set(active ? [...base, ...REDTEAM_ACTIVE_TOOL_NAMES] : base)];
		const changed = current.length !== next.length || current.some((name, index) => name !== next[index]);
		if (changed) pi.setActiveTools(next);
		return next;
	}

	function ensureBundledSkills() {
		return syncBundledRedteamSkills({ agentDir });
	}

	function isActive(ctx) {
		return modeInfo(ctx).active;
	}

	function syncTools(pi, ctx) {
		const active = isActive(ctx);
		if (active) {
			try {
				ensureBundledSkills();
			} catch (error) {
				warn(ctx, error);
			}
		}
		try {
			return applyActiveTools(pi, active);
		} catch (error) {
			warn(ctx, error);
			return null;
		}
	}

	function skillPathsFor(ctx) {
		const info = modeInfo(ctx);
		if (info.active) {
			let synced = true;
			try {
				ensureBundledSkills();
			} catch (error) {
				synced = false;
				warn(ctx, error);
			}
			return redteamSkillPaths(agentDir, synced);
		}
		const trusted = typeof ctx?.isProjectTrusted === "function" ? Boolean(ctx.isProjectTrusted()) : false;
		return ordinarySkillPaths({
			agentDir,
			cwd: typeof ctx?.cwd === "string" ? ctx.cwd : process.cwd(),
			env,
			trusted,
		});
	}

	function planPromptFor(ctx) {
		if (!backend) return defaultRolePrompt("plan");
		const engagement = backend.orchestrator.resolveBoundEngagement(ctx, { fallback: false });
		if (!engagement) return defaultRolePrompt("plan");
		return backend.orchestrator.readRolePrompt(engagement, "plan").content;
	}

	function beforeAgentStart(pi, event, ctx) {
		syncTools(pi, ctx);
		if (!isActive(ctx) || isChildSession()) return;
		const sections = event?.systemPromptOptions?.sections;
		if (sections === null || typeof sections !== "object" || Array.isArray(sections)) return;
		try {
			sections[PLAN_PROMPT_SECTION] = planPromptFor(ctx);
		} catch (error) {
			warn(ctx, error);
			sections[PLAN_PROMPT_SECTION] = defaultRolePrompt("plan");
		}
	}

	function toolCallGuard(event, ctx) {
		const name = typeof event?.toolName === "string" ? event.toolName : "";
		if (!REDTEAM_ACTIVE_TOOL_NAME_SET.has(name) || isActive(ctx)) return undefined;
		return {
			block: true,
			reason:
				"pi-jailbreak: redteam tools are unavailable outside an explicitly selected redteam mode. " +
				"Select /purge preset use redteam to opt in for this home; ordinary modes keep only their baseline tools.",
		};
	}

	function inspectStatus(ctx) {
		const info = modeInfo(ctx);
		let installed = 0;
		try {
			for (const entry of readdirSync(skillRoot, { withFileTypes: true })) {
				if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
				if (!REDTEAM_BUNDLED_SKILL_NAMES.includes(entry.name.slice(0, -3))) continue;
				const stat = lstatSync(join(skillRoot, entry.name), { throwIfNoEntry: false });
				if (stat?.isFile() && stat.nlink === 1) installed += 1;
			}
		} catch {}
		return {
			...info,
			skills: {
				bundled: REDTEAM_SKILL_MANIFEST.total,
				installed,
				root: skillRoot,
				complete: installed === REDTEAM_SKILL_MANIFEST.total,
			},
			tools: {
				catalog: REDTEAM_TOOL_NAMES.length,
				piDelegation: PI_REDTEAM_TOOL_NAMES.length,
				total: REDTEAM_ACTIVE_TOOL_NAMES.length,
				registered: registeredNames.length,
				active: info.active,
			},
			storeRoot,
			skillManifest: REDTEAM_SKILL_MANIFEST.schema,
		};
	}

	function attach(pi) {
		if (attached) return;
		attached = true;
		pi.on("session_start", async (_event, ctx) => {
			syncTools(pi, ctx);
		});
		pi.on("resources_discover", async (_event, ctx) => {
			const skillPaths = skillPathsFor(ctx);
			syncTools(pi, ctx);
			return { skillPaths };
		});
		pi.on("before_agent_start", async (event, ctx) => {
			beforeAgentStart(pi, event, ctx);
		});
		pi.on("tool_call", async (event, ctx) => toolCallGuard(event, ctx));
	}

	return {
		agentDir,
		env,
		ensureRegistered,
		ensureBundledSkills,
		inspectStatus,
		isActive,
		isChildSession,
		modeInfo,
		skillPathsFor,
		syncTools,
		attach,
	};
}
