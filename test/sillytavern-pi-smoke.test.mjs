import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const probe = spawnSync("pi", ["--version"], {
	encoding: "utf8",
	env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
	timeout: 10000,
});
const skip =
	probe.error?.code === "ENOENT"
		? "pi unavailable; real SillyTavern smoke not verified"
		: probe.status === 0
			? false
			: `pi --version failed: ${probe.stderr || probe.error?.message || "unknown error"}`;
const piPath = spawnSync("which", ["pi"], { encoding: "utf8" }).stdout.trim();
const cleanPath = [
	...new Set(
		[dirname(process.execPath), piPath ? dirname(piPath) : null, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].filter(Boolean),
	),
].join(":");

function buildSmokeFixture() {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const fixture = mkdtempSync(join(ROOT, "tmp/sillytavern-pi-smoke-"));
	for (const relative of [
		"bin/pi-agent",
		"bin/trash",
		"bin/pi-sillytavern",
		"assets/prepare-home.mjs",
		"assets/trash-roots.mjs",
		"assets/home-extensions.mjs",
		"assets/pi-permission.ts",
		"assets/pi-tps.ts",
		"assets/permission-rules.json",
		"assets/global-AGENTS.md",
		"assets/pi-sillytavern.ts",
		"assets/sillytavern-extension.mjs",
		"assets/sillytavern-commands.mjs",
		"assets/sillytavern-presets.mjs",
		"assets/sillytavern-bootstrap.mjs",
	]) {
		const destination = join(fixture, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(ROOT, relative), destination);
	}
	cpSync(join(ROOT, "assets/subagent"), join(fixture, "assets/subagent"), { recursive: true });
	cpSync(join(ROOT, "assets/plan-mode"), join(fixture, "assets/plan-mode"), { recursive: true });
	for (const relative of ["pi-permission-rules", "yandy-pi-packages"]) {
		const destination = join(fixture, "third-party", relative);
		mkdirSync(dirname(destination), { recursive: true });
		symlinkSync(join(ROOT, "third-party", relative), destination, "dir");
	}
	for (const directory of ["tmpdir", "operator-home", "work", "fixtures"]) {
		mkdirSync(join(fixture, directory), { recursive: true });
	}
	return fixture;
}

function smokeDocument() {
	return {
		preset_name: "Benign macOS smoke preset",
		temperature: 0.65,
		openai_max_tokens: 640,
		openai_max_context: 4096,
		top_p: 0.8,
		top_k: 40,
		top_a: 0.1,
		min_p: 0.05,
		frequency_penalty: 0.2,
		presence_penalty: 0.3,
		repetition_penalty: 1.1,
		seed: 12345,
		prompts: [
			{
				identifier: "main",
				name: "Main",
				role: "system",
				content: "Synthetic macOS smoke guidance: answer with the offline marker.",
				enabled: true,
			},
			{
				identifier: "style",
				name: "Style",
				role: "user",
				content: "Keep the synthetic smoke reply brief.",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100000,
				order: [
					{ identifier: "main", enabled: true },
					{ identifier: "style", enabled: true },
				],
			},
		],
	};
}

function joinedContent(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
		.join("\n");
}

function systemContent(payload) {
	return (payload.messages ?? [])
		.filter((message) => message.role === "system")
		.map((message) => joinedContent(message.content))
		.join("\n");
}

test("real pi through pi-sillytavern injects the active preset and applies only the two real overrides across pause and resume", { skip, timeout: 90000 }, async (t) => {
	const fixture = buildSmokeFixture();
	t.after(() => {
		const result = spawnSync(join(ROOT, "bin/trash"), [fixture], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr || result.error?.message || `exit ${result.status}`);
	});
	const presetPath = join(fixture, "fixtures", "benign-macos-smoke.json");
	writeFileSync(presetPath, `${JSON.stringify(smokeDocument(), null, 2)}\n`);
	const requests = [];
	const server = createServer(async (request, response) => {
		if (request.method !== "POST") {
			response.writeHead(404).end();
			return;
		}
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const payload = raw.length > 0 ? JSON.parse(raw) : {};
		requests.push({ url: request.url, payload });
		response.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
		});
		const id = "chatcmpl-sillytavern-smoke";
		const created = Math.floor(Date.now() / 1000);
		const model = payload.model ?? "offline-synthetic-model";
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
		send([{ index: 0, delta: { role: "assistant", content: "offline synthetic smoke complete" }, finish_reason: null }]);
		send([{ index: 0, delta: {}, finish_reason: "stop" }], {
			prompt_tokens: 12,
			completion_tokens: 4,
			total_tokens: 16,
		});
		response.write("data: [DONE]\n\n");
		response.end();
	});
	await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	t.after(async () => {
		await new Promise((resolveClose) => server.close(resolveClose));
	});
	const port = server.address().port;
	const home = join(fixture, "pi-home");
	const child = spawn(
		"zsh",
		[
			join(fixture, "bin/pi-sillytavern"),
			"--mode",
			"rpc",
			"--offline",
			"--no-session",
			"--no-skills",
			"--no-prompt-templates",
			"--no-themes",
			"--no-context-files",
			"--no-mcp",
			"--no-approve",
			"--thinking",
			"off",
		],
		{
			cwd: fixture,
			env: {
				PATH: cleanPath,
				HOME: join(fixture, "operator-home"),
				TMPDIR: join(fixture, "tmpdir"),
				LANG: "C",
				PIA_HOME_ROOT: home,
				PIA_WORKSPACE: join(fixture, "work"),
				PIA_BASE_URL: `http://127.0.0.1:${port}/v1`,
				PIA_AUTH_TOKEN: "offline-synthetic-smoke-token",
				PIA_MODEL: "offline-synthetic-model",
				PIA_PROTOCOL: "openai-completions",
				PIA_CONTEXT_WINDOW: "8192",
				PIA_MAX_TOKENS: "2048",
				PIA_TAVILY: "off",
				TAVILY_API_KEY: "",
				PIA_SILLYTAVERN_PRESET: presetPath,
			},
			stdio: ["pipe", "pipe", "pipe"],
		},
	);
	const records = [];
	const plainLines = [];
	const waiters = [];
	let stderr = "";
	let stdoutBuffer = "";
	let exitInfo;
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		child.kill("SIGKILL");
	}, 70000);
	const closed = new Promise((resolveClose, rejectClose) => {
		child.once("error", (error) => {
			clearTimeout(timer);
			rejectClose(error);
		});
		child.once("close", (code, signal) => {
			clearTimeout(timer);
			exitInfo = { code, signal, timedOut, stderr };
			for (const waiter of waiters.splice(0)) {
				clearTimeout(waiter.timer);
				waiter.reject(new Error(`pi exited before ${waiter.label} (${code}/${signal}, timeout=${timedOut}): ${stderr}`));
			}
			resolveClose(exitInfo);
		});
	});
	const checkWaiters = () => {
		for (let index = waiters.length - 1; index >= 0; index -= 1) {
			if (!waiters[index].predicate()) continue;
			const [waiter] = waiters.splice(index, 1);
			clearTimeout(waiter.timer);
			waiter.resolve();
		}
	};
	const handleLine = (line) => {
		if (line.length === 0) return;
		let record;
		try {
			record = JSON.parse(line);
		} catch {
			plainLines.push(line);
			return;
		}
		records.push(record);
		checkWaiters();
	};
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk) => {
		stdoutBuffer += chunk;
		for (;;) {
			const newline = stdoutBuffer.indexOf("\n");
			if (newline < 0) break;
			const line = stdoutBuffer.slice(0, newline).replace(/\r$/, "");
			stdoutBuffer = stdoutBuffer.slice(newline + 1);
			handleLine(line);
		}
	});
	const waitFor = (predicate, label, timeout = 30000) => {
		if (predicate()) return Promise.resolve();
		return new Promise((resolveWait, rejectWait) => {
			const waiter = { predicate, label, resolve: resolveWait, reject: rejectWait };
			waiter.timer = setTimeout(() => {
				const index = waiters.indexOf(waiter);
				if (index >= 0) waiters.splice(index, 1);
				rejectWait(new Error(`timed out waiting for ${label}; plain output=${plainLines.join(" | ")}; stderr=${stderr}`));
			}, timeout);
			waiters.push(waiter);
		});
	};
	const send = (record) => {
		child.stdin.write(`${JSON.stringify(record)}\n`);
	};
	const promptResponses = () => records.filter((record) => record.type === "response" && record.command === "prompt");
	const settledCount = () => records.filter((record) => record.type === "agent_settled").length;
	const notifications = () =>
		records
			.filter((record) => record.type === "extension_ui_request" && record.method === "notify")
			.map((record) => String(record.message ?? ""));
	const runPrompt = async (id, message) => {
		const responsesBefore = promptResponses().length;
		send({ id, type: "prompt", message });
		await waitFor(() => promptResponses().length > responsesBefore, `prompt response ${id}`);
		const responseRecord = promptResponses().at(-1);
		assert.equal(responseRecord.success, true, `prompt ${id} rejected: ${JSON.stringify(responseRecord)}`);
		return responseRecord;
	};
	const runModelTurn = async (id, message) => {
		const settledBefore = settledCount();
		const requestsBefore = requests.length;
		const responseRecord = await runPrompt(id, message);
		assert.equal(responseRecord.data?.disposition, "started", JSON.stringify(responseRecord));
		await waitFor(() => settledCount() > settledBefore, `agent_settled ${id}`);
		await waitFor(() => requests.length > requestsBefore, `provider request ${id}`);
		return requests.at(-1);
	};

	try {
		send({ id: "smoke-commands", type: "get_commands" });
		await waitFor(
			() => records.some((record) => record.type === "response" && record.command === "get_commands" && record.success === true),
			"get_commands response",
		);
		const commandResponse = records.find((record) => record.type === "response" && record.command === "get_commands");
		const sillytavernCommand = commandResponse.data.commands.find((command) => command.name === "sillytavern");
		assert.ok(sillytavernCommand, "pi did not register the sillytavern command");
		assert.equal(sillytavernCommand.source, "extension");

		const listResponse = await runPrompt("smoke-list", "/sillytavern list");
		assert.equal(listResponse.data.disposition, "handled");
		await waitFor(
			() => notifications().some((message) => message.includes("SillyTavern: 1 preset(s), active: Benign macOS smoke preset")),
			"sillytavern list notification",
		);
		assert.equal(requests.length, 0, "listing presets must not call the model");

		const active = await runModelTurn("smoke-active", "Reply with the synthetic active smoke marker.");
		const activeSystem = systemContent(active.payload);
		assert.match(activeSystem, /SillyTavern AI preset: Benign macOS smoke preset/);
		assert.match(activeSystem, /Synthetic macOS smoke guidance: answer with the offline marker\./);
		assert.match(activeSystem, /Keep the synthetic smoke reply brief\./);
		assert.match(activeSystem, /sillytavern_preset/);
		assert.equal(active.payload.temperature, 0.65);
		const tokenFields = ["max_completion_tokens", "max_tokens", "max_output_tokens"];
		const activeTokenField = tokenFields.find((field) => active.payload[field] === 640);
		assert.ok(activeTokenField, `no real max-token override in ${JSON.stringify(Object.keys(active.payload))}`);
		assert.equal(activeTokenField, "max_completion_tokens");
		for (const field of ["top_p", "top_k", "top_a", "min_p", "frequency_penalty", "presence_penalty", "repetition_penalty", "openai_max_context", "seed"]) {
			assert.equal(active.payload[field], undefined, `non-applied sampling field leaked: ${field}`);
		}

		const pauseResponse = await runPrompt("smoke-pause", "/sillytavern pause");
		assert.equal(pauseResponse.data.disposition, "handled");
		await waitFor(() => notifications().some((message) => message.includes("effects paused")), "pause notification");
		const paused = await runModelTurn("smoke-paused", "Reply with the synthetic paused smoke marker.");
		const pausedSystem = systemContent(paused.payload);
		assert.doesNotMatch(pausedSystem, /Benign macOS smoke preset|Synthetic macOS smoke guidance|sillytavern_preset/);
		assert.notEqual(paused.payload.temperature, 0.65);
		assert.equal(paused.payload[activeTokenField], 2048);
		for (const field of ["top_p", "top_k", "top_a", "min_p", "frequency_penalty", "presence_penalty", "repetition_penalty", "openai_max_context", "seed"]) {
			assert.equal(paused.payload[field], undefined, `paused request leaked sampling field: ${field}`);
		}

		const resumeResponse = await runPrompt("smoke-resume", "/sillytavern resume");
		assert.equal(resumeResponse.data.disposition, "handled");
		await waitFor(() => notifications().some((message) => message.includes("effects resumed")), "resume notification");
		const resumed = await runModelTurn("smoke-resumed", "Reply with the synthetic resumed smoke marker.");
		const resumedSystem = systemContent(resumed.payload);
		assert.match(resumedSystem, /SillyTavern AI preset: Benign macOS smoke preset/);
		assert.match(resumedSystem, /Synthetic macOS smoke guidance: answer with the offline marker\./);
		assert.match(resumedSystem, /sillytavern_preset/);
		assert.equal(resumed.payload.temperature, 0.65);
		assert.equal(resumed.payload[activeTokenField], 640);
		assert.equal(requests.length, 3);
		child.stdin.end();
		const exit = await closed;
		assert.equal(exit.timedOut, false, `real pi smoke timed out: ${exit.stderr}`);
		assert.equal(exit.code, 0, `real pi smoke exit ${exit.code}/${exit.signal}: ${exit.stderr}\n${plainLines.join("\n")}`);
		assert.equal(timedOut, false);
		assert.match(plainLines.join("\n"), /SillyTavern: imported "Benign macOS smoke preset"/);
		assert.ok(plainLines.some((line) => line.includes("Extensions: 00-pi-permission.ts:created") && line.includes("30-pi-sillytavern.ts:created")), plainLines.join("\n"));
	} catch (error) {
		if (exitInfo === undefined) {
			child.kill("SIGKILL");
		}
		throw error;
	}
});
