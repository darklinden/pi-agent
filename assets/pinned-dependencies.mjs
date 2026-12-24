#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));

const HELP = [
	"Usage: pinned-dependencies.mjs install|check [options]",
	"",
	"Install the production dependency closure of the pinned pi extensions",
	"from the reviewed baseline. Artifacts are integrity-checked, unpacked",
	"without lifecycle scripts, and swapped into package-local node_modules.",
	"",
	"Options:",
	"  --root <dir>        repository root to operate on",
	"  --baseline <file>   reviewed baseline JSON",
	"  --cache-dir <dir>   verified tarball cache (default: <root>/tmp/pinned-dependencies-cache)",
	"  --offline           never access the network; require cached tarballs",
	"  -n, --check         inspect readiness without changing files",
	"  --json              emit a machine-readable report",
	"  -h, --help          show this help",
	"",
	"Exit codes: 0 installed/ready, 1 failed/not ready, 2 usage error.",
	"",
].join("\n");

export class PinnedDependencyError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "PinnedDependencyError";
		this.code = code;
	}
}

function fail(code, message) {
	throw new PinnedDependencyError(code, message);
}

function readJson(path, label) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		fail("invalid_json", `${label} is not readable JSON: ${error.message}`);
	}
}

function assertRelativePath(value, label) {
	if (typeof value !== "string" || value.length === 0) fail("invalid_baseline", `${label} must be a relative path`);
	if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || value.includes("\\")) {
		fail("invalid_baseline", `${label} must use a safe repository-relative path`);
	}
	const parts = value.split("/");
	if (parts.some((part) => part === ".." || part === "")) fail("invalid_baseline", `${label} contains an unsafe path segment`);
	return value;
}

function resolveInside(root, value, label) {
	assertRelativePath(value, label);
	const absolute = resolve(root, value);
	const prefix = resolve(root) + sep;
	if (absolute !== resolve(root) && !absolute.startsWith(prefix)) fail("invalid_baseline", `${label} escapes root`);
	return absolute;
}

function isInside(parent, child) {
	const offset = relative(resolve(parent), resolve(child));
	return offset.length > 0 && !offset.startsWith("..") && !isAbsolute(offset);
}

function parseVersion(value) {
	const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(value));
	if (!match) return null;
	return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareVersions(left, right) {
	for (let index = 0; index < 3; index += 1) {
		if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
	}
	return 0;
}

function satisfies(version, range, label) {
	const actual = parseVersion(version);
	if (!actual) fail("invalid_engine", `${label} has an invalid Node version: ${version}`);
	if (typeof range !== "string" || range.trim().length === 0) {
		fail("missing_engine", `${label} has no Node engine range`);
	}
	let validRange = true;
	for (const alternative of range.split("||")) {
		let matches = true;
		for (const comparator of alternative.trim().split(/\s+/)) {
			const match = /^(>=|<=|>|<|=)?v?(\d+(?:\.\d+){0,2})$/.exec(comparator);
			if (!match) {
				validRange = false;
				break;
			}
			const difference = compareVersions(actual, parseVersion(match[2]));
			const operator = match[1] ?? "=";
			if (operator === ">=" && !(difference >= 0)) matches = false;
			if (operator === ">" && !(difference > 0)) matches = false;
			if (operator === "<=" && !(difference <= 0)) matches = false;
			if (operator === "<" && !(difference < 0)) matches = false;
			if (operator === "=" && difference !== 0) matches = false;
		}
		if (validRange && matches) return true;
	}
	if (!validRange) fail("invalid_engine", `${label} has an unsupported engine range: ${range}`);
	return false;
}

function sha256File(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function integrityDigest(integrity, label) {
	if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) {
		fail("invalid_baseline", `${label} must have a sha512 integrity`);
	}
	const digest = Buffer.from(integrity.slice("sha512-".length), "base64");
	if (digest.length !== 64) fail("invalid_baseline", `${label} has an invalid sha512 integrity`);
	return digest;
}

function verifyIntegrity(content, integrity, label) {
	const expected = integrityDigest(integrity, label);
	const actual = createHash("sha512").update(content).digest();
	if (!actual.equals(expected)) fail("integrity_mismatch", `${label} failed sha512 integrity verification`);
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function verifyNpmLock(lockText, artifacts) {
	let lock;
	try {
		lock = JSON.parse(lockText);
	} catch (error) {
		fail("invalid_lock", `npm lockfile is not valid JSON: ${error.message}`);
	}
	if (lock.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== "object") {
		fail("invalid_lock", "npm lockfile must use lockfileVersion 3 with a packages table");
	}
	for (const artifact of artifacts) {
		const suffix = `node_modules/${artifact.name}`;
		const found = Object.entries(lock.packages).some(([key, entry]) => {
			if (!entry || typeof entry !== "object") return false;
			if (key !== suffix && !key.endsWith(`/${suffix}`)) return false;
			return (
				entry.version === artifact.version &&
				entry.integrity === artifact.integrity &&
				entry.resolved === artifact.resolved
			);
		});
		if (!found) {
			fail("lock_mismatch", `${artifact.name}@${artifact.version} does not match the reviewed npm lock entry`);
		}
	}
}

function verifyPnpmLock(lockText, artifacts) {
	if (!/^lockfileVersion: ['"]9\.0['"]\s*$/m.test(lockText)) {
		fail("invalid_lock", "pnpm lockfile must use lockfileVersion 9.0");
	}
	for (const artifact of artifacts) {
		const pattern = new RegExp(
			`^  ['"]?${escapeRegExp(artifact.name)}@${escapeRegExp(artifact.version)}['"]?:\\n    resolution: \\{integrity: ${escapeRegExp(artifact.integrity)}\\}`,
			"m",
		);
		if (!pattern.test(lockText)) {
			fail("lock_mismatch", `${artifact.name}@${artifact.version} does not match the reviewed pnpm lock entry`);
		}
	}
}

export function loadPinnedBaseline(root, baselinePath = join(root, "assets/third-party-baseline.json")) {
	const baseline = readJson(baselinePath, "pinned dependency baseline");
	if (baseline.schemaVersion !== 1 || !Array.isArray(baseline.sources) || !Array.isArray(baseline.installs)) {
		fail("invalid_baseline", "pinned dependency baseline has an unsupported schema");
	}
	return baseline;
}

export function verifyPinnedSources(root, baseline) {
	return baseline.sources.map((source) => {
		assertRelativePath(source.path, `source ${source.path}`);
		const absolute = resolveInside(root, source.path, `source ${source.path}`);
		const result = spawnSync("git", ["-C", absolute, "rev-parse", "HEAD"], { encoding: "utf8" });
		const current = result.status === 0 ? result.stdout.trim() : null;
		const status = result.status === 0
			? spawnSync("git", ["-C", absolute, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" })
			: null;
		const worktreeClean = status?.status === 0 && status.stdout.trim().length === 0;
		const topLevel = spawnSync("git", ["-C", resolve(root), "rev-parse", "--show-toplevel"], { encoding: "utf8" });
		const isRootRepository = topLevel.status === 0 && resolve(topLevel.stdout.trim()) === resolve(root);
		let gitlink = { checked: false, ok: true, current: null };
		if (isRootRepository) {
			const parent = spawnSync("git", ["-C", resolve(root), "ls-files", "--stage", "--", source.path], { encoding: "utf8" });
			const line = parent.status === 0 ? parent.stdout.trim().split(/\r?\n/)[0] : "";
			const [mode, recorded, stage] = line ? line.split(/\s+/) : [];
			gitlink = {
				checked: true,
				ok: mode === "160000" && stage === "0" && recorded === source.commit,
				current: recorded ?? null,
			};
		}
		let lockfileOk = true;
		let lockfileCurrent = null;
		if (source.lockfile) {
			const lockfilePath = resolveInside(root, source.lockfile.path, `source ${source.path} lockfile`);
			lockfileCurrent = existsSync(lockfilePath) ? sha256File(lockfilePath) : null;
			lockfileOk = lockfileCurrent === source.lockfile.sha256;
		}
		const commitOk = current === source.commit;
		const issue = !commitOk
			? (result.status === 0 ? "commit_drift" : "not_a_git_checkout")
			: !worktreeClean
				? "worktree_drift"
				: !gitlink.ok
					? (gitlink.current === null ? "gitlink_missing" : "gitlink_drift")
					: lockfileOk ? null : "lockfile_drift";
		return {
			path: source.path,
			expected: source.commit,
			current,
			ok: issue === null,
			issue,
			worktreeClean,
			gitlink,
			...(source.lockfile ? { lockfile: { path: source.lockfile.path, expected: source.lockfile.sha256, current: lockfileCurrent, ok: lockfileOk } } : {}),
		};
	});
}

function verifyReview(root, baseline) {
	if (typeof baseline.review !== "string" || typeof baseline.reviewedAt !== "string") {
		return { path: baseline.review ?? null, ok: false, issue: "review_unpinned", sha256: null };
	}
	let reviewPath;
	try {
		reviewPath = resolveInside(root, baseline.review, "review record");
	} catch (error) {
		return { path: baseline.review, ok: false, issue: "invalid_review_path", sha256: null, message: error.message };
	}
	if (!existsSync(reviewPath)) return { path: baseline.review, ok: false, issue: "review_missing", sha256: null };
	const bytes = readFileSync(reviewPath);
	const digest = createHash("sha256").update(bytes).digest("hex");
	if (!/^[a-f0-9]{64}$/.test(baseline.reviewSha256 ?? "")) {
		return { path: baseline.review, ok: false, issue: "review_unpinned", sha256: digest };
	}
	if (digest !== baseline.reviewSha256) {
		return { path: baseline.review, ok: false, issue: "review_stale", sha256: digest, expected: baseline.reviewSha256 };
	}
	if (!bytes.toString("utf8").includes(baseline.reviewedAt)) {
		return { path: baseline.review, ok: false, issue: "review_date_mismatch", sha256: digest };
	}
	return { path: baseline.review, ok: true, issue: null, sha256: digest, reviewedAt: baseline.reviewedAt };
}

function prepareInstall(root, install, runtime) {
	if (!install || typeof install !== "object" || typeof install.id !== "string") {
		fail("invalid_baseline", "install entry is missing an id");
	}
	const label = `install ${install.id}`;
	if (!install.package || typeof install.package !== "object") fail("invalid_baseline", `${label} is missing its package`);
	const manifestPath = resolveInside(root, install.package.manifest, `${label} package manifest`);
	const manifest = readJson(manifestPath, `${label} package manifest`);
	if (manifest.name !== install.package.name || manifest.version !== install.package.version) {
		fail("manifest_mismatch", `${label} manifest is ${manifest.name}@${manifest.version}, expected ${install.package.name}@${install.package.version}`);
	}
	const engineRange = install.engine?.node;
	if (typeof engineRange !== "string" || engineRange.length === 0) {
		fail("missing_engine", `${label} has no approved Node engine range`);
	}
	if (!satisfies(runtime.nodeVersion, engineRange, `${label} runtime`)) {
		fail("unsupported_engine", `${label} requires Node ${engineRange}, current is ${runtime.nodeVersion}`);
	}
	if (!Array.isArray(install.roots) || install.roots.length === 0 || !Array.isArray(install.artifacts)) {
		fail("invalid_baseline", `${label} must declare roots and artifacts`);
	}
	const roots = install.roots.map((rootPath) => {
		const absolute = resolveInside(root, rootPath, `${label} managed root`);
		return { relative: rootPath, absolute };
	});
	if (install.supportedPlatforms && !install.supportedPlatforms.includes(runtime.platform)) {
		fail("missing_engine", `${label} has no runtime engine for platform ${runtime.platform}`);
	}
	const registry = [];
	const links = [];
	const skipped = [];
	for (const artifact of install.artifacts) {
		const artifactLabel = `${install.id}: ${artifact.name}@${artifact.version}`;
		if (artifact.source) {
			const sourcePath = resolveInside(root, artifact.source, `${artifactLabel} source`);
			const sourceManifest = readJson(join(sourcePath, "package.json"), `${artifactLabel} source manifest`);
			if (sourceManifest.name !== artifact.name || sourceManifest.version !== artifact.version) {
				fail("manifest_mismatch", `${artifactLabel} workspace source does not match the reviewed version`);
			}
			const linkAbsolute = resolveInside(root, artifact.link, `${artifactLabel} link`);
			const owner = roots.find((candidate) => isInside(candidate.absolute, linkAbsolute));
			if (!owner) fail("invalid_baseline", `${artifactLabel} link must be inside a managed root`);
			links.push({
				name: artifact.name,
				version: artifact.version,
				source: sourcePath,
				link: linkAbsolute,
				linkRelative: artifact.link,
				owner: owner.relative,
			});
			continue;
		}
		if (typeof artifact.integrity !== "string") {
			fail("invalid_baseline", `${artifactLabel} is neither a workspace link nor a registry artifact`);
		}
		integrityDigest(artifact.integrity, artifactLabel);
		if (artifact.os && artifact.os !== runtime.platform) {
			skipped.push(`${artifact.name}@${artifact.version}`);
			continue;
		}
		if (artifact.cpu && artifact.cpu !== runtime.arch) {
			skipped.push(`${artifact.name}@${artifact.version}`);
			continue;
		}
		if (artifact.os && artifact.cpu) {
			const group = install.platformGroup ?? [];
			if (!group.includes(artifact.name)) fail("invalid_baseline", `${artifactLabel} platform artifact is not in platformGroup`);
		}
		let parsed;
		try {
			parsed = new URL(artifact.resolved);
		} catch {
			fail("invalid_baseline", `${artifactLabel} has an invalid resolved URL`);
		}
		if (parsed.protocol !== "https:") fail("invalid_baseline", `${artifactLabel} must resolve to HTTPS`);
		if (typeof artifact.engines?.node !== "string" || artifact.engines.node.length === 0) {
			fail("missing_engine", `${artifactLabel} has no reviewed Node engine declaration`);
		}
		if (!/^[a-f0-9]{64}$/.test(artifact.installedTreeSha256 ?? "")) {
			fail("invalid_baseline", `${artifactLabel} has no reviewed installed-tree digest`);
		}
		if (artifact.licenseFile) {
			assertRelativePath(artifact.licenseFile.path, `${artifactLabel} license file`);
			if (!/^[a-f0-9]{64}$/.test(artifact.licenseFile.sha256 ?? "") || typeof artifact.licenseFile.spdx !== "string") {
				fail("invalid_baseline", `${artifactLabel} has invalid reviewed license-file metadata`);
			}
		}
		if (!satisfies(runtime.nodeVersion, artifact.engines.node, `${artifactLabel} runtime`)) {
			fail("unsupported_engine", `${artifactLabel} requires Node ${artifact.engines.node}, current is ${runtime.nodeVersion}`);
		}
		const destination = resolveInside(root, artifact.destination, `${artifactLabel} destination`);
		const owner = roots.find((candidate) => isInside(candidate.absolute, destination));
		if (!owner) fail("invalid_baseline", `${artifactLabel} destination must be inside a managed root`);
		registry.push({
			...artifact,
			destination,
			destinationRelative: artifact.destination,
			owner: owner.relative,
			rootEntry: relative(owner.absolute, destination).split(sep).join("/"),
		});
	}
	if (install.platformGroup?.length) {
		const supported = install.artifacts.some(
			(candidate) =>
				install.platformGroup.includes(candidate.name) &&
				candidate.os === runtime.platform &&
				candidate.cpu === runtime.arch,
		);
		if (!supported) {
			fail("missing_engine", `${label} has no native engine artifact for ${runtime.platform}-${runtime.arch}`);
		}
	}
	const destinations = new Set();
	for (const entry of [...registry.map((artifact) => artifact.destination), ...links.map((link) => link.link)]) {
		if (destinations.has(entry)) fail("invalid_baseline", `${label} declares duplicate destination ${entry}`);
		destinations.add(entry);
	}
	const lockPath = resolveInside(root, install.lockfile.path, `${label} lockfile`);
	const lockBytes = readFileSync(lockPath);
	const actualLockHash = createHash("sha256").update(lockBytes).digest("hex");
	if (actualLockHash !== install.lockfile.sha256) {
		fail("lock_drift", `${label} lockfile sha256 is ${actualLockHash}, reviewed baseline is ${install.lockfile.sha256}`);
	}
	const lockText = lockBytes.toString("utf8");
	if (install.lockfile.format === "npm-lockfile-v3") verifyNpmLock(lockText, registry);
	else if (install.lockfile.format === "pnpm-lockfile-v9") verifyPnpmLock(lockText, registry);
	else fail("invalid_baseline", `${label} has unsupported lockfile format ${install.lockfile.format}`);
	return {
		id: install.id,
		label,
		roots,
		registry,
		links,
		skipped,
	};
}

function installContexts(root, baseline, options) {
	const runtime = {
		nodeVersion: options.nodeVersion ?? process.versions.node,
		platform: options.platform ?? process.platform,
		arch: options.arch ?? process.arch,
	};
	return baseline.installs.map((install) => prepareInstall(root, install, runtime));
}

function inspectArtifact(artifact) {
	const manifestPath = join(artifact.destination, "package.json");
	if (!existsSync(manifestPath)) return { ok: false, present: false, issue: `missing ${artifact.name}@${artifact.version}` };
	try {
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		if (manifest.name !== artifact.name || manifest.version !== artifact.version) {
			return { ok: false, present: true, issue: `installed ${manifest.name}@${manifest.version}, expected ${artifact.name}@${artifact.version}` };
		}
		if (manifest.engines?.node !== artifact.engines.node) {
			return { ok: false, present: true, issue: `installed ${artifact.name} engine metadata differs from baseline` };
		}
		if (artifact.licenseFile) {
			const licensePath = join(artifact.destination, artifact.licenseFile.path);
			if (!existsSync(licensePath) || sha256File(licensePath) !== artifact.licenseFile.sha256) {
				return { ok: false, present: true, issue: `installed ${artifact.name} license text differs from baseline` };
			}
		}
		if (installedTreeDigest(artifact.destination) !== artifact.installedTreeSha256) {
			return { ok: false, present: true, issue: `installed ${artifact.name} tree digest differs from baseline` };
		}
		return { ok: true, present: true };
	} catch (error) {
		return { ok: false, present: true, issue: `unreadable ${artifact.name} manifest: ${error.message}` };
	}
}

function inspectContext(context) {
	const issues = [];
	let present = 0;
	const expected = context.registry.length + context.links.length;
	for (const artifact of context.registry) {
		const result = inspectArtifact(artifact);
		if (!result.ok) issues.push(result.issue);
		if (result.present) present += 1;
	}
	for (const link of context.links) {
		let target = null;
		try {
			if (lstatSync(link.link).isSymbolicLink()) target = readlinkSync(link.link);
		} catch {
			target = null;
		}
		const expectedTarget = relative(dirname(link.link), link.source).split(sep).join("/");
		if (target !== expectedTarget) {
			issues.push(`missing or drifted workspace link for ${link.name}@${link.version}`);
		} else {
			present += 1;
		}
	}
	const state = issues.length === 0 ? "ready" : present === 0 && expected > 0 ? "missing" : "drifted";
	return { id: context.id, state, ok: issues.length === 0, issues, present, expected };
}

export async function inspectPinnedDependencies(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const baseline = loadPinnedBaseline(root, options.baselinePath);
	const contexts = installContexts(root, baseline, options);
	const installs = contexts.map(inspectContext);
	const sources = verifyPinnedSources(root, baseline);
	const reviewStatus = verifyReview(root, baseline);
	return {
		ok: installs.every((install) => install.ok) && sources.every((source) => source.ok) && reviewStatus.ok,
		reviewedAt: baseline.reviewedAt,
		review: baseline.review,
		reviewStatus,
		installs,
		sources,
	};
}

function cachePath(cacheDir, integrity) {
	return join(cacheDir, `${integrityDigest(integrity, "cache key").toString("hex")}.tgz`);
}

async function obtainArchive(artifact, options) {
	const label = `${artifact.name}@${artifact.version}`;
	const target = cachePath(options.cacheDir, artifact.integrity);
	if (existsSync(target)) {
		const cached = readFileSync(target);
		if (options.offline) verifyIntegrity(cached, artifact.integrity, `${label} cached artifact`);
		else {
			try {
				verifyIntegrity(cached, artifact.integrity, label);
				return cached;
			} catch {}
		}
		if (options.offline) return cached;
	}
	if (options.offline) fail("missing_cache", `${label} is not present in the offline cache at ${target}`);
	let response;
	try {
		response = await fetch(artifact.resolved, {
			redirect: "follow",
			signal: AbortSignal.timeout(60000),
			headers: { "user-agent": "pi-agent-pinned-dependencies/1" },
		});
	} catch (error) {
		fail("download_failed", `${label} download failed: ${error.message}`);
	}
	if (!response.ok) fail("download_failed", `${label} download returned HTTP ${response.status}`);
	const content = Buffer.from(await response.arrayBuffer());
	verifyIntegrity(content, artifact.integrity, `${label} downloaded artifact`);
	mkdirSync(options.cacheDir, { recursive: true });
	const temporary = join(options.cacheDir, `.${randomBytes(8).toString("hex")}.partial`);
	writeFileSync(temporary, content);
	renameSync(temporary, target);
	return content;
}

function runTar(args, label) {
	const result = spawnSync("tar", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
	if (result.error) fail("tar_unavailable", `cannot run tar for ${label}: ${result.error.message}`);
	if (result.status !== 0) fail("archive_invalid", `cannot inspect or extract ${label}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout;
}

function safeArchive(archivePath, label) {
	const names = runTar(["-tzf", archivePath], label).split(/\r?\n/).filter(Boolean);
	if (names.length === 0) fail("archive_invalid", `${label} archive is empty`);
	const verbose = runTar(["-tvzf", archivePath], label).split(/\r?\n/).filter(Boolean);
	if (verbose.some((line) => line[0] !== "-" && line[0] !== "d")) {
		fail("archive_invalid", `${label} archive contains links or special files`);
	}
	for (const rawName of names) {
		const name = rawName.startsWith("./") ? rawName.slice(2) : rawName;
		if (name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) {
			fail("archive_invalid", `${label} archive contains an absolute or ambiguous path`);
		}
		const parts = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
		if (parts[0] !== "package" || parts.some((part) => part === ".." || part === "" || part === ".")) {
			fail("archive_invalid", `${label} archive entry is outside package/: ${rawName}`);
		}
	}
}

function verifyExtractedPackage(artifact, destination) {
	const label = `${artifact.name}@${artifact.version}`;
	const manifestPath = join(destination, "package.json");
	if (!existsSync(manifestPath)) fail("archive_invalid", `${label} archive has no package.json`);
	const manifest = readJson(manifestPath, `${label} extracted manifest`);
	if (manifest.name !== artifact.name || manifest.version !== artifact.version) {
		fail("manifest_mismatch", `${label} archive contains ${manifest.name}@${manifest.version}`);
	}
	if (manifest.license !== artifact.license) {
		fail("manifest_mismatch", `${label} archive license is ${manifest.license}, reviewed baseline is ${artifact.license}`);
	}
	if (artifact.licenseFile) {
		const licensePath = join(destination, artifact.licenseFile.path);
		if (!existsSync(licensePath)) fail("missing_license", `${label} archive has no reviewed license file`);
		if (sha256File(licensePath) !== artifact.licenseFile.sha256) {
			fail("license_mismatch", `${label} archive license text differs from the reviewed license file`);
		}
	}
	if (!manifest.engines?.node) fail("missing_engine", `${label} archive has no Node engine declaration`);
	if (manifest.engines.node !== artifact.engines.node) {
		fail("engine_mismatch", `${label} archive engine ${manifest.engines.node} differs from reviewed ${artifact.engines.node}`);
	}
	if (artifact.os && !(Array.isArray(manifest.os) && manifest.os.includes(artifact.os))) {
		fail("manifest_mismatch", `${label} archive os metadata differs from baseline`);
	}
	if (artifact.cpu && !(Array.isArray(manifest.cpu) && manifest.cpu.includes(artifact.cpu))) {
		fail("manifest_mismatch", `${label} archive cpu metadata differs from baseline`);
	}
	if (installedTreeDigest(destination) !== artifact.installedTreeSha256) {
		fail("installed_tree_mismatch", `${label} extracted tree digest differs from the reviewed baseline`);
	}
}

export function installedTreeDigest(destination) {
	const rootStat = lstatSync(destination);
	if (!rootStat.isDirectory()) fail("unexpected_installed_entry", `${destination} is not a regular directory`);
	const digest = createHash("sha256");
	const visit = (directory, prefix) => {
		for (const name of readdirSync(directory).sort()) {
			const fullPath = join(directory, name);
			const relativePath = prefix ? `${prefix}/${name}` : name;
			const stat = lstatSync(fullPath);
			if (stat.isDirectory()) {
				digest.update(`d\0${relativePath}\0`);
				visit(fullPath, relativePath);
				continue;
			}
			if (!stat.isFile()) fail("unexpected_installed_entry", `${relativePath} is not a regular file or directory`);
			const content = readFileSync(fullPath);
			digest.update(`f\0${relativePath}\0${stat.mode & 0o111 ? "x" : "-"}\0${content.length}\0`);
			digest.update(content);
		}
	};
	visit(destination, "");
	return digest.digest("hex");
}

function stageArtifact(archive, artifact, stageRoot, stageWork, index) {
	const destination = join(stageRoot, artifact.rootEntry);
	mkdirSync(destination, { recursive: true });
	const archivePath = join(stageWork, `artifact-${index}.tgz`);
	writeFileSync(archivePath, archive);
	safeArchive(archivePath, `${artifact.name}@${artifact.version}`);
	runTar(["-xzf", archivePath, "-C", destination, "--strip-components=1"], `${artifact.name}@${artifact.version}`);
	verifyExtractedPackage(artifact, destination);
}

function rollbackSwaps(applied, retiredDir) {
	const failures = [];
	for (const swap of applied.reverse()) {
		const rollbackPath = join(retiredDir, `new-${swap.index}`);
		try {
			if (existsSync(swap.finalRoot)) renameSync(swap.finalRoot, rollbackPath);
		} catch (error) {
			failures.push(`could not move new ${swap.finalRoot} to ${rollbackPath}: ${error.message}`);
			continue;
		}
		if (!swap.retired) continue;
		try {
			renameSync(swap.retired, swap.finalRoot);
		} catch (error) {
			failures.push(`could not restore ${swap.finalRoot} from ${swap.retired}: ${error.message}`);
		}
	}
	return failures;
}

function swapRoots(root, swaps) {
	const retiredDir = join(root, "tmp", "pinned-dependencies-retired", `${Date.now()}-${process.pid}-${randomBytes(4).toString("hex")}`);
	mkdirSync(retiredDir, { recursive: true });
	const applied = [];
	for (const swap of swaps) {
		let retired = null;
		try {
			mkdirSync(dirname(swap.finalRoot), { recursive: true });
			if (existsSync(swap.finalRoot)) {
				mkdirSync(retiredDir, { recursive: true });
				retired = join(retiredDir, `old-${swap.index}`);
				renameSync(swap.finalRoot, retired);
			}
			renameSync(swap.stageRoot, swap.finalRoot);
		} catch (error) {
			const failures = [];
			if (retired && !existsSync(swap.finalRoot)) {
				try {
					renameSync(retired, swap.finalRoot);
				} catch (restoreError) {
					failures.push(`could not restore ${swap.finalRoot} from ${retired}: ${restoreError.message}`);
				}
			}
			failures.push(...rollbackSwaps(applied, retiredDir));
			if (failures.length > 0) {
				fail("rollback_failed", `installation failed (${error.message}) and rollback was incomplete: ${failures.join("; ")}`);
			}
			throw error;
		}
		applied.push({ ...swap, retired });
	}
}

export async function installPinnedDependencies(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const baseline = loadPinnedBaseline(root, options.baselinePath);
	const reviewStatus = verifyReview(root, baseline);
	if (!reviewStatus.ok) fail("review_unverified", `security review is not current: ${reviewStatus.issue}`);
	const installOptions = {
		...options,
		offline: Boolean(options.offline),
		cacheDir: resolve(options.cacheDir ?? join(root, "tmp", "pinned-dependencies-cache")),
	};
	const contextOptions = {
		nodeVersion: options.nodeVersion ?? process.versions.node,
		platform: options.platform ?? process.platform,
		arch: options.arch ?? process.arch,
	};
	const contexts = installContexts(root, baseline, contextOptions);
	const sourceStates = verifyPinnedSources(root, baseline);
	const drifted = sourceStates.filter((source) => !source.ok);
	if (drifted.length > 0) {
		fail("source_drift", `reviewed source commit mismatch: ${drifted.map((source) => source.path).join(", ")}`);
	}
	const artifacts = contexts.flatMap((context) => context.registry);
	const archives = new Map();
	for (const artifact of artifacts) {
		archives.set(artifact, await obtainArchive(artifact, installOptions));
	}
	mkdirSync(join(root, "tmp"), { recursive: true });
	const stageBase = mkdtempSync(join(root, "tmp", "pinned-dependencies-stage-"));
	const stageWork = join(stageBase, "work");
	mkdirSync(stageWork);
	const swaps = [];
	let index = 0;
	let counter = 0;
	const reportInstalls = [];
	for (const context of contexts) {
		const stageByRoot = new Map();
		for (const managed of context.roots) {
			const stageRoot = join(stageBase, `root-${counter}`);
			counter += 1;
			mkdirSync(stageRoot);
			stageByRoot.set(managed.relative, stageRoot);
			swaps.push({ index: swaps.length, finalRoot: managed.absolute, stageRoot });
		}
		for (const artifact of context.registry) {
			stageArtifact(archives.get(artifact), artifact, stageByRoot.get(artifact.owner), stageWork, index);
			index += 1;
		}
		for (const link of context.links) {
			const stageRoot = stageByRoot.get(link.owner);
			const stagedLink = join(stageRoot, relative(resolve(root, link.owner), link.link));
			mkdirSync(dirname(stagedLink), { recursive: true });
			const target = relative(dirname(link.link), link.source).split(sep).join("/");
			symlinkSync(target, stagedLink, process.platform === "win32" ? "junction" : "dir");
		}
		reportInstalls.push({
			id: context.id,
			installed: context.registry.map((artifact) => `${artifact.name}@${artifact.version}`),
			linked: context.links.map((link) => `${link.name}@${link.version}`),
			skipped: context.skipped,
		});
	}
	swapRoots(root, swaps);
	return {
		ok: true,
		offline: installOptions.offline,
		cacheDir: installOptions.cacheDir,
		installs: reportInstalls,
	};
}

function parseArgs(argv) {
	const options = { action: "install", root: projectRoot, baselinePath: null, cacheDir: null, offline: false, check: false, json: false, help: false };
	let actionSeen = false;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		const value = () => {
			index += 1;
			if (index >= argv.length) throw new UsageError(`${arg} requires a value`);
			return argv[index];
		};
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "-n" || arg === "--check") options.check = true;
		else if (arg === "--offline") options.offline = true;
		else if (arg === "--json") options.json = true;
		else if (arg === "--root") options.root = resolve(value());
		else if (arg === "--baseline") options.baselinePath = resolve(value());
		else if (arg === "--cache-dir") options.cacheDir = resolve(value());
		else if (arg === "install" || arg === "check") {
			if (actionSeen) throw new UsageError(`unexpected argument: ${arg}`);
			actionSeen = true;
			options.action = arg;
		} else throw new UsageError(`unknown argument: ${arg}`);
	}
	return options;
}

export class UsageError extends Error {}

function printReport(result, json) {
	if (json) {
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		return;
	}
	if (result.reviewedAt) {
		if (result.reviewStatus) {
			process.stdout.write(`${result.reviewStatus.ok ? "ok" : "UNVERIFIED"} review ${result.reviewStatus.path}${result.reviewStatus.issue ? ` (${result.reviewStatus.issue})` : ""}\n`);
		}
		for (const source of result.sources) {
			process.stdout.write(`${source.ok ? "ok" : "DRIFT"} ${source.path} ${source.current ?? "unavailable"}\n`);
		}
		for (const install of result.installs) {
			process.stdout.write(`${install.state.padEnd(7)} ${install.id}\n`);
			for (const issue of install.issues) process.stdout.write(`  ${issue}\n`);
		}
		return;
	}
	for (const install of result.installs) {
		process.stdout.write(`installed ${install.id}: ${install.installed.join(", ") || "none"}`);
		if (install.linked.length > 0) process.stdout.write(`; linked ${install.linked.join(", ")}`);
		if (install.skipped.length > 0) process.stdout.write(`; platform-skipped ${install.skipped.join(", ")}`);
		process.stdout.write("\n");
	}
}

async function main(argv) {
	try {
		const options = parseArgs(argv);
		if (options.help) {
			process.stdout.write(HELP);
			return 0;
		}
		const shared = {
			root: options.root,
			baselinePath: options.baselinePath ?? undefined,
			cacheDir: options.cacheDir ?? undefined,
			offline: options.offline,
		};
		if (options.check || options.action === "check") {
			const result = await inspectPinnedDependencies(shared);
			printReport(result, options.json);
			return result.ok ? 0 : 1;
		}
		const result = await installPinnedDependencies(shared);
		const verification = await inspectPinnedDependencies(shared);
		printReport(result, options.json);
		return verification.ok ? 0 : 1;
	} catch (error) {
		if (error instanceof UsageError) {
			process.stderr.write(`pinned-dependencies: ${error.message}\n`);
			return 2;
		}
		const message = error instanceof Error ? error.message : String(error);
		if (argv.includes("--json")) process.stdout.write(`${JSON.stringify({ ok: false, error: message, code: error.code ?? "error" })}\n`);
		else process.stderr.write(`pinned-dependencies: ${message}\n`);
		return 1;
	}
}

if (resolve(process.argv[1] ?? "") === resolve(scriptPath)) {
	process.exitCode = await main(process.argv.slice(2));
}
