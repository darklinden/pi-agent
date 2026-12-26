import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "./gateway.mjs";
import { resolveBlenderPaths } from "./home.mjs";
import { createBlenderInspectTool } from "./inspect-tool.mjs";
import { createBlenderOpTool } from "./op-tool.mjs";
import { createBlenderPythonTool } from "./python-tool.mjs";
import { createBlenderRunTool } from "./run-tool.mjs";
import { createBlenderSeeTool } from "./see-tool.mjs";
import { createBlenderSessionTool } from "./session-tool.mjs";
import { createVirtualGuiPermission } from "./virtual-gui-permission.mjs";
import { runVirtualGuiDoctorFix } from "./virtual-gui-doctor.mjs";

const DEFAULT_PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const COMMAND_VALUES = ["status", "doctor", "jobs", "presence", "virtual-gui", "help"];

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
	if (status.virtualGui) {
		const virtualGui = status.virtualGui;
		const permission = virtualGui.permission?.allowed === true ? "allowed" : "denied";
		lines.push(`virtual-gui: ${virtualGui.ready ? "ready" : "not ready"} · permission ${permission} (${virtualGui.permission?.source ?? "default"}, runtime-only) · feature ${virtualGui.feature} (${virtualGui.feature_source}) · provider ${virtualGui.provider ?? "none"} · preview ${virtualGui.preview === true} · hardware GL ${virtualGui.hardware_gl === true}`);
	}
	if (status.config.warnings.length > 0) {
		lines.push(`config warnings: ${status.config.warnings.length}`);
		for (const warning of status.config.warnings) lines.push(`  - ${warning}`);
	}
	return lines.join("\n");
}

export function formatBlenderVirtualGui(virtualGui, headline = "virtual-gui") {
	const lines = [];
	const permission = virtualGui.permission || { allowed: false, source: "default", updatedAt: null };
	lines.push(`pi-blender ${headline}: permission ${permission.allowed === true ? "allowed" : "denied"} (${permission.source}${permission.updatedAt ? `, updated ${new Date(permission.updatedAt).toISOString()}` : ""}; runtime-only)`);
	lines.push(`platform: ${virtualGui.platform} · provider: ${virtualGui.provider ?? "none"}${virtualGui.provider_implemented === true ? "" : " (not implemented)"} · feature: ${virtualGui.feature} (${virtualGui.feature_source})`);
	lines.push(`capability: ${virtualGui.ready ? "ready" : "not ready"}${virtualGui.reason ? ` (${virtualGui.reason})` : ""} · needs approval: ${virtualGui.needs_approval === true} · preview: ${virtualGui.preview === true} · hardware GL: ${virtualGui.hardware_gl === true}`);
	if (virtualGui.missing?.length) lines.push(`missing: ${virtualGui.missing.join(", ")}`);
	if (virtualGui.fix) lines.push(`fix: ${virtualGui.fix}`);
	for (const prerequisite of virtualGui.prerequisites || []) {
		const marker = prerequisite.ok ? "ok" : prerequisite.optional ? "optional missing" : "missing";
		lines.push(`  [${marker}] ${prerequisite.id} · ${prerequisite.label} — ${prerequisite.detail}`);
		if (!prerequisite.ok) lines.push(`      install (${prerequisite.needsRoot ? "needs root/admin" : "no root"}): ${prerequisite.install}`);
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
	if (doctor.virtualGui) lines.push(...formatBlenderVirtualGui(doctor.virtualGui).split("\n"));
	lines.push("checks:");
	for (const check of doctor.checks) lines.push(`  [${check.ok ? "ok" : "fail"}] ${check.id}${check.detail ? ` — ${check.detail}` : ""}`);
	if (doctor.warnings.length > 0) {
		lines.push("warnings:");
		for (const warning of doctor.warnings) lines.push(`  - ${warning}`);
	}
	return lines.join("\n");
}

function presenceAgo(value) {
	if (value === null || value === undefined) return "从未";
	const raw = Number(value);
	if (!Number.isFinite(raw) || raw <= 0) return "从未";
	const ageMs = raw > 1e12 ? Date.now() - raw : raw;
	const seconds = Math.max(0, Math.round(ageMs / 1000));
	if (seconds < 60) return `${String(seconds)} s 前`;
	if (seconds < 3600) return `${String(Math.round(seconds / 60))} min 前`;
	if (seconds < 86400) return `${String(Math.round(seconds / 3600))} h 前`;
	return `${String(Math.round(seconds / 86400))} d 前`;
}

function shortLabel(value, max = 28) {
	const textValue = String(value ?? "");
	return textValue.length > max ? `${textValue.slice(0, max - 1)}…` : textValue;
}

export function formatBlenderPresence(state) {
	const presence = state?.presence && typeof state.presence === "object" ? state.presence : {};
	const rows = [];
	for (const session of Array.isArray(presence.sessions) ? presence.sessions : []) {
		const instance = String(session?.instanceId || session?.id || "");
		const tail = instance.split(/[:/]/).filter(Boolean).pop() || "";
		const instanceLabel = `${String(session?.kind || "gui")}:${tail.slice(0, 8) || "-"}`;
		for (const agent of Array.isArray(session?.agents) ? session.agents : []) {
			const at = Number(agent?.lastActivityAt || agent?.lastSeen || 0) || null;
			rows.push({
				shortId: String(agent?.shortId || "A?"),
				name: shortLabel(agent?.displayName) || String(agent?.id || "").slice(0, 8) || "agent",
				where: String(agent?.view?.viewpoint || agent?.activity || "attached"),
				at,
				instance: instanceLabel,
			});
		}
	}
	if (rows.length === 0) return "Blender Presence · 0 agents\n没有 agent 观察过 Blender";
	rows.sort((left, right) => (right.at || 0) - (left.at || 0));
	const lines = [`Blender Presence · ${String(rows.length)} agent${rows.length === 1 ? "" : "s"}`];
	for (const row of rows) lines.push(`${row.shortId} · ${row.name} · ${row.where} · ${row.at ? presenceAgo(row.at) : "从未"} · ${row.instance}`);
	return lines.join("\n");
}

export function formatBlenderJobs(result) {
	if (!result || result.ok !== true) return `取作业列表失败：${String(result?.error || "后端不可达")}`;
	const jobs = Array.isArray(result.jobs) ? result.jobs : [];
	if (jobs.length === 0) return "没有 headless 作业";
	const lines = [`作业 ${String(result.running || 0)} 个在跑 / 共 ${String(result.total || jobs.length)} 个：`];
	for (const job of jobs) {
		const script = job?.script ? String(job.script).split(/[\\/]/).pop() : "";
		lines.push(`  ${String(job?.id || "?")} · ${String(job?.status || "?")} · ${String(Math.round(Number(job?.ms || 0) / 1000))} s${script ? ` · ${script}` : ""}`);
	}
	return lines.join("\n");
}

function usage() {
	return [
		"Usage: /blender status|doctor|jobs|presence|virtual-gui",
		"  status    show the local Gateway, ready addon instances and configuration",
		"  doctor [--fix]  check home ownership, bundled assets, addon health and local Blender availability; --fix runs only the limited documented one-click virtual-gui install plan and never installs automatically at startup",
		"  jobs      read-only view of jobs recorded in this pi-blender home",
		"  presence  read-only list of agent observation poses delivered to Blender",
		"  virtual-gui [status|allow|deny]  human-only runtime permission for Gateway-owned virtual-gui sessions; resets to denied on host stop/reload",
		"  help      show this help",
		"blender_see captures GUI viewport/camera/custom frames and fixed-pose sequences; animation and batch final renders use blender_run(kind=render).",
	].join("\n");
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
	const virtualGuiPermission = createVirtualGuiPermission(false);

	async function startHost(ctx) {
		if (gateway?.state === "listening") return gateway;
		if (startPromise) return startPromise;
		startPromise = (async () => {
			try {
				const env = options.env ?? process.env;
				const candidate = createBlenderGateway({
					...options,
					virtualGuiPermission,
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
		try {
			if (current && current.state === "listening") await current.stop();
		} finally {
			virtualGuiPermission.reset(false);
		}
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
		if (!["status", "doctor", "jobs", "presence", "virtual-gui"].includes(action)) {
			const text = `Unknown /blender action: ${tokens[0]}\n${usage()}`;
			notify(text, "error");
			return { ok: false, command: "unknown", text };
		}
		if (action === "virtual-gui") {
			let host;
			try {
				host = await startHost(ctx);
			} catch (error) {
				const text = `pi-blender virtual-gui failed: ${error.message}`;
				notify(text, "error");
				return { ok: false, command: "virtual-gui", error: { code: error.code ?? null, message: error.message }, text };
			}
			const mode = (tokens[1] ?? "status").toLowerCase();
			if (["allow", "on", "enable"].includes(mode)) virtualGuiPermission.set(true);
			else if (["deny", "off", "disable"].includes(mode)) virtualGuiPermission.set(false);
			else if (mode !== "status") {
				const text = `Unknown virtual-gui mode: ${tokens[1]}\nUsage: /blender virtual-gui [status|allow|deny]`;
				notify(text, "error");
				return { ok: false, command: "virtual-gui", text };
			}
			const report = host.virtualGuiView();
			const text = formatBlenderVirtualGui(report, mode === "allow" || mode === "deny" || mode === "on" || mode === "off" || mode === "enable" || mode === "disable" ? `virtual-gui permission: ${report.permission.allowed ? "allowed" : "denied"}` : "virtual-gui");
			notify(text, report.permission.allowed && !report.ready ? "warning" : "info");
			return { ok: true, command: "virtual-gui", mode, permission: report.permission, virtualGui: report, text };
		}
		if (action === "jobs" || action === "presence") {
			let host;
			try {
				host = await startHost(ctx);
			} catch (error) {
				const text = `${action === "jobs" ? "取作业列表失败" : "取 presence 失败"}：${error.message}`;
				notify(text, "error");
				return { ok: false, command: action, kind: "error", error: { code: error.code ?? null, message: error.message }, text };
			}
			if (action === "jobs") {
				const report = host.hostJobs({ limit: 10 });
				const text = formatBlenderJobs(report);
				notify(text, report.ok ? "info" : "error");
				return { ok: report.ok === true, command: "jobs", kind: report.ok ? "info" : "error", jobs: report, text };
			}
			const report = host.hostState();
			const ok = report?.ok === true;
			const text = ok ? formatBlenderPresence(report) : `取 presence 失败：${String(report?.error || "后端不可达")}`;
			notify(text, ok ? "info" : "error");
			return { ok, command: "presence", kind: ok ? "info" : "error", state: report, text };
		}
		let report;
		let host;
		try {
			host = await startHost(ctx);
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
			if (extra.length === 1 && extra[0] === "--fix") {
				const outcome = await runVirtualGuiDoctorFix({
					report,
					refresh: () => host.doctor(),
					runPlan: (plan) => host.installVirtualGuiPlan(plan),
				});
				notify(outcome.text, outcome.ok ? "info" : "error");
				return { ok: outcome.ok, command: "doctor", kind: outcome.kind, doctor: outcome.report ?? report, fix: true, installResults: outcome.installResults, text: outcome.text };
			}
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
					virtualGuiPermission,
				}),
			);
			pi.registerTool(
				createBlenderPythonTool({
					ensureHost: (ctx) => startHost(ctx),
					callerFor: (ctx, gateway) => callerForContext(ctx, gateway),
				}),
			);
			pi.registerTool(
				createBlenderRunTool({
					ensureHost: (ctx) => startHost(ctx),
					callerFor: (ctx, gateway) => callerForContext(ctx, gateway),
				}),
			);
			pi.registerTool(
				createBlenderSeeTool({
					ensureHost: (ctx) => startHost(ctx),
					callerFor: (ctx, gateway) => callerForContext(ctx, gateway),
				}),
			);
			pi.registerTool(
				createBlenderInspectTool({
					ensureHost: (ctx) => startHost(ctx),
					callerFor: (ctx, gateway) => callerForContext(ctx, gateway),
				}),
			);
			pi.registerTool(
				createBlenderOpTool({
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
			description: "Inspect the pi-blender host: status, doctor diagnostics, read-only jobs and agent presence reported to Blender addon frusta",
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
