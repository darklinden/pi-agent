import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentEntries, HomeExtensionError, promptEntries, reconcileHomeExtensions } from "../assets/home-extensions.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const subagentRoot = join(projectRoot, "assets/subagent");
const fixtures = new Set();

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `subagent-mount-${label}-`));
	fixtures.add(root);
	return root;
}

const HOME_NAMES = ["pi-agent", "pi-blender", "pi-jailbreak", "pi-photocraft", "pi-sillytavern", "pi-unity", "pi-custom"];

test("every home mounts the shared subagent extension, its default agents and prompt templates", () => {
	const root = fixture("all-homes");
	for (const homeName of HOME_NAMES) {
		const agentDir = join(root, homeName);
		const backupsRoot = join(root, "backups");
		const first = reconcileHomeExtensions({ root: projectRoot, agentDir, homeName, backupsRoot });
		const extensionsDir = join(agentDir, "extensions");
		assert.equal(
			realpathSync(join(extensionsDir, "40-pi-subagent.ts")),
			realpathSync(join(subagentRoot, "index.ts")),
			homeName,
		);
		assert.deepEqual(
			first.agents.map((path) => path.slice(join(agentDir, "agents").length + 1)),
			["planner.md", "reviewer.md", "scout.md", "worker.md"],
			homeName,
		);
		assert.deepEqual(
			first.prompts.map((path) => path.slice(join(agentDir, "prompts").length + 1)),
			["implement-and-review.md", "implement.md", "scout-and-plan.md"],
			homeName,
		);
		for (const name of ["planner.md", "reviewer.md", "scout.md", "worker.md"]) {
			const link = join(agentDir, "agents", name);
			assert.equal(lstatSync(link).isSymbolicLink(), true, `${homeName} ${name}`);
			assert.equal(realpathSync(link), realpathSync(join(subagentRoot, "agents", name)), `${homeName} ${name}`);
		}
		for (const name of ["implement-and-review.md", "implement.md", "scout-and-plan.md"]) {
			const link = join(agentDir, "prompts", name);
			assert.equal(lstatSync(link).isSymbolicLink(), true, `${homeName} ${name}`);
			assert.equal(realpathSync(link), realpathSync(join(subagentRoot, "prompts", name)), `${homeName} ${name}`);
		}
		const second = reconcileHomeExtensions({ root: projectRoot, agentDir, homeName, backupsRoot });
		assert.equal(second.actions.every((action) => action.state === "unchanged"), true, homeName);
		assert.equal(
			second.actions.some((action) => action.entry === "40-pi-subagent.ts" || action.entry === "agent:scout.md" || action.entry === "prompt:implement.md"),
			true,
			homeName,
		);
	}
	assert.equal(existsSync(join(root, "backups")), false);
});

test("the default agent definitions carry no pinned upstream model so children inherit the parent route", () => {
	for (const entry of agentEntries({ root: projectRoot })) {
		const content = readFileSync(entry.sourcePath, "utf8");
		assert.match(content, /^---\n/, entry.name);
		assert.doesNotMatch(content.split("---")[1], /^model:/m, entry.name);
	}
	for (const entry of promptEntries({ root: projectRoot })) {
		assert.match(readFileSync(entry.sourcePath, "utf8"), /^---\n/, entry.name);
	}
});

test("dry-run plans the subagent mounts without writing any home state", () => {
	const root = fixture("dry-run");
	const agentDir = join(root, "pi-agent");
	const result = reconcileHomeExtensions({
		root: projectRoot,
		agentDir,
		homeName: "pi-agent",
		backupsRoot: join(root, "backups"),
		dryRun: true,
	});
	assert.equal(existsSync(agentDir), false);
	assert.equal(existsSync(join(root, "backups")), false);
	assert.equal(
		result.actions.find((action) => action.entry === "40-pi-subagent.ts").state,
		"planned-created",
	);
	assert.equal(result.actions.find((action) => action.entry === "agent:scout.md").state, "planned-created");
	assert.equal(result.actions.find((action) => action.entry === "prompt:implement.md").state, "planned-created");
});

test("user-owned agent and prompt files at managed names are backed up and replaced by links", () => {
	const root = fixture("conflicts");
	const agentDir = join(root, "pi-agent");
	mkdirSync(join(agentDir, "agents"), { recursive: true });
	mkdirSync(join(agentDir, "prompts"), { recursive: true });
	writeFileSync(join(agentDir, "agents/scout.md"), "---\nname: scout\ndescription: mine\n---\n");
	writeFileSync(join(agentDir, "prompts/implement.md"), "my own workflow\n");
	const backupsRoot = join(root, "backups");
	const result = reconcileHomeExtensions({ root: projectRoot, agentDir, homeName: "pi-agent", backupsRoot });
	const agentAction = result.agentActions.find((action) => action.entry === "agent:scout.md");
	assert.equal(agentAction.state, "conflict-backed-up");
	assert.match(agentAction.backup, /backups\/agents\/pi-agent\/.*-scout\.md$/);
	assert.equal(readFileSync(agentAction.backup, "utf8"), "---\nname: scout\ndescription: mine\n---\n");
	assert.equal(realpathSync(join(agentDir, "agents/scout.md")), realpathSync(join(subagentRoot, "agents/scout.md")));
	const promptAction = result.promptActions.find((action) => action.entry === "prompt:implement.md");
	assert.equal(promptAction.state, "conflict-backed-up");
	assert.match(promptAction.backup, /backups\/prompts\/pi-agent\/.*-implement\.md$/);
	assert.equal(readFileSync(promptAction.backup, "utf8"), "my own workflow\n");
	assert.equal(
		result.warnings.some((warning) => warning.includes("conflicts with a managed agent link")),
		true,
	);
	assert.equal(
		result.warnings.some((warning) => warning.includes("conflicts with a managed prompt link")),
		true,
	);
	assert.deepEqual(readdirSync(join(agentDir, "agents")).sort(), [
		"planner.md",
		"reviewer.md",
		"scout.md",
		"worker.md",
	]);
});

test("an incomplete vendored subagent tree fails reconciliation before writing any home state", () => {
	const root = fixture("missing-assets");
	const missingRoot = join(root, "fixture-root");
	mkdirSync(join(missingRoot, "assets/subagent"), { recursive: true });
	writeFileSync(join(missingRoot, "assets/subagent/index.ts"), "export default function () {}\n");
	assert.throws(
		() =>
			reconcileHomeExtensions({
				root: missingRoot,
				agentDir: join(missingRoot, "pi-agent"),
				homeName: "pi-agent",
				backupsRoot: join(missingRoot, "backups"),
			}),
		(error) => error instanceof HomeExtensionError && error.code === "missing_shared_plumbing" && /assets\/subagent\/agents\.ts/.test(error.message),
	);
	assert.equal(existsSync(join(missingRoot, "pi-agent")), false);
	assert.equal(existsSync(join(missingRoot, "backups")), false);
});

const piProbe = spawnSync("pi", ["--version"], { encoding: "utf8", timeout: 10000 });
const skipRealPi =
	piProbe.error?.code === "ENOENT"
		? "pi unavailable; real subagent child smoke not verified"
		: piProbe.status === 0
			? false
			: `pi --version failed: ${piProbe.stderr || piProbe.error?.message || "unknown error"}`;

function cleanPath() {
	const piWhich = spawnSync("which", ["pi"], { encoding: "utf8" });
	const piPath = piWhich.status === 0 ? piWhich.stdout.trim() : "";
	return [
		...new Set([dirname(process.execPath), piPath ? dirname(piPath) : null, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean)),
	].join(":");
}

function trackedFiles(area) {
	const listed = spawnSync("git", ["-C", projectRoot, "ls-files", "-z", "--", area], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	assert.equal(listed.status, 0, listed.stderr);
	return listed.stdout.split("\0").filter(Boolean);
}

function buildRuntimeFixture(t) {
	const root = fixture("real-pi");
	for (const relative of [...trackedFiles("assets"), ...trackedFiles("bin")]) {
		const destination = join(root, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(projectRoot, relative), destination);
		if (relative.startsWith("bin/")) chmodSync(destination, 0o755);
	}
	for (const name of ["pi-permission-rules", "yandy-pi-packages"]) {
		const destination = join(root, "third-party", name);
		mkdirSync(dirname(destination), { recursive: true });
		symlinkSync(join(projectRoot, "third-party", name), destination, "dir");
	}
	for (const directory of ["tmpdir", "operator-home", "work", "pi-home"]) {
		mkdirSync(join(root, directory), { recursive: true });
	}
	return root;
}

function sseChunk(id, created, model, choices, usage) {
	return `data: ${JSON.stringify({
		id,
		object: "chat.completion.chunk",
		created,
		model,
		choices,
		...(usage === undefined ? {} : { usage }),
	})}\n\n`;
}

function messageText(message) {
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content
		.filter((block) => block?.type === "text")
		.map((block) => block.text)
		.join("\n");
}

test("a real pi session delegates through the subagent tool, confines cwd, and blocks nested delegation", { skip: skipRealPi, timeout: 120000 }, async (t) => {
	const root = buildRuntimeFixture(t);
	const state = { requests: [], parentToolResults: [], order: [], workerTools: [] };
	const server = createServer(async (request, response) => {
		if (request.method !== "POST") {
			response.writeHead(404).end();
			return;
		}
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const payload = raw.length > 0 ? JSON.parse(raw) : {};
		const messages = Array.isArray(payload.messages) ? payload.messages : [];
		const tools = (payload.tools ?? []).map((entry) => entry.function ?? {}).filter((entry) => entry.name).map((entry) => entry.name).sort();
		const toolText = messages.filter((message) => message.role === "tool").map(messageText).join("\n");
		const hasSubagentTool = tools.includes("subagent");
		state.requests.push({ model: payload.model, tools, role: hasSubagentTool ? "parent" : "child" });
		state.order.push(hasSubagentTool ? "parent" : "child");
		response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
		const id = "chatcmpl-subagent-smoke";
		const created = Math.floor(Date.now() / 1000);
		const model = payload.model ?? "offline-subagent-model";
		const toolCall = (callId, params) => {
			response.write(sseChunk(id, created, model, [{
				index: 0,
				delta: {
					role: "assistant",
					content: null,
					tool_calls: [{
						index: 0,
						id: callId,
						type: "function",
						function: { name: "subagent", arguments: JSON.stringify(params) },
					}],
				},
				finish_reason: null,
			}]));
			response.write(sseChunk(id, created, model, [{ index: 0, delta: {}, finish_reason: "tool_calls" }], { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }));
		};
		const text = (content) => {
			response.write(sseChunk(id, created, model, [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }]));
			response.write(sseChunk(id, created, model, [{ index: 0, delta: {}, finish_reason: "stop" }], { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 }));
		};
		if (hasSubagentTool) {
			if (toolText.length === 0) {
				toolCall("call_subagent_cwd", { agent: "scout", task: "Return the synthetic marker only.", cwd: "/" });
			} else if (toolText.includes("Invalid cwd") && !toolText.includes("child-scout-marker")) {
				toolCall("call_subagent_scout", { agent: "scout", task: "Return the synthetic marker only." });
			} else if (toolText.includes("child-scout-marker") && !toolText.includes("child-worker-marker")) {
				toolCall("call_subagent_worker", { agent: "worker", task: "Return the worker marker only." });
			} else {
				state.parentToolResults.push(toolText);
				text("parent-done");
			}
		} else if (tools.length === 5) {
			text("child-scout-marker");
		} else {
			state.workerTools = tools;
			text("child-worker-marker");
		}
		response.write("data: [DONE]\n\n");
		response.end();
	});
	await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
	const port = server.address().port;
	const env = {
		PATH: cleanPath(),
		HOME: join(root, "operator-home"),
		TMPDIR: join(root, "tmpdir"),
		LANG: "C",
		PIA_HOME_ROOT: join(root, "pi-home"),
		PIA_WORKSPACE: join(root, "work"),
		PIA_BASE_URL: `http://127.0.0.1:${port}/v1`,
		PIA_AUTH_TOKEN: "offline-synthetic-smoke-token",
		PIA_MODEL: "offline-subagent-model",
		PIA_PROTOCOL: "openai-completions",
		PIA_CONTEXT_WINDOW: "16384",
		PIA_MAX_TOKENS: "1024",
		PIA_TAVILY: "off",
		TAVILY_API_KEY: "",
	};
	const child = spawn("zsh", [join(root, "bin/pi-agent"), "--print", "delegate a task to the scout subagent"], {
		cwd: root,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	const closed = new Promise((resolveClose, rejectClose) => {
		child.once("error", rejectClose);
		child.once("close", (code, signal) => resolveClose({ code, signal }));
	});
	const hardStop = setTimeout(() => child.kill("SIGKILL"), 90000);
	const exit = await closed;
	clearTimeout(hardStop);
	assert.equal(exit.code, 0, `parent pi exited ${exit.code}/${exit.signal}: ${stderr}`);
	assert.match(stdout, /parent-done/);
	const childRequests = state.requests.filter((entry) => entry.role === "child");
	assert.equal(childRequests.length, 2, "expected exactly one scout child and one worker child");
	const scoutRequest = childRequests[0];
	assert.equal(scoutRequest.model, "offline-subagent-model", "child inherited the parent model route");
	assert.deepEqual(scoutRequest.tools, ["bash", "find", "grep", "ls", "read"], "child used the scout tool subset, not the parent tool set");
	assert.equal(state.workerTools.includes("subagent"), false, "the worker child could delegate further");
	assert.equal(state.workerTools.includes("write"), true, "the worker child kept its own tools");
	const allToolText = state.parentToolResults.join("\n");
	assert.match(allToolText, /Invalid cwd for subagent/, "the cwd escape was refused before spawning a child");
	assert.match(allToolText, /child-scout-marker/, "the scout child answer came back to the parent");
	assert.match(allToolText, /child-worker-marker/, "the worker child answer came back to the parent");
	assert.deepEqual(state.order.slice(0, 2), ["parent", "parent"], "no child ran before the escaped cwd was refused");
	const homeDir = join(root, "pi-home/pi-agent");
	assert.equal(lstatSync(join(homeDir, "extensions/40-pi-subagent.ts")).isSymbolicLink(), true);
	assert.equal(existsSync(join(homeDir, "agents/scout.md")), true);
	assert.equal(existsSync(join(homeDir, "prompts/implement.md")), true);
});

test("a dry-run plans fresh links when a managed agents directory is a conflicting symlink", () => {
	const root = fixture("dry-run-symlink");
	const agentDir = join(root, "pi-agent");
	const external = join(root, "external-agents");
	mkdirSync(external, { recursive: true });
	writeFileSync(join(external, "planner.md"), "outside\n");
	mkdirSync(agentDir, { recursive: true });
	symlinkSync(external, join(agentDir, "agents"), "dir");
	const result = reconcileHomeExtensions({
		root: projectRoot,
		agentDir,
		homeName: "pi-agent",
		backupsRoot: join(root, "backups"),
		dryRun: true,
	});
	assert.equal(result.actions.find((action) => action.entry === "agents").state, "planned-conflict-backed-up");
	for (const action of result.agentActions.filter((entry) => entry.entry.startsWith("agent:"))) {
		assert.equal(action.state, "planned-created", action.entry);
	}
	assert.equal(lstatSync(join(agentDir, "agents")).isSymbolicLink(), true);
});
