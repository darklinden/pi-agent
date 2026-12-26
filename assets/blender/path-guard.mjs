import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export class GuardPathError extends Error {
	constructor(message, path) {
		super(message);
		this.name = "GuardPathError";
		this.code = "path_outside_guard";
		this.path = path;
	}
}

export function guardRootOf(config, cwd = process.cwd()) {
	return resolve(config?.guardRoot ?? cwd);
}

export function assertGuardedPath(root, target, label = "path") {
	const rootPath = resolve(root);
	const requested = resolve(target);
	let realRoot;
	try {
		realRoot = realpathSync(rootPath);
	} catch {
		throw new GuardPathError(`${label} guard root is unavailable: ${rootPath}`, requested);
	}
	const rel = relative(rootPath, requested);
	if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
		throw new GuardPathError(`${label} must stay inside guard root ${rootPath}: ${requested}`, requested);
	}
	let current = realRoot;
	if (rel !== "") {
		const parts = rel.split(sep);
		for (let index = 0; index < parts.length; index += 1) {
			current = join(current, parts[index]);
			const existing = lstatSync(current, { throwIfNoEntry: false });
			if (!existing) break;
			if (existing.isSymbolicLink()) throw new GuardPathError(`${label} cannot traverse or target a symbolic link: ${current}`, requested);
			if (index < parts.length - 1 && !existing.isDirectory()) throw new GuardPathError(`${label} has a non-directory parent: ${current}`, requested);
		}
	}
	return { requested, root: realRoot };
}
