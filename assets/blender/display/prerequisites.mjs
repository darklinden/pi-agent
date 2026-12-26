import fs from "node:fs";
import path from "node:path";
import { resolveVirtualGuiFeature, VIRTUAL_GUI_V0_RELEASED } from "./feature.mjs";
import { resolveHiddenDesktopHelper } from "./helper-path.mjs";

const WINDOWS = [
	{
		id: "win-hidden-desktop-helper",
		label: "Windows hidden-desktop helper",
		check: "a reviewed dsh-blender-hidden-desktop.exe helper is present",
		install: "place the helper under assets/blender/vendor/win-hidden-desktop/ or assets/blender/native/win-hidden-desktop/out/, or set PIA_HIDDEN_DESKTOP_HELPER to its path",
		needsRoot: false,
	},
	{
		id: "blender",
		label: "Blender 4.2.10 LTS",
		check: "PIA_BLENDER_EXE or auto-detected blender.exe exists",
		install: "set PIA_BLENDER_EXE or install Blender 4.2.10 LTS",
		needsRoot: false,
	},
];

const LINUX = [
	{
		id: "xvfb",
		label: "Xvfb",
		check: "Xvfb is on PATH",
		install: "Ubuntu/Debian: sudo apt-get install -y xvfb (or /blender doctor --fix on Ubuntu 22.04/24.04 or Debian 12 with pkexec); Fedora: sudo dnf install -y xorg-x11-server-Xvfb; Arch: sudo pacman -S --needed xorg-server-xvfb",
		needsRoot: true,
	},
	{
		id: "virtualgl",
		label: "VirtualGL (vglrun)",
		check: "vglrun is on PATH (required for hardware GL; without it Linux runs preview-only llvmpipe)",
		install: "add the official VirtualGL APT repository (https://github.com/VirtualGL/repo), run sudo apt-get update, then sudo apt-get install -y virtualgl; Ubuntu 22.04/24.04 and Debian 12 archives have no virtualgl package, so apt-get install virtualgl without that repository is not a valid step",
		needsRoot: true,
		optional: true,
	},
	{
		id: "gpu-device",
		label: "/dev/dri readable by the Gateway user",
		check: "/dev/dri exists and a render node is readable (required for hardware GL)",
		install: "add the Gateway user to the video/render group, then log out and back in; fix udev permissions instead of running as root",
		needsRoot: true,
		optional: true,
	},
	{
		id: "blender",
		label: "Blender 4.2.10 LTS",
		check: "PIA_BLENDER_EXE or PATH blender exists",
		install: "set PIA_BLENDER_EXE to the Blender 4.2.10 LTS binary or install it on PATH",
		needsRoot: false,
	},
];

const MAC = [
	{
		id: "mac-provider",
		label: "virtual-gui provider",
		check: "a macOS provider is implemented",
		install: "use user-gui or blender_run on macOS; virtual-gui is not supported on macOS",
		needsRoot: false,
	},
];

export function prerequisiteTable(platform) {
	if (platform === "win32") return WINDOWS.map((row) => ({ ...row }));
	if (platform === "linux") return LINUX.map((row) => ({ ...row }));
	return MAC.map((row) => ({ ...row }));
}

export function onPath(command, env = process.env, platform = process.platform) {
	const exts = platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
	for (const dir of String(env.PATH || "").split(path.delimiter)) {
		if (!dir) continue;
		for (const ext of exts) {
			const candidate = path.join(dir, command + ext);
			try {
				if (fs.statSync(candidate).isFile()) return candidate;
			} catch {}
		}
	}
	return null;
}

export function canReadLinuxGpu() {
	try {
		const names = fs.readdirSync("/dev/dri");
		const node = names.find((name) => name.startsWith("renderD"));
		if (!node) return { ok: false, detail: "/dev/dri has no renderD node" };
		fs.accessSync(path.join("/dev/dri", node), fs.constants.R_OK);
		return { ok: true, detail: `/dev/dri/${node} readable` };
	} catch (error) {
		return { ok: false, detail: `cannot read /dev/dri: ${String(error?.message || error)}` };
	}
}

function probeOne(spec, platform, env, options) {
	if (Object.prototype.hasOwnProperty.call(options.checks || {}, spec.id)) {
		return { ...spec, ok: options.checks[spec.id] === true, detail: "test override" };
	}
	if (spec.id === "blender") {
		const exe = String(options.blenderExe || "");
		const exists = options.fileExists || fs.existsSync;
		let ok = false;
		if (exe) {
			try {
				ok = Boolean(exists(exe));
			} catch {
				ok = false;
			}
		}
		return { ...spec, ok, detail: ok ? exe : "blender executable not found" };
	}
	if (spec.id === "xvfb") {
		const found = onPath("Xvfb", env, platform);
		return { ...spec, ok: Boolean(found), detail: found || "Xvfb not on PATH" };
	}
	if (spec.id === "virtualgl") {
		const found = onPath("vglrun", env, platform);
		return { ...spec, ok: Boolean(found), detail: found || "vglrun not on PATH (required for hardware GL)" };
	}
	if (spec.id === "gpu-device") {
		const gpu = options.gpuReadable ? { ok: options.gpuReadable(), detail: "injected GPU probe" } : canReadLinuxGpu();
		return { ...spec, ok: gpu.ok, detail: gpu.detail };
	}
	if (spec.id === "win-hidden-desktop-helper") {
		const helper = resolveHiddenDesktopHelper({ env, pkgRoot: options.pkgRoot });
		return { ...spec, ok: Boolean(helper.path), detail: helper.detail };
	}
	return { ...spec, ok: false, detail: platform === "darwin" ? "not implemented for macOS" : "not implemented" };
}

export function buildDisplayCapabilities(options = {}) {
	const platform = options.platform || process.platform;
	const env = options.env || process.env;
	const feature = resolveVirtualGuiFeature({
		configured: options.configured,
		source: options.source,
		platform,
		v0Released: options.v0Released ?? VIRTUAL_GUI_V0_RELEASED,
	});
	const prerequisites = prerequisiteTable(platform).map((spec) => probeOne(spec, platform, env, options));
	const missingRequired = prerequisites.filter((p) => !p.ok && p.optional !== true).map((p) => p.id);
	const missingOptional = prerequisites.filter((p) => !p.ok && p.optional === true).map((p) => p.id);
	const missing = prerequisites.filter((p) => !p.ok).map((p) => p.id);
	const providerImplemented = options.providerImplemented === true;
	const enabled = feature.value !== "off";
	const preview = platform === "linux" && feature.value === "on";
	const hardware_gl = missingRequired.length === 0 && missingOptional.length === 0;
	const ready = enabled && providerImplemented && missingRequired.length === 0;
	const reason = !enabled
		? feature.source.startsWith("default")
			? "feature_disabled"
			: `feature_disabled:${feature.source}`
		: !providerImplemented
			? "provider_unavailable"
			: missingRequired.length
				? "prerequisites_missing"
				: null;
	const requiredRows = prerequisites.filter((p) => !p.ok && p.optional !== true);
	const optionalRows = prerequisites.filter((p) => !p.ok && p.optional === true);
	const fix = !enabled
		? "set features.virtualGui=on in dsh-blender.config.json (or PIA_BLENDER_VIRTUAL_GUI=on) after the platform prerequisites are installed"
		: !providerImplemented
			? "virtual-gui provider is not implemented for this platform; on macOS use user-gui or blender_run"
			: requiredRows.length
				? `install the missing prerequisites: ${requiredRows.map((p) => `${p.label} (${p.install})`).join("; ")}${optionalRows.length ? `; hardware GL additionally needs ${optionalRows.map((p) => `${p.label} (${p.install})`).join("; ")}` : ""}`
				: optionalRows.length
					? `preview-only: hardware GL unavailable; install ${optionalRows.map((p) => `${p.label} (${p.install})`).join("; ")}`
					: "";
	return {
		platform,
		provider: platform === "win32" ? "win-hidden-desktop" : platform === "linux" ? "linux-xvfb-virtualgl" : null,
		provider_implemented: providerImplemented,
		feature: feature.value,
		feature_source: feature.source,
		enabled,
		preview,
		hardware_gl,
		ready,
		needs_approval: enabled,
		prerequisites,
		missing,
		reason,
		fix,
	};
}

export function displayCapabilities(options) {
	const platform = options.platform || process.platform;
	const config = options.config || {};
	return buildDisplayCapabilities({
		platform,
		configured: config.features?.virtualGui,
		source: config.features?.source,
		env: options.env,
		blenderExe: config.blenderExe || undefined,
		pkgRoot: options.pkgRoot,
		checks: options.checks,
		fileExists: options.fileExists,
		gpuReadable: options.gpuReadable,
		providerImplemented: platform === "win32" || platform === "linux",
	});
}
