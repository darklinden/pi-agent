#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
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

export function readBaseline(root) {
	const path = join(root, "assets/extension-runtime-baseline.json");
	const baseline = JSON.parse(readFileSync(path, "utf8"));
	if (baseline?.schemaVersion !== 1 || typeof baseline.compiler?.version !== "string" || !/^\d+\.\d+\.\d+$/.test(baseline.compiler.version)) {
		throw new Error(`invalid extension runtime baseline: ${path}`);
	}
	const digest = baseline.treeDigest;
	if (digest?.algorithm !== "sha256" || !/^[a-f0-9]{64}$/.test(digest.sha256 ?? "") || !Number.isSafeInteger(digest.files) || digest.files < 1 || !Number.isSafeInteger(digest.bytes) || digest.bytes < 1) {
		throw new Error(`invalid extension runtime tree digest: ${path}`);
	}
	return baseline;
}

export function inspectRuntime(kitDir, baseline) {
	const targets = runtimeTargets(kitDir);
	const missing = [];
	const nonRegular = [];
	for (const target of targets) {
		try {
			const stat = lstatSync(join(kitDir, target));
			if (!stat.isFile() || stat.isSymbolicLink()) nonRegular.push(target);
		} catch {
			missing.push(target);
		}
	}
	const dist = join(kitDir, "dist");
	const files = [];
	const invalid = [];
	let bytes = 0;
	const walk = (directory, relativeDirectory) => {
		let names;
		try {
			names = readdirSync(directory);
		} catch {
			return;
		}
		names.sort((left, right) => {
			const a = relativeDirectory ? relativeDirectory + "/" + left : left;
			const b = relativeDirectory ? relativeDirectory + "/" + right : right;
			return a < b ? -1 : a > b ? 1 : 0;
		});
		for (const name of names) {
			const full = join(directory, name);
			const relativePath = relativeDirectory ? relativeDirectory + "/" + name : name;
			const stat = lstatSync(full);
			if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
				invalid.push(relativePath);
				continue;
			}
			if (stat.isDirectory()) {
				walk(full, relativePath);
				continue;
			}
			if (!stat.isFile() || stat.nlink !== 1) invalid.push(relativePath);
			const content = readFileSync(full);
			files.push({ path: relativePath, line: `${createHash("sha256").update(content).digest("hex")}  ${relativePath}\n` });
			bytes += content.length;
		}
	};
	const distEntry = lstatSync(dist, { throwIfNoEntry: false });
	if (distEntry?.isSymbolicLink() || (distEntry && !distEntry.isDirectory())) invalid.push("dist");
	else if (distEntry?.isDirectory()) walk(dist, "");
	files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
	const treeSha256 = createHash("sha256").update(files.map((file) => file.line).join(""), "utf8").digest("hex");
	const expected = baseline.treeDigest;
	const matches = invalid.length === 0 && files.length === expected.files && bytes === expected.bytes && treeSha256 === expected.sha256;
	return {
		targets,
		missing,
		nonRegular,
		files: files.length,
		bytes,
		treeSha256,
		matches,
		invalid,
		compilerVersion: baseline.compiler.version,
	};
}

function compilerVersion(tsc, cwd) {
	const probe = spawnSync(tsc, ["--version"], { cwd, encoding: "utf8" });
	if (probe.error) throw new Error(`cannot execute TypeScript compiler '${tsc}': ${probe.error.message}`);
	if (probe.status !== 0) throw new Error(`cannot determine TypeScript compiler version from '${tsc}'`);
	const match = /^Version\s+(\d+\.\d+\.\d+)\s*$/.exec(String(probe.stdout ?? "").trim());
	if (!match) throw new Error(`unexpected TypeScript compiler version output from '${tsc}'`);
	return match[1];
}

export function verifyDigest(runtime, baseline) {
	const problems = [];
	if (runtime.missing.length > 0) problems.push(`missing prepared runtime files:\n  ${runtime.missing.join("\n  ")}`);
	if (runtime.nonRegular.length > 0) problems.push(`prepared runtime targets are not regular files:\n  ${runtime.nonRegular.join("\n  ")}`);
	if (runtime.invalid.length > 0) problems.push(`prepared runtime contains links, hard links or special files:\n  ${runtime.invalid.join("\n  ")}`);
	if (!runtime.matches) {
		const expected = baseline.treeDigest;
		problems.push(`prepared runtime digest mismatch: expected ${expected.files} files/${expected.bytes} bytes sha256 ${expected.sha256}; got ${runtime.files} files/${runtime.bytes} bytes sha256 ${runtime.treeSha256}`);
	}
	return problems;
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
		const baseline = readBaseline(root);
		if (options.check) {
			const runtime = inspectRuntime(kitDir, baseline);
			const problems = verifyDigest(runtime, baseline);
			if (problems.length > 0) {
				process.stderr.write(`prepare-extension-runtime: ${problems.join("\n")}\n`);
				return 1;
			}
			process.stdout.write(`${JSON.stringify({ ok: true, kitDir, targets: runtime.targets.length, files: runtime.files, bytes: runtime.bytes, treeSha256: runtime.treeSha256, compilerVersion: runtime.compilerVersion })}\n`);
			return 0;
		}
		const detectedVersion = compilerVersion(options.tsc, kitDir);
		if (detectedVersion !== baseline.compiler.version) {
			throw new Error(`reviewed TypeScript compiler ${baseline.compiler.version} is required; '${options.tsc}' reports ${detectedVersion}`);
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
		const runtime = inspectRuntime(kitDir, baseline);
		const problems = verifyDigest(runtime, baseline);
		if (problems.length > 0) {
			throw new Error(`generated runtime does not match the reviewed tree; ${problems.join("; ")}`);
		}
		process.stdout.write(`${JSON.stringify({ ok: true, kitDir, targets: runtime.targets.length, files: runtime.files, bytes: runtime.bytes, treeSha256: runtime.treeSha256, compilerVersion: detectedVersion })}\n`);
		return 0;
	} catch (error) {
		process.stderr.write(`prepare-extension-runtime: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

if (resolve(process.argv[1] ?? "") === resolve(scriptPath)) {
	process.exitCode = main(process.argv.slice(2));
}
