import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import net from "node:net";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createBlenderGateway, GatewayChannelError } from "../assets/blender/gateway.mjs";
import { acquireHomeLock, discoverBlenderGateways, resolveBlenderPaths } from "../assets/blender/home.mjs";
import { validateSettingsUpdateAck } from "../assets/blender/settings.mjs";
import { OP_CLOSE, OP_PING, OP_PONG, OP_TEXT, closePayload, encodeFrame, parseFrames } from "../assets/blender/ws.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = new Set();
const running = new Set();

after(async () => {
	for (const gateway of [...running]) await gateway.stop();
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-gateway-${label}-`));
	fixtures.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome };
}

function makeGateway(paths, options = {}) {
	const gateway = createBlenderGateway({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
		...options,
	});
	running.add(gateway);
	return gateway;
}

function writeLockOwner(lockDirectory, record) {
	mkdirSync(lockDirectory, { recursive: true, mode: 0o700 });
	writeFileSync(join(lockDirectory, "owner.json"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

function readLockOwner(lockDirectory) {
	return JSON.parse(readFileSync(join(lockDirectory, "owner.json"), "utf8"));
}

async function waitFor(predicate, { timeout = 2500, interval = 10, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	let lastError;
	while (Date.now() < deadline) {
		try {
			const value = await predicate();
			if (value) return value;
		} catch (error) {
			lastError = error;
		}
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
	throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

async function dial(port, options = {}) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}${options.path ?? "/addon"}${options.query ?? ""}`);
	const addon = { ws, messages: [], closed: null, onMessage: null };
	ws.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data));
		addon.messages.push(message);
		addon.onMessage?.(message);
	});
	ws.addEventListener("close", (event) => {
		addon.closed = { code: event.code, reason: event.reason };
	});
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("WebSocket open timed out")), 2000);
		ws.addEventListener("open", () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
		ws.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error("WebSocket open failed"));
		}, { once: true });
	});
	return addon;
}

function waitMessage(addon, predicate, label = "message") {
	return waitFor(() => addon.messages.find(predicate), { label, interval: 5 });
}

function handshake(overrides = {}) {
	return {
		type: "handshake",
		instanceId: "inst-primary",
		kind: "user-gui",
		version: "2.1.1",
		protocol: 13,
		project: "Synthetic Studio",
		capabilities: ["scene.read", "scene.write", "python.eval"],
		...overrides,
	};
}

function settingsAck(settings, overrides = {}) {
	const runtime = settings.runtime;
	return {
		applied: ["runtime", "env", "engine", "capture", "diagnostics", "features"],
		pending: [],
		ignored: [],
		failed: [],
		blocked: [],
		loaded_versions: { ...runtime.versions },
		runtime: {
			root: runtime.root,
			form: runtime.form,
			manifest_mismatch: [],
			stale_tree: [],
			manifest_ms: runtime.manifest_ms,
			import_ms: 3,
		},
		...overrides,
	};
}

async function connectReady(gateway, overrides = {}, reply) {
	const addon = await dial(gateway.port);
	if (reply) {
		addon.onMessage = (message) => {
			if (typeof message.requestId !== "string") return;
			const response = reply(message);
			addon.ws.send(JSON.stringify({ ...response, requestId: message.requestId }));
		};
	}
	addon.send = (message) => addon.ws.send(JSON.stringify(message));
	addon.send(handshake(overrides));
	const ok = await waitMessage(addon, (message) => message.type === "handshake_ok");
	addon.send({ type: "settings_ack", settings: settingsAck(ok.settings) });
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === (overrides.instanceId ?? "inst-primary") && instance.ready), { label: "addon readiness" });
	addon.handshakeOk = ok;
	return addon;
}

function rawUpgrade(port, path, extraHeaders = "", hostHeader = `Host: 127.0.0.1:${port}`) {
	return new Promise((resolve, reject) => {
		const socket = net.connect(port, "127.0.0.1", () => {
			socket.write([
				`GET ${path} HTTP/1.1`,
				hostHeader,
				"Connection: Upgrade",
				"Upgrade: websocket",
				"Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==",
				"Sec-WebSocket-Version: 13",
				extraHeaders,
				"",
				"",
			].join("\r\n"));
		});
		let data = "";
		socket.setTimeout(2000, () => reject(new Error("raw upgrade timeout")));
		socket.on("data", (chunk) => {
			data += chunk.toString("latin1");
			if (data.includes("\r\n\r\n")) {
				const status = Number(data.match(/^HTTP\/1\.1 (\d+)/)?.[1]);
				socket.destroy();
				resolve({ status, data });
			}
		});
		socket.on("error", (error) => {
			if (data) resolve({ status: Number(data.match(/^HTTP\/1\.1 (\d+)/)?.[1]), data });
			else reject(error);
		});
	});
}

function httpGetWithHost(port, path, host) {
	return new Promise((resolve, reject) => {
		const request = httpRequest({ hostname: "127.0.0.1", port, path, method: "GET", headers: { Host: host } }, (response) => {
			let body = "";
			response.setEncoding("utf8");
			response.on("data", (chunk) => { body += chunk; });
			response.on("end", () => resolve({ status: response.statusCode, body }));
		});
		request.on("error", reject);
		request.end();
	});
}

function rawAddon(port) {
	return new Promise((resolve, reject) => {
		const socket = net.connect(port, "127.0.0.1", () => {
			socket.write([
				"GET /addon HTTP/1.1",
				`Host: 127.0.0.1:${port}`,
				"Connection: Upgrade",
				"Upgrade: websocket",
				"Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==",
				"Sec-WebSocket-Version: 13",
				"",
				"",
			].join("\r\n"));
		});
		let buffer = Buffer.alloc(0);
		let upgraded = false;
		const client = {
			socket,
			frames: [],
			messages: [],
			closed: null,
			autoPong: true,
			onFrame: null,
			sendRaw(opcode, payload = Buffer.alloc(0)) {
				socket.write(encodeFrame(opcode, payload, { mask: true }));
			},
			sendJson(message) {
				client.sendRaw(OP_TEXT, Buffer.from(JSON.stringify(message)));
			},
		};
		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			if (!upgraded) {
				const end = buffer.indexOf("\r\n\r\n");
				if (end < 0) return;
				const head = buffer.subarray(0, end).toString("latin1");
				if (!head.startsWith("HTTP/1.1 101")) {
					socket.destroy();
					reject(new Error(`raw addon upgrade failed: ${head.split("\r\n")[0]}`));
					return;
				}
				upgraded = true;
				buffer = buffer.subarray(end + 4);
				resolve(client);
			}
			const parsed = parseFrames(buffer, { requireMask: false });
			buffer = parsed.rest;
			for (const frame of parsed.frames) {
				client.frames.push(frame);
				if (frame.opcode === OP_PING && client.autoPong) client.sendRaw(OP_PONG, frame.payload);
				if (frame.opcode === OP_CLOSE) client.closed = closePayload(frame.payload);
				if (frame.opcode === OP_TEXT) client.messages.push(JSON.parse(frame.payload.toString("utf8")));
				client.onFrame?.(frame);
			}
		});
		socket.on("error", reject);
	});
}

test("gateway publishes discovery, health, status and doctor in pi-home/pi-blender, then stops cleanly", async () => {
	const paths = fixture("lifecycle");
	const gateway = makeGateway(paths);
	assert.equal(existsSync(join(paths.agentDir, "blender")), false);
	const started = await gateway.start();
	assert.equal(started.port, gateway.port);
	assert.ok(gateway.port > 0 && gateway.port <= 65535);
	assert.equal(started.address, `http://127.0.0.1:${gateway.port}`);
	const stateDir = join(paths.agentDir, "blender");
	for (const name of ["logs", "state", "jobs", "sessions", "queue", "cache", "vision", "txn", "snapshots", "runtime"]) {
		assert.equal(existsSync(join(stateDir, name)), true, `${name} directory missing`);
	}
	assert.equal(existsSync(gateway.paths.lockFile), true);
	assert.equal(existsSync(gateway.paths.endpointFile), true);
	const record = JSON.parse(readFileSync(gateway.paths.endpointFile, "utf8"));
	assert.deepEqual(record, {
		schemaVersion: 1,
		hostId: gateway.paths.hostId,
		profile: { label: "pi-blender" },
		pid: process.pid,
		port: gateway.port,
		address: "127.0.0.1",
		startedAt: started.startedAt,
		heartbeatAt: record.heartbeatAt,
		gatewayId: started.gatewayId,
	});
	const discovered = discoverBlenderGateways(gateway.paths);
	assert.equal(discovered.length, 1);
	assert.equal(discovered[0].gatewayId, gateway.gatewayId);
	assert.equal(discovered[0].port, gateway.port);
	assert.equal(discovered[0].profile.label, "pi-blender");
	assert.deepEqual(discoverBlenderGateways(gateway.paths, { now: record.heartbeatAt + 20001, ttlMs: 20000 }), []);
	assert.deepEqual(readdirSync(paths.operatorHome), []);
	assert.deepEqual(readdirSync(paths.repository), []);
	assert.equal(existsSync(join(paths.operatorHome, ".dsh")), false);

	const healthResponse = await fetch(`${gateway.url}/health`);
	assert.equal(healthResponse.status, 200);
	assert.match(healthResponse.headers.get("content-type"), /^application\/json/);
	const health = await healthResponse.json();
	assert.equal(health.ok, true);
	assert.equal(health.gateway.gatewayId, gateway.gatewayId);
	assert.equal(health.gateway.port, gateway.port);
	assert.equal(health.gateway.pid, process.pid);
	assert.equal(health.gateway.state, "listening");
	assert.equal(health.addon.protocol, 13);
	assert.equal(health.addon.version, "2.1.1");
	assert.equal(health.addon.connected, false);
	assert.deepEqual(health.addon.instances, []);
	assert.equal(health.home.stateDir, stateDir);

	const statusResponse = await fetch(`${gateway.url}/status`);
	assert.equal(statusResponse.status, 200);
	const status = await statusResponse.json();
	assert.equal(status.ok, true);
	assert.equal(status.ready, false);
	assert.equal(status.gateway.gatewayId, gateway.gatewayId);
	assert.equal(status.addon.ready, false);
	assert.deepEqual(status.addon.instances, []);
	assert.equal(status.home.stateDir, stateDir);
	assert.equal(status.home.hostId, gateway.paths.hostId);
	assert.equal(status.home.lockHeld, true);
	assert.equal(status.blender.available, false);
	assert.equal(status.vision.backend, "yolov5");
	assert.equal(status.vision.model, "yolov5n");
	assert.equal(status.vision.autoDownload, false);

	const doctorResponse = await fetch(`${gateway.url}/doctor`);
	assert.equal(doctorResponse.status, 200);
	const doctor = await doctorResponse.json();
	assert.equal(doctor.kind, "degraded");
	assert.equal(doctor.gateway.ok, true);
	assert.equal(doctor.addon.ready, false);
	assert.equal(doctor.blender.available, false);
	assert.equal(doctor.blender.source, "not-found");
	assert.equal(doctor.vision.autoDownload, false);
	assert.equal(doctor.bundle.addonVersion, "2.1.1");
	assert.equal(doctor.bundle.addonProtocol, 13);
	assert.equal(doctor.bundle.archiveMatchesManifest, true);
	assert.equal(doctor.bundle.runtimeFiles, 180);
	assert.equal(doctor.home.stateDir, stateDir);
	const checks = new Map(doctor.checks.map((check) => [check.id, check]));
	assert.equal(checks.get("gateway.listening").ok, true);
	assert.equal(checks.get("home.exclusive_lock").ok, true);
	assert.equal(checks.get("home.endpoint_record").ok, true);
	assert.equal(checks.get("addon.ready").ok, false);
	assert.equal(checks.get("blender.executable").ok, false);
	assert.equal(checks.get("bundle.archive").ok, true);
	assert.equal(checks.get("bundle.runtime").ok, true);
	assert.deepEqual(doctor.warnings, []);

	const who = await (await fetch(`${gateway.url}/who`)).json();
	assert.equal(who.ok, true);
	assert.deepEqual(who.sessions, []);
	assert.equal(who.gateway.gatewayId, gateway.gatewayId);
	const missing = await fetch(`${gateway.url}/unknown`);
	assert.equal(missing.status, 404);
	assert.equal((await missing.json()).error, "not_found");

	await gateway.stop();
	running.delete(gateway);
	assert.equal(existsSync(gateway.paths.endpointFile), false);
	assert.equal(existsSync(gateway.paths.lockFile), false);
	assert.equal(existsSync(gateway.paths.runtimeDir), true);
	assert.deepEqual(discoverBlenderGateways(gateway.paths), []);
	assert.equal(gateway.status().gateway.state, "stopped");
	await assert.rejects(fetch(`${gateway.url}/health`));
	await gateway.stop();
});

test("gateway fails closed for a live home owner and on an occupied port, without stealing state", async () => {
	const paths = fixture("conflict");
	const first = makeGateway(paths);
	await first.start();
	const second = makeGateway(paths);
	await assert.rejects(second.start(), (error) => error.code === "home_in_use");
	assert.equal(existsSync(first.paths.endpointFile), true);
	assert.equal((await first.status()).gateway.state, "listening");
	running.delete(second);
	const occupied = await new Promise((resolve) => {
		const server = net.createServer();
		server.listen(0, "127.0.0.1", () => resolve(server));
	});
	const port = occupied.address().port;
	const otherPaths = fixture("port-conflict");
	const conflicting = makeGateway(otherPaths, { port });
	await assert.rejects(conflicting.start(), (error) => error.code === "gateway_in_use" || error.code === "port_conflict");
	assert.equal(existsSync(conflicting.paths.endpointFile), false);
	assert.equal(existsSync(conflicting.paths.lockFile), false);
	running.delete(conflicting);
	await new Promise((resolve) => occupied.close(resolve));
	await first.stop();
	running.delete(first);
	writeLockOwner(first.paths.lockFile, { version: 1, hostId: paths.agentDir, pid: 2147483646, startedAt: 1, token: "stale-owner-token" });
	const recovered = makeGateway(paths);
	await recovered.start();
	assert.notEqual(readLockOwner(recovered.paths.lockFile).token, "stale-owner-token");
	await recovered.stop();
	running.delete(recovered);
	assert.equal(existsSync(recovered.paths.lockFile), false);
	writeFileSync(first.paths.lockFile, "{not-json", { mode: 0o600 });
	assert.throws(() => acquireHomeLock(resolveBlenderPaths(paths.agentDir)), (error) => error.code === "home_lock_invalid");
});

test("concurrent stale-lock reclaimers elect exactly one owner without a guard or duplicate holder", async () => {
	const paths = fixture("lock-race");
	const resolved = resolveBlenderPaths(paths.agentDir);
	mkdirSync(resolved.stateDir, { recursive: true });
	writeLockOwner(resolved.lockFile, { version: 1, hostId: paths.agentDir, pid: 2147483646, startedAt: 1, token: "stale-owner-token" });
	const moduleUrl = pathToFileURL(join(projectRoot, "assets/blender/home.mjs")).href;
	const workerSource = [
		`const { acquireHomeLock } = await import(${JSON.stringify(moduleUrl)});`,
		`const paths = ${JSON.stringify({ hostId: resolved.hostId, stateDir: resolved.stateDir, lockFile: resolved.lockFile })};`,
		"const nextMessage = () => new Promise((resolve) => process.once('message', resolve));",
		"process.send({ type: 'ready' });",
		"await nextMessage();",
		"try {",
		"  const lock = acquireHomeLock(paths);",
		"  process.send({ type: 'held', token: lock.token });",
		"  await nextMessage();",
		"  lock.release();",
		"  process.send({ type: 'released' });",
		"} catch (error) {",
		"  process.send({ type: 'error', code: error.code, message: error.message });",
		"}",
		"process.disconnect();",
	].join("\n");
	const workers = Array.from({ length: 8 }, () => spawn(process.execPath, ["--input-type=module", "--eval", workerSource], { stdio: ["ignore", "ignore", "pipe", "ipc"] }));
	const exits = workers.map((worker) => new Promise((resolve) => worker.once("close", (code, signal) => resolve({ code, signal }))));
	try {
		const outcomes = [];
		let ready = 0;
		const finished = new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`lock contenders timed out: ${JSON.stringify(outcomes)}`)), 10000);
			for (const [index, worker] of workers.entries()) {
				let stderr = "";
				worker.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
				worker.once("error", reject);
				worker.once("close", (code, signal) => {
					if (!outcomes[index]) reject(new Error(`lock contender exited without an outcome (${code}/${signal}): ${stderr}`));
				});
				worker.on("message", (message) => {
					if (message.type === "ready") {
						ready += 1;
						if (ready === workers.length) {
							for (const contender of workers) contender.send({ type: "go" });
						}
						return;
					}
					if (message.type === "released") return;
					outcomes[index] = message;
					if (outcomes.filter(Boolean).length === workers.length) {
						clearTimeout(timer);
						resolve();
					}
				});
			}
		});
		await finished;
		const held = outcomes.filter((outcome) => outcome?.type === "held");
		const rejected = outcomes.filter((outcome) => outcome?.type === "error");
		assert.equal(held.length, 1, JSON.stringify(outcomes));
		assert.equal(rejected.length, workers.length - 1);
		assert.equal(rejected.every((outcome) => outcome.code === "home_in_use"), true, JSON.stringify(rejected));
		const owner = readLockOwner(resolved.lockFile);
		assert.equal(owner.token, held[0].token);
		assert.notEqual(owner.token, "stale-owner-token");
		const whileHeld = readdirSync(resolved.stateDir).sort();
		assert.equal(whileHeld.length, 2, JSON.stringify(whileHeld));
		assert.equal(whileHeld.includes(".pi-blender.lock"), true);
		assert.equal(whileHeld.some((name) => name.startsWith(".pi-blender.lock.stale-")), true);
		for (const contender of workers) if (contender.connected) contender.send({ type: "release" });
		const exitsAfterRelease = await Promise.all(exits);
		assert.equal(exitsAfterRelease.every((result) => result.code === 0), true, JSON.stringify(exitsAfterRelease));
		assert.equal(existsSync(resolved.lockFile), false);
		assert.equal(readdirSync(resolved.stateDir).length, 1);
		assert.equal(readdirSync(resolved.stateDir)[0].startsWith(".pi-blender.lock.stale-"), true);
	} finally {
		for (const worker of workers) if (worker.exitCode === null) worker.kill("SIGKILL");
		await Promise.all(exits);
	}
});

test("orphan quarantine and temporary lock directories from a crashed process do not block recovery", () => {
	const paths = fixture("lock-orphans");
	const resolved = resolveBlenderPaths(paths.agentDir);
	mkdirSync(resolved.stateDir, { recursive: true });
	writeLockOwner(resolved.lockFile, { version: 1, hostId: paths.agentDir, pid: 2147483646, startedAt: 1, token: "crashed-reclaimer-token" });
	const digest = createHash("sha256").update("crashed-reclaimer-token", "utf8").digest("hex").slice(0, 16);
	const quarantine = `${resolved.lockFile}.stale-${digest}`;
	renameSync(resolved.lockFile, quarantine);
	const orphanCandidate = `${resolved.lockFile}.tmp-999999-orphan`;
	writeLockOwner(orphanCandidate, { version: 1, hostId: paths.agentDir, pid: 2147483646, startedAt: 0, token: "orphan-candidate" });
	const lock = acquireHomeLock(resolved);
	assert.equal(readLockOwner(resolved.lockFile).token, lock.token);
	assert.notEqual(lock.token, "crashed-reclaimer-token");
	assert.equal(existsSync(join(quarantine, "owner.json")), true);
	assert.throws(() => renameSync(resolved.lockFile, quarantine), (error) => ["ENOTEMPTY", "EEXIST"].includes(error.code));
	assert.equal(readLockOwner(resolved.lockFile).token, lock.token);
	lock.release();
	assert.equal(existsSync(resolved.lockFile), false);
	assert.deepEqual(readdirSync(resolved.stateDir).sort(), [basename(quarantine), basename(orphanCandidate)].sort());
});

test("endpoint publication failure stops the listener and releases the home lock", async () => {
	const paths = fixture("endpoint-failure");
	const resolved = resolveBlenderPaths(paths.agentDir);
	mkdirSync(resolved.runtimeDir, { recursive: true });
	mkdirSync(resolved.endpointFile);
	const gateway = makeGateway(paths);
	await assert.rejects(gateway.start(), (error) => error.code === "gateway_endpoint_failed" && error.name === "BlenderHostError");
	assert.equal(gateway.state, "stopped");
	assert.equal(gateway.server, null);
	assert.equal(gateway.lock, null);
	assert.equal(existsSync(resolved.lockFile), false);
	assert.equal(readdirSync(resolved.stateDir).some((name) => name.startsWith(".pi-blender.lock")), false);
	assert.equal(gateway.describeGateway().state, "stopped");
	const probe = net.createServer();
	await new Promise((resolve, reject) => {
		probe.once("error", reject);
		probe.listen(gateway.port, "127.0.0.1", resolve);
	});
	await new Promise((resolve) => probe.close(resolve));
	running.delete(gateway);
});

test("HTTP and upgrade gates reject foreign origins, rebinding hosts and non-addon paths before WebSocket authentication", async () => {
	const paths = fixture("origin");
	const gateway = makeGateway(paths);
	await gateway.start();
	const forbidden = await rawUpgrade(gateway.port, "/addon", "Origin: https://attacker.example\r\n");
	assert.equal(forbidden.status, 403);
	assert.match(forbidden.data, /^HTTP\/1\.1 403/);
	assert.equal((await fetch(`${gateway.url}/health`)).status, 200);
	assert.equal(gateway.status().addon.connections, 0);
	for (const host of [`rebind.example:${gateway.port}`, "127.0.0.1.attacker.example", `localhost:${gateway.port + 1}`, `127.0.0.1:${gateway.port}@attacker.example`]) {
		const rebind = await httpGetWithHost(gateway.port, "/status", host);
		assert.equal(rebind.status, 403, host);
		assert.deepEqual(JSON.parse(rebind.body), { ok: false, error: "host_not_allowed" });
		assert.equal(rebind.body.includes(paths.agentDir), false);
	}
	assert.equal((await httpGetWithHost(gateway.port, "/status", `localhost:${gateway.port}`)).status, 200);
	assert.equal((await rawUpgrade(gateway.port, "/addon", "", "Host: rebind.example")).status, 403);
	const wrongPath = await rawUpgrade(gateway.port, "/not-the-addon");
	assert.equal(wrongPath.status, 404);
	const badVersion = await rawUpgrade(gateway.port, "/addon", "Sec-WebSocket-Version: 12\r\n");
	assert.equal(badVersion.status, 400);
	const wrongMethod = await fetch(`${gateway.url}/health`, { method: "POST" });
	assert.equal(wrongMethod.status, 405);
	const originAllowed = await rawUpgrade(gateway.port, "/addon?probe=1", "Origin: http://127.0.0.1:5173\r\n");
	assert.equal(originAllowed.status, 101);
	await gateway.stop();
	running.delete(gateway);
});

test("handshake validation rejects bad protocol, old addon, unknown kind and missing fields", async () => {
	const paths = fixture("reject");
	const gateway = makeGateway(paths);
	await gateway.start();
	for (const [overrides, code] of [
		[{ protocol: 12 }, "unsupported_protocol"],
		[{ version: "2.0.0" }, "unsupported_addon_version"],
		[{ version: "2.1" }, "unsupported_addon_version"],
		[{ kind: "robot-gui" }, "unknown_kind"],
		[{ capabilities: undefined }, "missing_field"],
		[{ instanceId: "   " }, "invalid_field"],
	]) {
		const addon = await dial(gateway.port);
		addon.ws.send(JSON.stringify(handshake(overrides)));
		const error = await waitMessage(addon, (message) => message.type === "handshake_error");
		assert.equal(error.stage, "handshake");
		assert.equal(error.code, code);
		assert.equal(typeof error.message, "string");
		await waitFor(() => addon.closed !== null, { label: "close after handshake error" });
		assert.equal(addon.closed.code, 1008);
		assert.equal(gateway.status().addon.ready, false);
		assert.equal(gateway.status().lastHandshakeError.code, code);
	}
	const old = await dial(gateway.port);
	old.ws.send(JSON.stringify(handshake({ version: "1.9.0" })));
	const oldError = await waitMessage(old, (message) => message.type === "handshake_error");
	assert.equal(oldError.upgrade_required, true);
	await waitFor(() => old.closed !== null);
	const doctor = await gateway.doctor();
	assert.equal(doctor.addon.lastHandshakeError.code, "unsupported_addon_version");
	assert.equal(new Map(doctor.checks.map((check) => [check.id, check.ok])).get("addon.last_handshake"), false);
	await gateway.stop();
	running.delete(gateway);
});

test("valid protocol 13 hello ships runtime settings, registers only after ack, and routes correlated requests", async () => {
	const paths = fixture("ready");
	const events = [];
	const gateway = makeGateway(paths, { onEvent: (event) => events.push(event) });
	await gateway.start();
	const addon = await dial(gateway.port);
	addon.send = (message) => addon.ws.send(JSON.stringify(message));
	addon.send(handshake());
	const ok = await waitMessage(addon, (message) => message.type === "handshake_ok");
	assert.equal(ok.gatewayId, gateway.gatewayId);
	assert.equal(ok.protocol, 13);
	assert.equal(ok.instanceId, "inst-primary");
	assert.equal(typeof ok.epoch, "number");
	const settings = ok.settings;
	assert.equal(settings.runtime.root, join(projectRoot, "assets/blender/python"));
	assert.equal(settings.runtime.form, "posix");
	assert.equal(Object.keys(settings.runtime.manifest).length, 180);
	assert.ok(settings.runtime.manifest["blender_bridge/__init__.py"] || Object.keys(settings.runtime.manifest).some((key) => key.endsWith("/__init__.py")));
	assert.ok(Object.keys(settings.runtime.versions).length > 0);
	assert.equal(settings.env.os, "macos");
	assert.equal(settings.env.home, paths.operatorHome);
	assert.equal(settings.engine.default, "");
	assert.equal(settings.capture.background, true);
	assert.equal(settings.capture.color_management, true);
	assert.equal(settings.capture.overlays, undefined);
	assert.equal(settings.diagnostics.readback_probe, "once");
	assert.ok(settings.features.includes("settings.runtime"));
	assert.equal(gateway.status().addon.ready, false, "an unacknowledged handshake must not register the instance");
	assert.deepEqual(gateway.status().addon.instances, []);
	await assert.rejects(gateway.send("scene.get_info", {}, { timeoutMs: 100 }), (error) => error instanceof GatewayChannelError && error.code === "addon_not_connected");

	addon.onMessage = (message) => {
		if (typeof message.requestId !== "string") return;
		if (message.type === "scene.get_info") {
			addon.ws.send(JSON.stringify({ status: "success", result: { scene: "Synthetic Studio", echo: message.params }, requestId: message.requestId }));
		} else if (message.type === "scene.fail") {
			addon.ws.send(JSON.stringify({ status: "error", stage: "addon", code: "no_such_operator", message: "missing operator", requestId: message.requestId }));
		}
	};
	addon.send({ type: "settings_ack", settings: settingsAck(settings) });
	await waitFor(() => gateway.status().addon.ready, { label: "ready status" });
	const status = gateway.status();
	assert.equal(status.ready, true);
	assert.equal(status.addon.ready, true);
	assert.equal(status.addon.instances.length, 1);
	const instance = status.addon.instances[0];
	assert.equal(instance.instanceId, "inst-primary");
	assert.equal(instance.kind, "user-gui");
	assert.equal(instance.version, "2.1.1");
	assert.equal(instance.protocol, 13);
	assert.equal(instance.project, "Synthetic Studio");
	assert.deepEqual(instance.capabilities, ["scene.read", "scene.write", "python.eval"]);
	assert.equal(instance.ready, true);
	assert.equal(instance.epoch, ok.epoch);
	assert.equal(instance.settings.applied.includes("runtime"), true);
	assert.equal(instance.settings.loaded_versions.runtime ?? Object.keys(instance.settings.loaded_versions).length > 0, true);
	const result = await gateway.send("scene.get_info", { detail: true }, { timeoutMs: 1000 });
	assert.deepEqual(result, { scene: "Synthetic Studio", echo: { detail: true } });
	await assert.rejects(gateway.send("scene.fail", {}, { timeoutMs: 1000 }), (error) => error instanceof GatewayChannelError && error.code === "no_such_operator" && error.stage === "addon");
	await assert.rejects(gateway.send("scene.silent", {}, { timeoutMs: 25, instanceId: "inst-primary" }), (error) => error instanceof GatewayChannelError && error.code === "addon_timeout");
	const doctor = await gateway.doctor();
	assert.equal(doctor.kind, "ok");
	assert.equal(doctor.addon.ready, true);
	assert.equal(new Map(doctor.checks.map((check) => [check.id, check.ok])).get("addon.ready"), true);
	assert.ok(events.some((event) => event.type === "connection_open"));
	assert.ok(events.some((event) => event.type === "handshake_ok" && event.instanceId === "inst-primary"));
	addon.ws.close(1000, "operator closed");
	await waitFor(() => !gateway.status().addon.ready, { label: "disconnect cleanup" });
	assert.equal(gateway.status().ready, false);
	assert.ok(events.some((event) => event.type === "connection_closed"));
	const reopened = await connectReady(gateway, { instanceId: "inst-secondary", kind: "virtual-gui", project: "Second Scene" });
	assert.equal(gateway.status().addon.instances[0].kind, "virtual-gui");
	reopened.ws.close();
	await gateway.stop();
	running.delete(gateway);
});

test("ack failures, mismatched runtime manifests and ack timeout never register an addon", async () => {
	const paths = fixture("ack-failures");
	const gateway = makeGateway(paths, { settingsAckTimeoutMs: 70 });
	await gateway.start();
	for (const [label, mutate, code] of [
		["runtime rejection", (ack) => ({ ...ack, applied: [], failed: [{ key: "runtime", error: "cannot import bridge" }] }), "settings_failed"],
		["manifest mismatch", (ack) => ({ ...ack, runtime: { ...ack.runtime, manifest_mismatch: ["blender_bridge/core.py"] } }), "manifest_mismatch"],
		["malformed ack", (ack) => ({ ...ack, applied: "runtime" }), "invalid_field"],
	]) {
		const addon = await dial(gateway.port);
		addon.ws.send(JSON.stringify(handshake({ instanceId: `inst-${code}` })));
		const ok = await waitMessage(addon, (message) => message.type === "handshake_ok");
		addon.ws.send(JSON.stringify({ type: "settings_ack", settings: mutate(settingsAck(ok.settings)) }));
		const error = await waitMessage(addon, (message) => message.type === "handshake_error");
		assert.equal(error.code, code, label);
		await waitFor(() => addon.closed !== null, { label: `${label} close` });
		assert.equal(gateway.status().addon.ready, false, label);
		assert.equal(gateway.status().lastHandshakeError.code, code, label);
	}
	const silent = await dial(gateway.port);
	silent.ws.send(JSON.stringify(handshake({ instanceId: "inst-silent" })));
	await waitMessage(silent, (message) => message.type === "handshake_ok");
	const timeout = await waitMessage(silent, (message) => message.type === "handshake_error", "settings_ack timeout");
	assert.equal(timeout.code, "ack_timeout");
	await waitFor(() => silent.closed !== null, { label: "ack timeout close" });
	assert.equal(gateway.status().addon.ready, false);
	assert.equal(gateway.status().lastHandshakeError.code, "ack_timeout");
	await gateway.stop();
	running.delete(gateway);
});

test("live duplicate instances cannot take over, while a silent connection is superseded with a new epoch", async () => {
	const paths = fixture("reconnect");
	const gateway = makeGateway(paths, { heartbeatMs: 80, deadAfterMs: 500 });
	await gateway.start();
	const completeHandshake = (addon) => {
		addon.onFrame = (frame) => {
			if (frame.opcode !== OP_TEXT) return;
			const message = JSON.parse(frame.payload.toString("utf8"));
			if (message.type !== "handshake_ok") return;
			addon.handshakeOk = message;
			addon.sendJson({ type: "settings_ack", settings: settingsAck(message.settings) });
		};
	};
	const original = await rawAddon(gateway.port);
	completeHandshake(original);
	original.sendJson(handshake());
	await waitFor(() => original.handshakeOk && gateway.status().addon.ready, { label: "original raw addon ready" });
	const epoch = original.handshakeOk.epoch;
	original.autoPong = false;
	const intruder = await dial(gateway.port);
	intruder.ws.send(JSON.stringify(handshake()));
	const rejected = await waitMessage(intruder, (message) => message.type === "error" || message.type === "handshake_error");
	assert.equal(rejected.code, "instance_in_use");
	await waitFor(() => intruder.closed !== null);
	assert.equal(intruder.closed.code, 4009);
	assert.equal(gateway.status().addon.instances[0].epoch, epoch);
	await new Promise((resolve) => setTimeout(resolve, 120));
	const replacement = await rawAddon(gateway.port);
	completeHandshake(replacement);
	replacement.sendJson(handshake());
	await waitFor(() => replacement.handshakeOk, { label: "replacement handshake_ok" });
	assert.ok(replacement.handshakeOk.epoch > epoch);
	await waitFor(() => gateway.status().addon.instances[0]?.epoch === replacement.handshakeOk.epoch, { label: "replacement epoch" });
	await waitFor(() => original.closed !== null, { label: "superseded close" });
	assert.equal(original.closed.code, 4001);
	assert.equal(original.closed.reason, "instance reconnected");
	assert.equal(gateway.status().addon.instances.length, 1);
	original.socket.destroy();
	replacement.socket.destroy();
	await gateway.stop();
	running.delete(gateway);
});

test("heartbeat sends empty RFC6455 PING frames, accepts PONG liveness and closes a silent addon", async () => {
	const paths = fixture("heartbeat-frames");
	const gateway = makeGateway(paths, { heartbeatMs: 35, deadAfterMs: 180 });
	await gateway.start();
	const addon = await rawAddon(gateway.port);
	addon.onFrame = (frame) => {
		if (frame.opcode !== OP_TEXT) return;
		const message = JSON.parse(frame.payload.toString("utf8"));
		if (message.type !== "handshake_ok") return;
		addon.handshakeOk = message;
		addon.sendJson({ type: "settings_ack", settings: settingsAck(message.settings) });
	};
	addon.sendJson(handshake({ instanceId: "inst-raw-heartbeat" }));
	await waitFor(() => addon.handshakeOk && gateway.status().addon.ready, { label: "raw addon ready" });
	addon.sendRaw(OP_PING, Buffer.from("probe"));
	await waitFor(() => addon.frames.some((frame) => frame.opcode === OP_PONG && frame.payload.toString() === "probe"), { label: "PONG for addon PING" });
	const pingsSeenAt = Date.now();
	await waitFor(() => addon.frames.filter((frame) => frame.opcode === OP_PING).length >= 4, { timeout: 2500, label: "server PING frames" });
	const pings = addon.frames.filter((frame) => frame.opcode === OP_PING);
	assert.equal(pings.every((frame) => frame.fin && frame.payload.length === 0), true);
	assert.equal(addon.messages.some((message) => message.type === "heartbeat"), false);
	await new Promise((resolve) => setTimeout(resolve, Math.max(0, pingsSeenAt + 280 - Date.now())));
	assert.ok(addon.frames.filter((frame) => frame.opcode === OP_PING).length >= 5);
	assert.equal(gateway.status().addon.ready, true);
	assert.equal(gateway.status().lastHandshakeError, null);
	addon.autoPong = false;
	await waitFor(() => addon.closed !== null, { timeout: 2500, label: "silent addon heartbeat timeout" });
	assert.equal(addon.closed.code, 1001);
	assert.equal(addon.closed.reason, "heartbeat timeout");
	await waitFor(() => gateway.status().addon.ready === false, { label: "silent addon eviction" });
	addon.socket.destroy();
	await gateway.stop();
	running.delete(gateway);
});

test("settings_update_ack from an older addon defaults missing revision and epoch to zero", () => {
	const ack = validateSettingsUpdateAck({ applied: ["engine"], failed: [] });
	assert.equal(ack.ok, true);
	assert.equal(ack.ack.settings_rev, 0);
	assert.equal(ack.ack.epoch, 0);
	assert.deepEqual(ack.ack.applied, ["engine"]);
	const newer = validateSettingsUpdateAck({ applied: ["capture"], failed: [], settings_rev: 7, epoch: 2 });
	assert.equal(newer.ok, true);
	assert.equal(newer.ack.settings_rev, 7);
	assert.equal(newer.ack.epoch, 2);
});

test("one-time home migration is private, idempotent, home-local and never touches ~/.dsh", async () => {
	const paths = fixture("migration");
	const legacyDir = join(paths.operatorHome, ".dsh/dsh-blender");
	mkdirSync(legacyDir, { recursive: true });
	const legacyFile = join(legacyDir, "dsh-blender.config.json");
	const sentinel = '{"gatewayPort":38888,"holder":"legacy-dsh"}\n';
	writeFileSync(legacyFile, sentinel);
	const first = makeGateway(paths);
	await first.start();
	const markerPath = first.paths.migrationMarker;
	assert.equal(markerPath, join(paths.agentDir, "blender/.pi-blender-migration.json"));
	assert.equal(existsSync(markerPath), true);
	const marker = JSON.parse(readFileSync(markerPath, "utf8"));
	assert.equal(marker.version, 1);
	assert.equal(marker.homeId, first.paths.hostId);
	assert.equal(marker.layoutVersion, 1);
	assert.deepEqual(marker.directories, ["logs", "state", "jobs", "sessions", "queue", "cache", "vision", "txn", "snapshots", "runtime"]);
	assert.equal(typeof marker.initializedAt, "number");
	assert.equal(first.status().home.migration.status, "initialized");
	const bytes = readFileSync(markerPath, "utf8");
	await first.stop();
	running.delete(first);
	const second = makeGateway(paths);
	await second.start();
	assert.equal(second.status().home.migration.status, "existing");
	assert.equal(readFileSync(markerPath, "utf8"), bytes);
	assert.equal(existsSync(first.paths.endpointFile), true);
	await second.stop();
	running.delete(second);
	assert.equal(readFileSync(legacyFile, "utf8"), sentinel);
	assert.deepEqual(readdirSync(legacyDir), ["dsh-blender.config.json"]);
	assert.equal(existsSync(join(paths.operatorHome, ".dsh/runtime")), false);
	writeFileSync(markerPath, "{broken", { mode: 0o600 });
	const corrupt = makeGateway(paths);
	await assert.rejects(corrupt.start(), (error) => error.code === "migration_invalid");
	assert.equal(existsSync(corrupt.paths.lockFile), false);
	assert.equal(existsSync(corrupt.paths.endpointFile), false);
	running.delete(corrupt);
});
