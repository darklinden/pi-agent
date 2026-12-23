import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bin/pi-agent-commit");
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE_ROOT = mkdtempSync(join(SCRATCH, "commit-helper-test-"));
const EMPTY_CONFIG = join(FIXTURE_ROOT, "empty.gitconfig");
const TEMP = join(FIXTURE_ROOT, "temp");
mkdirSync(TEMP, { recursive: true });
writeFileSync(EMPTY_CONFIG, "");
const REAL_GIT = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
const BASE_ENV = {
	PATH: process.env.PATH || "/usr/bin:/bin",
	HOME: join(FIXTURE_ROOT, "home"),
	TMPDIR: TEMP,
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: EMPTY_CONFIG,
	GIT_TERMINAL_PROMPT: "0",
	GIT_EDITOR: "true",
	LANG: "C",
};
mkdirSync(BASE_ENV.HOME, { recursive: true });

after(() => {
	const trash = join(ROOT, "bin/trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE_ROOT], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function git(cwd, args, extraEnv = {}) {
	const result = spawnSync("git", args, { cwd, env: { ...BASE_ENV, ...extraEnv }, encoding: "utf8", timeout: 15000 });
	assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr || result.error?.message}`);
	return result.stdout;
}

function makeRepo(name) {
	const repo = join(FIXTURE_ROOT, name);
	mkdirSync(repo, { recursive: true });
	git(repo, ["init", "-q", "-b", "main"]);
	git(repo, ["config", "user.name", "Synthetic Author"]);
	git(repo, ["config", "user.email", "synthetic@example.invalid"]);
	writeFileSync(join(repo, "README.md"), "# Synthetic fixture\n");
	writeFileSync(join(repo, ".gitignore"), "tmp/\n");
	git(repo, ["add", "README.md", ".gitignore"]);
	git(repo, ["commit", "-q", "-m", "chore: seed fixture"]);
	return repo;
}

function runCli(cwd, args, extraEnv = {}) {
	return spawnSync(process.execPath, [CLI, ...args], {
		cwd,
		env: { ...BASE_ENV, ...extraEnv },
		encoding: "utf8",
		timeout: 15000,
	});
}

function snapshot(repo) {
	return {
		head: git(repo, ["rev-parse", "HEAD"]).trim(),
		index: git(repo, ["ls-files", "--stage"]),
		cached: git(repo, ["diff", "--cached", "--binary"]),
		status: git(repo, ["status", "--porcelain=v1", "-z"]),
	};
}

test("staged preview proposes a Conventional Commit and leaves HEAD, index and worktree alone", () => {
	const repo = makeRepo("preview");
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, "src/greeter.js"), "export function greet() { return 'hi'; }\n");
	writeFileSync(join(repo, "README.md"), "# Synthetic fixture\n\nUnrelated unstaged edit.\n");
	writeFileSync(join(repo, "notes.md"), "Unrelated untracked note.\n");
	git(repo, ["add", "src/greeter.js"]);
	const before = snapshot(repo);
	const result = runCli(repo, ["--staged"]);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	const proposal = result.stdout.split("\n")[0];
	assert.match(proposal, /^(?:feat|fix|chore|docs|test|build|ci|refactor)(?:\([a-z0-9._/-]+\))?: [a-z0-9][^\r\n]*$/);
	assert.match(proposal, /^feat\(/);
	assert.ok(result.stdout.includes("src/greeter.js"), result.stdout);
	assert.equal(result.stdout.includes("README.md"), false, result.stdout);
	assert.equal(result.stdout.includes("notes.md"), false, result.stdout);
	assert.match(result.stdout, /preview|not committed/i);
	assert.deepEqual(snapshot(repo), before);
});

test("empty index is reported without creating a commit or touching the worktree", () => {
	const repo = makeRepo("empty-index");
	writeFileSync(join(repo, "README.md"), "# Synthetic fixture\n\nOnly unstaged.\n");
	writeFileSync(join(repo, "untracked.txt"), "Not staged.\n");
	const before = snapshot(repo);
	const result = runCli(repo, ["--staged"]);
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /nothing staged/i);
	assert.deepEqual(snapshot(repo), before);
});

test("explicit commit uses only the staged index, validates messages and keeps unstaged edits", () => {
	const repo = makeRepo("commit");
	mkdirSync(join(repo, "lib"), { recursive: true });
	writeFileSync(join(repo, "lib/widget.js"), "export const widget = 1;\n");
	writeFileSync(join(repo, "README.md"), "# Synthetic fixture\n\nStill unstaged.\n");
	git(repo, ["add", "lib/widget.js"]);
	const beforeHead = git(repo, ["rev-parse", "HEAD"]).trim();
	const rejected = runCli(repo, ["--commit", "--message", "Update stuff"]);
	assert.equal(rejected.status, 2);
	assert.match(rejected.stderr, /Conventional Commits/);
	assert.equal(git(repo, ["rev-parse", "HEAD"]).trim(), beforeHead);
	const result = runCli(repo, ["--commit", "--message", "feat(widget): add staged widget"]);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	assert.match(result.stdout, /feat\(widget\): add staged widget/);
	assert.match(result.stdout, /committed/i);
	assert.equal(git(repo, ["log", "-1", "--format=%s"]).trim(), "feat(widget): add staged widget");
	assert.equal(git(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]).trim(), "lib/widget.js");
	assert.match(git(repo, ["status", "--porcelain=v1"]), /^ M README\.md$/m);
	assert.equal(git(repo, ["diff", "--cached", "--name-only"]).trim(), "");
});

test("preview invokes only read-only git commands and an explicit commit respects a blocking guard", () => {
	const repo = makeRepo("guard");
	writeFileSync(join(repo, "guard.js"), "export const guarded = true;\n");
	git(repo, ["add", "guard.js"]);
	const bin = join(FIXTURE_ROOT, "guard-bin");
	mkdirSync(bin, { recursive: true });
	const log = join(FIXTURE_ROOT, "guard.log");
	const wrapper = join(bin, "git");
	writeFileSync(
		wrapper,
		`#!/bin/sh\nprintf '%s\\n' "$*" >> "$GIT_LOG"\nif [ "$1" = "commit" ] && [ "$GIT_GUARD_DENY" = "1" ]; then\n  printf '%s\\n' "blocked by synthetic git policy" >&2\n  exit 73\nfi\nexec "${REAL_GIT}" "$@"\n`,
	);
	chmodSync(wrapper, 0o755);
	const env = { PATH: `${bin}:${BASE_ENV.PATH}`, GIT_LOG: log, GIT_GUARD_DENY: "0" };
	const preview = runCli(repo, ["--staged"], env);
	assert.equal(preview.status, 0, preview.stderr || preview.error?.message);
	const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
	assert.ok(calls.length > 0);
	assert.equal(calls.some((line) => /\b(commit|push|reset|rebase|stash|add|restore|checkout)\b/.test(line)), false, calls.join("\n"));
	const before = snapshot(repo);
	writeFileSync(log, "");
	const denied = runCli(repo, ["--commit"], { ...env, GIT_GUARD_DENY: "1" });
	assert.equal(denied.status, 73);
	assert.match(denied.stderr, /blocked by synthetic git policy/);
	assert.deepEqual(snapshot(repo), before);
});

test("help describes preview, explicit commit and exit behaviour", () => {
	const result = runCli(FIXTURE_ROOT, ["--help"]);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	assert.match(result.stdout, /--staged/);
	assert.match(result.stdout, /--commit/);
	assert.match(result.stdout, /Conventional Commits/);
});
