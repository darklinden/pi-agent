import { createConnection } from "node:net";

function nowIso() {
	return new Date().toISOString();
}

async function probeWebshell(row, timeout, fetchImpl) {
	const started = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeout);
	let status = "offline";
	let note = "";
	try {
		const response = await fetchImpl(row.url, { method: "GET", redirect: "manual", signal: controller.signal });
		status = response.status < 500 ? "online" : "offline";
		note = "HTTP " + response.status;
	} catch (error) {
		const message = String(error?.code || error?.message || error || "probe failed").slice(0, 160);
		note = error?.name === "AbortError" ? "超时 >" + timeout + "ms" : message;
	} finally {
		clearTimeout(timer);
	}
	return { id: row.id, url: row.url, status, note, latency_ms: Date.now() - started, last_check: nowIso() };
}

function parseTunnelTarget(listen) {
	const target = String(listen || "").replace(/^socks5:\/\//, "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
	if (target === "") return { error: "缺少 listen 地址，无法探测" };
	const index = target.lastIndexOf(":");
	const host = index > 0 ? target.slice(0, index) : "127.0.0.1";
	const rawPort = index > 0 ? target.slice(index + 1) : target;
	const port = Number(rawPort);
	if (!Number.isFinite(port) || port <= 0 || port > 65535) return { error: "无法解析端口：" + listen };
	return { host, port };
}

function probeTunnelSocket(host, port, timeout, connectImpl) {
	return new Promise((resolve) => {
		let done = false;
		let socket;
		const finish = (status, note) => {
			if (done) return;
			done = true;
			try {
				socket?.destroy?.();
			} catch {
			}
			resolve({ status, note });
		};
		try {
			socket = connectImpl({ host, port });
			socket.setTimeout?.(timeout);
			socket.on("connect", () => finish("active", ""));
			socket.on("timeout", () => finish("down", "超时 >" + timeout + "ms"));
			socket.on("error", (error) => finish("down", String(error?.code || error?.message || error || "connect failed").slice(0, 120)));
		} catch (error) {
			resolve({ status: "down", note: String(error?.code || error?.message || error || "connect failed").slice(0, 120) });
		}
	});
}

async function probeTunnel(row, timeout, connectImpl) {
	const started = Date.now();
	const target = parseTunnelTarget(row.listen);
	let result;
	if (target.error) result = { status: "down", note: target.error };
	else result = await probeTunnelSocket(target.host, target.port, timeout, connectImpl);
	return { id: row.id, kind: row.kind, listen: row.listen, status: result.status, note: result.note, latency_ms: Date.now() - started, last_check: nowIso() };
}

export async function probeRedteamSessions(store, engagementId, options = {}) {
	const timeout = Math.min(Math.max(Number(options.timeoutMs) || 6000, 1000), 20000);
	const fetchImpl = options.fetchImpl || globalThis.fetch;
	const connectImpl = options.connectImpl || createConnection;
	if (typeof fetchImpl !== "function") throw new Error("session probe requires fetch");
	const checkedAt = nowIso();
	const webshells = [];
	const shellRows = typeof store.db === "function"
		? store.db(engagementId).prepare("SELECT id, url FROM webshell ORDER BY id DESC").all()
		: store.listWebshells(engagementId, { limit: 1000 });
	for (const row of shellRows) {
		const probed = await probeWebshell(row, timeout, fetchImpl);
		store.updateWebshell(engagementId, row.id, {
			status: probed.status,
			last_check: probed.last_check,
			latency_ms: probed.latency_ms,
			check_note: probed.note,
		});
		webshells.push({ id: probed.id, url: probed.url, status: probed.status, note: probed.note, latency_ms: probed.latency_ms });
	}
	const tunnels = [];
	const tunnelRows = typeof store.db === "function"
		? store.db(engagementId).prepare("SELECT id, kind, listen FROM tunnel ORDER BY id DESC").all()
		: store.listTunnels(engagementId, { limit: 1000 });
	for (const row of tunnelRows) {
		const probed = await probeTunnel(row, timeout, connectImpl);
		store.updateTunnel(engagementId, row.id, {
			status: probed.status,
			last_check: probed.last_check,
			latency_ms: probed.latency_ms,
			check_note: probed.note,
		});
		tunnels.push({ id: probed.id, kind: probed.kind, listen: probed.listen, status: probed.status, note: probed.note, latency_ms: probed.latency_ms });
	}
	const count = (items, status) => items.filter((item) => item.status === status).length;
	return {
		checked_at: checkedAt,
		timeout_ms: timeout,
		summary: {
			webshells: webshells.length,
			webshells_online: count(webshells, "online"),
			webshells_offline: count(webshells, "offline"),
			tunnels: tunnels.length,
			tunnels_active: count(tunnels, "active"),
			tunnels_down: count(tunnels, "down"),
		},
		webshells,
		tunnels,
	};
}
