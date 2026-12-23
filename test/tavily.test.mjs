import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = join(ROOT, "assets/prepare-home.mjs");
const CLI = join(ROOT, "bin/pi-agent-tavily");
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE_ROOT = mkdtempSync(join(SCRATCH, "tavily-test-"));
const HOME = join(FIXTURE_ROOT, "home");
const TEMP = join(FIXTURE_ROOT, "temp");
mkdirSync(HOME, { recursive: true });
mkdirSync(TEMP, { recursive: true });
const SENTINEL = "tvly-synthetic-sentinel-4e7a-not-a-real-key";
const TAVILY_URL = "https://mcp.tavily.com/mcp/";
const BASE_ENV = {
	PATH: process.env.PATH || "/usr/bin:/bin",
	HOME,
	TMPDIR: TEMP,
	LANG: "C",
};

after(() => {
	const trash = join(ROOT, "bin/trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE_ROOT], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function agentDir(name) {
	const dir = join(FIXTURE_ROOT, name);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function generate(dir, extra = {}) {
	const env = {
		...BASE_ENV,
		PIA_AGENT_DIR: dir,
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_MODEL: "synthetic-model",
		...extra,
	};
	for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
	return spawnSync(process.execPath, [GENERATOR], { cwd: FIXTURE_ROOT, env, encoding: "utf8", timeout: 15000 });
}

function seedMcp(dir) {
	const original = {
		$schema: "https://example.invalid/mcp.schema.json",
		mcpServers: {
			other: {
				url: "http://127.0.0.1:27182/mcp",
				headers: { Authorization: "Bearer ${OTHER_TOKEN}", "X-Trace": "synthetic-trace" },
				env: { OTHER_MODE: "keep" },
			},
			tavily: {
				url: "https://stale.invalid/mcp/",
				headers: { Authorization: "Bearer old-literal-value" },
				description: "stale entry owned by the generator",
			},
		},
		unrelatedTopLevel: { keep: ["unchanged"] },
	};
	writeFileSync(join(dir, "mcp.json"), `${JSON.stringify(original, null, 2)}\n`);
	return original;
}

function readJson(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

function runCliAsync(args, extra = {}) {
	const env = { ...BASE_ENV, ...extra };
	for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
	return new Promise((resolvePromise, reject) => {
		const child = spawn(process.execPath, [CLI, ...args], {
			cwd: FIXTURE_ROOT,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error("pi-agent-tavily timed out"));
		}, 15000);
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", (status, signal) => {
			clearTimeout(timer);
			resolvePromise({ status, signal, stdout, stderr });
		});
	});
}

test("configured generator writes only the owned Tavily row with a header variable reference", () => {
	const dir = agentDir("configured");
	const original = seedMcp(dir);
	const first = generate(dir, { TAVILY_API_KEY: SENTINEL });
	assert.equal(first.status, 0, first.stderr || first.error?.message);
	const summary = JSON.parse(first.stdout);
	assert.equal(summary.tavily, "on");
	const mcpPath = join(dir, "mcp.json");
	const raw = readFileSync(mcpPath, "utf8");
	const mcp = JSON.parse(raw);
	assert.equal(mcp.mcpServers.tavily.url, TAVILY_URL);
	assert.deepEqual(mcp.mcpServers.tavily.headers, { Authorization: "Bearer ${TAVILY_API_KEY}" });
	assert.match(mcp.mcpServers.tavily.description, /Tavily search/);
	assert.deepEqual(mcp.mcpServers.other, original.mcpServers.other);
	assert.deepEqual(mcp.unrelatedTopLevel, original.unrelatedTopLevel);
	assert.equal(mcp.$schema, original.$schema);
	assert.equal(raw.includes(SENTINEL), false);
	assert.equal(first.stdout.includes(SENTINEL), false);
	assert.equal(first.stderr.includes(SENTINEL), false);
	for (const file of ["models.json", "settings.json", "mcp.json"]) {
		assert.equal(readFileSync(join(dir, file), "utf8").includes(SENTINEL), false, file);
	}
	const before = statSync(mcpPath, { bigint: true }).mtimeNs;
	const second = generate(dir, { TAVILY_API_KEY: SENTINEL });
	assert.equal(second.status, 0, second.stderr || second.error?.message);
	assert.equal(statSync(mcpPath, { bigint: true }).mtimeNs, before);
	assert.equal(readFileSync(mcpPath, "utf8"), raw);
});

test("missing key leaves Tavily unconfigured, removes only the owned row and preserves unrelated entries", () => {
	const dir = agentDir("missing-key");
	const original = seedMcp(dir);
	const result = generate(dir);
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	assert.equal(JSON.parse(result.stdout).tavily, "off");
	const mcpPath = join(dir, "mcp.json");
	const mcp = readJson(mcpPath);
	assert.equal(Object.hasOwn(mcp.mcpServers, "tavily"), false);
	assert.deepEqual(mcp.mcpServers.other, original.mcpServers.other);
	assert.deepEqual(mcp.unrelatedTopLevel, original.unrelatedTopLevel);
	const raw = readFileSync(mcpPath, "utf8");
	assert.equal(raw.includes("old-literal-value"), false);
	assert.equal(raw.includes("Bearer ${OTHER_TOKEN}"), true);
	assert.equal(raw.includes(SENTINEL), false);
});

test("explicit off disables Tavily even when a key is supplied and never writes the secret", () => {
	const dir = agentDir("explicit-off");
	const original = seedMcp(dir);
	const result = generate(dir, { PIA_TAVILY: "off", TAVILY_API_KEY: SENTINEL });
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	assert.equal(JSON.parse(result.stdout).tavily, "off");
	const mcpPath = join(dir, "mcp.json");
	const mcp = readJson(mcpPath);
	assert.equal(Object.hasOwn(mcp.mcpServers, "tavily"), false);
	assert.deepEqual(mcp.mcpServers.other, original.mcpServers.other);
	assert.deepEqual(mcp.unrelatedTopLevel, original.unrelatedTopLevel);
	assert.equal(readFileSync(mcpPath, "utf8").includes(SENTINEL), false);
	assert.equal(result.stdout.includes(SENTINEL), false);
});

test("optional states are explicit and unconfigured or disabled search makes no request", async () => {
	let requests = 0;
	const server = createServer((request, response) => {
		requests += 1;
		response.writeHead(500);
		response.end();
	});
	await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
	const url = `http://127.0.0.1:${server.address().port}/mcp/`;
	try {
		const missingStatus = await runCliAsync(["status", "--json"], { PIA_TAVILY_URL: url });
		assert.equal(missingStatus.status, 0, missingStatus.stderr);
		const missing = JSON.parse(missingStatus.stdout);
		assert.equal(missing.state, "unconfigured");
		assert.equal(missing.reason, "missing_key");
		assert.match(missing.message, /TAVILY_API_KEY/);
		const missingSearch = await runCliAsync(["search", "synthetic"], { PIA_TAVILY_URL: url });
		assert.equal(missingSearch.status, 1);
		assert.match(`${missingSearch.stdout}${missingSearch.stderr}`, /unconfigured/i);
		assert.match(`${missingSearch.stdout}${missingSearch.stderr}`, /TAVILY_API_KEY/);
		const offStatus = await runCliAsync(["status", "--json"], {
			PIA_TAVILY: "off",
			TAVILY_API_KEY: SENTINEL,
			PIA_TAVILY_URL: url,
		});
		assert.equal(offStatus.status, 0, offStatus.stderr);
		const off = JSON.parse(offStatus.stdout);
		assert.equal(off.state, "disabled");
		assert.equal(off.reason, "off");
		assert.equal(offStatus.stdout.includes(SENTINEL), false);
		const offSearch = await runCliAsync(["search", "synthetic"], {
			PIA_TAVILY: "off",
			TAVILY_API_KEY: SENTINEL,
			PIA_TAVILY_URL: url,
		});
		assert.equal(offSearch.status, 1);
		assert.match(`${offSearch.stdout}${offSearch.stderr}`, /disabled/i);
		assert.equal(offSearch.stdout.includes(SENTINEL), false);
		assert.equal(offSearch.stderr.includes(SENTINEL), false);
		assert.equal(requests, 0);
	} finally {
		await new Promise((resolvePromise) => server.close(resolvePromise));
	}
});

test("mock Tavily MCP search authenticates by environment reference and parses a streamed response", async () => {
	const requests = [];
	const server = createServer((request, response) => {
		let raw = "";
		request.setEncoding("utf8");
		request.on("data", (chunk) => {
			raw += chunk;
		});
		request.on("end", () => {
			let body;
			try {
				body = JSON.parse(raw);
			} catch {
				response.writeHead(400, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: "invalid json" }));
				return;
			}
			requests.push({ method: request.method, url: request.url, headers: request.headers, body });
			if (request.method !== "POST" || request.url !== "/mcp/") {
				response.writeHead(404);
				response.end();
				return;
			}
			if (request.headers.authorization !== `Bearer ${SENTINEL}`) {
				response.writeHead(401, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: "unauthorized" }));
				return;
			}
			const accept = String(request.headers.accept || "");
			if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
				response.writeHead(406);
				response.end();
				return;
			}
			if (body.method === "initialize") {
				response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "mock-session-123" });
				response.end(JSON.stringify({
					jsonrpc: "2.0",
					id: body.id,
					result: {
						protocolVersion: "2025-06-18",
						capabilities: { tools: {} },
						serverInfo: { name: "synthetic-tavily", version: "1.0.0" },
					},
				}));
				return;
			}
			if (request.headers["mcp-session-id"] !== "mock-session-123") {
				response.writeHead(400);
				response.end();
				return;
			}
			if (body.method === "notifications/initialized") {
				response.writeHead(202);
				response.end();
				return;
			}
			if (body.method === "tools/list") {
				response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "mock-session-123" });
				response.end(JSON.stringify({
					jsonrpc: "2.0",
					id: body.id,
					result: { tools: [{ name: "tavily_search", description: "Synthetic search", inputSchema: { type: "object" } }] },
				}));
				return;
			}
			if (body.method === "tools/call") {
				const payload = {
					query: body.params.arguments.query,
					answer: "Synthetic mock answer",
					results: [{
						title: "Synthetic offline hit",
						url: "https://example.invalid/result",
						content: "Mock result body",
						score: 0.91,
					}],
				};
				const rpc = {
					jsonrpc: "2.0",
					id: body.id,
					result: { content: [{ type: "text", text: JSON.stringify(payload) }], isError: false },
				};
				response.writeHead(200, {
					"content-type": "text/event-stream",
					"mcp-session-id": "mock-session-123",
				});
				response.end(`event: message\ndata: ${JSON.stringify(rpc)}\n\n`);
				return;
			}
			response.writeHead(400);
			response.end();
		});
	});
	await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
	const url = `http://127.0.0.1:${server.address().port}/mcp/`;
	try {
		const env = { TAVILY_API_KEY: SENTINEL, PIA_TAVILY_URL: url };
		const status = await runCliAsync(["status", "--json"], env);
		assert.equal(status.status, 0, status.stderr);
		const configured = JSON.parse(status.stdout);
		assert.equal(configured.state, "configured");
		assert.equal(configured.url, url);
		assert.match(configured.header, /^\$\{TAVILY_API_KEY\}$|Bearer \$\{TAVILY_API_KEY\}/);
		assert.equal(status.stdout.includes(SENTINEL), false);
		assert.equal(status.stderr.includes(SENTINEL), false);
		const result = await runCliAsync(["search", "synthetic offline query", "--max-results", "2", "--json"], env);
		assert.equal(result.status, 0, result.stderr || result.stdout);
		const report = JSON.parse(result.stdout);
		assert.equal(report.state, "ok");
		assert.equal(report.query, "synthetic offline query");
		assert.equal(report.tool, "tavily_search");
		assert.equal(report.answer, "Synthetic mock answer");
		assert.equal(report.results.length, 1);
		assert.equal(report.results[0].title, "Synthetic offline hit");
		assert.equal(report.results[0].url, "https://example.invalid/result");
		assert.equal(report.results[0].content, "Mock result body");
		assert.equal(result.stdout.includes(SENTINEL), false);
		assert.equal(result.stderr.includes(SENTINEL), false);
		assert.deepEqual(requests.map((entry) => entry.body.method), [
			"initialize",
			"notifications/initialized",
			"tools/list",
			"tools/call",
		]);
		for (const entry of requests) {
			assert.equal(entry.url, "/mcp/");
			assert.equal(entry.headers.authorization, `Bearer ${SENTINEL}`);
		}
		assert.equal(requests[0].headers["mcp-session-id"], undefined);
		for (const entry of requests.slice(1)) assert.equal(entry.headers["mcp-session-id"], "mock-session-123");
		for (const entry of requests) assert.equal(entry.headers["mcp-protocol-version"], "2025-06-18");
		assert.equal(requests[3].body.params.name, "tavily_search");
		assert.deepEqual(requests[3].body.params.arguments, { query: "synthetic offline query", max_results: 2 });
	} finally {
		await new Promise((resolvePromise) => server.close(resolvePromise));
	}
});

test("stateless MCP responses without a session id still receive the negotiated protocol header", async () => {
	const methods = [];
	let sawUnexpectedSession = false;
	const server = createServer((request, response) => {
		let raw = "";
		request.setEncoding("utf8");
		request.on("data", (chunk) => {
			raw += chunk;
		});
		request.on("end", () => {
			const body = JSON.parse(raw);
			methods.push({ method: body.method, protocol: request.headers["mcp-protocol-version"], session: request.headers["mcp-session-id"] });
			if (request.headers["mcp-session-id"] !== undefined) sawUnexpectedSession = true;
			if (body.method === "initialize") {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stateless-mock", version: "1.0.0" } } }));
				return;
			}
			if (body.method === "notifications/initialized") {
				response.writeHead(202);
				response.end();
				return;
			}
			if (body.method === "tools/list") {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "tavily_search", inputSchema: { type: "object" } }] } }));
				return;
			}
			if (body.method === "tools/call") {
				const payload = { query: body.params.arguments.query, answer: "Stateless mock answer", results: [] };
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));
				return;
			}
			response.writeHead(400);
			response.end();
		});
	});
	await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
	const url = `http://127.0.0.1:${server.address().port}/mcp/`;
	try {
		const result = await runCliAsync(["search", "stateless query", "--json"], { TAVILY_API_KEY: SENTINEL, PIA_TAVILY_URL: url });
		assert.equal(result.status, 0, result.stderr || result.stdout);
		const report = JSON.parse(result.stdout);
		assert.equal(report.state, "ok");
		assert.equal(report.answer, "Stateless mock answer");
		assert.deepEqual(report.results, []);
		assert.deepEqual(methods.map((entry) => entry.method), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
		for (const entry of methods.slice(1)) {
			assert.equal(entry.protocol, "2025-06-18");
			assert.equal(entry.session, undefined);
		}
		assert.equal(sawUnexpectedSession, false);
		assert.equal(result.stdout.includes(SENTINEL), false);
		assert.equal(result.stderr.includes(SENTINEL), false);
	} finally {
		await new Promise((resolvePromise) => server.close(resolvePromise));
	}
});

test("an MCP server selecting a different protocol version is rejected before follow-up calls", async () => {
	const methods = [];
	const server = createServer((request, response) => {
		let raw = "";
		request.setEncoding("utf8");
		request.on("data", (chunk) => {
			raw += chunk;
		});
		request.on("end", () => {
			const body = JSON.parse(raw);
			methods.push(body.method);
			response.writeHead(200, { "content-type": "application/json" });
			if (body.method === "initialize") {
				response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "other-protocol-mock", version: "1.0.0" } } }));
				return;
			}
			response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "tavily_search", inputSchema: { type: "object" } }] } }));
		});
	});
	await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
	const url = `http://127.0.0.1:${server.address().port}/mcp/`;
	try {
		const result = await runCliAsync(["search", "protocol mismatch", "--json"], { TAVILY_API_KEY: SENTINEL, PIA_TAVILY_URL: url });
		assert.equal(result.status, 1);
		const report = JSON.parse(result.stdout);
		assert.equal(report.state, "error");
		assert.equal(report.error.code, "protocol_error");
		assert.match(report.error.message, /2025-06-18/);
		assert.deepEqual(methods, ["initialize"]);
		assert.equal(result.stdout.includes(SENTINEL), false);
		assert.equal(result.stderr.includes(SENTINEL), false);
	} finally {
		await new Promise((resolvePromise) => server.close(resolvePromise));
	}
});

test("service errors are clear and never expose the bearer value", async () => {
	const server = createServer((request, response) => {
		request.resume();
		request.on("end", () => {
			response.writeHead(401, { "content-type": "application/json" });
			response.end(JSON.stringify({ error: "synthetic unauthorized" }));
		});
	});
	await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
	const url = `http://127.0.0.1:${server.address().port}/mcp/`;
	try {
		const result = await runCliAsync(["search", "denied query", "--json"], {
			TAVILY_API_KEY: SENTINEL,
			PIA_TAVILY_URL: url,
		});
		assert.equal(result.status, 1);
		assert.match(`${result.stdout}${result.stderr}`, /HTTP 401/);
		assert.equal(result.stdout.includes(SENTINEL), false);
		assert.equal(result.stderr.includes(SENTINEL), false);
	} finally {
		await new Promise((resolvePromise) => server.close(resolvePromise));
	}
});

test("help and usage errors document the command contract", async () => {
	const help = await runCliAsync(["--help"]);
	assert.equal(help.status, 0, help.stderr);
	assert.match(help.stdout, /status/);
	assert.match(help.stdout, /search/);
	assert.match(help.stdout, /unconfigured/i);
	const bad = await runCliAsync(["search"]);
	assert.equal(bad.status, 2);
	assert.match(bad.stderr, /Usage|requires|query/i);
});
