import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TRASH = fileURLToPath(new URL("../../bin/trash", import.meta.url));

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
		throw error;
	}
}

export function movePathToTrashSync(target, options = {}) {
	if (typeof options.trash === "function") {
		options.trash(target);
	} else {
		const executable = resolve(options.trashExecutable ?? DEFAULT_TRASH);
		const result = spawnSync(executable, [target], {
			encoding: "utf8",
			timeout: 30000,
			maxBuffer: 1024 * 1024,
		});
		if (result.error) {
			throw new Error(`The OS trash helper could not move ${target} to the real trash: ${result.error.message}`, {
				cause: result.error,
			});
		}
		if (result.status !== 0) {
			const detail = String(result.stderr || result.stdout || "").trim() || `exit status ${result.status}`;
			throw new Error(`The OS trash helper could not move ${target} to the real trash: ${detail}`);
		}
	}
	if (lstatOrNull(target) !== null) {
		throw new Error(`The OS trash helper reported success but ${basename(target)} is still present at ${target}.`);
	}
}
