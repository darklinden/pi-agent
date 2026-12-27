import { chmodSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { delimiter, isAbsolute, join, normalize, parse, relative, resolve, sep } from "node:path";

/**
 * Resolve the platform's default OS trash directory before existence checking.
 * Windows gets no grant: pi-sandbox is not enabled there and its confinement
 * does not consume additional writable roots.
 *
 * @param {"win32" | string} platform
 * @param {string} home
 * @param {NodeJS.ProcessEnv} env
 * @returns {string[]}
 */
function defaultTrashRoots(platform, home, env) {
	if (platform === "win32") return [];
	if (platform === "darwin") return [join(home, ".Trash")];
	const xdg = env.XDG_DATA_HOME;
	const data = typeof xdg === "string" && isAbsolute(xdg) ? xdg : join(home, ".local", "share");
	return [join(data, "Trash")];
}

/**
 * Resolve one directory to its physical path, or `undefined` when it is
 * missing, unreadable or not a directory.
 *
 * @param {string} path
 * @returns {string | undefined}
 */
function existingDirectory(path) {
	try {
		const physical = (realpathSync.native ?? realpathSync)(path);
		return statSync(physical).isDirectory() ? physical : undefined;
	} catch {
		return undefined;
	}
}

const segmentSeparator = sep === "/" ? /\// : /[\\/]/;

function hasDotSegment(path) {
	return path.split(segmentSeparator).some((segment) => segment === "." || segment === "..");
}

function asPhysical(path, resolved) {
	if (typeof resolved !== "string" || resolved === "" || hasDotSegment(path)) return undefined;
	return relative(path, resolved) === "" ? resolved : undefined;
}

function physicalDirectory(path, directory) {
	let resolved;
	try {
		resolved = directory(path);
	} catch {
		resolved = undefined;
	}
	return asPhysical(path, resolved);
}

function isFilesystemRoot(path) {
	const normalized = normalize(path);
	return parse(normalized).root === normalized;
}

function privacyProblem(physical, stat, uid) {
	let stats;
	try {
		stats = stat(physical);
	} catch (error) {
		return `cannot be inspected: ${error.message}`;
	}
	if (uid !== undefined && stats.uid !== undefined && stats.uid !== uid) {
		return "is not owned by the current user";
	}
	if (stats.mode !== undefined && (stats.mode & 0o022) !== 0) {
		return "is writable by group or others";
	}
	return undefined;
}

function createPrivateDirectoryTree(path, operations) {
	const absolute = resolve(path);
	const root = parse(absolute).root;
	const created = [];
	let current = root;
	for (const part of absolute.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
		current = join(current, part);
		let info;
		try {
			info = operations.lstat(current);
		} catch (error) {
			if (error?.code !== "ENOENT") throw error;
			operations.mkdir(current, { mode: 0o700 });
			created.push(current);
			info = operations.lstat(current);
		}
		if (info.isSymbolicLink() || !info.isDirectory()) {
			throw new Error(`${current} is not a real directory`);
		}
	}
	for (const directory of created) operations.chmod(directory, 0o700);
}

function ensureDefaultTrashRoots(platform, home, env, operations) {
	if (platform === "win32" || platform === "darwin") return;
	for (const root of defaultTrashRoots(platform, home, env)) {
		try {
			createPrivateDirectoryTree(root, operations);
			createPrivateDirectoryTree(join(root, "files"), operations);
			createPrivateDirectoryTree(join(root, "info"), operations);
		} catch {
			// The default inspection below reports a missing or unsafe root.
		}
	}
}

function inspectDefault(candidate, directory, stat, uid) {
	let resolved;
	try {
		resolved = directory(candidate);
	} catch {
		resolved = undefined;
	}
	const physical = asPhysical(candidate, resolved);
	if (physical === undefined) {
		if (resolved === undefined) return { refusal: "does not exist or is not a directory" };
		return { refusal: `resolves to ${JSON.stringify(resolved)}; configure that physical target in PIA_TRASH_ROOTS` };
	}
	if (isFilesystemRoot(physical)) return { refusal: "is the filesystem root" };
	const problem = privacyProblem(physical, stat, uid);
	return problem === undefined ? { physical } : { refusal: `${problem}; refusing to grant it` };
}

function validateExplicitRoots(entries, directory, stat, uid) {
	const roots = [];
	for (const root of entries) {
		if (!isAbsolute(root) || root.includes("\0")) {
			throw new Error(`PIA_TRASH_ROOTS entry ${JSON.stringify(root)} must be an absolute path without NUL bytes`);
		}
		if (isFilesystemRoot(root)) {
			throw new Error(`PIA_TRASH_ROOTS entry ${JSON.stringify(root)} must not be the filesystem root`);
		}
		const physical = physicalDirectory(root, directory);
		if (physical === undefined) {
			throw new Error(`PIA_TRASH_ROOTS entry ${JSON.stringify(root)} is not an existing physical directory`);
		}
		if (isFilesystemRoot(physical)) {
			throw new Error(`PIA_TRASH_ROOTS entry ${JSON.stringify(root)} must not be the filesystem root`);
		}
		const problem = privacyProblem(physical, stat, uid);
		if (problem !== undefined) {
			throw new Error(`PIA_TRASH_ROOTS entry ${JSON.stringify(root)} ${problem}`);
		}
		roots.push(physical);
	}
	return [...new Set(roots)];
}

function containsPath(root, target) {
	const inside = relative(root, target);
	if (inside === "") return true;
	if (isAbsolute(inside)) return false;
	if (inside === "..") return false;
	if (inside.startsWith(`..${sep}`)) return false;
	return true;
}

function scopeTargets({ agentDir, env, home, cwd, directory }) {
	const candidates = [];
	if (typeof agentDir === "string" && agentDir !== "") {
		candidates.push(["the agent directory", agentDir]);
	}
	if (typeof env.HOME === "string" && env.HOME !== "") {
		candidates.push(["the home directory", env.HOME]);
	}
	if (typeof home === "string" && home !== "") {
		candidates.push(["the home directory", home]);
	}
	if (typeof cwd === "string" && cwd !== "") {
		candidates.push(["the working directory", cwd]);
	}
	const seen = new Set();
	const targets = [];
	for (const [label, value] of candidates) {
		const absolute = resolve(value);
		const physical = physicalDirectory(absolute, directory);
		const target = physical === undefined ? absolute : resolve(physical);
		if (seen.has(target)) continue;
		seen.add(target);
		targets.push({ label, target });
	}
	return targets;
}

function scopeRefusal(root, targets) {
	for (const { label, target } of targets) {
		if (containsPath(root, target)) {
			return `skipping trash root ${JSON.stringify(root)}: it contains ${label} ${JSON.stringify(target)}`;
		}
	}
	return undefined;
}

function isTrashOff(env) {
	return typeof env.PIA_TRASH === "string" && env.PIA_TRASH.trim().toLowerCase() === "off";
}

/**
 * Resolve the OS trash roots the sandbox may additionally write.
 *
 * Explicit `PIA_TRASH_ROOTS` entries are validated even when `PIA_TRASH=off`;
 * any invalid entry throws so startup fails before home files are written.
 * Platform defaults are best-effort: missing, aliased or unsafe directories
 * are skipped with warnings instead of blocking launch.
 *
 * @param {object} [options]
 * @param {"win32" | "darwin" | string} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {() => string} [options.homedir]
 * @param {string | (() => string)} [options.cwd]
 * @param {string} [options.agentDir]
 * @param {number} [options.uid]
 * @param {(path: string) => string | undefined} [options.directory]
 * @param {(path: string) => { uid?: number, mode?: number }} [options.stat]
 * @param {(path: string) => { isSymbolicLink(): boolean, isDirectory(): boolean }} [options.lstat]
 * @param {(path: string, options?: { mode?: number }) => void} [options.mkdir]
 * @param {(path: string, mode: number) => void} [options.chmod]
 * @returns {{ roots: string[], warnings: string[] }}
 */
export function resolveTrashRoots(options = {}) {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const homedirOption = options.homedir ?? osHomedir;
	const home = typeof homedirOption === "function" ? homedirOption() : homedirOption;
	const cwdOption = options.cwd ?? process.cwd();
	const cwd = typeof cwdOption === "function" ? cwdOption() : cwdOption;
	const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
	const directory = options.directory ?? existingDirectory;
	const stat = options.stat ?? statSync;
	const operations = {
		lstat: options.lstat ?? lstatSync,
		mkdir: options.mkdir ?? mkdirSync,
		chmod: options.chmod ?? chmodSync,
	};

	const explicitValue = env.PIA_TRASH_ROOTS;
	const hasExplicit = explicitValue !== undefined;
	let explicitRoots;
	if (hasExplicit) {
		const entries = String(explicitValue).split(delimiter).filter((entry) => entry !== "");
		explicitRoots = validateExplicitRoots(entries, directory, stat, uid);
	}

	if (isTrashOff(env)) return { roots: [], warnings: [] };
	if (platform === "win32") return { roots: [], warnings: [] };

	const warnings = [];
	const roots = [];
	const targets = scopeTargets({ agentDir: options.agentDir ?? env.PIA_AGENT_DIR, env, home, cwd, directory });

	if (hasExplicit) {
		if (explicitRoots.length === 0) {
			warnings.push("PIA_TRASH_ROOTS is empty; no trash directory was granted");
		} else {
			for (const root of explicitRoots) {
				const refusal = scopeRefusal(root, targets);
				if (refusal !== undefined) {
					warnings.push(refusal);
					continue;
				}
				roots.push(root);
			}
		}
	} else {
		ensureDefaultTrashRoots(platform, home, env, operations);
		for (const candidate of defaultTrashRoots(platform, home, env)) {
			const { physical, refusal } = inspectDefault(candidate, directory, stat, uid);
			if (physical === undefined) {
				if (refusal !== undefined) {
					warnings.push(`default trash path ${JSON.stringify(candidate)} ${refusal}`);
				}
				continue;
			}
			const scope = scopeRefusal(physical, targets);
			if (scope !== undefined) {
				warnings.push(scope);
				continue;
			}
			roots.push(physical);
		}
	}

	return { roots: [...new Set(roots)], warnings };
}
