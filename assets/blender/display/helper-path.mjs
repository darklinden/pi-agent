import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HELPER_EXE = "dsh-blender-hidden-desktop.exe";

export function isHelperFile(file) {
	try {
		return fs.statSync(file).isFile();
	} catch {
		return false;
	}
}

export function resolveHiddenDesktopHelper(options = {}) {
	const env = options.env || process.env;
	const root = options.pkgRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	const checked = [];
	const override = String(env.PIA_HIDDEN_DESKTOP_HELPER || "").trim();
	if (override) {
		const source = "env:PIA_HIDDEN_DESKTOP_HELPER";
		checked.push(`${source}=${override}`);
		if (isHelperFile(override)) return { path: override, source, checked, detail: `${override} (${source})` };
		return { path: null, source, checked, detail: `PIA_HIDDEN_DESKTOP_HELPER points to a missing file: ${override}` };
	}
	const candidates = [
		{ file: path.join(root, "vendor", "win-hidden-desktop", HELPER_EXE), source: "vendor/win-hidden-desktop" },
		{ file: path.join(root, "native", "win-hidden-desktop", "out", HELPER_EXE), source: "native/win-hidden-desktop/out" },
	];
	for (const candidate of candidates) {
		checked.push(candidate.file);
		if (isHelperFile(candidate.file)) return { path: candidate.file, source: candidate.source, checked, detail: `${candidate.file} (${candidate.source})` };
	}
	return { path: null, source: "none", checked, detail: `hidden-desktop helper not found (checked ${checked.join(", ")})` };
}
