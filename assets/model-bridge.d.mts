export const DEFAULT_BRIDGE_HOST: string;
export const DEFAULT_BRIDGE_PORT: number;
export const MAX_BRIDGE_REQUEST_BYTES: number;
export type BridgeProtocol = "anthropic-messages" | "openai-completions" | "openai-responses";
export const BRIDGE_ROUTES: Readonly<Record<BridgeProtocol, string>>;

export class ModelBridgeError extends Error {
	readonly code: string;
	constructor(code: string, message: string);
}

export interface BridgeConfig {
	host: string;
	port: number;
	protocol: BridgeProtocol;
	route: string;
	upstreamUrl: string;
	authToken: string;
	model: string;
	contextWindow?: number;
	clientToken?: string;
}

export interface BridgeRequestLog {
	event: "request";
	id: string;
	method: string;
	route: string;
	model: string;
	status: number;
	requestBytes: number;
	responseBytes: number;
	durationMs: number;
	errorCode?: string;
}

export interface BridgeServerLog {
	event: "server_error";
	code: string;
}

interface BridgeStatusFields {
	protocol: BridgeProtocol;
	route: string;
	model: string;
	host: string;
	contextWindow?: number;
}

export interface StoppedBridgeStatus extends BridgeStatusFields {
	state: "stopped";
}

export interface ListeningBridgeStatus extends BridgeStatusFields {
	state: "listening";
	port: number;
	url: string;
}

export type BridgeStatus = StoppedBridgeStatus | ListeningBridgeStatus;

export function resolveBridgeConfig(options?: { env?: Record<string, string | undefined> }): BridgeConfig;

export class ModelBridge {
	constructor(options: {
		config: BridgeConfig;
		fetchImpl?: typeof fetch;
		log?: (entry: BridgeRequestLog | BridgeServerLog) => void;
	});
	status(): BridgeStatus;
	start(): Promise<ListeningBridgeStatus>;
	close(): Promise<void>;
}
