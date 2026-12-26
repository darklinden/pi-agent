import fs from "node:fs";
import { spawn as nodeSpawn } from "node:child_process";
import { onPath } from "./prerequisites.mjs";

const OUTPUT_LIMIT = 8192;
const INSTALL_TIMEOUT_MS = 30 * 60 * 1000;
const UBUNTU_ONE_CLICK = new Set(["22.04", "24.04"]);
const DEBIAN_ONE_CLICK = new Set(["12"]);
const ONE_CLICK_ARGV = ["pkexec", "apt-get", "install", "-y", "xvfb"];

function readOsRelease(readFile) {
	let raw;
	try {
		raw = readFile("/etc/os-release");
	} catch {
		return { id: "", version: "" };
	}
	const values = {};
	for (const line of raw.split(/\r?\n/)) {
		const match = /^([A-Z_]+)=(.*)$/.exec(line);
		if (!match) continue;
		values[match[1]] = match[2].replace(/^"|"$/g, "");
	}
	return { id: (values.ID || "").toLowerCase(), version: values.VERSION_ID || "" };
}

export function detectDistro(input = {}) {
	if (input.distro) return input.distro;
	if ((input.platform || process.platform) !== "linux") return { id: "", version: "" };
	return readOsRelease(input.readFile || ((file) => fs.readFileSync(file, "utf8")));
}

function debianFamily(distro) {
	return distro.id === "ubuntu" || distro.id === "debian";
}

function oneClickAllowed(distro) {
	if (distro.id === "ubuntu") return UBUNTU_ONE_CLICK.has(distro.version);
	if (distro.id === "debian") return DEBIAN_ONE_CLICK.has(distro.version);
	return false;
}

function manualCommand(distro) {
	if (debianFamily(distro)) return "sudo apt-get install -y xvfb";
	if (distro.id === "fedora") return "sudo dnf install -y xorg-x11-server-Xvfb";
	if (distro.id === "arch") return "sudo pacman -S --needed xorg-server-xvfb";
	return "install Xvfb with your distribution package manager";
}

function xvfbPlan(status, distro, hasPkexec) {
	const base = { id: status.id, label: status.label, ok: status.ok, needsRoot: true };
	if (debianFamily(distro) && oneClickAllowed(distro) && hasPkexec) {
		const argv = [...ONE_CLICK_ARGV];
		const command = argv.join(" ");
		return {
			...base,
			supported: true,
			oneClick: argv,
			command,
			steps: [{ description: "Authenticate with polkit and install Xvfb from the distribution archive", command }],
		};
	}
	const reason = debianFamily(distro) && !oneClickAllowed(distro)
		? "this distribution release is not a supported one-click target"
		: debianFamily(distro)
			? "polkit/pkexec is not available; run the command with sudo"
			: "no supported one-click path for this distribution; run the command manually";
	const command = manualCommand(distro);
	return {
		...base,
		supported: false,
		oneClick: null,
		command,
		steps: [{ description: "Install Xvfb with the distribution package manager, then re-check capabilities", command }],
		reason,
	};
}

function virtualglPlan(status) {
	const steps = [
		{
			description: "Add the official VirtualGL APT repository (packages.ubuntu.com and packages.debian.org have no virtualgl package)",
			command: "add the official VirtualGL APT repository: https://github.com/VirtualGL/repo",
		},
		{ description: "Refresh package lists", command: "sudo apt-get update" },
		{ description: "Install VirtualGL from that repository", command: "sudo apt-get install -y virtualgl" },
		{ description: "Verify the EGL transport on the real GPU (llvmpipe is preview-only)", command: "vglrun -d egl glxinfo -B" },
	];
	return {
		id: status.id,
		label: status.label,
		ok: status.ok,
		needsRoot: true,
		supported: false,
		oneClick: null,
		command: steps.map((step) => step.command).join("; "),
		steps,
		reason: "VirtualGL is not in the Ubuntu 22.04/24.04 or Debian 12 archives; the official repository step must run first, so this is never a one-click install",
	};
}

function gpuPlan(status) {
	const command = "sudo usermod -aG video,render $USER  # then log out and back in";
	return {
		id: status.id,
		label: status.label,
		ok: status.ok,
		needsRoot: true,
		supported: false,
		oneClick: null,
		command,
		steps: [{ description: "Grant the Gateway user read access to /dev/dri, then re-open the session", command }],
		reason: "GPU driver installation is never automated; only group membership is suggested",
	};
}

function manualPlan(status, reason) {
	return {
		id: status.id,
		label: status.label,
		ok: status.ok,
		needsRoot: status.needsRoot,
		supported: false,
		oneClick: null,
		command: status.install,
		steps: [{ description: status.install, command: status.install }],
		reason,
	};
}

function planFor(status, input, distro, hasPkexec) {
	const platform = input.platform || process.platform;
	if (status.id === "xvfb") return xvfbPlan(status, distro, hasPkexec);
	if (status.id === "virtualgl") return virtualglPlan(status);
	if (status.id === "gpu-device") return gpuPlan(status);
	if (status.id === "win-hidden-desktop-helper") {
		return manualPlan(status, "no prebuilt helper is bundled with this pi-agent checkout; supply a reviewed helper through PIA_HIDDEN_DESKTOP_HELPER or the vendor path");
	}
	if (status.id === "blender") {
		return manualPlan(status, platform === "linux" ? "install Blender 4.2.10 LTS or point PIA_BLENDER_EXE at it" : "install Blender 4.2.10 LTS or set PIA_BLENDER_EXE");
	}
	if (status.id === "mac-provider") return manualPlan(status, "virtual-gui has no provider on macOS; use user-gui or blender_run");
	return manualPlan(status, "no automated installer for this prerequisite");
}

export function buildInstallPlans(capabilities, input = {}) {
	const distro = detectDistro(input);
	const env = input.env || process.env;
	const hasPkexec = input.hasPkexec ?? onPath("pkexec", env) !== null;
	return (capabilities?.prerequisites || []).map((status) => planFor(status, input, distro, hasPkexec));
}

function tail(text) {
	return text.length > OUTPUT_LIMIT ? text.slice(-OUTPUT_LIMIT) : text;
}

function isAllowedOneClick(plan) {
	if (!plan || plan.id !== "xvfb" || plan.supported !== true || !Array.isArray(plan.oneClick)) return false;
	const argv = plan.oneClick.map(String);
	return argv.length === ONE_CLICK_ARGV.length && argv.every((part, index) => part === ONE_CLICK_ARGV[index]);
}

function killInstallerTree(child, platform, custom) {
	if (typeof custom === "function") {
		custom(child);
		return null;
	}
	let failure = null;
	let signalled = false;
	if (platform !== "win32" && Number.isInteger(child?.pid) && child.pid > 0) {
		try {
			process.kill(-child.pid, "SIGKILL");
			signalled = true;
		} catch (error) {
			if (error?.code === "ESRCH") signalled = true;
			else failure = error;
		}
	}
	try {
		const direct = child?.kill?.("SIGKILL") === true;
		if (direct) signalled = true;
		else if (!signalled) failure ??= new Error("installer process did not accept SIGKILL");
	} catch (error) {
		if (!signalled) failure ??= error;
	}
	return failure;
}

export async function runInstallPlan(plan, opts = {}) {
	const platform = opts.platform || process.platform;
	if (platform === "win32" || !isAllowedOneClick(plan)) {
		const error = plan && !plan.oneClick ? `no one-click install command for ${plan.id}` : "refusing an unsupported one-click install command";
		return { ok: false, code: null, stdout: "", stderr: "", error };
	}
	const [command, ...args] = plan.oneClick.map(String);
	const spawnImpl = opts.spawnImpl || nodeSpawn;
	return await new Promise((resolve) => {
		let child;
		try {
			child = spawnImpl(command, args, { shell: false, detached: platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: opts.env || process.env, windowsHide: true });
		} catch (error) {
			resolve({ ok: false, code: null, stdout: "", stderr: "", error: String(error?.message || error) });
			return;
		}
		let stdout = "";
		let stderr = "";
		let settled = false;
		let timer = null;
		let killTimer = null;
		let timedOut = false;
		let cleanupError = null;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			if (killTimer) clearTimeout(killTimer);
			resolve(result);
		};
		const timeoutMs = opts.timeoutMs ?? INSTALL_TIMEOUT_MS;
		timer = setTimeout(() => {
			timedOut = true;
			try {
				cleanupError = killInstallerTree(child, platform, opts.killTree);
			} catch (error) {
				cleanupError = error;
			}
			const graceMs = Math.max(0, Number(opts.killGraceMs ?? 1000));
			killTimer = setTimeout(() => {
				const detail = cleanupError
					? `install timed out; process-tree termination was not confirmed: ${String(cleanupError?.message || cleanupError)}`
					: `install timed out; process-tree exit was not confirmed within ${graceMs}ms`;
				finish({ ok: false, code: null, stdout: tail(stdout), stderr: tail(stderr), error: detail });
			}, graceMs);
			killTimer.unref?.();
		}, timeoutMs);
		timer.unref?.();
		child.stdout?.on("data", (chunk) => {
			stdout = tail(stdout + chunk.toString());
		});
		child.stderr?.on("data", (chunk) => {
			stderr = tail(stderr + chunk.toString());
		});
		child.once("error", (error) => {
			finish({ ok: false, code: null, stdout: tail(stdout), stderr: tail(stderr), error: String(error?.message || error) });
		});
		child.once("close", (code) => {
			if (timedOut) {
				const error = cleanupError
					? `install timed out; process-tree termination was not confirmed: ${String(cleanupError?.message || cleanupError)}`
					: "install timed out";
				finish({ ok: false, code: null, stdout: tail(stdout), stderr: tail(stderr), error });
				return;
			}
			finish({ ok: code === 0, code: typeof code === "number" ? code : null, stdout: tail(stdout), stderr: tail(stderr) });
		});
	});
}
