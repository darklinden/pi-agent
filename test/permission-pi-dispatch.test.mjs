import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_PATH = resolve(ROOT, "third-party/pi-permission-rules/lib/rules.js");
const POLICY_PATH = resolve(ROOT, "assets/pi-permission.ts");
const probe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skip =
	probe.error?.code === "ENOENT"
		? "pi unavailable; real dispatch integration not verified"
		: probe.status === 0
			? false
			: `pi --version failed: ${probe.stderr || probe.error?.message || "unknown error"}`;

test("real pi dispatch through the permission hook", { skip, timeout: 60000 }, async (t) => {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const fixture = mkdtempSync(join(ROOT, "tmp/permission-pi-dispatch-"));
	const agentDir = join(fixture, "agent");
	const homeDir = join(fixture, "home");
	const workDir = join(fixture, "work");
	for (const dir of [agentDir, homeDir, workDir]) mkdirSync(dir, { recursive: true });
	const extensionPath = join(fixture, "probe-extension.ts");
	writeFileSync(
		extensionPath,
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

	const state = { value: "allowed", requests: [] };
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
		state.requests.push({
			url: request.url,
			lastRole: last?.role,
			toolNames: (payload.tools ?? []).map((entry) => entry.function?.name),
		});
		response.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		const id = "chatcmpl-policy-probe";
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
			send([{ index: 0, delta: { role: "assistant", content: "offline probe complete" }, finish_reason: null }]);
			send([{ index: 0, delta: {}, finish_reason: "stop" }], {
				prompt_tokens: 10,
				completion_tokens: 3,
				total_tokens: 13,
			});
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
								id: "call_policy_probe",
								type: "function",
								function: { name: "policy_probe", arguments: JSON.stringify({ value: state.value }) },
							},
						],
					},
					finish_reason: null,
				},
			]);
			send([{ index: 0, delta: {}, finish_reason: "tool_calls" }], {
				prompt_tokens: 10,
				completion_tokens: 5,
				total_tokens: 15,
			});
		}
		response.write("data: [DONE]\n\n");
		response.end();
	});
	await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	const port = server.address().port;
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify(
			{
				providers: {
					probe: {
						baseUrl: `http://127.0.0.1:${port}/v1`,
						api: "openai-completions",
						apiKey: "$PI_PROBE_TOKEN",
						models: [
							{
								id: "offline-probe",
								reasoning: false,
								input: ["text"],
								contextWindow: 4096,
								maxTokens: 512,
							},
						],
					},
				},
			},
			null,
			2,
		),
	);

	function prepareScenario({ value, rules, rulesName, logName }) {
		const rulesPath = join(fixture, rulesName);
		const logPath = join(fixture, logName);
		writeFileSync(rulesPath, JSON.stringify({ rules }, null, 2));
		state.value = value;
		state.requests = [];
		return { rulesPath, logPath };
	}

	function startPi(mode, { rulesPath, logPath }) {
		const modeArgs =
			mode === "json"
				? ["--mode", "json", "Call policy_probe once with the requested synthetic value."]
				: ["--mode", mode];
		return spawn(
			"pi",
			[
				"--agent-dir",
				agentDir,
				"--offline",
				"--no-session",
				"--no-extensions",
				"--no-skills",
				"--no-prompt-templates",
				"--no-themes",
				"--no-context-files",
				"--no-mcp",
				"--no-approve",
				"--extension",
				POLICY_PATH,
				"--extension",
				extensionPath,
				"--provider",
				"probe",
				"--model",
				"probe/offline-probe",
				"--thinking",
				"off",
				"--tools",
				"policy_probe",
				...modeArgs,
			],
			{
				cwd: workDir,
				env: {
					PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
					HOME: homeDir,
					PI_CODING_AGENT_DIR: agentDir,
					PI_PROBE_TOKEN: "offline-synthetic-token",
					PI_PROBE_LOG: logPath,
					PIA_PERMISSION_ENGINE: ENGINE_PATH,
					PIA_PERMISSION_RULES: rulesPath,
				},
				stdio: [mode === "rpc" ? "pipe" : "ignore", "pipe", "pipe"],
			},
		);
	}

	function monitorChild(child) {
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
			}, 15000);
			child.once("error", (error) => {
				clearTimeout(timer);
				rejectClose(error);
			});
			child.once("close", (code, signal) => {
				clearTimeout(timer);
				resolveClose({ code, signal, timedOut, stderr });
			});
		});
		return { closed };
	}

	function readDispatches(logPath) {
		return existsSync(logPath)
			? readFileSync(logPath, "utf8")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line))
			: [];
	}

	async function runScenario({ value, rules, rulesName, logName }) {
		const { rulesPath, logPath } = prepareScenario({ value, rules, rulesName, logName });
		const child = startPi("json", { rulesPath, logPath });
		const { closed: exit } = monitorChild(child);
		let stdout = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		const closed = await exit;
		assert.equal(closed.timedOut, false, `pi timed out: ${closed.stderr}`);
		assert.equal(closed.code, 0, `pi exit ${closed.code}/${closed.signal}: ${closed.stderr}`);
		const events = stdout
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		const dispatches = readDispatches(logPath);
		const results = events
			.filter((event) => event.type === "message_end" && event.message?.role === "toolResult")
			.map((event) => event.message);
		const finalTexts = events
			.filter((event) => event.type === "message_end" && event.message?.role === "assistant")
			.flatMap((event) => event.message.content)
			.filter((block) => block.type === "text")
			.map((block) => block.text);
		return { requests: structuredClone(state.requests), dispatches, results, finalTexts };
	}

	async function runRpcScenario({ value, rules, rulesName, logName, response, promptCount }) {
		const { rulesPath, logPath } = prepareScenario({ value, rules, rulesName, logName });
		const child = startPi("rpc", { rulesPath, logPath });
		const { closed } = monitorChild(child);
		let buffer = "";
		let settledCount = 0;
		const settleWaiters = [];
		const uiRequests = [];
		const toolResults = [];
		const assistantTexts = [];
		child.stdout.setEncoding("utf8");
		const handleRecord = (record) => {
			if (record.type === "extension_ui_request") {
				uiRequests.push(record);
				if (record.method === "select") {
					child.stdin.write(
						`${JSON.stringify({ type: "extension_ui_response", id: record.id, ...response })}\n`,
					);
				}
			}
			if (record.type === "message_end" && record.message?.role === "toolResult") {
				toolResults.push(record.message);
			}
			if (record.type === "message_end" && record.message?.role === "assistant") {
				for (const block of record.message.content) {
					if (block.type === "text") assistantTexts.push(block.text);
				}
			}
			if (record.type === "agent_settled") {
				settledCount += 1;
				for (let index = settleWaiters.length - 1; index >= 0; index -= 1) {
					if (settleWaiters[index].count <= settledCount) {
						settleWaiters.splice(index, 1)[0].resolve();
					}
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
				if (line.length > 0) handleRecord(JSON.parse(line));
			}
		});
		const waitForNextSettled = () =>
			new Promise((resolveWait, rejectWait) => {
				const waiter = { count: settledCount + 1, resolve: resolveWait };
				settleWaiters.push(waiter);
				closed.then(({ code, signal, timedOut, stderr }) => {
					const index = settleWaiters.indexOf(waiter);
					if (index >= 0) {
						settleWaiters.splice(index, 1);
						rejectWait(
							new Error(
								`pi RPC exited before agent_settled (${code}/${signal}, timeout=${timedOut}): ${stderr}`,
							),
						);
					}
				}, rejectWait);
			});
		for (let index = 0; index < promptCount; index += 1) {
			const settled = waitForNextSettled();
			child.stdin.write(
				`${JSON.stringify({
					id: `prompt-${index + 1}`,
					type: "prompt",
					message: "Call policy_probe once with the requested synthetic value.",
				})}\n`,
			);
			await settled;
		}
		child.stdin.end();
		const exit = await closed;
		assert.equal(exit.timedOut, false, `pi RPC timed out: ${exit.stderr}`);
		assert.equal(exit.code, 0, `pi RPC exit ${exit.code}/${exit.signal}: ${exit.stderr}`);
		const dispatches = readDispatches(logPath);
		return {
			requests: structuredClone(state.requests),
			prompts: uiRequests.filter((request) => request.method === "select"),
			notifications: uiRequests.filter((request) => request.method === "notify"),
			dispatches,
			results: toolResults,
			finalTexts: assistantTexts,
		};
	}

	const rpcAskRules = [
		{
			id: "real-pi-rpc-ask",
			tool: "policy_probe",
			match: "args",
			pattern: "ask",
			action: "ask",
			reason: "synthetic real-pi RPC ask",
		},
	];

	try {
		await t.test("an unmatched harmless tool executes once for real and returns its result to the model", async () => {
			const observed = await runScenario({ value: "allowed", rules: [], rulesName: "allowed.json", logName: "allowed.jsonl" });
			assert.equal(observed.requests.length, 2);
			assert.deepEqual(observed.requests[0], {
				url: "/v1/chat/completions",
				lastRole: "user",
				toolNames: ["policy_probe"],
			});
			assert.equal(observed.requests[1].lastRole, "tool");
			assert.deepEqual(observed.dispatches, [{ toolCallId: "call_policy_probe", value: "allowed" }]);
			assert.equal(observed.results.length, 1);
			assert.equal(observed.results[0].isError, false);
			assert.equal(observed.results[0].content[0].text, "probe executed: allowed");
			assert.deepEqual(observed.finalTexts, ["offline probe complete"]);
		});

		await t.test("a real deny returns a rule-tagged tool error and never executes the tool", async () => {
			const observed = await runScenario({
				value: "blocked",
				rulesName: "denied.json",
				logName: "denied.jsonl",
				rules: [
					{
						id: "real-pi-deny",
						tool: "policy_probe",
						match: "args",
						pattern: "blocked",
						action: "deny",
						reason: "synthetic real-pi deny",
					},
				],
			});
			assert.equal(observed.requests.length, 2);
			assert.equal(observed.requests[1].lastRole, "tool");
			assert.deepEqual(observed.dispatches, []);
			assert.equal(observed.results.length, 1);
			assert.equal(observed.results[0].isError, true);
			const message = observed.results[0].content[0].text;
			assert.ok(message.startsWith("pi-agent:"));
			assert.ok(message.includes("synthetic real-pi deny"));
			assert.ok(message.includes("[rule real-pi-deny]"));
			assert.deepEqual(observed.finalTexts, ["offline probe complete"]);
		});

		await t.test("a real unattended ask returns a refusal tool error and never executes the tool", async () => {
			const observed = await runScenario({
				value: "ask",
				rulesName: "ask.json",
				logName: "ask.jsonl",
				rules: [
					{
						id: "real-pi-ask",
						tool: "policy_probe",
						match: "args",
						pattern: "ask",
						action: "ask",
						reason: "synthetic real-pi ask",
					},
				],
			});
			assert.equal(observed.requests.length, 2);
			assert.equal(observed.requests[1].lastRole, "tool");
			assert.deepEqual(observed.dispatches, []);
			assert.equal(observed.results.length, 1);
			assert.equal(observed.results[0].isError, true);
			const message = observed.results[0].content[0].text;
			assert.ok(message.includes("needs approval but no interactive UI is available"));
			assert.ok(message.includes("synthetic real-pi ask"));
			assert.ok(message.includes("[rule real-pi-ask]"));
			assert.deepEqual(observed.finalTexts, ["offline probe complete"]);
		});

		await t.test("real pi RPC prompts for each identical call and Allow once executes only that call", async () => {
			const observed = await runRpcScenario({
				value: "ask",
				rules: rpcAskRules,
				rulesName: "rpc-allow.json",
				logName: "rpc-allow.jsonl",
				response: { value: "Allow once" },
				promptCount: 2,
			});
			assert.equal(observed.requests.length, 4);
			assert.equal(observed.prompts.length, 2);
			for (const prompt of observed.prompts) {
				assert.equal(prompt.method, "select");
				assert.deepEqual(prompt.options, ["Deny", "Allow once"]);
				assert.ok(prompt.title.includes("synthetic real-pi RPC ask"));
				assert.ok(prompt.title.includes('{"value":"ask"}'));
				assert.ok(prompt.title.endsWith("Allow this call?"));
			}
			assert.deepEqual(observed.notifications, []);
			assert.deepEqual(observed.dispatches, [
				{ toolCallId: "call_policy_probe", value: "ask" },
				{ toolCallId: "call_policy_probe", value: "ask" },
			]);
			assert.deepEqual(
				observed.results.map((result) => [result.isError, result.content[0].text]),
				[
					[false, "probe executed: ask"],
					[false, "probe executed: ask"],
				],
			);
			assert.deepEqual(observed.finalTexts, ["offline probe complete", "offline probe complete"]);
		});

		for (const [label, response] of [
			["rejection", { value: "Deny" }],
			["dismissal", { cancelled: true }],
		]) {
			await t.test(`real pi RPC ${label} blocks the call without executing the tool`, async () => {
				const observed = await runRpcScenario({
					value: "ask",
					rules: rpcAskRules,
					rulesName: `rpc-${label}.json`,
					logName: `rpc-${label}.jsonl`,
					response,
					promptCount: 1,
				});
				assert.equal(observed.requests.length, 2);
				assert.equal(observed.prompts.length, 1);
				assert.deepEqual(observed.prompts[0].options, ["Deny", "Allow once"]);
				assert.deepEqual(observed.notifications, []);
				assert.deepEqual(observed.dispatches, []);
				assert.equal(observed.results.length, 1);
				assert.equal(observed.results[0].isError, true);
				const message = observed.results[0].content[0].text;
				assert.ok(message.includes("not approved"));
				assert.ok(message.includes("synthetic real-pi RPC ask"));
				assert.ok(message.includes("[rule real-pi-rpc-ask]"));
				assert.deepEqual(observed.finalTexts, ["offline probe complete"]);
			});
		}
	} finally {
		await new Promise((resolveClose) => server.close(resolveClose));
	}
});
