import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadBlenderConfig } from "../assets/blender/config.mjs";
import { resolveBlenderPaths } from "../assets/blender/home.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-config-${label}-`));
	fixtures.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome, stateDir: join(agentDir, "blender") };
}

function load(paths, env = {}, extra = {}) {
	return loadBlenderConfig({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome, ...env },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		...extra,
	});
}

function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

test("Blender state is owned by pi-home/pi-blender and config loading writes nothing", () => {
	const paths = fixture("paths");
	const state = resolveBlenderPaths(paths.agentDir);
	assert.equal(state.stateDir, paths.stateDir);
	assert.equal(state.home, paths.agentDir);
	for (const name of ["logs", "state", "jobs", "sessions", "queue", "cache", "vision", "txn", "snapshots", "runtime"]) {
		assert.equal(state.dirs[name], join(paths.stateDir, name));
	}
	assert.equal(state.configFile, join(paths.stateDir, "dsh-blender.config.json"));
	assert.equal(state.lockFile, join(paths.stateDir, ".pi-blender.lock"));
	assert.equal(state.runtimeDir, join(paths.stateDir, "runtime"));
	assert.throws(() => resolveBlenderPaths(join(paths.root, "pi-home/pi-agent")), /pi-blender/);
	const config = load(paths, {});
	assert.equal(config.home.stateDir, paths.stateDir);
	assert.equal(config.home.source, "pi-home/pi-blender");
	assert.equal(existsSync(paths.stateDir), false, "config loading must not create state directories");
	assert.deepEqual(readdirSync(paths.agentDir), []);
	assert.deepEqual(readdirSync(paths.operatorHome), []);
});

test("file precedence is explicit PIA_BLENDER_CONFIG over repository pin over home defaults", () => {
	const paths = fixture("precedence");
	const homeConfig = join(paths.stateDir, "dsh-blender.config.json");
	const pin = join(paths.repository, "dsh-blender.config.json");
	const explicit = join(paths.root, "explicit-blender.json");
	writeJson(homeConfig, {
		gatewayPort: 29101,
		holder: "home-holder",
		blenderExe: "/synthetic/home/Blender",
		engine: { default: "eevee" },
		capture: { overlays: false },
		leaseTtlMs: 111000,
	});
	writeJson(pin, {
		gatewayPort: 29102,
		holder: "pin-holder",
		engine: { default: "cycles" },
		capture: { overlays: true },
		leaseTtlMs: 222000,
	});
	writeJson(explicit, { gatewayPort: 29103, leaseTtlMs: 333000 });
	const withExplicit = load(paths, { PIA_BLENDER_CONFIG: explicit });
	assert.equal(withExplicit.gatewayPort, 29103);
	assert.equal(withExplicit.httpPort, 29103);
	assert.equal(withExplicit.holder, "pin-holder");
	assert.equal(withExplicit.engineDefault, "cycles");
	assert.equal(withExplicit.capture.overlays, true);
	assert.equal(withExplicit.leaseTtlMs, 333000);
	assert.equal(withExplicit.blenderExe, "/synthetic/home/Blender");
	assert.equal(withExplicit.blenderExeSource, "config:home");
	assert.equal(withExplicit.source.configFile, explicit);
	assert.equal(withExplicit.source.sources.gatewayPort, `file:${explicit}`);
	assert.equal(withExplicit.source.sources.holder, `file:${pin}`);
	assert.equal(withExplicit.source.sources["engine.default"], `file:${pin}`);
	assert.equal(withExplicit.source.sources["capture.overlays"], `file:${pin}`);
	assert.deepEqual(withExplicit.source.layers.map((layer) => layer.id), ["home", "pin", "file"]);
	const withPin = load(paths, {});
	assert.equal(withPin.gatewayPort, 29102);
	assert.equal(withPin.holder, "pin-holder");
	assert.equal(withPin.leaseTtlMs, 222000);
	assert.equal(withPin.source.configFile, pin);
	const homeOnly = fixture("home-only");
	writeJson(join(homeOnly.stateDir, "dsh-blender.config.json"), { gatewayPort: 29111, holder: "only-home" });
	const fromHome = load(homeOnly, {});
	assert.equal(fromHome.gatewayPort, 29111);
	assert.equal(fromHome.holder, "only-home");
	assert.equal(fromHome.source.configFile, join(homeOnly.stateDir, "dsh-blender.config.json"));
	const defaults = load(fixture("defaults"), {});
	assert.equal(defaults.gatewayPort, 29877);
	assert.equal(defaults.httpPort, 29877);
	assert.equal(defaults.addonHost, "127.0.0.1");
	assert.equal(defaults.addonPort, 9876);
	assert.equal(defaults.workerPort, 9879);
	assert.equal(defaults.leaseTtlMs, 600000);
	assert.equal(defaults.holder, "pi-blender");
	assert.equal(defaults.engineDefault, "");
	assert.equal(defaults.capture.overlays, null);
	assert.equal(defaults.capture.background, true);
	assert.equal(defaults.capture.colorManagement, true);
	assert.equal(defaults.source.configFile, null);
	assert.deepEqual(defaults.vision, { backend: "yolov5", model: "yolov5n", autoDownload: false });
});

test("PIA_BLENDER env variables override files and DSH_BLENDER names are ignored", () => {
	const paths = fixture("env");
	writeJson(join(paths.stateDir, "dsh-blender.config.json"), {
		gatewayPort: 29201,
		holder: "file-holder",
		blenderExe: "/file/Blender",
		leaseTtlMs: 123000,
	});
	const ignoredDsh = load(paths, {
		DSH_BLENDER_GATEWAY_PORT: "39999",
		DSH_BLENDER_CONFIG: "/does/not/exist.json",
		DSH_BLENDER_HOLDER: "dsh-holder",
		DSH_BLENDER_EXE: "/dsh/Blender",
		DSH_HOME: join(paths.root, "dsh-home"),
		DSH_BLENDER_SHARED_HOME: join(paths.root, "dsh-shared"),
		DSH_BLENDER_HOME: join(paths.root, "dsh-profile"),
		PIA_BLENDER_EXE: "/env/Blender",
	});
	assert.equal(ignoredDsh.gatewayPort, 29201);
	assert.equal(ignoredDsh.holder, "file-holder");
	assert.equal(ignoredDsh.blenderExe, "/env/Blender");
	assert.equal(ignoredDsh.blenderExeSource, "env:PIA_BLENDER_EXE");
	assert.equal(ignoredDsh.home.stateDir, paths.stateDir);
	const overridden = load(paths, {
		PIA_BLENDER_GATEWAY_PORT: "29202",
		PIA_BLENDER_HOLDER: "env-holder",
		PIA_BLENDER_LEASE_TTL_MS: "456000",
		PIA_BLENDER_WORKER_PORT: "9999",
		PIA_BLENDER_ADDON_PORT: "9998",
		PIA_BLENDER_ADDON_HOST: "127.0.0.2",
		PIA_BLENDER_EXE: "/env/top/Blender",
		PIA_BLENDER_PLUGIN_CONFIG: JSON.stringify({ engine: { default: "workbench" }, capture: { shading: "material" } }),
	});
	assert.equal(overridden.gatewayPort, 29202);
	assert.equal(overridden.httpPort, 29202);
	assert.equal(overridden.holder, "env-holder");
	assert.equal(overridden.leaseTtlMs, 456000);
	assert.equal(overridden.workerPort, 9999);
	assert.equal(overridden.addonPort, 9998);
	assert.equal(overridden.addonHost, "127.0.0.2");
	assert.equal(overridden.engineDefault, "workbench");
	assert.equal(overridden.capture.shading, "MATERIAL");
	assert.equal(overridden.source.sources.gatewayPort, "env:PIA_BLENDER_GATEWAY_PORT");
	assert.equal(overridden.source.sources.holder, "env:PIA_BLENDER_HOLDER");
	assert.equal(overridden.source.sources["engine.default"], "plugin:PIA_BLENDER_PLUGIN_CONFIG");
	const invalid = load(paths, { PIA_BLENDER_GATEWAY_PORT: "70000", PIA_BLENDER_PLUGIN_CONFIG: "{bad" });
	assert.equal(invalid.gatewayPort, 29201);
	assert.ok(invalid.warnings.some((warning) => warning.includes("PIA_BLENDER_GATEWAY_PORT")));
	assert.ok(invalid.warnings.some((warning) => warning.includes("PIA_BLENDER_PLUGIN_CONFIG")));
	const alias = load(paths, { PIA_BLENDER_HTTP_PORT: "29203" });
	assert.equal(alias.gatewayPort, 29203);
	assert.equal(alias.source.sources.gatewayPort, "env:PIA_BLENDER_HTTP_PORT");
	const specificAlias = load(fixture("http-alias-file"), {});
	assert.equal(specificAlias.gatewayPort, 29877);
});

test("the generic workspace guard root wins over Blender-specific aliases", () => {
	const paths = fixture("guard");
	const both = load(paths, {
		PIA_WORKSPACE: "/guard/generic",
		PIA_BLENDER_GUARD_ROOT: "/guard/blender",
		PIA_BLENDER_WORKSPACE: "/guard/workspace-alias",
	});
	assert.equal(both.guardRoot, "/guard/generic");
	assert.equal(both.source.sources.guardRoot, "env:PIA_WORKSPACE");
	const specific = load(paths, {
		PIA_BLENDER_GUARD_ROOT: "/guard/blender",
		PIA_BLENDER_WORKSPACE: "/guard/workspace-alias",
	});
	assert.equal(specific.guardRoot, "/guard/blender");
	assert.equal(specific.source.sources.guardRoot, "env:PIA_BLENDER_GUARD_ROOT");
	const workspaceAlias = load(paths, { PIA_BLENDER_WORKSPACE: "/guard/workspace-alias" });
	assert.equal(workspaceAlias.guardRoot, "/guard/workspace-alias");
	assert.equal(workspaceAlias.source.sources.guardRoot, "env:PIA_BLENDER_WORKSPACE");
	writeJson(join(paths.stateDir, "dsh-blender.config.json"), { guardRoot: "/guard/from-file" });
	const fromFile = load(paths, {});
	assert.equal(fromFile.guardRoot, "/guard/from-file");
	assert.equal(fromFile.source.sources.guardRoot, `file:${join(paths.stateDir, "dsh-blender.config.json")}`);
	const fallback = load(paths, {});
	assert.equal(fallback.guardRoot, "/guard/from-file");
	const cwdFallback = load(fixture("guard-cwd"), {});
	assert.equal(cwdFallback.guardRoot, cwdFallback.cwd);
});

test("legacy ~/.dsh Blender config is neither read nor migrated into pi-home/pi-blender", () => {
	const paths = fixture("dsh-sentinel");
	const legacyDir = join(paths.operatorHome, ".dsh/dsh-blender");
	mkdirSync(legacyDir, { recursive: true });
	const legacyFile = join(legacyDir, "dsh-blender.config.json");
	const sentinel = `${JSON.stringify({ gatewayPort: 38888, holder: "legacy-dsh-holder", blenderExe: "/legacy/dsh/Blender" }, null, 2)}\n`;
	writeFileSync(legacyFile, sentinel);
	const config = load(paths, {});
	assert.equal(config.gatewayPort, 29877);
	assert.equal(config.holder, "pi-blender");
	assert.equal(config.blenderExe, null);
	assert.equal(config.source.configFile, null);
	assert.deepEqual(config.source.layers, []);
	assert.equal(config.home.stateDir, paths.stateDir);
	assert.equal(readFileSync(legacyFile, "utf8"), sentinel);
	assert.equal(existsSync(paths.stateDir), false);
});
