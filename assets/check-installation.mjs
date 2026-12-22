import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export function buildReport({ platform, commands, files }) {
	const checks = [
		...Object.entries(commands).map(([name, available]) => ({
			id: `command:${name}`,
			state: available ? "available" : "missing",
			required: name !== "zsh" || platform !== "win32",
		})),
		...Object.entries(files).map(([name, available]) => ({
			id: `file:${name}`,
			state: available ? "available" : "missing",
			required: !name.startsWith("third-party/picc-permission-modes/") && (name !== "bin/pi-agent.ps1" || platform === "win32"),
		})),
	];
	return {
		platform,
		ok: checks.every((check) => !check.required || check.state === "available"),
		checks,
		limitations: [
			"Checks presence only, not versions, compatibility, credentials or runtime behavior.",
			"Does not read .env or prove capability or platform acceptance.",
			...(platform === "win32" ? ["PowerShell session entry exists but native Windows runtime acceptance is pending."] : []),
		],
	};
}

export function collectInstallation(root, env = process.env, platform = process.platform) {
	const present = (path, executable = false) => {
		try {
			if (!statSync(path).isFile()) return false;
			accessSync(path, executable && platform !== "win32" ? constants.X_OK : constants.R_OK);
			return true;
		} catch {
			return false;
		}
	};
	const pathValue = Object.entries(env).find(([name]) => platform === "win32" ? name.toUpperCase() === "PATH" : name === "PATH")?.[1] ?? "";
	const extensions = platform === "win32" ? [".exe", ".cmd", ".bat", ".com"] : [""];
	const available = (name) => pathValue.split(delimiter).filter(Boolean).some((directory) =>
		extensions.some((extension) => present(join(directory, name + extension), true)));
	return buildReport({
		platform,
		commands: Object.fromEntries(["node", "pi", "git", "zsh"].map((name) => [name, available(name)])),
		files: Object.fromEntries([
			"assets/prepare-home.mjs",
			"assets/pi-permission.ts",
			"assets/permission-rules.json",
			"assets/permission-modes.json",
			"bin/pi-agent.ps1",
			"third-party/pi-permission-rules/lib/rules.js",
			"third-party/picc-permission-modes/index.ts",
		].map((name) => [name, present(join(root, name))])),
	});
}
