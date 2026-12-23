import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const DEFAULT_BRIDGE_HOST = "127.0.0.1";
export const DEFAULT_BRIDGE_PORT = 18650;
export const MAX_BRIDGE_REQUEST_BYTES = 16 * 1024 * 1024;
export const BRIDGE_ROUTES = Object.freeze({
	"anthropic-messages": "/v1/messages",
	"openai-completions": "/v1/chat/completions",
	"openai-responses": "/v1/responses",
});

const PROTOCOL_ALIASES = new Map([
	["anthropic-messages", "anthropic-messages"],
	["openai-completions", "openai-completions"],
	["oai-chat", "openai-completions"],
	["openai-responses", "openai-responses"],
	["oai-responses", "openai-responses"],
]);

const UPSTREAM_SUFFIXES = Object.freeze({
	"anthropic-messages": "/messages",
	"openai-completions": "/chat/completions",
	"openai-responses": "/responses",
});

export class ModelBridgeError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "ModelBridgeError";
		this.code = code;
	}
}

function firstNonBlank(env, names) {
	for (const name of names) {
		const value = env[name];
		if (typeof value === "string" && value.trim() !== "") return value.trim();
	}
	return undefined;
}

function isLoopback(hostname) {
	const normalized = hostname.toLowerCase();
	return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized === "[::1]";
}

function parseContextWindow(raw) {
	if (raw === undefined) return undefined;
	if (typeof raw !== "string") throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_CONTEXT_WINDOW must be a positive integer of tokens.");
	const trimmed = raw.trim();
	if (trimmed === "") return undefined;
	if (!/^[1-9][0-9]*$/.test(trimmed)) {
		throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_CONTEXT_WINDOW must be a positive integer of tokens.");
	}
	const value = Number(trimmed);
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_CONTEXT_WINDOW must be a positive integer of tokens.");
	}
	return value;
}

function parsePort(raw) {
	if (raw === undefined) return DEFAULT_BRIDGE_PORT;
	if (typeof raw !== "string" || !/^[0-9]+$/.test(raw.trim())) {
		throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_PORT must be an integer from 0 through 65535.");
	}
	const value = Number(raw.trim());
	if (!Number.isInteger(value) || value < 0 || value > 65535) {
		throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_PORT must be an integer from 0 through 65535.");
	}
	return value;
}

function parseProtocol(raw) {
	const requested = (raw ?? "anthropic-messages").trim().toLowerCase();
	const protocol = PROTOCOL_ALIASES.get(requested);
	if (!protocol) {
		throw new ModelBridgeError("unsupported_protocol", "PIA_BRIDGE_PROTOCOL must be anthropic-messages, openai-completions or openai-responses.");
	}
	return protocol;
}

function parseUpstream(raw, direct, protocol) {
	let url;
	try {
		url = new URL(raw);
	} catch {
		throw new ModelBridgeError("invalid_configuration", "The bridge upstream URL is not a valid absolute URL.");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new ModelBridgeError("invalid_configuration", "The bridge upstream URL must use http or https.");
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new ModelBridgeError("invalid_configuration", "The bridge upstream URL must not contain credentials, query parameters or fragments.");
	}
	if (url.protocol === "http:" && !isLoopback(url.hostname)) {
		throw new ModelBridgeError("insecure_endpoint", "Plain HTTP upstreams are limited to explicit loopback hosts; use HTTPS for remote hosts.");
	}
	if (!direct) {
		let pathname = url.pathname.replace(/\/+$/, "");
		if (!pathname.endsWith("/v1")) pathname += "/v1";
		url.pathname = `${pathname}${UPSTREAM_SUFFIXES[protocol]}`;
	}
	return url.href;
}

export function resolveBridgeConfig({ env = process.env } = {}) {
	const protocol = parseProtocol(firstNonBlank(env, ["PIA_BRIDGE_PROTOCOL", "PIA_PROTOCOL"]));
	const directUpstream = firstNonBlank(env, ["PIA_BRIDGE_UPSTREAM_URL"]);
	const rawUpstream = directUpstream ?? firstNonBlank(env, ["PIA_BRIDGE_BASE_URL", "PIA_BASE_URL"]);
	if (!rawUpstream) {
		throw new ModelBridgeError("unconfigured", "Model bridge is unconfigured. Set PIA_BRIDGE_UPSTREAM_URL or PIA_BRIDGE_BASE_URL and an upstream token.");
	}
	const authToken = firstNonBlank(env, ["PIA_BRIDGE_AUTH_TOKEN", "PIA_AUTH_TOKEN"]);
	if (!authToken) {
		throw new ModelBridgeError("unconfigured", "Model bridge is unconfigured. Set PIA_BRIDGE_AUTH_TOKEN or PIA_AUTH_TOKEN.");
	}
	const model = firstNonBlank(env, ["PIA_BRIDGE_MODEL", "PIA_MODEL"]);
	if (!model) {
		throw new ModelBridgeError("unconfigured", "Model bridge is unconfigured. Set PIA_BRIDGE_MODEL or PIA_MODEL.");
	}
	if (/[\u0000-\u001f\u007f\s]/.test(model)) {
		throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_MODEL must be a single model identifier without whitespace or control characters.");
	}
	const hostInput = (firstNonBlank(env, ["PIA_BRIDGE_HOST"]) ?? DEFAULT_BRIDGE_HOST).toLowerCase();
	if (hostInput !== "127.0.0.1" && hostInput !== "localhost" && hostInput !== "::1") {
		throw new ModelBridgeError("invalid_configuration", "PIA_BRIDGE_HOST must be a loopback address: 127.0.0.1, localhost or ::1.");
	}
	const host = hostInput === "localhost" ? "127.0.0.1" : hostInput;
	const port = parsePort(env.PIA_BRIDGE_PORT);
	const contextRaw = env.PIA_BRIDGE_CONTEXT_WINDOW !== undefined ? env.PIA_BRIDGE_CONTEXT_WINDOW : env.PIA_CONTEXT_WINDOW;
	const contextWindow = parseContextWindow(contextRaw);
	const clientToken = firstNonBlank(env, ["PIA_BRIDGE_CLIENT_TOKEN"]);
	const upstreamUrl = parseUpstream(rawUpstream, directUpstream !== undefined, protocol);
	return {
		host,
		port,
		protocol,
		route: BRIDGE_ROUTES[protocol],
		upstreamUrl,
		authToken,
		model,
		...(contextWindow === undefined ? {} : { contextWindow }),
		...(clientToken === undefined ? {} : { clientToken }),
	};
}

function sameSecret(actual, expected) {
	const left = Buffer.from(actual, "utf8");
	const right = Buffer.from(expected, "utf8");
	return left.length === right.length && timingSafeEqual(left, right);
}

function incomingToken(headers) {
	if (typeof headers["x-api-key"] === "string") return headers["x-api-key"];
	const authorization = headers.authorization;
	if (typeof authorization === "string" && authorization.startsWith("Bearer ")) return authorization.slice(7);
	return "";
}

function readRequestBody(request, limit) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		let settled = false;
		request.on("data", (chunk) => {
			if (settled) return;
			total += chunk.length;
			if (total > limit) {
				settled = true;
				reject(new ModelBridgeError("request_too_large", `The request body exceeds the ${limit}-byte bridge limit.`));
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			if (settled) return;
			settled = true;
			resolve({ bytes: total, buffer: Buffer.concat(chunks, total) });
		});
		request.on("error", () => {
			if (settled) return;
			settled = true;
			reject(new ModelBridgeError("invalid_request", "The local request stream failed."));
		});
	});
}

function errorBody(message, type) {
	return { error: { message, type } };
}

export class ModelBridge {
	#config;
	#fetchImpl;
	#log;
	#server = null;
	#address = null;
	#inflight = new Set();
	#closing = null;

	constructor({ config, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
		if (!config || typeof config !== "object" || typeof config.route !== "string" || typeof config.upstreamUrl !== "string") {
			throw new ModelBridgeError("invalid_configuration", "ModelBridge requires a resolved bridge configuration.");
		}
		if (typeof fetchImpl !== "function") throw new ModelBridgeError("invalid_configuration", "ModelBridge requires a fetch implementation.");
		if (typeof log !== "function") throw new ModelBridgeError("invalid_configuration", "ModelBridge log must be a function.");
		this.#config = config;
		this.#fetchImpl = fetchImpl;
		this.#log = log;
	}

	#emit(event) {
		try {
			this.#log(event);
		} catch {
			return;
		}
	}

	#baseStatus() {
		const config = this.#config;
		return {
			protocol: config.protocol,
			route: config.route,
			model: config.model,
			host: config.host,
			...(config.contextWindow === undefined ? {} : { contextWindow: config.contextWindow }),
		};
	}

	status() {
		if (!this.#server || !this.#address) return { state: "stopped", ...this.#baseStatus() };
		const address = typeof this.#address === "string" ? this.#address : this.#address.address;
		const port = typeof this.#address === "string" ? this.#config.port : this.#address.port;
		const host = address.includes(":") ? `[${address}]` : address;
		return { state: "listening", ...this.#baseStatus(), port, url: `http://${host}:${port}` };
	}

	async start() {
		if (this.#closing) await this.#closing;
		if (this.#server) throw new ModelBridgeError("already_running", "The model bridge is already listening.");
		const server = createServer((request, response) => {
			const task = this.#handle(request, response);
			this.#inflight.add(task);
			void task.finally(() => this.#inflight.delete(task)).catch(() => {});
		});
		this.#server = server;
		server.on("error", (error) => {
			this.#emit({ event: "server_error", code: error?.code ?? "server_error" });
		});
		try {
			await new Promise((resolve, reject) => {
				const onError = (error) => {
					server.off("listening", onListening);
					const code = error?.code === "EADDRINUSE" ? "port_in_use" : "listen_failed";
					const message =
						code === "port_in_use"
							? `The bridge could not bind ${this.#config.host}:${this.#config.port}: the port is already in use.`
							: `The bridge could not bind ${this.#config.host}:${this.#config.port}.`;
					reject(new ModelBridgeError(code, message));
				};
				const onListening = () => {
					server.off("error", onError);
					resolve();
				};
				server.once("error", onError);
				server.once("listening", onListening);
				server.listen(this.#config.port, this.#config.host);
			});
		} catch (error) {
			if (this.#server === server) this.#server = null;
			try {
				server.close();
			} catch {
			}
			throw error;
		}
		this.#address = server.address();
		return this.status();
	}

	async close() {
		if (this.#closing) return await this.#closing;
		const server = this.#server;
		if (!server) return;
		this.#server = null;
		this.#address = null;
		const closing = (async () => {
			await new Promise((resolve) => {
				server.close(() => resolve());
				if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
			});
			await Promise.allSettled([...this.#inflight]);
		})();
		this.#closing = closing.finally(() => {
			this.#closing = null;
		});
		return await this.#closing;
	}

	#sendJson(response, status, payload, record) {
		const body = Buffer.from(JSON.stringify(payload), "utf8");
		response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": body.length, connection: "close" });
		response.end(body);
		record.status = status;
		record.responseBytes = body.length;
	}

	async #handle(request, response) {
		const started = performance.now();
		let route = "/";
		try {
			route = new URL(request.url ?? "/", "http://bridge.invalid").pathname;
		} catch {
			route = "/";
		}
		const record = {
			event: "request",
			id: randomUUID(),
			method: request.method ?? "UNKNOWN",
			route,
			model: this.#config.model,
			status: 0,
			requestBytes: 0,
			responseBytes: 0,
			durationMs: 0,
		};
		try {
			const config = this.#config;
			if (route === "/v1/models" && request.method === "GET") {
				if (!this.#authorized(request)) {
					this.#sendJson(response, 401, errorBody("Invalid or missing authentication token", "authentication_error"), record);
					return;
				}
				const model = { id: config.model, object: "model", type: "model", owned_by: "pi-agent-bridge" };
				if (config.contextWindow !== undefined) model.max_input_tokens = config.contextWindow;
				this.#sendJson(response, 200, { object: "list", data: [model] }, record);
				return;
			}
			if (route !== config.route || request.method !== "POST") {
				this.#sendJson(response, 404, errorBody("The requested bridge route does not exist.", "not_found_error"), record);
				return;
			}
			if (!this.#authorized(request)) {
				this.#sendJson(response, 401, errorBody("Invalid or missing authentication token", "authentication_error"), record);
				return;
			}
			const body = await readRequestBody(request, MAX_BRIDGE_REQUEST_BYTES);
			record.requestBytes = body.bytes;
			let payload;
			try {
				payload = JSON.parse(body.buffer.toString("utf8"));
			} catch {
				throw new ModelBridgeError("invalid_json", "The request body must be a JSON object.");
			}
			if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
				throw new ModelBridgeError("invalid_json", "The request body must be a JSON object.");
			}
			const forwarded = { ...payload, model: config.model };
			const headers = {
				"content-type": "application/json",
				accept: typeof request.headers.accept === "string" ? request.headers.accept : "application/json, text/event-stream",
				"accept-encoding": "identity",
			};
			if (config.protocol === "anthropic-messages") {
				headers["x-api-key"] = config.authToken;
				headers["anthropic-version"] = typeof request.headers["anthropic-version"] === "string" ? request.headers["anthropic-version"] : "2023-06-01";
			} else {
				headers.authorization = `Bearer ${config.authToken}`;
			}
			const abort = new AbortController();
			const abortOnEarlyClose = () => {
				if (!response.writableEnded) abort.abort();
			};
			response.on("close", abortOnEarlyClose);
			let upstreamResponse;
			try {
				upstreamResponse = await this.#fetchImpl(config.upstreamUrl, {
					method: "POST",
					headers,
					body: JSON.stringify(forwarded),
					signal: abort.signal,
					redirect: "error",
				});
			} catch {
				if (!response.headersSent && !response.destroyed) {
					record.errorCode = "upstream_unreachable";
					this.#sendJson(response, 502, errorBody("The configured upstream request failed.", "upstream_error"), record);
				}
				return;
			}
			record.status = upstreamResponse.status;
			const responseHeaders = {};
			responseHeaders.connection = "close";
			for (const name of ["content-type", "cache-control", "x-request-id", "request-id", "retry-after"]) {
				const value = upstreamResponse.headers.get(name);
				if (value !== null) responseHeaders[name] = value;
			}
			if (!upstreamResponse.body) {
				response.writeHead(upstreamResponse.status, responseHeaders);
				response.end();
				return;
			}
			let responseBytes = 0;
			const counter = new Transform({
				transform(chunk, _encoding, callback) {
					responseBytes += chunk.length;
					callback(null, chunk);
				},
			});
			response.writeHead(upstreamResponse.status, responseHeaders);
			try {
				await pipeline(Readable.fromWeb(upstreamResponse.body), counter, response);
			} catch {
				record.errorCode = abort.signal.aborted ? "client_cancelled" : "upstream_stream_failed";
				if (!response.destroyed) response.destroy();
			} finally {
				record.responseBytes = responseBytes;
				response.off("close", abortOnEarlyClose);
			}
		} catch (error) {
			if (!response.headersSent && !response.destroyed) {
				const code = error instanceof ModelBridgeError ? error.code : "bridge_error";
				record.errorCode = code;
				if (code === "request_too_large") {
					this.#sendJson(response, 413, errorBody(error.message, "invalid_request_error"), record);
				} else if (code === "invalid_json" || code === "invalid_request") {
					this.#sendJson(response, 400, errorBody(error.message, "invalid_request_error"), record);
				} else {
					this.#sendJson(response, 500, errorBody("The local bridge request failed.", "bridge_error"), record);
				}
			} else if (!response.destroyed) {
				response.destroy();
			}
		} finally {
			record.durationMs = Math.max(0, Math.round(performance.now() - started));
			this.#emit(record);
		}
	}

	#authorized(request) {
		const expected = this.#config.clientToken;
		if (!expected) return true;
		return sameSecret(incomingToken(request.headers), expected);
	}
}
