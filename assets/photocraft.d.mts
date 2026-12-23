import type { spawn, spawnSync } from "node:child_process";

export const PHOTOCRAFT_VERSION: string;
export const PHOTOCRAFT_PROTOCOL_VERSION: string;
export const PHOTOCRAFT_ALLOWED_MCP_TOOLS: readonly string[];
export const PHOTOCRAFT_CHILD_ENV_KEYS: readonly string[];

export class PhotocraftError extends Error {
	readonly code: string;
	constructor(code: string, message: string);
}

export interface PhotocraftServerInfo {
	name: string;
	version?: string;
}

export interface PhotocraftOpened {
	index?: number;
	width?: number;
	height?: number;
	layers?: number;
	name?: string;
	warnings?: string[];
}

export interface PhotocraftSaved {
	path?: string;
	warnings?: string[];
}

export interface PhotocraftInspectResult {
	input: string;
	opened: PhotocraftOpened;
	inspection: Record<string, unknown>;
}

export interface PhotocraftExportResult {
	input: string;
	output: string;
	opened: PhotocraftOpened;
	saved: PhotocraftSaved;
}

export interface PhotocraftStatus {
	available: true;
	executable: string;
	version: string;
	reviewedVersion: string;
	workspaceRoot: string;
	operations: ["inspect", "export"];
}

export function resolvePhotocraftExecutable(options?: {
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	exists?: (path: string) => boolean;
	pathDelimiter?: string;
}): string;

export function parsePhotocraftVersion(output: unknown): string | null;

export function checkPhotocraftVersion(
	executable: string,
	options?: { spawnSyncImpl?: typeof spawnSync; env?: Record<string, string | undefined> },
): { executable: string; version: string };

export class PhotocraftClient {
	constructor(options: {
		executable: string;
		readRoot?: string | null;
		writeRoot?: string | null;
		cwd?: string;
		env?: Record<string, string | undefined>;
		timeoutMs?: number;
		spawnImpl?: typeof spawn;
	});
	readonly connected: boolean;
	readonly serverInfo: PhotocraftServerInfo | null;
	readonly executable: string;
	start(signal?: AbortSignal): Promise<{ protocolVersion: string; serverInfo: PhotocraftServerInfo }>;
	close(): Promise<void>;
	callTool(name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
}

export interface PhotocraftAdapterOptions {
	workspaceRoot: string;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	spawnSyncImpl?: typeof spawnSync;
	spawnImpl?: typeof spawn;
	pathDelimiter?: string;
	exists?: (path: string) => boolean;
	timeoutMs?: number;
}

export class PhotocraftAdapter {
	constructor(options: PhotocraftAdapterOptions);
	status(): PhotocraftStatus;
	close(): Promise<void>;
	inspect(options?: { inputPath?: string; signal?: AbortSignal }): Promise<PhotocraftInspectResult>;
	exportImage(options?: { inputPath?: string; outputPath?: string; signal?: AbortSignal }): Promise<PhotocraftExportResult>;
}
