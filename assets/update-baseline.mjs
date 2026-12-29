#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));

const HELP = [
	"Usage: update-baseline.mjs [--root <dir>] [--ma-review-stdin]",
	"",
	"Refresh the reviewed third-party baseline pins (source commits and lockfile",
	"hashes) after the maintainer has confirmed a drift review. Appends an",
	"addendum to the review record and updates its pinned SHA-256.",
	"",
	"Options:",
	"  --root <dir>       repository root (default: this checkout)",
	"  --ma-review-stdin  read the ma review output from stdin and record its SHA-256",
	"  -h, --help         show this help",
	"",
].join("\n");

function fail(message) {
	process.stderr.write(`update-baseline: ${message}\n`);
	process.exit(1);
}

function parseArgs(argv) {
	const options = { root: projectRoot, maReviewStdin: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		const value = () => {
			index += 1;
			if (index >= argv.length) fail(`${arg} requires a value`);
			return argv[index];
		};
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--root") options.root = resolve(value());
		else if (arg === "--ma-review-stdin") options.maReviewStdin = true;
		else fail(`unknown argument: ${arg}`);
	}
	return options;
}

function sha256File(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readJson(path, label) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		fail(`${label} is not readable JSON: ${error.message}`);
	}
}

function resolveInside(root, value, label) {
	if (typeof value !== "string" || value.length === 0) fail(`${label} must be a relative path`);
	if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || value.includes("\\")) {
		fail(`${label} must use a safe repository-relative path`);
	}
	const absolute = resolve(root, value);
	if (absolute !== resolve(root) && !absolute.startsWith(resolve(root) + sep)) fail(`${label} escapes root`);
	return absolute;
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function gitHead(root, relativePath) {
	const result = spawnSync("git", ["-C", join(root, relativePath), "rev-parse", "HEAD"], { encoding: "utf8" });
	if (result.status !== 0) fail(`cannot read git HEAD for ${relativePath}: ${(result.stderr || "").trim()}`);
	return result.stdout.trim();
}

function worktreeClean(root, relativePath) {
	const result = spawnSync("git", ["-C", join(root, relativePath), "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
	if (result.status !== 0) fail(`cannot inspect worktree for ${relativePath}: ${(result.stderr || "").trim()}`);
	return result.stdout.trim().length === 0;
}

function stageGitlink(root, relativePath, commit) {
	const topLevel = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
	if (topLevel.status !== 0 || resolve(topLevel.stdout.trim()) !== resolve(root)) return;
	const staged = spawnSync("git", ["-C", root, "update-index", "--cacheinfo", `160000,${commit},${relativePath}`], { encoding: "utf8" });
	if (staged.status !== 0) fail(`could not stage gitlink ${relativePath}: ${(staged.stderr || "").trim()}`);
}

function verifyInstallArtifacts(root, install) {
	if (!install.package) return;
	const manifestPath = resolveInside(root, install.package.manifest, `install ${install.id} manifest`);
	const manifest = readJson(manifestPath, `install ${install.id} manifest`);
	if (manifest.name !== install.package.name) {
		fail(`install ${install.id} manifest is ${manifest.name}, expected ${install.package.name}`);
	}
	if (manifest.version !== install.package.version) {
		fail(
			`install ${install.id} package version changed from ${install.package.version} to ${manifest.version}; update install artifact pins manually`,
		);
	}
	if (!install.lockfile) return;
	const lockPath = resolveInside(root, install.lockfile.path, `install ${install.id} lockfile`);
	const lockText = readFileSync(lockPath, "utf8");
	if (install.lockfile.format === "pnpm-lockfile-v9") {
		if (!/^lockfileVersion: ['"]9\.0['"]\s*$/m.test(lockText)) {
			fail(`install ${install.id} lockfile ${install.lockfile.path} is not pnpm lockfileVersion 9.0`);
		}
		for (const artifact of install.artifacts ?? []) {
			if (artifact.source) continue;
			const pattern = new RegExp(
				`^  ['"]?${escapeRegExp(artifact.name)}@${escapeRegExp(artifact.version)}['"]?:\\n    resolution: \\{integrity: ${escapeRegExp(artifact.integrity)}\\}`,
				"m",
			);
			if (!pattern.test(lockText)) {
				fail(
					`install ${install.id} lockfile no longer matches pinned artifact ${artifact.name}@${artifact.version}; update install artifact pins manually`,
				);
			}
		}
	} else if (install.lockfile.format === "npm-lockfile-v3") {
		const lock = readJson(lockPath, `install ${install.id} lockfile`);
		if (lock.lockfileVersion !== 3 || !lock.packages) fail(`install ${install.id} lockfile must use npm lockfileVersion 3`);
		for (const artifact of install.artifacts ?? []) {
			if (artifact.source) continue;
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
				fail(
					`install ${install.id} lockfile no longer matches pinned artifact ${artifact.name}@${artifact.version}; update install artifact pins manually`,
				);
			}
		}
	} else {
		fail(`install ${install.id} has unsupported lockfile format ${install.lockfile.format}`);
	}
}

function writeAtomic(root, path, content) {
	const scratch = join(root, "tmp");
	mkdirSync(scratch, { recursive: true });
	const temporary = join(scratch, `.${basename(path)}.tmp.${process.pid}`);
	writeFileSync(temporary, content);
	renameSync(temporary, path);
}

function main(argv) {
	const options = parseArgs(argv);
	if (options.help) {
		process.stdout.write(HELP);
		return;
	}
	const reviewInput = options.maReviewStdin ? readFileSync(0) : null;
	const baselinePath = join(options.root, "assets/third-party-baseline.json");
	const baseline = readJson(baselinePath, "pinned dependency baseline");
	if (baseline.schemaVersion !== 1 || !Array.isArray(baseline.sources) || !Array.isArray(baseline.installs)) {
		fail("pinned dependency baseline has an unsupported schema");
	}
	const changes = [];
	const updates = [];
	for (const source of baseline.sources) {
		resolveInside(options.root, source.path, `source ${source.path}`);
		if (!worktreeClean(options.root, source.path)) {
			fail(`source worktree is dirty: ${source.path}; commit or clean it before updating the baseline`);
		}
		const current = gitHead(options.root, source.path);
		if (current !== source.commit) {
			changes.push(`source ${source.path}: ${source.commit} -> ${current}`);
			updates.push({
				type: "source",
				path: source.path,
				oldValue: source.commit,
				newValue: current,
				url: source.url,
				license: source.license,
			});
			source.commit = current;
			stageGitlink(options.root, source.path, current);
		}
		if (source.lockfile) {
			const lockPath = resolveInside(options.root, source.lockfile.path, `source ${source.path} lockfile`);
			if (!existsSync(lockPath)) fail(`missing lockfile ${source.lockfile.path}`);
			const currentSha = sha256File(lockPath);
			if (currentSha !== source.lockfile.sha256) {
				changes.push(`lockfile ${source.lockfile.path}: ${source.lockfile.sha256} -> ${currentSha}`);
				updates.push({
					type: "lockfile",
					path: source.lockfile.path,
					oldValue: source.lockfile.sha256,
					newValue: currentSha,
				});
				source.lockfile.sha256 = currentSha;
			}
		}
	}
	for (const install of baseline.installs) {
		verifyInstallArtifacts(options.root, install);
		if (!install.lockfile) continue;
		const lockPath = resolveInside(options.root, install.lockfile.path, `install ${install.id} lockfile`);
		if (!existsSync(lockPath)) fail(`missing lockfile ${install.lockfile.path}`);
		const currentSha = sha256File(lockPath);
		if (currentSha !== install.lockfile.sha256) {
			changes.push(`install ${install.id} lockfile ${install.lockfile.path}: ${install.lockfile.sha256} -> ${currentSha}`);
			updates.push({
				type: "lockfile",
				path: install.lockfile.path,
				oldValue: install.lockfile.sha256,
				newValue: currentSha,
			});
			install.lockfile.sha256 = currentSha;
		}
	}
	if (changes.length === 0) {
		process.stdout.write("update-baseline: no source or lockfile pin changes to apply\n");
		return;
	}
	if (typeof baseline.review !== "string" || baseline.review.length === 0) fail("baseline has no review record path");
	const reviewPath = resolveInside(options.root, baseline.review, "baseline review record");
	if (!existsSync(reviewPath)) fail(`missing review record ${baseline.review}`);
	const oldReview = readFileSync(reviewPath, "utf8");
	const reviewDigest = reviewInput ? createHash("sha256").update(reviewInput).digest("hex") : null;
	const today = new Date().toISOString().slice(0, 10);
	baseline.reviewedAt = today;
	const lines = [
		"",
		"",
		`## Baseline update addendum ${today}`,
		"",
	];
	if (reviewDigest) {
		lines.push(
			`The maintainer confirmed this baseline update after drift review. The \`ma\` security review output SHA-256 was \`${reviewDigest}\`.`,
			"",
		);
	}
	lines.push("Updated pins confirmed by the maintainer:", "");
	for (const update of updates) {
		if (update.type === "source") {
			let detail = "";
			if (update.url) detail += ` (${update.url}`;
			if (update.license) detail += `${update.url ? ", " : " ("}${update.license}`;
			if (update.url || update.license) detail += ")";
			lines.push(`- source \`${update.path}\`: \`${update.oldValue}\` -> \`${update.newValue}\`${detail}`);
		} else {
			lines.push(`- lockfile \`${update.path}\`: \`${update.oldValue}\` -> \`${update.newValue}\``);
		}
	}
	const nextReview = `${oldReview.replace(/\s+$/, "")}\n${lines.join("\n")}\n`;
	baseline.reviewSha256 = createHash("sha256").update(Buffer.from(nextReview, "utf8")).digest("hex");
	const nextBaseline = `${JSON.stringify(baseline, null, 2)}\n`;
	try {
		writeAtomic(options.root, reviewPath, nextReview);
		writeAtomic(options.root, baselinePath, nextBaseline);
	} catch (error) {
		try {
			writeAtomic(options.root, reviewPath, oldReview);
		} catch {}
		fail(`could not write baseline update: ${error.message}`);
	}
	process.stdout.write(`update-baseline: updated ${options.root}/assets/third-party-baseline.json\n`);
	for (const change of changes) process.stdout.write(`  ${change}\n`);
}

main(process.argv.slice(2));
