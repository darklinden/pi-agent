import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONTRACT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "contracts");
const CONTRACT_NAMES = ["catalog.json", "tools.json", "op-policy.json", "dispatch.json"];
const contractBytes = Object.fromEntries(CONTRACT_NAMES.map((name) => [name, readFileSync(join(CONTRACT_ROOT, name))]));
const catalogData = JSON.parse(contractBytes["catalog.json"].toString("utf8"));
const toolsData = JSON.parse(contractBytes["tools.json"].toString("utf8"));
const policyData = JSON.parse(contractBytes["op-policy.json"].toString("utf8"));
const dispatchData = JSON.parse(contractBytes["dispatch.json"].toString("utf8"));

const ADAPTED_WRITE_OPS = new Set(["montage"]);
const DECLARED_READ_ONLY_OPS = new Set(policyData.readOnlyOps);
const READ_ONLY_OPS = new Set(policyData.readOnlyOps.filter((name) => !ADAPTED_WRITE_OPS.has(name)));
const HOST_LOCAL_OPS = new Set(policyData.hostLocalOps);
const SESSION_READ_OPS = new Set(policyData.sessionReadOps);
const SESSION_FREE_OPS = new Set(policyData.sessionFreeOps);
const SOURCE_REVISION = catalogData.revision ?? "b56b892bdcc28e8e8798a30e985b9ecf8329ba6d";
const SOURCE_VERSION = catalogData.version === 1 ? "3.1.0-alpha.2" : String(catalogData.version);

export const OP_SOURCE = Object.freeze({
	repository: "https://github.com/sixtysevenlf/dsh-blender-plugin.git",
	revision: SOURCE_REVISION,
	version: SOURCE_VERSION,
	contracts: Object.freeze(Object.fromEntries(CONTRACT_NAMES.map((name) => [name, Object.freeze({ sha256: createHash("sha256").update(contractBytes[name]).digest("hex"), bytes: contractBytes[name].length })]))),
});

export const OP_POLICY = Object.freeze({
	readOnlyOps: Object.freeze([...READ_ONLY_OPS]),
	hostLocalOps: Object.freeze([...policyData.hostLocalOps]),
	sessionReadOps: Object.freeze([...policyData.sessionReadOps]),
	sessionFreeOps: Object.freeze([...policyData.sessionFreeOps]),
	routePolicies: policyData.routePolicies,
});

const toolSource = toolsData.tools.find((tool) => tool.name === "blender_op");
if (!toolSource) throw new Error("authoritative tools.json does not define blender_op");

export const OP_TOOL_SCHEMA = Object.freeze({
	name: toolSource.name,
	actions: Object.freeze([...toolSource.actions]),
	opSubactions: Object.freeze(Object.fromEntries(Object.entries(toolSource.opSubactions).map(([key, values]) => [key, Object.freeze([...values])]))),
	parameters: toolSource.parameters,
	output: toolSource.output,
	attachmentRef: toolsData.attachmentRef,
	failure: toolsData.failure,
});

export const OP_ACTIONS = OP_TOOL_SCHEMA.actions;
export const OP_SUBACTIONS = OP_TOOL_SCHEMA.opSubactions;
export const OP_INPUT_KEYS = Object.freeze(Object.keys(toolSource.parameters));
export const OP_PLAN_META_OPS = Object.freeze(["catalog", "catalog_help", "help_all"]);
const jsonInput = (raw) => raw.type === "json" ? Object.freeze({ oneOf: Object.freeze([{ type: "object" }, { type: "string" }]), description: raw.description }) : Object.freeze({ ...raw });
export const OP_TOOL_PARAMETERS = Object.freeze({
	type: "object",
	properties: Object.freeze(Object.fromEntries(Object.entries(toolSource.parameters).map(([key, value]) => [key, key === "action" ? Object.freeze({ ...value, enum: OP_ACTIONS }) : jsonInput(value)]))),
	additionalProperties: false,
});
export const OP_READ_ONLY_TOOLS = Object.freeze(["blender_op"]);
export const DEFAULT_PLAN_OP = "status";

const routes = Array.isArray(dispatchData.routes) ? dispatchData.routes : [];

function hostLocalRuntime(op) {
	if (HOST_LOCAL_OPS.has(op)) {
		if (op.startsWith("vision_")) return "vision";
	}
	return null;
}

function routeFor(entry) {
	const hostLocal = hostLocalRuntime(entry.fullName);
	if (hostLocal) return Object.freeze({ kind: "host-local", host: hostLocal, handler: "vision", runtime: entry.family, address: null, subOp: null, timeoutMs: 0 });
	if (entry.family === "ext") return Object.freeze({ kind: "host-local", host: "ext", handler: "ext", runtime: "ext", address: null, subOp: null, timeoutMs: 0 });
	if (entry.family === "render_guard") return Object.freeze({ kind: "host-local", host: "render_guard", handler: "render_guard", runtime: "render_guard", address: null, subOp: null, timeoutMs: 0 });
	if (entry.fullName === "shape_search") return Object.freeze({ kind: "host-orchestration", host: null, handler: "shape_search", runtime: "shape", address: null, subOp: null, timeoutMs: 0 });
	const matched = routes.find((route) => route.match === "exact" ? route.op === entry.fullName : entry.fullName.startsWith(route.prefix));
	if (!matched) return Object.freeze({ kind: "unrouted", host: null, runtime: entry.family, address: null, subOp: null, timeoutMs: 0 });
	const rest = entry.fullName.slice(matched.strip);
	const alias = matched.subAliases?.[rest];
	const subOp = matched.kind === "dispatch" ? (matched.sub === undefined || matched.sub === null ? alias ?? rest : matched.sub) : null;
	return Object.freeze({
		id: matched.id,
		kind: matched.kind,
		group: matched.group,
		address: matched.addr,
		strip: matched.strip,
		subOp,
		subAliases: matched.subAliases ?? null,
		timeoutMs: matched.timeoutMs,
		preload: matched.preload ?? null,
	});
}

function makeCaps(fullName) {
	const declaredReadOnly = DECLARED_READ_ONLY_OPS.has(fullName);
	const hostLocal = HOST_LOCAL_OPS.has(fullName);
	const sessionRead = SESSION_READ_OPS.has(fullName);
	const sessionFree = SESSION_FREE_OPS.has(fullName);
	const readOnly = READ_ONLY_OPS.has(fullName) || hostLocal || sessionFree;
	return Object.freeze({
		readOnly,
		declaredReadOnly,
		hostLocal,
		sessionRead,
		sessionFree,
		write: !readOnly && !sessionRead,
	});
}

function familyEntry(raw, index) {
	const prefix = String(raw.prefix ?? "");
	const ops = raw.opOrder.map((shortName, opIndex) => {
		const fullName = prefix ? prefix + shortName : shortName;
		const caps = makeCaps(fullName);
		return {
			family: raw.f,
			familyIndex: index,
			familyPrefix: prefix,
			opIndex,
			op: shortName,
			shortName,
			name: fullName,
			fullName,
			requiresSession: raw.requires_session === true,
			writeScope: raw.write_scope,
			caps,
		};
	});
	for (const entry of ops) Object.defineProperty(entry, "route", { value: routeFor(entry), writable: false, enumerable: true });
	return {
		family: raw.f,
		name: raw.f,
		index,
		prefix,
		address: raw.addr ?? null,
		requiresSession: raw.requires_session === true,
		writeScope: raw.write_scope,
		when: String(raw.when ?? ""),
		not: String(raw.not ?? ""),
		skeleton: String(raw.sk ?? ""),
		key: String(raw.key ?? ""),
		host: raw.host ?? null,
		mode: raw.mode ?? null,
		aliases: raw.aliases ?? null,
		hostOps: raw.hostOps ?? null,
		pythonExtras: raw.pythonExtras ?? null,
		ops,
		opNames: ops.map((entry) => entry.fullName),
	};
}

export const OP_FAMILIES = Object.freeze(catalogData.families.map(familyEntry));
export const OP_FAMILY_COUNT = OP_FAMILIES.length;
export const OP_FAMILY_NAMES = Object.freeze(OP_FAMILIES.map((family) => family.family));
export const OP_ENTRIES = Object.freeze(OP_FAMILIES.flatMap((family) => family.ops));
export const OP_COUNT = OP_ENTRIES.length;
export const OP_NAMES = Object.freeze(OP_ENTRIES.map((entry) => entry.fullName));
export const OP_UNIQUE_NAMES = Object.freeze([...new Set(OP_NAMES)]);
export const OP_NAMESPACE = Object.freeze(Object.fromEntries(OP_UNIQUE_NAMES.map((name) => [name, OP_ENTRIES.find((entry) => entry.fullName === name)])));

export function getOp(rawName, familyName) {
	const name = String(rawName ?? "").trim();
	if (!name) return null;
	if (familyName !== undefined && familyName !== null && String(familyName).trim()) {
		const family = OP_FAMILIES.find((candidate) => candidate.family === String(familyName).trim());
		if (!family) return null;
		return family.ops.find((entry) => entry.fullName === name || entry.shortName === name) ?? null;
	}
	if (name.includes(":")) {
		const at = name.indexOf(":");
		const family = OP_FAMILIES.find((candidate) => candidate.family === name.slice(0, at));
		return family?.ops.find((entry) => entry.fullName === name.slice(at + 1) || entry.shortName === name.slice(at + 1)) ?? null;
	}
	return OP_NAMESPACE[name] ?? null;
}

export function getFamily(rawName) {
	return OP_FAMILIES.find((family) => family.family === String(rawName ?? "")) ?? null;
}

export function planGateMode(op, dryRun = false) {
	const catalogRead = READ_ONLY_OPS.has(op) || HOST_LOCAL_OPS.has(op);
	const sessionFree = SESSION_FREE_OPS.has(op);
	const noSession = sessionFree || HOST_LOCAL_OPS.has(op);
	const sessionReadOp = !catalogRead && !sessionFree && SESSION_READ_OPS.has(op);
	const dryRunRead = dryRun === true && !sessionReadOp;
	const readOnly = dryRunRead || catalogRead || sessionFree;
	const sessionRead = !readOnly && sessionReadOp;
	return { readOnly, sessionRead, needsSession: noSession ? false : sessionRead ? true : !dryRun };
}

export function planEditDistance(left, right) {
	const a = String(left);
	const b = String(right);
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i += 1) {
		const current = [i];
		for (let j = 1; j <= b.length; j += 1) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		previous = current;
	}
	return previous[b.length];
}

export function planOpSuggestion(rawName) {
	const target = String(rawName ?? "");
	if (!target) return null;
	let best = null;
	for (const entry of OP_ENTRIES) {
		const distance = planEditDistance(target.toLowerCase(), entry.fullName.toLowerCase());
		if (!best || distance < best.distance) best = { entry, distance };
	}
	if (!best || best.distance > Math.max(3, Math.ceil(target.length * 0.34))) return null;
	const family = OP_FAMILIES[best.entry.familyIndex];
	return { op: best.entry.fullName, distance: best.distance, family: family.family, skeleton: family.skeleton || null, when: family.when || null };
}

export function renderFamilyText(family, entries = family.ops) {
	const lines = [];
	lines.push(`family: ${family.family}${family.prefix ? `（前缀 ${family.prefix}）` : ""}`);
	lines.push(`target: ${family.requiresSession ? "G（需要 GUI 会话）" : "L（host 本地，不要求会话）"} · write_scope: ${family.writeScope}`);
	lines.push(`什么时候用: ${family.when}`);
	lines.push(`什么时候别用: ${family.not}`);
	lines.push(`ops: ${entries.map((entry) => entry.shortName).join(" / ")}`);
	if (family.skeleton) lines.push(`最小骨架: ${family.skeleton}`);
	if (family.key) lines.push(`要点: ${family.key}`);
	const helpEntry = family.ops.find((entry) => entry.shortName === "help");
	lines.push(`细节速查: blender_op(op="${helpEntry ? helpEntry.fullName : "help"}")`);
	return lines.join("\n");
}

function detailFor(family, entries = family.ops) {
	return {
		family: family.family,
		prefix: family.prefix,
		requires_session: family.requiresSession,
		write_scope: family.writeScope,
		ops: entries.map((entry) => entry.shortName),
		op_names: entries.map((entry) => entry.fullName),
		caps: entries.map((entry) => ({ op: entry.fullName, ...entry.caps })),
		when: family.when,
		not: family.not,
		skeleton: family.skeleton,
		key: family.key,
		host: family.host,
		address: family.address,
		route: entries[0]?.route.kind ?? null,
	};
}

export const OP_TOOL_DETAILS = Object.freeze({
	blender_session: "会话/归属/写权限/事务快照：list、status、doctor、attach、detach、release、claim、grant、revoke、grants、pause、resume、mark_read、presence、heartbeat、txn。",
	blender_op: "catalog 算子 + loop/opt/preset。op=\"catalog\" 看 36 family / 239 op；args 支持 family、op、query、capability、write_scope、limit、offset、page、page_size、view。action=help 查看动作表。",
	blender_py: "在 GUI 会话的持久 K 命名空间运行 Python；需要就绪会话与独占/覆盖写授权，支持 reset、file、wait_ms、see 帧。",
	blender_see: "捕获 GUI 视口、相机或 custom 视角的 PNG 预览帧；支持既有 viewport/camera/custom 与 sequence 参数。",
	blender_run: "唯一作业入口：submit 返回 jobId，随后 status/wait/collect/cancel/list/perf；kind=render 走 GUI，kind=headless 启动独立后台进程。",
	blender_inspect: "只读 addon 命令目录与执行；command 省略时 help，写命令返回 wrong_tool，未知命令返回 did_you_mean。",
});

export const OP_TOOL_MAP = Object.freeze(Object.keys(OP_TOOL_DETAILS).map((tool) => Object.freeze({ t: tool, use: OP_TOOL_DETAILS[tool].split("。")[0] })));

function catalogError(error, extra = {}) {
	return { ok: false, op: "catalog", code: "invalid_params", error, message: error, next_action: "看 op=\"catalog\" 与 args={full:true} 的可用字段；过滤值须合法", ...extra };
}

function resolveOption(options, ...keys) {
	for (const key of keys) if (options[key] !== undefined && options[key] !== null) return options[key];
	return undefined;
}

function parseIntegerOption(value, name, { minimum, maximum, nullable = true }) {
	if (value === undefined || value === null || (nullable && value === "")) return { ok: true, value: null };
	const number = typeof value === "number" ? value : Number(String(value).trim());
	if (!Number.isInteger(number) || number < minimum || (maximum !== undefined && number > maximum)) return { ok: false, error: `${name} must be an integer ${minimum}..${maximum ?? "∞"}` };
	return { ok: true, value: number };
}

const CAPABILITY_ALIASES = new Map([
	["readonly", "readOnly"], ["read_only", "readOnly"], ["read-only", "readOnly"],
	["hostlocal", "hostLocal"], ["host_local", "hostLocal"], ["host-local", "hostLocal"],
	["sessionread", "sessionRead"], ["session_read", "sessionRead"], ["session-read", "sessionRead"],
	["sessionfree", "sessionFree"], ["session_free", "sessionFree"], ["session-free", "sessionFree"],
	["write", "write"], ["session", "requiresSession"], ["requires_session", "requiresSession"],
]);

function parseCapabilities(raw) {
	const values = Array.isArray(raw) ? raw : [raw];
	const capabilities = [];
	for (const item of values) {
		const key = CAPABILITY_ALIASES.get(String(item ?? "").trim().toLowerCase());
		if (!key) return { ok: false, error: `unknown capability: ${String(item)}; use readOnly, hostLocal, sessionRead, sessionFree, write, requiresSession` };
		capabilities.push(key);
	}
	return { ok: true, value: capabilities };
}

function matchesEntry(entry, criteria) {
	for (const capability of criteria.capabilities) {
		if (capability === "requiresSession") {
			if (!entry.requiresSession) return false;
		} else if (capability === "write") {
			if (!entry.caps.write) return false;
		} else if (!entry.caps[capability]) return false;
	}
	if (criteria.writeScope) {
		if (criteria.writeScope === "none" || criteria.writeScope === "readOnly") {
			if (entry.writeScope !== "none" || !entry.caps.readOnly) return false;
		} else if (entry.writeScope !== criteria.writeScope) return false;
	}
	if (criteria.requiresSession !== null && entry.requiresSession !== criteria.requiresSession) return false;
	if (criteria.op) {
		const needle = criteria.op.toLowerCase();
		if (!entry.fullName.toLowerCase().includes(needle) && !entry.shortName.toLowerCase().includes(needle)) return false;
	}
	if (criteria.query) {
		const needle = criteria.query.toLowerCase();
		if (!`${entry.fullName} ${entry.shortName} ${entry.family}`.toLowerCase().includes(needle)) return false;
	}
	return true;
}

function matchesFamilyMeta(family, query) {
	return `${family.family} ${family.when} ${family.not} ${family.skeleton} ${family.key}`.toLowerCase().includes(query);
}

function normalizeCatalogOptions(options) {
	const raw = options && typeof options === "object" && !Array.isArray(options) ? options : {};
	const filterRaw = raw.filter;
	if (filterRaw !== undefined && filterRaw !== null && typeof filterRaw !== "object" && typeof filterRaw !== "string") return { ok: false, error: "filter must be a string or object" };
	if (Array.isArray(filterRaw)) return { ok: false, error: "filter must be a string or object" };
	const filter = typeof filterRaw === "object" && filterRaw !== null ? filterRaw : {};
	const filterText = typeof filterRaw === "string" ? filterRaw : undefined;
	const queryRaw = resolveOption(raw, "query", "q", "search") ?? filter.query ?? filter.q ?? filter.search ?? filterText;
	if (queryRaw !== undefined && typeof queryRaw !== "string") return { ok: false, error: "query must be a string" };
	const opRaw = raw.op ?? filter.op;
	if (opRaw !== undefined && typeof opRaw !== "string") return { ok: false, error: "op filter must be a string" };
	const familyRaw = raw.family ?? filter.family;
	if (familyRaw !== undefined && familyRaw !== null && typeof familyRaw !== "string") return { ok: false, error: "family must be a string" };
	const family = familyRaw !== undefined && familyRaw !== null && String(familyRaw).trim() !== "" ? String(familyRaw).trim() : null;
	if (family && !getFamily(family)) return { ok: false, error: `unknown family: ${family}`, extra: { families: OP_FAMILY_NAMES } };
	const capabilityRaw = raw.capability ?? raw.capabilities ?? raw.cap ?? filter.capability ?? filter.capabilities ?? filter.cap ?? filter.caps;
	const parsedCapabilities = capabilityRaw === undefined || capabilityRaw === null ? { ok: true, value: [] } : parseCapabilities(capabilityRaw);
	if (!parsedCapabilities.ok) return { ok: false, error: parsedCapabilities.error };
	let readOnlyFilter = raw.read_only;
	if (readOnlyFilter === undefined) readOnlyFilter = filter.read_only;
	if (readOnlyFilter !== undefined) {
		if (typeof readOnlyFilter !== "boolean") return { ok: false, error: "read_only must be a boolean" };
		parsedCapabilities.value.push(readOnlyFilter ? "readOnly" : "write");
	}
	const writeScopeRaw = resolveOption(raw, "write_scope", "writeScope") ?? filter.write_scope ?? filter.writeScope;
	let writeScope = null;
	if (writeScopeRaw !== undefined && writeScopeRaw !== null) {
		if (typeof writeScopeRaw !== "string") return { ok: false, error: "write_scope must be a string" };
		const normalized = writeScopeRaw.trim();
		if (!["exclusive", "none", "readOnly"].includes(normalized)) return { ok: false, error: "write_scope must be exclusive, none or readOnly" };
		writeScope = normalized;
	}
	let requiresSession = raw.requires_session ?? filter.requires_session ?? null;
	if (requiresSession !== null) {
		if (typeof requiresSession !== "boolean") return { ok: false, error: "requires_session must be a boolean" };
	}
	const limitRaw = resolveOption(raw, "limit", "page_size", "pageSize") ?? filter.limit;
	const offsetRaw = raw.offset ?? filter.offset;
	const pageRaw = raw.page ?? filter.page;
	let limit = parseIntegerOption(limitRaw, "limit", { minimum: 1, maximum: 500 });
	if (!limit.ok) return limit;
	let offset = parseIntegerOption(offsetRaw, "offset", { minimum: 0 });
	if (!offset.ok) return offset;
	let page = parseIntegerOption(pageRaw, "page", { minimum: 1 });
	if (!page.ok) return page;
	if (page.value !== null) {
		if (offset.value !== null) return { ok: false, error: "page and offset cannot be combined" };
		if (limit.value === null) limit = { ok: true, value: 24 };
		offset = { ok: true, value: (page.value - 1) * limit.value };
	}
	const viewRaw = raw.view;
	if (viewRaw !== undefined && viewRaw !== null && !["families", "ops"].includes(String(viewRaw))) return { ok: false, error: "view must be families or ops" };
	const full = raw.full === true || raw.full === "true";
	return {
		ok: true,
		value: {
			family,
			op: opRaw !== undefined && opRaw !== null ? String(opRaw).trim() : null,
			query: queryRaw !== undefined && queryRaw !== null ? String(queryRaw).trim() : null,
			capabilities: [...new Set(parsedCapabilities.value)],
			writeScope,
			requiresSession,
			limit: limit.value,
			offset: offset.value ?? 0,
			page: page.value,
			view: viewRaw ?? null,
			full,
			raw,
		},
	};
}

function paginationFor(total, offset, limit, page) {
	const effectiveLimit = limit ?? Math.max(0, total - offset);
	const effectivePage = page ?? (effectiveLimit > 0 ? Math.floor(offset / effectiveLimit) + 1 : 1);
	const pages = effectiveLimit > 0 ? Math.ceil(total / effectiveLimit) : total > 0 ? 1 : 0;
	const count = Math.max(0, Math.min(effectiveLimit, total - offset));
	return {
		offset,
		limit: effectiveLimit,
		total,
		count,
		page: effectivePage,
		page_size: effectiveLimit,
		pages,
		has_more: offset + count < total,
		next_offset: offset + count < total ? offset + count : null,
	};
}

function familyIndexText(families, options) {
	const lines = [];
	if (!families.length) return "plan 通道目录过滤结果：0 个 family / 0 个 op。";
	lines.push(`plan 通道目录：${families.length} 个 family / ${families.reduce((sum, item) => sum + item.entries.length, 0)} 个 op。`);
	lines.push("按族查 args={family:\"x\"}；查算子参数细节用 op=\"<family>_help\" 或 args={full:true}。");
	for (const item of families) {
		lines.push(`· ${item.family.family}${item.family.prefix ? `（${item.family.prefix}*）` : ""}：${item.family.when}`);
		lines.push(`    ops: ${item.entries.map((entry) => entry.shortName).join(" ")}`);
		if (!options.query && !options.op) {
			const skeleton = item.family.skeleton;
			if (skeleton) lines.push(`    骨架: ${skeleton.length > 90 ? `${skeleton.slice(0, 90)}…（完整见 args={family:…}）` : skeleton}`);
			const notAt = item.family.not.indexOf("；**别");
			lines.push(`    别用: ${notAt >= 0 ? item.family.not.slice(notAt + 1) : item.family.not}`);
		}
	}
	return lines.join("\n");
}

export function catalogPayload(options = {}) {
	if (options !== undefined && options !== null && (typeof options !== "object" || Array.isArray(options))) return catalogError("catalog args 必须是对象");
	const raw = options ?? {};
	const normalized = normalizeCatalogOptions(raw);
	if (!normalized.ok) return catalogError(normalized.error, normalized.extra ?? {});
	const optionsValue = normalized.value;
	if (optionsValue.family) {
		const family = getFamily(optionsValue.family);
		const simpleFamilyRequest = !optionsValue.op && !optionsValue.query && optionsValue.capabilities.length === 0 && optionsValue.writeScope === null && optionsValue.requiresSession === null && optionsValue.limit === null && optionsValue.view === null;
		if (simpleFamilyRequest) {
			const payload = {
				ok: true,
				op: "catalog",
				family: family.family,
				text: renderFamilyText(family),
				provenance: OP_SOURCE,
			};
			if (optionsValue.full) payload.detail = [detailFor(family)];
			return payload;
		}
	}
	if (raw.tool !== undefined && raw.tool !== null) {
		const named = String(raw.tool);
		const toolName = named.startsWith("blender_") ? named : `blender_${named}`;
		const detail = OP_TOOL_DETAILS[toolName];
		if (!detail) return catalogError(`没有这个工具的参数细节：${String(raw.tool)}`, { tools: Object.keys(OP_TOOL_DETAILS) });
		const schema = toolsData.tools.find((tool) => tool.name === toolName) ?? null;
		return { ok: true, op: "catalog", tool: toolName, text: detail + (schema ? `\n参数：${Object.keys(schema.parameters).join(", ")}` : ""), schema, provenance: OP_SOURCE };
	}
	const criteria = {
		capabilities: optionsValue.capabilities,
		writeScope: optionsValue.writeScope,
		requiresSession: optionsValue.requiresSession,
		op: optionsValue.op,
		query: optionsValue.query,
	};
	const familyCandidates = optionsValue.family ? [getFamily(optionsValue.family)] : OP_FAMILIES;
	const matchedFamilies = [];
	let matchedOps = 0;
	for (const family of familyCandidates) {
		const queryMatchesMeta = criteria.query && matchesFamilyMeta(family, criteria.query.toLowerCase());
		const unscoped = !criteria.capabilities.length && criteria.writeScope === null && criteria.requiresSession === null && !criteria.op && !criteria.query;
		const entries = unscoped || queryMatchesMeta && !criteria.op && !criteria.capabilities.length && criteria.writeScope === null && criteria.requiresSession === null ? family.ops : family.ops.filter((entry) => matchesEntry(entry, criteria));
		if (!entries.length) continue;
		matchedOps += entries.length;
		matchedFamilies.push({ family, entries });
	}
	const requestedView = optionsValue.view ?? (optionsValue.op ? "ops" : "families");
	const hasFilters = criteria.capabilities.length > 0 || criteria.writeScope !== null || criteria.requiresSession !== null || !!criteria.op || !!criteria.query || !!optionsValue.family;
	const hasPagination = optionsValue.limit !== null || optionsValue.offset > 0;
	let payload;
	if (requestedView === "ops") {
		const flat = matchedFamilies.flatMap((item) => item.entries);
		const pagination = paginationFor(flat.length, optionsValue.offset, optionsValue.limit, optionsValue.page);
		const rows = flat.slice(pagination.offset, pagination.offset + pagination.count).map((entry) => ({
			family: entry.family,
			op: entry.shortName,
			full_name: entry.fullName,
			requires_session: entry.requiresSession,
			write_scope: entry.writeScope,
			caps: entry.caps,
			route: entry.route.kind,
		}));
		const lines = [`plan 通道 op 过滤：${flat.length} 个匹配，返回 offset=${pagination.offset} limit=${pagination.limit} count=${pagination.count}。`];
		for (const row of rows) lines.push(`· ${row.full_name} · family=${row.family} · write_scope=${row.write_scope}${row.caps.readOnly ? " · readOnly" : ""}${row.caps.hostLocal ? " · hostLocal" : ""}${row.caps.sessionRead ? " · sessionRead" : ""}`);
		if (pagination.has_more) lines.push(`下一页：args={view:"ops", offset:${pagination.next_offset}, limit:${pagination.limit}}`);
		payload = {
			ok: true,
			op: "catalog",
			view: "ops",
			text: lines.join("\n"),
			ops: rows,
			total_families: OP_FAMILY_COUNT,
			total_ops: OP_COUNT,
			matched_families: matchedFamilies.length,
			matched_ops: flat.length,
			ops_count: flat.length,
			limit: pagination.limit,
			offset: pagination.offset,
			pagination,
			provenance: OP_SOURCE,
		};
	} else {
		const scopedEntries = optionsValue.family ? (matchedFamilies[0]?.entries ?? []) : null;
		const pagination = scopedEntries ? paginationFor(scopedEntries.length, optionsValue.offset, optionsValue.limit, optionsValue.page) : paginationFor(matchedFamilies.length, optionsValue.offset, optionsValue.limit, optionsValue.page);
		const pageFamilies = scopedEntries
			? (matchedFamilies.length ? [{ family: matchedFamilies[0].family, entries: scopedEntries.slice(pagination.offset, pagination.offset + pagination.count) }] : [])
			: matchedFamilies.slice(pagination.offset, pagination.offset + pagination.count);
		const pageOps = pageFamilies.reduce((sum, item) => sum + item.entries.length, 0);
		if (!hasFilters && !hasPagination) {
			payload = {
				ok: true,
				op: "catalog",
				text: familyIndexText(pageFamilies, optionsValue),
				families: pageFamilies.map((item) => item.family.family),
				ops_count: pageOps,
				total_families: OP_FAMILY_COUNT,
				total_ops: OP_COUNT,
				provenance: OP_SOURCE,
			};
		} else {
			payload = {
				ok: true,
				op: "catalog",
				view: "families",
				text: familyIndexText(pageFamilies, optionsValue),
				families: pageFamilies.map((item) => item.family.family),
				ops_count: pageOps,
				total_families: OP_FAMILY_COUNT,
				total_ops: OP_COUNT,
				matched_families: matchedFamilies.length,
				matched_ops: matchedOps,
				pagination,
				limit: pagination.limit,
				offset: pagination.offset,
				filters: {
					family: optionsValue.family,
					op: optionsValue.op,
					query: optionsValue.query,
					capabilities: optionsValue.capabilities,
					write_scope: optionsValue.writeScope,
					requires_session: optionsValue.requiresSession,
				},
				provenance: OP_SOURCE,
			};
		}
		if (optionsValue.full) payload.detail = pageFamilies.map((item) => detailFor(item.family, item.entries));
	}
	if (optionsValue.full) payload.tools = OP_TOOL_MAP;
	return payload;
}

export function catalogHelpText() {
	return [
		"blender_op catalog 入口：action=plan op=catalog args={...}",
		"  无参数：36 families / 239 op 的索引",
		"  family:\"fix\"：单族详情（target、when/not、ops、骨架、要点）",
		"  full:true：附带结构化 detail、caps、tools",
		"  filter:\"mesh\" 或 query:\"mesh\"：按 family/op 名搜索",
		"  op:\"repair\"：算子名片段过滤，返回 view=ops",
		"  capability:\"readOnly\"|\"write\"|\"hostLocal\"|\"sessionRead\"|\"sessionFree\"|\"requiresSession\"",
		"  write_scope:\"exclusive\"|\"none\"；requires_session:true|false",
		"  view:\"families\"（默认）|\"ops\"；返回 ops[] / families[] 与 matched_*",
		"  分页：limit 1..500 + offset >=0，或 page >=1 + page_size（默认 24）",
		"  返回 pagination {offset,limit,total,count,page,page_size,pages,has_more,next_offset}",
		"  tool:\"blender_run\"：查某工具的输入 schema 摘要",
		"  full:true 的 detail[].caps 每项列出 readOnly/declaredReadOnly/hostLocal/sessionRead/sessionFree/write 与 write_scope",
	].join("\n");
}

export function catalogHelpPayload() {
	return { ok: true, op: "catalog_help", text: catalogHelpText(), provenance: OP_SOURCE };
}

export function helpAllText() {
	return [
		`Blender plan catalog · ${OP_FAMILY_COUNT} families / ${OP_COUNT} ops · reference ${OP_SOURCE.version} @ ${OP_SOURCE.revision.slice(0, 12)}`,
		"",
		...OP_FAMILIES.map((family) => renderFamilyText(family)),
		"",
		"不确定参数时先看对应 family_help；写操作前确认 session 归属与 write_scope；GUI-first，重活交 blender_run。",
	].join("\n\n");
}
