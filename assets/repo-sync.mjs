import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const HELP = [
	"Usage: pi-agent-sync [--json]",
	"       pi-agent-sync --apply [--json]",
	"",
	"Inspect a superproject and its gitlink submodules, then propose or apply a",
	"fast-forward-only synchronization. Preview is the default and performs no",
	"fetch or history change. --apply fetches children first, fetches the",
	"superproject, fast-forwards children before the superproject, and stops on",
	"the first dirty tree, mismatched pointer, divergence or remote failure.",
	"",
	"The helper never commits, pushes, stashes, resets, rebases or force-updates.",
	"It uses the normal git executable and therefore still respects git policy",
	"and hooks. If any local preflight check fails, no fetch or fast-forward runs.",
	"",
	"Options:",
	"  --apply, --write      execute the checked fast-forward plan",
	"  -n, --dry-run         inspect and propose only (default)",
	"  --json                emit one machine-readable JSON report",
	"  -h, --help            show this help",
	"",
	"Exit codes: 0 planned or synchronized, 1 blocked or failed, 2 usage error.",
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

function errorText(result) {
	if (result.error) return result.error.message;
	return (result.stderr || result.stdout || "git failed").trim().slice(0, 2000);
}

function parseArgs(argv) {
	const options = { help: false, apply: false, dryRun: false, json: false };
	for (const arg of argv) {
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--apply" || arg === "--write") options.apply = true;
		else if (arg === "-n" || arg === "--dry-run" || arg === "--preview") options.dryRun = true;
		else if (arg === "--json") options.json = true;
		else throw new Error(`unknown argument: ${arg}`);
	}
	if (options.apply && options.dryRun) throw new Error("--apply and --dry-run cannot be combined");
	return options;
}

function submoduleConfig(repoPath) {
	const result = git(repoPath, ["config", "--file", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"]);
	if (result.status !== 0) return new Map();
	const map = new Map();
	for (const line of result.stdout.split(/\r?\n/)) {
		const divider = line.indexOf(" ");
		if (divider < 0) continue;
		const key = line.slice(0, divider);
		const path = line.slice(divider + 1);
		const name = key.slice("submodule.".length, -".path".length);
		const branchResult = git(repoPath, ["config", "--file", ".gitmodules", "--get", `submodule.${name}.branch`]);
		const branch = branchResult.status === 0 ? branchResult.stdout.trim() : "";
		map.set(path, { name, branch });
	}
	return map;
}

function gitlinks(repoPath) {
	const result = git(repoPath, ["ls-files", "--stage", "-z"]);
	if (result.status !== 0) return [];
	const links = [];
	for (const entry of result.stdout.split("\0")) {
		const match = /^160000 ([0-9a-f]+) 0\t(.+)$/.exec(entry);
		if (match) links.push({ pointer: match[1], path: match[2] });
	}
	return links;
}

function upstreamFor(node) {
	if (!node.branch) return { issue: { code: "detached_head", path: node.path, message: `${node.path} is on a detached HEAD` } };
	if (!node.isRoot && node.configBranch) {
		const branch = node.configBranch.replace(/^refs\/heads\//, "");
		if (!branch || branch === ".") {
			return { issue: { code: "unsupported_branch_config", path: node.path, message: `${node.path} uses submodule branch configuration "${node.configBranch}", which this helper does not follow automatically` } };
		}
		if (node.branch !== branch) {
			return { issue: { code: "branch_mismatch", path: node.path, message: `${node.path} has ${node.branch} checked out but .gitmodules configures branch ${branch}; refusing to fast-forward a different branch` } };
		}
		const remote = "origin";
		return { remote, branch, ref: `refs/remotes/${remote}/${branch}` };
	}
	const remoteResult = git(node.absPath, ["config", "--get", `branch.${node.branch}.remote`]);
	const mergeResult = git(node.absPath, ["config", "--get", `branch.${node.branch}.merge`]);
	const remote = remoteResult.status === 0 ? remoteResult.stdout.trim() : "";
	const merge = mergeResult.status === 0 ? mergeResult.stdout.trim() : "";
	if (!remote || !merge.startsWith("refs/heads/") || remote === ".") {
		return { issue: { code: "missing_upstream", path: node.path, message: `${node.path} branch ${node.branch} has no configured remote-tracking upstream` } };
	}
	const branch = merge.slice("refs/heads/".length);
	return { remote, branch, ref: `refs/remotes/${remote}/${branch}` };
}

function inspectNode(absPath, displayPath, isRoot, link) {
	const node = {
		absPath,
		path: displayPath,
		linkPath: link?.linkPath ?? null,
		name: link?.name ?? null,
		configBranch: link?.branch ?? null,
		pointer: link?.pointer ?? null,
		isRoot,
		missing: false,
		branch: null,
		head: null,
		dirty: false,
		upstream: null,
		target: null,
		expectedPointer: null,
		headPointer: null,
		state: "unknown",
		children: [],
	};
	if (!existsSync(absPath)) {
		node.missing = true;
		return node;
	}
	const top = git(absPath, ["rev-parse", "--show-toplevel"]);
	if (top.status !== 0 || resolve(top.stdout.trim()) !== resolve(absPath)) {
		node.missing = true;
		return node;
	}
	const branchResult = git(absPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	node.branch = branchResult.status === 0 ? branchResult.stdout.trim() : null;
	const headResult = git(absPath, ["rev-parse", "--verify", "HEAD^{commit}"]);
	node.head = headResult.status === 0 ? headResult.stdout.trim() : null;
	const statusResult = git(absPath, ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all"]);
	node.dirty = statusResult.status !== 0 || statusResult.stdout.length > 0;
	const upstream = upstreamFor(node);
	if (upstream.issue) node.upstreamIssue = upstream.issue;
	else node.upstream = upstream;
	if (node.head) {
		const targetResult = node.upstream ? git(absPath, ["rev-parse", "--verify", `${node.upstream.ref}^{commit}`]) : null;
		node.target = targetResult && targetResult.status === 0 ? targetResult.stdout.trim() : null;
	}
	const configs = submoduleConfig(absPath);
	for (const childLink of gitlinks(absPath)) {
		const config = configs.get(childLink.path);
		const name = config?.name || childLink.path;
		const childPath = isRoot ? childLink.path : `${displayPath}/${childLink.path}`;
		const child = inspectNode(join(absPath, childLink.path), childPath, false, {
			linkPath: childLink.path,
			name,
			branch: config?.branch || "",
			pointer: childLink.pointer,
		});
		child.parent = node;
		node.children.push(child);
	}
	return node;
}

function flattenPostOrder(node, output = []) {
	for (const child of node.children) flattenPostOrder(child, output);
	output.push(node);
	return output;
}

function localIssues(root) {
	const issues = [];
	for (const node of flattenPostOrder(root)) {
		if (node.missing) {
			issues.push({ code: "missing_submodule", path: node.path, message: `${node.path} is missing or is not an initialized git worktree` });
			continue;
		}
		if (!node.head) issues.push({ code: "missing_head", path: node.path, message: `${node.path} has no HEAD commit` });
		if (!node.branch) issues.push({ code: "detached_head", path: node.path, message: `${node.path} is on a detached HEAD` });
		if (node.upstreamIssue) issues.push(node.upstreamIssue);
		if (node.dirty) {
			issues.push({
				code: node.isRoot ? "dirty_superproject" : "dirty_submodule",
				path: node.path,
				message: `${node.path} has uncommitted or untracked changes`,
			});
		}
		if (!node.isRoot) {
			if (node.head && node.pointer && node.head !== node.pointer) {
				issues.push({
					code: "pointer_mismatch",
					path: node.path,
					message: `${node.path} HEAD ${node.head} differs from the superproject index pointer ${node.pointer}`,
				});
			}
			if (node.parent?.head) {
				const recorded = git(node.parent.absPath, ["rev-parse", "--verify", `HEAD:${node.linkPath}`]);
				node.headPointer = recorded.status === 0 ? recorded.stdout.trim() : null;
				if (node.headPointer && node.pointer && node.headPointer !== node.pointer) {
					issues.push({
						code: "staged_pointer_change",
						path: node.path,
						message: `${node.path} has a staged pointer change; commit or unstage it before syncing`,
					});
				}
			}
		}
	}
	return issues;
}

function pointerRecordedBy(repoPath, target, linkPath) {
	const result = git(repoPath, ["rev-parse", "--verify", `${target}:${linkPath}`]);
	return result.status === 0 ? result.stdout.trim() : null;
}

function isAncestor(repoPath, ancestor, descendant) {
	const result = git(repoPath, ["merge-base", "--is-ancestor", ancestor, descendant]);
	return result.status === 0;
}

function evaluatePlan(root) {
	const issues = [];
	const nodes = flattenPostOrder(root);
	for (const node of nodes) {
		if (node.missing) continue;
		if (!node.target) {
			node.state = "missing-target";
			issues.push({ code: "missing_target", path: node.path, message: `${node.path} has no local remote-tracking commit at ${node.upstream?.ref || "its upstream"}` });
			continue;
		}
		if (node.isRoot) {
			node.expectedPointer = null;
		} else {
			const parentTarget = node.parent?.target;
			node.expectedPointer = parentTarget ? pointerRecordedBy(node.parent.absPath, parentTarget, node.linkPath) : null;
			if (!parentTarget || !node.expectedPointer) {
				node.state = "missing-pointer";
				issues.push({ code: "missing_target_pointer", path: node.path, message: `${node.path} is not recorded in the superproject target tree` });
				continue;
			}
			if (node.target !== node.expectedPointer) {
				node.state = "pointer-mismatch";
				issues.push({
					code: "pointer_mismatch",
					path: node.path,
					message: `${node.path} remote tip ${node.target} is not the pointer ${node.expectedPointer} recorded by the superproject target`,
				});
				continue;
			}
			if (node.head !== node.expectedPointer && node.head !== node.target && node.head !== node.pointer) {
				node.state = "pointer-mismatch";
				issues.push({
					code: "pointer_mismatch",
					path: node.path,
					message: `${node.path} HEAD ${node.head} differs from the expected pointer ${node.expectedPointer}`,
				});
				continue;
			}
		}
		if (node.head === node.target) {
			node.state = "up-to-date";
		} else if (node.head && isAncestor(node.absPath, node.head, node.target)) {
			node.state = "fast-forward";
		} else {
			node.state = "diverged";
			issues.push({
				code: "not_fast_forward",
				path: node.path,
				message: `${node.path} cannot fast-forward from ${node.head} to ${node.target}`,
			});
		}
	}
	if (issues.length > 0) return { issues, steps: [] };
	const targets = nodes.map((node) => node.path);
	const steps = targets.map((target) => ({ action: "fetch", target }));
	for (const node of nodes) {
		if (node.state !== "fast-forward") continue;
		steps.push({ action: "fast-forward", target: node.path, from: node.head, to: node.target });
	}
	return { issues: [], steps };
}

function summarize(root) {
	const nodes = flattenPostOrder(root);
	const describe = (node) => ({
		path: node.path,
		name: node.name,
		branch: node.branch,
		head: node.head,
		indexPointer: node.pointer,
		target: node.target,
		expectedPointer: node.expectedPointer,
		upstream: node.upstream ? `${node.upstream.remote}/${node.upstream.branch}` : null,
		state: node.state,
	});
	const superNode = nodes.find((node) => node.isRoot);
	return {
		superproject: describe(superNode),
		submodules: nodes.filter((node) => !node.isRoot).map(describe),
	};
}

function short(oid) {
	return oid ? oid.slice(0, 12) : "none";
}

function writeHuman(report, stdout) {
	if (report.mode === "preview" && report.status === "planned") {
		stdout.write("sync preview (dry run; no refs, worktrees or history changed)\n");
		for (const node of [report.superproject, ...report.submodules]) {
			const label = node.path === "." ? "superproject" : `submodule ${node.path}`;
			stdout.write(`${label}: ${node.branch || "detached"} -> ${node.upstream || "no upstream"} (${node.state}; ${short(node.head)} -> ${short(node.target)})\n`);
		}
		stdout.write("proposed order for --apply:\n");
		report.steps.forEach((step, index) => stdout.write(`  ${index + 1}. ${step.action} ${step.target}\n`));
		return;
	}
	if (report.status === "blocked" || report.status === "failed") {
		stdout.write(`sync ${report.status}\n`);
		for (const issue of report.issues || []) stdout.write(`issue ${issue.code} ${issue.path}: ${issue.message}\n`);
		for (const result of report.results || []) {
			if (result.status === "failed") stdout.write(`failed ${result.action} ${result.target}: ${result.message || "git failed"}\n`);
			else if (result.status === "completed" && result.action === "fast-forward") stdout.write(`completed before failure ${result.action} ${result.target}: ${short(result.from)} -> ${short(result.to)} (not rolled back)\n`);
		}
		return;
	}
	if (report.mode === "apply") {
		stdout.write(`sync ${report.status}\n`);
		for (const result of report.results || []) stdout.write(`${result.status} ${result.action} ${result.target}\n`);
	}
}

function emit(report, options, io) {
	const stdout = io.stdout || process.stdout;
	if (options.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	else writeHuman(report, stdout);
}

export function runRepoSync(argv = [], io = {}) {
	const stdout = io.stdout || process.stdout;
	const stderr = io.stderr || process.stderr;
	const cwd = io.cwd || process.cwd();
	let options;
	try {
		options = parseArgs(argv);
	} catch (error) {
		stderr.write(`pi-agent-sync: ${error.message}\n`);
		return 2;
	}
	if (options.help) {
		stdout.write(HELP);
		return 0;
	}
	const rootResult = git(cwd, ["rev-parse", "--show-toplevel"]);
	if (rootResult.error || rootResult.status !== 0) {
		stderr.write(`pi-agent-sync: not inside a git worktree: ${errorText(rootResult)}\n`);
		return 1;
	}
	const rootPath = rootResult.stdout.trim();
	const root = inspectNode(rootPath, ".", true, null);
	const report = {
		mode: options.apply ? "apply" : "preview",
		status: "unknown",
		root: ".",
		...summarize(root),
		steps: [],
		issues: [],
		results: [],
	};
	const preflight = localIssues(root);
	if (preflight.length > 0) {
		report.status = "blocked";
		report.issues = preflight;
		Object.assign(report, summarize(root));
		emit(report, options, io);
		return 1;
	}
	if (!options.apply) {
		const plan = evaluatePlan(root);
		Object.assign(report, summarize(root));
		if (plan.issues.length > 0) {
			report.status = "blocked";
			report.issues = plan.issues;
			report.steps = [];
			emit(report, options, io);
			return 1;
		}
		report.status = "planned";
		report.steps = plan.steps;
		emit(report, options, io);
		return 0;
	}
	const nodes = flattenPostOrder(root);
	for (const node of nodes) {
		const fetched = git(node.absPath, [
			"fetch",
			"--no-tags",
			node.upstream.remote,
			`refs/heads/${node.upstream.branch}:${node.upstream.ref}`,
		]);
		if (fetched.error || fetched.status !== 0) {
			report.results.push({
				action: "fetch",
				target: node.path,
				status: "failed",
				message: errorText(fetched),
			});
			report.status = "failed";
			report.issues = [{ code: "fetch_failed", path: node.path, message: errorText(fetched) }];
			Object.assign(report, summarize(root));
			emit(report, options, io);
			return 1;
		}
		report.results.push({ action: "fetch", target: node.path, status: "completed" });
		const refreshed = git(node.absPath, ["rev-parse", "--verify", `${node.upstream.ref}^{commit}`]);
		node.target = refreshed.status === 0 ? refreshed.stdout.trim() : null;
	}
	const plan = evaluatePlan(root);
	Object.assign(report, summarize(root));
	report.steps = plan.steps;
	if (plan.issues.length > 0) {
		report.status = "blocked";
		report.issues = plan.issues;
		emit(report, options, io);
		return 1;
	}
	for (const step of plan.steps.filter((entry) => entry.action === "fast-forward")) {
		const node = nodes.find((entry) => entry.path === step.target);
		const merged = git(node.absPath, ["merge", "--ff-only", "--no-edit", node.target]);
		if (merged.error || merged.status !== 0) {
			const moved = report.results.filter((entry) => entry.action === "fast-forward" && entry.status === "completed");
			const rollbackNote = moved.length > 0 ? ` Already completed fast-forwards remain in place because this helper never resets or rewrites history: ${moved.map((entry) => entry.target).join(", ")}.` : "";
			report.results.push({
				action: "fast-forward",
				target: node.path,
				status: "failed",
				message: errorText(merged),
			});
			report.status = "failed";
			report.issues = [{ code: "fast_forward_failed", path: node.path, message: `${errorText(merged)}${rollbackNote}` }];
			const observed = inspectNode(rootPath, ".", true, null);
			evaluatePlan(observed);
			Object.assign(report, summarize(observed));
			emit(report, options, io);
			return 1;
		}
		report.results.push({
			action: "fast-forward",
			target: node.path,
			status: "completed",
			from: node.head,
			to: node.target,
		});
		node.head = node.target;
	}
	const after = inspectNode(rootPath, ".", true, null);
	const remaining = localIssues(after);
	Object.assign(report, summarize(after));
	if (remaining.length > 0) {
		report.status = "failed";
		report.issues = remaining;
		emit(report, options, io);
		return 1;
	}
	report.status = "synced";
	report.issues = [];
	report.steps = plan.steps;
	emit(report, options, io);
	return 0;
}
