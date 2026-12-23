import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bin/pi-agent-sync");
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE_ROOT = mkdtempSync(join(SCRATCH, "repo-sync-test-"));
const TEMP = join(FIXTURE_ROOT, "temp");
const HOME = join(FIXTURE_ROOT, "home");
mkdirSync(TEMP, { recursive: true });
mkdirSync(HOME, { recursive: true });
const EMPTY_CONFIG = join(FIXTURE_ROOT, "empty.gitconfig");
writeFileSync(EMPTY_CONFIG, "");
const BASE_ENV = {
	PATH: process.env.PATH || "/usr/bin:/bin",
	HOME,
	TMPDIR: TEMP,
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: EMPTY_CONFIG,
	GIT_TERMINAL_PROMPT: "0",
	GIT_EDITOR: "true",
	LANG: "C",
};

after(() => {
	const trash = join(ROOT, "bin/trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE_ROOT], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function git(cwd, args) {
	const result = spawnSync("git", args, { cwd, env: BASE_ENV, encoding: "utf8", timeout: 20000 });
	assert.equal(result.status, 0, `git ${args.join(" ")} failed in ${cwd}: ${result.stderr || result.error?.message}`);
	return result.stdout;
}

function initRepo(path) {
	mkdirSync(path, { recursive: true });
	git(path, ["init", "-q", "-b", "main"]);
	git(path, ["config", "user.name", "Synthetic Author"]);
	git(path, ["config", "user.email", "synthetic@example.invalid"]);
}

function commitAll(path, message) {
	git(path, ["add", "-A"]);
	git(path, ["commit", "-q", "-m", message]);
	return git(path, ["rev-parse", "HEAD"]).trim();
}

function runCli(cwd, args) {
	return spawnSync(process.execPath, [CLI, ...args], { cwd, env: BASE_ENV, encoding: "utf8", timeout: 30000 });
}

function makeGraph(name) {
	const root = join(FIXTURE_ROOT, name);
	mkdirSync(root, { recursive: true });
	const subBare = join(root, "remotes", "sub.git");
	const superBare = join(root, "remotes", "super.git");
	git(root, ["init", "--bare", "-q", "--initial-branch=main", subBare]);
	git(root, ["init", "--bare", "-q", "--initial-branch=main", superBare]);
	const subPublisher = join(root, "publishers", "sub");
	initRepo(subPublisher);
	mkdirSync(join(subPublisher, "lib"), { recursive: true });
	writeFileSync(join(subPublisher, "lib/value.txt"), "initial\n");
	const initialSub = commitAll(subPublisher, "feat: initial submodule");
	git(subPublisher, ["remote", "add", "origin", subBare]);
	git(subPublisher, ["push", "-q", "-u", "origin", "main"]);
	const superPublisher = join(root, "publishers", "super");
	initRepo(superPublisher);
	writeFileSync(join(superPublisher, ".gitmodules"), `[submodule "vendor/sub"]\n\tpath = vendor/sub\n\tbranch = main\n\turl = ${subBare}\n`);
	writeFileSync(join(superPublisher, "README.md"), "# Synthetic superproject\n");
	git(superPublisher, ["add", ".gitmodules", "README.md"]);
	git(superPublisher, ["update-index", "--add", "--cacheinfo", `160000,${initialSub},vendor/sub`]);
	git(superPublisher, ["commit", "-q", "-m", "chore: initial superproject"]);
	const initialSuper = git(superPublisher, ["rev-parse", "HEAD"]).trim();
	git(superPublisher, ["remote", "add", "origin", superBare]);
	git(superPublisher, ["push", "-q", "-u", "origin", "main"]);
	const superWork = join(root, "work", "super");
	mkdirSync(dirname(superWork), { recursive: true });
	git(root, ["clone", "-q", "--branch", "main", superBare, superWork]);
	const subWork = join(superWork, "vendor", "sub");
	mkdirSync(dirname(subWork), { recursive: true });
	git(root, ["clone", "-q", "--branch", "main", subBare, subWork]);
	return { root, subBare, superBare, subPublisher, superPublisher, superWork, subWork, initialSub, initialSuper };
}

function advanceSub(graph) {
	writeFileSync(join(graph.subPublisher, "lib/value.txt"), "initial\nadvanced\n");
	const sub = commitAll(graph.subPublisher, "fix: advance child branch");
	git(graph.subPublisher, ["push", "-q", "origin", "main"]);
	return sub;
}

function advanceGraph(graph) {
	const sub = advanceSub(graph);
	git(graph.superPublisher, ["update-index", "--cacheinfo", `160000,${sub},vendor/sub`]);
	git(graph.superPublisher, ["commit", "-q", "-m", "chore: record child pointer"]);
	const superCommit = git(graph.superPublisher, ["rev-parse", "HEAD"]).trim();
	git(graph.superPublisher, ["push", "-q", "origin", "main"]);
	return { sub, super: superCommit };
}

function heads(graph) {
	return {
		super: git(graph.superWork, ["rev-parse", "HEAD"]).trim(),
		sub: git(graph.subWork, ["rev-parse", "HEAD"]).trim(),
		superBranch: git(graph.superWork, ["rev-parse", "refs/heads/main"]).trim(),
		subBranch: git(graph.subWork, ["rev-parse", "refs/heads/main"]).trim(),
	};
}

test("preview proposes fetch and child-first fast-forward order without changing local history", () => {
	const graph = makeGraph("preview");
	const targets = advanceGraph(graph);
	git(graph.subWork, ["fetch", "-q", "origin"]);
	git(graph.superWork, ["fetch", "-q", "origin"]);
	const before = heads(graph);
	const result = runCli(graph.superWork, ["--json"]);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	const plan = JSON.parse(result.stdout);
	assert.equal(plan.mode, "preview");
	assert.equal(plan.status, "planned");
	assert.deepEqual(
		plan.steps.map((step) => `${step.action}:${step.target}`),
		["fetch:vendor/sub", "fetch:.", "fast-forward:vendor/sub", "fast-forward:."],
	);
	assert.equal(plan.submodules[0].state, "fast-forward");
	assert.equal(plan.submodules[0].target, targets.sub);
	assert.equal(plan.submodules[0].expectedPointer, targets.sub);
	assert.equal(plan.superproject.target, targets.super);
	assert.deepEqual(heads(graph), before);
});

test("explicit apply fast-forwards the child before the superproject and never pushes or commits", () => {
	const graph = makeGraph("apply");
	const targets = advanceGraph(graph);
	const remoteSuperBefore = git(graph.root, ["--git-dir", graph.superBare, "rev-parse", "refs/heads/main"]).trim();
	const remoteSubBefore = git(graph.root, ["--git-dir", graph.subBare, "rev-parse", "refs/heads/main"]).trim();
	const result = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
	const report = JSON.parse(result.stdout);
	assert.equal(report.mode, "apply");
	assert.equal(report.status, "synced");
	assert.deepEqual(
		report.results.map((entry) => `${entry.action}:${entry.target}`),
		["fetch:vendor/sub", "fetch:.", "fast-forward:vendor/sub", "fast-forward:."],
	);
	assert.equal(git(graph.subWork, ["rev-parse", "HEAD"]).trim(), targets.sub);
	assert.equal(git(graph.superWork, ["rev-parse", "HEAD"]).trim(), targets.super);
	assert.equal(readFileSync(join(graph.subWork, "lib/value.txt"), "utf8"), "initial\nadvanced\n");
	assert.equal(git(graph.subWork, ["status", "--porcelain"]).trim(), "");
	assert.equal(git(graph.superWork, ["status", "--porcelain", "--ignore-submodules=none"]).trim(), "");
	assert.equal(git(graph.root, ["--git-dir", graph.superBare, "rev-parse", "refs/heads/main"]).trim(), remoteSuperBefore);
	assert.equal(git(graph.root, ["--git-dir", graph.subBare, "rev-parse", "refs/heads/main"]).trim(), remoteSubBefore);
	const again = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(again.status, 0, again.stderr || again.stdout || again.error?.message);
	const repeat = JSON.parse(again.stdout);
	assert.equal(repeat.status, "synced");
	assert.deepEqual(repeat.results.map((entry) => entry.action), ["fetch", "fetch"]);
	assert.equal(git(graph.subWork, ["rev-parse", "HEAD"]).trim(), targets.sub);
	assert.equal(git(graph.superWork, ["rev-parse", "HEAD"]).trim(), targets.super);
});

test("a dirty child blocks the whole run before any fetch or fast-forward", () => {
	const graph = makeGraph("dirty");
	advanceGraph(graph);
	writeFileSync(join(graph.subWork, "lib/value.txt"), "uncommitted local work\n");
	const before = heads(graph);
	const result = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(result.status, 1);
	const report = JSON.parse(result.stdout);
	assert.equal(report.status, "blocked");
	assert.ok(report.issues.some((issue) => issue.code === "dirty_submodule" && issue.path === "vendor/sub"), result.stdout);
	assert.deepEqual(report.results, []);
	assert.deepEqual(heads(graph), before);
	assert.equal(readFileSync(join(graph.subWork, "lib/value.txt"), "utf8"), "uncommitted local work\n");
});

test("a child HEAD that differs from the superproject index pointer is rejected", () => {
	const graph = makeGraph("mismatch");
	const newSub = advanceSub(graph);
	git(graph.subWork, ["fetch", "-q", "origin"]);
	git(graph.subWork, ["merge", "--ff-only", "-q", newSub]);
	const before = heads(graph);
	const result = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(result.status, 1);
	const report = JSON.parse(result.stdout);
	assert.equal(report.status, "blocked");
	assert.ok(report.issues.some((issue) => issue.code === "pointer_mismatch" && issue.path === "vendor/sub"), result.stdout);
	assert.deepEqual(report.results, []);
	assert.deepEqual(heads(graph), before);
});

test("a remote fetch failure stops safely without moving a local branch", () => {
	const graph = makeGraph("remote-failure");
	const targets = advanceGraph(graph);
	const before = heads(graph);
	git(graph.superWork, ["remote", "set-url", "origin", join(graph.root, "remotes", "missing.git")]);
	const result = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(result.status, 1);
	const report = JSON.parse(result.stdout);
	assert.equal(report.status, "failed");
	assert.deepEqual(report.results.map((entry) => `${entry.action}:${entry.target}:${entry.status}`), [
		"fetch:vendor/sub:completed",
		"fetch:.:failed",
	]);
	assert.equal(report.results.some((entry) => entry.action === "fast-forward"), false);
	assert.deepEqual(heads(graph), before);
	assert.notEqual(git(graph.subWork, ["rev-parse", "HEAD"]).trim(), targets.sub);
	assert.notEqual(git(graph.superWork, ["rev-parse", "HEAD"]).trim(), targets.super);
});

test("a configured submodule branch that differs from the checked-out branch blocks before fetch", () => {
	const graph = makeGraph("branch-mismatch");
	const targets = advanceGraph(graph);
	git(graph.subWork, ["checkout", "-q", "-b", "feature"]);
	const beforeFeature = git(graph.subWork, ["rev-parse", "refs/heads/feature"]).trim();
	const beforeMain = git(graph.subWork, ["rev-parse", "refs/heads/main"]).trim();
	const result = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(result.status, 1, result.stdout || result.stderr);
	const report = JSON.parse(result.stdout);
	assert.equal(report.status, "blocked");
	assert.ok(report.issues.some((issue) => issue.code === "branch_mismatch" && issue.path === "vendor/sub"), result.stdout);
	assert.deepEqual(report.results, []);
	assert.equal(git(graph.subWork, ["rev-parse", "refs/heads/feature"]).trim(), beforeFeature);
	assert.equal(git(graph.subWork, ["rev-parse", "refs/heads/main"]).trim(), beforeMain);
	assert.equal(git(graph.superWork, ["rev-parse", "HEAD"]).trim(), graph.initialSuper);
	assert.notEqual(beforeFeature, targets.sub);
});

test("a parent fast-forward refusal stops immediately and reports completed child moves without rollback", () => {
	const graph = makeGraph("parent-refused");
	const targets = advanceGraph(graph);
	writeFileSync(join(graph.superWork, ".git", "index.lock"), "synthetic lock\n");
	const result = runCli(graph.superWork, ["--apply", "--json"]);
	assert.equal(result.status, 1, result.stdout || result.stderr);
	const report = JSON.parse(result.stdout);
	assert.equal(report.status, "failed");
	const issue = report.issues.find((entry) => entry.code === "fast_forward_failed" && entry.path === ".");
	assert.ok(issue, result.stdout);
	assert.match(issue.message, /Already completed fast-forwards remain in place/);
	assert.deepEqual(report.results.map((entry) => `${entry.action}:${entry.target}:${entry.status}`), [
		"fetch:vendor/sub:completed",
		"fetch:.:completed",
		"fast-forward:vendor/sub:completed",
		"fast-forward:.:failed",
	]);
	assert.equal(git(graph.subWork, ["rev-parse", "refs/heads/main"]).trim(), targets.sub);
	assert.equal(git(graph.superWork, ["rev-parse", "refs/heads/main"]).trim(), graph.initialSuper);
	const childSummary = report.submodules.find((entry) => entry.path === "vendor/sub");
	assert.equal(childSummary.head, targets.sub);
	assert.equal(childSummary.state, "up-to-date");
	assert.equal(report.superproject.head, graph.initialSuper);
	assert.equal(report.superproject.state, "fast-forward");
	assert.equal(report.superproject.target, targets.super);
});

test("help documents preview, explicit apply and the non-history-changing boundary", () => {
	const result = runCli(FIXTURE_ROOT, ["--help"]);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	assert.match(result.stdout, /--apply/);
	assert.match(result.stdout, /fast-forward/);
	assert.match(result.stdout, /never (?:commits|pushes)/i);
});
