import { displayCapabilities } from "./prerequisites.mjs";
import { LinuxXvfbVirtualGlProvider } from "./linux-xvfb-virtualgl.mjs";
import { WinHiddenDesktopProvider } from "./win-hidden-desktop.mjs";

export function providerCandidates(platform = process.platform) {
	if (platform === "win32") {
		return [
			{ kind: "win-hidden-desktop", preview: false, implemented: true },
			{ kind: "win-idd", preview: false, implemented: false },
		];
	}
	if (platform === "linux") return [{ kind: "linux-xvfb-virtualgl", preview: true, implemented: true }];
	return [{ kind: "macos-provider", preview: false, implemented: false }];
}

export function selectDisplayProvider(options = {}) {
	const platform = options.platform || process.platform;
	const capabilities = options.capabilities || displayCapabilities({ config: options.config, platform, env: options.env, pkgRoot: options.pkgRoot });
	const candidates = providerCandidates(platform);
	const chosen = candidates.find((candidate) => candidate.implemented);
	if (!capabilities.ready) {
		return { provider: null, candidates, capabilities, reason: capabilities.reason || "provider_unavailable" };
	}
	const base = { ...(options.providerOptions || {}) };
	for (const key of [
		"spawnImpl", "helperPath", "workDir", "readyTimeoutMs", "readyGraceMs", "stopTimeoutMs",
		"displayBase", "width", "height", "fileExists", "displayReady", "gpuReadable", "signalGroup",
		"onOutput", "onExit", "killTree", "checks", "feature", "featureSource", "blenderExe",
		"xvfbPath", "vglrunPath", "pkgRoot",
	]) {
		if (Object.prototype.hasOwnProperty.call(options, key)) base[key] = options[key];
	}
	if (chosen?.kind === "win-hidden-desktop") {
		return {
			provider: new WinHiddenDesktopProvider({ ...base, config: options.config, env: options.env, platform, helperPath: options.helperPath ?? base.helperPath }),
			candidates,
			capabilities,
			reason: null,
		};
	}
	if (chosen?.kind === "linux-xvfb-virtualgl") {
		return {
			provider: new LinuxXvfbVirtualGlProvider({ ...base, config: options.config, env: options.env, platform }),
			candidates,
			capabilities,
			reason: null,
		};
	}
	return { provider: null, candidates, capabilities, reason: "provider_unavailable" };
}
