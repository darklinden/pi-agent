#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = dirname(dirname(scriptPath));

const HELP = [
	"Usage: reviewed-baseline.mjs [--root <dir>] [--baseline <file>] [--json] [--summary]",
	"",
	"Report whether checked-out submodule commits and lockfiles still match",
	"the tracked security-reviewed baseline. This is a report only: it never",
	"changes a checkout, a lockfile or the baseline.",
	"",
	"Options:",
	"  --root <dir>      repository root (default: this checkout)",
	"  --baseline <file> baseline file (default: <root>/assets/third-party-baseline.json)",
	"  --json            machine-readable report",
	"  --summary         one summary line only",
	"  -h, --help        show this help",
	"",
	"Exit codes: 0 report produced (match or drift); 1 baseline unreadable; 2 usage error.",
	"",
].join("\n");

class UsageError extends Error {}

function sha256File(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sourceState(root, source) {
	const current = spawnSync("git", ["-C", join(root, source.path), "rev-parse", "HEAD"], { encoding: "utf8" });
	if (current.status !== 0) {
		return {
			path: source.path,
			kind: "source",
			expected: source.commit,
			current: null,
			state: "unavailable",
			ok: false,
		};
	}
	const head = current.stdout.trim();
	return {
		path: source.path,
		kind: "source",
		expected: source.commit,
		current: head,
		state: head === source.commit ? "match" : "drift",
		ok: head === source.commit,
	};
}

function lockfileState(root, entry) {
	const absolute = join(root, entry.path);
	const current = existsSync(absolute) ? sha256File(absolute) : null;
	return {
		path: entry.path,
		kind: "lockfile",
		expected: entry.sha256,
		current,
		state: current === entry.sha256 ? "match" : current === null ? "unavailable" : "drift",
		ok: current === entry.sha256,
	};
}

export function inspectReviewedBaseline(options = {}) {
	const root = resolve(options.root ?? projectRoot);
	const baselinePath = resolve(options.baselinePath ?? join(root, "assets/third-party-baseline.json"));
	let baseline;
	try {
		baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
	} catch (error) {
		return { ok: false, error: `baseline unreadable: ${error.message}`, sources: [], lockfiles: [] };
	}
	const sources = (baseline.sources ?? []).map((source) => sourceState(root, source));
	const lockfiles = [];
	for (const source of baseline.sources ?? []) {
		if (source.lockfile) lockfiles.push(lockfileState(root, source.lockfile));
	}
	for (const install of baseline.installs ?? []) {
		if (install.lockfile) lockfiles.push(lockfileState(root, install.lockfile));
	}
	const matchedSources = sources.filter((entry) => entry.ok).length;
	const matchedLockfiles = lockfiles.filter((entry) => entry.ok).length;
	const totalSources = sources.length;
	const totalLockfiles = lockfiles.length;
	const ok = matchedSources === totalSources && matchedLockfiles === totalLockfiles;
	const drifting = sources.filter((entry) => !entry.ok).length + lockfiles.filter((entry) => !entry.ok).length;
	return {
		ok,
		reviewedAt: baseline.reviewedAt ?? null,
		review: baseline.review ?? null,
		baselinePath,
		sources,
		lockfiles,
		counts: { sources: { matched: matchedSources, total: totalSources }, lockfiles: { matched: matchedLockfiles, total: totalLockfiles }, drifting },
	};
}

export function baselineSummary(report) {
	if (report.error) return `reviewed baseline: unavailable (${report.error})`;
	if (report.ok) {
		return `reviewed baseline: match (${report.counts.sources.matched}/${report.counts.sources.total} sources, ${report.counts.lockfiles.matched}/${report.counts.lockfiles.total} lockfiles)`;
	}
	return `reviewed baseline: DRIFT (${report.counts.sources.matched}/${report.counts.sources.total} sources, ${report.counts.lockfiles.matched}/${report.counts.lockfiles.total} lockfiles match; ${report.counts.drifting} unreviewed change(s) not security-reviewed)`;
}

function printReport(report) {
	if (report.error) {
		process.stdout.write(`reviewed baseline: unavailable (${report.error})\n`);
		return;
	}
	process.stdout.write(`reviewed baseline: ${report.baselinePath} reviewed ${report.reviewedAt ?? "unknown"}\n`);
	for (const entry of [...report.sources, ...report.lockfiles]) {
		const detail = entry.state === "match" ? `reviewed ${entry.expected}` : `${entry.current ?? "unavailable"} != reviewed ${entry.expected}`;
		process.stdout.write(`  ${entry.state.toUpperCase().padEnd(11)} ${entry.kind} ${entry.path} ${detail}\n`);
	}
	process.stdout.write(`${baselineSummary(report)}\n`);
}

function parseArgs(argv) {
	const options = { root: projectRoot, baselinePath: null, json: false, summary: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		const value = () => {
			index += 1;
			if (index >= argv.length) throw new UsageError(`${arg} requires a value`);
			return argv[index];
		};
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--json") options.json = true;
		else if (arg === "--summary") options.summary = true;
		else if (arg === "--root") options.root = resolve(value());
		else if (arg === "--baseline") options.baselinePath = resolve(value());
		else throw new UsageError(`unknown argument: ${arg}`);
	}
	return options;
}

async function main(argv) {
	try {
		const options = parseArgs(argv);
		if (options.help) {
			process.stdout.write(HELP);
			return 0;
		}
		const report = inspectReviewedBaseline(options);
		if (options.json) process.stdout.write(`${JSON.stringify(report)}\n`);
		else if (options.summary) process.stdout.write(`${baselineSummary(report)}\n`);
		else printReport(report);
		return report.error ? 1 : 0;
	} catch (error) {
		if (error instanceof UsageError) {
			process.stderr.write(`reviewed-baseline: ${error.message}\n`);
			return 2;
		}
		process.stderr.write(`reviewed-baseline: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

if (resolve(process.argv[1] ?? "") === resolve(scriptPath)) {
	process.exitCode = await main(process.argv.slice(2));
}
