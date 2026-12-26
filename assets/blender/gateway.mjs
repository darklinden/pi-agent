import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBlenderConfig } from "./config.mjs";
import { callerKey, fail, normalizeCaller, runSessionAction, SessionRegistry, statusForResult } from "./session.mjs";
import { dispatchTxnAction, TransactionService } from "./txn.mjs";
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
		this.config = loadBlenderConfig({ ...options, env: this.env, homedir: this.homedir });
		this.paths = this.config.home;
		this.platform = this.config.platform;
		this.clock = options.now ?? Date.now;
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
		this.sessions = new SessionRegistry({
			listInstances: () => this.listInstances(),
			now: this.clock,
		});
		this.txn = new TransactionService({
			dir: this.paths.dirs.txn,
			now: this.clock,
			execute: typeof options.txnExecute === "function" ? options.txnExecute : (op, args) => this.runAddonTxn(op, args),
		});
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
		if (this.state === "stopped" || this.state === "idle") {
			this.state = "stopped";
			return;
		}
		if (this.state === "stopping") return;
		this.state = "stopping";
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
		const { view, connection } = this.resolveInstance(options.instanceId);
		const requestId = `req-${randomUUID()}`;
		const timeoutMs = options.timeoutMs ?? 120000;
		return new Promise((resolveRequest, rejectRequest) => {
			const timer = setTimeout(() => {
				this.pending.delete(requestId);
				rejectRequest(new GatewayChannelError("addon", "addon_timeout", `addon timeout: no reply to ${type} within ${String(timeoutMs)}ms (instance=${view.instanceId})`, [view.instanceId]));
			}, Math.max(1, timeoutMs));
			timer.unref?.();
			this.pending.set(requestId, { resolve: resolveRequest, reject: rejectRequest, timer, instanceId: view.instanceId, epoch: connection.epoch });
			this.counters.requestsSent += 1;
			if (!this.sendJson(connection, { type, params: params || {}, requestId })) {
				clearTimeout(timer);
				this.pending.delete(requestId);
				rejectRequest(new GatewayChannelError("addon", "addon_send_failed", `could not send ${type} to addon instance ${view.instanceId}`, [view.instanceId]));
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

	pythonNamespaceKey(session, instanceId, resetCount) {
		const connection = this.connectionFor(instanceId);
		const epoch = connection?.epoch ?? 0;
		return `${this.gatewayId}|${session.id}|${session.instanceId}|${session.kernelGeneration || 0}|${epoch}|${resetCount}`;
	}

	executionError(error, started, session, file) {
		return {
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
	}

	async runPythonCall(caller, body = {}, forceReset = false) {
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
			const out = await this.send("execute_code", { code: invocation }, { timeoutMs, instanceId });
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

	async captureFrame(options = {}) {
		const size = clampFrameSize(options.size);
		const instanceId = options.instanceId === undefined || options.instanceId === null || options.instanceId === "" ? undefined : String(options.instanceId);
		const target = this.resolveInstance(instanceId);
		const directory = join(this.paths.dirs.cache, "python-frames");
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const sequence = ++this.frameSeq;
		const hostPath = join(directory, `py-see-${String(Date.now())}-${String(sequence)}-${randomUUID().slice(0, 8)}.png`);
		const addonPath = toBlenderPath(hostPath, { platform: this.platform, env: this.env, blenderExe: this.config.blenderExe });
		const started = Date.now();
		const meta = await this.send("get_viewport_screenshot", { max_size: size, filepath: addonPath, format: "png" }, { timeoutMs: this.pythonFrameTimeoutMs, instanceId: target.view.instanceId });
		if (meta && typeof meta === "object" && (meta.error || meta.ok === false)) throw new Error(String(meta.error || meta.message || "viewport screenshot failed"));
		const png = readFileSync(hostPath);
		if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) throw new Error("viewport screenshot did not produce a PNG file");
		const hash = createHash("md5").update(png).digest("hex").slice(0, 8);
		return { png, path: hostPath, hash, ms: Math.max(0, Date.now() - started), size, meta };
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
				const gate = this.sessions.readGate(caller, { instanceId: parsedUrl.searchParams.get("instanceId") || undefined });
				if (gate) {
					this.json(response, statusForResult(gate), gate);
					return;
				}
				try {
					const frame = await this.captureFrame({
						size: parsedUrl.searchParams.get("size") ?? undefined,
						instanceId: parsedUrl.searchParams.get("instanceId") || undefined,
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
