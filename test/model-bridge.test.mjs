import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ModelBridge, ModelBridgeError, resolveBridgeConfig } from "../assets/model-bridge.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE = mkdtempSync(join(SCRATCH, "model-bridge-test-"));
const TYPEBOX_STUB = join(FIXTURE, "typebox-stub.mjs");
writeFileSync(TYPEBOX_STUB, "export const Type = new Proxy({}, { get: (_, key) => (...args) => ({ kind: String(key), args }) });\n");
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "typebox") return { url: pathToFileURL(TYPEBOX_STUB).href, shortCircuit: true };
		return nextResolve(specifier, context);
	},
});

after(() => {
	const trash = join(ROOT, "bin", "trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

const UPSTREAM_SECRET = "UPSTREAM_SECRET_SENTINEL_7f3c";
const CLIENT_SECRET = "CLIENT_SECRET_SENTINEL_a81d";
const PROMPT_SECRET = "PROMPT_SECRET_SENTINEL_f0d2";
const RESPONSE_SECRET = "RESPONSE_SECRET_SENTINEL_88b4";

async function listen(server) {
	await new Promise((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(0, "127.0.0.1", resolveListen);
	});
	return server.address().port;
}

async function closeServer(server) {
	if (!server.listening) return;
	await new Promise((resolveClose) => server.close(resolveClose));
}

function fixtureConfig(port, overrides = {}) {
	return {
		PIA_BRIDGE_PROTOCOL: "openai-completions",
		PIA_BRIDGE_UPSTREAM_URL: `http://127.0.0.1:${port}/v1/chat/completions`,
		PIA_BRIDGE_AUTH_TOKEN: UPSTREAM_SECRET,
		PIA_BRIDGE_CLIENT_TOKEN: CLIENT_SECRET,
		PIA_BRIDGE_MODEL: "forced-fixture-model",
		PIA_BRIDGE_CONTEXT_WINDOW: "131072",
		PIA_BRIDGE_PORT: "0",
		PIA_BRIDGE_HOST: "127.0.0.1",
		...overrides,
	};
}

test("configuration rejects missing, unsafe and invalid bridge settings without echoing values", () => {
	assert.throws(
		() => resolveBridgeConfig({ env: {} }),
		(error) => error instanceof ModelBridgeError && error.code === "unconfigured" && /PIA_BRIDGE_BASE_URL/.test(error.message),
	);
	const incomplete = { PIA_BRIDGE_UPSTREAM_URL: "http://127.0.0.1:9/v1/chat/completions", PIA_BRIDGE_AUTH_TOKEN: UPSTREAM_SECRET };
	assert.throws(
		() => resolveBridgeConfig({ env: incomplete }),
		(error) => error instanceof ModelBridgeError && error.code === "unconfigured" && /PIA_BRIDGE_MODEL/.test(error.message) && !error.message.includes(UPSTREAM_SECRET),
	);
	for (const upstream of [
		"http://remote.example/v1/chat/completions",
		"file:///tmp/model",
		"https://user:pass@example.com/v1/chat/completions",
		"https://example.com/v1/chat/completions?api_key=hidden",
	]) {
		assert.throws(
			() => resolveBridgeConfig({ env: fixtureConfig(9, { PIA_BRIDGE_UPSTREAM_URL: upstream }) }),
			(error) => error instanceof ModelBridgeError && ["insecure_endpoint", "invalid_configuration"].includes(error.code) && !error.message.includes("hidden"),
		);
	}
	for (const overrides of [
		{ PIA_BRIDGE_CONTEXT_WINDOW: "0" },
		{ PIA_BRIDGE_CONTEXT_WINDOW: "-12" },
		{ PIA_BRIDGE_CONTEXT_WINDOW: "many" },
		{ PIA_BRIDGE_PORT: "65536" },
		{ PIA_BRIDGE_HOST: "0.0.0.0" },
		{ PIA_BRIDGE_PROTOCOL: "unknown-wire" },
	]) {
		assert.throws(
			() => resolveBridgeConfig({ env: fixtureConfig(9, overrides) }),
			(error) => error instanceof ModelBridgeError && ["invalid_configuration", "unsupported_protocol"].includes(error.code) && !error.message.includes(UPSTREAM_SECRET),
		);
	}
	const resolved = resolveBridgeConfig({ env: fixtureConfig(4321, { PIA_BRIDGE_PORT: "4321" }) });
	assert.deepEqual(
		{
			host: resolved.host,
			port: resolved.port,
			protocol: resolved.protocol,
			route: resolved.route,
			upstreamUrl: resolved.upstreamUrl,
			model: resolved.model,
			contextWindow: resolved.contextWindow,
			authToken: resolved.authToken,
			clientToken: resolved.clientToken,
		},
		{
			host: "127.0.0.1",
			port: 4321,
			protocol: "openai-completions",
			route: "/v1/chat/completions",
			upstreamUrl: "http://127.0.0.1:4321/v1/chat/completions",
			model: "forced-fixture-model",
			contextWindow: 131072,
			authToken: UPSTREAM_SECRET,
			clientToken: CLIENT_SECRET,
		},
	);
	const undeclared = resolveBridgeConfig({ env: fixtureConfig(4321, { PIA_BRIDGE_CONTEXT_WINDOW: "" }) });
	assert.equal(undeclared.contextWindow, undefined);
	assert.equal("contextWindow" in undeclared, false);
});

test("upstream redirects are refused without following to another endpoint or logging credentials", async () => {
	const sinkHits = [];
	const sink = createServer((request, response) => {
		sinkHits.push({ url: request.url, headers: request.headers });
		request.resume();
		response.writeHead(200, { "content-type": "text/plain" });
		response.end("redirect sink must not be reached");
	});
	const sinkPort = await listen(sink);
	let sourceHits = 0;
	const source = createServer((request, response) => {
		request.resume();
		request.on("end", () => {
			sourceHits += 1;
			response.writeHead(302, { location: `http://127.0.0.1:${sinkPort}/captured` });
			response.end();
		});
	});
	const sourcePort = await listen(source);
	const logs = [];
	const bridge = new ModelBridge({ config: resolveBridgeConfig({ env: fixtureConfig(sourcePort) }), log: (entry) => logs.push(entry) });
	try {
		const started = await bridge.start();
		const response = await fetch(`${started.url}/v1/chat/completions`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-api-key": CLIENT_SECRET, connection: "close" },
			body: JSON.stringify({ model: "wrong-client-model", messages: [{ role: "user", content: PROMPT_SECRET }] }),
		});
		assert.equal(response.status, 502);
		const text = await response.text();
		assert.match(text, /upstream_error/);
		assert.equal(text.includes(UPSTREAM_SECRET), false);
		assert.equal(sourceHits, 1);
		assert.deepEqual(sinkHits, []);
		assert.equal(logs.length, 1);
		assert.equal(logs[0].status, 502);
		assert.equal(logs[0].errorCode, "upstream_unreachable");
		assert.equal(JSON.stringify(logs).includes(UPSTREAM_SECRET), false);
		assert.equal(JSON.stringify(logs).includes(PROMPT_SECRET), false);
	} finally {
		await bridge.close();
		await closeServer(source);
		await closeServer(sink);
	}
});

test("loopback chat route forces the configured model, serves context metadata locally and emits only secret-free metadata logs", async () => {
	const captured = [];
	const upstream = createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			captured.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
			const body = JSON.stringify({
				id: "chatcmpl-fixture",
				object: "chat.completion",
				model: "forced-fixture-model",
				choices: [{ index: 0, message: { role: "assistant", content: RESPONSE_SECRET }, finish_reason: "stop" }],
			});
			response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
			response.end(body);
		});
	});
	const upstreamPort = await listen(upstream);
	const logs = [];
	const bridge = new ModelBridge({ config: resolveBridgeConfig({ env: fixtureConfig(upstreamPort) }), log: (entry) => logs.push(entry) });
	try {
		const started = await bridge.start();
		assert.equal(started.state, "listening");
		assert.equal(started.url, `http://127.0.0.1:${started.port}`);
		assert.equal(started.route, "/v1/chat/completions");
		assert.equal(started.contextWindow, 131072);
		assert.equal(started.model, "forced-fixture-model");

		const unauthorized = await fetch(`${started.url}/v1/models`);
		assert.equal(unauthorized.status, 401);
		const unauthorizedBody = await unauthorized.json();
		assert.equal(unauthorizedBody.error.type, "authentication_error");
		assert.ok(!JSON.stringify(unauthorizedBody).includes(UPSTREAM_SECRET));

		const models = await fetch(`${started.url}/v1/models`, { headers: { authorization: `Bearer ${CLIENT_SECRET}` } });
		assert.equal(models.status, 200);
		assert.deepEqual(await models.json(), {
			object: "list",
			data: [{ id: "forced-fixture-model", object: "model", type: "model", owned_by: "pi-agent-bridge", max_input_tokens: 131072 }],
		});
		assert.equal(captured.length, 0);

		const response = await fetch(`${started.url}/v1/chat/completions`, {
			method: "POST",
			headers: { authorization: `Bearer ${CLIENT_SECRET}`, "content-type": "application/json" },
			body: JSON.stringify({ model: "client-supplied-other-model", messages: [{ role: "user", content: PROMPT_SECRET }], stream: false }),
		});
		assert.equal(response.status, 200);
		const responseBody = await response.json();
		assert.equal(responseBody.model, "forced-fixture-model");
		assert.equal(responseBody.choices[0].message.content, RESPONSE_SECRET);
		assert.equal(captured.length, 1);
		assert.equal(captured[0].method, "POST");
		assert.equal(captured[0].url, "/v1/chat/completions");
		assert.equal(captured[0].headers.authorization, `Bearer ${UPSTREAM_SECRET}`);
		assert.ok(!JSON.stringify(captured[0].headers).includes(CLIENT_SECRET));
		const forwarded = JSON.parse(captured[0].body);
		assert.equal(forwarded.model, "forced-fixture-model");
		assert.equal(forwarded.messages[0].content, PROMPT_SECRET);
		assert.equal("context_window" in forwarded, false);
		assert.equal("max_input_tokens" in forwarded, false);

		const wrongRoute = await fetch(`${started.url}/v1/messages`, {
			method: "POST",
			headers: { "x-api-key": CLIENT_SECRET, "content-type": "application/json" },
			body: "{}",
		});
		assert.equal(wrongRoute.status, 404);
		assert.equal(captured.length, 1);

		const serializedLogs = JSON.stringify(logs);
		for (const secret of [UPSTREAM_SECRET, CLIENT_SECRET, PROMPT_SECRET, RESPONSE_SECRET]) {
			assert.ok(!serializedLogs.includes(secret), "logs must not contain token or content secrets");
		}
		const forwardedLog = logs.find((entry) => entry.method === "POST" && entry.status === 200);
		assert.ok(forwardedLog);
		assert.equal(forwardedLog.route, "/v1/chat/completions");
		assert.equal(forwardedLog.model, "forced-fixture-model");
		assert.ok(forwardedLog.requestBytes > 0);
		assert.ok(forwardedLog.responseBytes > 0);
		assert.ok(forwardedLog.durationMs >= 0);
		assert.equal("headers" in forwardedLog, false);
		assert.equal("body" in forwardedLog, false);
	} finally {
		await bridge.close();
		await closeServer(upstream);
	}
});

test("Anthropic Messages route maps upstream authentication and omits an undeclared context window", async () => {
	const captured = [];
	const upstream = createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			captured.push({ url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
			const body = JSON.stringify({ id: "msg_fixture", type: "message", role: "assistant", model: "forced-anthropic", content: [{ type: "text", text: RESPONSE_SECRET }] });
			response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
			response.end(body);
		});
	});
	const upstreamPort = await listen(upstream);
	const env = fixtureConfig(upstreamPort, {
		PIA_BRIDGE_PROTOCOL: "anthropic-messages",
		PIA_BRIDGE_UPSTREAM_URL: `http://127.0.0.1:${upstreamPort}/v1/messages`,
		PIA_BRIDGE_MODEL: "forced-anthropic",
		PIA_BRIDGE_CONTEXT_WINDOW: "",
	});
	const bridge = new ModelBridge({ config: resolveBridgeConfig({ env }) });
	try {
		const started = await bridge.start();
		assert.equal(started.route, "/v1/messages");
		assert.equal("contextWindow" in started, false);
		const models = await fetch(`${started.url}/v1/models`, { headers: { "x-api-key": CLIENT_SECRET } });
		assert.equal(models.status, 200);
		const catalog = await models.json();
		assert.equal("max_input_tokens" in catalog.data[0], false);
		assert.equal(JSON.stringify(catalog).includes("forced-anthropic"), true);
		const response = await fetch(`${started.url}/v1/messages`, {
			method: "POST",
			headers: { "x-api-key": CLIENT_SECRET, "content-type": "application/json" },
			body: JSON.stringify({ model: "client-other", max_tokens: 64, messages: [{ role: "user", content: PROMPT_SECRET }] }),
		});
		assert.equal(response.status, 200);
		assert.equal((await response.json()).content[0].text, RESPONSE_SECRET);
		assert.equal(captured.length, 1);
		assert.equal(captured[0].url, "/v1/messages");
		assert.equal(captured[0].headers["x-api-key"], UPSTREAM_SECRET);
		assert.equal(captured[0].headers.authorization, undefined);
		assert.ok(captured[0].headers["anthropic-version"]);
		assert.equal(captured[0].body.model, "forced-anthropic");
	} finally {
		await bridge.close();
		await closeServer(upstream);
	}
});

test("shutdown stops accepting new connections while an in-flight request finishes", async () => {
	let release;
	const gate = new Promise((resolveGate) => {
		release = resolveGate;
	});
	let notifyCaptured;
	const captured = new Promise((resolveCaptured) => {
		notifyCaptured = resolveCaptured;
	});
	const upstream = createServer((request, response) => {
		request.resume();
		request.on("end", async () => {
			notifyCaptured();
			await gate;
			const body = JSON.stringify({ model: "forced-fixture-model", choices: [{ message: { role: "assistant", content: RESPONSE_SECRET } }] });
			response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
			response.end(body);
		});
	});
	const upstreamPort = await listen(upstream);
	const bridge = new ModelBridge({ config: resolveBridgeConfig({ env: fixtureConfig(upstreamPort) }) });
	let closing;
	try {
		const started = await bridge.start();
		const pending = fetch(`${started.url}/v1/chat/completions`, {
			method: "POST",
			headers: { authorization: `Bearer ${CLIENT_SECRET}`, "content-type": "application/json" },
			body: JSON.stringify({ model: "ignored", messages: [{ role: "user", content: "hold" }] }),
		});
		await captured;
		closing = bridge.close();
		assert.equal(bridge.status().state, "stopped");
		await new Promise((resolveImmediate) => setImmediate(resolveImmediate));
		await assert.rejects(fetch(`${started.url}/v1/models`, { headers: { authorization: `Bearer ${CLIENT_SECRET}` } }));
		release();
		const response = await pending;
		assert.equal(response.status, 200);
		assert.equal((await response.json()).choices[0].message.content, RESPONSE_SECRET);
		await closing;
		await assert.rejects(fetch(`${started.url}/v1/models`, { headers: { authorization: `Bearer ${CLIENT_SECRET}` } }));
		await bridge.close();
	} finally {
		release();
		await closing;
		await bridge.close();
		await closeServer(upstream);
	}
});

test("an occupied loopback port fails explicitly without leaving a partial listener", async () => {
	const occupied = createServer((_request, response) => response.end("occupied"));
	const port = await listen(occupied);
	const bridge = new ModelBridge({ config: resolveBridgeConfig({ env: fixtureConfig(9, { PIA_BRIDGE_PORT: String(port), PIA_BRIDGE_UPSTREAM_URL: "http://127.0.0.1:9/v1/chat/completions" }) }) });
	try {
		await assert.rejects(
			bridge.start(),
			(error) => error instanceof ModelBridgeError && error.code === "port_in_use" && !error.message.includes(UPSTREAM_SECRET),
		);
		assert.equal(bridge.status().state, "stopped");
		await bridge.close();
	} finally {
		await closeServer(occupied);
	}
});

test("pi registration stays isolated when unconfigured and exposes explicit bridge lifecycle tools", async () => {
	const keys = [
		"PIA_BRIDGE_PROTOCOL",
		"PIA_BRIDGE_UPSTREAM_URL",
		"PIA_BRIDGE_BASE_URL",
		"PIA_BRIDGE_AUTH_TOKEN",
		"PIA_BRIDGE_CLIENT_TOKEN",
		"PIA_BRIDGE_MODEL",
		"PIA_BRIDGE_CONTEXT_WINDOW",
		"PIA_BRIDGE_PORT",
		"PIA_BRIDGE_HOST",
		"PIA_BASE_URL",
		"PIA_AUTH_TOKEN",
		"PIA_MODEL",
		"PIA_PROTOCOL",
		"PIA_CONTEXT_WINDOW",
	];
	const previous = new Map(keys.map((key) => [key, process.env[key]]));
	for (const key of keys) delete process.env[key];
	let shutdown;
	try {
		const { default: register } = await import("../assets/model-bridge.ts");
		const tools = new Map();
		const events = new Map();
		register({
			registerTool(definition) {
				tools.set(definition.name, definition);
			},
			on(event, handler) {
				events.set(event, handler);
			},
		});
		assert.deepEqual([...tools.keys()], ["model_bridge_status", "model_bridge_start", "model_bridge_stop"]);
		const status = await tools.get("model_bridge_status").execute("tool-call", {});
		assert.equal(status.isError, true);
		assert.equal(status.details.code, "unconfigured");
		const start = await tools.get("model_bridge_start").execute("tool-call", {});
		assert.equal(start.isError, true);
		assert.equal(start.details.code, "unconfigured");
		const stop = await tools.get("model_bridge_stop").execute("tool-call", {});
		assert.equal(stop.isError, undefined);
		assert.equal(stop.details.state, "stopped");
		assert.equal(typeof events.get("session_shutdown"), "function");
		Object.assign(process.env, {
			PIA_BRIDGE_BASE_URL: "http://127.0.0.1:9/v1",
			PIA_BRIDGE_AUTH_TOKEN: UPSTREAM_SECRET,
			PIA_BRIDGE_MODEL: "fixture-extension-model",
			PIA_BRIDGE_CONTEXT_WINDOW: "32768",
			PIA_BRIDGE_PORT: "0",
		});
		const liveTools = new Map();
		const liveEvents = new Map();
		register({
			registerTool(definition) {
				liveTools.set(definition.name, definition);
			},
			on(event, handler) {
				liveEvents.set(event, handler);
			},
		});
		shutdown = liveEvents.get("session_shutdown");
		const initial = await liveTools.get("model_bridge_status").execute("tool-call", {});
		assert.equal(initial.details.state, "stopped");
		const started = await liveTools.get("model_bridge_start").execute("tool-call", {});
		assert.equal(started.details.state, "listening");
		assert.match(started.details.url, /^http:\/\/127\.0\.0\.1:\d+$/);
		assert.equal(started.details.protocol, "anthropic-messages");
		assert.equal(started.details.route, "/v1/messages");
		const modelResponse = await fetch(`${started.details.url}/v1/models`, { headers: { connection: "close" } });
		assert.equal(modelResponse.status, 200);
		const models = await modelResponse.json();
		assert.equal(models.data[0].id, "fixture-extension-model");
		assert.equal(models.data[0].max_input_tokens, 32768);
		assert.equal(JSON.stringify(models).includes(UPSTREAM_SECRET), false);
		const restarted = await liveTools.get("model_bridge_start").execute("tool-call", {});
		assert.equal(restarted.details.url, started.details.url);
		const stopped = await liveTools.get("model_bridge_stop").execute("tool-call", {});
		assert.equal(stopped.details.state, "stopped");
		await assert.rejects(fetch(`${started.details.url}/v1/models`, { headers: { connection: "close" } }));
		await shutdown();
	} finally {
		if (typeof shutdown === "function") await shutdown();
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});
