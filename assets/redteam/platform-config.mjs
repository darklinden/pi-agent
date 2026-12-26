import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function configPathOf(root) {
	if (typeof root !== "string" || root === "") throw new Error("redteam configuration requires an explicit home-local root");
	return join(root, "config.json");
}

export function defaultToolkitDir(root) {
	if (typeof root !== "string" || root === "") throw new Error("redteam toolkit requires an explicit home-local root");
	return join(root, "toolkit");
}

export function loadPlatformConfig(root) {
	const path = configPathOf(root);
	if (!existsSync(path)) return { path, exists: false, toolkitDir: "", nucleiTemplatesDir: "" };
	try {
		const raw = JSON.parse(readFileSync(path, "utf8"));
		return {
			path,
			exists: true,
			toolkitDir: typeof raw?.toolkitDir === "string" ? raw.toolkitDir.trim() : "",
			nucleiTemplatesDir: typeof raw?.nucleiTemplatesDir === "string" ? raw.nucleiTemplatesDir.trim() : "",
		};
	} catch (error) {
		return { path, exists: true, toolkitDir: "", nucleiTemplatesDir: "", error: error?.message || String(error) };
	}
}

export function toolkitDirOf(config, root) {
	const configured = config?.toolkitDir ?? loadPlatformConfig(root).toolkitDir;
	return configured ? resolve(root, configured) : defaultToolkitDir(root);
}

export function nucleiTemplatesDirOf(config, root) {
	const configured = config?.nucleiTemplatesDir ?? loadPlatformConfig(root).nucleiTemplatesDir;
	if (!configured) return null;
	const candidate = resolve(root, configured);
	return existsSync(candidate) ? candidate : null;
}
