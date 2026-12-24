#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));

const HELP = [
	"Usage: prepare-extension-runtime.mjs [--root <dir>] [--tsc <path>] [--check]",
	"",
	"Compile the pinned @narumitw/pi-tui-kit TypeScript sources into the",
	"package's gitignored dist/ so pi can load the tracked pi-plan-mode source",
	"entry. This offline preparation step never accesses the network or runs",
	"package lifecycle scripts. Startup never invokes it; missing runtime output",
	"is a fail-loud launch error.",
	"",
	"Options:",
	"  --root <dir>   repository root (default: this checkout)",
	"  --tsc <path>   TypeScript compiler executable (default: tsc on PATH)",
	"  --check        verify prepared output without compiling",
	"  -h, --help     show this help",
	"",
].join("\n");

function runtimeTargets(kitDir) {
	const manifest = JSON.parse(readFileSync(join(kitDir, "package.json"), "utf8"));
	const targets = [];
	for (const entry of Object.values(manifest.exports ?? {})) {
		const target = typeof entry === "string" ? entry : entry?.import;
		if (typeof target === "string" && target.startsWith("./dist/")) targets.push(target);
	}
	return targets;
}

function newestMtime(path) {
	const stat = statSync(path);
	if (stat.isFile()) return stat.mtimeMs;
	if (!stat.isDirectory()) return 0;
	let newest = stat.mtimeMs;
	for (const name of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, name)));
	return newest;
}

function inspectRuntime(kitDir) {
	const targets = runtimeTargets(kitDir);
	const missing = [];
	const nonRegular = [];
	let oldestTarget = Number.POSITIVE_INFINITY;
	for (const target of targets) {
		try {
			const stat = statSync(join(kitDir, target));
			if (stat.isFile()) oldestTarget = Math.min(oldestTarget, stat.mtimeMs);
			else nonRegular.push(target);
		} catch {
			missing.push(target);
		}
	}
	let newestInput = 0;
	for (const input of ["package.json", "tsconfig.build.json", "src"]) {
		try {
			newestInput = Math.max(newestInput, newestMtime(join(kitDir, input)));
		} catch {
			continue;
		}
	}
	return {
		targets,
		missing,
		nonRegular,
		stale: targets.length > 0 && missing.length === 0 && nonRegular.length === 0 && oldestTarget < newestInput,
	};
}

function parseArguments(argv) {
	const options = { root: projectRoot, tsc: "tsc", check: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--check") options.check = true;
		else if (arg === "--root" || arg === "--tsc") {
			if (index + 1 >= argv.length) throw new Error(`${arg} requires a value`);
			const value = argv[++index];
			if (arg === "--root") options.root = resolve(value);
			else options.tsc = value;
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}
	return options;
}

function main(argv) {
	try {
		const options = parseArguments(argv);
		if (options.help) {
			process.stdout.write(HELP);
			return 0;
		}
		const root = resolve(options.root);
		const kitDir = join(root, "third-party/narumiruna-pi-extensions/packages/pi-tui-kit");
		if (!existsSync(join(kitDir, "package.json")) || !existsSync(join(kitDir, "tsconfig.build.json"))) {
			throw new Error(`pinned pi-tui-kit sources are missing under ${kitDir}; initialize submodules first`);
		}
		if (options.check) {
			const runtime = inspectRuntime(kitDir);
			const problems = [];
			if (runtime.missing.length > 0) problems.push(`missing prepared runtime files:\n  ${runtime.missing.join("\n  ")}`);
			if (runtime.nonRegular.length > 0) {
				problems.push(`prepared runtime targets are not regular files:\n  ${runtime.nonRegular.join("\n  ")}`);
			}
			if (runtime.stale) problems.push("prepared runtime is older than the pinned sources; rerun without --check");
			if (problems.length > 0) {
				process.stderr.write(`prepare-extension-runtime: ${problems.join("\n")}\n`);
				return 1;
			}
			process.stdout.write(`${JSON.stringify({ ok: true, kitDir, targets: runtime.targets.length })}\n`);
			return 0;
		}
		const tempRoot = join(root, "tmp");
		mkdirSync(tempRoot, { recursive: true });
		const configPath = join(tempRoot, "prepare-extension-runtime.tsconfig.json");
		const config = {
			extends: join(kitDir, "tsconfig.build.json"),
			compilerOptions: {
				outDir: join(kitDir, "dist"),
				types: [],
				typeRoots: [],
				noCheck: true,
			},
		};
		writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
		const compiled = spawnSync(options.tsc, ["-p", configPath, "--pretty", "false"], {
			cwd: kitDir,
			encoding: "utf8",
		});
		if (compiled.error) throw new Error(`cannot execute TypeScript compiler '${options.tsc}': ${compiled.error.message}`);
		if (compiled.status !== 0) {
			process.stderr.write(compiled.stdout || "");
			process.stderr.write(compiled.stderr || "");
			throw new Error(`TypeScript compiler exited with status ${compiled.status}`);
		}
		const runtime = inspectRuntime(kitDir);
		if (runtime.missing.length > 0 || runtime.nonRegular.length > 0) {
			throw new Error(
				`compiler did not produce regular runtime files: ${[...runtime.missing, ...runtime.nonRegular].join(", ")}`,
			);
		}
		process.stdout.write(`${JSON.stringify({ ok: true, kitDir, targets: runtime.targets.length })}\n`);
		return 0;
	} catch (error) {
		process.stderr.write(`prepare-extension-runtime: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

if (resolve(process.argv[1] ?? "") === resolve(scriptPath)) {
	process.exitCode = main(process.argv.slice(2));
}
