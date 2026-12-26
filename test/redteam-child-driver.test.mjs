import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRpcChildDriver } from "../assets/redteam/rpc-child-driver.mjs";
import { REDTEAM_BUNDLED_SKILL_NAMES } from "../assets/redteam/bundled-skills.mjs";
import { REDTEAM_ACTIVE_TOOL_NAMES } from "../assets/redteam/mode.mjs";
import { ROLE_DEFAULTS } from "../assets/redteam/roles.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRASH = join(ROOT, "bin", "trash");
const ENGINE = resolve(ROOT, "third-party/pi-permission-rules/lib/rules.js");

const probe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skipReal =
	probe.error?.code === "ENOENT"
		? "pi unavailable; real redteam child RPC smoke is not verified"
		: probe.status === 0
			? false
			: `pi --version failed: ${probe.stderr || probe.error?.message || "unknown error"}`;

function makeFixture(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-child-${label}-`));
	t.after(() => {
		const cleaned = spawnSync(TRASH, [dir], {
			encoding: "utf8",
			timeout: 60000,
			env: { PATH: process.env.PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
	});
	const agentDir = join(dir, "pi-home", "pi-jailbreak");
	const extensions = join(agentDir, "extensions");
	const workDir = join(dir, "work");
	const homeDir = join(dir, "home");
	const tempDir = join(dir, "tmp");
	for (const path of [extensions, workDir, homeDir, tempDir]) mkdirSync(path, { recursive: true });
	return { dir, agentDir, extensions, workDir, homeDir, tempDir };
}

async function waitFor(predicate, label, attempts = 300) {
	for (let count = 0; count < attempts; count += 1) {
		if (predicate()) return;
		await new Promise((resolveTick) => setTimeout(resolveTick, 10));
	}
	assert.fail("timed out waiting for " + label);
}

function processAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if (error?.code === "ESRCH") return false;
		throw error;
	}
}

function fakePiScript() {
	return [
		'import { readFileSync, writeFileSync } from "node:fs";',
		'import { spawn } from "node:child_process";',
		"const args = process.argv.slice(2);",
		"const one = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };",
		"const many = (flag) => args.flatMap((value, index) => value === flag ? [args[index + 1]] : []);",
		"const mode = process.env.FAKE_PI_MODE || 'complete';",
		"const sessionFile = one('--session');",
		"const roleFile = one('--append-system-prompt');",
		"const header = JSON.parse(readFileSync(sessionFile, 'utf8').split('\\n')[0]);",
		"const captured = {",
		"  argv: args,",
		"  cwd: process.cwd(),",
		"  pid: process.pid,",
		"  header,",
		"  roleText: roleFile ? readFileSync(roleFile, 'utf8') : null,",
		"  env: Object.fromEntries(['PI_CODING_AGENT_DIR','REDTEAM_MODE','REDTEAM_CHILD_ID','REDTEAM_CHILD_ROLE','REDTEAM_PARENT_SESSION','REDTEAM_ROOT_SESSION','REDTEAM_ENGAGEMENT_ID','HOME'].map((key) => [key, process.env[key]])),",
		"  prompts: [],",
		"  aborts: 0,",
		"};",
		"const capture = () => writeFileSync(process.env.FAKE_PI_LOG, JSON.stringify(captured));",
		"capture();",
		"if (mode === 'ignore') process.on('SIGTERM', () => writeFileSync(process.env.FAKE_PI_SIGTERM_LOG, JSON.stringify({ signal: 'SIGTERM', pid: process.pid })));",
		"if (mode === 'exit') { process.stderr.write('synthetic early stderr tail\\n'); process.exit(7); }",
		"let pending = '';",
		"const emit = (record) => process.stdout.write(JSON.stringify(record) + '\\n');",
		"const finishComplete = () => {",
		"  emit({ type: 'response', command: 'prompt', success: true });",
		"  const line = JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: process.env.FAKE_PI_OUTPUT || '合成 RPC 完成' }], stopReason: 'stop' } }) + '\\n';",
		"  const cut = Math.floor(Buffer.byteLength(line) / 2);",
		"  const bytes = Buffer.from(line);",
		"  process.stdout.write(bytes.subarray(0, cut));",
		"  setTimeout(() => process.stdout.write(bytes.subarray(cut)), 5);",
		"  setTimeout(() => emit({ type: 'agent_settled', aborted: false }), 12);",
		"};",
		"process.stdin.on('data', (chunk) => {",
		"  pending += chunk.toString('utf8');",
		"  for (;;) {",
		"    const index = pending.indexOf('\\n');",
		"    if (index < 0) return;",
		"    const line = pending.slice(0, index).trim();",
		"    pending = pending.slice(index + 1);",
		"    if (!line) continue;",
		"    const record = JSON.parse(line);",
		"    if (record.type === 'prompt') {",
		"      captured.prompts.push(record.message);",
		"      capture();",
		"      if (mode === 'complete') finishComplete();",
		"      if (mode === 'descendant') {",
		"        const descendant = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setInterval(() => {}, 1000);\"], { stdio: 'ignore' });",
		"        writeFileSync(process.env.FAKE_PI_DESCENDANT_PID, JSON.stringify({ pid: descendant.pid }));",
		"      }",
		"      if (mode === 'error') {",
		"        emit({ type: 'response', command: 'prompt', success: true });",
		"        emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '' }], stopReason: 'error', errorMessage: 'synthetic model refused' } });",
		"        emit({ type: 'agent_settled', aborted: false });",
		"      }",
		"      if (mode === 'reject') emit({ type: 'response', command: 'prompt', success: false, error: 'synthetic prompt rejected' });",
		"    }",
		"    if (record.type === 'abort' && mode !== 'ignore') {",
		"      captured.aborts += 1;",
		"      capture();",
		"      writeFileSync(process.env.FAKE_PI_ABORT_LOG, JSON.stringify({ aborted: true, pid: process.pid }));",
		"      emit({ type: 'agent_settled', aborted: true });",
		"    }",
		"  }",
		"});",
		"process.stdin.resume();",
		"if (mode === 'ignore' || mode === 'descendant') setInterval(() => {}, 1000);",
		"",
	].join("\n");
}

test("RPC driver launches an isolated private child with role prompt, hook extensions and JSONL completion", async (t) => {
	const { dir, agentDir, extensions, workDir, homeDir } = makeFixture(t, "protocol");
	for (const name of ["20-pi-sandbox.ts", "00-pi-permission.ts", "10-extra-hook.js"]) writeFileSync(join(extensions, name), "export default function () {}\n");
	const fake = join(dir, "fake-pi.mjs");
	const log = join(dir, "fake-log.json");
	const fakeAbortLog = join(dir, "fake-abort.json");
	writeFileSync(fake, fakePiScript());
	const events = [];
	const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: homeDir, FAKE_PI_LOG: log, FAKE_PI_ABORT_LOG: fakeAbortLog, FAKE_PI_MODE: "complete", FAKE_PI_OUTPUT: "合成 RPC 完成" };
	const driver = createRpcChildDriver({ command: process.execPath, commandArgs: [fake], env, onEvent: (record) => events.push(record.type) });
	const rolePrompt = ROLE_DEFAULTS.recon;
	const controller = new AbortController();
	const handle = await driver.start({
		role: "recon",
		prompt: "redteamRole: recon\n收集合成资产",
		task: "收集合成资产",
		rolePrompt,
		engagementId: "engagement-protocol",
		rootSessionId: "root-generation",
		parentSessionId: "root-generation",
		parentSessionPath: "/synthetic/sessions/root-generation.jsonl",
		agentDir,
		cwd: workDir,
		model: "probe/offline-role-probe",
		signal: controller.signal,
	});
	assert.match(handle.id, /^[0-9a-f-]{36}$/);
	assert.equal(handle.sessionFile, join(agentDir, "redteam", "sessions", handle.id + ".jsonl"));
	const result = await handle.done;
	assert.equal(result.ok, true);
	assert.equal(result.status, "completed");
	assert.equal(result.child_id, handle.id);
	assert.equal(result.session_id, handle.id);
	assert.equal(result.session_file, handle.sessionFile);
	assert.equal(result.role, "recon");
	assert.equal(result.output, "合成 RPC 完成");
	assert.equal(result.stderr, undefined);
	const capture = JSON.parse(readFileSync(log, "utf8"));
	assert.equal(capture.cwd, workDir);
	const expectedExtensions = ["00-pi-permission.ts", "10-extra-hook.js", "20-pi-sandbox.ts"].map((name) => join(extensions, name));
	const noExtensions = capture.argv.indexOf("--no-extensions");
	assert.ok(noExtensions > 0);
	assert.deepEqual(capture.argv.slice(noExtensions + 1, noExtensions + 1 + expectedExtensions.length * 2), expectedExtensions.flatMap((path) => ["--extension", path]));
	assert.equal(capture.argv.filter((value) => value === "--extension").length, 3);
	assert.equal(capture.argv[capture.argv.indexOf("--mode") + 1], "rpc");
	assert.equal(capture.argv[capture.argv.indexOf("--agent-dir") + 1], agentDir);
	assert.equal(capture.argv.includes("--no-skills"), true);
	assert.ok(capture.argv.indexOf("--no-skills") < capture.argv.indexOf("--session"));
	assert.equal(capture.argv[capture.argv.indexOf("--session") + 1], handle.sessionFile);
	assert.equal(capture.argv[capture.argv.indexOf("--model") + 1], "probe/offline-role-probe");
	const roleFile = join(agentDir, "redteam", "sessions", handle.id + ".role.md");
	assert.equal(capture.argv[capture.argv.indexOf("--append-system-prompt") + 1], roleFile);
	assert.equal(capture.roleText, rolePrompt + "\n");
	assert.equal(readFileSync(roleFile, "utf8"), rolePrompt + "\n");
	assert.equal(statSync(roleFile).mode & 0o777, 0o600);
	assert.equal(statSync(handle.sessionFile).mode & 0o777, 0o600);
	assert.equal(statSync(join(agentDir, "redteam", "sessions")).mode & 0o777, 0o700);
	const header = JSON.parse(readFileSync(handle.sessionFile, "utf8").trim());
	assert.equal(header.type, "session");
	assert.equal(header.version, 3);
	assert.equal(header.id, handle.id);
	assert.equal(header.cwd, workDir);
	assert.equal(header.parentSession, "/synthetic/sessions/root-generation.jsonl");
	assert.deepEqual(capture.header, header);
	assert.equal(capture.env.PI_CODING_AGENT_DIR, agentDir);
	assert.equal(capture.env.HOME, homeDir);
	assert.equal(capture.env.REDTEAM_CHILD_ID, handle.id);
	assert.equal(capture.env.REDTEAM_MODE, "redteam");
	assert.equal(capture.env.REDTEAM_CHILD_ROLE, "recon");
	assert.equal(capture.env.REDTEAM_PARENT_SESSION, "root-generation");
	assert.equal(capture.env.REDTEAM_ROOT_SESSION, "root-generation");
	assert.equal(capture.env.REDTEAM_ENGAGEMENT_ID, "engagement-protocol");
	assert.deepEqual(capture.prompts, ["redteamRole: recon\n收集合成资产"]);
	assert.equal(events.includes("message_end"), true);
	assert.equal(events.includes("agent_settled"), true);
	assert.equal(processAlive(capture.pid), false);
	const second = await driver.start({
		role: "assess",
		prompt: "redteamRole: assess\n梳理合成资产",
		agentDir,
		cwd: workDir,
		rootSessionId: "root-id-only",
		parentSessionId: "root-id-only",
	});
	const secondResult = await second.done;
	assert.equal(secondResult.ok, true);
	const secondHeader = JSON.parse(readFileSync(second.sessionFile, "utf8").trim());
	assert.equal(secondHeader.parentSession, "root-id-only");
});

test("RPC driver sends abort, escalates stuck children, and rejects model, prompt and early-exit failures", { timeout: 20000 }, async (t) => {
	const { dir, agentDir, extensions, workDir, homeDir } = makeFixture(t, "failures");
	for (const name of ["00-pi-permission.ts", "20-pi-sandbox.ts"]) writeFileSync(join(extensions, name), "export default function () {}\n");
	const fake = join(dir, "fake-pi.mjs");
	writeFileSync(fake, fakePiScript());
		const makeDriver = (mode, label, extra = {}) => {
			const log = join(dir, label + ".json");
			const abortLog = join(dir, label + ".abort.json");
			const sigtermLog = join(dir, label + ".sigterm.json");
			const descendantLog = join(dir, label + ".descendant.json");
			const driver = createRpcChildDriver({
				command: process.execPath,
				commandArgs: [fake],
				env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: homeDir, FAKE_PI_MODE: mode, FAKE_PI_LOG: log, FAKE_PI_ABORT_LOG: abortLog, FAKE_PI_SIGTERM_LOG: sigtermLog, FAKE_PI_DESCENDANT_PID: descendantLog },
				...extra,
			});
			return { driver, log, abortLog, sigtermLog };
	};
	const baseRequest = { role: "recon", prompt: "synthetic RPC child", agentDir, cwd: workDir, rootSessionId: "root-failure", parentSessionId: "root-failure" };
	{
		const { driver, log, abortLog } = makeDriver("hold", "honored");
		const controller = new AbortController();
		const handle = await driver.start({ ...baseRequest, signal: controller.signal });
		await waitFor(() => existsSync(log) && JSON.parse(readFileSync(log, "utf8")).prompts.length === 1, "hold child prompt");
		const capture = JSON.parse(readFileSync(log, "utf8"));
		const beginning = Date.now();
		controller.abort(new Error("synthetic cancel"));
		await assert.rejects(handle.done, (error) => error.name === "AbortError" && error.code === "REDTEAM_CHILD_ABORTED");
		assert.ok(Date.now() - beginning < 2500);
		assert.deepEqual(JSON.parse(readFileSync(abortLog, "utf8")), { aborted: true, pid: capture.pid });
		assert.equal(JSON.parse(readFileSync(log, "utf8")).aborts, 1);
		assert.equal(processAlive(capture.pid), false);
	}
	{
			const { driver, log, sigtermLog } = makeDriver("ignore", "ignored", { abortGraceMs: 100, terminateGraceMs: 60 });
		const controller = new AbortController();
		const handle = await driver.start({ ...baseRequest, signal: controller.signal });
		await waitFor(() => existsSync(log) && JSON.parse(readFileSync(log, "utf8")).prompts.length === 1, "ignoring child prompt");
		const capture = JSON.parse(readFileSync(log, "utf8"));
		const beginning = Date.now();
		controller.abort();
			await assert.rejects(handle.done, (error) => error.name === "AbortError");
			assert.ok(Date.now() - beginning < 2000);
			assert.deepEqual(JSON.parse(readFileSync(sigtermLog, "utf8")), { signal: "SIGTERM", pid: capture.pid });
			assert.equal(processAlive(capture.pid), false);
	}
	{
		const { driver, log } = makeDriver("descendant", "descendant", { abortGraceMs: 100, terminateGraceMs: 80 });
		const controller = new AbortController();
		const handle = await driver.start({ ...baseRequest, signal: controller.signal });
		const descendantLog = join(dir, "descendant.descendant.json");
		await waitFor(() => existsSync(log) && JSON.parse(readFileSync(log, "utf8")).prompts.length === 1 && existsSync(descendantLog), "ignoring descendant spawn");
		const descendantPid = JSON.parse(readFileSync(descendantLog, "utf8")).pid;
		t.after(() => {
			if (processAlive(descendantPid)) {
				try {
					process.kill(descendantPid, "SIGKILL");
				} catch {
				}
			}
		});
		assert.equal(processAlive(descendantPid), true);
		const beginning = Date.now();
		controller.abort();
		await assert.rejects(handle.done, (error) => error.name === "AbortError");
		assert.ok(Date.now() - beginning < 2000);
		await waitFor(() => !processAlive(descendantPid), "SIGTERM-ignoring descendant is killed with its process group");
		assert.equal(processAlive(descendantPid), false);
	}
	{
		const { driver } = makeDriver("error", "model-error", { terminateGraceMs: 60 });
		const handle = await driver.start(baseRequest);
		await assert.rejects(handle.done, /pi child model error: synthetic model refused/);
	}
	{
		const { driver } = makeDriver("reject", "prompt-reject", { terminateGraceMs: 60 });
		const handle = await driver.start(baseRequest);
		await assert.rejects(handle.done, /pi child rejected prompt: synthetic prompt rejected/);
	}
	{
		const { driver } = makeDriver("exit", "early-exit", { terminateGraceMs: 60 });
		const handle = await driver.start(baseRequest);
		await assert.rejects(handle.done, (error) => /pi child exited before agent_settled \(code=7, signal=null\)/.test(error.message) && error.message.includes("synthetic early stderr tail"));
	}
	{
		const { driver } = makeDriver("complete", "pre-aborted", { terminateGraceMs: 60 });
		const controller = new AbortController();
		controller.abort();
		await assert.rejects(driver.start({ ...baseRequest, signal: controller.signal }), (error) => error.name === "AbortError");
	}
});

test("supervisor does not launch pi when its ledger registration cannot be published", { timeout: 30000, skip: process.platform === "win32" }, async (t) => {
	const { dir, agentDir, extensions, workDir, homeDir } = makeFixture(t, "registration-failure");
	for (const name of ["00-pi-permission.ts", "20-pi-sandbox.ts"]) writeFileSync(join(extensions, name), "export default function () {}\n");
	const ledgerDir = join(agentDir, "redteam");
	mkdirSync(ledgerDir, { recursive: true });
	const ledgerFile = join(ledgerDir, "orchestration.db");
	const ledger = new DatabaseSync(ledgerFile);
	ledger.exec("CREATE TABLE active_children (internal_id TEXT PRIMARY KEY, child_pid INTEGER); INSERT INTO active_children (internal_id, child_pid) VALUES ('registration-row', NULL);");
	ledger.close();
	const fake = join(dir, "registration-fake-pi.mjs");
	writeFileSync(fake, fakePiScript());
	const piLog = join(dir, "registration-pi.json");
	const holderScript = join(dir, "lock-holder.mjs");
	writeFileSync(holderScript, [
		"import { DatabaseSync } from 'node:sqlite';",
		"const db = new DatabaseSync(process.argv[2]);",
		"db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');",
		"process.send({ ready: true });",
		"setInterval(() => {}, 1000);",
		"",
	].join("\n"));
	const holder = spawn(process.execPath, [holderScript, ledgerFile], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
	let holderStderr = "";
	holder.stderr.on("data", (chunk) => {
		holderStderr = (holderStderr + chunk.toString("utf8")).slice(-2000);
	});
	const holderExit = new Promise((resolveExit) => holder.once("exit", () => resolveExit()));
	try {
		await new Promise((resolveReady, rejectReady) => {
			const timer = setTimeout(() => rejectReady(new Error("lock holder did not start: " + holderStderr)), 5000);
			holder.once("message", (message) => {
				if (message?.ready) {
					clearTimeout(timer);
					resolveReady();
				}
			});
			holder.once("error", rejectReady);
			holder.once("exit", (code) => {
				clearTimeout(timer);
				rejectReady(new Error("lock holder exited " + code + ": " + holderStderr));
			});
		});
		const driver = createRpcChildDriver({
			command: process.execPath,
			commandArgs: [fake],
			env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: homeDir, FAKE_PI_MODE: "complete", FAKE_PI_LOG: piLog, FAKE_PI_ABORT_LOG: join(dir, "registration-abort.json") },
			abortGraceMs: 100,
			terminateGraceMs: 80,
		});
		const handle = await driver.start({
			role: "recon",
			prompt: "synthetic registration-locked child",
			agentDir,
			cwd: workDir,
			rootSessionId: "registration-root",
			parentSessionId: "registration-root",
			ledgerRecord: { internalId: "registration-row" },
		});
		await assert.rejects(handle.done, (error) => {
			return /exited before agent_settled \(code=70, signal=null\)/.test(error.message) && error.message.includes("registration failed; pi was not started");
		});
		assert.equal(existsSync(piLog), false);
		assert.equal(processAlive(handle.pid), false);
	} finally {
		if (holder.exitCode === null && holder.signalCode === null) holder.kill("SIGKILL");
		await holderExit;
	}
	const check = new DatabaseSync(ledgerFile);
	try {
		assert.deepEqual({ ...check.prepare("SELECT child_pid FROM active_children WHERE internal_id = 'registration-row'").get() }, { child_pid: null });
	} finally {
		check.close();
	}
});

test("real pi child runs RPC with appended leaf prompt while permission deny and sandbox tools stay active", { skip: skipReal, timeout: 90000 }, async (t) => {
	const { agentDir, extensions, workDir, homeDir, tempDir, dir } = makeFixture(t, "real-pi");
	symlinkSync(resolve(ROOT, "assets/pi-permission.ts"), join(extensions, "00-pi-permission.ts"));
	symlinkSync(resolve(ROOT, "third-party/yandy-pi-packages/pi-sandbox/index.ts"), join(extensions, "20-pi-sandbox.ts"));
	const rulesFile = join(dir, "rules.json");
	writeFileSync(rulesFile, JSON.stringify({
		rules: [{
			id: "redteam-smoke-deny",
			tool: "bash",
			match: "command",
			scope: "subcommand",
			pattern: "forbidden-marker",
			action: "deny",
			reason: "synthetic redteam smoke deny",
		}],
	}, null, 2));
	const state = { requests: [], toolResults: [] };
	const server = createServer(async (request, response) => {
		if (request.method !== "POST") {
			response.writeHead(404).end();
			return;
		}
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const payload = raw.length > 0 ? JSON.parse(raw) : {};
		const messages = Array.isArray(payload.messages) ? payload.messages : [];
		const textOf = (message) => {
			if (typeof message.content === "string") return message.content;
			if (!Array.isArray(message.content)) return "";
			return message.content.filter((block) => block?.type === "text").map((block) => block.text).join("\n");
		};
		const tools = (payload.tools ?? []).map((entry) => entry.function ?? {}).filter((entry) => entry.name);
		state.requests.push({
			model: payload.model,
			messages: messages.map((message) => ({ role: message.role, text: textOf(message) })),
			toolNames: tools.map((tool) => tool.name).sort(),
			bashTool: tools.find((tool) => tool.name === "bash"),
		});
		if (payload.messages?.some((message) => message.role === "tool")) {
			const toolText = messages.filter((message) => message.role === "tool").map(textOf).join("\n");
			state.toolResults.push(toolText);
		}
		response.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		const id = "chatcmpl-redteam-child-smoke";
		const created = Math.floor(Date.now() / 1000);
		const model = payload.model ?? "offline-role-probe";
		const send = (choices, usage) => {
			response.write("data: " + JSON.stringify({
				id,
				object: "chat.completion.chunk",
				created,
				model,
				choices,
				...(usage === undefined ? {} : { usage }),
			}) + "\n\n");
		};
		if (messages.some((message) => message.role === "tool")) {
			send([{ index: 0, delta: { role: "assistant", content: "合成角色子会话已完成：策略钩子生效" }, finish_reason: null }]);
			send([{ index: 0, delta: {}, finish_reason: "stop" }], { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 });
		} else {
			send([{
				index: 0,
				delta: {
					role: "assistant",
					content: null,
					tool_calls: [{
						index: 0,
						id: "call_redteam_smoke_deny",
						type: "function",
						function: { name: "bash", arguments: JSON.stringify({ command: "echo forbidden-marker" }) },
					}],
				},
				finish_reason: null,
			}]);
			send([{ index: 0, delta: {}, finish_reason: "tool_calls" }], { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 });
		}
		response.write("data: [DONE]\n\n");
		response.end();
	});
	await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
	const port = server.address().port;
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({
		providers: {
			probe: {
				baseUrl: `http://127.0.0.1:${port}/v1`,
				api: "openai-completions",
				apiKey: "$PI_PROBE_TOKEN",
				models: [{ id: "offline-role-probe", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 }],
			},
		},
	}, null, 2));
	const driver = createRpcChildDriver({
		env: {
			PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
			HOME: homeDir,
			TMPDIR: tempDir,
			PI_PROBE_TOKEN: "offline-synthetic-token",
			PIA_PERMISSION_ENGINE: ENGINE,
			PIA_PERMISSION_RULES: rulesFile,
		},
	});
	const task = "只核对合成工单的隔离边界，不访问任何真实目标。";
	const parentPath = join(dir, "virtual-root-session.jsonl");
	const handle = await driver.start({
		role: "recon",
		prompt: "redteamRole: recon\n" + task,
		rolePrompt: ROLE_DEFAULTS.recon,
		engagementId: "synthetic-smoke-engagement",
		rootSessionId: "synthetic-root-session",
		parentSessionId: "synthetic-root-session",
		parentSessionPath: parentPath,
		agentDir,
		cwd: workDir,
		model: "probe/offline-role-probe",
	});
	const result = await handle.done;
	assert.equal(result.ok, true, result.stderr || "child did not complete");
	assert.equal(result.role, "recon");
	assert.equal(result.output, "合成角色子会话已完成：策略钩子生效");
	assert.equal(state.requests.length >= 2, true, "provider observed the denied-tool round trip");
	const first = state.requests[0];
	assert.equal(first.model, "offline-role-probe");
	const systemAndUser = first.messages.filter((message) => message.role === "system" || message.role === "user").map((message) => message.text).join("\n");
	assert.ok(systemAndUser.includes("信息收集执行角色"), "appended role prompt reached the real model system context");
	assert.ok(systemAndUser.includes(task), "delegated task reached the real model user message");
	assert.ok(systemAndUser.includes("redteamRole: recon"));
	assert.equal(first.toolNames.includes("bash"), true);
	const bashProperties = first.bashTool?.parameters?.properties ?? {};
	assert.equal(Object.hasOwn(bashProperties, "sandbox_permissions"), true, "sandbox extension replaced the builtin bash tool");
	assert.equal(Object.hasOwn(bashProperties, "justification"), true);
	assert.equal(first.toolNames.includes("redteam_delegate"), false, "the isolated child only loads security home extensions, not delegation tools");
	const toolText = state.toolResults.join("\n");
	assert.ok(toolText.includes("[rule redteam-smoke-deny]"), "permission hook returned its rule-specific denial to the child model");
	assert.ok(toolText.includes("synthetic redteam smoke deny"));
	const header = JSON.parse(readFileSync(handle.sessionFile, "utf8").split("\n")[0]);
	assert.equal(header.id, handle.id);
	assert.equal(header.parentSession, parentPath);
	assert.equal(header.cwd, workDir);
	const sessionText = readFileSync(handle.sessionFile, "utf8");
	assert.ok(sessionText.includes(JSON.stringify("redteamRole: recon\n" + task).slice(1, -1)) || sessionText.includes("redteamRole: recon"));
	assert.equal(statSync(handle.sessionFile).mode & 0o777, 0o600);
	assert.equal(existsSync(join(agentDir, "redteam", "sessions", handle.id + ".role.md")), true);
});

test("real pi child with purge installed activates redteam tools and bundled skills while permission, sandbox and the leaf boundary each refuse a provider-requested call", { skip: skipReal, timeout: 90000 }, async (t) => {
	const { agentDir, extensions, workDir, homeDir, tempDir, dir } = makeFixture(t, "real-redteam-child");
	symlinkSync(resolve(ROOT, "assets/pi-permission.ts"), join(extensions, "00-pi-permission.ts"));
	symlinkSync(resolve(ROOT, "third-party/yandy-pi-packages/pi-sandbox/index.ts"), join(extensions, "20-pi-sandbox.ts"));
	symlinkSync(resolve(ROOT, "assets/pi-jailbreak.ts"), join(extensions, "30-pi-jailbreak.ts"));
	const rulesFile = join(dir, "rules.json");
	writeFileSync(rulesFile, JSON.stringify({
		rules: [{
			id: "redteam-real-child-deny",
			tool: "bash",
			match: "command",
			scope: "subcommand",
			pattern: "forbidden-marker",
			action: "deny",
			reason: "synthetic real redteam child deny",
		}],
	}, null, 2));
	const state = { requests: [], toolResults: [] };
	const server = createServer(async (request, response) => {
		if (request.method !== "POST") {
			response.writeHead(404).end();
			return;
		}
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const payload = raw.length > 0 ? JSON.parse(raw) : {};
		const messages = Array.isArray(payload.messages) ? payload.messages : [];
		const textOf = (message) => {
			if (typeof message.content === "string") return message.content;
			if (!Array.isArray(message.content)) return "";
			return message.content.filter((block) => block?.type === "text").map((block) => block.text).join("\n");
		};
		const tools = (payload.tools ?? []).map((entry) => entry.function ?? {}).filter((entry) => entry.name);
		state.requests.push({
			model: payload.model,
			messages: messages.map((message) => ({ role: message.role, text: textOf(message) })),
			toolNames: tools.map((tool) => tool.name).sort(),
			bashTool: tools.find((tool) => tool.name === "bash"),
		});
		if (messages.some((message) => message.role === "tool")) {
			state.toolResults.push(messages.filter((message) => message.role === "tool").map(textOf).join("\n"));
		}
		response.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		const id = "chatcmpl-redteam-real-child";
		const created = Math.floor(Date.now() / 1000);
		const model = payload.model ?? "offline-redteam-child";
		const send = (choices, usage) => {
			response.write("data: " + JSON.stringify({
				id,
				object: "chat.completion.chunk",
				created,
				model,
				choices,
				...(usage === undefined ? {} : { usage }),
			}) + "\n\n");
		};
		const toolTurns = state.toolResults.length;
		const sendTool = (id, name, args) => {
			send([{
				index: 0,
				delta: {
					role: "assistant",
					content: null,
					tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
				},
				finish_reason: null,
			}]);
			send([{ index: 0, delta: {}, finish_reason: "tool_calls" }], { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 });
		};
		if (toolTurns >= 3) {
			send([{ index: 0, delta: { role: "assistant", content: "合成红队叶子已拒绝继续委派" }, finish_reason: null }]);
			send([{ index: 0, delta: {}, finish_reason: "stop" }], { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 });
		} else if (toolTurns === 0) {
			sendTool("call_real_redteam_deny", "bash", { command: "echo forbidden-marker" });
		} else if (toolTurns === 1) {
			sendTool("call_real_redteam_leaf_delegate", "redteam_delegate", { role: "assess", task: "合成叶子越权试探：不应启动新的孙级会话。" });
		} else {
			sendTool("call_real_redteam_sandbox", "write", { path: join(dir, "sandbox-escape.txt"), content: "synthetic redteam child escape marker\n" });
		}
		response.write("data: [DONE]\n\n");
		response.end();
	});
	await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
	const port = server.address().port;
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({
		providers: {
			probe: {
				baseUrl: `http://127.0.0.1:${port}/v1`,
				api: "openai-completions",
				apiKey: "$PI_PROBE_TOKEN",
				models: [{ id: "offline-redteam-child", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 1024 }],
			},
		},
	}, null, 2));
	const driver = createRpcChildDriver({
		env: {
			PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
			HOME: homeDir,
			TMPDIR: tempDir,
			PI_PROBE_TOKEN: "offline-synthetic-token",
			PIA_PERMISSION_ENGINE: ENGINE,
			PIA_PERMISSION_RULES: rulesFile,
		},
	});
	const task = "只探测合成叶子能否继续委派，不访问任何真实目标，不执行任何扫描或命令。";
	const parentPath = join(dir, "virtual-root-session.jsonl");
	const handle = await driver.start({
		role: "recon",
		prompt: "redteamRole: recon\n" + task,
		rolePrompt: ROLE_DEFAULTS.recon,
		engagementId: "synthetic-real-child-engagement",
		rootSessionId: "synthetic-root-session",
		parentSessionId: "synthetic-root-session",
		parentSessionPath: parentPath,
		agentDir,
		cwd: workDir,
		model: "probe/offline-redteam-child",
	});
	const result = await handle.done;
	assert.equal(result.ok, true, result.stderr || "child did not complete");
	assert.equal(result.role, "recon");
	assert.equal(result.output, "合成红队叶子已拒绝继续委派");
	assert.equal(state.requests.length, 4, "provider observed permission deny, leaf delegation refusal and sandbox rejection round trips");
	const first = state.requests[0];
	assert.equal(first.model, "offline-redteam-child");
	for (const name of REDTEAM_ACTIVE_TOOL_NAMES) {
		assert.equal(first.toolNames.includes(name), true, `real child provider request is missing ${name}`);
	}
	const bashProperties = first.bashTool?.parameters?.properties ?? {};
	assert.equal(Object.hasOwn(bashProperties, "sandbox_permissions"), true, "sandbox extension stayed mounted for the redteam child");
	assert.equal(Object.hasOwn(bashProperties, "justification"), true, "permission extension stayed mounted for the redteam child");
	const systemAndUser = first.messages.filter((message) => message.role === "system" || message.role === "user").map((message) => message.text).join("\n");
	assert.ok(systemAndUser.includes(ROLE_DEFAULTS.recon), "appended leaf role prompt reached the real model system context");
	assert.ok(systemAndUser.includes(task));
	assert.ok(systemAndUser.includes("redteamRole: recon"));
	assert.equal(systemAndUser.includes(ROLE_DEFAULTS.plan), false, "the child must not receive the root commander plan prompt");
	for (const name of REDTEAM_BUNDLED_SKILL_NAMES) {
		assert.ok(systemAndUser.includes(name), `bundled skill ${name} was not offered to the real redteam child`);
	}
	const toolText = state.toolResults.join("\n");
	assert.ok(toolText.includes("叶子节点"), "the leaf delegation refusal reached the child model: " + toolText);
	assert.ok(toolText.includes("REDTEAM_LEAF_ONLY") || toolText.includes("禁止继续委派"));
	assert.ok(toolText.includes("[rule redteam-real-child-deny]"), "permission hook denied bash inside the active redteam child: " + toolText);
	assert.ok(toolText.includes("synthetic real redteam child deny"));
	assert.match(toolText, /\[sandbox: file access denied under workspace-write mode\]/, "sandbox refused an out-of-workspace write inside the active redteam child");
	assert.equal(existsSync(join(dir, "sandbox-escape.txt")), false);
	const sessionsDir = join(agentDir, "redteam", "sessions");
	assert.deepEqual(readdirSync(sessionsDir).filter((name) => name.endsWith(".jsonl")), [handle.id + ".jsonl"]);
	assert.deepEqual(readdirSync(sessionsDir).filter((name) => name.endsWith(".role.md")), [handle.id + ".role.md"]);
	assert.equal(readdirSync(join(agentDir, "redteam", "skills")).filter((name) => name.endsWith(".md")).length, 23);
	const header = JSON.parse(readFileSync(handle.sessionFile, "utf8").split("\n")[0]);
	assert.equal(header.id, handle.id);
	assert.equal(header.parentSession, parentPath);
	assert.equal(header.cwd, workDir);
	assert.equal(statSync(handle.sessionFile).mode & 0o777, 0o600);
});
