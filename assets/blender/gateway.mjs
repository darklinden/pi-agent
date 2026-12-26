import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBlenderConfig } from "./config.mjs";
import { displayCapabilities } from "./display/prerequisites.mjs";
import { buildInstallPlans, runInstallPlan } from "./display/install.mjs";
import { selectDisplayProvider } from "./display/provider.mjs";
import { createVirtualGuiPermission } from "./virtual-gui-permission.mjs";
import {
	asRecord,
	buildCatalogRows,
	classifyInspectCommand,
	COMMAND_CATALOG,
	decodeFlagsOutput,
	FLAGS_CODE,
	INTEGRATION_PROBES,
	INSPECT_TIMEOUT_MS,
	jsonPayload,
	textOf,
} from "./inspect.mjs";
import { callerKey, fail, normalizeCaller, runSessionAction, SessionRegistry, statusForResult } from "./session.mjs";
import { dispatchTxnAction, TransactionService } from "./txn.mjs";
import { createJobExecutor } from "./job-executors.mjs";
import { jobFailure } from "./job-model.mjs";
import { JobQueue, QueueError } from "./job-queue.mjs";
import { JobStore } from "./job-store.mjs";
import { loopAction, opHttpStatus, optAction, planAction, presetAction, RENDER_BUSY_NEXT_ACTION, renderGuardModuleCall } from "./op-gateway.mjs";
import { createExtCheckRuntime } from "./ext-check.mjs";
import { createRenderGuardRuntime } from "./render-guard.mjs";
import { createVisionRuntime } from "./vision/runtime.mjs";
import { buildPythonInvocation, clampFrameSize, parseActOutput, PY_DEFAULT_TIMEOUT_MS, PY_FRAME_TIMEOUT_MS } from "./python-kernel.mjs";
import {
	acquireHomeLock,
	discoverBlenderGateways,
	ENDPOINT_SCHEMA_VERSION,
	ensureBlenderHomeMigration,
	ensureBlenderHomeLayout,
	removeEndpointRecord,
	writeEndpointRecord,
} from "./home.mjs";
import {
	ADDON_PROTOCOL_VERSION,
	ADDON_VERSION,
	allowedLoopbackOrigin,
	checkUpgrade,
	HEARTBEAT_DEAD_MS,
	HEARTBEAT_MS,
	MAX_MESSAGE_BYTES,
	SETTINGS_ACK_TIMEOUT_MS,
	validateHandshake,
} from "./protocol.mjs";
import {
	buildManifest,
	buildSettings,
	mergeSettings,
	settingsViewOf,
	toBlenderPath,
	validateSettings,
	validateSettingsAck,
	validateSettingsUpdateAck,
} from "./settings.mjs";
import {
	acceptKey,
	closePayload,
	encodeClose,
	encodeFrame,
	OP_BINARY,
	OP_CLOSE,
	OP_CONTINUATION,
	OP_PING,
	OP_PONG,
	OP_TEXT,
	parseFrames,
} from "./ws.mjs";

const ASSET_ROOT = dirname(fileURLToPath(import.meta.url));
const ENDPOINT_HEARTBEAT_MS = 5000;
const RENDER_GUARDED_COMMANDS = new Set([
	"execute_code",
	"get_scene_info",
	"get_object_info",
	"get_viewport_screenshot",
	"describe_node_type",
	"bpy_api_lookup",
	"get_activity_state",
	"get_selection",
	"send_selection_to_dsh",
]);

export class GatewayChannelError extends Error {
	constructor(stage, code, message, instanceIds = []) {
		super(message);
		this.name = "GatewayChannelError";
		this.stage = stage;
		this.code = code;
		this.instanceIds = instanceIds;
	}
}

function hostError(code, message, details = {}) {
	const error = new Error(message);
	error.name = "BlenderHostError";
	error.code = code;
	error.details = details;
	return error;
}

function jobErrorResult(error, fallbackCode = "job_execution_failed") {
	if (error instanceof QueueError) return { ok: false, error: error.message, code: error.code, stage: error.stage, failure: error.failure };
	const message = error instanceof Error ? error.message : String(error);
	const code = typeof error?.code === "string" && /^[a-z][a-z0-9_]*$/.test(error.code) ? error.code : fallbackCode;
	return { ok: false, error: message, code, stage: "jobs", failure: jobFailure(code, "jobs", message, "Inspect the job and Gateway state, then retry.", {}) };
}

function jobResultStatus(result) {
	if (result?.ok === true) return 200;
	const code = result?.code || result?.failure?.code;
	if (code === "job_forbidden") return 403;
	if (code === "queue_unknown_job") return 404;
	if (code === "queue_full") return 429;
	if (code === "queue_closed" || code === "job_queue_unavailable") return 503;
	if (["invalid_params", "render_script_forbidden", "render_config_invalid", "queue_unknown_op", "job_read_only", "caller_identity_required"].includes(code)) return 400;
	return 500;
}

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepClone(value) {
	return value === undefined ? undefined : structuredClone(value);
}

function kernelEnvironment(platform, env, homedir) {
	const wsl = platform === "linux" && Boolean(env?.WSL_DISTRO_NAME || env?.WSL_INTEROP);
	return {
		os: platform === "darwin" ? "macos" : platform === "win32" ? "windows" : wsl ? "wsl" : "linux",
		distro: env?.WSL_DISTRO_NAME || "Ubuntu",
		home: homedir || env?.HOME || "",
	};
}

function allowedLoopbackHost(header, port) {
	if (typeof header !== "string") return false;
	const match = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/i.exec(header.trim());
	if (!match) return false;
	return match[2] === undefined || Number(match[2]) === port;
}

export class BlenderGateway {
	constructor(options = {}) {
		if (typeof options.agentDir !== "string" && !options.env?.PI_CODING_AGENT_DIR) {
			throw hostError("invalid_home", "pi-blender gateway requires the pi-blender agentDir");
		}
		this.options = options;
			this.env = options.env ?? process.env;
			this.homedir = options.homedir ?? os.homedir();
			this.clock = options.now ?? Date.now;
			this.config = loadBlenderConfig({ ...options, env: this.env, homedir: this.homedir });
		this.paths = this.config.home;
		this.vision = Object.prototype.hasOwnProperty.call(options, "visionRuntime")
			? options.visionRuntime
			: createVisionRuntime({
					homeDir: this.paths.stateDir,
					sharedRoot: this.paths.stateDir,
					env: this.env,
					now: this.clock,
					fileConfig: this.config.fileConfig,
					pluginConfig: { vision: { model: this.config.vision.model } },
					cwd: this.config.cwd,
				});
			this.platform = this.config.platform;
			this.gatewayId = options.gatewayId ?? `gw-${randomUUID()}`;
		this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
		this.deadAfterMs = options.deadAfterMs ?? HEARTBEAT_DEAD_MS;
		this.settingsAckTimeoutMs = options.settingsAckTimeoutMs ?? SETTINGS_ACK_TIMEOUT_MS;
		this.maxMessageBytes = options.maxMessageBytes ?? MAX_MESSAGE_BYTES;
		this.pythonTimeoutMs = options.pythonTimeoutMs ?? PY_DEFAULT_TIMEOUT_MS;
		this.pythonFrameTimeoutMs = options.pythonFrameTimeoutMs ?? PY_FRAME_TIMEOUT_MS;
		this.frameSeq = 0;
		this.pythonResetCounts = new Map();
		this.onEvent = options.onEvent;
		this.port = options.port ?? this.config.gatewayPort;
		this.host = "127.0.0.1";
		this.url = options.port === 0 ? null : `http://127.0.0.1:${this.port}`;
		this.state = "idle";
		this.server = null;
		this.lock = null;
		this.homeMigration = null;
		this.startedAt = null;
		this.heartbeatAt = null;
		this.lastHandshakeError = null;
		this.connections = new Set();
		this.instances = new Map();
		this.pending = new Map();
		this.inFlight = new Map();
		this.nextEpoch = 1;
		this.endpointTimer = null;
		this.sweepTimer = null;
		this.lastServerError = null;
		this.counters = { connectionsOpened: 0, handshakesAccepted: 0, requestsSent: 0, handshakesRejected: 0 };
		this.runtimePackageDir = join(ASSET_ROOT, "python", "dsh_blender_runtime");
		this.archivePath = join(ASSET_ROOT, "addon", "dsh_blender_bridge.zip");
		this.extCheck = Object.prototype.hasOwnProperty.call(options, "extCheckRuntime")
			? options.extCheckRuntime
			: createExtCheckRuntime({
					extDir: join(this.paths.dirs.runtime, "ext"),
					gltfRunner: join(ASSET_ROOT, "ext", "gltf-validate-runner.mjs"),
					open3dRunner: join(this.runtimePackageDir, "export", "open3d_check.py"),
					platform: this.platform,
		});
		const renderFlagPath = join(this.paths.dirs.snapshots, "renders", "render_state.json");
		this.renderGuard = Object.prototype.hasOwnProperty.call(options, "renderGuardRuntime")
			? options.renderGuardRuntime
			: createRenderGuardRuntime({
					flagPath: renderFlagPath,
					runtimeFlagPath: toBlenderPath(renderFlagPath, {
						platform: this.platform,
						env: this.env,
						blenderExe: this.config.blenderExe,
					}),
					now: this.clock,
					callBlender: (modOp, payload, callOptions = {}) => renderGuardModuleCall(this, modOp, payload, callOptions),
				});
		this.virtualGuiOptions = options.virtualGui && typeof options.virtualGui === "object" && !Array.isArray(options.virtualGui) ? options.virtualGui : {};
		this.virtualGuiPermission = options.virtualGuiPermission && typeof options.virtualGuiPermission.allowed === "function" ? options.virtualGuiPermission : createVirtualGuiPermission(false, this.clock);
		const virtualGuiOptions = this.virtualGuiOptions;
		const display = typeof virtualGuiOptions.display === "function"
			? () => virtualGuiOptions.display()
			: () => displayCapabilities({
					config: this.config,
					platform: this.platform,
					env: this.env,
					pkgRoot: ASSET_ROOT,
					checks: virtualGuiOptions.checks,
					fileExists: virtualGuiOptions.fileExists,
					gpuReadable: virtualGuiOptions.gpuReadable,
				});
		const selectProvider = typeof virtualGuiOptions.selectProvider === "function"
			? (capabilities) => virtualGuiOptions.selectProvider(capabilities, this)
			: (capabilities) => selectDisplayProvider({
					config: { ...this.config, gatewayPort: this.port },
					platform: this.platform,
					env: this.env,
					capabilities,
					helperPath: virtualGuiOptions.helperPath,
					providerOptions: virtualGuiOptions,
					pkgRoot: ASSET_ROOT,
				});
		this.sessions = new SessionRegistry({
			listInstances: () => this.listInstances(),
			now: this.clock,
			display,
			selectProvider,
			limits: virtualGuiOptions.limits,
			waitForInstance: virtualGuiOptions.waitForInstance,
			handshakeTimeoutMs: virtualGuiOptions.handshakeTimeoutMs,
			virtualGuiPermission: this.virtualGuiPermission,
			config: this.config,
			env: this.env,
		});
		this.sessions.bindPresence((push) => this.pushPresence(push));
		this.txn = new TransactionService({
			dir: this.paths.dirs.txn,
			now: this.clock,
			execute: typeof options.txnExecute === "function" ? options.txnExecute : (op, args) => this.runAddonTxn(op, args),
		});
		this.perfExecute = typeof options.perfExecute === "function" ? options.perfExecute : null;
		this.renderExecute = typeof options.renderExecute === "function" ? options.renderExecute : null;
		this.jobExecutor = null;
		this.jobStore = null;
		this.jobQueue = null;
	}

	emit(event) {
		try {
			this.onEvent?.(event);
		} catch {}
	}

	inspectBundle() {
		const info = {
			addonVersion: null,
			addonProtocol: null,
			archive: "assets/blender/addon/dsh_blender_bridge.zip",
			archiveSha256: null,
			archiveMatchesManifest: false,
			runtimeFiles: 0,
			runtimeMatchesManifest: false,
			licensesPresent: false,
			manifestRevision: null,
		};
		let manifest;
		try {
			manifest = JSON.parse(readFileSync(join(ASSET_ROOT, "manifest.json"), "utf8"));
		} catch {
			return info;
		}
		const components = Array.isArray(manifest.components) ? manifest.components : [];
		const byId = new Map(components.map((component) => [component.id, component]));
		const addon = byId.get("addon");
		const runtime = byId.get("runtime-python");
		info.manifestRevision = manifest.source?.revision ?? null;
		info.addonVersion = addon?.version ?? null;
		info.addonProtocol = addon?.protocol ?? null;
		try {
			const archive = readFileSync(this.archivePath);
			info.archiveSha256 = sha256(archive);
			info.archiveMatchesManifest = Boolean(addon && info.archiveSha256 === addon.sha256 && archive.length === addon.bytes);
		} catch {}
		const built = buildManifest(this.runtimePackageDir);
		const runtimeFiles = Object.keys(built.manifest);
		info.runtimeFiles = runtimeFiles.length;
		if (runtime && Array.isArray(runtime.files)) {
			const expected = new Map(runtime.files.filter((file) => file.path.endsWith(".py")).map((file) => [file.path, file.sha256]));
			info.runtimeMatchesManifest = runtimeFiles.length > 0 && runtimeFiles.length === expected.size && runtimeFiles.every((key) => expected.get(key) === built.manifest[key]);
		}
		info.licensesPresent = ["LICENSE", "NOTICE.md", "addon/LICENSE", "addon/NOTICE"].every((relative) => existsSync(join(ASSET_ROOT, relative)));
		return info;
	}

	validateHostDependencies() {
		const bundle = this.inspectBundle();
		const problems = [];
		if (!bundle.archiveMatchesManifest) problems.push("bundled addon archive is missing or does not match assets/blender/manifest.json");
		if (!bundle.runtimeMatchesManifest) problems.push("bundled dsh_blender_runtime tree is missing or corrupt");
		if (!bundle.licensesPresent) problems.push("bundled Blender license or notice files are missing");
		if (bundle.addonVersion !== ADDON_VERSION || bundle.addonProtocol !== ADDON_PROTOCOL_VERSION) problems.push("bundled addon manifest version is not protocol 13 / addon 2.1.1");
		if (problems.length > 0) {
			throw hostError("host_dependency_missing", `pi-blender host dependencies are incomplete: ${problems.join("; ")}. Run pi-upgrade to restore the bundled Blender assets.`, { stage: "boot", code: "host_dependency_missing", problems, fix: "Run pi-upgrade and retry /blender." });
		}
		return bundle;
	}

	async initJobRuntime() {
		if (this.jobQueue) return;
		const options = this.options;
		let executor = options.jobExecutor ?? null;
		if (!executor) {
			executor = createJobExecutor({
				gateway: this,
				stateDir: this.paths.stateDir,
				blenderExe: options.blenderExe ?? this.config.blenderExe ?? null,
				detectBlender: options.detectBlender,
				spawnImpl: options.spawnImpl,
				killTreeImpl: options.killTreeImpl,
				logCap: options.jobLogCap,
				artifactLimit: options.jobArtifactLimit,
				pidFile: options.supervisorPids,
				cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
				env: this.env,
				homedir: this.homedir,
				platform: this.platform,
				now: this.clock,
			});
		}
		if (!options.jobQueue && typeof executor.reapOrphans === "function") await executor.reapOrphans();
		this.jobExecutor = executor;
		if (options.jobQueue) {
			this.jobQueue = options.jobQueue;
			this.jobStore = options.jobStore ?? options.jobQueue.store ?? null;
			return;
		}
		this.jobStore = options.jobStore ?? new JobStore({
			homeDir: this.paths.stateDir,
			queueFile: join(this.paths.dirs.queue, "queue.json"),
			now: this.clock,
			id: options.jobId,
			logCap: options.jobLogCap,
			maxJobs: options.jobMaxRecords,
		});
		this.jobQueue = new JobQueue({
			executor,
			store: this.jobStore,
			capacity: options.jobCapacity ?? options.queueCapacity,
			reservedGpu: options.reservedGpu,
			now: this.clock,
			sleep: options.jobSleep,
			pollMs: options.jobPollMs,
			cancelTimeoutMs: options.cancelTimeoutMs,
		});
	}

	async stopJobRuntime() {
		if (this.jobQueue) {
			try {
				await this.jobQueue.close();
			} catch {}
		}
		if (this.jobExecutor && typeof this.jobExecutor.dispose === "function") {
			try {
				await this.jobExecutor.dispose();
			} catch {}
		}
	}

	async start() {
		if (this.state === "listening") return this.describeGateway();
		if (this.state === "stopped" || this.state === "stopping") throw hostError("gateway_stopped", "a stopped pi-blender gateway instance cannot be restarted");
		if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65535) throw hostError("invalid_port", `invalid pi-blender gateway port: ${String(this.port)}`);
		this.validateHostDependencies();
		ensureBlenderHomeLayout(this.paths);
		this.lock = acquireHomeLock(this.paths, { now: this.clock });
		let server;
		try {
			this.homeMigration = ensureBlenderHomeMigration(this.paths, { now: this.clock });
			await this.initJobRuntime();
			server = http.createServer((request, response) => {
				void this.handleHttp(request, response);
			});
			server.on("upgrade", (request, socket, head) => this.handleUpgrade(request, socket, head));
			await new Promise((resolveListen, rejectListen) => {
				const onError = (error) => {
					server.off("listening", onListening);
					rejectListen(error);
				};
				const onListening = () => {
					server.off("error", onError);
					resolveListen();
				};
				server.once("error", onError);
				server.once("listening", onListening);
				server.listen(this.port, this.host);
			});
			server.on("error", (error) => {
				this.lastServerError = { message: error.message, code: error.code ?? null, at: this.clock() };
			});
		} catch (error) {
			await this.stopJobRuntime();
			if (server) {
				try {
					server.close();
				} catch {}
			}
			this.releaseLock();
			this.state = "stopped";
			if (error.name === "BlenderHomeError") {
				throw hostError(error.code, error.message, { stage: "home", code: error.code, root_cause: error.message, fix: "Inspect or restore state only inside pi-home/pi-blender; never point pi at ~/.dsh." });
			}
			const code = error.code === "EADDRINUSE" || error.code === "EACCES" ? "gateway_in_use" : "gateway_listen_failed";
			throw hostError(code, `pi-blender gateway cannot listen on ${this.host}:${String(this.port)}: ${error.message}. Set PIA_BLENDER_GATEWAY_PORT to a free loopback port or stop the conflicting process.`, {
				stage: "config",
				code,
				port: this.port,
				address: this.host,
				root_cause: error.message,
				fix: "Set PIA_BLENDER_GATEWAY_PORT to a free loopback port or stop the process that owns it.",
			});
		}
		this.server = server;
		const address = server.address();
		this.port = typeof address === "object" && address ? address.port : this.port;
		this.url = `http://127.0.0.1:${this.port}`;
		this.startedAt = this.clock();
		this.heartbeatAt = this.startedAt;
		this.state = "listening";
		try {
			this.writeEndpoint();
		} catch (error) {
			await this.stop();
			throw hostError("gateway_endpoint_failed", `pi-blender gateway could not publish its discovery record in ${this.paths.runtimeDir}: ${error.message}. Run pi-upgrade to restore the bundled Blender assets and inspect ownership and permissions inside pi-home/pi-blender.`, {
				stage: "home",
				code: "gateway_endpoint_failed",
				root_cause: error.message,
				fix: "Inspect ownership and permissions of pi-home/pi-blender/blender/runtime, then retry /blender.",
			});
		}
		this.endpointTimer = setInterval(() => {
			try {
				this.writeEndpoint();
			} catch (error) {
				this.lastServerError = { message: error.message, code: error.code ?? null, at: this.clock() };
			}
		}, Math.min(ENDPOINT_HEARTBEAT_MS, Math.max(10, Math.floor((this.deadAfterMs ?? HEARTBEAT_DEAD_MS) / 2))));
		this.endpointTimer.unref?.();
		this.sweepTimer = setInterval(() => this.sweepHeartbeat(), this.heartbeatMs);
		this.sweepTimer.unref?.();
		this.emit({
			type: "gateway_started",
			gatewayId: this.gatewayId,
			hostId: this.paths.hostId,
			address: this.host,
			port: this.port,
			pid: process.pid,
			startedAt: this.startedAt,
		});
		return this.describeGateway();
	}

	describeGateway() {
		return {
			gatewayId: this.gatewayId,
			hostId: this.paths.hostId,
			host: this.host,
			port: this.port,
			pid: process.pid,
			state: this.state,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt === null ? 0 : Math.max(0, this.clock() - this.startedAt),
			address: this.url,
			protocol: ADDON_PROTOCOL_VERSION,
		};
	}

	isBlenderAvailable() {
		return typeof this.config.blenderExe === "string" && existsSync(this.config.blenderExe);
	}

	writeEndpoint() {
		if (this.state !== "listening") return;
		this.heartbeatAt = this.clock();
		writeEndpointRecord(this.paths, {
			schemaVersion: ENDPOINT_SCHEMA_VERSION,
			hostId: this.paths.hostId,
			profile: { label: "pi-blender" },
			pid: process.pid,
			port: this.port,
			address: "127.0.0.1",
			startedAt: this.startedAt,
			heartbeatAt: this.heartbeatAt,
			gatewayId: this.gatewayId,
		});
	}

	releaseLock() {
		if (!this.lock) return;
		const lock = this.lock;
		this.lock = null;
		try {
			lock.release();
		} catch (error) {
			this.lastServerError = { message: error.message, code: error.code ?? null, at: this.clock() };
		}
	}

	async stop() {
		const disposeVision = async () => {
			if (this.vision && typeof this.vision.dispose === "function") {
				try {
					await this.vision.dispose();
				} catch {}
			}
		};
		if (this.state === "stopped" || this.state === "idle") {
			await disposeVision();
			this.state = "stopped";
			return;
		}
		if (this.state === "stopping") return;
		this.state = "stopping";
		const visionDisposed = disposeVision();
		this.sessions.beginVirtualGuiShutdown();
		await this.stopJobRuntime();
		await visionDisposed;
		try {
			this.virtualGuiStopFailures = await this.sessions.stopAllVirtualGui();
		} finally {
			this.virtualGuiPermission.reset?.(false);
		}
		if (this.endpointTimer) clearInterval(this.endpointTimer);
		if (this.sweepTimer) clearInterval(this.sweepTimer);
		this.endpointTimer = null;
		this.sweepTimer = null;
		for (const connection of [...this.connections]) this.destroyConnection(connection, 1001, "gateway stopping");
		for (const [requestId, pending] of [...this.pending]) {
			clearTimeout(pending.timer);
			this.pending.delete(requestId);
			pending.reject(new GatewayChannelError("gateway", "gateway_stopped", "pi-blender gateway stopped before the addon replied", [pending.instanceId]));
		}
		const server = this.server;
		this.server = null;
		if (server) {
			await new Promise((resolveClose) => {
				let settled = false;
				const done = () => {
					if (settled) return;
					settled = true;
					resolveClose();
				};
				try {
					server.close(done);
					server.closeAllConnections?.();
				} catch {
					done();
				}
				setTimeout(done, 500).unref?.();
			});
		}
		this.instances.clear();
		this.connections.clear();
		removeEndpointRecord(this.paths, this.gatewayId);
		this.releaseLock();
		this.state = "stopped";
		this.emit({ type: "gateway_stopped", gatewayId: this.gatewayId, hostId: this.paths.hostId, at: this.clock() });
	}

	handleUpgrade(request, socket, head) {
		if (this.state !== "listening") {
			socket.destroy();
			return;
		}
		if (!allowedLoopbackHost(request.headers.host, this.port)) {
			const body = "Forbidden: host_not_allowed";
			socket.write(`HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
			socket.destroy();
			return;
		}
		const check = checkUpgrade(request);
		if (check.reject) {
			const body = `${check.reject.text}: ${check.reject.reason}`;
			socket.write(`HTTP/1.1 ${check.reject.status} ${check.reject.text}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
			socket.destroy();
			return;
		}
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(check.key)}\r\n\r\n`);
		socket.setNoDelay(true);
		const connection = {
			socket,
			epoch: this.nextEpoch++,
			instance: null,
			buffer: head && head.length ? Buffer.from(head) : Buffer.alloc(0),
			fragments: [],
			fragmentOpcode: null,
			fragmentBytes: 0,
			lastSeen: this.clock(),
			closed: false,
			cleaned: false,
			settingsRev: 0,
			closeCode: null,
			closeReason: "",
		};
		this.connections.add(connection);
		this.counters.connectionsOpened += 1;
		socket.on("data", (chunk) => this.onData(connection, chunk));
		socket.on("error", () => this.dropConnection(connection));
		socket.on("end", () => this.dropConnection(connection));
		socket.on("close", () => this.dropConnection(connection));
		this.emit({ type: "connection_open", epoch: connection.epoch });
		if (connection.buffer.length > 0) this.onData(connection, Buffer.alloc(0));
	}

	onData(connection, chunk) {
		if (connection.closed) return;
		connection.buffer = Buffer.concat([connection.buffer, chunk]);
		const parsed = parseFrames(connection.buffer, { requireMask: true, maxMessageBytes: this.maxMessageBytes });
		connection.buffer = parsed.rest;
		if (parsed.error) {
			this.destroyConnection(connection, 1002, parsed.error);
			return;
		}
		for (const frame of parsed.frames) {
			if (connection.closed) break;
			this.onFrame(connection, frame);
		}
	}

	markSeen(connection) {
		connection.lastSeen = this.clock();
		const view = connection.instance ? this.instances.get(connection.instance.instanceId) : null;
		if (view && view.epoch === connection.epoch) view.lastSeen = connection.lastSeen;
	}

	onFrame(connection, frame) {
		this.markSeen(connection);
		if (frame.opcode === OP_PING) {
			if (!connection.closed) connection.socket.write(encodeFrame(OP_PONG, frame.payload));
			return;
		}
		if (frame.opcode === OP_PONG) return;
		if (frame.opcode === OP_CLOSE) {
			const payload = closePayload(frame.payload);
			this.destroyConnection(connection, payload.code === null ? 1000 : payload.code, payload.reason);
			return;
		}
		if (frame.opcode === OP_TEXT || frame.opcode === OP_BINARY) {
			if (connection.fragmentOpcode !== null) {
				this.destroyConnection(connection, 1002, "new data frame during fragmented message");
				return;
			}
			if (frame.fin) {
				this.onMessage(connection, frame.payload);
				return;
			}
			connection.fragmentOpcode = frame.opcode;
			connection.fragments = [frame.payload];
			connection.fragmentBytes = frame.payload.length;
			return;
		}
		if (frame.opcode === OP_CONTINUATION) {
			if (connection.fragmentOpcode === null) {
				this.destroyConnection(connection, 1002, "unexpected continuation frame");
				return;
			}
			connection.fragments.push(frame.payload);
			connection.fragmentBytes += frame.payload.length;
			if (connection.fragmentBytes > this.maxMessageBytes) {
				this.destroyConnection(connection, 1009, "message too large");
				return;
			}
			if (frame.fin) {
				const payload = Buffer.concat(connection.fragments);
				const opcode = connection.fragmentOpcode;
				connection.fragments = [];
				connection.fragmentBytes = 0;
				connection.fragmentOpcode = null;
				if (opcode === OP_TEXT || opcode === OP_BINARY) this.onMessage(connection, payload);
			}
		}
	}

	onMessage(connection, payload) {
		let message;
		try {
			const parsed = JSON.parse(payload.toString("utf8"));
			if (!isRecord(parsed)) throw new Error("not an object");
			message = parsed;
		} catch (error) {
			this.sendJson(connection, { type: "protocol_error", message: `消息不是 JSON 对象：${error.message}` });
			return;
		}
		if (message.type === "handshake") {
			this.onHandshake(connection, message);
			return;
		}
		if (message.type === "settings_ack") {
			this.onSettingsAck(connection, message);
			return;
		}
		if (message.type === "settings_update_ack") {
			this.onSettingsUpdateAck(connection, message);
			return;
		}
		if (message.type === "heartbeat" || message.type === "pong") {
			this.markSeen(connection);
			return;
		}
		if (message.type === "event") {
			const instanceId = connection.instance?.instanceId || null;
			if (message.name === "pause") this.sessions.applyHumanPause(instanceId, message.paused === true);
			if (message.name === "human_edit") {
				const edits = [...(Array.isArray(message.objects) ? message.objects : []), ...(Array.isArray(message.collections) ? message.collections : [])];
				this.sessions.applyHumanEdits(instanceId, edits);
			}
			this.emit({ ...message, type: "event", instanceId });
			return;
		}
		if (typeof message.requestId === "string") {
			this.handleResponse(connection, message);
			return;
		}
		this.sendJson(connection, { type: "protocol_error", message: `未知消息类型：${String(message.type)}` });
	}

	sendJson(connection, message) {
		if (connection.closed) return false;
		try {
			connection.socket.write(encodeFrame(OP_TEXT, Buffer.from(JSON.stringify(message), "utf8")));
			return true;
		} catch {
			return false;
		}
	}

	onHandshake(connection, message) {
		const candidate = isRecord(message.handshake) ? message.handshake : message;
		const result = validateHandshake(candidate);
		if (!result.ok) {
			const error = { ...result };
			delete error.ok;
			this.lastHandshakeError = { ...error, at: this.clock() };
			this.counters.handshakesRejected += 1;
			this.sendJson(connection, {
				type: "handshake_error",
				stage: "handshake",
				code: result.code,
				message: result.message,
				fix: result.fix,
				...(result.upgrade_required ? { upgrade_required: true } : {}),
			});
			this.emit({ type: "handshake_rejected", code: result.code, epoch: connection.epoch });
			this.laterDestroy(connection, result.message);
			return;
		}
		const handshake = result.handshake;
		if (connection.instance && connection.instance.instanceId !== handshake.instanceId) {
			const messageText = `该连接已绑定实例 ${String(connection.instance.instanceId)}，不能在同一连接上切换 instanceId。`;
			this.sendJson(connection, { type: "handshake_error", stage: "handshake", code: "invalid_field", message: messageText, fix: "为新的 instanceId 建立新的 WebSocket 连接。" });
			this.emit({ type: "handshake_rejected", code: "invalid_field", epoch: connection.epoch });
			return;
		}
		const previous = this.connectionFor(handshake.instanceId);
		if (previous && previous !== connection && this.clock() - previous.lastSeen <= this.heartbeatMs) {
			this.sendJson(connection, { type: "error", code: "instance_in_use", message: `实例 ${handshake.instanceId} 已有活动连接；旧连接会先被心跳回收，之后才能重连。` });
			this.emit({ type: "handshake_rejected", code: "instance_in_use", epoch: connection.epoch });
			connection.instance = null;
			this.destroyConnection(connection, 4009, "instance in use");
			return;
		}
		const built = buildSettings({
			config: this.config,
			platform: this.platform,
			homedir: this.homedir,
			env: this.env,
		});
		const checked = validateSettings(built.settings);
		if (!checked.ok) {
			this.failHandshake(connection, checked.code, checked.message, "Run pi-upgrade to restore the bundled Blender runtime.");
			return;
		}
		connection.instance = handshake;
		if (previous && previous !== connection) this.failPending(handshake.instanceId, "addon_disconnected", "instance reconnected");
		const timer = setTimeout(() => {
			this.failHandshake(connection, "ack_timeout", `addon 在 ${String(this.settingsAckTimeoutMs)} ms 内没有确认握手设置。`, "检查 Blender 控制台是否卡在导入 dsh_blender_runtime；确认 addon 与宿主版本一致后重连。");
		}, this.settingsAckTimeoutMs);
		timer.unref?.();
		this.inFlight.set(connection, { handshake, timer, superseded: previous && previous !== connection ? previous : null });
		this.sendJson(connection, {
			type: "handshake_ok",
			gatewayId: this.gatewayId,
			protocol: ADDON_PROTOCOL_VERSION,
			instanceId: handshake.instanceId,
			epoch: connection.epoch,
			settings: checked.settings,
		});
		this.emit({ type: "settings_sent", instanceId: handshake.instanceId, epoch: connection.epoch, keys: Object.keys(checked.settings) });
	}

	onSettingsAck(connection, message) {
		if (!connection.instance) {
			this.sendJson(connection, { type: "protocol_error", message: "settings_ack 只能出现在握手之后。" });
			return;
		}
		const flight = this.inFlight.get(connection);
		if (!flight) return;
		if (typeof message.error === "string" && message.error) {
			this.failHandshake(connection, "settings_failed", `addon 拒绝应用握手设置：${message.error}`, "按 addon 返回的原因修正根路径、权限或导入失败后重连。");
			return;
		}
		const parsed = validateSettingsAck(message.settings);
		if (!parsed.ok) {
			this.failHandshake(connection, "invalid_field", `settings_ack 格式错误：${parsed.message}`, "升级 addon 到 2.1.1 后重连。");
			return;
		}
		const ack = parsed.ack;
		const runtimeFailure = ack.failed.find((item) => item.key === "runtime");
		if (runtimeFailure) {
			this.failHandshake(connection, "settings_failed", `addon 无法应用 runtime 设置：${runtimeFailure.error}`, `确认 Blender 能读取 ${ack.runtime.root}（权限、盘符映射），然后重连。`);
			return;
		}
		if (ack.runtime.manifest_mismatch.length > 0) {
			this.failHandshake(connection, "manifest_mismatch", `addon 读到的文件与宿主清单不一致：${ack.runtime.manifest_mismatch.slice(0, 3).join(", ")}`, "确认 addon 与宿主指向同一份 blender/python/dsh_blender_runtime（重装插件或重启 Blender 后重连）。");
			return;
		}
		clearTimeout(flight.timer);
		this.inFlight.delete(connection);
		const handshake = flight.handshake;
		const now = this.clock();
		const view = {
			instanceId: handshake.instanceId,
			kind: handshake.kind,
			version: handshake.version,
			protocol: handshake.protocol,
			project: handshake.project,
			capabilities: handshake.capabilities.slice(),
			ready: true,
			connectedAt: now,
			lastSeen: now,
			epoch: connection.epoch,
			settings: settingsViewOf(ack, connection.epoch),
		};
		this.registerInstance(view, flight.superseded);
	}

	registerInstance(view, superseded) {
		this.instances.set(view.instanceId, view);
		this.lastHandshakeError = null;
		this.counters.handshakesAccepted += 1;
		this.emit({ type: "handshake_ok", instanceId: view.instanceId, epoch: view.epoch, kind: view.kind });
		if (superseded) this.destroyConnection(superseded, 4001, "instance reconnected");
	}

	onSettingsUpdateAck(connection, message) {
		const instanceId = connection.instance?.instanceId;
		if (!instanceId) return;
		const parsed = validateSettingsUpdateAck(message);
		if (!parsed.ok) {
			this.emit({ type: "settings_update_invalid", instanceId, error: parsed.message });
			return;
		}
		const view = this.instances.get(instanceId);
		if (!view || !view.settings) return;
		if (parsed.ack.epoch && parsed.ack.epoch !== view.settings.epoch) return;
		if (parsed.ack.settings_rev > 0) {
			if (parsed.ack.settings_rev < view.settings.settings_rev) return;
			if (parsed.ack.settings_rev === view.settings.settings_rev) return;
		}
		mergeSettings(view.settings, parsed.ack);
		view.settings.settings_rev = Math.max(view.settings.settings_rev, parsed.ack.settings_rev);
		view.lastSeen = this.clock();
		this.emit({ type: "settings_updated", instanceId, applied: parsed.ack.applied, failed: parsed.ack.failed, settings_rev: parsed.ack.settings_rev });
	}

	updateSettings(instanceId, settings) {
		const connection = this.connectionFor(instanceId);
		const view = this.instances.get(instanceId);
		if (!connection || !view || !view.settings) return 0;
		const revision = (connection.settingsRev || 0) + 1;
		connection.settingsRev = revision;
		this.sendJson(connection, { type: "settings_update", settings, settings_rev: revision, epoch: connection.epoch });
		this.emit({ type: "settings_update_sent", instanceId, settings_rev: revision });
		return revision;
	}

	failHandshake(connection, code, message, fix) {
		const flight = this.inFlight.get(connection);
		if (flight) clearTimeout(flight.timer);
		this.inFlight.delete(connection);
		this.lastHandshakeError = { stage: "handshake", code, message, fix, at: this.clock() };
		this.counters.handshakesRejected += 1;
		this.sendJson(connection, { type: "handshake_error", stage: "handshake", code, message, fix });
		this.emit({ type: "handshake_rejected", code, epoch: connection.epoch });
		this.laterDestroy(connection, message);
	}

	laterDestroy(connection, reason) {
		const timer = setTimeout(() => {
			if (!connection.closed) this.destroyConnection(connection, 1008, reason);
		}, 20);
		timer.unref?.();
	}

	connectionFor(instanceId) {
		for (const connection of this.connections) {
			if (!connection.closed && connection.instance?.instanceId === instanceId) return connection;
		}
		return null;
	}

	destroyConnection(connection, code, reason) {
		if (!connection.closed) {
			connection.closed = true;
			connection.closeCode = code;
			connection.closeReason = reason;
			try {
				connection.socket.write(encodeClose(code, reason));
				connection.socket.end();
			} catch {}
			const timer = setTimeout(() => {
				try {
					connection.socket.destroy();
				} catch {}
			}, 100);
			timer.unref?.();
		}
		this.cleanupConnection(connection);
	}

	dropConnection(connection) {
		if (!connection.closed) {
			connection.closed = true;
			connection.closeCode = 1006;
		}
		this.cleanupConnection(connection);
	}

	cleanupConnection(connection) {
		if (connection.cleaned) return;
		connection.cleaned = true;
		const flight = this.inFlight.get(connection);
		if (flight) clearTimeout(flight.timer);
		this.inFlight.delete(connection);
		this.connections.delete(connection);
		const instanceId = connection.instance?.instanceId ?? null;
		if (instanceId) {
			const view = this.instances.get(instanceId);
			if (view && view.epoch === connection.epoch) {
				this.instances.delete(instanceId);
				this.failPending(instanceId, "addon_disconnected", `addon instance ${instanceId} disconnected`);
			}
		}
		if (instanceId) this.sessions.handleInstanceGone(instanceId);
		this.emit({ type: "connection_closed", epoch: connection.epoch, instanceId, code: connection.closeCode, reason: connection.closeReason });
	}

	failPending(instanceId, code, message) {
		for (const [requestId, pending] of [...this.pending]) {
			if (pending.instanceId !== instanceId) continue;
			clearTimeout(pending.timer);
			this.pending.delete(requestId);
			pending.reject(new GatewayChannelError("addon", code, message, [instanceId]));
		}
	}

	handleResponse(connection, message) {
		const requestId = String(message.requestId);
		const pending = this.pending.get(requestId);
		if (!pending) return;
		if (pending.instanceId !== connection.instance?.instanceId || pending.epoch !== connection.epoch) return;
		this.pending.delete(requestId);
		clearTimeout(pending.timer);
		if (message.ok === false || message.status === "error") {
			pending.reject(new GatewayChannelError(typeof message.stage === "string" ? message.stage : "addon", typeof message.code === "string" ? message.code : "addon_error", String(message.message || "addon error"), [pending.instanceId]));
			return;
		}
		pending.resolve(message.result !== undefined ? message.result : message.data !== undefined ? message.data : null);
	}

	sweepHeartbeat() {
		if (this.state !== "listening") return;
		const now = this.clock();
		for (const connection of [...this.connections]) {
			if (connection.closed) continue;
			if (now - connection.lastSeen > this.deadAfterMs) {
				this.emit({ type: "heartbeat_timeout", epoch: connection.epoch, instanceId: connection.instance?.instanceId ?? null });
				this.destroyConnection(connection, 1001, "heartbeat timeout");
				continue;
			}
			try {
				connection.socket.write(encodeFrame(OP_PING, Buffer.alloc(0)));
			} catch {
				this.destroyConnection(connection, 1011, "heartbeat write failed");
			}
		}
	}

	resolveInstance(instanceId) {
		if (instanceId !== undefined) {
			const view = this.instances.get(instanceId);
			const connection = view ? this.connectionFor(instanceId) : null;
			if (!view || !connection || connection.epoch !== view.epoch) throw new GatewayChannelError("gateway", "addon_not_connected", `addon instance ${String(instanceId)} is not connected`, [String(instanceId)]);
			return { view, connection };
		}
		const ready = [...this.instances.values()].filter((view) => view.ready);
		if (ready.length === 0) throw new GatewayChannelError("gateway", "addon_not_connected", "no Blender addon is connected and ready");
		const view = ready[0];
		const connection = this.connectionFor(view.instanceId);
		if (!connection) throw new GatewayChannelError("gateway", "addon_not_connected", `addon instance ${view.instanceId} is not connected`, [view.instanceId]);
		return { view, connection };
	}

	async send(type, params = {}, options = {}) {
		if (RENDER_GUARDED_COMMANDS.has(type) && typeof this.renderGuard?.readFlag === "function") {
			const flag = this.renderGuard.readFlag();
			if (flag?.present && !flag.stale) {
				const seconds = Math.max(0, Math.round(Number(flag.ageMs || 0) / 1000));
				const scene = String(flag.info?.scene ?? "?").slice(0, 80);
				throw new GatewayChannelError(
					"render_guard",
					"render_busy",
					`BUSY_RENDER：Blender 正在渲染（${seconds} s，scene=${scene}）—— 主线程命令会排队到超时；用 blender_op(op="render_wait") 等它，或等渲染完再发。blender_run(kind="render") 仍走 GUI 主线程，不能绕过此门禁；若任务适合无头，可改用 blender_run(action="submit", kind="headless")。`,
				);
			}
		}
		const { view, connection } = this.resolveInstance(options.instanceId);
		const requestId = `req-${randomUUID()}`;
		const timeoutMs = options.timeoutMs ?? 120000;
		const signal = options.signal ?? null;
		if (signal?.aborted) throw new GatewayChannelError("gateway", "job_canceled", `request ${type} was canceled before it was sent`, [view.instanceId]);
		return new Promise((resolveRequest, rejectRequest) => {
			let done = false;
			let abandoned = false;
			let abandonedSettled = false;
			const completeAbandoned = () => {
				if (!abandoned || abandonedSettled) return;
				abandonedSettled = true;
				try {
					options.onAbandoned?.();
				} catch {}
			};
			const cleanup = () => {
				if (signal) signal.removeEventListener("abort", onAbort);
			};
			const settleResolve = (value) => {
				if (done) {
					completeAbandoned();
					return;
				}
				done = true;
				cleanup();
				resolveRequest(value);
			};
			const settleReject = (error) => {
				if (done) {
					completeAbandoned();
					return;
				}
				done = true;
				cleanup();
				rejectRequest(error);
			};
			const onAbort = () => {
				if (done) return;
				if (typeof options.onAbandoned === "function") {
					abandoned = true;
					settleReject(new GatewayChannelError("gateway", "job_canceled", `request ${type} was canceled`, [view.instanceId]));
					return;
				}
				this.pending.delete(requestId);
				clearTimeout(timer);
				settleReject(new GatewayChannelError("gateway", "job_canceled", `request ${type} was canceled`, [view.instanceId]));
			};
			const timer = setTimeout(() => {
				if (done) return;
				this.pending.delete(requestId);
				settleReject(new GatewayChannelError("addon", "addon_timeout", `addon timeout: no reply to ${type} within ${String(timeoutMs)}ms (instance=${view.instanceId})`, [view.instanceId]));
			}, Math.max(1, timeoutMs));
			timer.unref?.();
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			this.pending.set(requestId, { resolve: settleResolve, reject: settleReject, timer, instanceId: view.instanceId, epoch: connection.epoch });
			this.counters.requestsSent += 1;
			if (!this.sendJson(connection, { type, params: params || {}, requestId })) {
				clearTimeout(timer);
				this.pending.delete(requestId);
				settleReject(new GatewayChannelError("addon", "addon_send_failed", `could not send ${type} to addon instance ${view.instanceId}`, [view.instanceId]));
			}
		});
	}

	listInstances() {
		return [...this.instances.values()].map((view) => deepClone(view));
	}

	async sessionAction(caller, action, payload = {}) {
		return runSessionAction(this.sessions, caller, action, payload);
	}

	async txnAction(caller, body = {}) {
		return dispatchTxnAction(this.sessions, this.txn, caller, body);
	}

	async planAction(caller, body = {}) {
		return planAction(this, caller, body);
	}

	async loopAction(caller, body = {}) {
		return loopAction(this, caller, body);
	}

	async optAction(caller, body = {}) {
		return optAction(this, caller, body);
	}

	async presetAction(caller, body = {}) {
		return presetAction(this, caller, body);
	}

	async runAddonTxn(op, args) {
		const runtimeRoot = dirname(this.runtimePackageDir);
		const payload = JSON.stringify({ runtime_dir: runtimeRoot, win_tmp: this.paths.dirs.snapshots, env: {} });
		const bootstrap = [
			"import sys as _dsh_sys, json as _dsh_json",
			`if ${JSON.stringify(runtimeRoot)} not in _dsh_sys.path:`,
			`    _dsh_sys.path.insert(0, ${JSON.stringify(runtimeRoot)})`,
			"from dsh_blender_runtime.kernel import boot as _dsh_boot",
			`_dsh_boot.invoke(_dsh_json.loads(${JSON.stringify(payload)}), globals())`,
		].join("\n");
		const body = `print("LOOP " + K.api("workflow.txn")["dispatch"](${JSON.stringify(String(op || "list"))}, _json.dumps(_json.loads(${JSON.stringify(JSON.stringify(args || {}))}))))`;
		const out = await this.send("execute_code", { code: `${bootstrap}\nimport json as _json\n${body}` }, { timeoutMs: 300000 });
		return extractTxnLoop(out);
	}

	async jobAction(caller, payload = {}) {
		if (!this.jobQueue) return { ...jobErrorResult(null, "job_queue_unavailable"), error: "The job queue is not running.", failure: jobFailure("job_queue_unavailable", "jobs", "The job queue is not running.", "Start the Gateway and retry.") };
		const identity = normalizeCaller(caller);
		if (!identity) {
			const failure = jobFailure("caller_identity_required", "jobs", "A caller identity is required for job actions.", "Call through blender_run or provide X-PI caller headers.");
			return { ok: false, error: failure.root_cause, code: failure.code, stage: failure.stage, failure };
		}
		const body = isRecord(payload) ? payload : {};
		const op = typeof body.op === "string" && body.op.trim() ? body.op.trim() : body.id !== undefined ? "status" : "list";
		try {
			if (op === "start" || op === "submit") {
				const input = { ...body };
				delete input.op;
				const job = this.jobQueue.submit(identity, input);
				return { ok: true, job };
			}
			if (op === "perf") return { ok: true, perf: this.jobQueue.perf() };
			if (op === "list") {
				const filter = {};
				for (const key of ["state", "kind", "owner"]) if (body[key] !== undefined && body[key] !== null && body[key] !== "") filter[key] = String(body[key]);
				return { ok: true, jobs: this.jobQueue.list(identity, filter) };
			}
			if (op === "status" || op === "wait" || op === "collect" || op === "cancel") {
				if (body.id === undefined || body.id === null || String(body.id).trim() === "") return jobErrorResult(new QueueError(jobFailure("invalid_params", "jobs", `${op} requires id (jobId)`, "Call action=list or submit a job first.", { field: "id" })));
				const id = String(body.id);
				if (op === "status") {
					const job = this.jobQueue.status(identity, id);
					if (!job) return jobErrorResult(new QueueError(jobFailure("queue_unknown_job", "jobs", `No job has id ${id}.`, "Call action=list and use an existing job id.")));
					return { ok: true, job };
				}
				if (op === "wait") return { ok: true, ...(await this.jobQueue.wait(identity, id, body.timeout_ms ?? body.timeoutMs)) };
				if (op === "collect") return { ok: true, ...this.jobQueue.collect(identity, id, body.tail) };
				return { ok: true, ...(await this.jobQueue.cancel(identity, id)) };
			}
			return jobErrorResult(new QueueError(jobFailure("queue_unknown_op", "jobs", `Unknown job operation ${JSON.stringify(op)}.`, "Use start, status, wait, collect, cancel, list or perf.")));
		} catch (error) {
			return jobErrorResult(error);
		}
	}

	async runGuiRender(owner, request = {}) {
		if (this.renderExecute) return this.renderExecute({ owner, ...request });
		const caller = normalizeCaller({
			hostId: owner?.hostId,
			sessionId: owner?.dshSessionId,
			agentId: owner?.agentId,
			parentAgentId: owner?.parentAgentId,
			role: owner?.role,
		});
		if (!caller) return { ok: false, errorKind: "caller_identity_required", stage: "gateway", error: "GUI render requires the job owner identity.", fix: "Resubmit through blender_run." };
		const body = { code: String(request.code ?? ""), timeoutMs: request.timeoutMs };
		if (request.sessionId !== undefined && request.sessionId !== null && String(request.sessionId).trim() !== "") body.sessionId = String(request.sessionId);
		return this.runPythonCall(caller, body, false, request.signal ?? null);
	}

	async runAddonPerf(caller, op, args = {}) {
		const script = [
			"import json as _dsh_perf_json",
			`_dsh_perf_raw = K.api("render.perf")["dispatch"](${JSON.stringify(op)}, _dsh_perf_json.loads(${JSON.stringify(JSON.stringify(args))}))`,
			'print("LOOP " + (_dsh_perf_raw if isinstance(_dsh_perf_raw, str) else _dsh_perf_json.dumps(_dsh_perf_raw)))',
		].join("\n");
		const out = await this.runPythonCall(caller, { code: script, timeoutMs: 300000 });
		if (!out || out.ok === false || out.errorKind) {
			return { ok: false, error: out?.traceback || out?.error || "render.perf dispatch failed", code: out?.errorKind || "perf_failed", raw: out?.stderr || out?.stdout || "" };
		}
		const stdout = String(out.stdout ?? "");
		const lines = stdout.split(/\r?\n/);
		for (let index = lines.length - 1; index >= 0; index -= 1) {
			const line = lines[index].trim();
			if (!line.startsWith("LOOP ")) continue;
			try {
				return { ok: true, result: JSON.parse(line.slice(5).trim()) };
			} catch (error) {}
		}
		return { ok: false, error: "render.perf returned no LOOP result", code: "perf_result_missing" };
	}

	async perfAction(caller, payload = {}) {
		const identity = normalizeCaller(caller);
		if (!identity) return { ok: false, error: "A caller identity is required for tune.", code: "caller_identity_required" };
		const body = isRecord(payload) ? payload : {};
		const op = typeof body.op === "string" && body.op.trim() ? body.op.trim() : "status";
		if (!["status", "analyze", "apply", "revert", "help"].includes(op)) return { ok: false, error: `Unknown tune op ${JSON.stringify(op)}.`, code: "invalid_params" };
		let args = body.args;
		if (typeof args === "string") {
			try {
				args = args.trim() ? JSON.parse(args) : {};
			} catch {
				return { ok: false, error: "tune args must be a JSON object string.", code: "invalid_params" };
			}
		}
		if (args === undefined || args === null || args === "") args = {};
		if (!isRecord(args)) return { ok: false, error: "tune args must be a JSON object.", code: "invalid_params" };
		try {
			const raw = this.perfExecute ? await this.perfExecute(op, args, identity) : await this.runAddonPerf(identity, op, args);
			if (raw && raw.ok === false) return { ok: false, error: raw.error || "tune failed", code: raw.code || "perf_failed", result: raw.result ?? raw };
			if (raw && raw.ok === true && Object.prototype.hasOwnProperty.call(raw, "result")) return { ok: true, op, result: raw.result };
			return { ok: true, op, result: raw };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error), code: error?.code || "perf_failed" };
		}
	}

	pythonNamespaceKey(session, instanceId, resetCount) {
		const connection = this.connectionFor(instanceId);
		const epoch = connection?.epoch ?? 0;
		return `${this.gatewayId}|${session.id}|${session.instanceId}|${session.kernelGeneration || 0}|${epoch}|${resetCount}`;
	}

	executionError(error, started, session, file) {
		const failure = {
			ok: false,
			ms: Math.max(0, Math.round(Date.now() - started)),
			mainThreadMs: null,
			executed: false,
			stdout: "",
			stderr: "",
			error: String(error?.message ?? error),
			traceback: null,
			file: file || null,
			marker_missing: false,
			sceneEpoch: null,
			errorKind: error?.code ?? "addon_error",
			sessionId: session?.id ?? null,
			instanceId: session?.instanceId ?? null,
		};
		if (error instanceof GatewayChannelError && error.code === "render_busy" && error.stage === "render_guard") {
			return {
				...failure,
				code: "render_busy",
				stage: "render_guard",
				busy: true,
				message: failure.error,
				retryable: true,
				next_action: RENDER_BUSY_NEXT_ACTION,
			};
		}
		return failure;
	}

	async runPythonCall(caller, body = {}, forceReset = false, signal = null) {
		const identity = normalizeCaller(caller);
		if (!identity) return fail("caller_identity_required", "gateway", "Python execution requires a caller identity", "call through the pi extension tool or provide X-PI caller headers", {});
		const payload = body && typeof body === "object" && !Array.isArray(body) ? body : {};
		const reset = forceReset || payload.reset === true || payload.op === "reset";
		const file = !reset && payload.file !== undefined && payload.file !== null && payload.file !== "" ? String(payload.file) : null;
		const code = String(payload.code ?? "");
		if (!reset && !file && !code) return fail("invalid_params", "kernel", "blender_py requires code or file", "pass Python source in code or a .py file path in file", {});
		const sessionId = payload.sessionId === undefined || payload.sessionId === null ? undefined : String(payload.sessionId);
		const waitMs = Number(payload.waitMs ?? payload.wait_ms) || 0;
		const begin = await this.sessions.beginPy(identity, sessionId, waitMs);
		if (!begin.ok) return begin;
		let held = true;
		let session = null;
		const started = Date.now();
		const pyLease = this.sessions.getSession(begin.sessionId)?.activePy ?? null;
		const requestedTimeout = Number(payload.timeoutMs ?? payload.timeout_ms);
		const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : this.pythonTimeoutMs;
		try {
			session = this.sessions.getSession(begin.sessionId);
			if (!session) return fail("session_not_found", "session", "the session disappeared", "re-attach the GUI session", {});
			const instanceId = session.instanceId;
			let resetCount = this.pythonResetCounts.get(session.id) || 0;
			if (reset) {
				resetCount += 1;
				this.pythonResetCounts.set(session.id, resetCount);
			}
			const runtimeDir = dirname(this.runtimePackageDir);
			const mapOptions = { platform: this.platform, env: this.env, blenderExe: this.config.blenderExe };
			const runtimePath = toBlenderPath(runtimeDir, mapOptions);
			const blenderSnapshots = toBlenderPath(this.paths.dirs.snapshots, mapOptions);
			const env = kernelEnvironment(this.platform, this.env, this.homedir);
			const namespaceKey = this.pythonNamespaceKey(session, instanceId, resetCount);
			const invocation = buildPythonInvocation({
				runtimeDir: runtimePath,
				winTmp: blenderSnapshots,
				env,
				key: namespaceKey,
				code,
				file,
				reset,
			});
			const out = await this.send("execute_code", { code: invocation }, {
				timeoutMs,
				instanceId,
				signal,
				onAbandoned: () => {
					const active = this.sessions.getSession(begin.sessionId);
					if (active && active.activePy === pyLease) this.sessions.endPy(identity, begin.sessionId);
				},
			});
			const elapsed = Math.max(0, Math.round(Date.now() - started));
			const receipt = parseActOutput(out);
			const reportedMain = out && typeof out === "object" ? Number(out.mainThreadMs ?? out.main_thread_ms ?? out.timing?.main_thread_ms) : Number.NaN;
			const result = {
				...receipt,
				ms: elapsed,
				mainThreadMs: Number.isFinite(reportedMain) && reportedMain >= 0 ? Math.round(reportedMain) : elapsed,
				file: reset ? null : file,
				sessionId: session.id,
				instanceId,
				kernelKey: namespaceKey,
			};
			if (reset) return { ...result, ok: receipt.ok === true, reset: receipt.ok === true };
			return result;
		} catch (error) {
			if (error instanceof GatewayChannelError && error.code === "job_canceled") {
				held = false;
				return this.executionError(error, started, session, reset ? null : file);
			}
			if (error instanceof GatewayChannelError && error.code === "addon_timeout") {
				const still = this.sessions.timeoutPy(identity, begin.sessionId);
				if (!still.ok) {
					held = false;
					return still;
				}
			}
			return this.executionError(error, started, session, reset ? null : file);
		} finally {
			if (held) {
				const active = this.sessions.getSession(begin.sessionId)?.activePy;
				if (active && callerKey(active.caller) === callerKey(identity)) this.sessions.endPy(identity, begin.sessionId);
			}
		}
	}

	async actAction(caller, body = {}) {
		return this.runPythonCall(caller, body, false);
	}

	async resetPythonKernel(caller, body = {}) {
		return this.runPythonCall(caller, body, true);
	}

	async inspectCatalog(options = {}) {
		const instanceId =
			options.instanceId === undefined || options.instanceId === null || options.instanceId === ""
				? undefined
				: String(options.instanceId);
		const timeoutValue = (raw, fallback) => {
			const value = Number(raw);
			return Number.isFinite(value) && value > 0 ? value : fallback;
		};
		let flagsRaw;
		try {
			flagsRaw = await this.send("execute_code", { code: FLAGS_CODE }, {
				timeoutMs: timeoutValue(options.flagsTimeoutMs ?? options.timeoutMs, 2000),
				instanceId,
			});
		} catch (error) {
			return {
				ok: false,
				code: typeof error?.code === "string" ? error.code : "addon_unreachable",
				error: error instanceof Error ? error.message : String(error),
			};
		}
		const decoded = decodeFlagsOutput(flagsRaw);
		const infoTimeoutMs = timeoutValue(options.infoTimeoutMs ?? options.timeoutMs, 2000);
		const integrationTimeoutMs = timeoutValue(options.integrationTimeoutMs ?? options.timeoutMs, 1500);
		const info = await this.send("get_addon_info", {}, { timeoutMs: infoTimeoutMs, instanceId }).catch(() => null);
		const commands = buildCatalogRows(decoded.flags, info);
		const available = commands.filter((row) => row.enabled).map((row) => row.name);
		const disabled = commands.filter((row) => !row.enabled).map((row) => row.name);
		const integrations = await Promise.all(
			INTEGRATION_PROBES.map(async ({ name, key }) => {
				try {
					const response = asRecord(await this.send(name, {}, { timeoutMs: integrationTimeoutMs, instanceId }));
					return [
						key,
						{
							enabled: response.enabled === true,
							message: String(response.message ?? "").split("\n")[0].slice(0, 160),
						},
					];
				} catch (error) {
					const message = (error instanceof Error ? error.message : String(error)).slice(0, 120);
					const timedOut = /timeout|timed out|aborted|abort/i.test(message);
					return [
						key,
						{
							enabled: false,
							timeout: timedOut,
							message: timedOut ? `timeout（${String(integrationTimeoutMs)}ms）：${message}` : message,
						},
					];
				}
			}),
		);
		return {
			ok: true,
			scene: decoded.scene,
			file: decoded.file,
			total: available.length,
			available,
			disabled,
			gates: decoded.flags,
			integrations: Object.fromEntries(integrations),
			commands,
		};
	}

	async inspectCommand(caller, body = {}) {
		const startedAt = Date.now();
		const request = asRecord(body);
		const command = textOf(request.name).trim();
		const defenseRows = Object.entries(COMMAND_CATALOG).map(([name, entry]) => ({
			name,
			access: entry.access,
			gate: entry.gate,
			enabled: true,
		}));
		const classified = classifyInspectCommand(command, defenseRows);
		if (!classified.ok) return { ...classified, ms: Math.max(0, Date.now() - startedAt) };
		const identity = normalizeCaller(caller);
		if (!identity) {
			return {
				ok: false,
				code: "caller_identity_required",
				message: "INSPECT 需要调用者身份",
				next_action: "检查调用者的 hostId / sessionId / agentId 身份字段后重试",
				ms: Math.max(0, Date.now() - startedAt),
			};
		}
		const requestedSession = textOf(request.sessionId).trim() || undefined;
		const requestedInstance = textOf(request.instanceId).trim() || undefined;
		const gate = this.sessions.readGate(identity, { sessionId: requestedSession, instanceId: requestedInstance });
		if (gate) return gate;
		let session = requestedSession ? this.sessions.getSession(requestedSession) : null;
		if (!session && requestedInstance) {
			session =
				this.sessions.getSession(`user-gui:${requestedInstance}`) ??
				this.sessions.getSession(`virtual-gui:${requestedInstance}`);
		}
		if (!session) session = this.sessions.findForCaller(identity);
		if (!session || session.status !== "ready") {
			return {
				ok: false,
				code: "session_not_ready",
				message: "INSPECT 需要已就绪的 GUI 会话",
				next_action: "先用 blender_session action=list 找到已连接会话，再 action=attach",
				ms: Math.max(0, Date.now() - startedAt),
			};
		}
		const instanceId = session.instanceId || requestedInstance;
		if (!instanceId) {
			return {
				ok: false,
				code: "session_unavailable",
				message: "GUI 会话没有关联的 addon 实例",
				next_action: "用 blender_session action=doctor 查看 addon 连接",
				ms: Math.max(0, Date.now() - startedAt),
			};
		}
		const rawTimeout = Number(request.timeoutMs);
		const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(300000, rawTimeout) : INSPECT_TIMEOUT_MS;
		const params = jsonPayload(request.params);
		try {
			const result = await this.send(command, params, { timeoutMs, instanceId });
			return { ok: true, ms: Math.max(0, Date.now() - startedAt), result };
		} catch (error) {
			return {
				ok: false,
				code: typeof error?.code === "string" ? error.code : "backend_error",
				error: error instanceof Error ? error.message : String(error),
				diagnosis: typeof error?.code === "string" ? error.code : null,
				ms: Math.max(0, Date.now() - startedAt),
			};
		}
	}

	async captureFrame(options = {}) {
		const size = clampFrameSize(options.size);
		const full = options.full === true;
		const instanceId = options.instanceId === undefined || options.instanceId === null || options.instanceId === "" ? undefined : String(options.instanceId);
		const target = this.resolveInstance(instanceId);
		const directory = join(this.paths.dirs.cache, "python-frames");
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const sequence = ++this.frameSeq;
		const hostPath = join(directory, `py-see-${String(Date.now())}-${String(sequence)}-${randomUUID().slice(0, 8)}.png`);
		const addonPath = toBlenderPath(hostPath, { platform: this.platform, env: this.env, blenderExe: this.config.blenderExe });
		const started = Date.now();
		const params = { max_size: size, filepath: addonPath, format: "png" };
		if (full) {
			const area = options.area;
			params.area = area === undefined || area === null || area === -1 || area === "window" ? "window" : Number(area) || 0;
		}
		const meta = await this.send("get_viewport_screenshot", params, { timeoutMs: options.timeoutMs ?? this.pythonFrameTimeoutMs, instanceId: target.view.instanceId });
		if (meta && typeof meta === "object" && (meta.error || meta.ok === false)) throw new Error(String(meta.error || meta.message || "viewport screenshot failed"));
		const png = readFileSync(hostPath);
		if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) throw new Error("viewport screenshot did not produce a PNG file");
		const hash = createHash("md5").update(png).digest("hex").slice(0, 8);
		return { png, path: hostPath, hash, ms: Math.max(0, Date.now() - started), size, meta };
	}

	async captureView(spec = {}, options = {}) {
		const instanceId = options.instanceId === undefined || options.instanceId === null || options.instanceId === "" ? undefined : String(options.instanceId);
		const target = this.resolveInstance(instanceId);
		const directory = join(this.paths.dirs.cache, "see-views");
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const sequence = ++this.frameSeq;
		const hostPath = join(directory, `see-view-${String(Date.now())}-${String(sequence)}-${randomUUID().slice(0, 8)}.png`);
		const addonPath = toBlenderPath(hostPath, { platform: this.platform, env: this.env, blenderExe: this.config.blenderExe });
		const input = spec && typeof spec === "object" && !Array.isArray(spec) ? { ...spec } : {};
		delete input.path;
		input.path = addonPath;
		const started = Date.now();
		const raw = await this.send("get_viewport_screenshot", { spec: input }, { timeoutMs: options.timeoutMs ?? 180000, instanceId: target.view.instanceId });
		let info = raw;
		if (typeof info === "string") {
			try {
				info = JSON.parse(info);
			} catch {
				throw new GatewayChannelError("addon", "view_protocol_error", "viewport capture returned invalid JSON", [target.view.instanceId]);
			}
		}
		if (!info || typeof info !== "object" || Array.isArray(info)) throw new GatewayChannelError("addon", "view_protocol_error", "viewport capture returned no metadata", [target.view.instanceId]);
		if (info.ok === false || info.error) throw new GatewayChannelError("addon", typeof info.code === "string" ? info.code : "view_failed", String(info.error || info.message || "viewport capture failed"), [target.view.instanceId]);
		let png;
		try {
			png = readFileSync(hostPath);
		} catch (error) {
			throw new GatewayChannelError("addon", "view_missing_output", `viewport capture produced no PNG file: ${error.message}`, [target.view.instanceId]);
		}
		if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) throw new GatewayChannelError("addon", "view_bad_png", "viewport capture did not produce a PNG file", [target.view.instanceId]);
		const ms = Math.max(0, Date.now() - started);
		const hash = createHash("md5").update(png).digest("hex").slice(0, 8);
		const meta = normalizeViewMeta(info, png, ms);
		return { png, path: hostPath, hash, ms, meta };
	}

	pushPresence(push) {
		try {
			const instanceId = String(push?.instanceId || "");
			const view = this.instances.get(instanceId);
			const connection = this.connectionFor(instanceId);
			if (!view || !view.ready || !connection || connection.epoch !== view.epoch) return false;
			const presence = { instanceId, paused: push.paused === true, agents: Array.isArray(push.agents) ? push.agents : [] };
			if (push.notice) presence.notice = push.notice;
			if (Array.isArray(view.capabilities) && view.capabilities.includes("presence_update")) return this.sendJson(connection, { type: "presence_update", params: { presence } });
			void this.send("get_viewport_screenshot", { presence: JSON.stringify(presence) }, { timeoutMs: 3000, instanceId }).catch(() => {});
			return true;
		} catch {
			return false;
		}
	}

	hostJobs(options = {}) {
		let limit = 20;
		if (options.limit !== undefined && options.limit !== null && options.limit !== "") {
			const requested = Number(options.limit);
			if (Number.isFinite(requested)) limit = Math.max(1, Math.min(100, Math.round(requested)));
		}
		let all = [];
		try {
			const parsed = JSON.parse(readFileSync(join(this.paths.dirs.queue, "queue.json"), "utf8"));
			let records = [];
			if (Array.isArray(parsed)) records = parsed;
			else if (parsed && typeof parsed === "object") records = Array.isArray(parsed.jobs) ? parsed.jobs : parsed.jobs && typeof parsed.jobs === "object" ? Object.values(parsed.jobs) : [];
			all = records.filter((record) => record && typeof record === "object").map((record) => legacyJobRow(record));
		} catch {
			all = [];
		}
		const running = all.filter((job) => job.status === "running").length;
		all.sort((left, right) => (right.status === "running" ? 1 : 0) - (left.status === "running" ? 1 : 0) || (Number(right.ms) || 0) - (Number(left.ms) || 0));
		return { ok: true, jobs: all.slice(0, limit), running, total: all.length };
	}

	hostState() {
		const jobs = this.hostJobs({ limit: 100 });
		const sessions = this.sessions.list().map((session) => ({
			id: session.id,
			kind: session.kind,
			instanceId: session.instanceId,
			status: session.status,
			paused: session.paused,
			notice: session.notice ?? null,
			lastActivityAt: session.lastActivityAt ?? null,
			agents: session.agents,
		}));
		const aiPaused = this.sessions.humanPaused instanceof Map && [...this.sessions.humanPaused.values()].some((value) => value === true);
		return {
			ok: this.state === "listening",
			channel: { inflight: this.pending.size, aiPaused },
			jobs: { running: jobs.running, total: jobs.total },
			backend: { pid: process.pid, uptimeMs: this.startedAt === null ? 0 : Math.max(0, this.clock() - this.startedAt) },
			stats: { ...this.counters, pendingRequests: this.pending.size },
			presence: { sessions },
		};
	}

	status() {
		const instances = this.listInstances();
		const ready = instances.some((view) => view.ready);
		const available = this.isBlenderAvailable();
		const lastHandshakeError = deepClone(this.lastHandshakeError);
		return {
			ok: this.state === "listening",
			ready,
			gateway: this.describeGateway(),
			addon: {
				protocol: ADDON_PROTOCOL_VERSION,
				version: ADDON_VERSION,
				connected: instances.length > 0,
				ready,
				count: instances.length,
				connections: this.connections.size,
				instances,
				lastHandshakeError,
			},
			lastHandshakeError,
			blender: { available, exe: this.config.blenderExe, source: this.config.blenderExeSource },
			vision: { ...this.config.vision },
			virtualGui: this.virtualGuiView(),
			home: {
				home: this.paths.home,
				stateDir: this.paths.stateDir,
				hostId: this.paths.hostId,
				migration: { status: this.homeMigration?.status ?? null, marker: this.paths.migrationMarker },
				lockHeld: Boolean(this.lock),
				lockFile: this.paths.lockFile,
				runtimeDir: this.paths.runtimeDir,
				endpointFile: this.paths.endpointFile,
				endpointRecordPresent: existsSync(this.paths.endpointFile),
			},
			config: {
				gatewayPort: this.config.gatewayPort,
				guardRoot: this.config.guardRoot,
				configFile: this.config.source.configFile,
				layers: this.config.source.layers,
				warnings: this.config.warnings,
			},
			stats: { ...this.counters, pendingRequests: this.pending.size },
		};
	}

	probeBlenderVersion() {
		if (!this.isBlenderAvailable()) return null;
		try {
			const result = spawnSync(this.config.blenderExe, ["--version"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
			if (result.status !== 0) return null;
			const first = String(result.stdout || "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
			return first ?? null;
		} catch {
			return null;
		}
	}

	virtualGuiView(options = {}) {
		const virtualGuiOptions = this.virtualGuiOptions;
		const capabilities = typeof virtualGuiOptions.display === "function"
			? virtualGuiOptions.display()
			: displayCapabilities({
					config: this.config,
					platform: this.platform,
					env: this.env,
					pkgRoot: ASSET_ROOT,
					checks: virtualGuiOptions.checks,
					fileExists: virtualGuiOptions.fileExists,
					gpuReadable: virtualGuiOptions.gpuReadable,
				});
		const view = { ...capabilities, permission: this.virtualGuiPermission.view() };
		if (options.installPlans) {
			view.installPlans = buildInstallPlans(capabilities, {
				platform: this.platform,
				env: this.env,
				distro: virtualGuiOptions.distro,
				readFile: virtualGuiOptions.readFile,
				hasPkexec: virtualGuiOptions.hasPkexec,
			});
		}
		return view;
	}

	async installVirtualGuiPlan(plan) {
		const virtualGuiOptions = this.virtualGuiOptions;
		if (typeof virtualGuiOptions.installRunner === "function") return virtualGuiOptions.installRunner(plan);
		return runInstallPlan(plan, {
			spawnImpl: virtualGuiOptions.installSpawnImpl,
			env: virtualGuiOptions.installEnv ?? this.env,
			timeoutMs: virtualGuiOptions.installTimeoutMs,
		});
	}

	async doctor() {
		const bundle = this.inspectBundle();
		const available = this.isBlenderAvailable();
		const instances = this.listInstances();
		const ready = instances.some((view) => view.ready);
		const warnings = [...this.config.warnings];
		if (typeof this.config.blenderExe === "string" && !available) warnings.push(`Blender executable was not found at ${this.config.blenderExe} (${this.config.blenderExeSource}); Blender tools stay unavailable until it exists or PIA_BLENDER_EXE is corrected.`);
		const listening = this.state === "listening";
		const lockHeld = Boolean(this.lock);
		const endpointPresent = existsSync(this.paths.endpointFile);
		const checks = [
			{ id: "gateway.listening", ok: listening, detail: listening ? this.url : "not listening" },
			{ id: "home.exclusive_lock", ok: lockHeld, detail: lockHeld ? this.paths.lockFile : "lock not held by this gateway" },
			{ id: "home.endpoint_record", ok: endpointPresent, detail: endpointPresent ? this.paths.endpointFile : "no endpoint record" },
			{ id: "addon.ready", ok: ready, detail: ready ? `${instances.length} ready addon instance(s)` : "no ready addon; start Blender with the bundled 2.1.1 addon enabled" },
			{ id: "addon.last_handshake", ok: this.lastHandshakeError === null, detail: this.lastHandshakeError ? `${this.lastHandshakeError.code}: ${this.lastHandshakeError.message}` : "no rejected handshake" },
			{ id: "blender.executable", ok: available, detail: available ? this.config.blenderExe : `not found (${this.config.blenderExeSource})` },
			{ id: "bundle.archive", ok: bundle.archiveMatchesManifest, detail: bundle.archiveMatchesManifest ? "bundled addon 2.1.1 matches manifest" : "bundled addon archive is missing or changed" },
			{ id: "bundle.runtime", ok: bundle.runtimeMatchesManifest, detail: bundle.runtimeMatchesManifest ? `${bundle.runtimeFiles} Python runtime files match manifest` : "bundled Python runtime is missing or changed" },
			{ id: "bundle.licenses", ok: bundle.licensesPresent, detail: bundle.licensesPresent ? "BSD host notice and GPL addon license/notices present" : "required license or notice file missing" },
		];
		const healthy = listening && lockHeld && bundle.archiveMatchesManifest && bundle.runtimeMatchesManifest && bundle.licensesPresent;
		return {
			ok: healthy,
			kind: ready && healthy ? "ok" : "degraded",
			gateway: { ...this.describeGateway(), ok: listening, lastError: deepClone(this.lastServerError) },
			addon: {
				protocol: ADDON_PROTOCOL_VERSION,
				version: ADDON_VERSION,
				connected: instances.length > 0,
				ready,
				count: instances.length,
				instances,
				lastHandshakeError: deepClone(this.lastHandshakeError),
			},
			blender: {
				available,
				exe: this.config.blenderExe,
				source: this.config.blenderExeSource,
				version: available ? this.probeBlenderVersion() : null,
			},
			bundle,
			config: {
				configFile: this.config.source.configFile,
				layers: this.config.source.layers,
				sources: this.config.source.sources,
				env: this.config.source.env,
				guardRoot: this.config.guardRoot,
				workDir: this.config.workDir,
				projectRoot: this.config.projectRoot,
				platform: this.config.platform,
				warnings: [...this.config.warnings],
			},
			home: {
				source: this.config.home.source,
				home: this.paths.home,
				stateDir: this.paths.stateDir,
				hostId: this.paths.hostId,
				migration: { status: this.homeMigration?.status ?? null, marker: this.paths.migrationMarker },
				lockFile: this.paths.lockFile,
				lockHeld,
				runtimeDir: this.paths.runtimeDir,
				endpointFile: this.paths.endpointFile,
				endpointRecordPresent: endpointPresent,
				discoveredGateways: discoverBlenderGateways(this.paths),
			},
			vision: { ...this.config.vision },
			virtualGui: this.virtualGuiView({ installPlans: true }),
			checks,
			warnings,
			stats: { ...this.counters, pendingRequests: this.pending.size },
		};
	}

	json(response, status, payload, extraHeaders = {}) {
		const body = Buffer.from(JSON.stringify(payload), "utf8");
		response.writeHead(status, {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Length": body.length,
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			...extraHeaders,
		});
		response.end(body);
	}

	async handleHttp(request, response) {
		try {
			if (!allowedLoopbackHost(request.headers.host, this.port)) {
				this.json(response, 403, { ok: false, error: "host_not_allowed" });
				return;
			}
			const origin = String(request.headers.origin || "");
			if (origin && !allowedLoopbackOrigin(origin)) {
				this.json(response, 403, { ok: false, error: "origin_not_allowed" });
				return;
			}
			const method = String(request.method || "GET").toUpperCase();
			const parsedUrl = new URL(String(request.url || "/"), "http://127.0.0.1");
			const pathname = parsedUrl.pathname;
			if (method === "POST" && pathname === "/view") {
				const body = await readJsonBody(request);
				if (!body.ok) {
					this.json(response, 400, { ok: false, code: body.error, error: body.error });
					return;
				}
				const caller = callerFromHttp(request);
				if (!caller) {
					this.json(response, 403, { ok: false, code: "caller_identity_required", error: "view capture requires a caller identity" });
					return;
				}
				const value = body.value && typeof body.value === "object" && !Array.isArray(body.value) ? body.value : {};
				const requestedInstance = value.instanceId ? String(value.instanceId) : undefined;
				const requestedSession = value.sessionId ? String(value.sessionId) : undefined;
				const gate = this.sessions.readGate(caller, { instanceId: requestedInstance, sessionId: requestedSession });
				if (gate) {
					this.json(response, statusForResult(gate), gate);
					return;
				}
				let instanceId = requestedInstance;
				if (!instanceId && requestedSession) instanceId = this.sessions.getSession(requestedSession)?.instanceId || undefined;
				const spec = { ...value };
				delete spec.instanceId;
				delete spec.sessionId;
				delete spec.path;
				try {
					const frame = await this.captureView(spec, { instanceId });
					if (value.asJson === true) {
						this.json(response, 200, { ok: true, ms: frame.ms, meta: frame.meta });
						return;
					}
					response.writeHead(200, {
						"Content-Type": "image/png",
						"Content-Length": frame.png.length,
						"Cache-Control": "no-store",
						"X-Content-Type-Options": "nosniff",
						"X-DSH-View": encodeURIComponent(JSON.stringify(frame.meta)),
					});
					response.end(frame.png);
				} catch (error) {
					this.json(response, 502, { ok: false, error: String(error?.message ?? error), diagnosis: error?.code ?? null });
				}
				return;
			}
			if (method === "POST" && (pathname === "/job" || pathname === "/perf")) {
				const body = await readJsonBody(request);
				if (!body.ok) {
					this.json(response, 400, { ok: false, code: body.error, error: body.error });
					return;
				}
				const caller = callerFromHttp(request);
				if (!caller) {
					this.json(response, 400, { ok: false, code: "caller_identity_required", error: pathname === "/perf" ? "tune requires a caller identity" : "job actions require a caller identity" });
					return;
				}
				const payload = isRecord(body.value) ? body.value : {};
				const result = pathname === "/perf" ? await this.perfAction(caller, payload) : await this.jobAction(caller, payload);
				const status = pathname === "/perf" ? (result.ok === true ? 200 : result.code === "invalid_params" ? 400 : 502) : jobResultStatus(result);
				this.json(response, status, result);
				return;
			}
			if (method === "POST" && (pathname === "/plan" || pathname === "/loop" || pathname === "/opt" || pathname === "/preset")) {
				const body = await readJsonBody(request);
				if (!body.ok) {
					this.json(response, 400, { ok: false, code: body.error, error: body.error });
					return;
				}
				const caller = callerFromHttp(request);
				const payload = isRecord(body.value) ? body.value : {};
				const handlers = { "/plan": "planAction", "/loop": "loopAction", "/opt": "optAction", "/preset": "presetAction" };
				const result = await this[handlers[pathname]](caller, payload);
				this.json(response, opHttpStatus(result), result);
				return;
			}
			if (method === "POST" && (pathname === "/lease" || pathname === "/release" || pathname === "/txn" || pathname === "/act")) {
				const body = await readJsonBody(request);
				if (!body.ok) {
					this.json(response, 400, { ok: false, code: body.error, error: body.error });
					return;
				}
				const caller = callerFromHttp(request);
				if (!caller) {
					this.json(response, 400, { ok: false, code: "caller_identity_required", error: "session actions require a caller identity" });
					return;
				}
				if (pathname === "/lease") {
					const result = await runSessionAction(this.sessions, caller, String(body.value.action || ""), body.value);
					this.json(response, statusForResult(result), result);
					return;
				}
				if (pathname === "/release") {
					const result = this.sessions.release(caller, body.value.sessionId === undefined ? undefined : String(body.value.sessionId));
					this.json(response, statusForResult(result), result);
					return;
				}
				if (pathname === "/act") {
					const result = await this.actAction(caller, body.value);
					const status = result.ok === false && result.code ? (result.code === "invalid_params" ? 400 : 409) : 200;
					this.json(response, status, result);
					return;
				}
				const result = await dispatchTxnAction(this.sessions, this.txn, caller, body.value);
				this.json(response, statusForResult(result), result);
				return;
			}
			if (method === "GET" && pathname === "/commands") {
				const result = await this.inspectCatalog();
				this.json(response, result.ok === true ? 200 : 502, result);
				return;
			}
			if (method === "POST" && pathname === "/cmd") {
				const body = await readJsonBody(request);
				if (!body.ok) {
					this.json(response, 400, { ok: false, code: body.error, error: body.error });
					return;
				}
				const result = await this.inspectCommand(callerFromHttp(request), body.value);
				const failureStatus = ["wrong_tool", "unknown_command"].includes(result.code)
					? 400
					: result.code === "caller_identity_required"
						? 403
						: ["backend_error", "addon_unreachable", "addon_not_connected", "addon_timeout"].includes(result.code)
							? 502
							: statusForResult(result);
				this.json(response, result.ok === true ? 200 : failureStatus, result);
				return;
			}
			if (method !== "GET") {
				this.json(response, 405, { ok: false, error: "method_not_allowed" }, { Allow: "GET" });
				return;
			}
			if (pathname === "/health") {
				const instances = this.listInstances();
				this.json(response, 200, {
					ok: this.state === "listening",
					gateway: this.describeGateway(),
					addon: {
						protocol: ADDON_PROTOCOL_VERSION,
						version: ADDON_VERSION,
						connected: instances.length > 0,
						ready: instances.some((view) => view.ready),
						instances,
					},
					home: { stateDir: this.paths.stateDir, hostId: this.paths.hostId },
					backend: { pid: process.pid, rssBytes: process.memoryUsage().rss, uptimeMs: Math.round(process.uptime() * 1000) },
					stats: { ...this.counters, pendingRequests: this.pending.size },
				});
				return;
			}
			if (pathname === "/status") {
				this.json(response, 200, this.status());
				return;
			}
			if (pathname === "/doctor") {
				this.json(response, 200, await this.doctor());
				return;
			}
			if (pathname === "/frame.png") {
				const caller = callerFromHttp(request);
				if (!caller) {
					this.json(response, 403, { ok: false, code: "caller_identity_required", error: "frame capture requires a caller identity" });
					return;
				}
				const requestedInstance = parsedUrl.searchParams.get("instanceId") || undefined;
				const requestedSession = parsedUrl.searchParams.get("sessionId") || undefined;
				const gate = this.sessions.readGate(caller, { instanceId: requestedInstance, sessionId: requestedSession });
				if (gate) {
					this.json(response, statusForResult(gate), gate);
					return;
				}
				const full = parsedUrl.searchParams.get("full") === "1";
				const rawArea = parsedUrl.searchParams.get("area");
				let instanceId = requestedInstance;
				if (!instanceId && requestedSession) instanceId = this.sessions.getSession(requestedSession)?.instanceId || undefined;
				try {
					const frame = await this.captureFrame({
						size: parsedUrl.searchParams.get("size") ?? undefined,
						instanceId,
						full,
						area: full ? (rawArea === null ? "window" : Number(rawArea)) : undefined,
					});
					response.writeHead(200, {
						"Content-Type": "image/png",
						"Content-Length": frame.png.length,
						"Cache-Control": "no-store",
						"X-Content-Type-Options": "nosniff",
					});
					response.end(frame.png);
				} catch (error) {
					this.json(response, 502, { ok: false, error: String(error?.message ?? error), diagnosis: error?.code ?? null });
				}
				return;
			}
			if (pathname === "/host/state") {
				this.json(response, 200, this.hostState());
				return;
			}
			if (pathname === "/host/jobs") {
				this.json(response, 200, this.hostJobs({ limit: parsedUrl.searchParams.get("limit") ?? undefined }));
				return;
			}
			if (pathname === "/who") {
				const status = this.status();
				const caller = callerFromHttp(request);
				this.json(response, 200, {
					ok: status.ok,
					sessions: caller ? this.sessions.listFor(caller) : [],
					gateway: status.gateway,
					addon: status.addon,
					lease: null,
					metrics: status.stats,
					config: status.config,
				});
				return;
			}
			if (pathname === "/txn/audit") {
				this.json(response, 200, { ok: true, entries: this.txn.readAudit(200) });
				return;
			}
			if (pathname === "/addon") {
				this.json(response, 426, { ok: false, error: "upgrade_required", detail: "connect with WebSocket /addon" });
				return;
			}
			this.json(response, 404, { ok: false, error: "not_found" });
		} catch {
			if (!response.headersSent) this.json(response, 500, { ok: false, error: "internal_error" });
			else response.destroy();
		}
	}
}

function normalizeViewMeta(raw, png, ms) {
	const spec = raw.spec && typeof raw.spec === "object" && !Array.isArray(raw.spec) ? raw.spec : {};
	const matrix = raw.matrix && typeof raw.matrix === "object" && !Array.isArray(raw.matrix) ? raw.matrix : {};
	const capture = raw.meta && typeof raw.meta === "object" && !Array.isArray(raw.meta) ? raw.meta : {};
	const pngWidth = png && png.length >= 24 ? png.readUInt32BE(16) : 0;
	const pngHeight = png && png.length >= 24 ? png.readUInt32BE(20) : 0;
	const lens = typeof spec.lens === "number" ? spec.lens : typeof raw.lens === "number" ? raw.lens : undefined;
	const orthoScale = typeof spec.ortho_scale === "number" ? spec.ortho_scale : typeof raw.ortho_scale === "number" ? raw.ortho_scale : undefined;
	const from = viewVector(spec.from) ?? viewVector(raw.from);
	const lookAt = viewVector(spec.look_at) ?? viewVector(raw.look_at);
	const mode = typeof raw.mode === "string" ? raw.mode.slice(0, 64) : "";
	const warning = typeof raw.warning === "string" ? raw.warning.slice(0, 512) : raw.warning ?? null;
	return {
		mode,
		ms: typeof raw.ms === "number" ? raw.ms : ms,
		path: raw.path ?? null,
		width: Number(raw.width) || pngWidth,
		height: Number(raw.height) || pngHeight,
		coverage_estimate: raw.coverage_estimate ?? null,
		objects_in_frame: raw.objects_in_frame ?? null,
		min_margin_px: raw.min_margin_px ?? null,
		scene_bbox: raw.scene_bbox ?? null,
		warning,
		fallback_from: raw.fallback_from ?? null,
		view_matrix: matrix.view ?? raw.view_matrix ?? null,
		proj_matrix: matrix.proj ?? raw.proj_matrix ?? null,
		from,
		look_at: lookAt,
		lens: typeof lens === "number" ? lens : null,
		ortho: spec.ortho === true || raw.ortho === true,
		ortho_scale: typeof orthoScale === "number" ? orthoScale : null,
		sensor: typeof spec.sensor === "number" ? spec.sensor : null,
		viewpoint: spec.mode === "viewport" && (from || lookAt) ? "custom" : typeof spec.mode === "string" ? spec.mode.slice(0, 64) : null,
		camera: raw.camera ?? capture.camera ?? null,
		frame: raw.frame ?? capture.frame ?? null,
		preview_only: (capture.preview_only ?? raw.preview_only) === true,
		dof_ignored: (capture.dof_ignored ?? raw.dof_ignored) === true,
		motion_blur_ignored: (capture.motion_blur_ignored ?? raw.motion_blur_ignored) === true,
		pixel_aspect: raw.pixel_aspect ?? capture.pixel_aspect ?? null,
		shading_used: capture.shading_used ?? raw.shading_used ?? null,
		region: capture.region ?? raw.region ?? null,
		bytes: png ? png.byteLength : raw.bytes ?? null,
	};
}

function viewVector(value) {
	if (Array.isArray(value)) return value;
	if (typeof value !== "string" || value.trim() === "") return null;
	const parts = value.split(",").map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
	return parts.length === 3 && parts.every(Number.isFinite) ? parts : null;
}

function legacyJobRow(job) {
	const params = job.params && typeof job.params === "object" && !Array.isArray(job.params) ? job.params : {};
	const result = job.result && typeof job.result === "object" && !Array.isArray(job.result) ? job.result : {};
	const logs = job.logs && typeof job.logs === "object" && !Array.isArray(job.logs) ? job.logs : {};
	const script = params.script ?? params.script_file ?? params.file ?? job.script ?? null;
	const rawResult = result.parsed ?? job.resultJson ?? null;
	let resultJson = rawResult;
	let resultTruncated = false;
	if (rawResult !== null && rawResult !== undefined) {
		try {
			const serialized = JSON.stringify(rawResult);
			if (serialized !== undefined && serialized.length > 8192) {
				resultJson = { truncated: true, preview: serialized.slice(0, 8192) };
				resultTruncated = true;
			}
		} catch {
			resultJson = null;
			resultTruncated = true;
		}
	}
	return {
		id: String(job.id ?? ""),
		kind: job.kind ?? null,
		status: String(job.state ?? job.status ?? "unknown"),
		runId: params.runId ?? job.runId ?? null,
		pid: job.pid ?? null,
		pidAlive: job.pidAlive === true,
		ms: Number(result.ms ?? job.ms) || 0,
		timeoutMs: params.timeoutMs ?? params.timeout_ms ?? null,
		outdir: params.outdir ?? job.outdir ?? null,
		logDir: job.logDir ?? null,
		exitCode: result.exitCode ?? job.exitCode ?? null,
		signal: result.signal ?? job.signal ?? null,
		stage: job.stage ?? null,
		stageName: null,
		stageAgoMs: null,
		lastOutputAt: job.updatedAt ?? job.lastOutputAt ?? null,
		idleMs: null,
		lines: Number(job.lines) || 0,
		logBytes: String(logs.stdout ?? "").length + String(logs.stderr ?? "").length,
		resultJson,
		resultTruncated,
		fromLedger: job.readOnly === true,
		script: script === null || script === undefined ? null : String(script),
	};
}

function extractTxnLoop(out) {
	const text = out && typeof out === "object" && typeof out.result === "string" ? out.result : "";
	const index = text.lastIndexOf("LOOP ");
	if (index < 0) throw new Error(`LOOP missing from addon response: ${text.slice(0, 200)}`);
	return JSON.parse(text.slice(index + "LOOP ".length).trim());
}

function readJsonBody(request) {
	return new Promise((resolve) => {
		const chunks = [];
		let size = 0;
		let settled = false;
		const finish = (value) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		request.on("data", (chunk) => {
			size += chunk.length;
			if (size > 1024 * 1024) {
				finish({ ok: false, error: "payload_too_large" });
				request.destroy();
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			const text = Buffer.concat(chunks).toString("utf8").trim();
			if (!text) return finish({ ok: true, value: {} });
			try {
				const value = JSON.parse(text);
				if (!isRecord(value)) return finish({ ok: false, error: "invalid_json" });
				finish({ ok: true, value });
			} catch {
				finish({ ok: false, error: "invalid_json" });
			}
		});
		request.on("error", () => finish({ ok: false, error: "read_failed" }));
	});
}

function headerText(headers, ...names) {
	for (const name of names) {
		const value = headers?.[name];
		if (Array.isArray(value)) {
			if (value.length) return String(value[0]);
		} else if (value !== undefined) return String(value);
	}
	return "";
}

function callerFromHttp(request) {
	const headers = request.headers || {};
	return normalizeCaller({
		hostId: headerText(headers, "x-pi-host-id", "x-dsh-host-id"),
		sessionId: headerText(headers, "x-pi-session-id", "x-dsh-session-id"),
		agentId: headerText(headers, "x-pi-agent-id", "x-dsh-agent-id"),
		role: headerText(headers, "x-pi-agent-role", "x-dsh-agent-role") || undefined,
		parentAgentId: headerText(headers, "x-pi-parent-agent-id", "x-dsh-parent-agent-id") || undefined,
	});
}

export function createBlenderGateway(options = {}) {
	return new BlenderGateway(options);
}
