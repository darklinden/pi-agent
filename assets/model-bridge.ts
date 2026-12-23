import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ModelBridge, ModelBridgeError, resolveBridgeConfig } from "./model-bridge.mjs";

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function failure(error: unknown) {
	const code = error instanceof ModelBridgeError ? error.code : "model_bridge_error";
	return { content: [{ type: "text" as const, text: `Model bridge error (${code}): ${errorMessage(error)}` }], details: { code }, isError: true };
}

function success(text: string, details: unknown) {
	return { content: [{ type: "text" as const, text }], details };
}

export default function (pi: ExtensionAPI) {
	let bridge: ModelBridge | null = null;
	let config: ReturnType<typeof resolveBridgeConfig> | undefined;
	let configError: unknown;
	try {
		config = resolveBridgeConfig({ env: process.env });
	} catch (error) {
		configError = error;
	}
	const stopped = () => ({ state: "stopped", ...(config ? { protocol: config.protocol, route: config.route, model: config.model, host: config.host, ...(config.contextWindow === undefined ? {} : { contextWindow: config.contextWindow }) } : {}) });

	pi.on("session_shutdown", async () => {
		if (!bridge) return;
		await bridge.close();
		bridge = null;
	});

	pi.registerTool({
		name: "model_bridge_status",
		label: "Model Bridge Status",
		description: "Report the optional loopback model bridge state, matching-protocol route, forced model and declared context window. Does not contact the upstream.",
		parameters: Type.Object({}),
		async execute() {
			if (configError) return failure(configError);
			const status = bridge?.status();
			return success(`Model bridge is ${status?.state ?? "stopped"}${status?.state === "listening" ? ` at ${status.url}` : ""}.`, status ?? stopped());
		},
	});

	pi.registerTool({
		name: "model_bridge_start",
		label: "Model Bridge Start",
		description: "Explicitly start a loopback HTTP bridge for the configured single upstream protocol. It offers /v1/models and only the matching POST route. Context window is local metadata and logs contain metadata only, never prompts, responses, headers or tokens.",
		parameters: Type.Object({}),
		async execute() {
			try {
				if (configError) throw configError;
				if (!config) throw new ModelBridgeError("unconfigured", "Model bridge configuration is unavailable.");
				const existing = bridge?.status();
				if (existing?.state === "listening") return success(`Model bridge already listening at ${existing.url}.`, existing);
				const candidate = new ModelBridge({ config });
				const started = await candidate.start();
				bridge = candidate;
				return success(`Model bridge listening at ${started.url} for ${started.protocol} (${started.route}), model ${started.model}${started.contextWindow === undefined ? ", context window undeclared" : `, context window ${started.contextWindow}`}.`, started);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "model_bridge_stop",
		label: "Model Bridge Stop",
		description: "Stop accepting new bridge connections and wait for in-flight requests to finish. Safe when the bridge is already stopped or unconfigured.",
		parameters: Type.Object({}),
		async execute() {
			try {
				if (bridge) {
					await bridge.close();
					bridge = null;
				}
				return success("Model bridge is stopped.", stopped());
			} catch (error) {
				return failure(error);
			}
		},
	});
}
