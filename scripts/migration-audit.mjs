#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	statSync,
	writeFileSync,
	chmodSync,
} from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspectPinnedDependencies } from "../assets/pinned-dependencies.mjs";
import { inspectReviewedBaseline } from "../assets/reviewed-baseline.mjs";

const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const AUDIT_SCHEMA = "pi-agent.migration-audit.v1";
export const RUNTIME_EVIDENCE_SCHEMA = "pi-agent.runtime-evidence.v1";

const REVIEWED_REFERENCE_COMMIT = "981f45bfeea037580a66aedcadcc2b8ec6646a6e";
const ISSUE = ".scratch/pi-dsh-full-migration/issues";

const SHARED_PLUMBING = [
	{ role: "permission", linkName: "00-pi-permission.ts", relativeSource: "assets/pi-permission.ts" },
	{ role: "plan-mode", linkName: "10-pi-plan-mode.ts", relativeSource: "assets/plan-mode/index.ts" },
	{ role: "sandbox", linkName: "20-pi-sandbox.ts", relativeSource: "third-party/yandy-pi-packages/pi-sandbox/index.ts" },
	{ role: "capability", linkName: "25-pi-tps.ts", relativeSource: "assets/pi-tps.ts" },
	{ role: "capability", linkName: "40-pi-subagent.ts", relativeSource: "assets/subagent/index.ts" },
];

const HOMES = [
	{
		home: "pi-agent",
		reference: "dsh-agent",
		front: "bin/pi-agent",
		capability: null,
		skills: [],
		descendsFromFront: false,
	},
	{
		home: "pi-blender",
		reference: "dsh-blender",
		front: "bin/pi-blender",
		capability: { role: "capability", linkName: "30-pi-blender.ts", relativeSource: "assets/pi-blender.ts" },
		skills: ["blender-modeling"],
		descendsFromFront: true,
	},
	{
		home: "pi-jailbreak",
		reference: "dsh-jailbreak",
		front: "bin/pi-jailbreak",
		capability: { role: "capability", linkName: "30-pi-jailbreak.ts", relativeSource: "assets/pi-jailbreak.ts" },
		skills: [],
		descendsFromFront: true,
	},
	{
		home: "pi-photocraft",
		reference: "dsh-photocraft",
		front: "bin/pi-photocraft",
		capability: null,
		skills: [],
		descendsFromFront: true,
	},
	{
		home: "pi-sillytavern",
		reference: "dsh-sillytavern",
		front: "bin/pi-sillytavern",
		capability: { role: "capability", linkName: "30-pi-sillytavern.ts", relativeSource: "assets/pi-sillytavern.ts" },
		skills: [],
		descendsFromFront: true,
	},
	{
		home: "pi-unity",
		reference: "dsh-unity",
		front: "bin/pi-unity",
		capability: null,
		skills: [],
		descendsFromFront: true,
	},
];

const REFERENCE_SURFACE = [
	{ reference: "ai-bridge", kind: "built", target: "bin/ai-bridge", owner: "ADR-0010" },
	{ reference: "ai-bridge-with-log", kind: "copied", target: "bin/ai-bridge-with-log", owner: "ADR-0010" },
	{ reference: "ai-speed-test", kind: "copied", target: "bin/ai-speed-test", owner: "ADR-0010" },
	{ reference: "ai-write", kind: "copied", target: "bin/ai-write", owner: "ADR-0010" },
	{ reference: "ccc", kind: "copied", target: "bin/ccc", owner: "ADR-0010" },
	{ reference: "comment-remover", kind: "copied", target: "bin/comment-remover", owner: "ADR-0010" },
	{ reference: "commit", kind: "copied", target: "bin/commit", owner: "ADR-0010" },
	{ reference: "data", kind: "downloaded", target: "bin/data", owner: "ADR-0011" },
	{ reference: "deepseek-asr", kind: "copied", target: "bin/deepseek-asr", owner: "ADR-0010" },
	{ reference: "deepseek-tts", kind: "copied", target: "bin/deepseek-tts", owner: "ADR-0010" },
	{ reference: "dsh-agent", kind: "front", target: "bin/pi-agent", owner: "ADR-0009" },
	{ reference: "dsh-blender", kind: "front", target: "bin/pi-blender", owner: "ADR-0009" },
	{ reference: "dsh-jailbreak", kind: "front", target: "bin/pi-jailbreak", owner: "ADR-0009" },
	{ reference: "dsh-photocraft", kind: "front", target: "bin/pi-photocraft", owner: "ADR-0009" },
	{ reference: "dsh-pi-tui-build", kind: "excluded", targets: ["bin/dsh-pi-tui-build", "bin/pi-tui-build"], decision: "ADR-0008 excludes the reference presentation/daemon surface; approved spec Not migrated" },
	{ reference: "dsh-sillytavern", kind: "front", target: "bin/pi-sillytavern", owner: "ADR-0009" },
	{ reference: "dsh-stop", kind: "excluded", targets: ["bin/dsh-stop", "bin/pi-stop"], decision: "ADR-0008 excludes DSH daemon lifecycle; approved spec Not migrated" },
	{ reference: "dsh-unity", kind: "front", target: "bin/pi-unity", owner: "ADR-0009" },
	{ reference: "dsh-upgrade", kind: "front", target: "bin/pi-upgrade", owner: "ADR-0011" },
	{ reference: "gen-img-grsai", kind: "copied", target: "bin/gen-img-grsai", owner: "ADR-0010" },
	{ reference: "ma", kind: "built", target: "bin/ma", owner: "ADR-0010" },
	{ reference: "magpie", kind: "downloaded", target: "bin/magpie", owner: "ADR-0011" },
	{ reference: "photocraft-cli", kind: "downloaded", target: "bin/photocraft-cli", owner: "ADR-0018" },
	{ reference: "pull-all", kind: "copied", target: "bin/pull-all", owner: "ADR-0010" },
	{ reference: "push-all", kind: "copied", target: "bin/push-all", owner: "ADR-0010" },
	{ reference: "trash", kind: "copied", target: "bin/trash", owner: "ADR-0010" },
	{ reference: "wrong-cmd", kind: "excluded", targets: ["bin/wrong-cmd"], decision: "ADR-0010 retires wrong-cmd and replaces its PATH guard with pi-permission rules" },
	{ reference: "wrong-cmd-subcmd", kind: "excluded", targets: ["bin/wrong-cmd-subcmd"], decision: "ADR-0010 retires wrong-cmd-subcmd and replaces its PATH guard with pi-permission rules" },
	{ reference: "wrong-cmd.d", kind: "excluded", targets: ["bin/wrong-cmd.d"], decision: "ADR-0010 retires the wrong-cmd helper directory with the PATH guard" },
];

const RUNTIME_NAME = "dsh-(?:agent|blender|jailbreak|photocraft|sillytavern|unity|upgrade|stop|pi-tui-build)";
const REVIEWED_NON_RUNTIME_REFERENCES = [
	{
		file: "bin/ai-write",
		kind: "dsh-state-path",
		lines: [79, 268],
		lineSha256: {
			79: "f0e68befaebce148dab8f6b0ff0d9029daaff0d6cf32fc40366a3fb763cc7aac",
			268: "ebb726866e8348903277a453b6257fe79a433d9b392f8597c79a4ee5aee9189b",
		},
		reason: "byte-identical reference helper: line 79 is help text and line 268 is the legacy default output root, overridden by DSH_WRITE_OUT; it invokes no DSH runtime or user DSH home",
	},
	{
		file: "assets/blender/gateway.mjs",
		kind: "dsh-state-path",
		lines: [446],
		lineSha256: {
			446: "86ac030f1bd02b5e2b5c53cc991f1d1b066982269a2a2cf042da5d9173a3e9db",
		},
		reason: "pinned diagnostic guidance tells the operator not to point pi at DSH state; this host never reads or writes that path",
	},
];
const SCAN_EXTENSIONS = new Set([".mjs", ".ts", ".js", ".cjs", ".py", ".sh", ".zsh", ".ps1"]);
const SKIPPED_SHIPPED_PREFIXES = ["assets/blender/python/dsh_blender_runtime/"];

const PLATFORM_ORDER = ["macOS", "Linux", "WSL2", "Native Windows"];
const EVIDENCE_PLATFORMS = { darwin: "macOS", linux: "Linux" };
const DEFERRED_EVIDENCE_PLATFORMS = new Set(["wsl2", "win32"]);
const MATRIX_ROWS = [
	"pi-agent",
	"pi-blender",
	"pi-jailbreak",
	"pi-photocraft",
	"pi-sillytavern",
	"pi-unity",
	"pi-upgrade-and-delivery",
];
const PLATFORM_NOTES = {
	Linux: "No Linux runtime smoke is recorded in this audit.",
	WSL2: "Deferred; no WSL2 runtime evidence is claimed.",
	"Native Windows": "Deferred; native Windows runtime and pi-sandbox workspace confinement are unsupported/unverified. The experimental PowerShell launcher is not accepted by this audit.",
};
const BLENDER_REVIEWED_COUNTS = { components: 9, files: 212, ops: 239, delivered: 208, pending: 31, families: 36 };
const BLENDER_REVIEWED_SHA256 = {
	"assets/blender/manifest.json": "ac8b04c5ba95cb8b4be247f41ca826935f54c3a8e99f909b009a32d14c90fdb9",
	"assets/blender/op-coverage.json": "3e6051d7d14b0148e523f4a39677fe233c36f97de4bcfd44ecd5a19dc78248a5",
	"assets/blender/op-fixtures.json": "3a41a343c3b20288f1eed15f69bd2112d1934b7e05fc90aee811e0dc5ce6c1b1",
};
const PINNED_ADAPTED_SECURITY_REVIEW = { path: "docs/security/adapted-plugins.md", sha256: "5587e9f3bdf066c5f66953bd2aff5d59a4e022fe5655ed767acb6bfe8178e095" };
const PINNED_TICKET26_CLOSURE = { path: `${ISSUE}/26-security-verification-and-adversarial-review.md`, sha256: "9f2210e4a4b0eff377be64dd6f6af16bd0cb9f18f76c246ef96b56198950c6fb" };
const BASELINE_CHECK_IDS = [
	"isolation.shared-plumbing",
	"isolation.homes",
	"isolation.runtime-references",
	...HOMES.map(({ home }) => `isolation.dry-run.${home}`),
	"manifests.redteam",
	"manifests.blender",
	"parity.blender-coverage",
	"security.reviewed-baseline",
	"security.adapted-review",
	"security.ticket-26",
	"security.digest-coverage",
	"parity.reference-inventory",
];
const DIAGNOSTIC_CHECK_IDS = new Set([
	...HOMES.flatMap(({ home }) => [`isolation.inventory.${home}`, `isolation.skills.${home}`]),
	"isolation.dry-run.fixture",
	"isolation.fixture-cleanup",
]);
const CHECK_STATUSES = new Set(["pass", "blocked", "unverified"]);
const REFERENCE_KINDS = new Map(REFERENCE_SURFACE.map(({ reference, kind }) => [reference, kind]));
const REFERENCE_STATUSES = new Set(["pass", "blocked", "unverified"]);
const MATRIX_SCHEMA = "pi-agent.platform-matrix.v1";
const MATRIX_CELL_STATES = new Set(["supported and tested", "not yet verified", "unsupported"]);

function sha256(value) {
	return createHash("sha256").update(value).digest("hex");
}

function sha256File(path) {
	return sha256(readFileSync(path));
}

function regularFile(path) {
	try {
		return !lstatSync(path).isSymbolicLink() && statSync(path).isFile();
	} catch {
		return false;
	}
}

function existsEntry(path) {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
}

function executableFile(path) {
	try {
		if (!regularFile(path)) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function parseJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

function oneLine(value) {
	return String(value).replace(/\s+/g, " ").trim();
}

function pass(id, area, detail, extra = {}) {
	return { id, area, status: "pass", detail, ...extra };
}

function blocked(id, area, detail, extra = {}) {
	return { id, area, status: "blocked", detail, ...extra };
}

function unverified(id, area, detail, extra = {}) {
	return { id, area, status: "unverified", detail, ...extra };
}

const ROLE_ORDER = { permission: 0, "plan-mode": 1, sandbox: 2, capability: 3 };

function expectedEntries(home) {
	return [...SHARED_PLUMBING, ...(home.capability ? [home.capability] : [])].sort((left, right) => {
		const role = ROLE_ORDER[left.role] - ROLE_ORDER[right.role];
		if (role !== 0) return role;
		return left.linkName < right.linkName ? -1 : left.linkName > right.linkName ? 1 : 0;
	});
}

function expectedArgv(home, fixture = "/audit-fixture") {
	const demo = fixture;
	const homeDir = join(demo, "pi-home", home.home);
	const args = ["exec", "pi", "--agent-dir", homeDir, "--no-extensions"];
	if (home.home === "pi-jailbreak") args.push("--no-skills");
	for (const entry of expectedEntries(home)) {
		args.push("--extension", join(homeDir, "extensions", entry.linkName));
	}
	args.push("--model", `pi-agent/${"offline-audit-model"}`, "--tui-mode", "regular");
	return args;
}

function cleanPath() {
	const piWhich = spawnSync("which", ["pi"], { encoding: "utf8" });
	const piPath = piWhich.status === 0 ? piWhich.stdout.trim() : "";
	return [
		...new Set([
			dirname(process.execPath),
			piPath ? dirname(piPath) : null,
			"/usr/local/bin",
			"/usr/bin",
			"/bin",
			"/usr/sbin",
			"/sbin",
		].filter(Boolean)),
	].join(":");
}

function cleanupFixture(root, fixture) {
	const moved = spawnSync(join(root, "bin", "trash"), [fixture], {
		encoding: "utf8",
		timeout: 60000,
		env: { PATH: cleanPath(), HOME: process.env.HOME ?? "", LANG: "C" },
	});
	return moved.status === 0 ? null : oneLine(moved.stderr || moved.error?.message || `trash exit ${moved.status}`);
}

function treeSnapshot(root) {
	const lines = [];
	const visit = (directory) => {
		for (const name of readdirSync(directory).sort()) {
			const path = join(directory, name);
			const relativePath = relative(root, path).split(sep).join("/");
			const stat = lstatSync(path);
			if (stat.isSymbolicLink()) lines.push(`link ${relativePath} ${readlinkSync(path)}`);
			else if (stat.isDirectory()) {
				lines.push(`directory ${relativePath}`);
				visit(path);
			} else if (stat.isFile()) lines.push(`file ${relativePath} ${stat.size} ${sha256File(path)}`);
			else lines.push(`other ${relativePath} ${stat.size}`);
		}
	};
	visit(root);
	return lines;
}

function runDryRuns(root) {
	const tmpRoot = join(root, "tmp");
	mkdirSync(tmpRoot, { recursive: true });
	const fixture = mkdtempSync(join(tmpRoot, "migration-audit-dry-run-"));
	const checks = [];
	let cleanupError = null;
	try {
		for (const relativePath of ["bin/pi-agent", "bin/pi-blender", "bin/pi-jailbreak", "bin/pi-photocraft", "bin/pi-sillytavern", "bin/pi-unity", "bin/trash"]) {
			const destination = join(fixture, relativePath);
			mkdirSync(dirname(destination), { recursive: true });
			copyFileSync(join(root, relativePath), destination);
			chmodSync(destination, 0o755);
		}
		cpSync(join(root, "assets"), join(fixture, "assets"), { recursive: true, verbatimSymlinks: true });
		cpSync(join(root, "third-party"), join(fixture, "third-party"), { recursive: true, verbatimSymlinks: true });
		for (const directory of ["tmpdir", "operator-home", "work", "pi-home"]) {
			mkdirSync(join(fixture, directory), { recursive: true });
		}
		const photoCli = join(fixture, "bin", "photocraft-cli");
		writeFileSync(photoCli, "#!/bin/sh\nexit 0\n");
		chmodSync(photoCli, 0o755);
		const path = cleanPath();
		const baseline = treeSnapshot(fixture);
		for (const home of HOMES) {
			const env = {
				PATH: path,
				HOME: join(fixture, "operator-home"),
				TMPDIR: join(fixture, "tmpdir"),
				LANG: "C",
				PIA_HOME_ROOT: join(fixture, "pi-home"),
				PIA_WORKSPACE: join(fixture, "work"),
				PIA_BASE_URL: "http://127.0.0.1:9/v1",
				PIA_AUTH_TOKEN: "synthetic-offline-audit-token",
				PIA_MODEL: "offline-audit-model",
				PIA_PROTOCOL: "openai-completions",
				PIA_CONTEXT_WINDOW: "8192",
				PIA_MAX_TOKENS: "2048",
				PIA_TAVILY: "off",
				TAVILY_API_KEY: "",
				PIA_DRY_RUN: "1",
				DSP_MCP_ROOT: join(fixture, "work"),
				PHOTOCRAFT_CLI: photoCli,
			};
			const result = spawnSync("zsh", [join(fixture, home.front)], {
				cwd: join(fixture, "work"),
				encoding: "utf8",
				env,
				timeout: 30000,
			});
			const id = `isolation.dry-run.${home.home}`;
			if (result.error || result.status !== 0) {
				const output = oneLine(result.stderr || result.stdout || result.error?.message || `exit ${result.status}`);
				checks.push(blocked(id, "isolation", `${home.front} dry run failed: ${output}`));
				continue;
			}
			const line = result.stdout.split("\n").find((candidate) => candidate.startsWith("exec pi "));
			if (!line) {
				checks.push(blocked(id, "isolation", `${home.front} emitted no final argv line`));
				continue;
			}
			const argv = line.split(/\s+/).filter(Boolean);
			const reportedArgv = argv.map((token) => (token.startsWith(`${fixture}${sep}`) ? `/audit-fixture${token.slice(fixture.length).split(sep).join("/")}` : token));
			const wanted = expectedArgv(home, fixture);
			const reportedWanted = wanted.map((token) => (token.startsWith(`${fixture}${sep}`) ? `/audit-fixture${token.slice(fixture.length).split(sep).join("/")}` : token));
			const mismatch = argv.length !== wanted.length ? 0 : argv.findIndex((token, index) => token !== wanted[index]);
			const after = treeSnapshot(fixture);
			const beforeEntries = new Set(baseline);
			const afterEntries = new Set(after);
			const changedPaths = [...baseline.filter((entry) => !afterEntries.has(entry)).map((entry) => `-${entry}`), ...after.filter((entry) => !beforeEntries.has(entry)).map((entry) => `+${entry}`)];
			const renderedHomeExists = existsEntry(join(fixture, "pi-home", home.home));
			const wrote = renderedHomeExists || changedPaths.length > 0;
			if (mismatch !== -1 || wrote) {
				checks.push(
					blocked(
						id,
						"isolation",
						wrote
							? `${home.front} dry run wrote unexpected disposable-root state: currentHome=${renderedHomeExists}, changed=${JSON.stringify(changedPaths)}`
							: `${home.front} argv differs at token ${mismatch}: got ${JSON.stringify(reportedArgv[mismatch])}, expected ${JSON.stringify(reportedWanted[mismatch])}`,
						{ argv: reportedArgv },
					),
				);
				continue;
			}
			checks.push(
				pass(id, "isolation", `${home.front} emitted the ordered shared${home.capability ? " plus owned capability" : " only"} argv without home writes`, {
					argv: reportedArgv,
					writeState: "unchanged",
				}),
			);
		}
	} catch (error) {
		checks.push(blocked("isolation.dry-run.fixture", "isolation", `fixture setup failed: ${error.message}`));
	} finally {
		cleanupError = cleanupFixture(root, fixture);
	}
	if (cleanupError) checks.push(blocked("isolation.fixture-cleanup", "isolation", `audit fixture was not moved to the OS trash: ${cleanupError}`));
	return checks;
}

async function auditIsolation(root) {
	const checks = [];
	let module;
	try {
		module = await import(pathToFileURL(join(root, "assets/home-extensions.mjs")).href);
	} catch (error) {
		return [blocked("isolation.homes", "isolation", `cannot load home extension inventory: ${error.message}`)];
	}
	const homeDetails = [];
	let homesOk = true;
	let plumbingOk = true;
	for (const home of HOMES) {
		let entries;
		try {
			entries = module.extensionEntries({ root, homeName: home.home });
		} catch (error) {
			homesOk = false;
			homeDetails.push({ home: home.home, ok: false, error: error.message });
			continue;
		}
		const actual = entries.map((entry) => ({ role: entry.role, linkName: entry.linkName, relativeSource: entry.relativeSource }));
		const expected = expectedEntries(home);
		const inventoryMatches = JSON.stringify(actual) === JSON.stringify(expected);
		let skills = [];
		try {
			skills = module.skillEntries({ root, homeName: home.home }).map((entry) => ({ name: entry.name, relativeSource: entry.relativeSource }));
		} catch (error) {
			homeDetails.push({ home: home.home, ok: false, expected, actual, skills: [], error: error.message });
			homesOk = false;
			continue;
		}
		const skillsMatch = JSON.stringify(skills.map((entry) => entry.name)) === JSON.stringify(home.skills);
		let errors = [];
		try {
			module.validateSharedPlumbing({ root, entries, env: {}, platform: process.platform, arch: process.arch });
		} catch (error) {
			errors = [error.message];
		}
		if (errors.length > 0) plumbingOk = false;
		homeDetails.push({
			home: home.home,
			ok: inventoryMatches && skillsMatch && errors.length === 0,
			expected,
			actual,
			skills,
			errors,
		});
		if (!inventoryMatches) homesOk = false;
		if (!skillsMatch) homesOk = false;
		if (!inventoryMatches) checks.push(blocked(`isolation.inventory.${home.home}`, "isolation", `${home.home} entries differ from the approved shared/owned split`, { expected, actual }));
		if (!skillsMatch) checks.push(blocked(`isolation.skills.${home.home}`, "isolation", `${home.home} skill inventory differs: ${JSON.stringify(skills)}`));
	}
	checks.unshift(
		homesOk
			? pass("isolation.homes", "isolation", "all six homes resolve to shared plumbing plus only their approved capability and skill ownership", { homes: homeDetails })
			: blocked("isolation.homes", "isolation", "one or more homes expose an unexpected or missing capability", { homes: homeDetails }),
	);
	checks.unshift(
		plumbingOk
			? pass("isolation.shared-plumbing", "isolation", "shared permission, plan-mode and sandbox extensions plus installed runtime dependencies validate for every home")
			: blocked("isolation.shared-plumbing", "isolation", "shared plumbing or a required dependency is missing", { homes: homeDetails }),
	);
	const scan = scanRuntimeReferences(root);
	checks.push(
		scan.forbidden.length === 0
			? pass("isolation.runtime-references", "isolation", `${scan.scannedFiles} shipped source files contain no DSH runtime import, state path or command; ${scan.reviewedCompatibility.length} reviewed compatibility references are classified separately`, scan)
			: blocked("isolation.runtime-references", "isolation", `${scan.forbidden.length} forbidden DSH runtime reference(s) found in shipped source`, scan),
	);
	checks.push(...runDryRuns(root));
	return checks;
}

function listShippedFiles(root) {
	const topLevel = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
	let isRepositoryRoot = false;
	try {
		isRepositoryRoot = topLevel.status === 0 && realpathSync(topLevel.stdout.trim()) === realpathSync(root);
	} catch {}
	if (isRepositoryRoot) {
		const tracked = spawnSync("git", ["-C", root, "ls-files", "-z", "--", "assets", "bin"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
		if (tracked.status === 0) return tracked.stdout.split("\0").filter(Boolean).map((relativePath) => join(root, relativePath));
	}
	const files = [];
	const visit = (directory) => {
		if (!existsSync(directory)) return;
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			if ([".git", "node_modules", "__pycache__", ".venv", "venv", "site-packages", "models", "downloads"].includes(entry.name)) continue;
			const path = join(directory, entry.name);
			if (entry.isDirectory()) visit(path);
			else if (entry.isFile()) files.push(path);
		}
	};
	for (const area of ["assets", "bin"]) visit(join(root, area));
	return files;
}

export function shippedSurfaceFingerprint(root = PROJECT_ROOT) {
	const checkedRoot = resolve(root);
	const digest = createHash("sha256");
	const files = listShippedFiles(checkedRoot)
		.filter((path) => {
			const relativePath = relative(checkedRoot, path).split(sep).join("/");
			return relativePath.startsWith("assets/") || relativePath.startsWith("bin/");
		})
		.map((path) => ({ path, relativePath: relative(checkedRoot, path).split(sep).join("/") }))
		.sort((left, right) => (left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0));
	for (const file of files) {
		digest.update(file.relativePath);
		digest.update("\0");
		digest.update(readFileSync(file.path));
		digest.update("\0");
	}
	return { schema: "pi-agent.shipped-surface.v1", files: files.length, sha256: digest.digest("hex") };
}

function scanLine(relativePath, line, extension) {
	const trimmed = line.trim();
	if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("#")) return null;
	const code = line.replace(/\s+/g, " ");
	const isCode = [".mjs", ".ts", ".js", ".cjs"].includes(extension) || relativePath.startsWith("bin/");
	const hits = [];
	if (isCode && (extension !== ".py" || relativePath.startsWith("bin/"))) {
		const modulePattern = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'](?:@deepseek-ai\/|dsh-)[^"']+["']/;
		if (modulePattern.test(code)) hits.push({ kind: "runtime-import", token: code.match(modulePattern)[0], line: trimmed });
	}
	if (extension === ".py") {
		const directImport = line.match(/^\s*import\s+(.+)$/);
		const fromImport = line.match(/^\s*from\s+(\S+)\s+import\s+(.+)$/);
		const imported =
			directImport?.[1].split(",").some((part) => /^(?:dsh[-_.]|@deepseek-ai)/.test(part.trim().replace(/\s+as\s+.+$/, ""))) ||
			(fromImport && (/^(?:dsh[-_.]|@deepseek-ai)/.test(fromImport[1].replace(/^\.+/, "")) || /\b(?:dsh[-_.]|@deepseek-ai)/.test(fromImport[2])));
		const dynamicImport = /\b(?:importlib\.(?:import_module|__import__)|__import__|runpy\.run_module)\s*\(\s*["'](?:[^"']*\.)?(?:dsh[-_.]|@deepseek-ai)[^"']*["']/.test(code);
		if (imported || dynamicImport) hits.push({ kind: "runtime-import", token: trimmed, line: trimmed });
	}
	const isJavaScript = [".mjs", ".ts", ".js", ".cjs"].includes(extension);
	if (isJavaScript) {
		const spawnPattern = new RegExp(`\\b(?:spawnSync|spawn|execFileSync|execFile|execSync)\\s*\\([^\\n]*?["'\`](?:[^"'\`]*\\/)?${RUNTIME_NAME}(?:\\s|["'\`])`);
		if (spawnPattern.test(code)) hits.push({ kind: "runtime-command", token: code.match(spawnPattern)[0], line: trimmed });
	} else if (extension === ".py") {
		const pythonPattern = new RegExp(`\\b(?:subprocess\\.[A-Za-z_]+|os\\.(?:system|popen|exec[A-Za-z_]*)|asyncio\\.create_subprocess_(?:exec|shell)|pty\\.spawn)\\s*\\([^\\n]*["'](?:[^"']*\\/)?${RUNTIME_NAME}(?:\\s|["'])`);
		if (pythonPattern.test(code)) hits.push({ kind: "runtime-command", token: code.match(pythonPattern)[0], line: trimmed });
	} else if (extension === ".sh" || relativePath.startsWith("bin/")) {
		const shellPattern = new RegExp(`(?:^|[;&|(]\\s*|\\b(?:exec|command|source|nohup)\\s+)(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\\S+)\\s+)*(?:\\S*\\/)?${RUNTIME_NAME}(?:\\s|$)`);
		const quotedPattern = new RegExp(`["'\`](?:[^"'\`]*\\/)?${RUNTIME_NAME}(?:\\s|["'\`])`);
		const commandMatch = code.match(shellPattern) ?? code.match(quotedPattern);
		if (commandMatch) hits.push({ kind: "runtime-command", token: commandMatch[0], line: trimmed });
	}
	const statePathPattern = /(?:~|\$HOME|\$\{HOME\})\/\.dsh(?![\w-])|(?:^|[\s"'=(:\/[`])\.dsh(?:\/|[\s"'`;),]|$)|\bdsh-home(?:\/|\b)/;
	if (statePathPattern.test(code)) hits.push({ kind: "dsh-state-path", token: code.match(statePathPattern)[0], line: trimmed });
	return hits.length > 0 ? hits : null;
}

export function scanRuntimeReferences(root = PROJECT_ROOT) {
	const checkedRoot = resolve(root);
	const scanned = [];
	const forbidden = [];
	const reviewedCompatibility = [];
	for (const path of listShippedFiles(checkedRoot)) {
		const relativePath = relative(checkedRoot, path).split(sep).join("/");
		if (!relativePath.startsWith("assets/") && !relativePath.startsWith("bin/")) continue;
		if (SKIPPED_SHIPPED_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) continue;
		const extension = extname(relativePath);
		if (!relativePath.startsWith("bin/") && !SCAN_EXTENSIONS.has(extension)) continue;
		if (relativePath.startsWith("bin/") && extension !== "" && !SCAN_EXTENSIONS.has(extension)) continue;
		let stat;
		try {
			stat = lstatSync(path);
		} catch {
			continue;
		}
		if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
		const bytes = readFileSync(path);
		if (bytes.includes(0)) continue;
		const source = bytes.toString("utf8");
		scanned.push(relativePath);
		for (const [index, line] of source.split(/\r?\n/).entries()) {
			for (const hit of scanLine(relativePath, line, extension) ?? []) {
				const entry = { file: relativePath, line: index + 1, kind: hit.kind, token: hit.token };
				const allowance = REVIEWED_NON_RUNTIME_REFERENCES.find(
					(rule) =>
						rule.file === relativePath &&
						rule.kind === hit.kind &&
						rule.lines.includes(index + 1) &&
						rule.lineSha256[index + 1] === sha256(oneLine(hit.line)),
				);
				if (allowance) reviewedCompatibility.push({ ...entry, reason: allowance.reason });
				else forbidden.push(entry);
			}
		}
	}
	reviewedCompatibility.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line);
	forbidden.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line);
	return {
		scannedFiles: scanned.length,
		forbidden,
		reviewedCompatibility,
		excludedBundledPayload: SKIPPED_SHIPPED_PREFIXES.map((prefix) => prefix.slice(0, -1)),
	};
}

function redteamAudit(root) {
	const failures = [];
	let catalog;
	let skills;
	try {
		catalog = parseJson(join(root, "assets/redteam/catalog.json"));
		skills = parseJson(join(root, "assets/redteam/skills-manifest.json"));
	} catch (error) {
		return { ok: false, failures: [`manifest unreadable: ${error.message}`], tools: 0, skills: 0, notices: [] };
	}
	const tools = Array.isArray(catalog.tools) ? catalog.tools : [];
	const names = tools.map((tool) => tool?.name);
	if (catalog.schema !== "pi-jailbreak.redteam-tool-catalog.v1") failures.push("unexpected redteam tool catalog schema");
	if (catalog.total !== 64 || tools.length !== 64) failures.push(`redteam catalog count is total=${catalog.total}, rows=${tools.length}`);
	if (catalog.implemented !== 64 || catalog.pending !== 0 || catalog.pendingTicket !== null) failures.push("redteam catalog is not 64 implemented / 0 pending");
	if (new Set(names).size !== names.length || names.some((name) => typeof name !== "string" || !/^redteam_[a-z0-9_]+$/.test(name))) failures.push("redteam tool names are not unique redteam_* identifiers");
	if (tools.some((tool) => tool.coverage !== "implemented")) failures.push("a redteam catalog row is not implemented");
	const skillRows = Array.isArray(skills.skills) ? skills.skills : [];
	if (skills.schema !== "pi-jailbreak.redteam-skill-catalog.v1" || skills.total !== 23 || skillRows.length !== 23) failures.push("redteam skills manifest is not 23 skills");
	if (new Set(skillRows.map((entry) => entry?.name)).size !== 23) failures.push("redteam skill names are not unique");
	for (const entry of skillRows) {
		if (typeof entry?.name !== "string" || !/^[a-z0-9-]+$/.test(entry.name) || entry.file !== `${entry.name}.md`) {
			failures.push(`invalid redteam skill row ${JSON.stringify(entry?.name)}`);
			continue;
		}
		const path = join(root, "assets/redteam/skills", entry.file);
		if (!regularFile(path)) {
			failures.push(`missing bundled skill ${entry.file}`);
			continue;
		}
		const bytes = readFileSync(path);
		if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) failures.push(`digest/size drift for bundled skill ${entry.file}`);
	}
	const notices = [
		"assets/purge/LICENSE",
		"assets/purge/NOTICE.md",
		"assets/redteam/LICENSE",
		"assets/redteam/UPSTREAM-LICENSE",
		"assets/redteam/DISCLOSURE",
		"assets/redteam/NOTICE.md",
	];
	for (const relativePath of notices) {
		const path = join(root, relativePath);
		if (!regularFile(path) || readFileSync(path).length === 0) failures.push(`missing or empty attribution ${relativePath}`);
	}
	const upstreamSkills = join(root, "third-party/dsh-purge-community/skills/redteam");
	let upstreamComparable = 0;
	if (existsSync(upstreamSkills)) {
		for (const entry of skillRows) {
			const upstream = join(upstreamSkills, entry.file);
			if (!regularFile(upstream)) {
				failures.push(`pinned upstream is missing ${entry.file}`);
				continue;
			}
			upstreamComparable += 1;
			if (sha256File(upstream) !== entry.sha256) failures.push(`bundled skill ${entry.file} differs from pinned upstream`);
		}
	} else {
		failures.push("pinned upstream skill directory is unavailable for byte comparison");
	}
	return {
		ok: failures.length === 0,
		failures,
		tools: tools.length,
		implementedTools: catalog.implemented,
		skills: skillRows.length,
		notices,
		upstreamSkillsCompared: upstreamComparable,
	};
}

function blenderAudit(root) {
	const failures = [];
	let manifest;
	let coverage;
	let fixtures;
	try {
		manifest = parseJson(join(root, "assets/blender/manifest.json"));
		coverage = parseJson(join(root, "assets/blender/op-coverage.json"));
		fixtures = parseJson(join(root, "assets/blender/op-fixtures.json"));
	} catch (error) {
		return { ok: false, failures: [`manifest unreadable: ${error.message}`], counts: {}, pendingOpNames: [] };
	}
	const components = Array.isArray(manifest.components) ? manifest.components : [];
	const ids = components.map((component) => component?.id);
	if (manifest.schemaVersion !== 1) failures.push("unexpected Blender manifest schema");
	if (new Set(ids).size !== ids.length) failures.push("duplicate Blender manifest component id");
	let fileCount = 0;
	for (const component of components) {
		if (typeof component.id !== "string" || typeof component.license !== "string" || component.license.length === 0) failures.push(`component ${JSON.stringify(component?.id)} lacks id/license`);
		if (typeof component.path !== "string" || isAbsolute(component.path) || component.path.split("/").includes("..")) {
			failures.push(`component ${component?.id} has an unsafe path`);
			continue;
		}
		if (Array.isArray(component.files)) {
			const seen = new Set();
			for (const file of component.files) {
				if (typeof file?.path !== "string" || file.path === "" || isAbsolute(file.path) || file.path.split("/").some((part) => part === ".." || part === "")) {
					failures.push(`component ${component.id} has an unsafe listed file`);
					continue;
				}
				if (seen.has(file.path)) failures.push(`component ${component.id} lists duplicate file ${file.path}`);
				seen.add(file.path);
				fileCount += 1;
				const path = join(root, component.path, file.path);
				if (!regularFile(path)) {
					failures.push(`missing ${component.id}/${file.path}`);
					continue;
				}
				const bytes = readFileSync(path);
				if (sha256(bytes) !== file.sha256) failures.push(`digest drift ${component.id}/${file.path}`);
				if (file.bytes !== undefined && bytes.length !== file.bytes) failures.push(`size drift ${component.id}/${file.path}`);
			}
		} else {
			fileCount += 1;
			const path = join(root, component.path);
			if (!regularFile(path)) {
				failures.push(`missing ${component.path}`);
				continue;
			}
			if (typeof component.sha256 !== "string" || sha256File(path) !== component.sha256) failures.push(`digest drift ${component.path}`);
			if (typeof component.bytes !== "number" || statSync(path).size !== component.bytes) failures.push(`size drift ${component.path}`);
		}
	}
	const ops = Array.isArray(coverage.ops) ? coverage.ops : [];
	const delivered = ops.filter((op) => op.status === "delivered");
	const pending = ops.filter((op) => op.status === "pending");
	const families = Array.isArray(coverage.families) ? coverage.families : [];
	const counts = {
		components: components.length,
		files: fileCount,
		ops: ops.length,
		delivered: delivered.length,
		pending: pending.length,
		families: families.length,
	};
	if (coverage.schema_version !== 1) failures.push("unexpected Blender coverage schema");
	if (delivered.length + pending.length !== ops.length) failures.push("coverage contains a row with unknown status");
	for (const key of ["families", "ops", "delivered", "pending"]) {
		if (coverage.counts?.[key] !== counts[key]) failures.push(`coverage count mismatch for ${key}: declared ${coverage.counts?.[key]}, counted ${counts[key]}`);
	}
	if (new Set(ops.map((op) => op.full_name)).size !== coverage.counts?.unique_op_names) failures.push("coverage unique operation count mismatch");
	for (const [key, expected] of Object.entries(BLENDER_REVIEWED_COUNTS)) {
		if (counts[key] !== expected) failures.push(`reviewed Blender inventory drift for ${key}: expected ${expected}, audited ${counts[key]}`);
	}
	const fixtureRows = fixtures.fixtures && typeof fixtures.fixtures === "object" ? fixtures.fixtures : {};
	const fixtureNames = new Set();
	for (const op of delivered) {
		const fixture = typeof op.fixture === "string" ? fixtureRows[op.fixture] : null;
		if (!fixture) {
			failures.push(`delivered operation ${op.full_name} lacks its declared fixture`);
			continue;
		}
		if (fixture.op !== op.full_name) failures.push(`delivered operation ${op.full_name} points at a fixture for ${fixture.op}`);
		if (fixtureNames.has(op.fixture)) failures.push(`multiple delivered operations reuse fixture ${op.fixture}`);
		fixtureNames.add(op.fixture);
	}
	if (pending.some((op) => op.fixture !== null && op.fixture !== undefined && op.fixture !== "")) failures.push("a pending operation claims fixture backing");
	if (pending.some((op) => op.delivered_evidence)) failures.push("a pending operation claims delivered evidence");
	const ownedFixtureCount = Object.keys(fixtureRows).length;
	if (ownedFixtureCount !== delivered.length) failures.push(`fixture inventory has ${ownedFixtureCount} rows for ${delivered.length} delivered operations`);
	const digests = Object.fromEntries(Object.keys(BLENDER_REVIEWED_SHA256).map((relativePath) => [relativePath, sha256File(join(root, relativePath))]));
	for (const [relativePath, pinned] of Object.entries(BLENDER_REVIEWED_SHA256)) {
		if (digests[relativePath] !== pinned) failures.push(`reviewed Blender digest drift for ${relativePath}: expected ${pinned}, audited ${digests[relativePath]}`);
	}
	const pendingOwnerCounts = {};
	for (const op of pending) {
		const owner = String(op.owner_ticket);
		pendingOwnerCounts[owner] = (pendingOwnerCounts[owner] ?? 0) + 1;
	}
	return {
		ok: failures.length === 0,
		failures,
		counts,
		fixtureDefinitions: Object.keys(fixtureRows).length,
		pendingOpNames: pending.map((op) => op.full_name),
		pendingOwners: Object.fromEntries(Object.entries(pendingOwnerCounts).sort(([left], [right]) => Number(left) - Number(right))),
		manifestSha256: sha256File(join(root, "assets/blender/manifest.json")),
		coverageSha256: sha256File(join(root, "assets/blender/op-coverage.json")),
		reviewedDigests: digests,
	};
}

async function auditSecurity(root) {
	const checks = [];
	let baseline;
	try {
		baseline = inspectReviewedBaseline({ root });
	} catch (error) {
		baseline = { ok: false, error: error.message };
	}
	let pins;
	try {
		pins = await inspectPinnedDependencies({ root });
	} catch (error) {
		pins = { ok: false, error: error.message };
	}
	const baselineOk = baseline.ok && pins.ok;
	checks.push(
		baselineOk
			? pass("security.reviewed-baseline", "security", `review digest matches ${baseline.review}; ${baseline.counts.sources.matched}/${baseline.counts.sources.total} sources, ${baseline.counts.lockfiles.matched}/${baseline.counts.lockfiles.total} lockfiles; installed trees ${pins.installs?.map((entry) => `${entry.id}:${entry.present}/${entry.expected}`).join(", ")}`, {
					review: baseline.review,
					reviewedAt: baseline.reviewedAt,
					reviewSha256: pins.reviewStatus?.sha256,
					sourceCounts: baseline.counts.sources,
					lockfileCounts: baseline.counts.lockfiles,
					installs: pins.installs?.map((entry) => ({ id: entry.id, state: entry.state, ok: entry.ok, present: entry.present, expected: entry.expected })) ?? [],
					error: pins.error ?? null,
				})
			: blocked("security.reviewed-baseline", "security", pins.error ?? baseline.error ?? "third-party review digest, source pins, lockfiles or installed trees are stale", { error: pins.error ?? baseline.error ?? null }),
	);
	const adaptedPath = join(root, "docs/security/adapted-plugins.md");
	const adaptedPresent = regularFile(adaptedPath) && statSync(adaptedPath).size > 0;
	const adaptedDigest = adaptedPresent ? sha256File(adaptedPath) : null;
	const adaptedTracked = spawnSync("git", ["-C", root, "ls-files", "--error-unmatch", "--", PINNED_ADAPTED_SECURITY_REVIEW.path], { encoding: "utf8" }).status === 0;
	const adaptedAdmitted = adaptedPresent && adaptedTracked && PINNED_ADAPTED_SECURITY_REVIEW.sha256 !== null && adaptedDigest === PINNED_ADAPTED_SECURITY_REVIEW.sha256;
	checks.push(
		adaptedAdmitted
			? pass("security.adapted-review", "security", "the reviewed-baseline-pinned tracked cross-cutting security record matches its admitted digest", { path: PINNED_ADAPTED_SECURITY_REVIEW.path, sha256: adaptedDigest })
			: blocked(
					"security.adapted-review",
					"security",
					adaptedPresent
						? adaptedTracked
							? "docs/security/adapted-plugins.md exists but does not match an admitted digest in the reviewed auditor baseline"
							: "docs/security/adapted-plugins.md is untracked and cannot be admitted as review evidence"
						: "docs/security/adapted-plugins.md is missing; no tracked review covers the shipped Blender, SillyTavern, purge and redteam trust boundaries",
					{ path: "docs/security/adapted-plugins.md", present: adaptedPresent, tracked: adaptedTracked, admittedSha256: PINNED_ADAPTED_SECURITY_REVIEW.sha256 },
				),
	);
	let ticketStatus = null;
	let ticketDigest = null;
	try {
		const ticketText = readFileSync(join(root, PINNED_TICKET26_CLOSURE.path), "utf8");
		ticketStatus = ticketText.match(/^Status:\s*(.+?)\s*$/m)?.[1] ?? null;
		ticketDigest = sha256(ticketText);
	} catch {}
	const ticketTracked = spawnSync("git", ["-C", root, "ls-files", "--error-unmatch", "--", PINNED_TICKET26_CLOSURE.path], { encoding: "utf8" }).status === 0;
	const ticket26Admitted = ticketStatus === "resolved" && ticketTracked && PINNED_TICKET26_CLOSURE.sha256 !== null && ticketDigest === PINNED_TICKET26_CLOSURE.sha256;
	checks.push(
		ticket26Admitted
			? pass("security.ticket-26", "security", "ticket 26's tracked, resolved closure matches the digest admitted in the reviewed auditor baseline")
			: blocked("security.ticket-26", "security", `ticket 26 is ${ticketStatus ?? "unreadable"} and its closure is not admitted by a pinned tracked digest; adversarial review and blocking-finding closure are not complete`, { ticketStatus, tracked: ticketTracked, admittedSha256: PINNED_TICKET26_CLOSURE.sha256 }),
	);
	const adaptedText = adaptedPresent ? readFileSync(adaptedPath, "utf8") : "";
	const digestInputs = [
		"assets/external-tools-baseline.json",
		"assets/blender/vision/requirements.lock",
		"assets/blender/vision/model-pins.json",
	].map((relativePath) => ({ path: relativePath, name: relativePath.split("/").at(-1), sha256: sha256File(join(root, relativePath)) }));
	const missingEvidence = digestInputs.filter((input) => !adaptedText.includes(input.name) || !adaptedText.toLowerCase().includes(input.sha256));
	checks.push(
		adaptedAdmitted && missingEvidence.length === 0
			? pass("security.digest-coverage", "security", "adapted review records the exact SHA-256 of the external-tool pin baseline and Blender vision dependency/model pins", {
					artifacts: digestInputs,
				})
			: blocked("security.digest-coverage", "security", adaptedAdmitted ? `adapted review does not record the exact basename and SHA-256 of pinned evidence: ${missingEvidence.map((input) => `${input.name} (${input.sha256})`).join(", ")}` : "no admitted adapted-plugin review covers requirements.lock, model-pins.json and external-tools-baseline.json with exact SHA-256 values", {
					missingTokens: adaptedAdmitted ? missingEvidence.map((input) => input.name) : digestInputs.map((input) => input.name),
					unreviewedArtifacts: digestInputs,
				}),
	);
	return checks;
}

export function auditReference(root, referenceRoot) {
	const reference = resolve(referenceRoot ?? join(root, "..", "dsh-agent"));
	const rows = new Map(REFERENCE_SURFACE.map((entry) => [entry.reference, { ...entry }]));
	let referenceCommit = null;
	let present = [];
	const expectations = [];
	if (!existsSync(join(reference, "bin"))) {
		expectations.push("reference checkout bin/ is unavailable");
	} else {
		present = readdirSync(join(reference, "bin")).sort();
		referenceCommit = spawnSync("git", ["-C", reference, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
		if (referenceCommit !== REVIEWED_REFERENCE_COMMIT) expectations.push(`reference commit ${referenceCommit || "unavailable"} differs from reviewed ${REVIEWED_REFERENCE_COMMIT}`);
		for (const name of present) if (!rows.has(name)) expectations.push(`unmapped reference entry bin/${name}`);
		for (const name of rows.keys()) if (!present.includes(name)) expectations.push(`reviewed reference entry bin/${name} is absent from the reference checkout`);
	}
	for (const row of rows.values()) {
		const target = row.target ? join(root, row.target) : null;
		if (row.kind === "front" || row.kind === "copied") {
			if (!executableFile(target)) {
				row.status = "blocked";
				row.detail = `${row.target} is missing or not executable`;
				continue;
			}
			if (row.kind === "copied") {
				if (!existsSync(join(reference, "bin"))) {
					row.status = "unverified";
					row.detail = "target is executable but the reference checkout is unavailable for byte comparison";
					continue;
				}
				const pinned = spawnSync("git", ["-C", reference, "cat-file", "blob", `${REVIEWED_REFERENCE_COMMIT}:bin/${row.reference}`], { encoding: null, maxBuffer: 16 * 1024 * 1024 });
				if (pinned.status !== 0 || pinned.stdout.length === 0) {
					row.status = "blocked";
					row.detail = "copied helper cannot be compared because the pinned reference blob is unavailable";
					continue;
				}
				row.sha256 = sha256File(target);
				row.referenceSha256 = sha256(pinned.stdout);
				const same = row.sha256 === row.referenceSha256;
				row.status = same ? "pass" : "blocked";
				row.detail = same ? `byte-identical to pinned reference blob ${REVIEWED_REFERENCE_COMMIT.slice(0, 12)}` : "bytes differ from the pinned reference blob";
			} else {
				row.status = "pass";
				row.detail = "pi-owned executable front is present";
			}
		} else if (row.kind === "excluded") {
			const presentTargets = row.targets.filter((path) => existsEntry(join(root, path)));
			row.status = presentTargets.length === 0 ? "pass" : "blocked";
			row.detail = presentTargets.length === 0 ? row.decision : `excluded target still exists: ${presentTargets.join(", ")}`;
		} else if (row.kind === "built") {
			row.status = "unverified";
			row.detail = "built from tracked pinned Rust sources by explicit pi-upgrade; no real built artifact or build execution is recorded in this audit (hermetic doubles are not runtime evidence)";
		} else if (row.kind === "downloaded") {
			row.status = "unverified";
			row.detail = "explicit pi-upgrade acquisition is pinned in external-tools-baseline.json; no real downloaded binary/archive is present or exercised in this audit";
		}
	}
	const copiedOk = [...rows.values()].filter((row) => row.kind === "copied").every((row) => row.status === "pass");
	const frontsOk = [...rows.values()].filter((row) => row.kind === "front").every((row) => row.status === "pass");
	const excludedOk = [...rows.values()].filter((row) => row.kind === "excluded").every((row) => row.status === "pass");
	const inventoryOk = expectations.length === 0 && copiedOk && frontsOk && excludedOk;
	return {
		rows: [...rows.values()],
		referenceCommit,
		reviewedReferenceCommit: REVIEWED_REFERENCE_COMMIT,
		expectations,
		inventoryCheck: inventoryOk
			? pass("parity.reference-inventory", "parity", `all ${present.length} reference bin entries are mapped: ${rows.size} reviewed entries with copied helpers byte-identical and exclusions absent`, { referenceCommit })
			: blocked("parity.reference-inventory", "parity", expectations.join("; ") || "reference surface mapping has a failed row", { referenceCommit, expectations }),
	};
}

export function buildPlatformMatrix(evidence, options = {}) {
	const root = resolve(options.root ?? PROJECT_ROOT);
	const cells = {};
	for (const platform of PLATFORM_ORDER) {
		cells[platform] = {};
		for (const row of MATRIX_ROWS) {
			cells[platform][row] = { state: "not yet verified", note: platform === "macOS" ? "No compatible runtime evidence was accepted by this audit invocation." : PLATFORM_NOTES[platform] };
		}
	}
	let evidenceAccepted = false;
	let rejection = null;
	let evidenceSubject = null;
	if (evidence !== undefined) {
		const wellShaped =
			evidence &&
			typeof evidence === "object" &&
			evidence.schema === RUNTIME_EVIDENCE_SCHEMA &&
			typeof evidence.platform === "string" &&
			evidence.rows &&
			typeof evidence.rows === "object";
		if (!wellShaped) rejection = "runtime evidence schema is not recognized";
		else if (DEFERRED_EVIDENCE_PLATFORMS.has(evidence.platform)) rejection = `runtime platform ${evidence.platform} is deferred or unsupported and cannot be promoted by this audit`;
		else {
			const platform = EVIDENCE_PLATFORMS[evidence.platform] ?? null;
			if (!platform) rejection = `runtime platform ${evidence.platform} is not accepted by this matrix`;
			else {
				evidenceSubject = shippedSurfaceFingerprint(root);
				const boundSubject =
					evidence.subject &&
					typeof evidence.subject === "object" &&
					evidence.subject.schema === evidenceSubject.schema &&
					evidence.subject.sha256 === evidenceSubject.sha256 &&
					typeof evidence.subject.sourceBase === "string" &&
					/^[0-9a-f]{40}$/.test(evidence.subject.sourceBase);
				const suppliedRows = Object.keys(evidence.rows);
				const unknownRows = suppliedRows.filter((row) => !MATRIX_ROWS.includes(row));
				const invalidRows = suppliedRows.filter((row) => {
					const value = evidence.rows[row];
					return !(
						value &&
						typeof value === "object" &&
						value.state === "supported and tested" &&
						typeof value.command === "string" &&
						value.command.trim().length > 0 &&
						typeof value.observation === "string" &&
						value.observation.trim().length > 0
					);
				});
				if (!boundSubject) rejection = `runtime evidence is not bound to the current shipped surface ${evidenceSubject.sha256}`;
				else if (suppliedRows.length === 0) rejection = "runtime evidence contains no row observations";
				else if (unknownRows.length > 0) rejection = `runtime evidence names unknown matrix rows: ${unknownRows.join(", ")}`;
				else if (invalidRows.length > 0) rejection = `runtime evidence lacks a complete supported-and-tested command and observation for: ${invalidRows.join(", ")}`;
				else {
					evidenceAccepted = true;
					for (const row of suppliedRows) {
						cells[platform][row] = {
							state: "supported and tested",
							command: evidence.rows[row].command,
							observation: evidence.rows[row].observation,
						};
					}
				}
			}
		}
	}
	return {
		schema: "pi-agent.platform-matrix.v1",
		platforms: PLATFORM_ORDER,
		rows: MATRIX_ROWS,
		cells,
		evidenceAccepted,
		evidenceRejection: rejection,
		evidenceSubject,
	};
}

function conclusionsFor(accepted, delivered) {
	return {
		fullMigrationAcceptance: accepted ? "accepted" : "not-accepted",
		auditDelivery: delivered ? "delivered" : "not-delivered",
	};
}

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameKeys(record, expected) {
	return Object.keys(record).length === expected.length && expected.every((key) => Object.hasOwn(record, key));
}

export function deriveAuditConclusions(input = {}) {
	const rejected = conclusionsFor(false, false);
	if (!isRecord(input)) return rejected;
	const { checks, referenceSurface, platformMatrix } = input;
	if (!Array.isArray(checks) || !Array.isArray(referenceSurface) || !isRecord(platformMatrix)) return rejected;
	if (platformMatrix.schema !== MATRIX_SCHEMA || !Array.isArray(platformMatrix.platforms) || !Array.isArray(platformMatrix.rows) || !isRecord(platformMatrix.cells) || typeof platformMatrix.evidenceAccepted !== "boolean") return rejected;
	if (platformMatrix.platforms.length !== PLATFORM_ORDER.length || platformMatrix.platforms.some((platform, index) => platform !== PLATFORM_ORDER[index])) return rejected;
	if (platformMatrix.rows.length !== MATRIX_ROWS.length || platformMatrix.rows.some((row, index) => row !== MATRIX_ROWS[index])) return rejected;
	if (!sameKeys(platformMatrix.cells, PLATFORM_ORDER)) return rejected;
	let checksAccepted = true;
	let referencesAccepted = true;
	let cellsAccepted = true;
	const seenChecks = new Set();
	for (const check of checks) {
		if (!isRecord(check) || typeof check.id !== "string" || seenChecks.has(check.id) || !CHECK_STATUSES.has(check.status)) return rejected;
		if (!BASELINE_CHECK_IDS.includes(check.id)) {
			if (!DIAGNOSTIC_CHECK_IDS.has(check.id) || check.status === "pass") return rejected;
		}
		seenChecks.add(check.id);
		if (check.status !== "pass") checksAccepted = false;
	}
	if (BASELINE_CHECK_IDS.some((id) => !seenChecks.has(id))) return rejected;
	const seenReferences = new Set();
	for (const row of referenceSurface) {
		if (!isRecord(row) || typeof row.reference !== "string" || seenReferences.has(row.reference) || !REFERENCE_STATUSES.has(row.status)) return rejected;
		if (!REFERENCE_KINDS.has(row.reference) || REFERENCE_KINDS.get(row.reference) !== row.kind) return rejected;
		seenReferences.add(row.reference);
		if (row.status !== "pass") referencesAccepted = false;
	}
	if (seenReferences.size !== REFERENCE_KINDS.size) return rejected;
	for (const platform of PLATFORM_ORDER) {
		const platformCells = platformMatrix.cells[platform];
		if (!isRecord(platformCells) || !sameKeys(platformCells, MATRIX_ROWS)) return rejected;
		for (const row of MATRIX_ROWS) {
			const cell = platformCells[row];
			if (!isRecord(cell) || !MATRIX_CELL_STATES.has(cell.state)) return rejected;
			if (cell.state !== "supported and tested") cellsAccepted = false;
		}
	}
	const accepted = platformMatrix.evidenceAccepted === true && checksAccepted && referencesAccepted && cellsAccepted;
	return conclusionsFor(accepted, true);
}

export async function auditMigration(options = {}) {
	const root = resolve(options.root ?? PROJECT_ROOT);
	const checks = [];
	checks.push(...(await auditIsolation(root)));
	const redteam = redteamAudit(root);
	checks.push(
		redteam.ok
			? pass("manifests.redteam", "manifests", `redteam catalog has ${redteam.tools} unique implemented tools and 0 pending; ${redteam.skills} bundled skills match pinned bytes and hashes; ${redteam.notices.length} purge/redteam license/notice files are present${redteam.upstreamSkillsCompared ? `; ${redteam.upstreamSkillsCompared} compared byte-for-byte with the pinned upstream` : ""}`, redteam)
			: blocked("manifests.redteam", "manifests", redteam.failures.join("; "), redteam),
	);
	const blender = blenderAudit(root);
	checks.push(
		blender.ok
			? pass("manifests.blender", "manifests", `${blender.counts.components} components, ${blender.counts.files} pinned files, ${blender.counts.families} families and ${blender.counts.ops} operations match the reviewed inventory, declared sizes where present and SHA-256`, blender)
			: blocked("manifests.blender", "manifests", blender.failures.join("; "), blender),
	);
	checks.push(
		!blender.ok
			? blocked("parity.blender-coverage", "parity", "reviewed coverage/fixture integrity or pinned digests failed; coverage claims cannot be promoted", { failures: blender.failures })
			: blender.counts.pending === 0
				? pass("parity.blender-coverage", "parity", `all ${blender.counts.ops} Blender operations are delivered with fixture references matching the pinned reviewed manifests`)
				: blocked("parity.blender-coverage", "parity", `${blender.counts.pending} of ${blender.counts.ops} Blender operations remain pending (${blender.counts.delivered} delivered); owners: ${Object.entries(blender.pendingOwners).map(([ticket, count]) => `${ticket}:${count}`).join(", ")}`, {
					delivered: blender.counts.delivered,
					pending: blender.counts.pending,
					pendingOpNames: blender.pendingOpNames,
					pendingOwners: blender.pendingOwners,
				}),
	);
	checks.push(...(await auditSecurity(root)));
	const reference = auditReference(root, options.referenceRoot);
	checks.push(reference.inventoryCheck);
	const platformMatrix = buildPlatformMatrix(options.runtimeEvidence, { root });
	const gaps = checks.filter((check) => check.status !== "pass");
	const conclusions = deriveAuditConclusions({ checks, referenceSurface: reference.rows, platformMatrix });
	const unverifiedReferences = reference.rows.filter((row) => row.status === "unverified");
	const unverifiedCells = [];
	for (const platform of PLATFORM_ORDER) {
		for (const row of MATRIX_ROWS) {
			const cell = platformMatrix.cells[platform][row];
			if (cell.state !== "supported and tested") unverifiedCells.push({ platform, row, state: cell.state });
		}
	}
	return {
		schema: AUDIT_SCHEMA,
		complete: conclusions.fullMigrationAcceptance === "accepted",
		conclusions,
		summary: {
			passed: checks.length - gaps.length,
			blocked: checks.filter((check) => check.status === "blocked").length,
			unverified: checks.filter((check) => check.status === "unverified").length,
			total: checks.length,
			unverifiedMatrixCells: unverifiedCells.length,
			verifiedMatrixCells: PLATFORM_ORDER.length * MATRIX_ROWS.length - unverifiedCells.length,
			totalMatrixCells: PLATFORM_ORDER.length * MATRIX_ROWS.length,
			unverifiedReferenceEntries: unverifiedReferences.length,
		},
		checks,
		gaps,
		referenceSurface: reference.rows,
		referenceCommit: reference.referenceCommit,
		reviewedReferenceCommit: reference.reviewedReferenceCommit,
		platformMatrix,
	};
}

function renderReport(report) {
	const lines = [];
	lines.push(`audit delivery: ${report.conclusions.auditDelivery === "delivered" ? "DELIVERED" : "NOT DELIVERED"}`);
	lines.push(`full migration acceptance: ${report.conclusions.fullMigrationAcceptance === "accepted" ? "ACCEPTED" : "NOT ACCEPTED"}`);
	lines.push(`${report.summary.passed}/${report.summary.total} checks passed; ${report.summary.blocked} blocked; ${report.summary.unverifiedReferenceEntries} unverified reference entries; ${report.summary.verifiedMatrixCells}/${report.summary.totalMatrixCells} matrix cells verified`);
	for (const check of report.checks) lines.push(`[${check.status.toUpperCase().padEnd(10)}] ${check.id}: ${check.detail}`);
	lines.push("Platform matrix:");
	for (const platform of report.platformMatrix.platforms) {
		const states = report.platformMatrix.rows.map((row) => `${row}=${report.platformMatrix.cells[platform][row].state}`);
		lines.push(`  ${platform}: ${states.join("; ")}`);
	}
	if (report.platformMatrix.evidenceRejection) lines.push(`Runtime evidence rejected: ${report.platformMatrix.evidenceRejection}`);
	lines.push("Reference surface:");
	for (const row of report.referenceSurface) lines.push(`  ${row.reference}: ${row.kind} -> ${row.target ?? row.targets.join(", ")} [${row.status}]`);
	return `${lines.join("\n")}\n`;
}

function parseArguments(argv) {
	const options = { root: PROJECT_ROOT, referenceRoot: null, json: false, help: false, gate: "full-acceptance", runtimeEvidence: undefined };
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--help" || argument === "-h") options.help = true;
		else if (argument === "--json") options.json = true;
		else if (argument === "--gate") {
			index += 1;
			if (index >= argv.length || argv[index].startsWith("-")) throw new Error(`${argument} requires a value`);
			if (argv[index] !== "full-acceptance" && argv[index] !== "audit-delivery") throw new Error(`unknown gate: ${argv[index]}`);
			options.gate = argv[index];
		}
		else if (argument === "--root" || argument === "--reference" || argument === "--runtime-evidence") {
			index += 1;
			if (index >= argv.length || argv[index].startsWith("-")) throw new Error(`${argument} requires a value`);
			if (argument === "--root") options.root = resolve(argv[index]);
			if (argument === "--reference") options.referenceRoot = resolve(argv[index]);
			if (argument === "--runtime-evidence") options.runtimeEvidence = parseJson(resolve(argv[index]));
		} else {
			throw new Error(`unknown argument: ${argument}`);
		}
	}
	return options;
}

const HELP = [
	"Read-only migration audit. By default --gate full-acceptance exits 0 only when the delivered report accepts full migration.",
	"--gate audit-delivery exits 0 only when the complete audit is delivered; gaps, unverified references, rejected evidence and unverified cells do not count as acceptance.",
	"",
	"Usage: node scripts/migration-audit.mjs [--gate full-acceptance|audit-delivery] [--json] [--root DIR] [--reference DIR] [--runtime-evidence FILE]",
	"",
	"  --gate MODE             exit threshold: full-acceptance (default, strict) or audit-delivery (complete delivered report only)",
	"  --json                  print the full JSON report",
	"  --root DIR              repository to inspect (default: this checkout)",
	"  --reference DIR         read-only reference checkout (default: ../dsh-agent)",
	"  --runtime-evidence FILE validated pi-agent.runtime-evidence.v1 observations to merge",
	"  -h, --help              show this help",
	"",
	"The audit writes only a disposable fixture under tmp/ for launcher dry runs, then moves it to the OS trash.",
	"",
].join("\n");

function cliErrorLine(error) {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return message.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "audit failed";
}

async function main(argv) {
	try {
		const options = parseArguments(argv);
		if (options.help) {
			process.stdout.write(HELP);
			return 0;
		}
		const report = await auditMigration(options);
		const output = options.json ? `${JSON.stringify(report, null, 2)}\n` : renderReport(report);
		const exitCode = options.gate === "audit-delivery" ? (report.conclusions.auditDelivery === "delivered" ? 0 : 1) : (report.conclusions.fullMigrationAcceptance === "accepted" ? 0 : 1);
		process.stdout.write(output);
		return exitCode;
	} catch (error) {
		process.stderr.write(`migration-audit: ${cliErrorLine(error)}\n`);
		return 2;
	}
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
	process.exitCode = await main(process.argv.slice(2));
}
