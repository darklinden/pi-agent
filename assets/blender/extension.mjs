import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "./gateway.mjs";
import { resolveBlenderPaths } from "./home.mjs";
import { createBlenderPythonTool } from "./python-tool.mjs";
import { createBlenderSessionTool } from "./session-tool.mjs";

const DEFAULT_PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const COMMAND_VALUES = ["status", "doctor", "help"];

function formatGatewayLine(gateway) {
	return `${gateway.state} ${gateway.address ?? `127.0.0.1:${gateway.port}`} · ${gateway.gatewayId} · pid ${gateway.pid} · up ${Math.round(gateway.uptimeMs / 1000)}s`;
}

export function formatBlenderStatus(status) {
	const lines = [];
	const readyCount = status.addon.instances.filter((instance) => instance.ready).length;
	const headline = status.ready ? "ready" : status.ok ? "waiting for addon" : status.gateway.state;
	lines.push(`pi-blender status: ${headline}`);
	lines.push(`gateway: ${formatGatewayLine(status.gateway)}`);
	lines.push(`home: ${status.home.stateDir} · host ${status.home.hostId} · lock ${status.home.lockHeld ? "held" : "not held"}`);
	const noun = readyCount === 1 ? "instance" : "instances";
	lines.push(`addon: ${status.addon.ready ? `ready (${readyCount} ${noun})` : `waiting (${readyCount} ready)`} · protocol ${status.addon.protocol} · addon ${status.addon.version} · ${status.addon.connections} socket${status.addon.connections === 1 ? "" : "s"}`);
	for (const instance of status.addon.instances) {
		lines.push(`  - ${instance.instanceId} [${instance.kind}] ${instance.version} · project "${instance.project}" · epoch ${instance.epoch} · ${instance.ready ? "ready" : "not ready"}`);
	}
	if (status.addon.lastHandshakeError) lines.push(`last handshake error: ${status.addon.lastHandshakeError.code}: ${status.addon.lastHandshakeError.message}`);
	lines.push(`Blender: ${status.blender.available ? `${status.blender.exe} (${status.blender.source})` : `not found (${status.blender.source})`}`);
	lines.push(`vision: ${status.vision.backend}/${status.vision.model} (automatic downloads disabled)`);
	if (status.config.warnings.length > 0) {
		lines.push(`config warnings: ${status.config.warnings.length}`);
		for (const warning of status.config.warnings) lines.push(`  - ${warning}`);
	}
	return lines.join("\n");
}

export function formatBlenderDoctor(doctor) {
	const lines = [];
	lines.push(`pi-blender doctor: ${doctor.kind}`);
	lines.push(`gateway: ${formatGatewayLine(doctor.gateway)}`);
	lines.push(`home: ${doctor.home.stateDir} · host ${doctor.home.hostId} · ${doctor.home.source}`);
	lines.push(`config: ${doctor.config.configFile ?? "defaults"} · guard root ${doctor.config.guardRoot}`);
	lines.push(`addon: ${doctor.addon.ready ? `${doctor.addon.count} ready` : "not ready"} · protocol ${doctor.addon.protocol} · addon ${doctor.addon.version}`);
	if (doctor.addon.lastHandshakeError) lines.push(`last handshake error: ${doctor.addon.lastHandshakeError.code}: ${doctor.addon.lastHandshakeError.message}`);
	for (const instance of doctor.addon.instances) {
		lines.push(`  - ${instance.instanceId} [${instance.kind}] ${instance.version} · project "${instance.project}" · epoch ${instance.epoch}`);
	}
	lines.push(`Blender: ${doctor.blender.available ? `${doctor.blender.exe}${doctor.blender.version ? ` · ${doctor.blender.version}` : ""} (${doctor.blender.source})` : `not found (${doctor.blender.source})`}`);
	lines.push(`bundle: addon ${doctor.bundle.addonVersion} / protocol ${doctor.bundle.addonProtocol} · archive ${doctor.bundle.archiveMatchesManifest ? "verified" : "mismatch"} · runtime ${doctor.bundle.runtimeFiles} files ${doctor.bundle.runtimeMatchesManifest ? "verified" : "mismatch"} · licenses ${doctor.bundle.licensesPresent ? "present" : "missing"}`);
	lines.push(`vision: ${doctor.vision.backend}/${doctor.vision.model} (automatic downloads disabled; no model was fetched)`);
	lines.push("checks:");
	for (const check of doctor.checks) lines.push(`  [${check.ok ? "ok" : "fail"}] ${check.id}${check.detail ? ` — ${check.detail}` : ""}`);
	if (doctor.warnings.length > 0) {
		lines.push("warnings:");
		for (const warning of doctor.warnings) lines.push(`  - ${warning}`);
	}
	return lines.join("\n");
}

function usage() {
	return "Usage: /blender status|doctor\n  status  show the local Gateway, ready addon instances and configuration\n  doctor  check home ownership, bundled assets, addon health and local Blender availability";
}

export function callerForContext(ctx, gateway) {
	const ownSessionId = String(ctx?.sessionManager?.getSessionId?.() ?? ctx?.sessionId ?? "ephemeral");
	const header = typeof ctx?.sessionManager?.getHeader === "function" ? ctx.sessionManager.getHeader() : null;
	const parentSession = header && typeof header === "object" ? header.parentSession : undefined;
	if (parentSession) {
		const agentId = ctx?.agentId || ctx?.agentName || ownSessionId;
		return { hostId: gateway.paths.hostId, sessionId: String(parentSession), agentId: String(agentId), role: "subagent" };
	}
	return { hostId: gateway.paths.hostId, sessionId: ownSessionId, agentId: "main", role: "main" };
}

export function createBlenderExtension(options = {}) {
	const baseEnv = options.env ?? process.env;
	const agentDirValue = options.agentDir ?? baseEnv.PI_CODING_AGENT_DIR;
	if (typeof agentDirValue !== "string" || agentDirValue.trim() === "") {
		throw new Error("pi-blender extension requires PI_CODING_AGENT_DIR or an explicit agentDir scoped to pi-home/pi-blender.");
	}
	const agentDir = resolveBlenderPaths(resolve(agentDirValue)).home;
	let gateway = null;
	let startPromise = null;

	async function startHost(ctx) {
		if (gateway?.state === "listening") return gateway;
		if (startPromise) return startPromise;
		startPromise = (async () => {
			try {
				const env = options.env ?? process.env;
				const candidate = createBlenderGateway({
					...options,
					agentDir,
					env,
					projectRoot: options.projectRoot ?? env.PI_AGENT_ROOT ?? DEFAULT_PROJECT_ROOT,
					homedir: options.homedir ?? env.HOME ?? os.homedir(),
					cwd: options.cwd ?? ctx?.cwd ?? process.cwd(),
				});
				gateway = candidate;
				await candidate.start();
				return candidate;
			} catch (error) {
				if (gateway?.state !== "listening") gateway = null;
				ctx?.ui?.notify?.(`pi-blender host failed to start: ${error.message}`, "error");
				throw error;
			} finally {
				startPromise = null;
			}
		})();
		return startPromise;
	}

	async function stopHost() {
		if (startPromise) {
			try {
				await startPromise;
			} catch {}
		}
		const current = gateway;
		gateway = null;
		if (current && current.state === "listening") await current.stop();
	}

	async function handleCommand(args, ctx) {
		const tokens = String(args ?? "").trim().split(/\s+/).filter(Boolean);
		const action = (tokens[0] ?? "help").toLowerCase();
		const notify = (message, type) => ctx?.ui?.notify?.(message, type);
		if (action === "help" || action === "--help" || action === "-h") {
			const text = usage();
			notify(text, "info");
			return { ok: true, command: "help", text };
		}
		if (action !== "status" && action !== "doctor") {
			const text = `Unknown /blender action: ${tokens[0]}\n${usage()}`;
			notify(text, "error");
			return { ok: false, command: "unknown", text };
		}
		let report;
		try {
			const host = await startHost(ctx);
			report = action === "status" ? host.status() : await host.doctor();
		} catch (error) {
			const text = `pi-blender ${action} failed: ${error.message}`;
			notify(text, "error");
			return { ok: false, command: action, error: { code: error.code ?? null, message: error.message }, text };
		}
		if (action === "status") {
			const text = formatBlenderStatus(report);
			notify(text, "info");
			return { ok: true, command: "status", status: report, text };
		}
		const extra = tokens.slice(1);
		if (extra.length > 0) {
			const text = `pi-blender doctor ${extra.join(" ")}: no changes were made. Automatic provisioning or repair is not implemented by this host slice; use the checklist below to fix prerequisites locally.\n${formatBlenderDoctor(report)}`;
			notify(text, "error");
			return { ok: false, command: "doctor", kind: report.kind, doctor: report, text };
		}
		const text = formatBlenderDoctor(report);
		notify(text, report.kind === "ok" ? "info" : "warning");
		return { ok: true, command: "doctor", kind: report.kind, doctor: report, text };
	}

	return function piBlenderExtension(pi) {
		if (typeof pi.registerTool === "function") {
			pi.registerTool(
				createBlenderSessionTool({
					ensureHost: (ctx) => startHost(ctx),
					callerFor: (ctx, gateway) => callerForContext(ctx, gateway),
				}),
			);
			pi.registerTool(
				createBlenderPythonTool({
					ensureHost: (ctx) => startHost(ctx),
					callerFor: (ctx, gateway) => callerForContext(ctx, gateway),
				}),
			);
		}
		pi.on("session_start", async (_event, ctx) => {
			await startHost(ctx);
		});
		pi.on("session_shutdown", async () => {
			await stopHost();
		});
		pi.registerCommand("blender", {
			description: "Inspect the pi-blender host: status and doctor diagnostics for Gateway, addon and bundled dependencies",
			getArgumentCompletions(argumentPrefix) {
				const prefix = String(argumentPrefix ?? "");
				if (/\s/.test(prefix)) return null;
				const items = COMMAND_VALUES.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
				return items.length > 0 ? items : null;
			},
			async handler(args, ctx) {
				return handleCommand(args, ctx);
			},
		});
	};
}

export default function blenderExtension(pi) {
	return createBlenderExtension()(pi);
}
