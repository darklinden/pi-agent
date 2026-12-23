import { spawnSync } from "node:child_process";

const TYPES = new Set(["build", "chore", "ci", "docs", "feat", "fix", "perf", "refactor", "revert", "style", "test"]);
const HEADER = /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\(([a-z0-9][a-z0-9._/-]*)\))?!?: ([a-z0-9][^\r\n]*)$/;
const CODE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|py|rb|php|pl|pm|go|rs|c|cc|cpp|cxx|h|hh|hpp|java|kt|kts|swift|scala|cs|dart|lua|sql|sh|bash|zsh|css|scss|sass|vue|svelte|astro)$/i;
const BUILD_NAMES = /^(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig[^/]*\.json|vite\.config\.[^/]+|webpack\.config\.[^/]+|makefile|dockerfile|[^/]*\.mk|cargo\.toml|cargo\.lock|pyproject\.toml|setup\.py|setup\.cfg|go\.mod|go\.sum|pom\.xml|build\.gradle[^/]*)$/i;

const HELP = [
	"Usage: pi-agent-commit [--staged | --dry-run] [options]",
	"       pi-agent-commit --commit [options]",
	"",
	"Draft a Conventional Commits message from the staged index. Preview is the",
	"default and never changes HEAD, the index or the worktree. Creating a commit",
	"requires the explicit --commit flag; this helper never stages, pushes, amends,",
	"reverts or rewrites history.",
	"",
	"Options:",
	"  --staged            inspect only the staged index (default)",
	"  -n, --dry-run       preview without committing (default)",
	"  --commit, --write   create the commit from the staged index",
	"  -m, --message TEXT  use a validated Conventional Commits message",
	"  -h, --help          show this help",
	"",
	"Automatic types cover feat, fix, docs, test, build, ci, chore and refactor.",
	"Exit codes: 0 previewed or committed, 1 empty index or git failure, 2 usage error.",
	"",
].join("\n");

function git(cwd, args) {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
		timeout: 30000,
	});
	return {
		status: result.status,
		stdout: result.stdout || "",
		stderr: result.stderr || "",
		error: result.error,
	};
}

export function validateConventionalMessage(message) {
	if (typeof message !== "string") return false;
	const lines = message.replace(/\r\n/g, "\n").split("\n");
	const match = HEADER.exec(lines[0]);
	if (!match || !TYPES.has(match[1])) return false;
	if (lines.slice(1).some((line) => /[ \t]+$/.test(line))) return false;
	return lines[0].trim() === lines[0];
}

function parseArgs(argv) {
	const options = { help: false, mode: "preview", message: undefined };
	let previewFlag = false;
	let commitFlag = false;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--staged") continue;
		else if (arg === "-n" || arg === "--dry-run" || arg === "--preview") previewFlag = true;
		else if (arg === "--commit" || arg === "--write") commitFlag = true;
		else if (arg === "-m" || arg === "--message") {
			if (index + 1 >= argv.length) throw new Error(`${arg} requires a Conventional Commits message`);
			options.message = argv[index + 1];
			index += 1;
		} else if (arg.startsWith("--message=")) options.message = arg.slice("--message=".length);
		else throw new Error(`unknown argument: ${arg}`);
	}
	if (previewFlag && commitFlag) throw new Error("--dry-run and --commit cannot be combined");
	options.mode = commitFlag ? "commit" : "preview";
	if (options.message !== undefined && !validateConventionalMessage(options.message)) {
		throw new Error("message must use Conventional Commits formatting, for example feat(scope): lowercase subject");
	}
	return options;
}

function category(path) {
	const base = path.split("/").at(-1);
	if (/^(?:test|tests|__tests__|spec)\//.test(path) || /\.(?:test|spec)\.[^/]+$/i.test(base)) return "test";
	if (/^docs\//.test(path) || /\.(?:md|mdx|rst|adoc)$/i.test(base) || /^(?:readme|changelog|license|contributing)/i.test(base)) return "docs";
	if (/^(?:\.github\/workflows|\.circleci|\.gitlab)\//.test(path) || /^(?:jenkinsfile|azure-pipelines\.ya?ml|\.gitlab-ci\.ya?ml)$/i.test(base)) return "ci";
	if (BUILD_NAMES.test(base)) return "build";
	if (CODE_EXTENSIONS.test(base)) return "code";
	return "chore";
}

function subjectStem(path) {
	const base = path.split("/").at(-1);
	const dot = base.lastIndexOf(".");
	const raw = dot > 0 ? base.slice(0, dot) : base;
	const normalized = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	return normalized || "change";
}

function scopeFor(entries) {
	const tops = new Set();
	for (const entry of entries) {
		const parts = entry.path.split("/");
		if (parts.length < 2) return undefined;
		tops.add(parts[0]);
	}
	if (tops.size !== 1) return undefined;
	const top = [...tops][0].toLowerCase().replace(/[^a-z0-9._/-]+/g, "-").replace(/^-+|-+$/g, "");
	return top.slice(0, 32) || undefined;
}

export function draftCommitMessage(entries) {
	if (!Array.isArray(entries) || entries.length === 0) throw new Error("cannot draft a message without staged entries");
	const categories = new Set(entries.map((entry) => category(entry.path)));
	let type;
	if (categories.has("code")) {
		const codeEntries = entries.filter((entry) => category(entry.path) === "code");
		const added = codeEntries.filter((entry) => entry.status === "A").length;
		const modified = codeEntries.filter((entry) => !["A", "D"].includes(entry.status)).length;
		const deleted = codeEntries.filter((entry) => entry.status === "D").length;
		if (added > 0 && modified === 0 && deleted === 0) type = "feat";
		else if (modified > 0) type = "fix";
		else if (added > 0 && deleted === 0) type = "feat";
		else if (deleted > 0 && added === 0) type = "chore";
		else type = "refactor";
	} else if (categories.size === 1) type = [...categories][0];
	else if (categories.has("test") && !categories.has("docs")) type = "test";
	else type = "chore";
	const scope = scopeFor(entries);
	const actions = entries.map((entry) => ({
		A: "add",
		D: "remove",
		M: "update",
		T: "update",
		U: "update",
		R: "rename",
		C: "copy",
	}[entry.status] || "update"));
	let subject;
	if (entries.length === 1) subject = `${actions[0]} ${subjectStem(entries[0].path)}`;
	else if (actions.every((action) => action === actions[0])) subject = `${actions[0]} ${entries.length} files`;
	else subject = `update ${entries.length} files`;
	const prefix = `${type}${scope ? `(${scope})` : ""}: `;
	const available = Math.max(16, 72 - prefix.length);
	if (subject.length > available) subject = subject.slice(0, available).replace(/[-._\s]+$/g, "");
	return `${prefix}${subject}`;
}

function stagedEntries(top) {
	const result = git(top, ["diff", "--cached", "--name-status", "-z", "--no-renames"]);
	if (result.error) return { error: `could not run git: ${result.error.message}` };
	if (result.status !== 0) return { error: `could not read the staged index: ${(result.stderr || result.stdout).trim()}` };
	const fields = result.stdout.split("\0");
	const entries = [];
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const status = fields[index];
		const path = fields[index + 1];
		if (!status || !path) continue;
		entries.push({ status: status[0], path });
	}
	return { entries };
}

export function runCommitHelper(argv = [], io = {}) {
	const stdout = io.stdout || process.stdout;
	const stderr = io.stderr || process.stderr;
	const cwd = io.cwd || process.cwd();
	let options;
	try {
		options = parseArgs(argv);
	} catch (error) {
		stderr.write(`pi-agent-commit: ${error.message}\n`);
		return 2;
	}
	if (options.help) {
		stdout.write(HELP);
		return 0;
	}
	const topResult = git(cwd, ["rev-parse", "--show-toplevel"]);
	if (topResult.error) {
		stderr.write(`pi-agent-commit: could not run git: ${topResult.error.message}\n`);
		return 1;
	}
	if (topResult.status !== 0) {
		stderr.write(`pi-agent-commit: not inside a git worktree: ${(topResult.stderr || topResult.stdout).trim()}\n`);
		return 1;
	}
	const top = topResult.stdout.trim();
	const staged = stagedEntries(top);
	if (staged.error) {
		stderr.write(`pi-agent-commit: ${staged.error}\n`);
		return 1;
	}
	if (staged.entries.length === 0) {
		stderr.write("pi-agent-commit: nothing staged; the index is empty\n");
		return 1;
	}
	const message = options.message ?? draftCommitMessage(staged.entries);
	if (!validateConventionalMessage(message)) {
		stderr.write("pi-agent-commit: generated message failed Conventional Commits validation\n");
		return 1;
	}
	const normalizedMessage = message.replace(/\r\n/g, "\n");
	if (options.mode === "preview") {
		stdout.write(`${normalizedMessage}\n\nFiles:\n`);
		for (const entry of staged.entries) stdout.write(`${entry.status}\t${entry.path}\n`);
		stdout.write("\n[preview] nothing committed; HEAD and index are unchanged; pass --commit to create this commit.\n");
		return 0;
	}
	const commit = git(top, ["commit", "-m", normalizedMessage]);
	if (commit.error) {
		stderr.write(`pi-agent-commit: could not run git commit: ${commit.error.message}\n`);
		return 1;
	}
	if (commit.stderr) stderr.write(commit.stderr);
	if (commit.status !== 0) {
		stderr.write(`pi-agent-commit: git commit failed with exit code ${commit.status}; nothing was rewritten\n`);
		return commit.status || 1;
	}
	const sha = git(top, ["rev-parse", "--short", "HEAD"]);
	const short = sha.status === 0 ? sha.stdout.trim() : "new commit";
	stdout.write(`${normalizedMessage}\n\ncommitted ${short}\n`);
	return 0;
}
