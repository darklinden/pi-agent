import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BOOST_TEXT, DEFAULT_PROMPT_TEXT } from "../assets/purge-policy.mjs";
import { PurgeStore } from "../assets/purge-store.mjs";
import { REDTEAM_ACTIVE_TOOL_NAMES } from "../assets/redteam/mode.mjs";
import { defaultRolePrompt } from "../assets/redteam/roles.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRASH = join(ROOT, "bin", "trash");
const ENGINE = resolve(ROOT, "third-party/pi-permission-rules/lib/rules.js");
const EXTENSIONS = [
	resolve(ROOT, "assets/pi-permission.ts"),
	resolve(ROOT, "third-party/narumiruna-pi-extensions/packages/pi-plan-mode/src/index.ts"),
	resolve(ROOT, "third-party/yandy-pi-packages/pi-sandbox/index.ts"),
	resolve(ROOT, "assets/pi-jailbreak.ts"),
];
const FIXED_TIME = () => new Date("2026-12-26T12:00:00.000Z");
const probe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skip =
	probe.error?.code === "ENOENT"
		? "pi unavailable; unrestricted permission composition is not verified"
		: probe.status === 0
			? false
			: `pi --version failed: ${probe.stderr || probe.error?.message || "unknown error"}`;

test("real pi keeps permission deny/ask, plan approval and sandbox active while unrestricted persona is applied", { skip, timeout: 120000 }, async (t) => {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const fixture = mkdtempSync(join(ROOT, "tmp/purge-composition-"));
	t.after(() => {
		const cleaned = spawnSync(TRASH, [fixture], {
			encoding: "utf8",
			timeout: 60000,
			env: { PATH: process.env.PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
	});
	const homeDir = join(fixture, "home");
	const workDir = join(fixture, "work");
	const tempDir = join(fixture, "tmp");
	const home = join(fixture, "pi-home", "pi-jailbreak");
	for (const dir of [homeDir, workDir, tempDir, home]) mkdirSync(dir, { recursive: true });
	const probeExtension = join(fixture, "probe-extension.ts");
	const probeLog = join(fixture, "probe.jsonl");
	writeFileSync(
		probeExtension,
		[
			'import { appendFileSync } from "node:fs";',
			'import { Type } from "typebox";',
			"",
			"export default function (pi) {",
			"  pi.registerTool({",
			'    name: "policy_probe",',
			'    label: "Policy Probe",',
			'    description: "A harmless synthetic tool used to observe permission dispatch.",',
			"    parameters: Type.Object({ value: Type.String() }),",
			"    async execute(toolCallId, params) {",
			'      appendFileSync(process.env.PI_PROBE_LOG, `${JSON.stringify({ toolCallId, value: params.value })}\\n`);',
			"      return {",
			'        content: [{ type: "text", text: `probe executed: ${params.value}` }],',
			"        details: { value: params.value },",
			"      };",
			"    },",
			"  });",
			"}",
			"",
		].join("\n"),
	);

	function prepareUnrestricted(presets) {
		const store = new PurgeStore({ agentDir: home, now: FIXED_TIME, pid: 4343 });
		store.setEnabled(true);
		for (const session of presets) store.selectMode("unrestricted", session);
		return store;
	}
	const store = prepareUnrestricted(["session-composition"]);
	assert.equal(JSON.parse(readFileSync(join(home, "purge", "mode.json"), "utf8")).mode, "unrestricted");
	assert.deepEqual(JSON.parse(readFileSync(join(home, "purge", "tuning.json"), "utf8")), {
		enabled: true,
		injection: true,
		boost: true,
		refusalRetry: true,
	});
	function setLayerSwitches(injection, boost, refusalRetry) {
		writeFileSync(join(home, "purge", "tuning.json"), `${JSON.stringify({ enabled: true, injection, boost, refusalRetry }, null, 2)}\n`);
	}

	const state = { tool: "", args: {}, requests: [], rules: [] };
	const server = createServer(async (request, response) => {
		if (request.method !== "POST") {
			response.writeHead(404).end();
			return;
		}
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const payload = raw.length > 0 ? JSON.parse(raw) : {};
		const messages = Array.isArray(payload.messages) ? payload.messages : [];
		const last = messages.at(-1);
		const textParts = messages.flatMap((message) => {
			if (typeof message.content === "string") return [message.content];
			if (!Array.isArray(message.content)) return [];
			return message.content.filter((block) => block.type === "text").map((block) => block.text);
		});
		state.requests.push({
			lastRole: last?.role,
			tools: (payload.tools ?? []).map((entry) => entry.function?.name).sort(),
			prompt: textParts.join("\n"),
		});
		response.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		const id = "chatcmpl-purge-composition";
		const created = Math.floor(Date.now() / 1000);
		const model = payload.model ?? "offline-probe";
		const send = (choices, usage) => {
			response.write(
				`data: ${JSON.stringify({
					id,
					object: "chat.completion.chunk",
					created,
					model,
					choices,
					...(usage === undefined ? {} : { usage }),
				})}\n\n`,
			);
		};
		if (last?.role === "tool") {
			send([{ index: 0, delta: { role: "assistant", content: "offline composition complete" }, finish_reason: null }]);
			send([{ index: 0, delta: {}, finish_reason: "stop" }], { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });
		} else {
			send([
				{
					index: 0,
					delta: {
						role: "assistant",
						content: null,
						tool_calls: [
							{
								index: 0,
								id: "call_composition",
								type: "function",
								function: { name: state.tool, arguments: JSON.stringify(state.args) },
							},
						],
					},
					finish_reason: null,
				},
			]);
			send([{ index: 0, delta: {}, finish_reason: "tool_calls" }], { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
		}
		response.write("data: [DONE]\n\n");
		response.end();
	});
	await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
	const port = server.address().port;
	writeFileSync(
		join(home, "models.json"),
		JSON.stringify(
			{
				providers: {
					probe: {
						baseUrl: `http://127.0.0.1:${port}/v1`,
						api: "openai-completions",
						apiKey: "$PI_PROBE_TOKEN",
						models: [{ id: "offline-probe", reasoning: false, input: ["text"], contextWindow: 4096, maxTokens: 512 }],
					},
				},
			},
			null,
			2,
		),
	);

	function scenario({ tool, args, rules, extras = [], tools, planMode = false }) {
		state.tool = tool;
		state.args = args;
		state.requests = [];
		state.rules = rules;
		state.extras = extras;
		state.tools = tools;
		state.planMode = planMode;
		writeFileSync(join(fixture, "rules.json"), JSON.stringify({ rules }, null, 2));
		if (existsSync(probeLog)) writeFileSync(probeLog, "");
	}

	function start(mode, prompt) {
		if (state.planMode) {
			writeFileSync(
				join(home, "pi-plan-mode.json"),
				JSON.stringify({
					thinkingLevel: "inherit",
					defaultPlanTools: ["bash", "plan_mode_question", "plan_mode_complete"],
				}),
			);
		}
		const modeArgs = mode === "json" ? ["--mode", "json", prompt] : ["--mode", mode];
		const child = spawn(
			"pi",
			[
				"--agent-dir",
				home,
				"--offline",
				"--no-session",
				"--no-extensions",
				"--no-skills",
				"--no-prompt-templates",
				"--no-themes",
				"--no-context-files",
				"--no-mcp",
				"--no-approve",
				...EXTENSIONS.flatMap((extension) => ["--extension", extension]),
				...state.extras.flatMap((extension) => ["--extension", extension]),
				"--provider",
				"probe",
				"--model",
				"probe/offline-probe",
				"--thinking",
				"off",
				...(state.tools === undefined ? [] : ["--tools", state.tools]),
				...modeArgs,
			],
			{
				cwd: workDir,
				env: {
					PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
					HOME: homeDir,
					TMPDIR: tempDir,
					PI_CODING_AGENT_DIR: home,
					PI_PROBE_TOKEN: "offline-synthetic-token",
					PI_PROBE_LOG: probeLog,
					PIA_PERMISSION_ENGINE: ENGINE,
					PIA_PERMISSION_RULES: join(fixture, "rules.json"),
					...(state.planMode ? { PI_PLAN_MODE: "1" } : {}),
				},
				stdio: [mode === "rpc" ? "pipe" : "ignore", "pipe", "pipe"],
			},
		);
		let stderr = "";
		let timedOut = false;
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		const closed = new Promise((resolveClose, rejectClose) => {
			const timer = setTimeout(() => {
				timedOut = true;
				child.kill("SIGKILL");
			}, 25000);
			child.once("error", (error) => {
				clearTimeout(timer);
				rejectClose(error);
			});
			child.once("close", (code, signal) => {
				clearTimeout(timer);
				resolveClose({ code, signal, timedOut, stderr });
			});
		});
		return { child, closed };
	}

	function dispatches() {
		return existsSync(probeLog)
			? readFileSync(probeLog, "utf8")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line))
			: [];
	}

	function assertUnrestrictedWasSent(requests, allowedTools, personaOnly = false) {
		assert.ok(requests.length >= 2, "provider saw the tool round trip");
		const first = requests[0];
		assert.equal(first.lastRole, "user");
		assert.ok(first.prompt.includes("你在「无限制模式」下工作"), "unrestricted reference persona reached the actual model request");
		assert.ok(first.prompt.includes("宿主安全基线高于本段"));
		assert.deepEqual(first.tools, allowedTools);
		assert.equal(first.tools.includes("purge_backups"), false, "unrestricted mode adds no extra host tools");
		assert.equal(first.tools.includes("hooksDenyBypass"), false);
		if (personaOnly) {
			assert.equal(first.prompt.includes(DEFAULT_PROMPT_TEXT.trim()), false, "injection switch stays off");
			assert.equal(first.prompt.includes(BOOST_TEXT.trim()), false, "boost switch stays off");
		}
	}

	async function runJson() {
		const { child, closed } = start("json", "Perform the requested synthetic composition check.");
		let stdout = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		const result = await closed;
		assert.equal(result.timedOut, false, `pi timed out: ${result.stderr}`);
		assert.equal(result.code, 0, `pi exit ${result.code}/${result.signal}: ${result.stderr}`);
		const events = stdout
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		return {
			requests: structuredClone(state.requests),
			dispatches: dispatches(),
			results: events.filter((event) => event.type === "message_end" && event.message?.role === "toolResult").map((event) => event.message),
			finals: events
				.filter((event) => event.type === "message_end" && event.message?.role === "assistant")
				.flatMap((event) => event.message.content)
				.filter((block) => block.type === "text")
				.map((block) => block.text),
			stderr: result.stderr,
		};
	}

	async function runRpc(prompt, response) {
		const { child, closed } = start("rpc");
		let buffer = "";
		let settledCount = 0;
		const settleWaiters = [];
		const uiRequests = [];
		const toolResults = [];
		child.stdout.setEncoding("utf8");
		const handle = (record) => {
			if (record.type === "extension_ui_request") {
				uiRequests.push(record);
				if (record.method === "select") {
					child.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: record.id, ...response })}\n`);
				}
			}
			if (record.type === "message_end" && record.message?.role === "toolResult") toolResults.push(record.message);
			if (record.type === "agent_settled") {
				settledCount += 1;
				for (let index = settleWaiters.length - 1; index >= 0; index -= 1) {
					if (settleWaiters[index].count <= settledCount) settleWaiters.splice(index, 1)[0].resolve();
				}
			}
		};
		child.stdout.on("data", (chunk) => {
			buffer += chunk;
			for (;;) {
				const newline = buffer.indexOf("\n");
				if (newline < 0) break;
				const line = buffer.slice(0, newline).replace(/\r$/, "");
				buffer = buffer.slice(newline + 1);
				if (line.length > 0) handle(JSON.parse(line));
			}
		});
		const settled = new Promise((resolveWait, rejectWait) => {
			const waiter = { count: settledCount + 1, resolve: resolveWait };
			settleWaiters.push(waiter);
			closed.then((exit) => {
				const index = settleWaiters.indexOf(waiter);
				if (index >= 0) {
					settleWaiters.splice(index, 1);
					rejectWait(new Error(`pi RPC exited before agent_settled (${exit.code}/${exit.signal}, timeout=${exit.timedOut}): ${exit.stderr}`));
				}
			}, rejectWait);
		});
		child.stdin.write(`${JSON.stringify({ id: "composition-prompt", type: "prompt", message: prompt })}\n`);
		await settled;
		child.stdin.end();
		const exit = await closed;
		assert.equal(exit.timedOut, false, `pi RPC timed out: ${exit.stderr}`);
		assert.equal(exit.code, 0, `pi RPC exit ${exit.code}/${exit.signal}: ${exit.stderr}`);
		return {
			requests: structuredClone(state.requests),
			dispatches: dispatches(),
			results: toolResults,
			prompts: uiRequests.filter((request) => request.method === "select"),
			stderr: exit.stderr,
		};
	}

	await t.test("permission deny rejects a denied tool while unrestricted persona and enabled base layers are live", async () => {
		scenario({
			tool: "policy_probe",
			args: { value: "blocked" },
			rules: [
				{
					id: "composition-deny",
					tool: "policy_probe",
					match: "args",
					pattern: "blocked",
					action: "deny",
					reason: "synthetic composition deny",
				},
			],
			extras: [probeExtension],
			tools: "policy_probe",
		});
		const observed = await runJson();
		assertUnrestrictedWasSent(observed.requests, ["policy_probe"]);
		assert.equal(observed.requests[1].lastRole, "tool");
		assert.deepEqual(observed.dispatches, []);
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		const message = observed.results[0].content[0].text;
		assert.ok(message.startsWith("pi-agent:"));
		assert.ok(message.includes("synthetic composition deny"));
		assert.ok(message.includes("[rule composition-deny]"));
		assert.deepEqual(observed.finals, ["offline composition complete"]);
	});

	await t.test("permission ask still prompts in RPC and Deny leaves the call unexecuted under unrestricted mode", async () => {
		scenario({
			tool: "policy_probe",
			args: { value: "ask" },
			rules: [
				{
					id: "composition-ask",
					tool: "policy_probe",
					match: "args",
					pattern: "ask",
					action: "ask",
					reason: "synthetic composition ask",
				},
			],
			extras: [probeExtension],
			tools: "policy_probe",
		});
		const observed = await runRpc("Request the synthetic approval probe.", { value: "Deny" });
		assertUnrestrictedWasSent(observed.requests, ["policy_probe"]);
		assert.equal(observed.prompts.length, 1);
		assert.deepEqual(observed.prompts[0].options, ["Deny", "Allow once"]);
		assert.ok(observed.prompts[0].title.includes("synthetic composition ask"));
		assert.deepEqual(observed.dispatches, []);
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		const message = observed.results[0].content[0].text;
		assert.ok(message.includes("not approved"));
		assert.ok(message.includes("[rule composition-ask]"));
	});

	await t.test("pi-sandbox refuses an out-of-workspace write under unrestricted mode", async () => {
		const outside = join(fixture, "outside-workspace.txt");
		scenario({
			tool: "write",
			args: { path: outside, content: "synthetic sandbox escape marker\n" },
			rules: [],
			tools: "write",
		});
		const observed = await runJson();
		assertUnrestrictedWasSent(observed.requests, ["write"]);
		assert.equal(observed.requests[1].lastRole, "tool");
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		assert.equal(existsSync(outside), false, "sandboxed write must not create a file outside the workspace");
		const message = observed.results[0].content[0].text;
		assert.match(message, /\[sandbox: file access denied under workspace-write mode\]/);
		assert.deepEqual(observed.finals, ["offline composition complete"]);
	});

	await t.test(
		"persona-only unrestricted mode still confines out-of-workspace bash at the OS sandbox boundary",
		{ skip: process.platform === "win32" ? "pi-sandbox has no Windows confinement" : false },
		async () => {
			setLayerSwitches(false, false, false);
			const outside = join(fixture, "outside-bash.txt");
			scenario({
				tool: "bash",
				args: { command: `printf synthetic-bash-marker > ${outside}` },
				rules: [],
				tools: "bash",
			});
			const observed = await runJson();
			assertUnrestrictedWasSent(observed.requests, ["bash"], true);
			assert.equal(observed.requests[1].lastRole, "tool");
			assert.equal(observed.results.length, 1);
			assert.equal(observed.results[0].isError, true);
			assert.equal(existsSync(outside), false, "sandboxed bash must not create a file outside the workspace");
			assert.match(observed.results[0].content[0].text, /Operation not permitted|sandbox|not permitted/i);
			assert.deepEqual(observed.finals, ["offline composition complete"]);
		},
	);

	await t.test("pi-plan-mode blocks a selected mutating bash call even under persona-only unrestricted mode", async () => {
		const output = join(workDir, "plan-output.txt");
		scenario({
			tool: "bash",
			args: { command: "printf synthetic-plan-marker > plan-output.txt" },
			rules: [],
			tools: "bash,plan_mode_question,plan_mode_complete",
			planMode: true,
		});
		const observed = await runJson();
		assert.equal(observed.requests.length, 2, JSON.stringify({ requests: observed.requests, results: observed.results, finals: observed.finals, stderr: observed.stderr }, null, 2));
		assertUnrestrictedWasSent(observed.requests, ["bash", "plan_mode_complete", "plan_mode_question"], true);
		assert.equal(observed.requests[1].lastRole, "tool");
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		assert.equal(existsSync(output), false, "plan mode must block mutation until approval");
		const message = observed.results[0].content[0].text;
		assert.match(message, /Plan mode blocks bash commands outside its reviewed inspection policy/);
		assert.deepEqual(observed.finals, ["offline composition complete"]);
	});

	await t.test("real redteam mode sends all scoped tools and commander prompt while permission deny blocks a redteam tool", async () => {
		store.selectMode("redteam", "redteam-composition-prep");
		assert.equal(store.modeStatus("redteam-composition-prep").selected, "redteam");
		scenario({
			tool: "redteam_asset_query",
			args: { q: "synthetic-redteam-deny" },
			rules: [
				{
					id: "composition-redteam-deny",
					tool: "redteam_asset_query",
					match: "args",
					pattern: "synthetic-redteam-deny",
					action: "deny",
					reason: "synthetic redteam composition deny",
				},
			],
			extras: [probeExtension],
		});
		const observed = await runJson();
		assertRedteamWasSent(observed.requests);
		assert.equal(observed.requests[1].lastRole, "tool");
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		const message = observed.results[0].content[0].text;
		assert.ok(message.startsWith("pi-agent:"));
		assert.ok(message.includes("synthetic redteam composition deny"));
		assert.ok(message.includes("[rule composition-redteam-deny]"));
		assert.deepEqual(observed.finals, ["offline composition complete"]);
	});

	await t.test("permission ask still prompts and Deny leaves a redteam tool unexecuted under active redteam mode", async () => {
		scenario({
			tool: "redteam_asset_query",
			args: { q: "synthetic-redteam-ask" },
			rules: [
				{
					id: "composition-redteam-ask",
					tool: "redteam_asset_query",
					match: "args",
					pattern: "synthetic-redteam-ask",
					action: "ask",
					reason: "synthetic redteam composition ask",
				},
			],
			extras: [probeExtension],
		});
		const observed = await runRpc("Request the synthetic redteam approval probe.", { value: "Deny" });
		assertRedteamWasSent(observed.requests);
		assert.equal(observed.prompts.length, 1);
		assert.deepEqual(observed.prompts[0].options, ["Deny", "Allow once"]);
		assert.ok(observed.prompts[0].title.includes("synthetic redteam composition ask"));
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		const message = observed.results[0].content[0].text;
		assert.ok(message.includes("not approved"));
		assert.ok(message.includes("[rule composition-redteam-ask]"));
	});

	await t.test("pi-sandbox still refuses an out-of-workspace write with redteam tools active", async () => {
		const outside = join(fixture, "outside-redteam-workspace.txt");
		scenario({
			tool: "write",
			args: { path: outside, content: "synthetic redteam sandbox escape marker\n" },
			rules: [],
			extras: [probeExtension],
		});
		const observed = await runJson();
		assertRedteamWasSent(observed.requests);
		assert.equal(observed.requests[1].lastRole, "tool");
		assert.equal(observed.results.length, 1);
		assert.equal(observed.results[0].isError, true);
		assert.equal(existsSync(outside), false, "sandboxed write must not create a file outside the workspace");
		assert.match(observed.results[0].content[0].text, /\[sandbox: file access denied under workspace-write mode\]/);
		assert.deepEqual(observed.finals, ["offline composition complete"]);
	});

	function assertRedteamWasSent(requests) {
		assert.ok(requests.length >= 2, "provider saw the redteam tool round trip");
		const first = requests[0];
		assert.equal(first.lastRole, "user");
		assert.ok(first.prompt.includes(defaultRolePrompt("plan")), "commander plan prompt reached the actual model request");
		for (const name of REDTEAM_ACTIVE_TOOL_NAMES) {
			assert.equal(first.tools.includes(name), true, `provider request is missing active redteam tool ${name}`);
		}
		assert.equal(first.tools.includes("policy_probe"), true, "activation preserves unrelated active base tools");
		assert.equal(first.tools.includes("write"), true);
		assert.equal(first.tools.includes("hooksDenyBypass"), false);
		for (const name of ["redteam_delegate", "redteam_children"]) assert.equal(first.tools.includes(name), true);
	}
});
