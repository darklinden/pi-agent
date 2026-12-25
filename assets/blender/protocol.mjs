export const GATEWAY_SCHEMA_VERSION = 1;
export const ADDON_PROTOCOL_VERSION = 13;
export const ADDON_VERSION = "2.1.1";
export const ADDON_MINIMUM_VERSION = "2.1.1";
export const ADDON_KINDS = ["user-gui", "virtual-gui"];
export const ADDON_WS_PATH = "/addon";
export const GATEWAY_DEFAULT_PORT = 29877;
export const HEARTBEAT_MS = 15000;
export const HEARTBEAT_DEAD_MS = 45000;
export const MAX_MESSAGE_BYTES = 16777216;
export const SETTINGS_ACK_TIMEOUT_MS = 20000;
export const HANDSHAKE_REQUIRED_FIELDS = ["instanceId", "kind", "version", "protocol", "project", "capabilities"];
const ORIGIN_PATTERN = /^(http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?)$/;
const UPGRADE_FIX = "升级 Blender 中的 DSH Blender Bridge 扩展到 2.1.1（protocol 13），然后重启 Blender；3.1 不支持旧 addon。";

export function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

export function allowedLoopbackOrigin(origin) {
	return typeof origin === "string" && origin !== "" && ORIGIN_PATTERN.test(origin);
}

export function compareAddonVersion(version, minimum) {
	const parse = (value) => {
		const parts = String(value).split(".");
		if (parts.length < 2 || parts.length > 3) return null;
		if (!parts.every((part) => /^\d+$/.test(part))) return null;
		const numbers = parts.map(Number);
		while (numbers.length < 3) numbers.push(0);
		return numbers;
	};
	const left = parse(version);
	const right = parse(minimum);
	if (!left || !right) return -1;
	for (let index = 0; index < 3; index += 1) {
		if (left[index] < right[index]) return -1;
		if (left[index] > right[index]) return 1;
	}
	return 0;
}

function fail(code, message, fix, upgradeRequired = false) {
	return {
		ok: false,
		stage: "handshake",
		code,
		message,
		fix,
		...(upgradeRequired ? { upgrade_required: true } : {}),
	};
}

export function validateHandshake(value) {
	if (!isPlainObject(value)) return fail("invalid_field", "握手必须是 JSON 对象。", "升级 addon 到 2.1.1 后重连 Gateway。", true);
	const raw = value;
	const version = raw.version;
	if (typeof version !== "string" || version.trim() === "") {
		return fail("unsupported_addon_version", `addon 版本缺失或格式不合法（需要 ${ADDON_MINIMUM_VERSION}，protocol ${ADDON_PROTOCOL_VERSION}）。`, UPGRADE_FIX, true);
	}
	for (const field of HANDSHAKE_REQUIRED_FIELDS) {
		if (raw[field] === undefined || raw[field] === null) return fail("missing_field", `握手缺少字段 ${field}。`, UPGRADE_FIX, true);
	}
	if (typeof raw.protocol !== "number" || !Number.isInteger(raw.protocol)) return fail("invalid_field", "握手字段 protocol 必须是整数。", UPGRADE_FIX, true);
	if (raw.protocol !== ADDON_PROTOCOL_VERSION) {
		return fail("unsupported_protocol", `addon 协议版本 ${String(raw.protocol)} 不受支持（需要 ${String(ADDON_PROTOCOL_VERSION)}）。`, UPGRADE_FIX, true);
	}
	if (typeof raw.instanceId !== "string" || raw.instanceId.trim() === "") return fail("invalid_field", "握手字段 instanceId 必须是非空字符串。", UPGRADE_FIX, true);
	if (typeof raw.kind !== "string" || !ADDON_KINDS.includes(raw.kind)) {
		return fail("unknown_kind", `未知的 addon kind：${String(raw.kind)}（允许 ${ADDON_KINDS.join(" / ")}）。`, "Blender 侧 addon 需要升级到 2.1.1 并重新连接 Gateway。", true);
	}
	if (compareAddonVersion(version, ADDON_MINIMUM_VERSION) < 0) {
		return fail("unsupported_addon_version", `addon 版本 ${version} 低于最低支持版本 ${ADDON_MINIMUM_VERSION}；请升级 addon 到 ${ADDON_MINIMUM_VERSION} 后重连 Gateway。`, UPGRADE_FIX, true);
	}
	if (typeof raw.project !== "string") return fail("invalid_field", "握手字段 project 必须是字符串（未保存场景用空串）。", UPGRADE_FIX);
	if (!Array.isArray(raw.capabilities) || raw.capabilities.some((item) => typeof item !== "string")) {
		return fail("invalid_field", "握手字段 capabilities 必须是字符串数组。", UPGRADE_FIX);
	}
	return {
		ok: true,
		handshake: {
			instanceId: raw.instanceId,
			kind: raw.kind,
			version,
			protocol: raw.protocol,
			project: raw.project,
			capabilities: raw.capabilities.slice(),
		},
	};
}

export function checkUpgrade(req) {
	const key = String(req.headers["sec-websocket-key"] || "");
	const path = String(req.url || "").split("?")[0];
	if (path !== ADDON_WS_PATH) return { reject: { status: 404, text: "Not Found", reason: "not the addon path" }, key };
	const origin = String(req.headers.origin || "");
	if (origin && !allowedLoopbackOrigin(origin)) return { reject: { status: 403, text: "Forbidden", reason: "origin not allowed" }, key };
	const upgrade = String(req.headers.upgrade || "").toLowerCase();
	if (upgrade !== "websocket" || !key || String(req.headers["sec-websocket-version"] || "") !== "13") {
		return { reject: { status: 400, text: "Bad Request", reason: "not a websocket upgrade" }, key };
	}
	return { reject: null, key };
}
