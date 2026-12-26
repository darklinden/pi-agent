import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync, utimesSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawnSync, spawn as nodeSpawn } from "node:child_process";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveVirtualGuiFeature, parseVirtualGuiFeature } from "../assets/blender/display/feature.mjs";
import { resolveVirtualGuiLimits, systemVirtualGuiLimits, clampVirtualGuiLimit, VIRTUAL_GUI_DEFAULT_MAX, VIRTUAL_GUI_LOW_RESOURCE_MAX, VIRTUAL_GUI_MAX_CEILING, LOW_RESOURCE_TOTAL_MEM_BYTES, LOW_RESOURCE_FREE_MEM_BYTES } from "../assets/blender/display/limits.mjs";
import { buildDisplayCapabilities, displayCapabilities, onPath, prerequisiteTable } from "../assets/blender/display/prerequisites.mjs";
import { resolveHiddenDesktopHelper, isHelperFile, HELPER_EXE } from "../assets/blender/display/helper-path.mjs";
import { buildInstallPlans, detectDistro, runInstallPlan } from "../assets/blender/display/install.mjs";
import { DisplayProviderError } from "../assets/blender/display/errors.mjs";
import { providerCandidates, selectDisplayProvider } from "../assets/blender/display/provider.mjs";
import { LinuxXvfbVirtualGlProvider } from "../assets/blender/display/linux-xvfb-virtualgl.mjs";
import { WinHiddenDesktopProvider } from "../assets/blender/display/win-hidden-desktop.mjs";
import { loadBlenderConfig } from "../assets/blender/config.mjs";
import { createVirtualGuiPermission } from "../assets/blender/virtual-gui-permission.mjs";
import { ORPHAN_GRACE_MS, VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS, startVirtualGuiGate } from "../assets/blender/virtual-gui.mjs";
import { createSession, OWNER_TTL_MS, runSessionAction, SessionRegistry, touchAgent, waitForAddonInstance } from "../assets/blender/session.mjs";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import { createBlenderExtension } from "../assets/blender/extension.mjs";
import { createBlenderSessionTool } from "../assets/blender/session-tool.mjs";
import { runVirtualGuiDoctorFix } from "../assets/blender/virtual-gui-doctor.mjs";

const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(PROJECT_ROOT, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(PROJECT_ROOT, "tmp"), { recursive: true });
	const root = mkdtempSync(join(PROJECT_ROOT, "tmp", `blender-virtual-gui-${label}-`));
	fixtures.add(root);
	return root;
}

function executableFile(file) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(file, 0o755);
	return file;
}

function fakeChild(pid) {
	const child = new EventEmitter();
	child.pid = pid;
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.exitCode = null;
	child.signalCode = null;
	child.killCalls = [];
	child.kill = (signal = "SIGTERM") => {
		child.killCalls.push(signal);
		child.exitCode = 0;
		child.emit("exit", 0, null);
		return true;
	};
	child.finish = (code = 0) => {
		child.exitCode = code;
		child.emit("exit", code, null);
	};
	return child;
}

function fakeSignalGroup(records) {
	return (child, signal) => {
		records.push({ pid: child.pid, signal });
		child.signalCode = signal;
		child.exitCode = null;
		child.emit("exit", null, signal);
	};
}

test("virtual-gui feature defaults, invalid values and Linux auto gate follow the reference", () => {
	assert.equal(parseVirtualGuiFeature("on"), "on");
	assert.equal(parseVirtualGuiFeature("preview"), "on");
	assert.equal(parseVirtualGuiFeature("auto"), "auto");
	assert.equal(parseVirtualGuiFeature("off"), "off");
	assert.equal(parseVirtualGuiFeature("maybe"), null);
	assert.deepEqual(resolveVirtualGuiFeature({ platform: "win32" }), { value: "auto", source: "default:v0" });
	assert.deepEqual(resolveVirtualGuiFeature({ platform: "linux" }), { value: "off", source: "default:non-windows" });
	assert.deepEqual(resolveVirtualGuiFeature({ platform: "darwin", configured: "on", source: "file:/tmp/config" }), { value: "on", source: "file:/tmp/config" });
	assert.deepEqual(resolveVirtualGuiFeature({ platform: "linux", configured: "auto", source: "file:/tmp/config" }), { value: "off", source: "file:/tmp/config:auto-is-windows-only" });
	assert.deepEqual(resolveVirtualGuiFeature({ platform: "linux", configured: "sometimes", source: "env:PIA_BLENDER_VIRTUAL_GUI" }), { value: "off", source: "env:PIA_BLENDER_VIRTUAL_GUI:invalid" });
});

test("virtual-gui limits honor PIA config, env override, ceiling and low-memory ceiling", () => {
	assert.equal(clampVirtualGuiLimit(undefined, 4), 4);
	assert.equal(clampVirtualGuiLimit(0, 4), 4);
	assert.equal(clampVirtualGuiLimit(3.9, 4), 3);
	assert.equal(clampVirtualGuiLimit(999, 4), 16);
	const normal = resolveVirtualGuiLimits({ configured: 7, env: {}, totalMemBytes: 32 * 1024 ** 3, freeMemBytes: 20 * 1024 ** 3 });
	assert.deepEqual({ ...normal, total_mem_bytes: 1, free_mem_bytes: 1 }, { limit: 7, configured: 7, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 });
	const envWins = resolveVirtualGuiLimits({ configured: 7, env: { PIA_BLENDER_VIRTUAL_GUI_MAX: "12" }, totalMemBytes: 32 * 1024 ** 3, freeMemBytes: 20 * 1024 ** 3 });
	assert.equal(envWins.limit, 12);
	const dshIgnored = resolveVirtualGuiLimits({ configured: 5, env: { DSH_BLENDER_VIRTUAL_GUI_MAX: "14" }, totalMemBytes: 32 * 1024 ** 3, freeMemBytes: 20 * 1024 ** 3 });
	assert.equal(dshIgnored.limit, 5);
	const lowTotal = resolveVirtualGuiLimits({ configured: 9, env: {}, totalMemBytes: LOW_RESOURCE_TOTAL_MEM_BYTES - 1, freeMemBytes: LOW_RESOURCE_FREE_MEM_BYTES + 1 });
	assert.equal(lowTotal.limit, VIRTUAL_GUI_LOW_RESOURCE_MAX);
	assert.equal(lowTotal.configured, 9);
	assert.equal(lowTotal.low_resource, true);
	assert.equal(lowTotal.reason, "low_memory");
	const lowFree = resolveVirtualGuiLimits({ configured: 1, env: {}, totalMemBytes: LOW_RESOURCE_TOTAL_MEM_BYTES, freeMemBytes: LOW_RESOURCE_FREE_MEM_BYTES - 1 });
	assert.equal(lowFree.limit, 1);
	assert.equal(lowFree.reason, "low_memory");
	const system = systemVirtualGuiLimits(3, {});
	assert.equal(system.configured, 3);
	assert.ok(system.limit >= 1 && system.limit <= 3);
	assert.equal(VIRTUAL_GUI_DEFAULT_MAX, 4);
	assert.equal(VIRTUAL_GUI_MAX_CEILING, 16);
});

test("platform gates and prerequisite status are explicit and never claim macOS support", () => {
	const root = fixture("caps");
	const blender = executableFile(join(root, "bin", "blender"));
	const helper = executableFile(join(root, HELPER_EXE));
	const darwin = buildDisplayCapabilities({ platform: "darwin", configured: "on", source: "env:PIA_BLENDER_VIRTUAL_GUI", env: {}, blenderExe: blender });
	assert.equal(darwin.provider, null);
	assert.equal(darwin.provider_implemented, false);
	assert.equal(darwin.enabled, true);
	assert.equal(darwin.ready, false);
	assert.equal(darwin.reason, "provider_unavailable");
	assert.deepEqual(darwin.missing, ["mac-provider"]);
	assert.match(darwin.prerequisites[0].install, /not supported on macOS/);
	assert.match(darwin.fix, /not implemented/);
	const darwinOff = displayCapabilities({ config: { platform: "darwin", features: { virtualGui: "", source: "default" }, blenderExe: blender }, platform: "darwin", env: {} });
	assert.equal(darwinOff.feature, "off");
	assert.equal(darwinOff.reason, "feature_disabled");
	assert.equal(darwinOff.ready, false);
	const winDefault = buildDisplayCapabilities({ platform: "win32", env: { PIA_HIDDEN_DESKTOP_HELPER: helper }, blenderExe: blender, providerImplemented: true });
	assert.equal(winDefault.feature, "auto");
	assert.equal(winDefault.feature_source, "default:v0");
	assert.equal(winDefault.enabled, true);
	assert.equal(winDefault.preview, false);
	assert.equal(winDefault.hardware_gl, true);
	assert.equal(winDefault.ready, true);
	assert.equal(winDefault.needs_approval, true);
	assert.equal(winDefault.fix, "");
	assert.equal(prerequisiteTable("win32").length, 2);
	const winMissing = buildDisplayCapabilities({ platform: "win32", env: { PIA_HIDDEN_DESKTOP_HELPER: join(root, "absent.exe") }, blenderExe: blender, providerImplemented: true });
	assert.equal(winMissing.ready, false);
	assert.equal(winMissing.reason, "prerequisites_missing");
	assert.deepEqual(winMissing.missing, ["win-hidden-desktop-helper"]);
	assert.match(winMissing.fix, /PIA_HIDDEN_DESKTOP_HELPER/);
	const linuxOff = buildDisplayCapabilities({ platform: "linux", env: {}, providerImplemented: true });
	assert.equal(linuxOff.feature, "off");
	assert.equal(linuxOff.enabled, false);
	assert.equal(linuxOff.ready, false);
	assert.equal(linuxOff.reason, "feature_disabled");
	const linuxPreview = buildDisplayCapabilities({ platform: "linux", configured: "on", source: "file:test-config", env: {}, providerImplemented: true, checks: { xvfb: true, virtualgl: false, "gpu-device": false, blender: true } });
	assert.equal(linuxPreview.enabled, true);
	assert.equal(linuxPreview.preview, true);
	assert.equal(linuxPreview.hardware_gl, false);
	assert.equal(linuxPreview.ready, true);
	assert.equal(linuxPreview.reason, null);
	assert.deepEqual(linuxPreview.missing, ["virtualgl", "gpu-device"]);
	assert.match(linuxPreview.fix, /preview-only/);
	assert.match(linuxPreview.fix, /VirtualGL/);
	const linuxHardware = buildDisplayCapabilities({ platform: "linux", configured: "on", source: "file:test-config", env: {}, providerImplemented: true, checks: { xvfb: true, virtualgl: true, "gpu-device": true, blender: true } });
	assert.equal(linuxHardware.hardware_gl, true);
	assert.equal(linuxHardware.ready, true);
	assert.equal(linuxHardware.preview, true);
	assert.equal(linuxHardware.fix, "");
	const linuxMissing = buildDisplayCapabilities({ platform: "linux", configured: "on", source: "file:test-config", env: {}, providerImplemented: true, checks: { xvfb: false, virtualgl: true, "gpu-device": true, blender: false } });
	assert.equal(linuxMissing.ready, false);
	assert.equal(linuxMissing.reason, "prerequisites_missing");
	assert.deepEqual(linuxMissing.missing, ["xvfb", "blender"]);
	assert.match(linuxMissing.fix, /Xvfb/);
	assert.equal(prerequisiteTable("linux").find((row) => row.id === "virtualgl").optional, true);
	assert.equal(prerequisiteTable("linux").find((row) => row.id === "gpu-device").optional, true);
});

test("hidden-desktop helper resolution is fail-closed for explicit overrides and accepts only PIA env names", () => {
	const root = fixture("helper");
	const helper = executableFile(join(root, "helper.exe"));
	const valid = resolveHiddenDesktopHelper({ env: { PIA_HIDDEN_DESKTOP_HELPER: helper }, pkgRoot: root });
	assert.equal(valid.path, helper);
	assert.equal(valid.source, "env:PIA_HIDDEN_DESKTOP_HELPER");
	const vendorRoot = join(root, "pkg-vendor");
	const vendor = executableFile(join(vendorRoot, "vendor", "win-hidden-desktop", HELPER_EXE));
	const nativeRoot = join(root, "pkg-native");
	const nativeHelper = executableFile(join(nativeRoot, "native", "win-hidden-desktop", "out", HELPER_EXE));
	const missingOverride = resolveHiddenDesktopHelper({ env: { PIA_HIDDEN_DESKTOP_HELPER: join(root, "missing.exe") }, pkgRoot: vendorRoot });
	assert.equal(missingOverride.path, null);
	assert.equal(missingOverride.source, "env:PIA_HIDDEN_DESKTOP_HELPER");
	assert.match(missingOverride.detail, /missing file/);
	const fromVendor = resolveHiddenDesktopHelper({ env: {}, pkgRoot: vendorRoot });
	assert.equal(fromVendor.path, vendor);
	assert.equal(fromVendor.source, "vendor/win-hidden-desktop");
	const fromNative = resolveHiddenDesktopHelper({ env: {}, pkgRoot: nativeRoot });
	assert.equal(fromNative.path, nativeHelper);
	assert.equal(fromNative.source, "native/win-hidden-desktop/out");
	const dshIgnored = resolveHiddenDesktopHelper({ env: { DSH_HIDDEN_DESKTOP_HELPER: helper }, pkgRoot: join(root, "empty-pkg") });
	assert.equal(dshIgnored.path, null);
	assert.equal(dshIgnored.source, "none");
	assert.equal(isHelperFile(root), false);
});

test("install plans match the limited reference matrix and never automate VirtualGL or GPU drivers", () => {
	assert.deepEqual(detectDistro({ platform: "linux", readFile: () => 'NAME="Ubuntu"\nID="ubuntu"\nVERSION_ID="24.04"\n' }), { id: "ubuntu", version: "24.04" });
	assert.deepEqual(detectDistro({ platform: "darwin", readFile: () => { throw new Error("must not read"); } }), { id: "", version: "" });
	assert.deepEqual(detectDistro({ platform: "linux", readFile: () => { throw new Error("missing"); } }), { id: "", version: "" });
	const linux = (frontend = {}) => ({
		platform: "linux",
		feature: "on",
		prerequisites: [
			{ id: "xvfb", label: "Xvfb", ok: frontend.xvfb === true, needsRoot: true, install: "manual xvfb" },
			{ id: "virtualgl", label: "VirtualGL (vglrun)", ok: frontend.virtualgl === true, needsRoot: true, optional: true, install: "official virtualgl repo" },
			{ id: "gpu-device", label: "/dev/dri readable by the Gateway user", ok: frontend.gpu === true, needsRoot: true, optional: true, install: "usermod video render" },
			{ id: "blender", label: "Blender 4.2.10 LTS", ok: frontend.blender === true, needsRoot: false, install: "set PIA_BLENDER_EXE" },
		],
	});
	for (const version of ["22.04", "24.04"]) {
		const plans = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "ubuntu", version }, hasPkexec: true });
		const xvfb = plans.find((plan) => plan.id === "xvfb");
		assert.equal(xvfb.supported, true);
		assert.deepEqual(xvfb.oneClick, ["pkexec", "apt-get", "install", "-y", "xvfb"]);
		assert.equal(xvfb.command, "pkexec apt-get install -y xvfb");
		assert.equal(xvfb.needsRoot, true);
		assert.equal(xvfb.steps.length, 1);
		const virtualgl = plans.find((plan) => plan.id === "virtualgl");
		assert.equal(virtualgl.supported, false);
		assert.equal(virtualgl.oneClick, null);
		assert.equal(virtualgl.needsRoot, true);
		assert.match(virtualgl.reason, /never a one-click install/);
		assert.ok(virtualgl.steps.some((step) => step.command.includes("https://github.com/VirtualGL/repo")));
		assert.ok(virtualgl.steps.some((step) => step.command === "sudo apt-get update"));
		assert.ok(virtualgl.steps.some((step) => step.command === "sudo apt-get install -y virtualgl"));
		assert.ok(virtualgl.steps.some((step) => step.command === "vglrun -d egl glxinfo -B"));
		const gpu = plans.find((plan) => plan.id === "gpu-device");
		assert.equal(gpu.supported, false);
		assert.equal(gpu.oneClick, null);
		assert.match(gpu.command, /usermod -aG video,render/);
		assert.match(gpu.reason, /never automated/);
		const blender = plans.find((plan) => plan.id === "blender");
		assert.equal(blender.supported, false);
		assert.equal(blender.oneClick, null);
		assert.match(blender.reason, /PIA_BLENDER_EXE/);
		const okRows = plans.filter((plan) => plan.id === "xvfb" || plan.id === "blender");
		assert.ok(okRows.length === 2);
	}
	const debian = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "debian", version: "12" }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(debian.supported, true);
	assert.deepEqual(debian.oneClick, ["pkexec", "apt-get", "install", "-y", "xvfb"]);
	const oldUbuntu = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "ubuntu", version: "20.04" }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(oldUbuntu.supported, false);
	assert.equal(oldUbuntu.oneClick, null);
	assert.equal(oldUbuntu.reason, "this distribution release is not a supported one-click target");
	assert.equal(oldUbuntu.command, "sudo apt-get install -y xvfb");
	const oldDebian = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "debian", version: "11" }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(oldDebian.supported, false);
	assert.equal(oldDebian.reason, "this distribution release is not a supported one-click target");
	const noPolkit = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "ubuntu", version: "24.04" }, hasPkexec: false }).find((plan) => plan.id === "xvfb");
	assert.equal(noPolkit.supported, false);
	assert.equal(noPolkit.oneClick, null);
	assert.equal(noPolkit.command, "sudo apt-get install -y xvfb");
	assert.match(noPolkit.reason, /polkit\/pkexec/);
	const fedora = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "fedora", version: "40" }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(fedora.supported, false);
	assert.equal(fedora.command, "sudo dnf install -y xorg-x11-server-Xvfb");
	const arch = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "arch", version: "" }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(arch.supported, false);
	assert.equal(arch.command, "sudo pacman -S --needed xorg-server-xvfb");
	const unknown = buildInstallPlans(linux(), { platform: "linux", env: {}, distro: { id: "gentoo", version: "1" }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(unknown.supported, false);
	assert.match(unknown.command, /distribution package manager/);
	const fromFile = buildInstallPlans(linux(), { platform: "linux", env: {}, readFile: (file) => { assert.equal(file, "/etc/os-release"); return 'ID="ubuntu"\nVERSION_ID="24.04"\n'; }, hasPkexec: true }).find((plan) => plan.id === "xvfb");
	assert.equal(fromFile.supported, true);
	const winHelper = executableFile(join(fixture("plans"), HELPER_EXE));
	const winCaps = buildDisplayCapabilities({ platform: "win32", env: { PIA_HIDDEN_DESKTOP_HELPER: winHelper }, blenderExe: join(rootForHelpers(), "missing-blender"), providerImplemented: true });
	const winPlans = buildInstallPlans(winCaps, { platform: "win32", env: {} });
	assert.equal(winPlans.length, 2);
	for (const plan of winPlans) {
		assert.equal(plan.supported, false);
		assert.equal(plan.oneClick, null);
	}
	const winHelperPlan = winPlans.find((plan) => plan.id === "win-hidden-desktop-helper");
	assert.match(winHelperPlan.reason, /PIA_HIDDEN_DESKTOP_HELPER/);
	assert.match(winPlans.find((plan) => plan.id === "blender").reason, /PIA_BLENDER_EXE/);
	const macCaps = buildDisplayCapabilities({ platform: "darwin", providerImplemented: false, env: {} });
	const macPlans = buildInstallPlans(macCaps, { platform: "darwin", env: {} });
	assert.equal(macPlans.length, 1);
	assert.equal(macPlans[0].supported, false);
	assert.equal(macPlans[0].oneClick, null);
	assert.match(macPlans[0].reason, /no provider on macOS/i);
	assert.match(macPlans[0].command, /not supported on macOS/);
});

function rootForHelpers() {
	return PROJECT_ROOT;
}

test("runInstallPlan executes only the exact documented pkexec xvfb argv and reports raw failures", async () => {
	const plans = buildInstallPlans({ prerequisites: [{ id: "xvfb", label: "Xvfb", ok: false, needsRoot: true, install: "" }] }, { platform: "linux", env: {}, distro: { id: "ubuntu", version: "24.04" }, hasPkexec: true });
	const plan = plans[0];
	const calls = [];
	const makeChild = () => {
		const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), killCalls: [], kill(signal) { this.killCalls.push(signal); return true; } });
		child.next = (code, stdout, stderr) => process.nextTick(() => {
			if (stdout) child.stdout.write(stdout);
			if (stderr) child.stderr.write(stderr);
			child.emit("close", code, null);
		});
		return child;
	};
	const successChild = makeChild();
	const spawnImpl = (command, args, options) => {
		calls.push({ command, args, options });
		return successChild;
	};
	const first = runInstallPlan(plan, { spawnImpl });
	successChild.next(0, "Setting up xvfb\n", "");
	let result = await first;
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, "pkexec");
	assert.deepEqual(calls[0].args, ["apt-get", "install", "-y", "xvfb"]);
	assert.equal(calls[0].options.shell, false);
	assert.equal(result.ok, true);
	assert.equal(result.code, 0);
	assert.match(result.stdout, /Setting up xvfb/);
	const failureChild = makeChild();
	const failed = runInstallPlan(plan, { spawnImpl: () => { failureChild.next(100, "Reading package lists\n", "E: Unable to locate package xvfb\n"); return failureChild; } });
	const failedResult = await failed;
	assert.equal(failedResult.ok, false);
	assert.equal(failedResult.code, 100);
	assert.match(failedResult.stdout, /Reading package lists/);
	assert.match(failedResult.stderr, /Unable to locate package xvfb/);
	const manual = await runInstallPlan({ id: "virtualgl", supported: false, oneClick: null });
	assert.equal(manual.ok, false);
	assert.match(manual.error, /no-one-click|no one-click/);
	let refusedSpawns = 0;
	const forged = await runInstallPlan({ id: "xvfb", supported: true, oneClick: ["pkexec", "sh", "-c", "anything"] }, { spawnImpl: () => { refusedSpawns += 1; return makeChild(); } });
	assert.equal(forged.ok, false);
	assert.match(forged.error, /refusing/);
	assert.equal(refusedSpawns, 0);
	const unsupported = await runInstallPlan({ id: "virtualgl", supported: true, oneClick: ["sudo", "apt-get", "install", "-y", "virtualgl"] }, { spawnImpl: () => { refusedSpawns += 1; return makeChild(); } });
	assert.equal(unsupported.ok, false);
	assert.equal(refusedSpawns, 0);
	const hangingChild = makeChild();
	const timedOut = await runInstallPlan(plan, { spawnImpl: () => hangingChild, timeoutMs: 15, killGraceMs: 5 });
	assert.equal(timedOut.ok, false);
	assert.match(timedOut.error, /timed out/);
	assert.match(timedOut.error, /not confirmed/);
	assert.deepEqual(hangingChild.killCalls, ["SIGKILL"]);
	const customKilled = [];
	const customFailure = await runInstallPlan(plan, {
		spawnImpl: () => hangingChild,
		timeoutMs: 5,
		killGraceMs: 1,
		killTree: (target) => {
			customKilled.push(target);
			target.emit("close", null, "SIGKILL");
		},
	});
	assert.equal(customFailure.ok, false);
	assert.deepEqual(customKilled, [hangingChild]);
	const windowsRefused = await runInstallPlan(plan, { platform: "win32", spawnImpl: () => { throw new Error("must not spawn on win32"); } });
	assert.equal(windowsRefused.ok, false);
	assert.match(windowsRefused.error, /refusing/);
	const hugeChild = makeChild();
	const hugePending = runInstallPlan(plan, { spawnImpl: () => hugeChild });
	const hugeOutput = `a`.repeat(9000) + "END\n";
	const hugeErrors = `b`.repeat(9000) + "ERR\n";
	hugeChild.next(0, hugeOutput, hugeErrors);
	const huge = await hugePending;
	assert.equal(huge.ok, true);
	assert.equal(huge.stdout.length, 8192);
	assert.equal(huge.stdout.endsWith("END\n"), true);
	assert.equal(huge.stderr.length, 8192);
	assert.equal(huge.stderr.endsWith("ERR\n"), true);
});

test("runInstallPlan timeout terminates the whole POSIX installer process group", { skip: process.platform === "win32" }, async () => {
	const root = fixture("install-tree");
	const marker = join(root, "late-marker");
	const plan = buildInstallPlans({ prerequisites: [{ id: "xvfb", label: "Xvfb", ok: false, needsRoot: true, install: "" }] }, { platform: "linux", env: {}, distro: { id: "ubuntu", version: "24.04" }, hasPkexec: true })[0];
	const grandchild = [
		"const fs = require('node:fs');",
		`setTimeout(() => fs.writeFileSync(${JSON.stringify(marker)}, 'late'), 400);`,
	].join("\n");
	const childScript = [
		"const { spawn } = require('node:child_process');",
		"spawn(process.execPath, ['-e', process.argv[1]], { stdio: 'ignore' });",
		"setTimeout(() => {}, 10000);",
	].join("\n");
	let realChild = null;
	const timedOut = await runInstallPlan(plan, {
		timeoutMs: 120,
		killGraceMs: 1000,
		spawnImpl: (command, args, options) => {
			realChild = nodeSpawn(process.execPath, ["-e", childScript, grandchild], options);
			return realChild;
		},
	});
	assert.equal(timedOut.ok, false);
	assert.match(timedOut.error, /install timed out/);
	assert.doesNotMatch(timedOut.error, /not confirmed/);
	await new Promise((resolve) => setTimeout(resolve, 550));
	assert.equal(existsSync(marker), false, "grandchild survived installer timeout");
	assert.notEqual(realChild?.exitCode, 0);
});

function linuxConfig(blenderPath, overrides = {}) {
	return {
		gatewayPort: 29877,
		blenderExe: blenderPath,
		features: { virtualGui: "on", source: "file:/fixture/dsh-blender.config.json", virtualGuiMax: 4 },
		source: { blenderExe: "env:PIA_BLENDER_EXE" },
		...overrides,
	};
}

test("Linux provider launches Xvfb and preview-only Blender with forced X11 and the Gateway identity", async () => {
	const root = fixture("linux-preview");
	const blender = executableFile(join(root, "bin", "blender"));
	const xvfb = "/fixture/bin/Xvfb";
	const xvfbChild = fakeChild(4101);
	const blenderChild = fakeChild(4102);
	const children = [xvfbChild, blenderChild];
	const spawnCalls = [];
	const signals = [];
	const provider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "/fixture/bin", WAYLAND_DISPLAY: "wayland-0", EXISTING: "kept" },
		platform: "linux",
		xvfbPath: xvfb,
		vglrunPath: null,
		spawnImpl: (command, args, options) => {
			spawnCalls.push({ command, args, options });
			return children.shift();
		},
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 231,
		displayReady: async () => true,
		readyGraceMs: 5,
		signalGroup: (child, signal) => {
			signals.push({ pid: child.pid, signal });
			child.signalCode = signal;
			child.exitCode = null;
			child.emit("exit", null, signal);
		},
	});
	const handle = await provider.start({ sessionId: "vgui-a", instanceId: "vgui-a", blenderArgs: ["--factory-startup"] });
	assert.deepEqual(handle, { id: "display_1", display: ":231", pid: 4102, provider: "linux-xvfb-virtualgl" });
	assert.equal(spawnCalls.length, 2);
	assert.equal(spawnCalls[0].command, xvfb);
	assert.deepEqual(spawnCalls[0].args, [":231", "-screen", "0", "1280x720x24", "-nolisten", "tcp", "-ac"]);
	assert.equal(spawnCalls[1].command, blender);
	assert.deepEqual(spawnCalls[1].args, ["--factory-startup"]);
	for (const call of spawnCalls) {
		assert.equal(call.options.detached, true);
		assert.deepEqual(call.options.stdio, ["ignore", "pipe", "pipe"]);
		assert.equal(call.options.env.DISPLAY, ":231");
		assert.equal(call.options.env.XDG_SESSION_TYPE, "x11");
		assert.equal(call.options.env.GDK_BACKEND, "x11");
		assert.equal(call.options.env.DSHBB_GATEWAY_PORT, "29877");
		assert.equal(call.options.env.DSHBB_SESSION_KIND, "virtual-gui");
		assert.equal(call.options.env.DSHBB_INSTANCE_ID, "vgui-a");
		assert.equal(call.options.env.EXISTING, "kept");
		assert.equal("WAYLAND_DISPLAY" in call.options.env, false);
	}
	blenderChild.stdout.write("Blender 4.2 output\n");
	xvfbChild.stderr.write("xvfb warning\n");
	await new Promise((resolve) => setImmediate(resolve));
	const output = provider.output(handle);
	assert.deepEqual(output.stdout, ["Blender 4.2 output"]);
	assert.deepEqual(output.stderr, ["[xvfb] xvfb warning"]);
	assert.equal(output.exitCode, null);
	assert.equal(output.hardware_gl, false);
	assert.equal(output.gl_transport, "xvfb software GL (preview-only)");
	assert.equal(typeof output.startedAt, "number");
	const health = await provider.health(handle);
	assert.equal(health.ok, true);
	assert.match(health.detail, /display=:231/);
	assert.match(health.detail, /gl=xvfb software GL \(preview-only\)/);
	await provider.stop(handle);
	assert.deepEqual(signals.map((row) => row.signal), ["SIGTERM", "SIGTERM"]);
	assert.deepEqual(signals.map((row) => row.pid), [4102, 4101]);
	assert.deepEqual(await provider.health(handle), { ok: false, detail: "display handle is not owned by this Gateway (already stopped)" });
	assert.equal(provider.output(handle), null);
	await provider.stop(handle);
});

test("Linux provider uses VirtualGL only with a readable GPU and records the real GL transport", async () => {
	const root = fixture("linux-hardware");
	const blender = executableFile(join(root, "bin", "blender"));
	const vglrun = "/fixture/bin/vglrun";
	const xvfbChild = fakeChild(4201);
	const blenderChild = fakeChild(4203);
	const children = [xvfbChild, blenderChild];
	const spawnCalls = [];
	const provider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "/fixture/bin" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: vglrun,
		spawnImpl: (command, args, options) => {
			spawnCalls.push({ command, args, options });
			return children.shift();
		},
		fileExists: (file) => file === blender,
		gpuReadable: () => true,
		displayBase: 236,
		width: 1024,
		height: 768,
		displayReady: async () => true,
		readyGraceMs: 1,
		signalGroup: (child) => {
			child.signalCode = "SIGTERM";
			child.exitCode = null;
			child.emit("exit", null, "SIGTERM");
		},
	});
	const handle = await provider.start({ instanceId: "vgui-hw", blenderArgs: ["--factory-startup"] });
	assert.equal(handle.display, ":236");
	assert.equal(spawnCalls[0].command, "/fixture/bin/Xvfb");
	assert.deepEqual(spawnCalls[0].args, [":236", "-screen", "0", "1024x768x24", "-nolisten", "tcp", "-ac"]);
	assert.equal(spawnCalls[1].command, vglrun);
	assert.deepEqual(spawnCalls[1].args, ["-d", "egl", blender, "--factory-startup"]);
	const health = await provider.health(handle);
	assert.match(health.detail, /gl=vglrun -d egl/);
	const output = provider.output(handle);
	assert.equal(output.hardware_gl, true);
	assert.equal(output.gl_transport, "vglrun -d egl");
	assert.equal(output.stdout.length, 0);
	await provider.stop(handle);
	const previewProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "/fixture/bin" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: vglrun,
		spawnImpl: (() => {
			const queue = [fakeChild(4211), fakeChild(4212)];
			return () => queue.shift();
		})(),
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 237,
		displayReady: async () => true,
		readyGraceMs: 1,
		signalGroup: (child) => {
			child.signalCode = "SIGTERM";
			child.emit("exit", null, "SIGTERM");
		},
	});
	const preview = await previewProvider.start({ instanceId: "vgui-preview" });
	assert.equal(preview.display, ":237");
	assert.equal(previewProvider.output(preview).hardware_gl, false);
	assert.equal(previewProvider.output(preview).gl_transport, "xvfb software GL (preview-only)");
	await previewProvider.stop(preview);
});

test("Linux provider kills both children on startup failure, releases its display number and times out cleanly", async () => {
	const root = fixture("linux-failure");
	const blender = executableFile(join(root, "bin", "blender"));
	const signals = [];
	const xvfbChild = fakeChild(4301);
	const failing = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => xvfbChild,
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 241,
		readyTimeoutMs: 40,
		signalGroup: (child, signal) => {
			signals.push({ pid: child.pid, signal });
		},
	});
	const earlyExit = failing.start({ instanceId: "vgui-exit" });
	await new Promise((resolve) => setTimeout(resolve, 8));
	xvfbChild.finish(1);
	await assert.rejects(earlyExit, (error) => error instanceof DisplayProviderError && error.stage === "spawn" && error.code === "xvfb_exited" && /:241/.test(error.message) && error.evidence.exitCode === 1);
	assert.deepEqual(signals, []);
	const signalReadyChild = fakeChild(4309);
	const signalReady = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => signalReadyChild,
		gpuReadable: () => false,
		displayBase: 245,
		readyTimeoutMs: 150,
		signalGroup: fakeSignalGroup(signals),
	});
	const signalReadyStart = signalReady.start({});
	await new Promise((resolve) => setTimeout(resolve, 6));
	const signalReadyAt = Date.now();
	signalReadyChild.signalCode = "SIGSEGV";
	signalReadyChild.emit("exit", null, "SIGSEGV");
	await assert.rejects(signalReadyStart, (error) => error instanceof DisplayProviderError && error.code === "xvfb_exited" && error.evidence.exitCode === null && error.evidence.signal === "SIGSEGV" && /SIGSEGV/.test(error.message));
	assert.ok(Date.now() - signalReadyAt < 120, "signal exit should fail promptly rather than waiting for readiness timeout");
	const timeoutChild = fakeChild(4302);
	const timingOut = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => timeoutChild,
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 242,
		readyTimeoutMs: 30,
		signalGroup: fakeSignalGroup(signals),
	});
	await assert.rejects(timingOut.start({}), (error) => error instanceof DisplayProviderError && error.code === "provider_timeout" && error.evidence.timeoutMs === 30);
	assert.deepEqual(signals.at(-1), { pid: 4302, signal: "SIGKILL" });
	const graceXvfb = fakeChild(4303);
	const graceBlender = fakeChild(4304);
	graceBlender.exitCode = 9;
	const graceProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: (() => {
			const queue = [graceXvfb, graceBlender];
			return () => queue.shift();
		})(),
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 243,
		displayReady: async () => true,
		readyGraceMs: 5,
		signalGroup: fakeSignalGroup(signals),
	});
	await assert.rejects(graceProvider.start({}), (error) => error instanceof DisplayProviderError && error.code === "blender_exited" && error.evidence.exitCode === 9);
	assert.deepEqual(signals.slice(-2), [{ pid: 4302, signal: "SIGKILL" }, { pid: 4303, signal: "SIGKILL" }]);
	const signalXvfb = fakeChild(4307);
	const signalBlender = fakeChild(4308);
	signalBlender.signalCode = "SIGSEGV";
	const signalProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: (() => {
			const queue = [signalXvfb, signalBlender];
			return () => queue.shift();
		})(),
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 244,
		displayReady: async () => true,
		readyGraceMs: 5,
		signalGroup: fakeSignalGroup(signals),
	});
	await assert.rejects(signalProvider.start({}), (error) => error instanceof DisplayProviderError && error.code === "blender_exited" && error.evidence.exitCode === null && error.evidence.signal === "SIGSEGV" && /SIGSEGV/.test(error.message));
	assert.deepEqual(signals.slice(-1), [{ pid: 4307, signal: "SIGKILL" }]);
	const reuseChildren = [fakeChild(4305), fakeChild(4306)];
	const reusable = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => reuseChildren.shift(),
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 243,
		displayReady: async () => true,
		readyGraceMs: 1,
		signalGroup: (child) => {
			child.signalCode = "SIGTERM";
			child.emit("exit", null, "SIGTERM");
		},
	});
	const reused = await reusable.start({});
	assert.equal(reused.display, ":243");
	await reusable.stop(reused);
});

test("Linux provider turns asynchronous Xvfb and Blender process errors into structured failures", async () => {
	const root = fixture("linux-async-errors");
	const blender = executableFile(join(root, "bin", "blender"));
	const signals = [];
	const xvfbError = Object.assign(new Error("spawn Xvfb EACCES"), { code: "EACCES" });
	const xvfbChild = fakeChild(4401);
	const xvfbProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => xvfbChild,
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 246,
		displayReady: async () => true,
		signalGroup: fakeSignalGroup(signals),
	});
	const xvfbPending = xvfbProvider.start({});
	xvfbChild.emit("error", xvfbError);
	await assert.rejects(xvfbPending, (error) => error instanceof DisplayProviderError && error.stage === "spawn" && error.code === "provider_spawn_failed" && error.evidence.display === ":246" && error.evidence.code === "EACCES" && /cannot start Xvfb/.test(error.message));
	assert.deepEqual(signals.slice(-1), [{ pid: 4401, signal: "SIGKILL" }]);
	const blenderXvfb = fakeChild(4402);
	const blenderChild = fakeChild(4403);
	const children = [blenderXvfb, blenderChild];
	const blenderProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => children.shift(),
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 246,
		displayReady: async () => true,
		readyGraceMs: 5000,
		signalGroup: fakeSignalGroup(signals),
	});
	const blenderPending = blenderProvider.start({});
	await until(() => children.length === 0, "both provider children spawned");
	const blenderError = Object.assign(new Error("spawn Blender EACCES"), { code: "EACCES" });
	blenderChild.emit("error", blenderError);
	await assert.rejects(blenderPending, (error) => error instanceof DisplayProviderError && error.code === "provider_spawn_failed" && error.evidence.display === ":246" && error.evidence.code === "EACCES" && /cannot start Blender/.test(error.message));
	assert.deepEqual(signals.slice(-2), [{ pid: 4403, signal: "SIGKILL" }, { pid: 4402, signal: "SIGKILL" }]);
	const lateXvfb = fakeChild(4404);
	const lateBlender = fakeChild(4405);
	const lateQueue = [lateXvfb, lateBlender];
	const liveProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => lateQueue.shift(),
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 246,
		displayReady: async () => true,
		readyGraceMs: 1,
		signalGroup: (child, signal) => {
			child.signalCode = signal;
			child.exitCode = null;
			child.emit("exit", null, signal);
		},
	});
	const live = await liveProvider.start({});
	assert.equal(live.display, ":246");
	lateBlender.emit("error", new Error("late Blender pipe failure"));
	const health = await liveProvider.health(live);
	assert.equal(health.ok, false);
	assert.match(health.detail, /Blender process error: late Blender pipe failure/);
	await liveProvider.stop(live);
});

test("Linux display cleanup fail-closes on foreign, missing, malformed or live owners", async () => {
	const root = fixture("linux-cleanup-ownership");
	const socketDir = join(root, "x11");
	const lockDir = join(root, "locks");
	mkdirSync(socketDir, { recursive: true });
	mkdirSync(lockDir, { recursive: true });
	const blender = executableFile(join(root, "bin", "blender"));
	const provider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		socketDir,
		lockDir,
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
	});
	const socket = provider.socketFile(251);
	const lock = provider.lockFile(251);
	writeFileSync(lock, "4501\n");
	writeFileSync(socket, "synthetic socket marker");
	const exitedChild = fakeChild(4501);
	exitedChild.exitCode = 0;
	const owned = provider.cleanupDisplay(251, exitedChild);
	assert.deepEqual(owned, { ok: true, removed: [socket, lock] });
	assert.equal(existsSync(socket), false);
	assert.equal(existsSync(lock), false);
	const mismatchSocket = provider.socketFile(252);
	const mismatchLock = provider.lockFile(252);
	writeFileSync(mismatchSocket, "foreign socket");
	writeFileSync(mismatchLock, "9999\n");
	const mismatchChild = fakeChild(4502);
	mismatchChild.exitCode = 0;
	const foreign = provider.cleanupDisplay(252, mismatchChild);
	assert.equal(foreign.ok, false);
	assert.match(foreign.detail, /owned by pid 9999/);
	assert.equal(existsSync(mismatchSocket), true);
	assert.equal(existsSync(mismatchLock), true);
	const missingSocket = provider.socketFile(253);
	writeFileSync(missingSocket, "socket without lock");
	const missingChild = fakeChild(4503);
	missingChild.exitCode = 0;
	const missing = provider.cleanupDisplay(253, missingChild);
	assert.equal(missing.ok, false);
	assert.match(missing.detail, /without an Xvfb lock/);
	assert.equal(existsSync(missingSocket), true);
	const malformedSocket = provider.socketFile(254);
	const malformedLock = provider.lockFile(254);
	writeFileSync(malformedSocket, "socket with malformed lock");
	writeFileSync(malformedLock, "not-a-pid\n");
	const malformedChild = fakeChild(4504);
	malformedChild.exitCode = 0;
	const malformed = provider.cleanupDisplay(254, malformedChild);
	assert.equal(malformed.ok, false);
	assert.match(malformed.detail, /valid owner pid/);
	assert.equal(existsSync(malformedSocket), true);
	assert.equal(existsSync(malformedLock), true);
	const liveSocket = provider.socketFile(255);
	const liveLock = provider.lockFile(255);
	writeFileSync(liveSocket, "owned socket while Xvfb is alive");
	writeFileSync(liveLock, "4505\n");
	const live = provider.cleanupDisplay(255, fakeChild(4505));
	assert.equal(live.ok, false);
	assert.match(live.detail, /has not exited/);
	assert.equal(existsSync(liveSocket), true);
	assert.equal(existsSync(liveLock), true);
});

test("Linux startup failure removes only verified owned display artifacts and reports cleanup", async () => {
	const root = fixture("linux-cleanup-startup");
	const socketDir = join(root, "x11");
	const lockDir = join(root, "locks");
	mkdirSync(socketDir, { recursive: true });
	mkdirSync(lockDir, { recursive: true });
	const blender = executableFile(join(root, "bin", "blender"));
	const xvfb = fakeChild(4601);
	const provider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => xvfb,
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 260,
		socketDir,
		lockDir,
		displayReady: async () => {
			throw new DisplayProviderError("spawn", "provider_spawn_failed", "synthetic readiness failure", "retry", { display: ":260" });
		},
		signalGroup: fakeSignalGroup([]),
	});
	const socket = provider.socketFile(260);
	const lock = provider.lockFile(260);
	writeFileSync(socket, "owned socket");
	writeFileSync(lock, "4601\n");
	await assert.rejects(provider.start({}), (error) => error instanceof DisplayProviderError && error.code === "provider_spawn_failed" && error.evidence.cleanup.ok === true && error.evidence.cleanup.removed.length === 2);
	assert.equal(existsSync(socket), false);
	assert.equal(existsSync(lock), false);
	const foreignXvfb = fakeChild(4602);
	const foreignProvider = new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: () => foreignXvfb,
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: 261,
		socketDir,
		lockDir,
		displayReady: async () => {
			throw new DisplayProviderError("spawn", "provider_spawn_failed", "synthetic readiness failure", "retry", { display: ":261" });
		},
		signalGroup: fakeSignalGroup([]),
	});
	const foreignSocket = foreignProvider.socketFile(261);
	const foreignLock = foreignProvider.lockFile(261);
	writeFileSync(foreignSocket, "foreign socket");
	writeFileSync(foreignLock, "9999\n");
	await assert.rejects(foreignProvider.start({}), (error) => error instanceof DisplayProviderError && error.evidence.cleanup.ok === false && /owned by pid 9999/.test(error.evidence.cleanup.detail));
	assert.equal(existsSync(foreignSocket), true);
	assert.equal(existsSync(foreignLock), true);
});

test("Linux provider reservations prevent concurrent picks of one display and pre-spawn gates fail closed", async () => {
	const root = fixture("linux-concurrent");
	const blender = executableFile(join(root, "bin", "blender"));
	let releaseFirst;
	const firstReady = new Promise((resolve) => {
		releaseFirst = resolve;
	});
	const displays = [];
	const makeProvider = (children, base, ready) => new LinuxXvfbVirtualGlProvider({
		config: linuxConfig(blender),
		env: { PATH: "" },
		platform: "linux",
		xvfbPath: "/fixture/bin/Xvfb",
		vglrunPath: null,
		spawnImpl: (command, args, options) => {
			if (command === "/fixture/bin/Xvfb") displays.push(options.env.DISPLAY);
			return children.shift();
		},
		fileExists: (file) => file === blender,
		gpuReadable: () => false,
		displayBase: base,
		displayReady: ready,
		readyGraceMs: 1,
		signalGroup: (child) => {
			child.signalCode = "SIGTERM";
			child.emit("exit", null, "SIGTERM");
		},
	});
	const one = makeProvider([fakeChild(4401), fakeChild(4402)], 251, () => firstReady.then(() => true));
	const two = makeProvider([fakeChild(4403), fakeChild(4404)], 251, async () => true);
	const startOne = one.start({});
	const startTwo = two.start({});
	releaseFirst();
	const [first, second] = await Promise.all([startOne, startTwo]);
	assert.equal(first.display, ":251");
	assert.equal(second.display, ":252");
	assert.deepEqual(displays, [":251", ":252"]);
	await one.stop(first);
	await two.stop(second);
	let spawns = 0;
	const disabled = new LinuxXvfbVirtualGlProvider({ config: linuxConfig(blender, { features: { virtualGui: "", source: "default" } }), env: { PATH: "" }, platform: "linux", spawnImpl: () => { spawns += 1; return fakeChild(1); } });
	await assert.rejects(disabled.start({}), (error) => error instanceof DisplayProviderError && error.code === "feature_disabled" && error.stage === "config" && error.evidence.feature === "off" && /PIA_BLENDER_VIRTUAL_GUI=on/.test(error.fix));
	const wrongPlatform = new LinuxXvfbVirtualGlProvider({ config: linuxConfig(blender), env: { PATH: "" }, platform: "darwin", xvfbPath: "/fixture/bin/Xvfb", vglrunPath: null });
	await assert.rejects(wrongPlatform.start({}), (error) => error instanceof DisplayProviderError && error.code === "unsupported_platform" && error.stage === "config");
	const noXvfb = new LinuxXvfbVirtualGlProvider({ config: linuxConfig(blender), env: { PATH: "" }, platform: "linux", spawnImpl: () => { spawns += 1; return fakeChild(1); }, fileExists: (file) => file === blender, gpuReadable: () => false });
	await assert.rejects(noXvfb.start({}), (error) => error instanceof DisplayProviderError && error.code === "xvfb_missing" && /doctor --fix/.test(error.fix));
	const noBlender = new LinuxXvfbVirtualGlProvider({ config: linuxConfig("/missing/blender"), env: { PATH: "" }, platform: "linux", spawnImpl: () => { spawns += 1; return fakeChild(1); }, xvfbPath: "/fixture/bin/Xvfb", vglrunPath: null, fileExists: () => false, gpuReadable: () => false });
	await assert.rejects(noBlender.start({}), (error) => error instanceof DisplayProviderError && error.code === "blender_exe_missing" && error.stage === "config");
	assert.equal(spawns, 0);
});

test("Windows provider launches the helper protocol, parses ready, relays output and stops by bounded exit", async () => {
	const root = fixture("win-ready");
	const helper = executableFile(join(root, "vendor", "dsh-blender-hidden-desktop.exe"));
	const blender = executableFile(join(root, "bin", "blender.exe"));
	const child = fakeChild(5101);
	const spawnCalls = [];
	const lines = [];
	const provider = new WinHiddenDesktopProvider({
		config: linuxConfig(blender, { gatewayPort: 32123 }),
		env: { PIA_HIDDEN_DESKTOP_HELPER: helper, PATH: "/fixture/bin", EXISTING: "kept" },
		blenderExe: blender,
		spawnImpl: (command, args, options) => {
			spawnCalls.push({ command, args, options });
			return child;
		},
		workDir: root,
		onOutput: (line, stream) => lines.push({ line, stream }),
		readyTimeoutMs: 200,
		stopTimeoutMs: 40,
	});
	const starting = provider.start({ sessionId: "vgui/hidden desktop:1", instanceId: "vgui-win-1", blenderArgs: ["--factory-startup"] });
	assert.equal(spawnCalls.length, 1);
	assert.equal(spawnCalls[0].command, helper);
	const desktop = spawnCalls[0].args[spawnCalls[0].args.indexOf("--desktop") + 1];
	assert.match(desktop, /^dsh-vgui-vgui-hidden-desktop-1-1-\d+$/);
	assert.deepEqual(spawnCalls[0].args.slice(0, 2), ["--exe", blender]);
	assert.deepEqual(spawnCalls[0].args.slice(-2), ["--", "--factory-startup"]);
	assert.equal(spawnCalls[0].args[spawnCalls[0].args.indexOf("--cwd") + 1], root);
	assert.equal(spawnCalls[0].options.windowsHide, true);
	assert.equal(spawnCalls[0].options.env.DSHBB_GATEWAY_PORT, "32123");
	assert.equal(spawnCalls[0].options.env.DSHBB_SESSION_KIND, "virtual-gui");
	assert.equal(spawnCalls[0].options.env.DSHBB_INSTANCE_ID, "vgui-win-1");
	child.stdout.write("helper starting\n");
	child.stderr.write("helper diagnostic\n");
	child.stdout.write(`${JSON.stringify({ event: "ready", helper: 5101, blender: 5199, display: desktop, exe: blender })}\n`);
	child.stdout.write("relayed after ready\n");
	const handle = await starting;
	assert.deepEqual(handle, { id: "display_1", display: desktop, pid: 5199, provider: "win-hidden-desktop" });
	await new Promise((resolve) => setImmediate(resolve));
	const output = provider.output(handle);
	assert.ok(output.stdout.includes("helper starting"));
	assert.ok(output.stdout.includes("relayed after ready"));
	assert.deepEqual(output.stderr, ["helper diagnostic"]);
	assert.equal(output.exitCode, null);
	assert.equal(typeof output.startedAt, "number");
	assert.ok(lines.some((row) => row.line === "relayed after ready" && row.stream === "stdout"));
	const health = await provider.health(handle);
	assert.equal(health.ok, true);
	assert.match(health.detail, /helper pid=5101 blender pid=5199/);
	child.kill = (signal) => {
		const delivered = signal ?? "SIGTERM";
		child.killCalls.push(delivered);
		child.signalCode = delivered;
		child.exitCode = null;
		child.emit("exit", null, delivered);
		return true;
	};
	await provider.stop(handle);
	assert.equal(child.killCalls.length, 1);
	assert.equal((await provider.health(handle)).ok, false);
	assert.equal(provider.output(handle), null);
	await provider.stop(handle);
});

test("Windows provider fails closed with structured helper errors, early exits and ready timeouts", async () => {
	const root = fixture("win-errors");
	const helper = executableFile(join(root, "helper.exe"));
	const blender = executableFile(join(root, "blender.exe"));
	const makeProvider = (child, extra = {}) => {
		const treeKills = [];
		const provider = new WinHiddenDesktopProvider({
			config: linuxConfig(blender),
			env: { PIA_HIDDEN_DESKTOP_HELPER: helper },
			blenderExe: blender,
			helperPath: helper,
			spawnImpl: () => child,
			killTree: async (target) => {
				treeKills.push(target.pid);
			},
			readyTimeoutMs: 80,
			stopTimeoutMs: 25,
			...extra,
		});
		return { provider, treeKills };
	};
	const errorChild = fakeChild(5201);
	const { provider: errorProvider, treeKills: errorKills } = makeProvider(errorChild);
	const errorStart = errorProvider.start({ sessionId: "s", instanceId: "i" });
	errorChild.stderr.write("desktop diagnostic\n");
	errorChild.stdout.write(`${JSON.stringify({ event: "error", stage: "desktop", code: "desktop_create_failed", message: "CreateDesktop failed", win32: 5 })}\n`);
	await assert.rejects(errorStart, (error) => error instanceof DisplayProviderError && error.stage === "desktop" && error.code === "desktop_create_failed" && error.message === "CreateDesktop failed" && error.fix.includes("--self-test") && error.evidence.win32 === 5 && error.evidence.stderr.includes("desktop diagnostic"));
	assert.equal(errorChild.killCalls.length, 1);
	assert.deepEqual(errorKills, [5201]);
	const exitChild = fakeChild(5202);
	const { provider: exitProvider, treeKills: exitKills } = makeProvider(exitChild);
	const exitStart = exitProvider.start({});
	exitChild.stderr.write("exiting badly\n");
	exitChild.finish(7);
	await assert.rejects(exitStart, (error) => error instanceof DisplayProviderError && error.code === "helper_exited" && error.stage === "spawn" && error.evidence.exitCode === 7 && error.evidence.stderr.includes("exiting badly"));
	assert.deepEqual(exitKills, []);
	const timeoutChild = fakeChild(5203);
	const { provider: timeoutProvider, treeKills: timeoutKills } = makeProvider(timeoutChild, { readyTimeoutMs: 20 });
	await assert.rejects(timeoutProvider.start({}), (error) => error instanceof DisplayProviderError && error.code === "provider_timeout" && error.evidence.timeoutMs === 20);
	assert.equal(timeoutChild.killCalls.length, 1);
	assert.deepEqual(timeoutKills, [5203]);
	const stuckChild = fakeChild(5205);
	const { provider: stuckProvider } = makeProvider(stuckChild, { treeKillTimeoutMs: 10, killTree: () => new Promise(() => {}) });
	const stuckStart = stuckProvider.start({});
	stuckChild.emit("error", Object.assign(new Error("helper spawn failed"), { code: "EPERM" }));
	await assert.rejects(stuckStart, (error) => error instanceof DisplayProviderError && error.code === "helper_spawn_failed" && error.stage === "config");
	const lateChild = fakeChild(5204);
	const { provider: lateProvider } = makeProvider(lateChild);
	const lateStart = lateProvider.start({});
	lateChild.stdout.write("not json\n{}\n{\"event\":\"other\"}\n");
	lateChild.stdout.write(`${JSON.stringify({ event: "ready", display: "desktop-late", blender: 9999 })}\n`);
	const lateHandle = await lateStart;
	assert.equal(lateHandle.display, "desktop-late");
	assert.equal(lateHandle.pid, 9999);
	let stopKillResolved = false;
	lateChild.kill = (signal) => {
		lateChild.killCalls.push(signal);
		setTimeout(() => {
			stopKillResolved = true;
			lateChild.finish(0);
		}, 5);
		return true;
	};
	const treeKills = [];
	lateProvider.options.killTree = async (target) => {
		treeKills.push(target.pid);
	};
	await lateProvider.stop(lateHandle);
	assert.equal(stopKillResolved, true);
	assert.deepEqual(treeKills, []);
});

test("Windows provider prerequisites, explicit helper option and spawn failures are clear and fail closed", async () => {
	const root = fixture("win-gates");
	const helper = executableFile(join(root, "helper.exe"));
	const blender = executableFile(join(root, "blender.exe"));
	const autoCaps = new WinHiddenDesktopProvider({ config: { features: { virtualGui: "", source: "default" } }, env: { PIA_HIDDEN_DESKTOP_HELPER: helper }, blenderExe: blender }).capabilities();
	assert.equal(autoCaps.platform, "win32");
	assert.equal(autoCaps.feature, "auto");
	assert.equal(autoCaps.enabled, true);
	assert.equal(autoCaps.preview, false);
	assert.equal(autoCaps.ready, true);
	const missingHelper = new WinHiddenDesktopProvider({ config: { features: { virtualGui: "on", source: "file:test" } }, env: { PIA_HIDDEN_DESKTOP_HELPER: join(root, "missing.exe") }, blenderExe: blender, spawnImpl: () => fakeChild(1) });
	assert.equal(missingHelper.capabilities().reason, "prerequisites_missing");
	assert.deepEqual(missingHelper.capabilities().missing, ["win-hidden-desktop-helper"]);
	await assert.rejects(missingHelper.start({}), (error) => error instanceof DisplayProviderError && error.code === "helper_missing" && error.stage === "config" && /PIA_HIDDEN_DESKTOP_HELPER/.test(error.fix));
	const noHelper = new WinHiddenDesktopProvider({ config: linuxConfig(blender), env: {}, blenderExe: blender, helperPath: null, spawnImpl: () => fakeChild(1) });
	await assert.rejects(noHelper.start({}), (error) => error instanceof DisplayProviderError && error.code === "helper_missing" && /no helper path configured/.test(error.message));
	const noBlender = new WinHiddenDesktopProvider({ config: linuxConfig(join(root, "absent-blender.exe")), env: {}, helperPath: helper, spawnImpl: () => fakeChild(1) });
	await assert.rejects(noBlender.start({}), (error) => error instanceof DisplayProviderError && error.code === "blender_exe_missing" && error.stage === "config");
	const unsupported = new WinHiddenDesktopProvider({ config: linuxConfig(blender), env: {}, platform: "darwin", helperPath: helper });
	await assert.rejects(unsupported.start({}), (error) => error instanceof DisplayProviderError && error.code === "unsupported_platform" && error.stage === "config");
	const spawnFailure = new WinHiddenDesktopProvider({ config: linuxConfig(blender), env: {}, helperPath: helper, spawnImpl: () => { throw new Error("ENOENT helper"); } });
	await assert.rejects(spawnFailure.start({}), (error) => error instanceof DisplayProviderError && error.code === "helper_spawn_failed" && error.stage === "spawn" && /ENOENT helper/.test(error.message));
});

test("provider selection exposes ordered candidates and constructs a provider only when capabilities are ready", () => {
	assert.deepEqual(providerCandidates("win32").map((row) => row.kind), ["win-hidden-desktop", "win-idd"]);
	assert.equal(providerCandidates("win32")[1].implemented, false);
	assert.deepEqual(providerCandidates("linux"), [{ kind: "linux-xvfb-virtualgl", preview: true, implemented: true }]);
	assert.deepEqual(providerCandidates("darwin"), [{ kind: "macos-provider", preview: false, implemented: false }]);
	const root = fixture("provider-select");
	const blender = executableFile(join(root, "blender"));
	const config = linuxConfig(blender);
	const blocked = selectDisplayProvider({ config, platform: "linux", env: {}, capabilities: buildDisplayCapabilities({ platform: "linux", configured: "on", source: "file:test", providerImplemented: true, checks: { xvfb: false, blender: true, virtualgl: false, "gpu-device": false } }), providerOptions: {} });
	assert.equal(blocked.provider, null);
	assert.equal(blocked.reason, "prerequisites_missing");
	const ready = selectDisplayProvider({ config, platform: "linux", env: {}, capabilities: buildDisplayCapabilities({ platform: "linux", configured: "on", source: "file:test", providerImplemented: true, checks: { xvfb: true, blender: true, virtualgl: false, "gpu-device": false } }), providerOptions: { spawnImpl: () => fakeChild(1) } });
	assert.equal(ready.provider instanceof LinuxXvfbVirtualGlProvider, true);
	assert.equal(ready.reason, null);
	const winReady = selectDisplayProvider({ config, platform: "win32", env: {}, capabilities: buildDisplayCapabilities({ platform: "win32", configured: "on", source: "file:test", providerImplemented: true, checks: { "win-hidden-desktop-helper": true, blender: true } }), helperPath: blender, providerOptions: {} });
	assert.equal(winReady.provider instanceof WinHiddenDesktopProvider, true);
	const mac = selectDisplayProvider({ config, platform: "darwin", env: {}, capabilities: buildDisplayCapabilities({ platform: "darwin", configured: "on", source: "file:test", providerImplemented: false }) });
	assert.equal(mac.provider, null);
	assert.equal(mac.reason, "provider_unavailable");
});

test("config resolves virtual-gui feature and limit from PIA-only config/env layers without writing", () => {
	const root = fixture("config");
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	for (const dir of [repository, agentDir, operatorHome]) mkdirSync(dir, { recursive: true });
	const pluginFile = join(root, "feature-config.json");
	writeFileSync(pluginFile, JSON.stringify({ features: { virtualGui: "on", virtualGuiMax: 9 } }));
	const pluginJson = JSON.stringify({ features: { virtualGui: "on", virtualGuiMax: 9 } });
	const load = (env, extra = {}) => loadBlenderConfig({
		agentDir,
		projectRoot: repository,
		env: { HOME: operatorHome, PIA_BLENDER_PLUGIN_CONFIG: pluginJson, ...env },
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		...extra,
	});
	const fromPlugin = load({});
	assert.equal(fromPlugin.features.virtualGui, "on");
	assert.match(fromPlugin.features.source, /PIA_BLENDER_PLUGIN_CONFIG/);
	assert.equal(fromPlugin.features.virtualGuiMax, 9);
	assert.equal(fromPlugin.source.env.PIA_BLENDER_VIRTUAL_GUI, null);
	const fromEnv = load({ PIA_BLENDER_VIRTUAL_GUI: "preview", PIA_BLENDER_VIRTUAL_GUI_MAX: "11" });
	assert.equal(fromEnv.features.virtualGui, "preview");
	assert.equal(fromEnv.features.source, "env:PIA_BLENDER_VIRTUAL_GUI");
	assert.equal(fromEnv.features.virtualGuiMax, 11);
	assert.equal(fromEnv.features.virtualGuiMaxSource, "env:PIA_BLENDER_VIRTUAL_GUI_MAX");
	assert.equal(fromEnv.source.env.PIA_BLENDER_VIRTUAL_GUI, "<set>");
	assert.equal(fromEnv.source.env.PIA_BLENDER_VIRTUAL_GUI_MAX, "<set>");
	const resolved = resolveVirtualGuiFeature({ configured: fromEnv.features.virtualGui, source: fromEnv.features.source, platform: "linux" });
	assert.deepEqual(resolved, { value: "on", source: "env:PIA_BLENDER_VIRTUAL_GUI" });
	const limits = resolveVirtualGuiLimits({ configured: fromEnv.features.virtualGuiMax, env: { PIA_BLENDER_VIRTUAL_GUI_MAX: "11" }, totalMemBytes: 64 * 1024 ** 3, freeMemBytes: 32 * 1024 ** 3 });
	assert.equal(limits.configured, 11);
	assert.equal(limits.limit, 11);
	const invalid = load({ PIA_BLENDER_VIRTUAL_GUI: "sometimes" });
	assert.deepEqual(resolveVirtualGuiFeature({ configured: invalid.features.virtualGui, source: invalid.features.source, platform: "linux" }), { value: "off", source: "env:PIA_BLENDER_VIRTUAL_GUI:invalid" });
	const dshOnly = load({ DSH_BLENDER_VIRTUAL_GUI: "on", DSH_BLENDER_VIRTUAL_GUI_MAX: "12" });
	assert.equal(dshOnly.features.virtualGui, "on");
	assert.equal(dshOnly.features.source.includes("DSH"), false);
	assert.equal(dshOnly.features.virtualGuiMax, 9);
	const invalidMax = load({ PIA_BLENDER_VIRTUAL_GUI_MAX: "not-a-number" });
	assert.equal(invalidMax.features.virtualGuiMax, 9);
	assert.notEqual(invalidMax.features.virtualGuiMaxSource, "env:PIA_BLENDER_VIRTUAL_GUI_MAX");
	assert.match(invalidMax.features.virtualGuiMaxSource, /PIA_BLENDER_PLUGIN_CONFIG/);
	const zeroMax = load({ PIA_BLENDER_VIRTUAL_GUI_MAX: "0" });
	assert.equal(zeroMax.features.virtualGuiMax, 9);
	assert.notEqual(zeroMax.features.virtualGuiMaxSource, "env:PIA_BLENDER_VIRTUAL_GUI_MAX");
	const invalidDefault = loadBlenderConfig({
		agentDir,
		projectRoot: repository,
		env: { HOME: operatorHome, PIA_BLENDER_VIRTUAL_GUI_MAX: "not-a-number" },
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: null, from: "not-found" }),
	});
	assert.equal(invalidDefault.features.virtualGuiMax, 4);
	assert.equal(invalidDefault.features.virtualGuiMaxSource, "default");
	const fractionalMax = load({ PIA_BLENDER_VIRTUAL_GUI_MAX: "3.9" });
	assert.equal(fractionalMax.features.virtualGuiMax, 3);
	assert.equal(fractionalMax.features.virtualGuiMaxSource, "env:PIA_BLENDER_VIRTUAL_GUI_MAX");
	const plainEnv = { HOME: operatorHome, DSH_BLENDER_VIRTUAL_GUI: "on" };
	const defaults = loadBlenderConfig({
		agentDir,
		projectRoot: repository,
		env: plainEnv,
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: null, from: "not-found" }),
	});
	assert.equal(defaults.features.virtualGui, "");
	assert.equal(defaults.features.source, "default");
	assert.equal(defaults.features.virtualGuiMax, 4);
	assert.equal(resolveVirtualGuiFeature({ configured: defaults.features.virtualGui, source: defaults.features.source, platform: "linux" }).value, "off");
	assert.deepEqual(readdirSync(agentDir), []);
});

test("runtime virtual-gui permission is in-memory, default denied, human-switchable and resettable", () => {
	let tick = 100;
	const permission = createVirtualGuiPermission(false, () => ++tick);
	assert.deepEqual(permission.view(), { allowed: false, source: "default", updatedAt: null });
	assert.equal(permission.allowed(), false);
	assert.deepEqual(permission.set(true), { allowed: true, source: "runtime", updatedAt: 101 });
	assert.equal(permission.allowed(), true);
	assert.deepEqual(permission.set(false), { allowed: false, source: "runtime", updatedAt: 102 });
	permission.set(true);
	assert.deepEqual(permission.reset(), { allowed: false, source: "default", updatedAt: null });
	const strictDefault = createVirtualGuiPermission(true);
	assert.deepEqual(strictDefault.reset(), { allowed: true, source: "default", updatedAt: null });
	assert.deepEqual(strictDefault.reset(false), { allowed: false, source: "default", updatedAt: null });
	assert.equal(strictDefault.allowed(), false);
});

function readyCapabilities(overrides = {}) {
	return {
		platform: "linux",
		provider: "linux-xvfb-virtualgl",
		provider_implemented: true,
		feature: "on",
		feature_source: "file:test-config",
		enabled: true,
		preview: true,
		hardware_gl: false,
		ready: true,
		needs_approval: true,
		prerequisites: [],
		missing: [],
		reason: null,
		fix: "",
		...overrides,
	};
}

const MAIN = { hostId: "host-test", sessionId: "main-session", agentId: "main", role: "main" };

function fakeDisplayProvider() {
	const state = { startCalls: [], stopCalls: [], startImpl: null, stopImpl: null, next: 1 };
	const provider = {
		kind: "linux-xvfb-virtualgl",
		async start(request) {
			state.startCalls.push(request);
			if (typeof state.startImpl === "function") return await state.startImpl(request);
			const index = state.next++;
			return { id: `display_${index}`, display: `:${190 + index}`, pid: 4400 + index, provider: provider.kind };
		},
		async stop(handle) {
			state.stopCalls.push(handle);
			if (typeof state.stopImpl === "function") return await state.stopImpl(handle);
		},
	};
	return { provider, state };
}

function makeRegistry(options = {}) {
	const permission = options.permission ?? createVirtualGuiPermission(false);
	const { provider, state } = options.fake ?? fakeDisplayProvider();
	const instances = options.instances ?? [];
	const registry = new SessionRegistry({
		listInstances: () => instances,
		now: options.now,
		virtualGuiPermission: permission,
		display: () => (typeof options.capabilities === "function" ? options.capabilities() : options.capabilities ?? readyCapabilities()),
		selectProvider: options.selectProvider ?? (() => (options.provider === null ? null : provider)),
		limits: options.limits,
		waitForInstance: options.waitForInstance ?? (async () => true),
		handshakeTimeoutMs: options.handshakeTimeoutMs,
	});
	return { registry, permission, provider, state, instances };
}

async function until(predicate, label = "condition") {
	const deadline = Date.now() + 1500;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
	throw new Error(`timed out waiting for ${label}`);
}

test("agent virtual-gui start is denied before any provider spawn until the human grants runtime consent", async () => {
	const { registry, permission, state } = makeRegistry();
	const denied = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(denied.ok, false);
	assert.equal(denied.code, "virtual_gui_not_allowed");
	assert.equal(denied.stage, "session");
	assert.match(denied.fix, /\/blender virtual-gui allow/);
	assert.deepEqual(denied.evidence.permission, { allowed: false, source: "default", updatedAt: null });
	assert.equal(state.startCalls.length, 0);
	assert.equal(registry.sessions.size, 0);
	const viaAction = await runSessionAction(registry, MAIN, "start", { kind: "virtual-gui" });
	assert.equal(viaAction.code, "virtual_gui_not_allowed");
	assert.equal(state.startCalls.length, 0);
	permission.set(true);
	const allowed = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(allowed.ok, true);
	assert.equal(state.startCalls.length, 1);
	permission.set(false);
	const deniedAgain = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(deniedAgain.code, "virtual_gui_not_allowed");
	assert.equal(state.startCalls.length, 1);
});

test("virtual-gui lifecycle counts pending starts, waits for addon handshake and exposes the display handle", async () => {
	let releaseReady;
	const readyGate = new Promise((resolve) => {
		releaseReady = resolve;
	});
	let waited = null;
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { registry, state } = makeRegistry({
		permission,
		waitForInstance: (instanceId, timeoutMs) => {
			waited = { instanceId, timeoutMs };
			return readyGate;
		},
	});
	const starting = registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	await until(() => state.startCalls.length === 1, "provider start");
	const request = state.startCalls[0];
	assert.match(request.instanceId, /^vgui-[0-9a-f]{24}$/);
	assert.equal(request.sessionId, request.instanceId);
	assert.equal(registry.virtualGuiPendingCount(), 1);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 0);
	assert.equal(registry.sessions.size, 0);
	assert.equal(waited.instanceId, request.instanceId);
	assert.equal(waited.timeoutMs, VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS);
	releaseReady(true);
	const result = await starting;
	assert.equal(result.ok, true);
	assert.equal(registry.virtualGuiPendingCount(), 0);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 1);
	assert.equal(result.session.id, `virtual-gui:${request.instanceId}`);
	assert.equal(result.session.kind, "virtual-gui");
	assert.equal(result.session.instanceId, request.instanceId);
	assert.equal(result.session.status, "ready");
	assert.equal(result.session.owner.hostId, MAIN.hostId);
	assert.equal(result.session.owner.sessionId, MAIN.sessionId);
	assert.equal(result.session.owner.agentId, "main");
	assert.deepEqual(result.session.display, { id: "display_1", provider: "linux-xvfb-virtualgl", display: ":191", pid: 4401 });
	assert.equal(result.session.agents.length, 1);
	assert.equal(result.session.agents[0].agent.agentId, "main");
	const listed = await runSessionAction(registry, MAIN, "list", {});
	assert.equal(listed.sessions.length, 1);
	assert.deepEqual(listed.sessions[0].display, result.session.display);
});

test("virtual-gui stop enforces ownership and attachment, reports provider stop failure and allows retry", async () => {
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { registry, state } = makeRegistry({ permission });
	const started = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(started.ok, true);
	const sessionId = started.session.id;
	const foreign = { hostId: MAIN.hostId, sessionId: "other-session", agentId: "other", role: "main" };
	const refused = await registry.stopVirtualGui(foreign, sessionId);
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "session_in_use");
	assert.equal(refused.stage, "session");
	assert.equal(state.stopCalls.length, 0);
	const userSession = createSession({ instanceId: "human-blender", kind: "user-gui" }, MAIN, Date.now());
	registry.sessions.set(userSession.id, userSession);
	const notOurs = await registry.stopVirtualGui(MAIN, userSession.id);
	assert.equal(notOurs.ok, false);
	assert.equal(notOurs.code, "invalid_params");
	assert.equal(notOurs.stage, "session");
	assert.equal(registry.sessions.has(userSession.id), true);
	registry.sessions.delete(userSession.id);
	const missing = await registry.stopVirtualGui(MAIN, "virtual-gui:missing");
	assert.deepEqual(missing, { ok: true, stopped: false });
	state.stopImpl = async () => {
		throw new DisplayProviderError("session", "provider_stop_failed", "a display child is still running after bounded stop", "inspect the Xvfb/Blender process tree", { provider: "linux-xvfb-virtualgl" });
	};
	const failed = await registry.stopVirtualGui(MAIN, sessionId);
	assert.equal(failed.ok, false);
	assert.equal(failed.code, "provider_stop_failed");
	assert.equal(failed.stage, "session");
	assert.match(failed.message, /still running/);
	assert.equal(registry.sessions.has(sessionId), true);
	assert.equal(registry.getSession(sessionId).status, "ready");
	assert.deepEqual(registry.status(MAIN, sessionId).session.display.id, "display_1");
	assert.equal(state.stopCalls.length, 1);
	state.stopImpl = null;
	permission.set(false);
	const helperCaller = { hostId: MAIN.hostId, sessionId: MAIN.sessionId, agentId: "helper", role: "subagent" };
	touchAgent(registry.getSession(sessionId), helperCaller, Date.now());
	const stopped = await registry.stopVirtualGui(helperCaller, sessionId);
	assert.deepEqual(stopped, { ok: true, stopped: true });
	assert.equal(registry.sessions.has(sessionId), false);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 0);
	assert.equal(state.stopCalls.length, 2);
});

test("virtual-gui provider errors and handshake timeouts are structured and always release pending capacity", async () => {
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { registry, state } = makeRegistry({ permission, handshakeTimeoutMs: 1234 });
	state.startImpl = async () => {
		throw new DisplayProviderError("spawn", "provider_spawn_failed", "could not spawn Xvfb", "install xvfb", { command: "/usr/bin/Xvfb" });
	};
	const spawnFailure = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(spawnFailure.ok, false);
	assert.equal(spawnFailure.code, "provider_spawn_failed");
	assert.equal(spawnFailure.stage, "spawn");
	assert.equal(spawnFailure.message, "could not spawn Xvfb");
	assert.equal(spawnFailure.fix, "install xvfb");
	assert.equal(spawnFailure.evidence.command, "/usr/bin/Xvfb");
	assert.equal(registry.virtualGuiPendingCount(), 0);
	state.startImpl = null;
	let waited = null;
	const { registry: rg2, state: st2 } = makeRegistry({
		permission,
		handshakeTimeoutMs: 1234,
		waitForInstance: async (instanceId, timeoutMs) => {
			waited = { instanceId, timeoutMs };
			return false;
		},
	});
	const timedOut = await rg2.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.code, "addon_handshake_timeout");
	assert.equal(timedOut.stage, "handshake");
	assert.equal(timedOut.evidence.instanceId, waited.instanceId);
	assert.equal(waited.timeoutMs, 1234);
	assert.equal(timedOut.evidence.timeoutMs, 1234);
	assert.equal(timedOut.evidence.cleanup, null);
	assert.equal(st2.stopCalls.length, 1);
	assert.equal(rg2.lifecycle.host.virtualGuiCount(), 0);
	assert.equal(rg2.virtualGuiPendingCount(), 0);
	const { registry: rg3, state: st3 } = makeRegistry({
		permission,
		limits: { limit: 1, configured: 1, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 },
		waitForInstance: async () => false,
	});
	st3.stopImpl = async () => {
		throw new DisplayProviderError("session", "provider_stop_failed", "cleanup child still alive", "inspect processes", {});
	};
	const timedOutDirty = await rg3.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(timedOutDirty.code, "addon_handshake_timeout");
	assert.equal(timedOutDirty.evidence.cleanup.code, "provider_stop_failed");
	assert.equal(timedOutDirty.evidence.cleanup.message, "cleanup child still alive");
	assert.equal(rg3.lifecycle.host.virtualGuiCount(), 1);
	assert.equal(rg3.lifecycle.pending.size, 0);
	assert.equal(rg3.lifecycle.failedDisposals.size, 1);
	assert.equal(rg3.lastVirtualGuiDisposeFailure.code, "provider_stop_failed");
	const blocked = await rg3.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(blocked.ok, false);
	assert.equal(blocked.code, "capacity");
	assert.equal(blocked.evidence.used, 1);
	assert.equal(st3.startCalls.length, 1);
	st3.stopImpl = null;
	const retried = await rg3.lifecycle.stopAll();
	assert.deepEqual(retried, []);
	assert.equal(st3.stopCalls.length, 2);
	assert.equal(rg3.lifecycle.failedDisposals.size, 0);
	assert.equal(rg3.lifecycle.host.virtualGuiCount(), 0);
});

test("handshake timeout keeps capacity while cleanup is suspended and retains a failed stop", async () => {
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { registry, state } = makeRegistry({
		permission,
		limits: { limit: 1, configured: 1, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 },
		waitForInstance: async () => false,
	});
	let releaseCleanup;
	const cleanupBlocked = new Promise((resolve) => {
		releaseCleanup = resolve;
	});
	state.stopImpl = async () => {
		await cleanupBlocked;
		throw new DisplayProviderError("session", "provider_stop_failed", "stop refused after timeout", "inspect processes", {});
	};
	let timedOutSettled = false;
	const timingOut = registry.startVirtualGui(MAIN, { kind: "virtual-gui" }).then((result) => {
		timedOutSettled = true;
		return result;
	});
	await until(() => state.stopCalls.length === 1, "handshake cleanup entered");
	assert.equal(timedOutSettled, false);
	assert.equal(registry.virtualGuiPendingCount(), 1);
	const blockedDuringCleanup = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(blockedDuringCleanup.ok, false);
	assert.equal(blockedDuringCleanup.code, "capacity");
	assert.equal(blockedDuringCleanup.evidence.used, 1);
	assert.equal(state.startCalls.length, 1);
	releaseCleanup();
	const timedOut = await timingOut;
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.code, "addon_handshake_timeout");
	assert.equal(timedOut.evidence.cleanup.code, "provider_stop_failed");
	assert.equal(registry.virtualGuiPendingCount(), 0);
	assert.equal(registry.lifecycle.failedDisposals.size, 1);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 1);
	const retained = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(retained.ok, false);
	assert.equal(retained.code, "capacity");
	assert.equal(retained.evidence.used, 1);
	state.stopImpl = null;
	const failures = await registry.lifecycle.stopAll();
	assert.deepEqual(failures, []);
	assert.equal(state.stopCalls.length, 2);
	assert.equal(registry.lifecycle.failedDisposals.size, 0);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 0);
});

test("virtual-gui gates distinguish disabled feature, missing prerequisites, unavailable provider, user-gui conflicts and invalid kind", async () => {
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	let caps = readyCapabilities({ enabled: false, ready: false, feature: "off", feature_source: "default:non-windows", reason: "feature_disabled", missing: ["xvfb"], fix: "set features.virtualGui=on after installing Xvfb" });
	const { registry, state } = makeRegistry({ permission, capabilities: () => caps });
	const disabled = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(disabled.ok, false);
	assert.equal(disabled.code, "feature_disabled");
	assert.equal(disabled.stage, "config");
	assert.equal(disabled.evidence.feature, "off");
	assert.equal(disabled.fix, "set features.virtualGui=on after installing Xvfb");
	caps = readyCapabilities({ ready: false, hardware_gl: false, reason: "prerequisites_missing", missing: ["xvfb", "blender"], fix: "install Xvfb and Blender" });
	const missing = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(missing.code, "prerequisites_missing");
	assert.equal(missing.stage, "config");
	assert.match(missing.message, /missing: xvfb, blender/);
	assert.deepEqual(missing.evidence.missing, ["xvfb", "blender"]);
	assert.equal(missing.fix, "install Xvfb and Blender");
	caps = readyCapabilities({ ready: false, provider_implemented: false, provider: null, reason: "provider_unavailable", missing: ["mac-provider"], fix: "no provider" });
	const unavailable = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(unavailable.code, "provider_unavailable");
	assert.equal(unavailable.stage, "config");
	caps = readyCapabilities();
	const noSelection = await makeRegistry({ permission, capabilities: () => caps, selectProvider: () => null }).registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(noSelection.code, "provider_unavailable");
	assert.equal(noSelection.stage, "config");
	assert.equal(noSelection.evidence.selection_reason, null);
	const invalidKind = await registry.startVirtualGui(MAIN, { kind: "user-gui" });
	assert.equal(invalidKind.code, "invalid_params");
	assert.equal(invalidKind.stage, "session");
	assert.equal(state.startCalls.length, 0);
	const user = createSession({ instanceId: "open-human", kind: "user-gui" }, MAIN, Date.now());
	touchAgent(user, MAIN, Date.now());
	registry.sessions.set(user.id, user);
	registry.listInstances = () => [{ instanceId: "open-human", ready: true }];
	const conflict = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(conflict.ok, false);
	assert.equal(conflict.code, "session_already_available");
	assert.equal(conflict.stage, "session");
	assert.equal(conflict.evidence.sessionId, user.id);
	assert.equal(state.startCalls.length, 0);
	const directGate = startVirtualGuiGate({ caller: MAIN, kind: "user-gui", capability: caps, existing: null });
	assert.equal(directGate.code, "invalid_params");
});

test("virtual-gui capacity counts pending and ready sessions and reports low-resource limits", async () => {
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	let releaseFirst;
	const firstGate = new Promise((resolve) => {
		releaseFirst = resolve;
	});
	let waits = 0;
	const { registry, state } = makeRegistry({
		permission,
		limits: { limit: 1, configured: 1, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 },
		waitForInstance: async () => {
			waits += 1;
			return waits === 1 ? firstGate : true;
		},
	});
	const first = registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	await until(() => state.startCalls.length === 1, "first provider start");
	const secondCaller = { hostId: MAIN.hostId, sessionId: "second-session", agentId: "second", role: "main" };
	const overPending = await registry.startVirtualGui(secondCaller, { kind: "virtual-gui" });
	assert.equal(overPending.ok, false);
	assert.equal(overPending.code, "capacity");
	assert.equal(overPending.stage, "session");
	assert.deepEqual(overPending.evidence, { used: 1, limit: 1, configured: 1, low_resource: false, reason: "configured" });
	assert.match(overPending.fix, /PIA_BLENDER_VIRTUAL_GUI_MAX/);
	assert.equal(state.startCalls.length, 1);
	releaseFirst(true);
	const ok = await first;
	assert.equal(ok.ok, true);
	const overReady = await registry.startVirtualGui(secondCaller, { kind: "virtual-gui" });
	assert.equal(overReady.code, "capacity");
	assert.equal(overReady.evidence.used, 1);
	const low = makeRegistry({
		permission,
		limits: { limit: 2, configured: 4, low_resource: true, reason: "low_memory", total_mem_bytes: 1, free_mem_bytes: 1 },
	});
	assert.equal((await low.registry.startVirtualGui(MAIN, { kind: "virtual-gui" })).ok, true);
	assert.equal((await low.registry.startVirtualGui({ ...MAIN, sessionId: "third" }, { kind: "virtual-gui" })).ok, true);
	const third = await low.registry.startVirtualGui({ ...MAIN, sessionId: "fourth" }, { kind: "virtual-gui" });
	assert.equal(third.code, "capacity");
	assert.deepEqual(third.evidence, { used: 2, limit: 2, configured: 4, low_resource: true, reason: "low_memory" });
	assert.equal(low.state.startCalls.length, 2);
});

test("virtual-gui sessions are reaped after owner expiry plus grace and disposed on instance loss or release", async () => {
	let now = 1_000_000;
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { registry, state } = makeRegistry({ permission, now: () => now });
	const started = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(started.ok, true);
	const sessionId = started.session.id;
	const instanceId = started.session.instanceId;
	now += OWNER_TTL_MS + 1;
	registry.prune();
	assert.equal(registry.sessions.has(sessionId), true);
	assert.equal(registry.getSession(sessionId).owner, null);
	assert.equal(registry.getSession(sessionId).orphanedAt, now);
	assert.equal(state.stopCalls.length, 0);
	now += ORPHAN_GRACE_MS + 1;
	registry.prune();
	assert.equal(registry.sessions.has(sessionId), false);
	await until(() => state.stopCalls.length === 1, "orphan dispose");
	const second = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(second.ok, true);
	registry.handleInstanceGone(second.session.instanceId);
	assert.equal(registry.sessions.has(second.session.id), false);
	await until(() => state.stopCalls.length === 2, "instance gone dispose");
	registry.handleInstanceGone("unknown-instance");
	const third = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(third.ok, true);
	const released = registry.release(MAIN, third.session.id);
	assert.deepEqual(released, { ok: true, released: true });
	assert.equal(registry.sessions.has(third.session.id), false);
	await until(() => state.stopCalls.length === 3, "release dispose");
	assert.equal(state.stopCalls.every((handle) => handle && typeof handle.id === "string"), true);
	assert.equal(instanceId.startsWith("vgui-"), true);
});

test("background virtual-gui dispose failure is recorded without claiming the provider stopped", async () => {
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { registry, state } = makeRegistry({ permission, limits: { limit: 1, configured: 1, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 } });
	const started = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	state.stopImpl = async () => {
		throw new DisplayProviderError("session", "provider_stop_failed", "helper still alive", "inspect processes", {});
	};
	registry.handleInstanceGone(started.session.instanceId);
	assert.equal(registry.sessions.has(started.session.id), false);
	await until(() => registry.lastVirtualGuiDisposeFailure !== null, "recorded dispose failure");
	assert.equal(registry.lastVirtualGuiDisposeFailure.sessionId, started.session.id);
	assert.equal(registry.lastVirtualGuiDisposeFailure.code, "provider_stop_failed");
	assert.equal(registry.lastVirtualGuiDisposeFailure.message, "helper still alive");
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 1);
	assert.equal(registry.lifecycle.failedDisposals.has(started.session.id), true);
	const blocked = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(blocked.ok, false);
	assert.equal(blocked.code, "capacity");
	assert.equal(blocked.evidence.used, 1);
	state.stopImpl = null;
	const retried = await registry.lifecycle.stopAll();
	assert.deepEqual(retried, []);
	assert.equal(state.stopCalls.length, 2);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 0);
	assert.equal(registry.lifecycle.failedDisposals.size, 0);
});

test("shutdown reports a retained background disposal that still cannot stop", async () => {
	const { registry, permission, state } = makeRegistry({
		permission: createVirtualGuiPermission(false),
		limits: { limit: 1, configured: 1, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 },
	});
	permission.set(true);
	const started = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	state.stopImpl = async () => {
		throw new DisplayProviderError("session", "provider_stop_failed", "helper survived again", "inspect processes", {});
	};
	registry.handleInstanceGone(started.session.instanceId);
	await until(() => registry.lastVirtualGuiDisposeFailure !== null, "retained background failure");
	const failures = await registry.lifecycle.stopAll();
	assert.equal(failures.length, 1);
	assert.equal(failures[0].sessionId, started.session.id);
	assert.equal(failures[0].code, "provider_stop_failed");
	assert.equal(failures[0].message, "helper survived again");
	assert.equal(state.stopCalls.length, 2);
	assert.equal(registry.lifecycle.failedDisposals.size, 1);
	assert.equal(registry.lifecycle.host.virtualGuiCount(), 1);
});

test("shutdown drains an in-flight background disposal before reporting persistent failure", async () => {
	const { registry, permission, state } = makeRegistry({ permission: createVirtualGuiPermission(false) });
	permission.set(true);
	const started = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	let releaseFirst;
	const firstBlocked = new Promise((resolve) => {
		releaseFirst = resolve;
	});
	let firstEntered = false;
	state.stopImpl = async () => {
		if (!firstEntered) {
			firstEntered = true;
			await firstBlocked;
		}
		throw new DisplayProviderError("session", "provider_stop_failed", "still alive during shutdown", "inspect processes", {});
	};
	assert.deepEqual(registry.release(MAIN, started.session.id), { ok: true, released: true });
	await until(() => firstEntered, "background dispose entered");
	let settled = false;
	const shuttingDown = registry.lifecycle.stopAll().then((failures) => {
		settled = true;
		return failures;
	});
	await new Promise((resolve) => setTimeout(resolve, 8));
	assert.equal(settled, false);
	assert.equal(registry.sessions.size, 0);
	releaseFirst();
	const failures = await shuttingDown;
	assert.equal(settled, true);
	assert.equal(failures.length, 1);
	assert.equal(failures[0].sessionId, started.session.id);
	assert.equal(failures[0].code, "provider_stop_failed");
	assert.equal(failures[0].message, "still alive during shutdown");
	assert.equal(state.stopCalls.length, 2);
	assert.equal(registry.lifecycle.disposals.size, 0);
	assert.equal(registry.lifecycle.failedDisposals.size, 1);
});

test("virtual-gui shutdown cancels in-flight handshake waits and records cleanup failures", async () => {
	let handshakeEntered = false;
	const { registry, permission, state } = makeRegistry({
		waitForInstance: () => {
			handshakeEntered = true;
			return new Promise(() => {});
		},
	});
	permission.set(true);
	state.stopImpl = async () => {
		throw new DisplayProviderError("session", "provider_stop_failed", "child survived", "kill it manually", {});
	};
	const pending = registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	await until(() => handshakeEntered, "handshake wait");
	const shutdown = registry.lifecycle.stopAll();
	const cancelled = await pending;
	assert.equal(cancelled.ok, false);
	assert.equal(cancelled.code, "gateway_stopping");
	assert.equal(cancelled.stage, "session");
	assert.equal(cancelled.evidence.provider, "linux-xvfb-virtualgl");
	assert.equal(cancelled.evidence.display, ":191");
	assert.equal(cancelled.evidence.cleanup.code, "provider_stop_failed");
	const failures = await shutdown;
	assert.equal(failures.length, 1);
	assert.equal(failures[0].sessionId, null);
	assert.equal(failures[0].instanceId, cancelled.evidence.instanceId);
	assert.equal(failures[0].code, "provider_stop_failed");
	assert.equal(state.stopCalls.length, 1);
	assert.equal(state.startCalls.length, 1);
	assert.equal(registry.sessions.size, 0);
	assert.equal(registry.lifecycle.pending.size, 0);
	permission.set(true);
	const after = await registry.startVirtualGui(MAIN, { kind: "virtual-gui" });
	assert.equal(after.ok, false);
	assert.equal(after.code, "gateway_stopping");
	assert.equal(state.startCalls.length, 1);
});

test("default addon handshake wait polls listInstances until ready or deadline", async () => {
	let ready = false;
	setTimeout(() => {
		ready = true;
	}, 12);
	const listed = await waitForAddonInstance(() => (ready ? [{ instanceId: "vgui-poll", ready: true }] : []), "vgui-poll", 300);
	assert.equal(listed, true);
	const missing = await waitForAddonInstance(() => [{ instanceId: "other", ready: true }], "vgui-poll", 12);
	assert.equal(missing, false);
});

test("virtual-gui gateway: default denial, human runtime permission, status/doctor exposure and HTTP cannot grant consent", async () => {
	const root = fixture("gateway");
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	for (const dir of [repository, agentDir, operatorHome]) mkdirSync(dir, { recursive: true });
	const permission = createVirtualGuiPermission(false);
	const { provider, state } = fakeDisplayProvider();
	let displayState = readyCapabilities({ prerequisites: [{ id: "xvfb", label: "Xvfb", check: "Xvfb is on PATH", install: "install Xvfb", needsRoot: true, ok: false, detail: "Xvfb not on PATH" }], missing: ["xvfb"], ready: false, reason: "prerequisites_missing" });
	const gateway = createBlenderGateway({
		agentDir,
		projectRoot: repository,
		env: { HOME: operatorHome, PIA_BLENDER_VIRTUAL_GUI: "on" },
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		virtualGuiPermission: permission,
		virtualGui: {
			display: () => displayState,
			selectProvider: () => provider,
			waitForInstance: async () => true,
			limits: { limit: 2, configured: 2, low_resource: false, reason: "configured", total_mem_bytes: 1, free_mem_bytes: 1 },
			distro: { id: "ubuntu", version: "24.04" },
			hasPkexec: true,
		},
	});
	try {
		await gateway.start();
		const status = gateway.status();
		assert.equal(status.virtualGui.permission.allowed, false);
		assert.equal(status.virtualGui.feature, "on");
		assert.equal(status.virtualGui.enabled, true);
		const doctor = await gateway.doctor();
		assert.equal(doctor.virtualGui.permission.allowed, false);
		assert.equal(doctor.virtualGui.ready, false);
		assert.equal(doctor.virtualGui.installPlans.length, 1);
		assert.equal(doctor.virtualGui.installPlans[0].id, "xvfb");
		assert.equal(doctor.virtualGui.installPlans[0].supported, true);
		assert.deepEqual(doctor.virtualGui.installPlans[0].oneClick, ["pkexec", "apt-get", "install", "-y", "xvfb"]);
		assert.equal(state.startCalls.length, 0);
		const headers = { "Content-Type": "application/json", "X-PI-Host-Id": MAIN.hostId, "X-PI-Session-Id": MAIN.sessionId, "X-PI-Agent-Id": "main", "X-PI-Agent-Role": "main" };
		const httpStartDenied = await fetch(`${gateway.url}/lease`, { method: "POST", headers, body: JSON.stringify({ action: "start", kind: "virtual-gui" }) });
		const deniedBody = await httpStartDenied.json();
		assert.equal(httpStartDenied.status, 409);
		assert.equal(deniedBody.code, "virtual_gui_not_allowed");
		assert.equal(deniedBody.evidence.permission.source, "default");
		for (const path of ["/virtual-gui/allow", "/virtual-gui", "/lease"]) {
			const body = path === "/lease" ? { action: "set_permission", allowed: true } : { allowed: true };
			const response = await fetch(`${gateway.url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
			assert.ok([400, 403, 404, 405, 409].includes(response.status), `${path} must not grant consent (${response.status})`);
			const json = await response.json().catch(() => null);
			assert.notEqual(json?.ok, true);
		}
		assert.equal(gateway.virtualGuiPermission.allowed(), false);
		assert.equal(state.startCalls.length, 0);
		const directDenied = await gateway.sessionAction(MAIN, "start", { kind: "virtual-gui" });
		assert.equal(directDenied.code, "virtual_gui_not_allowed");
		displayState = readyCapabilities();
		permission.set(true);
		const started = await gateway.sessionAction(MAIN, "start", { kind: "virtual-gui" });
		assert.equal(started.ok, true, JSON.stringify(started));
		assert.equal(started.session.kind, "virtual-gui");
		assert.equal(state.startCalls.length, 1);
		const listed = await gateway.sessionAction(MAIN, "list", {});
		assert.equal(listed.sessions.some((session) => session.id === started.session.id && session.display?.display === ":191"), true);
		const stopped = await gateway.sessionAction(MAIN, "stop", { sessionId: started.session.id });
		assert.deepEqual(stopped, { ok: true, stopped: true });
		assert.equal(state.stopCalls.length, 1);
	} finally {
		await gateway.stop();
	}
});

test("gateway shutdown stops owned virtual-gui providers and records bounded-stop failures", async () => {
	const root = fixture("gateway-stop");
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	for (const dir of [repository, agentDir, operatorHome]) mkdirSync(dir, { recursive: true });
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { provider, state } = fakeDisplayProvider();
	const gateway = createBlenderGateway({
		agentDir,
		projectRoot: repository,
		env: { HOME: operatorHome },
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		virtualGuiPermission: permission,
		virtualGui: { display: () => readyCapabilities(), selectProvider: () => provider, waitForInstance: async () => true },
	});
	await gateway.start();
	const first = await gateway.sessionAction(MAIN, "start", { kind: "virtual-gui" });
	assert.equal(first.ok, true);
	state.stopImpl = async () => {
		throw new DisplayProviderError("session", "provider_stop_failed", "child survived", "kill it manually", {});
	};
	await gateway.stop();
	assert.equal(gateway.sessions.sessions.size, 0);
	assert.equal(state.stopCalls.length, 1);
	assert.equal(gateway.virtualGuiStopFailures.length, 1);
	assert.equal(gateway.virtualGuiStopFailures[0].code, "provider_stop_failed");
	assert.deepEqual(permission.view(), { allowed: false, source: "default", updatedAt: null });
});

test("gateway shutdown rejects late starts and drains an in-flight provider start", async () => {
	const root = fixture("gateway-stop-drain");
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	for (const dir of [repository, agentDir, operatorHome]) mkdirSync(dir, { recursive: true });
	const permission = createVirtualGuiPermission(false);
	permission.set(true);
	const { provider, state } = fakeDisplayProvider();
	let resolveStart;
	let startEntered = false;
	const handle = { id: "display_race", display: ":194", pid: 4499, provider: provider.kind };
	const gateway = createBlenderGateway({
		agentDir,
		projectRoot: repository,
		env: { HOME: operatorHome },
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		virtualGuiPermission: permission,
		virtualGui: { display: () => readyCapabilities(), selectProvider: () => provider, waitForInstance: async () => true },
	});
	await gateway.start();
	let pending = null;
	try {
		state.startImpl = () => {
			startEntered = true;
			return new Promise((resolve) => {
				resolveStart = resolve;
			});
		};
		pending = gateway.sessionAction(MAIN, "start", { kind: "virtual-gui" });
		await until(() => startEntered, "provider start entered");
		const stopping = gateway.stop();
		assert.equal(gateway.state, "stopping");
		const late = await gateway.sessionAction(MAIN, "start", { kind: "virtual-gui" });
		assert.equal(late.ok, false);
		assert.equal(late.code, "gateway_stopping");
		assert.equal(state.startCalls.length, 1);
		resolveStart(handle);
		const cancelled = await pending;
		assert.equal(cancelled.ok, false);
		assert.equal(cancelled.code, "gateway_stopping");
		await stopping;
		assert.deepEqual(state.stopCalls, [handle]);
		assert.equal(gateway.sessions.sessions.size, 0);
		assert.equal(permission.allowed(), false);
	} finally {
		resolveStart?.(handle);
		if (pending) await pending.catch(() => null);
		await gateway.sessions.stopAllVirtualGui().catch(() => []);
		await gateway.stop().catch(() => null);
	}
});

function fakePi() {
	const handlers = new Map();
	const commands = new Map();
	const tools = new Map();
	return {
		handlers,
		commands,
		tools,
		on(event, handler) {
			handlers.set(event, handler);
		},
		registerCommand(name, options) {
			commands.set(name, options);
		},
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
	};
}

async function extensionFixture(label, { platform = "linux", features = { virtualGui: "on" }, checks = { xvfb: true, virtualgl: true, "gpu-device": true, blender: true }, virtualGuiExtra = {}, extensionExtra = {} } = {}) {
	const root = fixture(label);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	const blender = executableFile(join(root, "bin", platform === "win32" ? "blender.exe" : "blender"));
	const { provider, state } = fakeDisplayProvider();
	const installCalls = [];
	const installSpawnCalls = [];
	const virtualGui = {
		checks,
		selectProvider: () => provider,
		waitForInstance: async () => true,
		installRunner: async (plan) => {
			installCalls.push(plan);
			return { ok: false, code: 1, stdout: "", stderr: "installer must be explicitly scripted by this test" };
		},
		installSpawnImpl: (command, args, options) => {
			installSpawnCalls.push({ command, args, options });
			throw new Error("install spawn must not run in this test");
		},
		distro: { id: "ubuntu", version: "24.04" },
		hasPkexec: true,
		...virtualGuiExtra,
	};
	const pi = fakePi();
	const notifications = [];
	const ctx = {
		cwd: root,
		sessionId: "main-session",
		agentId: "main",
		ui: { notify: (message, type) => notifications.push({ message, type }) },
	};
	const env = { HOME: operatorHome };
	if (features.virtualGui !== undefined) env.PIA_BLENDER_VIRTUAL_GUI = features.virtualGui;
	const options = {
		agentDir,
		projectRoot: repository,
		env,
		homedir: operatorHome,
		cwd: root,
		platform,
		detectBlender: () => ({ exe: blender, from: "test" }),
		port: 0,
		virtualGui,
		...extensionExtra,
	};
	createBlenderExtension(options)(pi);
	return { root, agentDir, operatorHome, repository, blender, pi, ctx, notifications, provider, state, checks, installCalls, installSpawnCalls, virtualGui };
}

async function callSessionTool(f, args) {
	return f.pi.tools.get("blender_session").execute("call-virtual-gui", args, undefined, undefined, f.ctx);
}

test("extension keeps virtual-gui denied by default, writes no consent file, installs nothing at startup and resets runtime permission on shutdown", async () => {
	const f = await extensionFixture("extension-permission");
	assert.equal(existsSync(f.agentDir), false);
	const deniedBeforeStart = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(deniedBeforeStart.isError, true);
	assert.equal(deniedBeforeStart.details.code, "virtual_gui_not_allowed");
	assert.match(deniedBeforeStart.content[0].text, /virtual_gui_not_allowed/);
	assert.match(deniedBeforeStart.content[0].text, /\/blender virtual-gui allow/);
	assert.equal(existsSync(f.agentDir), false);
	assert.equal(f.state.startCalls.length, 0);
	await f.pi.handlers.get("session_start")({ reason: "startup" }, f.ctx);
	assert.deepEqual(readdirSync(f.agentDir), ["blender"]);
	assert.equal(f.state.startCalls.length, 0);
	assert.equal(f.installCalls.length, 0);
	assert.equal(f.installSpawnCalls.length, 0);
	const command = f.pi.commands.get("blender");
	const status = await command.handler("virtual-gui status", f.ctx);
	assert.equal(status.ok, true);
	assert.equal(status.permission.allowed, false);
	assert.equal(status.permission.source, "default");
	assert.equal(status.permission.updatedAt, null);
	assert.match(status.text, /virtual-gui: permission denied \(default; runtime-only\)/);
	assert.match(status.text, /provider: linux-xvfb-virtualgl · feature: on/);
	assert.match(status.text, /capability: ready · needs approval: true · preview: true · hardware GL: true/);
	assert.match(status.text, /\[ok\] xvfb/);
	assert.equal(status.virtualGui.permission.allowed, false);
	const statusLine = await command.handler("status", f.ctx);
	assert.match(statusLine.text, /virtual-gui: ready · permission denied \(default, runtime-only\) · feature on/);
	const toolDoctor = await callSessionTool(f, { action: "doctor" });
	assert.equal(toolDoctor.details.ok, true);
	assert.equal(toolDoctor.details.doctor.virtualGui.permission.allowed, false);
	assert.equal(Array.isArray(toolDoctor.details.doctor.virtualGui.installPlans), true);
	const plainDoctor = await command.handler("doctor", f.ctx);
	assert.equal(plainDoctor.ok, true);
	assert.match(plainDoctor.text, /pi-blender virtual-gui: permission denied/);
	assert.match(plainDoctor.text, /\[ok\] xvfb/);
	const oddDoctor = await command.handler("doctor --bogus", f.ctx);
	assert.equal(oddDoctor.ok, false);
	assert.equal(oddDoctor.fix, undefined);
	assert.match(oddDoctor.text, /no changes were made/);
	assert.equal(f.state.startCalls.length, 0);
	assert.equal(f.installCalls.length, 0);
	assert.equal(f.installSpawnCalls.length, 0);
	const allowed = await command.handler("virtual-gui allow", f.ctx);
	assert.equal(allowed.ok, true);
	assert.equal(allowed.mode, "allow");
	assert.equal(allowed.permission.allowed, true);
	assert.equal(allowed.permission.source, "runtime");
	assert.equal(typeof allowed.permission.updatedAt, "number");
	assert.match(allowed.text, /virtual-gui permission: allowed: permission allowed \(runtime, updated .*; runtime-only\)/);
	assert.equal(f.notifications.at(-1).type, "info");
	assert.equal(f.state.startCalls.length, 0);
	assert.deepEqual(readdirSync(f.agentDir), ["blender"]);
	const started = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.notEqual(started.isError, true, started.content[0].text);
	assert.equal(started.details.ok, true);
	assert.match(started.details.session.id, /^virtual-gui:vgui-[0-9a-f]{24}$/);
	assert.equal(started.details.session.kind, "virtual-gui");
	assert.equal(started.details.session.display.provider, "linux-xvfb-virtualgl");
	assert.match(started.details.session.display.display, /^:\d+$/);
	assert.match(started.content[0].text, /SESSION start ok/);
	assert.equal(f.state.startCalls.length, 1);
	assert.equal(f.installCalls.length, 0);
	assert.equal(f.installSpawnCalls.length, 0);
	const allowedStatus = await command.handler("status", f.ctx);
	assert.match(allowedStatus.text, /virtual-gui: ready · permission allowed \(runtime, runtime-only\)/);
	const list = await callSessionTool(f, { action: "list" });
	assert.match(list.content[0].text, /SESSION list · 1 session/);
	const denied = await command.handler("virtual-gui deny", f.ctx);
	assert.equal(denied.ok, true);
	assert.equal(denied.permission.allowed, false);
	assert.equal(denied.permission.source, "runtime");
	assert.equal(f.notifications.at(-1).type, "info");
	const deniedAgain = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(deniedAgain.details.code, "virtual_gui_not_allowed");
	assert.equal(f.state.startCalls.length, 1);
	const invalidMode = await command.handler("virtual-gui permit", f.ctx);
	assert.equal(invalidMode.ok, false);
	assert.match(invalidMode.text, /Unknown virtual-gui mode/);
	assert.equal(f.notifications.at(-1).type, "error");
	assert.equal((await command.handler("virtual-gui enable", f.ctx)).permission.allowed, true);
	await f.pi.handlers.get("session_shutdown")();
	assert.equal(f.state.stopCalls.length, 1);
	assert.equal(existsSync(join(f.agentDir, "blender", ".pi-blender.lock")), false);
	assert.deepEqual(readdirSync(f.agentDir), ["blender"]);
	assert.equal(readdirSync(f.agentDir).some((name) => /consent|permission|virtual/i.test(name)), false);
	await f.pi.handlers.get("session_start")({ reason: "reload" }, f.ctx);
	const resetStatus = await command.handler("virtual-gui status", f.ctx);
	assert.equal(resetStatus.permission.allowed, false);
	assert.equal(resetStatus.permission.source, "default");
	assert.equal(resetStatus.permission.updatedAt, null);
	const deniedAfterReload = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(deniedAfterReload.details.code, "virtual_gui_not_allowed");
	assert.equal(f.state.startCalls.length, 1);
	await f.pi.handlers.get("session_shutdown")();
});

test("extension /blender doctor --fix runs only the one-click xvfb plan, refreshes readiness and never installs on status or agent tools", async () => {
	const checks = { xvfb: false, virtualgl: true, "gpu-device": true, blender: true };
	const installCalls = [];
	const f = await extensionFixture("extension-fix-success", {
		checks,
		virtualGuiExtra: {
			distro: { id: "ubuntu", version: "24.04" },
			hasPkexec: true,
			installRunner: async (plan) => {
				installCalls.push(plan);
				checks.xvfb = true;
				return { ok: true, code: 0, stdout: "Setting up xvfb\n", stderr: "" };
			},
		},
	});
	await f.pi.handlers.get("session_start")({ reason: "startup" }, f.ctx);
	const command = f.pi.commands.get("blender");
	const before = await command.handler("doctor", f.ctx);
	assert.equal(before.doctor.virtualGui.ready, false);
	assert.deepEqual(before.doctor.virtualGui.missing, ["xvfb"]);
	assert.match(before.text, /\[missing\] xvfb/);
	assert.equal(installCalls.length, 0);
	assert.equal(f.state.startCalls.length, 0);
	const toolStart = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(toolStart.details.code, "virtual_gui_not_allowed");
	assert.equal(installCalls.length, 0);
	await command.handler("virtual-gui allow", f.ctx);
	const gateDenied = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(gateDenied.details.code, "prerequisites_missing");
	assert.equal(gateDenied.details.evidence.missing[0], "xvfb");
	assert.equal(f.state.startCalls.length, 0);
	assert.equal(installCalls.length, 0);
	const fixed = await command.handler("doctor --fix", f.ctx);
	assert.equal(fixed.ok, true, fixed.text);
	assert.equal(fixed.kind, "success");
	assert.equal(fixed.fix, true);
	assert.equal(fixed.command, "doctor");
	assert.equal(installCalls.length, 1);
	assert.equal(installCalls[0].id, "xvfb");
	assert.equal(installCalls[0].supported, true);
	assert.deepEqual(installCalls[0].oneClick, ["pkexec", "apt-get", "install", "-y", "xvfb"]);
	assert.equal(fixed.installResults.length, 1);
	assert.equal(fixed.installResults[0].id, "xvfb");
	assert.equal(fixed.installResults[0].result.ok, true);
	assert.match(fixed.text, /one-click: pkexec apt-get install -y xvfb/);
	assert.match(fixed.text, /result: ok \(exit 0\)/);
	assert.match(fixed.text, /recheck: virtual-gui is ready/);
	assert.equal(fixed.doctor.virtualGui.ready, true);
	assert.equal(fixed.doctor.virtualGui.permission.allowed, true);
	assert.equal(f.notifications.at(-1).type, "info");
	assert.equal(f.state.startCalls.length, 0);
	const already = await command.handler("doctor --fix", f.ctx);
	assert.equal(already.ok, true);
	assert.equal(already.kind, "success");
	assert.match(already.text, /already installed; nothing to install and no changes were made/);
	assert.equal(installCalls.length, 1);
	const started = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(started.details.ok, true);
	assert.equal(f.state.startCalls.length, 1);
	await f.pi.handlers.get("session_shutdown")();
	assert.equal(f.installSpawnCalls.length, 0);
});

test("extension --fix preserves raw installer stderr, never confirms failure, and can retry after the prerequisite is fixed", async () => {
	const checks = { xvfb: false, virtualgl: true, "gpu-device": true, blender: true };
	let succeed = false;
	const installCalls = [];
	const f = await extensionFixture("extension-fix-failure", {
		checks,
		virtualGuiExtra: {
			installRunner: async (plan) => {
				installCalls.push(plan.id);
				if (succeed) {
					checks.xvfb = true;
					return { ok: true, code: 0, stdout: "xvfb installed\n", stderr: "" };
				}
				return { ok: false, code: 100, stdout: "Reading package lists...\n", stderr: "E: Unable to locate package xvfb\nE: check your package sources\n" };
			},
		},
	});
	await f.pi.handlers.get("session_start")({ reason: "startup" }, f.ctx);
	const command = f.pi.commands.get("blender");
	const failed = await command.handler("doctor --fix", f.ctx);
	assert.equal(failed.ok, false);
	assert.equal(failed.kind, "error");
	assert.equal(failed.fix, true);
	assert.equal(failed.doctor.virtualGui.ready, false);
	assert.deepEqual(failed.doctor.virtualGui.missing, ["xvfb"]);
	assert.equal(f.installCalls.length, 0);
	assert.equal(f.installSpawnCalls.length, 0);
	assert.equal(f.state.startCalls.length, 0);
	assert.deepEqual(installCalls, ["xvfb"]);
	assert.match(failed.text, /one-click: pkexec apt-get install -y xvfb/);
	assert.match(failed.text, /result: failed \(exit 100\)/);
	assert.match(failed.text, /stderr: E: Unable to locate package xvfb/);
	assert.match(failed.text, /stderr: E: check your package sources/);
	assert.match(failed.text, /recheck: virtual-gui is NOT ready \(reason: prerequisites_missing; missing: xvfb\)/);
	assert.match(failed.text, /Installation is not confirmed/);
	assert.equal(failed.installResults.length, 1);
	assert.equal(failed.installResults[0].result.stderr, "E: Unable to locate package xvfb\nE: check your package sources\n");
	assert.equal(f.notifications.at(-1).type, "error");
	await command.handler("virtual-gui allow", f.ctx);
	const denied = await callSessionTool(f, { action: "start", kind: "virtual-gui" });
	assert.equal(denied.details.code, "prerequisites_missing");
	assert.equal(f.state.startCalls.length, 0);
	succeed = true;
	const retried = await command.handler("doctor --fix", f.ctx);
	assert.equal(retried.ok, true, retried.text);
	assert.equal(retried.kind, "success");
	assert.deepEqual(installCalls, ["xvfb", "xvfb"]);
	assert.equal(retried.doctor.virtualGui.ready, true);
	await f.pi.handlers.get("session_shutdown")();
});

test("extension --fix reports manual-only VirtualGL/GPU commands and unsupported macOS without spawning installers", async () => {
	const manualChecks = { xvfb: true, virtualgl: false, "gpu-device": false, blender: true };
	const linux = await extensionFixture("extension-fix-manual", { checks: manualChecks });
	await linux.pi.handlers.get("session_start")({ reason: "startup" }, linux.ctx);
	const command = linux.pi.commands.get("blender");
	const before = await command.handler("doctor", linux.ctx);
	assert.equal(before.doctor.virtualGui.ready, true);
	assert.equal(before.doctor.virtualGui.hardware_gl, false);
	assert.deepEqual(before.doctor.virtualGui.missing, ["virtualgl", "gpu-device"]);
	assert.equal(linux.state.startCalls.length, 0);
	const outcome = await command.handler("doctor --fix", linux.ctx);
	assert.equal(outcome.ok, false);
	assert.equal(outcome.kind, "error");
	assert.equal(outcome.fix, true);
	assert.equal(linux.installCalls.length, 0);
	assert.equal(linux.installSpawnCalls.length, 0);
	assert.equal(linux.state.startCalls.length, 0);
	assert.deepEqual(outcome.installResults, []);
	assert.match(outcome.text, /manual.*virtualgl/i);
	assert.match(outcome.text, /https:\/\/github\.com\/VirtualGL\/repo/);
	assert.match(outcome.text, /sudo apt-get install -y virtualgl/);
	assert.match(outcome.text, /vglrun -d egl glxinfo -B/);
	assert.match(outcome.text, /usermod -aG video,render \$USER/);
	assert.match(outcome.text, /No supported one-click prerequisite ran; no changes were made/);
	assert.equal(linux.notifications.at(-1).type, "error");
	await linux.pi.handlers.get("session_shutdown")();
	const mac = await extensionFixture("extension-fix-mac", { platform: "darwin" });
	await mac.pi.handlers.get("session_start")({ reason: "startup" }, mac.ctx);
	const macStatus = await mac.pi.commands.get("blender").handler("virtual-gui status", mac.ctx);
	assert.equal(macStatus.permission.allowed, false);
	assert.match(macStatus.text, /provider: none \(not implemented\)/);
	assert.match(macStatus.text, /virtual-gui is not supported on macOS/);
	const macOutcome = await mac.pi.commands.get("blender").handler("doctor --fix", mac.ctx);
	assert.equal(macOutcome.ok, false);
	assert.equal(macOutcome.kind, "error");
	assert.equal(macOutcome.fix, true);
	assert.equal(mac.installCalls.length, 0);
	assert.equal(mac.installSpawnCalls.length, 0);
	assert.equal(mac.state.startCalls.length, 0);
	assert.match(macOutcome.text, /not supported on macOS/);
	assert.match(macOutcome.text, /No supported one-click prerequisite ran; no changes were made/);
	await mac.pi.handlers.get("session_shutdown")();
});

test("doctor --fix helper fails closed on absent plans, already-installed plans, thrown installer, failed refresh and null results", async () => {
	const noPlan = await runVirtualGuiDoctorFix({ report: { virtualGui: {} }, refresh: async () => { throw new Error("must not refresh"); }, runPlan: async () => { throw new Error("must not run"); } });
	assert.equal(noPlan.ok, false);
	assert.equal(noPlan.kind, "error");
	assert.match(noPlan.text, /no virtual-gui install plan/);
	assert.deepEqual(noPlan.installResults, []);
	let refreshed = 0;
	const already = await runVirtualGuiDoctorFix({ report: { virtualGui: { ready: true, installPlans: [{ id: "xvfb", ok: true }] } }, refresh: async () => { refreshed += 1; return {}; }, runPlan: async () => { throw new Error("must not run"); } });
	assert.equal(already.ok, true);
	assert.equal(already.kind, "success");
	assert.match(already.text, /already installed; nothing to install and no changes were made/);
	assert.equal(refreshed, 0);
	const notReady = await runVirtualGuiDoctorFix({
		report: { virtualGui: { ready: false, reason: "feature_disabled", missing: [], installPlans: [{ id: "xvfb", ok: true }] } },
		refresh: async () => {
			refreshed += 1;
			return {};
		},
		runPlan: async () => {
			throw new Error("must not run");
		},
	});
	assert.equal(notReady.ok, false);
	assert.equal(notReady.kind, "error");
	assert.match(notReady.text, /already installed, but virtual-gui is not ready/);
	assert.match(notReady.text, /reason: feature_disabled/);
	assert.match(notReady.text, /no changes were made/);
	assert.match(notReady.text, /PIA_BLENDER_VIRTUAL_GUI=on/);
	assert.deepEqual(notReady.installResults, []);
	assert.equal(refreshed, 0);
	const refreshThrows = await runVirtualGuiDoctorFix({
		report: { virtualGui: { platform: "linux", installPlans: [{ id: "xvfb", label: "Xvfb", ok: false, supported: true, oneClick: ["pkexec", "apt-get", "install", "-y", "xvfb"] }] } },
		runPlan: async () => ({ ok: true, code: 0, stdout: "ok\n", stderr: "" }),
		refresh: async () => { throw new Error("gateway unavailable"); },
	});
	assert.equal(refreshThrows.ok, false);
	assert.equal(refreshThrows.kind, "error");
	assert.equal(refreshThrows.report, null);
	assert.match(refreshThrows.text, /Re-check failed after the installer ran: gateway unavailable/);
	assert.match(refreshThrows.text, /Installation is not confirmed/);
	assert.equal(refreshThrows.installResults.length, 1);
	const plan = { id: "xvfb", label: "Xvfb", ok: false, supported: true, oneClick: ["pkexec", "apt-get", "install", "-y", "xvfb"] };
	const thrown = await runVirtualGuiDoctorFix({
		report: { virtualGui: { platform: "linux", installPlans: [plan] } },
		runPlan: async () => { throw new Error("spawn ENOENT"); },
		refresh: async () => ({ virtualGui: { ready: false, reason: "prerequisites_missing", missing: ["xvfb"] } }),
	});
	assert.equal(thrown.ok, false);
	assert.match(thrown.text, /failed · spawn ENOENT/);
	assert.equal(thrown.installResults[0].result.error, "spawn ENOENT");
	const stdoutFallback = await runVirtualGuiDoctorFix({
		report: { virtualGui: { platform: "linux", installPlans: [plan] } },
		runPlan: async () => null,
		refresh: async () => ({ virtualGui: { ready: false, reason: "prerequisites_missing", missing: ["xvfb"] } }),
	});
	assert.equal(stdoutFallback.ok, false);
	assert.match(stdoutFallback.text, /installer returned no result/);
	const stdoutOnly = await runVirtualGuiDoctorFix({
		report: { virtualGui: { platform: "linux", installPlans: [plan] } },
		runPlan: async () => ({ ok: false, code: 1, stdout: "first line\nsecond line\n", stderr: "" }),
		refresh: async () => ({ virtualGui: { ready: false, reason: "prerequisites_missing", missing: ["xvfb"] } }),
	});
	assert.equal(stdoutOnly.ok, false);
	assert.match(stdoutOnly.text, /stdout: first line/);
	assert.match(stdoutOnly.text, /stdout: second line/);
});

test("gateway installVirtualGuiPlan delegates to the restricted runner and rejects forged plans without spawning", async () => {
	const root = fixture("gateway-install");
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	for (const dir of [repository, agentDir, operatorHome]) mkdirSync(dir, { recursive: true });
	const blender = executableFile(join(root, "blender"));
	const child = fakeChild(6101);
	const spawnCalls = [];
	const gateway = createBlenderGateway({
		agentDir,
		projectRoot: repository,
		env: { HOME: operatorHome, PIA_BLENDER_VIRTUAL_GUI: "on" },
		homedir: operatorHome,
		cwd: root,
		platform: "linux",
		detectBlender: () => ({ exe: blender, from: "test" }),
		port: 0,
		virtualGui: {
			checks: { xvfb: false, virtualgl: true, "gpu-device": true, blender: true },
			distro: { id: "ubuntu", version: "24.04" },
			hasPkexec: true,
			installSpawnImpl: (command, args, options) => {
				spawnCalls.push({ command, args, options });
				return child;
			},
		},
	});
	try {
		await gateway.start();
		const report = await gateway.doctor();
		const plan = report.virtualGui.installPlans.find((row) => row.id === "xvfb");
		assert.equal(plan.supported, true);
		assert.equal(plan.ok, false);
		const first = gateway.installVirtualGuiPlan(plan);
		child.stdout.write("Setting up xvfb\n");
		child.emit("close", 0, null);
		const result = await first;
		assert.equal(result.ok, true);
		assert.equal(result.code, 0);
		assert.equal(spawnCalls.length, 1);
		assert.equal(spawnCalls[0].command, "pkexec");
		assert.deepEqual(spawnCalls[0].args, ["apt-get", "install", "-y", "xvfb"]);
		assert.equal(spawnCalls[0].options.shell, false);
		const forged = await gateway.installVirtualGuiPlan({ ...plan, id: "virtualgl", supported: true, oneClick: ["sudo", "apt-get", "install", "-y", "virtualgl"] });
		assert.equal(forged.ok, false);
		assert.match(forged.error, /refusing an unsupported/);
		assert.equal(spawnCalls.length, 1);
	} finally {
		await gateway.stop();
	}
});
