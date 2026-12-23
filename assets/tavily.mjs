const DEFAULT_URL = "https://mcp.tavily.com/mcp/";
const CAPABILITY = "tavily-mcp";
const PROTOCOL_VERSION = "2025-06-18";
const HEADER_REFERENCE = "Bearer ${TAVILY_API_KEY}";
const TIMEOUT_MS = 15000;

const HELP = [
	"Usage: pi-agent-tavily status [--json]",
	"       pi-agent-tavily search <query> [--max-results N] [--json]",
	"",
	"Report or use the optional Tavily MCP service. pi reads the generated",
	"<home>/mcp.json row for interactive sessions; this entry provides a bounded",
	"search client for the same hosted MCP endpoint using TAVILY_API_KEY.",
	"",
	"Configuration:",
	"  TAVILY_API_KEY       required for search; whitespace-only counts as missing",
	"  PIA_TAVILY=off       explicitly disable the capability",
	"  PIA_TAVILY_URL       optional HTTPS endpoint, or loopback HTTP for a mock;",
	"                       defaults to https://mcp.tavily.com/mcp/",
	"  --max-results N      optional integer from 1 through 20",
	"  --json               emit one machine-readable object",
	"",
	"States: configured, unconfigured (missing key), disabled (explicit off).",
	"Search sends only the query and bounded result count to the configured MCP",
	"server with Authorization: Bearer ${TAVILY_API_KEY}; the key is never logged.",
	"Live search requires user authorization and a real credential.",
	"Exit codes: 0 status or successful search, 1 disabled/unconfigured/service error, 2 usage error.",
	"",
].join("\n");

class TavilyError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

function publicStatus(config) {
	if (config.state === "configured") {
		return {
			capability: CAPABILITY,
			state: "configured",
			url: config.url,
			header: HEADER_REFERENCE,
			keySource: "TAVILY_API_KEY",
			message: "Tavily MCP is configured; the authorization header resolves TAVILY_API_KEY at request time.",
		};
	}
	return {
		capability: CAPABILITY,
		state: config.state,
		reason: config.reason,
		message: config.message,
	};
}

export function resolveTavilyConfig(env = process.env) {
	if (env.PIA_TAVILY === "off") {
		return {
			state: "disabled",
			reason: "off",
			message: "Tavily MCP is disabled by PIA_TAVILY=off.",
		};
	}
	const rawKey = typeof env.TAVILY_API_KEY === "string" ? env.TAVILY_API_KEY : "";
	const key = rawKey.trim();
	if (!key) {
		return {
			state: "unconfigured",
			reason: "missing_key",
			message: "Tavily MCP is unconfigured: TAVILY_API_KEY is not set; set it or use PIA_TAVILY=off to disable.",
		};
	}
	let parsed;
	try {
		parsed = new URL(env.PIA_TAVILY_URL || DEFAULT_URL);
	} catch {
		return {
			state: "unconfigured",
			reason: "invalid_url",
			message: "Tavily MCP is unconfigured: PIA_TAVILY_URL is not a valid URL.",
		};
	}
	const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]" || parsed.hostname === "::1";
	if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) || parsed.username || parsed.password) {
		return {
			state: "unconfigured",
			reason: "invalid_url",
			message: "Tavily MCP is unconfigured: PIA_TAVILY_URL must be HTTPS or a loopback HTTP URL without embedded credentials.",
		};
	}
	return {
		state: "configured",
		url: parsed.href,
		header: HEADER_REFERENCE,
		key,
	};
}

function redact(text, key) {
	const value = String(text ?? "");
	return key ? value.split(key).join("[redacted]") : value;
}

function redactValue(value, key) {
	if (!key) return value;
	if (typeof value === "string") return redact(value, key);
	if (Array.isArray(value)) return value.map((entry) => redactValue(entry, key));
	if (value && typeof value === "object") {
		const output = {};
		for (const [name, entry] of Object.entries(value)) output[name] = redactValue(entry, key);
		return output;
	}
	return value;
}

function rpcErrorMessage(error, key) {
	if (!error || typeof error !== "object") return "unknown JSON-RPC error";
	const code = typeof error.code === "number" || typeof error.code === "string" ? `${error.code}: ` : "";
	const message = typeof error.message === "string" ? error.message : "request failed";
	return redact(`${code}${message}`, key).replace(/\s+/g, " ").trim().slice(0, 300);
}

function parseRpcMessages(text, contentType, key) {
	const messages = [];
	const mediaType = String(contentType || "").toLowerCase();
	if (mediaType.includes("text/event-stream")) {
		let data = [];
		const flush = () => {
			if (data.length === 0) return;
			const joined = data.join("\n");
			data = [];
			try {
				const parsed = JSON.parse(joined);
				if (Array.isArray(parsed)) messages.push(...parsed);
				else messages.push(parsed);
			} catch {
				throw new TavilyError("protocol_error", "Tavily MCP returned an invalid event-stream response.");
			}
		};
		for (const line of text.split(/\r?\n/)) {
			if (line === "") flush();
			else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
		}
		flush();
		return messages;
	}
	if (text.trim() === "") return messages;
	try {
		const parsed = JSON.parse(text);
		if (Array.isArray(parsed)) return parsed;
		return [parsed];
	} catch {
		throw new TavilyError("protocol_error", redact("Tavily MCP returned an invalid JSON-RPC response.", key));
	}
}

async function rpcExchange(session, method, params, notification = false) {
	const id = notification ? undefined : session.nextId++;
	const headers = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		authorization: `Bearer ${session.config.key}`,
		"mcp-protocol-version": PROTOCOL_VERSION,
	};
	if (session.sessionId) {
		headers["mcp-session-id"] = session.sessionId;
	}
	const payload = { jsonrpc: "2.0", method, params: params ?? {} };
	if (!notification) payload.id = id;
	let response;
	try {
		response = await fetch(session.config.url, {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (error) {
		if (error?.name === "TimeoutError" || error?.name === "AbortError") {
			throw new TavilyError("timeout", "Tavily MCP request timed out.");
		}
		throw new TavilyError("network_error", "Tavily MCP request failed before receiving an HTTP response.");
	}
	const sessionHeader = response.headers.get("mcp-session-id");
	if (sessionHeader) session.sessionId = sessionHeader;
	if (!response.ok) {
		await response.text().catch(() => "");
		throw new TavilyError("http_error", `Tavily MCP request failed with HTTP ${response.status}.`);
	}
	const text = await response.text().catch(() => {
		throw new TavilyError("network_error", "Tavily MCP response could not be read.");
	});
	if (notification) return null;
	let messages;
	try {
		messages = parseRpcMessages(text, response.headers.get("content-type"), session.config.key);
	} catch (error) {
		if (error instanceof TavilyError) throw error;
		throw new TavilyError("protocol_error", "Tavily MCP returned an unreadable response.");
	}
	const match = messages.find((message) => message && typeof message === "object" && message.id === id);
	if (!match) throw new TavilyError("protocol_error", `Tavily MCP returned no JSON-RPC response for ${method}.`);
	if (match.error) throw new TavilyError("rpc_error", `Tavily MCP ${method} failed: ${rpcErrorMessage(match.error, session.config.key)}`);
	return match.result;
}

function extractSearchPayload(result, query, toolName, key) {
	if (!result || typeof result !== "object") {
		throw new TavilyError("protocol_error", "Tavily MCP search returned no result object.");
	}
	const textParts = Array.isArray(result.content)
		? result.content.filter((entry) => entry && entry.type === "text" && typeof entry.text === "string").map((entry) => entry.text)
		: [];
	if (result.isError) {
		const detail = redact(textParts.join(" ").trim() || "tool returned an error", key).slice(0, 400);
		throw new TavilyError("tool_error", `Tavily MCP search failed: ${detail}`);
	}
	let payload;
	if (result.structuredContent && typeof result.structuredContent === "object" && !Array.isArray(result.structuredContent)) {
		payload = result.structuredContent;
	} else if (textParts.length > 0) {
		try {
			const parsed = JSON.parse(textParts[0]);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed;
			else payload = { answer: textParts.join("\n"), results: [] };
		} catch {
			payload = { answer: textParts.join("\n"), results: [] };
		}
	} else {
		throw new TavilyError("protocol_error", "Tavily MCP search returned no readable content.");
	}
	if (!Array.isArray(payload.results)) payload = { ...payload, results: [] };
	const sanitized = redactValue(payload, key);
	return {
		...sanitized,
		state: "ok",
		capability: CAPABILITY,
		tool: toolName,
		query: typeof sanitized.query === "string" ? sanitized.query : query,
		results: sanitized.results,
	};
}

export async function searchTavily(config, query, options = {}) {
	if (!config || config.state !== "configured") {
		throw new TavilyError(config?.reason || "unconfigured", config?.message || "Tavily MCP is unconfigured.");
	}
	const normalized = typeof query === "string" ? query.trim() : "";
	if (!normalized) throw new TavilyError("invalid_query", "A non-empty search query is required.");
	if (normalized.length > 2000) throw new TavilyError("invalid_query", "The search query must be at most 2000 characters.");
	if (options.maxResults !== undefined) {
		if (!Number.isInteger(options.maxResults) || options.maxResults < 1 || options.maxResults > 20) {
			throw new TavilyError("invalid_max_results", "max-results must be an integer from 1 through 20.");
		}
	}
	const session = { config, sessionId: null, nextId: 1 };
	const initialized = await rpcExchange(session, "initialize", {
		protocolVersion: PROTOCOL_VERSION,
		capabilities: {},
		clientInfo: { name: "pi-agent-tavily", version: "1.0.0" },
	});
	if (!initialized || typeof initialized !== "object") {
		throw new TavilyError("protocol_error", "Tavily MCP initialize returned no server information.");
	}
	if (initialized.protocolVersion !== PROTOCOL_VERSION) {
		throw new TavilyError("protocol_error", `Tavily MCP did not accept the requested protocol version ${PROTOCOL_VERSION}.`);
	}
	await rpcExchange(session, "notifications/initialized", {}, true);
	const listed = await rpcExchange(session, "tools/list", {});
	const tools = Array.isArray(listed?.tools) ? listed.tools : [];
	const tool = tools.find((entry) => entry?.name === "tavily_search") || tools.find((entry) => typeof entry?.name === "string" && entry.name.endsWith("_search"));
	if (!tool) throw new TavilyError("tool_unavailable", "Tavily MCP did not expose a tavily_search tool.");
	const args = { query: normalized };
	if (options.maxResults !== undefined) args.max_results = options.maxResults;
	const called = await rpcExchange(session, "tools/call", { name: tool.name, arguments: args });
	return extractSearchPayload(called, normalized, tool.name, config.key);
}

function parseCli(argv) {
	const options = { help: false, json: false, maxResults: undefined, positionals: [] };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--json") options.json = true;
		else if (arg === "--max-results") {
			if (index + 1 >= argv.length) throw new Error("--max-results requires an integer");
			options.maxResults = Number(argv[index + 1]);
			index += 1;
		} else if (arg.startsWith("--max-results=")) options.maxResults = Number(arg.slice("--max-results=".length));
		else if (arg.startsWith("-")) throw new Error(`unknown argument: ${arg}`);
		else options.positionals.push(arg);
	}
	return options;
}

function writeStatus(status, json, stdout) {
	if (json) {
		stdout.write(`${JSON.stringify(status, null, 2)}\n`);
		return;
	}
	if (status.state === "configured") {
		stdout.write(`Tavily MCP: configured (${status.header}; key from ${status.keySource}; ${status.url})\n`);
	} else if (status.state === "disabled") {
		stdout.write(`${status.message}\n`);
	} else {
		stdout.write(`${status.message}\n`);
	}
}

function writeSearch(report, json, stdout) {
	if (json) {
		stdout.write(`${JSON.stringify(report, null, 2)}\n`);
		return;
	}
	stdout.write(`Tavily results for "${report.query}":\n`);
	if (report.results.length === 0) stdout.write("  (no results)\n");
	report.results.forEach((entry, index) => {
		stdout.write(`${index + 1}. ${entry.title || "(untitled)"}\n`);
		if (entry.url) stdout.write(`   ${entry.url}\n`);
		if (entry.content) stdout.write(`   ${String(entry.content).replace(/\s+/g, " ").trim()}\n`);
	});
	if (typeof report.answer === "string" && report.answer) stdout.write(`Answer: ${report.answer}\n`);
}

export async function runTavilyCli(argv = [], io = {}) {
	const stdout = io.stdout || process.stdout;
	const stderr = io.stderr || process.stderr;
	let options;
	try {
		options = parseCli(argv);
	} catch (error) {
		stderr.write(`pi-agent-tavily: ${error.message}\n`);
		return 2;
	}
	if (options.help) {
		stdout.write(HELP);
		return 0;
	}
	const command = options.positionals[0];
	if (!command) {
		stderr.write("pi-agent-tavily: a command is required (status or search); try --help\n");
		return 2;
	}
	if (command !== "status" && command !== "search") {
		stderr.write(`pi-agent-tavily: unknown command: ${command}; try --help\n`);
		return 2;
	}
	const config = resolveTavilyConfig(io.env || process.env);
	if (command === "status") {
		if (options.positionals.length > 1 || options.maxResults !== undefined) {
			stderr.write("pi-agent-tavily: status accepts no extra arguments; try --help\n");
			return 2;
		}
		writeStatus(publicStatus(config), options.json, stdout);
		return 0;
	}
	const query = options.positionals.slice(1).join(" ").trim();
	if (!query) {
		stderr.write("pi-agent-tavily: search requires a non-empty query; try --help\n");
		return 2;
	}
	if (options.maxResults !== undefined && (!Number.isInteger(options.maxResults) || options.maxResults < 1 || options.maxResults > 20)) {
		stderr.write("pi-agent-tavily: --max-results must be an integer from 1 through 20\n");
		return 2;
	}
	if (config.state !== "configured") {
		if (options.json) stdout.write(`${JSON.stringify({ capability: CAPABILITY, state: "error", error: { code: config.reason, message: config.message } }, null, 2)}\n`);
		else stderr.write(`pi-agent-tavily: ${config.message}\n`);
		return 1;
	}
	try {
		const report = await searchTavily(config, query, { maxResults: options.maxResults });
		writeSearch(report, options.json, stdout);
		return 0;
	} catch (error) {
		const code = error instanceof TavilyError ? error.code : "search_failed";
		const message = redact(error instanceof TavilyError ? error.message : "Tavily MCP search failed.", config.key);
		if (options.json) stdout.write(`${JSON.stringify({ capability: CAPABILITY, state: "error", error: { code, message } }, null, 2)}\n`);
		else stderr.write(`pi-agent-tavily: ${message}\n`);
		return 1;
	}
}
