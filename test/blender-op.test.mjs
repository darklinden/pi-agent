import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBlenderGateway } from "../assets/blender/gateway.mjs";
import {
	catalogHelpText,
	catalogPayload,
	getFamily,
	getOp,
	helpAllText,
	OP_ACTIONS,
	OP_COUNT,
	OP_ENTRIES,
	OP_FAMILIES,
	OP_FAMILY_COUNT,
	OP_FAMILY_NAMES,
	OP_INPUT_KEYS,
	OP_POLICY,
	OP_SOURCE,
	OP_SUBACTIONS,
	OP_TOOL_PARAMETERS,
	OP_TOOL_SCHEMA,
	OP_UNIQUE_NAMES,
	planEditDistance,
	planGateMode,
	planOpSuggestion,
} from "../assets/blender/op-catalog.mjs";
import {
	actionOpError,
	buildPresetArgs,
	formatLoopResponse,
	formatOptResponse,
	formatPlanResponse,
	formatPresetResponse,
	opFailure,
	opHelpText,
	parseArgsObject,
	planEnvelope,
	planImagePaths,
	planRequestBody,
	shouldAttachImages,
} from "../assets/blender/op-response.mjs";
import { createBlenderOpTool, OP_TOOL_NAME } from "../assets/blender/op-tool.mjs";
import { MAX_INLINE_IMAGE_BYTES } from "../assets/blender/python-kernel.mjs";
import { buildShapeSearchPlan, parseShapeSearchPayload, runShapeSearch, SHAPE_SEARCH_SKELETON } from "../assets/blender/op-shape-search.mjs";
import { montageKwargs } from "../assets/blender/op-gateway.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const referenceRoot = join(projectRoot, "third-party/dsh-blender-plugin");
const assetRoot = join(projectRoot, "assets/blender");
const fixturesRoots = new Set();
const running = new Set();
const liveAddons = new Set();
const MAIN = { hostId: "host-op", sessionId: "session-main", agentId: "main", role: "main" };
const OTHER = { hostId: "host-op", sessionId: "session-other", agentId: "main", role: "main" };
const SUB = { hostId: "host-op", sessionId: "session-sub", agentId: "child-agent", role: "subagent" };

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-op-${label}-`));
	fixturesRoots.add(root);
	const repository = join(root, "repository");
	const agentDir = join(root, "pi-home/pi-blender");
	const operatorHome = join(root, "operator-home");
	mkdirSync(repository, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	return { root, repository, agentDir, operatorHome };
}

after(async () => {
	for (const addon of [...liveAddons]) {
		try {
			addon.close();
		} catch {}
	}
	for (const gateway of [...running]) await gateway.stop();
	const failures = [];
	for (const root of fixturesRoots) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

test("authoritative contract snapshots exactly match reference bytes and manifest digests", () => {
	const manifest = JSON.parse(readFileSync(join(assetRoot, "manifest.json"), "utf8"));
	const component = manifest.components.find((item) => item.id === "op-contracts");
	assert.ok(component);
	assert.equal(component.license, "BSD-3-Clause");
	assert.equal(component.source, "contracts/source");
	assert.equal(component.path, "assets/blender/contracts");
	assert.deepEqual(component.files.map((file) => file.path), ["catalog.json", "tools.json", "op-policy.json", "dispatch.json"]);
	for (const file of component.files) {
		const actual = readFileSync(join(projectRoot, component.path, file.path));
		const reference = readFileSync(join(referenceRoot, "contracts/source", file.path));
		assert.deepEqual(actual, reference, `${file.path} must remain an unchanged snapshot`);
		assert.equal(file.sha256, sha256(actual));
		assert.equal(file.bytes, actual.length);
		assert.deepEqual(OP_SOURCE.contracts[file.path], { sha256: file.sha256, bytes: file.bytes });
	}
	const catalog = JSON.parse(readFileSync(join(referenceRoot, "contracts/source/catalog.json"), "utf8"));
	assert.equal(OP_FAMILY_COUNT, 36);
	assert.equal(OP_COUNT, 239);
	assert.equal(OP_UNIQUE_NAMES.length, 238);
	assert.equal(OP_FAMILIES.length, catalog.families.length);
	assert.equal(OP_ENTRIES.length, catalog.families.reduce((sum, family) => sum + family.opOrder.length, 0));
	const expectedNames = catalog.families.flatMap((family) => family.opOrder.map((op) => (family.prefix || "") + op));
	assert.deepEqual(OP_ENTRIES.map((entry) => entry.fullName), expectedNames);
	assert.deepEqual(OP_ENTRIES.filter((entry) => entry.fullName === "help").map((entry) => entry.family), ["contract", "montage"]);
});

test("reference schema, policy sets, caps and per-family routes cover every entry", () => {
	const tools = JSON.parse(readFileSync(join(referenceRoot, "contracts/source/tools.json"), "utf8"));
	const referenceTool = tools.tools.find((tool) => tool.name === "blender_op");
	assert.ok(referenceTool);
	assert.equal(OP_TOOL_NAME, referenceTool.name);
	assert.deepEqual(OP_ACTIONS, referenceTool.actions);
	assert.deepEqual(OP_SUBACTIONS, referenceTool.opSubactions);
	assert.deepEqual(OP_TOOL_SCHEMA.parameters, referenceTool.parameters);
	assert.deepEqual(OP_TOOL_SCHEMA.output, referenceTool.output);
	assert.deepEqual(OP_TOOL_SCHEMA.attachmentRef, tools.attachmentRef);
	assert.deepEqual(OP_TOOL_SCHEMA.failure, tools.failure);
	assert.deepEqual(OP_INPUT_KEYS, Object.keys(referenceTool.parameters));
	assert.equal(OP_INPUT_KEYS.length, 25);
	assert.equal(OP_TOOL_PARAMETERS.type, "object");
	assert.equal(OP_TOOL_PARAMETERS.additionalProperties, false);
	assert.deepEqual(Object.keys(OP_TOOL_PARAMETERS.properties), OP_INPUT_KEYS);
	assert.deepEqual(OP_TOOL_PARAMETERS.properties.action.enum, OP_ACTIONS);
	for (const key of ["args", "spec", "data"]) assert.deepEqual(Object.keys(OP_TOOL_PARAMETERS.properties[key]), ["oneOf", "description"]);
	for (const [key, raw] of Object.entries(referenceTool.parameters)) {
		if (raw.type === "json") continue;
		assert.equal(OP_TOOL_PARAMETERS.properties[key].type, raw.type, key);
	}
	const policy = JSON.parse(readFileSync(join(referenceRoot, "contracts/source/op-policy.json"), "utf8"));
	assert.deepEqual([...policy.readOnlyOps].sort(), [...OP_POLICY.readOnlyOps, "montage"].sort());
	assert.equal(policy.readOnlyOps.includes("montage"), true);
	assert.equal(OP_POLICY.readOnlyOps.includes("montage"), false);
	assert.deepEqual(OP_POLICY.hostLocalOps, policy.hostLocalOps);
	assert.deepEqual(OP_POLICY.sessionReadOps, policy.sessionReadOps);
	assert.deepEqual(OP_POLICY.sessionFreeOps, policy.sessionFreeOps);
	assert.equal(OP_POLICY.readOnlyOps.length, 97);
	assert.equal(OP_POLICY.hostLocalOps.length, 8);
	assert.deepEqual(OP_POLICY.sessionReadOps, ["animation_report", "animation_help"]);
	assert.equal(OP_POLICY.sessionFreeOps.length, 15);
	const dispatch = JSON.parse(readFileSync(join(referenceRoot, "contracts/source/dispatch.json"), "utf8"));
	assert.equal(dispatch.routes.length, 42);
	const kinds = new Set();
	for (const entry of OP_ENTRIES) {
		const family = OP_FAMILIES[entry.familyIndex];
		assert.equal(OP_NAMES_LOOKUP(entry), entry);
		assert.equal(entry.requiresSession, family.requiresSession);
		assert.equal(entry.writeScope, family.writeScope);
		assert.equal(entry.caps.readOnly, OP_POLICY.readOnlyOps.includes(entry.fullName) || policy.hostLocalOps.includes(entry.fullName) || policy.sessionFreeOps.includes(entry.fullName));
		assert.equal(entry.caps.hostLocal, policy.hostLocalOps.includes(entry.fullName));
		assert.equal(entry.caps.sessionRead, policy.sessionReadOps.includes(entry.fullName));
		assert.equal(entry.caps.sessionFree, policy.sessionFreeOps.includes(entry.fullName));
		assert.equal(entry.caps.write, entry.fullName === "montage" || (!entry.caps.readOnly && !entry.caps.sessionRead));
		assert.ok(entry.route.kind);
		assert.equal(typeof entry.route.kind, "string");
		kinds.add(entry.route.kind);
		if (entry.route.kind === "dispatch") {
			const matched = dispatch.routes.find((route) => route.match === "exact" ? route.op === entry.fullName : entry.fullName.startsWith(route.prefix));
			assert.ok(entry.route.address);
			assert.equal(entry.route.id, matched.id);
			assert.equal(entry.route.kind, matched.kind);
			assert.equal(entry.route.address, matched.addr);
			assert.ok(entry.route.timeoutMs > 0);
			assert.equal(typeof entry.route.subOp, "string");
			assert.ok(entry.route.subOp.length > 0);
			const rest = entry.fullName.slice(matched.strip);
			assert.equal(entry.route.subOp, matched.sub === undefined || matched.sub === null ? matched.subAliases?.[rest] ?? rest : matched.sub);
		}
	}
	assert.equal(getOp("qc_compare").route.id, "qc");
	assert.equal(getOp("qc_compare").route.address, "render.qc");
	assert.equal(getOp("qc_compare").route.subOp, "compare");
	assert.equal(getFamily("montage").ops[1].route.id, "ext-contract");
	assert.equal(getFamily("montage").ops[1].route.address, "workflow.contract");
	assert.equal(getOp("montage").route.kind, "montage");
	assert.equal(getOp("montage_help"), null);
	assert.equal(getOp("ext_mesh_check").caps.readOnly, true);
	assert.equal(getOp("ext_mesh_check").caps.write, false);
	assert.equal(getOp("ext_mesh_check").caps.sessionFree, true);
	assert.deepEqual([...kinds].sort(), ["deliver", "dispatch", "host-local", "host-orchestration", "montage", "motion", "qc-render", "render", "view"]);
	const fixRepair = getOp("fix_repair");
	assert.equal(fixRepair.route.kind, "dispatch");
	assert.equal(fixRepair.route.address, "geometry.mesh_fix");
	assert.equal(fixRepair.route.strip, 4);
	assert.equal(fixRepair.route.subOp, "repair");
	assert.equal(fixRepair.route.timeoutMs, 600000);
	assert.equal(fixRepair.route.id.length > 0, true);
	assert.equal(getFamily("fix").ops.length, 4);
	assert.equal(getOp("fit"), null);
	assert.equal(getOp("help").family, "contract");
	assert.equal(getOp("help", "montage").family, "montage");
});

function OP_NAMES_LOOKUP(entry) {
	return entry.family === "montage" && entry.fullName === "help" ? getOp("help", "montage") : getOp(entry.fullName);
}

test("coverage manifest assigns all 239 entries and only fixture-backed entries are delivered", () => {
	const coverage = JSON.parse(readFileSync(join(assetRoot, "op-coverage.json"), "utf8"));
	const fixtures = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	assert.equal(coverage.schema_version, 1);
	assert.deepEqual(coverage.source, OP_SOURCE);
	assert.equal(coverage.counts.families, 36);
	assert.equal(coverage.counts.ops, 239);
	assert.equal(coverage.counts.unique_op_names, 238);
	assert.equal(coverage.ops.length, OP_COUNT);
	assert.equal(coverage.families.length, 36);
	assert.deepEqual(coverage.families.map((family) => family.family), OP_FAMILY_NAMES);
	assert.equal(coverage.counts.delivered + coverage.counts.pending, coverage.counts.ops);
	const keys = new Set();
	const delivered = [];
	for (let index = 0; index < OP_ENTRIES.length; index += 1) {
		const entry = OP_ENTRIES[index];
		const row = coverage.ops[index];
		assert.equal(`${row.family}:${row.op}`, `${entry.family}:${entry.shortName}`);
		assert.equal(row.full_name, entry.fullName);
		const key = `${row.family}/${row.op}`;
		assert.equal(keys.has(key), false);
		keys.add(key);
		assert.ok([14, 15, 16, 27, 28, 29, 30, 31, 32, 33, 34, 35].includes(row.owner_ticket));
		assert.deepEqual(row.caps, entry.caps);
		assert.equal(row.write_scope, entry.writeScope);
		assert.equal(row.requires_session, entry.requiresSession);
		assert.equal(row.route.kind, entry.route.kind);
		if (entry.route.kind === "dispatch") {
			assert.equal(row.route.address, entry.route.address);
			assert.equal(row.route.sub_op, entry.route.subOp);
			assert.equal(row.route.timeout_ms, entry.route.timeoutMs);
		}
		if (row.status === "delivered") {
			assert.ok([14, 15, 16, 27, 28].includes(row.owner_ticket));
			assert.equal(typeof row.fixture, "string");
			const behavior = fixtures.fixtures[row.fixture];
			assert.ok(behavior, `${row.full_name} requires a behavioral fixture`);
			assert.equal(behavior.op, row.full_name);
			assert.equal(behavior.family, row.family);
			assert.equal(typeof behavior.action, "string");
			if ([15, 16].includes(row.owner_ticket)) assert.equal(behavior.route.kind, entry.route.kind);
			if (entry.route.kind === "dispatch") {
				assert.equal(behavior.route.address, entry.route.address);
				assert.equal(behavior.route.sub_op, entry.route.subOp);
				assert.equal(behavior.route.timeout_ms, entry.route.timeoutMs);
			} else if (entry.route.kind === "host-orchestration") {
				assert.equal(row.full_name, "shape_search");
				assert.equal(entry.route.handler, "shape_search");
				assert.equal(behavior.route.handler, entry.route.handler);
			} else {
				assert.deepEqual(behavior.route, row.route);
			}
			assert.equal(typeof behavior.response, "object");
			assert.equal(behavior.expect.verdict === null || typeof behavior.expect.verdict === "string", true);
			assert.equal(behavior.expect.outer_ok, true);
			assert.equal(behavior.expect.isError, behavior.response.ok === false);
			assert.equal(typeof row.delivered_evidence, "string");
			if (row.owner_ticket === 15 && !/(_help|_selftest)$/.test(row.full_name)) assert.ok(Object.keys(behavior.args).length > 0, row.full_name);
			delivered.push(row);
		} else {
			assert.equal(row.status, "pending");
			assert.equal(row.fixture, null);
			assert.equal(row.delivered_evidence, null);
			assert.ok([16, 27, 28, 29, 30, 31, 32, 33, 34, 35].includes(row.owner_ticket) || ["surface_blend", "surface_offset", "surface_fit"].includes(row.full_name), row.full_name);
		}
	}
	assert.equal(coverage.counts.delivered, delivered.length);
	assert.equal(delivered.length, 208);
	assert.deepEqual(delivered.filter((row) => row.owner_ticket === 14).map((row) => row.full_name).sort(), ["fix_decimate", "fix_help", "fix_repair", "fix_selftest"]);
	assert.equal(delivered.filter((row) => row.owner_ticket === 15).length, 94);
	const unimplemented = coverage.ops.filter((row) => ["surface_blend", "surface_offset", "surface_fit"].includes(row.full_name));
	assert.deepEqual(unimplemented.map((row) => [row.family, row.owner_ticket, row.status, row.fixture, row.delivered_evidence]), [
		["surface", 15, "pending", null, null],
		["surface", 15, "pending", null, null],
		["surface", 15, "pending", null, null],
	]);
	assert.equal(coverage.ops.filter((row) => row.owner_ticket === 15 && !unimplemented.includes(row)).every((row) => row.status === "delivered" && row.fixture && row.delivered_evidence), true);
	assert.equal(delivered.filter((row) => row.owner_ticket === 16).length, 95);
	assert.equal(coverage.ops.filter((row) => row.owner_ticket === 16).every((row) => row.status === "delivered" && row.fixture && row.delivered_evidence === "observed-headless"), true);
	assert.equal(delivered.filter((row) => row.owner_ticket === 27).length, 8);
	assert.equal(delivered.filter((row) => row.owner_ticket === 27).every((row) => row.status === "delivered" && row.fixture === `t27-vision-${row.op}` && row.delivered_evidence === "observed-host-local-vision"), true);
	assert.equal(coverage.tickets[27].status, "delivered");
	assert.equal(delivered.filter((row) => row.owner_ticket === 28).length, 7);
	assert.equal(delivered.filter((row) => row.owner_ticket === 28).every((row) => row.status === "delivered" && row.fixture === `t28-${row.family.replaceAll("_", "-")}-${row.op.replaceAll("_", "-")}` && row.delivered_evidence === (row.family === "ext" ? "observed-host-local-ext-runtime" : "observed-live-gui-render-guard")), true);
	assert.equal(coverage.tickets[28].status, "delivered");
	const splitOwners = { 29: 4, 30: 10, 31: 8, 32: 2, 33: 2, 34: 1, 35: 1 };
	for (const [owner, count] of Object.entries(splitOwners)) {
		const rows = coverage.ops.filter((row) => row.owner_ticket === Number(owner));
		assert.equal(rows.length, count, owner);
		assert.equal(rows.every((row) => row.status === "pending" && row.fixture === null && row.delivered_evidence === null), true);
		assert.equal(coverage.tickets[owner].status, "pending");
	}
	assert.equal(coverage.ops.filter((row) => row.owner_ticket === 32).every((row) => ["evidence", "ledger"].includes(row.full_name)), true);
	assert.equal(coverage.ops.filter((row) => row.owner_ticket === 33).every((row) => ["blockout_turntable", "gate_deliver"].includes(row.full_name)), true);
	assert.deepEqual(coverage.ops.filter((row) => row.owner_ticket === 34).map((row) => row.full_name), ["help"]);
	assert.deepEqual(coverage.ops.filter((row) => row.owner_ticket === 35).map((row) => row.full_name), ["asm_repair"]);
	assert.equal(coverage.counts.pending, 31);
	assert.equal(Object.keys(fixtures.fixtures).length, delivered.length);
	const ownerCounts = { 14: 0, 15: 0, 16: 0, 27: 0, 28: 0, 29: 0, 30: 0, 31: 0, 32: 0, 33: 0, 34: 0, 35: 0 };
	for (const row of coverage.ops) ownerCounts[row.owner_ticket] += 1;
	assert.deepEqual(coverage.counts.by_owner_ticket, ownerCounts);
	assert.ok(ownerCounts[15] > 0 && ownerCounts[16] > 0);
	for (const ticket of [14, 15, 16, 27, 28, 29, 30, 31, 32, 33, 34, 35]) assert.ok(coverage.tickets[ticket].title.length > 0);
	assert.equal(coverage.tickets[14].status, "delivered");
	assert.equal(coverage.tickets[15].status, "incomplete");
	assert.equal(coverage.tickets[16].status, "delivered");
	assert.equal(coverage.families.find((family) => family.family === "qc").owner_tickets.join(","), "16,31");
	assert.equal(coverage.families.find((family) => family.family === "vision").owner_tickets.join(","), "27");
});

test("plan gate mode follows read-only, session-read, session-free and host-local policies", () => {
	assert.deepEqual(planGateMode("catalog", false), { readOnly: true, sessionRead: false, needsSession: false });
	assert.deepEqual(planGateMode("catalog", true), { readOnly: true, sessionRead: false, needsSession: false });
	assert.deepEqual(planGateMode("fix_repair", false), { readOnly: false, sessionRead: false, needsSession: true });
	assert.deepEqual(planGateMode("fix_repair", true), { readOnly: true, sessionRead: false, needsSession: false });
	assert.deepEqual(planGateMode("audit_mesh", false), { readOnly: true, sessionRead: false, needsSession: true });
	assert.deepEqual(planGateMode("audit_mesh", true), { readOnly: true, sessionRead: false, needsSession: false });
	assert.deepEqual(planGateMode("animation_report", false), { readOnly: false, sessionRead: true, needsSession: true });
	assert.deepEqual(planGateMode("animation_report", true), { readOnly: false, sessionRead: true, needsSession: true });
	assert.deepEqual(planGateMode("vision_status", false), { readOnly: true, sessionRead: false, needsSession: false });
	assert.deepEqual(planGateMode("gltf_validate", true), { readOnly: true, sessionRead: false, needsSession: false });
	assert.deepEqual(planGateMode("help", false), { readOnly: true, sessionRead: false, needsSession: true });
});

test("catalog discovery filters, paginates and reports structured validation errors", () => {
	const payload = catalogPayload();
	assert.equal(payload.ok, true);
	assert.equal(payload.op, "catalog");
	assert.equal(payload.families.length, 36);
	assert.equal(payload.ops_count, 239);
	assert.equal(payload.total_ops, 239);
	assert.equal(payload.pagination, undefined);
	assert.match(payload.text, /36 个 family \/ 239 个 op/);
	assert.deepEqual(payload.provenance, OP_SOURCE);
	const fix = catalogPayload({ family: "fix" });
	assert.equal(fix.family, "fix");
	assert.equal(fix.detail, undefined);
	assert.match(fix.text, /target: G（需要 GUI 会话） · write_scope: exclusive/);
	assert.match(fix.text, /ops: repair \/ decimate \/ selftest \/ help/);
	const fixPage = catalogPayload({ family: "fix", full: true, limit: 2, offset: 2 });
	assert.equal(fixPage.ok, true);
	assert.deepEqual(fixPage.families, ["fix"]);
	assert.equal(fixPage.ops_count, 2);
	assert.deepEqual(fixPage.detail[0].op_names, ["fix_selftest", "fix_help"]);
	assert.equal(fixPage.detail[0].caps[0].readOnly, false);
	assert.equal(fixPage.detail[0].caps[0].write, true);
	assert.equal(fixPage.pagination.total, 4);
	assert.equal(fixPage.pagination.count, 2);
	assert.equal(fixPage.pagination.has_more, false);
	assert.equal(fixPage.pagination.next_offset, null);
	const hostLocal = catalogPayload({ capability: "hostLocal" });
	assert.deepEqual(hostLocal.families, ["vision"]);
	assert.equal(hostLocal.ops_count, 8);
	assert.equal(hostLocal.matched_families, 1);
	assert.equal(hostLocal.matched_ops, 8);
	assert.deepEqual(hostLocal.filters.capabilities, ["hostLocal"]);
	const readOnly = catalogPayload({ capability: "readOnly" });
	const expectedReadOnly = OP_ENTRIES.filter((entry) => entry.caps.readOnly).length;
	assert.equal(readOnly.matched_ops, expectedReadOnly);
	assert.equal(readOnly.ops_count, expectedReadOnly);
	const sessionRead = catalogPayload({ capability: "session_read", full: true });
	assert.deepEqual(sessionRead.families, ["animation"]);
	assert.deepEqual(sessionRead.detail[0].caps.map((row) => [row.op, row.sessionRead]), [["animation_report", true], ["animation_help", true]]);
	const writeScope = catalogPayload({ capability: "write", write_scope: "exclusive", requires_session: true });
	assert.equal(writeScope.matched_ops, OP_ENTRIES.filter((entry) => entry.caps.write && entry.writeScope === "exclusive" && entry.requiresSession).length);
	assert.ok(writeScope.matched_ops > 100);
	const page = catalogPayload({ view: "ops", capability: "readOnly", limit: 5, offset: 5 });
	assert.equal(page.ops.length, 5);
	assert.equal(page.matched_ops, expectedReadOnly);
	assert.equal(page.pagination.offset, 5);
	assert.equal(page.pagination.count, 5);
	assert.equal(page.pagination.has_more, true);
	assert.equal(page.pagination.next_offset, 10);
	assert.equal(page.pagination.pages, Math.ceil(expectedReadOnly / 5));
	assert.ok(page.ops.every((row) => row.caps.readOnly === true));
	const secondPage = catalogPayload({ view: "families", page: 2, page_size: 10 });
	assert.equal(secondPage.families.length, 10);
	assert.equal(secondPage.pagination.page, 2);
	assert.equal(secondPage.pagination.page_size, 10);
	assert.equal(secondPage.pagination.pages, 4);
	assert.equal(secondPage.pagination.has_more, true);
	assert.equal(secondPage.pagination.next_offset, 20);
	assert.equal(catalogPayload({ view: "families", limit: 200 }).pagination.has_more, false);
	const searched = catalogPayload({ query: "normals", view: "ops", limit: 200 });
	assert.ok(searched.ops.length > 0);
	assert.ok(searched.ops.some((row) => row.full_name === "fix_repair"));
	const familySearch = catalogPayload({ query: "fix_repair" });
	assert.deepEqual(familySearch.families, ["fix"]);
	const opFilter = catalogPayload({ op: "repair" });
	assert.equal(opFilter.view, "ops");
	assert.ok(opFilter.ops.some((row) => row.full_name === "fix_repair"));
	assert.ok(opFilter.ops.some((row) => row.full_name === "asm_repair"));
	const filteredString = catalogPayload({ filter: "audit", capability: "readOnly" });
	assert.ok(filteredString.families.length >= 1);
	assert.ok(filteredString.families.includes("audit"));
	const tool = catalogPayload({ tool: "blender_run" });
	assert.equal(tool.tool, "blender_run");
	assert.equal(tool.schema.name, "blender_run");
	assert.match(tool.text, /jobId/);
	assert.equal(catalogPayload({ full: true }).tools.length, 6);
	assert.match(catalogHelpText(), /pagination/);
	assert.match(helpAllText(), /239 ops/);
	assert.notEqual(planOpSuggestion("fix_repir"), null);
	assert.equal(planOpSuggestion("fix_repir").op, "fix_repair");
	assert.equal(planEditDistance("fix_repir", "fix_repair"), 1);
	assert.equal(planOpSuggestion("zzzzzzzzzzzzzzzzzz"), null);
	const unknown = catalogPayload({ family: "nope" });
	assert.equal(unknown.ok, false);
	assert.equal(unknown.code, "invalid_params");
	assert.equal(unknown.error, "unknown family: nope");
	assert.equal(unknown.families.length, 36);
	for (const [args, expected] of [
		[{ limit: 0 }, /limit/],
		[{ limit: 501 }, /limit/],
		[{ limit: 2.5 }, /limit/],
		[{ offset: -1 }, /offset/],
		[{ page: 0 }, /page/],
		[{ page: 2, offset: 0 }, /cannot be combined/],
		[{ capability: "teleport" }, /unknown capability/],
		[{ capability: 4 }, /unknown capability/],
		[{ view: "everything" }, /view/],
		[{ query: 1 }, /query/],
		[{ op: {} }, /op filter/],
		[{ requires_session: "yes" }, /requires_session/],
		[{ read_only: "yes" }, /read_only/],
		[{ write_scope: "world" }, /write_scope/],
		[{ filter: [] }, /filter/],
		[{ tool: "blender_teleport" }, /没有这个工具/],
	]) {
		const result = catalogPayload(args);
		assert.equal(result.ok, false, JSON.stringify(args));
		assert.equal(result.code, "invalid_params");
		assert.match(result.error, expected);
	}
	assert.equal(catalogPayload([]).ok, false);
});

test("pure response helpers normalize args, presets, envelopes, images and text formats", () => {
	assert.deepEqual(parseArgsObject(undefined), { ok: true, value: {} });
	assert.deepEqual(parseArgsObject("  "), { ok: true, value: {} });
	assert.deepEqual(parseArgsObject("{\"a\":1}"), { ok: true, value: { a: 1 } });
	assert.deepEqual(parseArgsObject({ a: 1 }), { ok: true, value: { a: 1 } });
	assert.equal(parseArgsObject("{bad").ok, false);
	assert.equal(parseArgsObject("[1]").ok, false);
	assert.equal(parseArgsObject("\"text\"").ok, false);
	assert.equal(parseArgsObject(3).ok, false);
	assert.equal(parseArgsObject([]).ok, false);
	const preset = buildPresetArgs({ name: " runner ", kind: "material", note: "n", path: "/x", tags: "red, blue,", names: " A, B ", targets: "MAT:x, OBJ:y", data: "{\"Roughness\":0.4}", overwrite: false });
	assert.deepEqual(preset, { ok: true, args: { name: " runner ", kind: "material", note: "n", path: "/x", tags: ["red", "blue"], names: ["A", "B"], targets: ["MAT:x", "OBJ:y"], data: { Roughness: 0.4 }, overwrite: false } });
	const keep = buildPresetArgs({ name: "x", overwrite: true, ignored: "drop" });
	assert.deepEqual(keep, { ok: true, args: { name: "x" } });
	assert.equal("data" in keep.args, false);
	assert.equal(buildPresetArgs({ data: [1] }).ok, false);
	assert.equal(buildPresetArgs({ data: "null" }).ok, false);
	assert.equal(buildPresetArgs({ data: "{bad" }).ok, false);
	assert.match(actionOpError("plan", "loop"), /应改用 action=loop/);
	assert.equal(actionOpError("plan", "fix_repair"), null);
	assert.match(actionOpError("loop", "fix_repair"), /不属于 action=loop；它是 catalog op，应改用 action=plan/);
	assert.match(actionOpError("opt", "save"), /应改用 action=preset/);
	assert.match(actionOpError("preset", "analyze"), /应改用 action=opt/);
	assert.match(actionOpError("opt", "explode"), /未知 opt 子动作/);
	assert.equal(actionOpError("loop", "board"), null);
	assert.equal(actionOpError("preset", "import"), null);
	const routed = planRequestBody("fix_repair", { write_scope: "mesh.edit" }, { objects: ["P01"] }, { sessionId: "session-a", instanceId: "ignored" });
	assert.deepEqual(routed, { op: "fix_repair", args: { objects: ["P01"] }, write_scope: "mesh.edit", sessionId: "session-a", instanceId: "ignored" });
	assert.deepEqual(planRequestBody("fix_repair", {}, { dry_run: true }, {}), { op: "fix_repair", args: { dry_run: true } });
	assert.deepEqual(planRequestBody("catalog", { write_scope: "mesh.edit" }, {}, {}), { op: "catalog", args: {} });
	assert.equal(shouldAttachImages("qc_compare"), true);
	assert.equal(shouldAttachImages("qc_compare", false), false);
	assert.equal(shouldAttachImages("fix_repair"), false);
	assert.equal(shouldAttachImages("fix_repair", true), true);
	const paths = planImagePaths({ images: [{ path: "/a.png" }, { crop: "/b.png" }], overlay: "/c.png", sheet: { path: "/g.png" }, crops: ["/d.png", { crop: "/e.png" }], views: [{ out: "/f.png" }] });
	assert.deepEqual(paths, ["/a.png", "/b.png", "/c.png", "/g.png", "/d.png", "/e.png", "/f.png"]);
	const repair = { ok: true, note: "修复是破坏性的", counts: { before: 3, after: 0 }, ms: 45, top_defects: [{ code: "loose_vert", severity: "warn", object: "P01", measured: 3, fix_hint: "delete_loose" }], next: ["audit_mesh", { op: "snapshot", args: { name: "post" }, why: "keep a rollback point" }], images: ["/tmp/a.png"], detail: { path: "/out.json", bytes: 4096, id: "log-1" }, provenance: { ignored: true } };
	const envelope = planEnvelope("fix_repair", repair);
	assert.equal(envelope.contract, "receipt.v2");
	assert.equal(envelope.op, "fix_repair");
	assert.equal(envelope.verdict, "pass");
	assert.equal(envelope.summary, "修复是破坏性的");
	assert.deepEqual(envelope.top_defects, [{ id: "D1", code: "loose_vert", severity: "warn", object: "P01", measured: 3, fix_hint: "delete_loose" }]);
	assert.deepEqual(envelope.next, [{ op: "audit_mesh" }, { op: "snapshot", args: { name: "post" }, why: "keep a rollback point" }]);
	assert.deepEqual(planEnvelope("x", { top_defects: ["raw issue", { code: "c" }] }).top_defects, [{ id: "D1", code: "raw issue" }, { id: "D2", code: "c", severity: null, object: null, measured: null, fix_hint: null }]);
	assert.deepEqual(envelope.images, ["/tmp/a.png"]);
	assert.deepEqual(envelope.provenance, { ms: 45 });
	assert.equal(envelope.provenance.ignored, undefined);
	assert.deepEqual(envelope.counts, { before: 3, after: 0 });
	assert.deepEqual(envelope.detail, { path: "/out.json", bytes: 4096, id: "log-1" });
	assert.equal(planEnvelope("x", { ok: false, errors: ["one", "two"] }).verdict, "fail");
	assert.equal(planEnvelope("x", { ok: true, clean: false }).verdict, "degraded");
	assert.equal(planEnvelope("x", { ok: true, clean: true }).verdict, "pass");
	assert.equal(planEnvelope("x", { state: "busy" }).verdict, "busy");
	assert.deepEqual(planEnvelope("x", {}).top_defects, []);
	const large = planEnvelope("x", { ok: true, top_defects: [{ code: "a" }, { code: "b" }, { code: "c" }, { code: "d" }], next: ["a", "b", "c"], counts: { huge: "x".repeat(2100) }, detail: { path: "/x" } });
	assert.equal(large.top_defects.length, 3);
	assert.equal(large.next.length, 2);
	assert.equal(large.counts, undefined);
	assert.equal(large.detail, undefined);
	const stringPlan = formatPlanResponse("fix_repair", repair);
	assert.match(stringPlan.text, /^OP fix_repair ok · \d+ chars · verdict=pass · 修复是破坏性的/);
	assert.equal(stringPlan.text.includes("provenance"), true);
	const longPlan = formatPlanResponse("long_op", { ok: true, value: "y".repeat(13000) });
	assert.match(longPlan.text, /已截断，共 \d+ 字符/);
	assert.ok(longPlan.text.length < 12400);
	assert.equal(formatPresetResponse("list", { count: 2, presets: [{ name: "r", kind: "material", keys: 3 }, { name: "s", kind: "object", keys: 1 }], dir: "/presets" }), "PRESET list ok\n共 2 个：r(material,3键) · s(object,1键)\n目录：/presets");
	assert.equal(formatPresetResponse("apply", { preset: "r", targets: ["MAT:x"], report: { applied: [1, 2], skipped: [], errors: [] } }), "PRESET apply ok\n配方 r · 目标 [\"MAT:x\"] · 写入 2 项");
	assert.match(formatPresetResponse("apply", { preset: "r", targets: [], report: { applied: [], skipped: ["s"], errors: ["e"] } }), /跳过：\["s"\]\n错误：\["e"\]/);
	assert.equal(formatPresetResponse("save", { ok: true, name: "r" }), "PRESET save ok\n{\"ok\":true,\"name\":\"r\"}");
	assert.equal(formatLoopResponse("status", { ok: true }), "LOOP status {\"ok\":true}");
	assert.equal(formatLoopResponse("status", { ok: true }, "worker"), "LOOP status (session=worker) ok · {\"ok\":true}");
	assert.equal(formatOptResponse("analyze", { ok: true }), "OPT analyze {\"ok\":true}");
	assert.match(opFailure({ ok: false, code: "session_in_use", message: "owned", next_action: "release", did_you_mean: { op: "fix_repair", family: "fix" } }).text, /session_in_use: owned\nnext_action: release\ndid_you_mean: fix_repair \(family=fix\)/);
	assert.match(opHelpText(), /action=plan/);
});

function fakeGateway(overrides = {}) {
	const calls = [];
	const gateway = {
		calls,
		async planAction(caller, body) {
			calls.push({ method: "planAction", caller, body });
			if (overrides.planAction) return overrides.planAction(caller, body);
			if (body.op === "catalog") return { ok: true, op: "catalog", result: catalogPayload(body.args) };
			if (body.op === "catalog_help") return { ok: true, op: "catalog_help", result: { ok: true, op: "catalog_help", text: catalogHelpText() } };
			return { ok: true, op: body.op, result: { ok: true, op: body.op, ms: 5, note: "synthetic fixture receipt" } };
		},
		async loopAction(caller, body) {
			calls.push({ method: "loopAction", caller, body });
			return overrides.loopAction ? overrides.loopAction(caller, body) : { ok: true, op: body.op, result: { ok: true, fixture: "loop", op: body.op } };
		},
		async optAction(caller, body) {
			calls.push({ method: "optAction", caller, body });
			return overrides.optAction ? overrides.optAction(caller, body) : { ok: true, op: body.op, result: { ok: true, fixture: "opt", op: body.op } };
		},
		async presetAction(caller, body) {
			calls.push({ method: "presetAction", caller, body });
			return overrides.presetAction ? overrides.presetAction(caller, body) : { ok: true, op: body.op, result: { ok: true, fixture: "preset", op: body.op, presets: [{ name: "r", kind: "material", keys: 2 }], count: 1, dir: "/presets" } };
		},
	};
	const harness = { gateway, calls, ensured: 0, caller: MAIN };
	harness.ensureHost = async () => {
		harness.ensured += 1;
		if (overrides.ensureError) throw overrides.ensureError;
		return gateway;
	};
	harness.tool = createBlenderOpTool({ ensureHost: harness.ensureHost, callerFor: () => harness.caller });
	harness.run = (args, ctx = {}) => harness.tool.execute("call-1", args, undefined, undefined, ctx);
	return harness;
}

test("blender_op tool validates locally, supports help and forwards normalized plan bodies", async () => {
	const h = fakeGateway();
	const tool = h.tool;
	assert.equal(tool.name, "blender_op");
	assert.equal(tool.parameters, OP_TOOL_PARAMETERS);
	assert.ok(tool.description.includes("36 family / 239 op"));
	assert.ok(tool.promptGuidelines.length >= 4);
	const help = await h.run({ action: "help" });
	assert.equal(help.isError, false);
	assert.match(help.content[0].text, /action=preset/);
	assert.equal(h.ensured, 0);
	for (const [args, pattern] of [
		[{ action: "teleport" }, /未知 blender_op action/],
		[{ action: "plan", op: "loop" }, /应改用 action=loop/],
		[{ action: "loop", op: "fix_repair" }, /应改用 action=plan/],
		[{ action: "opt", op: "save" }, /应改用 action=preset/],
		[{ action: "preset", op: "analyze" }, /应改用 action=opt/],
		[{ action: "plan", args: "{bad" }, /args 不是合法 JSON/],
		[{ action: "opt", args: "[1]" }, /args 必须是 JSON 对象/],
		[{ action: "loop", target: "moon" }, /loop target/],
		[{ action: "loop", spec: "{bad" }, /spec/],
		[{ action: "loop", spec: [1] }, /spec 必须是 JSON 对象/],
		[{ action: "preset", data: "[1]" }, /data 必须是 JSON 对象/],
	]) {
		const result = await h.run(args);
		assert.equal(result.isError, true, JSON.stringify(args));
		assert.equal(result.details.ok, false);
		assert.match(result.content[0].text, pattern);
		assert.equal(h.ensured, 0);
	}
	assert.equal(h.calls.length, 0);
	h.caller = null;
	const anonymous = await h.run({ op: "catalog" });
	assert.equal(anonymous.isError, true);
	assert.equal(anonymous.details.code, "caller_identity_required");
	h.caller = MAIN;
	const catalog = await h.run({ op: "catalog", args: "{\"family\":\"fix\",\"full\":true}" });
	assert.equal(catalog.isError, false);
	assert.equal(catalog.details.ok, true);
	assert.equal(catalog.details.action, "plan");
	assert.equal(catalog.details.envelope.contract, "receipt.v2");
	assert.equal(catalog.details.result.family, "fix");
	assert.equal(h.calls.at(-1).body.op, "catalog");
	assert.equal(h.calls.at(-1).body.write_scope, undefined);
	assert.equal(h.calls.at(-1).body.sessionId, undefined);
	assert.match(catalog.content[0].text, /^OP catalog ok · \d+ chars · verdict=pass/);
	const plainCatalog = await h.run({ op: "catalog" });
	assert.equal(plainCatalog.details.result.ops_count, 239);
	const defaultStatus = await h.run({});
	assert.equal(h.calls.at(-1).body.op, "status");
	assert.deepEqual(h.calls.at(-1).body.args, {});
	assert.equal(h.calls.at(-1).body.write_scope, undefined);
	assert.equal(defaultStatus.isError, false);
	await h.run({ op: "fix_repair", args: { objects: ["P01"], ratio: 0.5 }, write_scope: "mesh.edit", session_id: "session-a" });
	assert.deepEqual(h.calls.at(-1).body, { op: "fix_repair", args: { objects: ["P01"], ratio: 0.5 }, write_scope: "mesh.edit", sessionId: "session-a" });
	await h.run({ op: "fix_repair", args: "{\"dry_run\":true}", write_scope: "mesh.edit" });
	assert.deepEqual(h.calls.at(-1).body, { op: "fix_repair", args: { dry_run: true } });
	await h.run({ op: "report", args: {}, path: "/out/report.json" });
	assert.equal(h.calls.at(-1).body.args.path, "/out/report.json");
	const helpPayload = await h.run({ op: "catalog_help", args: "{}" });
	assert.equal(helpPayload.details.result.ok, true);
});

test("blender_op fake Gateway covers loop, opt, preset and attachment behavior", async () => {
	const h = fakeGateway();
	const loop = await h.run({ action: "loop" });
	assert.equal(loop.isError, false);
	assert.equal(loop.details.action, "loop");
	assert.deepEqual(h.calls.at(-1).body, { op: "status", target: "gui", write_scope: "exclusive", spec: {}, history: 8, board: 0, limit: 10, groups: true, path: undefined, top: 1, include_variants: false, note: "", iterations: 5000 });
	assert.equal(loop.content[0].text, "LOOP status {\"ok\":true,\"fixture\":\"loop\",\"op\":\"status\"}");
	const loopStart = await h.run({ action: "loop", op: "start", target: "gui", spec: "{\"iterations\":12}", session: "worker-a", history: 3, board: 2, limit: 4, groups: false, top: 2, include_variants: true, note: "n", iterations: 9, session_id: "session-a" });
	assert.equal(loopStart.isError, false);
	const loopBody = h.calls.at(-1).body;
	assert.equal(loopBody.op, "start");
	assert.equal(loopBody.target, "gui");
	assert.deepEqual(loopBody.spec, { iterations: 12 });
	assert.equal("session" in loopBody, false);
	assert.equal(loopBody.sessionId, "session-a");
	assert.equal(loopBody.include_variants, true);
	assert.equal(loopBody.groups, false);
	assert.equal(loopBody.iterations, 9);
	assert.equal(loopBody.write_scope, "exclusive");
	const loopSession = await h.run({ action: "loop", op: "status", target: "session", session: "worker-b" });
	assert.equal(loopSession.isError, false);
	assert.equal(h.calls.at(-1).body.target, "session");
	const defaultOpt = await h.run({ action: "opt", args: "{\"objects\":[\"P01\"]}", session_id: "session-a" });
	assert.equal(defaultOpt.isError, false);
	assert.equal(defaultOpt.details.action, "opt");
	assert.deepEqual(h.calls.at(-1).body, { op: "analyze", args: { objects: ["P01"] }, write_scope: "exclusive", sessionId: "session-a" });
	assert.equal(defaultOpt.content[0].text, "OPT analyze {\"ok\":true,\"fixture\":\"opt\",\"op\":\"analyze\"}");
	const optJoin = await h.run({ action: "opt", op: "join", args: "{}", write_scope: "mesh.edit" });
	assert.equal(optJoin.isError, false);
	assert.equal(h.calls.at(-1).body.write_scope, "mesh.edit");
	const optHelp = await h.run({ action: "opt", op: "help" });
	assert.equal(optHelp.isError, false);
	assert.match(optHelp.content[0].text, /^OPT help：analyze/);
	const defaultPreset = await h.run({ action: "preset", session_id: "session-a" });
	assert.equal(defaultPreset.isError, false);
	assert.equal(defaultPreset.details.action, "preset");
	assert.deepEqual(h.calls.at(-1).body, { op: "list", args: {}, write_scope: "exclusive", sessionId: "session-a" });
	assert.match(defaultPreset.content[0].text, /^PRESET list ok\n共 1 个：r\(material,2键\)\n目录：\/presets/);
	const savePreset = await h.run({ action: "preset", op: "save", name: "r", tags: "a,b", targets: "OBJ:x, MAT:y", data: "{\"Roughness\":0.3}", overwrite: false, write_scope: "preset.save", session_id: "session-a" });
	assert.equal(savePreset.isError, false);
	assert.deepEqual(h.calls.at(-1).body, { op: "save", args: { name: "r", tags: ["a", "b"], targets: ["OBJ:x", "MAT:y"], data: { Roughness: 0.3 }, overwrite: false }, write_scope: "preset.save", sessionId: "session-a" });
	assert.match(savePreset.content[0].text, /^PRESET save ok\n/);
	const paths = fixture("images");
	const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("fixture")]);
	const first = join(paths.root, "first.png");
	const second = join(paths.root, "second.png");
	const third = join(paths.root, "third.png");
	const broken = join(paths.root, "broken.png");
	writeFileSync(first, png);
	writeFileSync(second, png);
	writeFileSync(third, png);
	writeFileSync(broken, "not a png");
	const attachedGateway = fakeGateway({ planAction: () => ({ ok: true, op: "fix_repair", result: { ok: true, images: [broken, first, second, third], note: "with images" } }) });
	const attached = await attachedGateway.run({ op: "fix_repair", args: {}, attach_images: true });
	assert.equal(attached.isError, false);
	assert.equal(attached.content.length, 3);
	assert.equal(attached.content[1].type, "image");
	assert.equal(attached.content[1].mimeType, "image/png");
	assert.equal(Buffer.from(attached.content[1].data, "base64").length, png.length);
	assert.match(attached.content[0].text, /附图：2 张/);
	assert.match(attached.content[0].text, /部分图未附：.*broken\.png/);
	assert.deepEqual(attached.details.images.map((row) => row.inline), [true, true]);
	const disabled = await attachedGateway.run({ op: "qc_compare", args: {}, attach_images: false });
	assert.equal(disabled.content.length, 1);
	assert.equal(disabled.details.images, undefined);
	const defaultAttach = await attachedGateway.run({ op: "qc_compare", args: {} });
	assert.equal(defaultAttach.content.length, 3);
	const limitedTool = createBlenderOpTool({ ensureHost: async () => attachedGateway.gateway, callerFor: () => MAIN, maxInlineImageBytes: 8 });
	const limited = await limitedTool.execute("call-limited", { op: "fix_repair", args: {}, attach_images: true });
	assert.equal(limited.content.length, 1);
	assert.match(limited.content[0].text, /超过 inline 预算/);
	assert.equal(limited.details.images.every((row) => row.inline === false), true);
	assert.equal(MAX_INLINE_IMAGE_BYTES, 512 * 1024);
});

test("blender_op maps Gateway refusals, transport failures and logical failures honestly", async () => {
	const hostDown = fakeGateway({ ensureError: Object.assign(new Error("host unavailable"), { code: "gateway_unreachable" }) });
	const down = await hostDown.run({ op: "catalog" });
	assert.equal(down.isError, true);
	assert.equal(down.details.code, "gateway_unreachable");
	assert.match(down.content[0].text, /^gateway_unreachable:/);
	for (const code of ["session_unavailable", "session_in_use", "session_not_ready", "scope_required", "human_paused", "human_modified", "invalid_params", "addon_timeout"]) {
		const h = fakeGateway({ planAction: () => ({ ok: false, code, stage: "session", error: `${code} detail`, next_action: "fix it" }) });
		const result = await h.run({ op: "fix_repair", args: {} });
		assert.equal(result.isError, true, code);
		assert.equal(result.details.code, code);
		assert.equal(result.details.ok, false);
		assert.match(result.content[0].text, new RegExp(`^${code}: ${code} detail`));
	}
	const throws = fakeGateway({ planAction: () => { throw Object.assign(new Error("transport lost"), { code: "addon_unreachable" }); } });
	const thrown = await throws.run({ op: "fix_repair", args: {} });
	assert.equal(thrown.isError, true);
	assert.equal(thrown.details.code, "addon_unreachable");
	const logical = fakeGateway({ planAction: () => ({ ok: true, op: "fix_repair", result: { ok: false, summary: "nothing improved", top_defects: [{ code: "loose_vert", object: "P01" }], next: ["audit_mesh"] } }) });
	const failedReceipt = await logical.run({ op: "fix_repair", args: {} });
	assert.equal(failedReceipt.isError, true);
	assert.equal(failedReceipt.details.ok, false);
	assert.equal(failedReceipt.details.envelope.verdict, "fail");
	assert.equal(failedReceipt.details.envelope.summary, "nothing improved");
	assert.match(failedReceipt.content[0].text, /verdict=fail · nothing improved/);
	const secret = "sk-abcdefghijklmnop";
	const leaked = fakeGateway({ planAction: () => ({ ok: false, code: "addon_error", stage: "addon", error: `failed ${secret}`, message: `failed ${secret}`, raw: "Bearer abcdefghijkl password=hunter2", next_action: `retry ${secret}` }) });
	const redactedFailure = await leaked.run({ op: "fix_repair", args: {} });
	assert.equal(redactedFailure.isError, true);
	assert.equal(redactedFailure.content[0].text.includes(secret), false);
	assert.equal(redactedFailure.content[0].text.includes("abcdefghijkl"), false);
	assert.equal(JSON.stringify(redactedFailure.details).includes(secret), false);
	assert.equal(JSON.stringify(redactedFailure.details).includes("abcdefghijkl"), false);
	assert.equal(JSON.stringify(redactedFailure.details).includes("hunter2"), false);
	const secretReceipt = fakeGateway({ planAction: () => ({ ok: true, op: "fix_repair", result: { ok: false, error: `password=hunter2 ${secret}`, summary: `Bearer abcdefghijkl ${secret}` } }) });
	const redactedReceipt = await secretReceipt.run({ op: "fix_repair", args: {} });
	assert.equal(redactedReceipt.isError, true);
	assert.equal(redactedReceipt.content[0].text.includes("hunter2"), false);
	assert.equal(redactedReceipt.content[0].text.includes(secret), false);
	assert.equal(JSON.stringify(redactedReceipt.details).includes("hunter2"), false);
	assert.equal(JSON.stringify(redactedReceipt.details).includes("abcdefghijkl"), false);
	const loopLogical = fakeGateway({ loopAction: () => ({ ok: true, op: "status", result: { ok: false, error: `token ${secret}` } }) });
	const loopFailed = await loopLogical.run({ action: "loop" });
	assert.equal(loopFailed.isError, true);
	assert.equal(loopFailed.details.ok, false);
	assert.equal(loopFailed.content[0].text.includes(secret), false);
	const optLogical = fakeGateway({ optAction: () => ({ ok: true, op: "analyze", result: { ok: false, error: `token ${secret}` } }) });
	const optFailed = await optLogical.run({ action: "opt", args: {} });
	assert.equal(optFailed.isError, true);
	assert.equal(optFailed.details.ok, false);
	assert.equal(optFailed.content[0].text.includes(secret), false);
});

test("montageKwargs enforces the reference alias and parameter contract", () => {
	const invalid = (args, fragment) => {
		const result = montageKwargs(args);
		assert.equal(result.ok, false);
		assert.equal(result.op, "montage");
		assert.equal(result.code, "invalid_params");
		assert.match(result.error, /^montage: /);
		assert.ok(result.error.includes(fragment), result.error);
	};
	invalid(null, "args 必须是对象");
	invalid([], "args 必须是对象");
	invalid("images", "args 必须是对象");
	invalid({}, "非空");
	invalid({ images: [] }, "非空");
	invalid({ paths: [] }, "非空");
	invalid({ images: "sheet.png" }, "images 必须是路径数组");
	invalid({ paths: {} }, "paths 必须是路径数组");
	invalid({ paths: ["a.png"], extra: true }, "未知参数：extra");
	invalid({ images: ["a.png"], paths: ["b.png"] }, "别名冲突");
	invalid({ paths: [null] }, "非空字符串路径");
	invalid({ paths: ["a.png", ""] }, "非空字符串路径");
	invalid({ paths: ["a.png", "   "] }, "非空字符串路径");
	invalid({ paths: [42] }, "非空字符串路径");
	invalid({ paths: ["a.png"], cols: "2" }, "cols 必须是正整数");
	invalid({ paths: ["a.png"], cols: 1.5 }, "cols 必须是正整数");
	invalid({ paths: ["a.png"], cols: 0 }, "cols 必须是正整数");
	invalid({ paths: ["a.png"], cols: true }, "cols 必须是正整数");
	invalid({ paths: ["a.png"], tile: "96" }, "tile 必须是 48 到 2048 的整数");
	invalid({ paths: ["a.png"], tile: 47 }, "tile 必须是 48 到 2048 的整数");
	invalid({ paths: ["a.png"], tile: 2049 }, "tile 必须是 48 到 2048 的整数");
	invalid({ paths: ["a.png"], tile: 96.5 }, "tile 必须是 48 到 2048 的整数");
	invalid({ paths: ["a.png"], out: 12 }, "out 必须是非空字符串路径");
	invalid({ paths: ["a.png"], out: "   " }, "out 必须是非空字符串路径");
	invalid({ paths: ["a.png"], labels: "A" }, "labels 必须是字符串数组");
	invalid({ paths: ["a.png"], labels: ["A", 2] }, "labels 必须是字符串数组");
	invalid({ paths: ["a.png"], grid: "3" }, "grid 必须是非负整数");
	invalid({ paths: ["a.png"], grid: -1 }, "grid 必须是非负整数");
	invalid({ paths: ["a.png"], grid: 2.5 }, "grid 必须是非负整数");
	invalid({ paths: ["a.png"], scale_m: "1" }, "scale_m 必须是正的有限数值");
	invalid({ paths: ["a.png"], scale_m: 0 }, "scale_m 必须是正的有限数值");
	invalid({ paths: ["a.png"], scale_m: Number.POSITIVE_INFINITY }, "scale_m 必须是正的有限数值");
	invalid({ paths: ["a.png"], scale_m: Number.NaN }, "scale_m 必须是正的有限数值");
	assert.deepEqual(montageKwargs({ paths: ["a.png"], cols: 2, tile: 96, labels: ["A"], grid: 1, scale_m: 1, out: "sheet.png" }), {
		ok: true,
		kwargs: {
			paths: ["a.png"],
			cols: 2,
			tile: 96,
			out: "sheet.png",
			labels: ["A"],
			grid: 1,
			scale_m: 1,
		},
	});
	assert.deepEqual(montageKwargs({ images: ["a.png"], paths: ["a.png"], cols: 1 }), { ok: true, kwargs: { paths: ["a.png"], cols: 1 } });
	assert.deepEqual(montageKwargs({ images: ["a.png"], cols: undefined }), { ok: true, kwargs: { paths: ["a.png"] } });
	const source = { images: ["a.png"], cols: 2 };
	const normalized = montageKwargs(source);
	assert.equal(normalized.ok, true);
	assert.notEqual(normalized.kwargs.paths, source.images);
	assert.deepEqual(source, { images: ["a.png"], cols: 2 });
});

test("ticket 16 receipts preserve observed assembly, policy and render evidence without pending fixtures", () => {
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	assert.equal(manifest.observed.ticket16_real_runtime_captures, 95);
	assert.deepEqual(Object.keys(manifest.observed.ticket16_excluded_observations).sort(), ["t16-asm-repair", "t16-help-montage"]);
	assert.equal(manifest.observed.ticket16_excluded_real_responses, undefined);
	assert.equal(Object.keys(manifest.fixtures).length, 208);
	for (const key of ["t16-blockout-turntable", "t16-gate-deliver", "t16-contract-evidence", "t16-contract-ledger", "t16-asm-repair", "t16-help-montage"]) assert.equal(manifest.fixtures[key], undefined);
	for (const key of Object.keys(manifest.fixtures).filter((name) => name.startsWith("t16-"))) {
		assert.equal(JSON.stringify(manifest.fixtures[key].response).includes(projectRoot), false, key);
	}
	const reply = (key) => manifest.fixtures[key].response;
	const scan = reply("t16-asm-scan");
	assert.equal(scan.ok, true);
	assert.equal(scan.verdict, "fail");
	assert.equal(scan.coverage.complete, true);
	assert.deepEqual(
		{ clash: scan.counts.clash, hidden_ok: scan.counts.hidden_ok, contact: scan.counts.contact, gap: scan.counts.gap, float: scan.counts.float, contained: scan.counts.contained, unresolved: scan.counts.unresolved },
		{ clash: 1, hidden_ok: 1, contact: 1, gap: 1, float: 5, contained: 1, unresolved: 0 },
	);
	assert.deepEqual([scan.counts.gap_far, scan.counts.candidates, scan.counts.near_pairs, scan.counts.tested, scan.counts.pairs_total], [40, 4, 1, 5, 45]);
	assert.equal(reply("t16-asm-gate").export_allowed, false);
	const merge = reply("t16-asm-merge");
	assert.equal(merge.verdict, "planned");
	assert.equal(merge.outputs.written, false);
	assert.equal(merge.gate, "skipped_dry_run");
	const exported = reply("t16-asm-export");
	assert.equal(exported.ok, true);
	assert.equal(exported.verdict, "pass");
	assert.deepEqual(exported.formats_ok, exported.formats);
	assert.equal(exported.gate.export_allowed, true);
	assert.deepEqual(exported.gate.coverage, { gates: 6, enabled: 6, ran: 6, disabled: 0, skipped: 0, complete: true });
	assert.equal(exported.files.manifest.endsWith("fixture_gated_manifest.json"), true);
	assert.equal(exported.files.ledger.endsWith("merge_ledger.jsonl"), true);
	const refusal = reply("t16-contract-destructive-guard");
	assert.equal(refusal.ok, false);
	assert.equal(refusal.allowed, false);
	assert.equal(refusal.code, "Unsupported Destructive Merge");
	assert.equal(refusal.blocked_by[0].forbidden_listed, true);
	assert.equal(manifest.fixtures["t16-contract-destructive-guard"].expect.isError, true);
	assert.equal(manifest.fixtures["t16-contract-destructive-guard"].expect.outer_ok, true);
	const mate = reply("t16-contract-mate-check");
	assert.equal(mate.verdict, "supported");
	assert.equal(mate.measured, true);
	assert.equal(reply("t16-contract-interference-report").offenders.length, 0);
	const views = reply("t16-qc-render-views");
	assert.equal(views.ok, true);
	assert.equal(views.jsonl_lines, 1);
	assert.equal(views.views[0].view, "front");
	assert.equal(views.views[0].bytes, 5033);
	assert.equal(views.views[0].engine, "BLENDER_EEVEE_NEXT");
	assert.equal(views.views[0].path.endsWith("fixture_front.png"), true);
	assert.equal(reply("t16-animation-report").verdict, "degraded");
	assert.equal(reply("t16-animation-report").sampling.sample_count, 10);
	assert.deepEqual(reply("t16-animation-report").bones, []);
	const evaluation = reply("t16-eval-run");
	assert.equal(evaluation.verdict, "pass");
	assert.deepEqual([evaluation.capture_rate, evaluation.caught, evaluation.total, evaluation.false_positive], [1, 27, 27, 0]);
	const visual = reply("t16-visualreport-report");
	assert.equal(visual.verdict, "fail");
	assert.equal(visual.metrics.iou_min, 0.8829);
	assert.equal(visual.top_defects[0].kind, "missing");
	assert.equal(visual.top_defects[0].area_px, 156);
});

test("delivered vertical family fixtures exercise every manifest entry through blender_op", async () => {
	const coverage = JSON.parse(readFileSync(join(assetRoot, "op-coverage.json"), "utf8"));
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	const delivered = coverage.ops.filter((row) => row.status === "delivered");
	assert.equal(delivered.length, 208);
	for (const row of delivered) {
		const behavior = manifest.fixtures[row.fixture];
		const h = fakeGateway({ planAction: (_caller, body) => ({ ok: true, op: body.op, result: structuredClone(behavior.response) }) });
		const result = await h.run({ op: row.full_name, args: JSON.stringify(behavior.args) });
		assert.equal(result.isError, behavior.expect.isError, row.full_name);
		assert.equal(result.details.ok, !behavior.expect.isError, row.full_name);
		assert.equal(result.details.action, behavior.action);
		assert.equal(result.details.op, row.full_name);
		assert.equal(result.details.envelope.op, row.full_name);
		assert.equal(result.details.envelope.contract, "receipt.v2");
		assert.equal(result.details.envelope.verdict, behavior.expect.verdict, row.full_name);
		assert.deepEqual(h.calls[0].body.args, behavior.args);
		const expectedText = formatPlanResponse(row.full_name, behavior.response, { used: [], failed: [] }).text;
		assert.ok(result.content[0].text.startsWith(expectedText.split("\n")[0]), row.full_name);
	}
});

test("ticket 15 receipts retain pixel-only fallback, calibrated lengths and reproducible surface evidence", () => {
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	const receipt = (name) => manifest.fixtures[`t15-${name.replaceAll("_", "-")}`];
	const digest = receipt("img_digest");
	assert.equal("known_len" in digest.args, false);
	assert.equal(digest.response.verdict, "needs_scale");
	assert.deepEqual(digest.response.scale, { px_per_mm: null, source: "none", err_mm_at_300px: null, n_points: 0 });
	assert.deepEqual(digest.response.numbers.filter((row) => ["width_px", "height_px"].includes(row.key)).map((row) => [row.key, row.value, row.unit]), [["width_px", 80, "px"], ["height_px", 60, "px"]]);
	assert.equal(digest.response.numbers.some((row) => row.unit === "mm"), false);
	assert.ok(digest.response.unknown.some((line) => /mm 字段为 null/.test(line)));
	const measure = receipt("img_measure");
	assert.equal(measure.response.verdict, "pass");
	assert.equal(measure.response.provenance.scale_source, "arg");
	assert.deepEqual(measure.response.rows.map((row) => [row.key, row.value_px, row.value_mm, row.verdict]), [["width_mm", 80, 40, "pass"], ["height_mm", 60, 30, "pass"]]);
	const probe = receipt("img_probe");
	assert.equal(probe.response.width_px, 80);
	assert.equal(probe.response.width_mm, 160);
	assert.equal(probe.response.provenance.px_per_mm, 0.5);
	const surface = receipt("surface_selftest").response.evidence;
	for (const key of ["bottle_spec_hash_64", "fender_spec_hash_64", "helmet_spec_hash_64", "deterministic_verts", "self_intersection_caught", "thin_wall_caught", "continuity_caught", "thick_box_pass"]) assert.equal(surface[key], true, key);
	assert.equal(surface.bottle_validate_verdict, "pass");
	for (const key of ["blend_okfalse", "offset_okfalse"]) assert.equal(surface.bad_params_detail[key], true, key);
	const tessellated = receipt("surface_tessellate");
	assert.equal(tessellated.response.mode, "spec");
	assert.equal(tessellated.response.spec_hash, "f98d3465c2e33157968bda0e67236276320977f9deb8e1f8b6de46590c1aeaab");
	assert.deepEqual(tessellated.response.units, { mm_per_unit: 1 });
	assert.ok(tessellated.response.verts > 0 && tessellated.response.tris > 0);
	const validated = receipt("surface_validate").response;
	assert.equal(validated.verdict, "pass");
	assert.equal(validated.checks.curvature.state, "pass");
	assert.equal(validated.checks.self_intersection.state, "pass");
	const exported = receipt("surface_export").response;
	assert.match(exported.path, /\.glb$/);
	assert.ok(exported.bytes > 0 && exported.tris === tessellated.response.tris);
	assert.equal(receipt("face_selftest").expect.isError, true);
	const faceSelftest = receipt("face_selftest");
	assert.equal(faceSelftest.response.ok, false);
	for (const name of ["surface_blend", "surface_offset", "surface_fit"]) {
		assert.equal(`t15-${name.replaceAll("_", "-")}` in manifest.fixtures, false);
	}
	const solve = receipt("shapesolve_solve").response;
	assert.equal(solve.ok, true);
	assert.equal(solve.per_view.length, 2);
	assert.ok(solve.best_iou_mean > 0.95);
	const generator = manifest.fixtures["t15-generator-run"].response;
	assert.equal(generator.verdict, "supported");
	assert.equal(generator.cached, false);
	assert.equal(generator.receipt.objects, 3);
});

test("montage requires write authority and rejects escape or symlink output paths before dispatch", async () => {
	const paths = fixture("montage-path-guard");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const first = await connectScriptedAddon(gateway, () => ({ value: { ok: true, path: "/must-not-run" } }));
	const attachedMain = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attachedMain.ok, true);
	const child = { ...SUB, sessionId: MAIN.sessionId };
	const basic = { images: ["tmp/a.png", "tmp/b.png"] };
	const outside = paths.root + "-outside-sentinel";
	fixturesRoots.add(outside);
	mkdirSync(outside, { recursive: true });
	for (const out of ["../outside-sentinel/sheet.png", join(outside, "sheet.png")]) {
		const escaped = await post(port, "/plan", { op: "montage", args: { ...basic, out }, sessionId: attachedMain.session.id }, MAIN);
		assert.equal(escaped.status, 400, JSON.stringify(escaped.json));
		assert.equal(escaped.json.code, "path_outside_guard");
	}
	const link = join(paths.root, "escape-link");
	symlinkSync(outside, link);
	const linked = await post(port, "/plan", { op: "montage", args: { ...basic, out: "escape-link/sheet.png" }, sessionId: attachedMain.session.id }, MAIN);
	assert.equal(linked.status, 400);
	assert.equal(linked.json.code, "path_outside_guard");
	assert.equal(existsSync(join(outside, "sheet.png")), false);
	assert.equal(first.executes.length, 0);
	const attached = gateway.sessions.attach(child, { instanceId: "inst-op" });
	assert.equal(attached.ok, true, JSON.stringify(attached));
	const denied = await post(port, "/plan", { op: "montage", args: basic, sessionId: attached.session.id }, child);
	assert.equal(denied.json.ok, false);
	assert.equal(denied.json.code, "scope_required");
	assert.equal(first.executes.length, 0);
});

function makeGateway(paths) {
	const gateway = createBlenderGateway({
		agentDir: paths.agentDir,
		projectRoot: paths.repository,
		env: { HOME: paths.operatorHome },
		homedir: paths.operatorHome,
		cwd: paths.root,
		platform: "darwin",
		detectBlender: () => ({ exe: null, from: "not-found" }),
		port: 0,
	});
	running.add(gateway);
	return gateway;
}

async function waitFor(predicate, { timeout = 3000, interval = 8, label = "condition" } = {}) {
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

async function dial(port) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/addon`);
	const addon = { ws, messages: [], onMessage: null };
	ws.addEventListener("message", (event) => {
		const message = JSON.parse(String(event.data));
		addon.messages.push(message);
		addon.onMessage?.(message);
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
	addon.send = (message) => ws.send(JSON.stringify(message));
	addon.close = () => {
		try {
			addon.ws.close();
		} catch {}
	};
	return addon;
}

async function connectScriptedAddon(gateway, execute, instanceId = "inst-op") {
	const addon = await dial(gateway.port);
	liveAddons.add(addon);
	addon.executes = [];
	addon.onMessage = (message) => {
		if (typeof message.requestId !== "string") return;
		if (message.type !== "execute_code") {
			addon.send({ status: "error", stage: "addon", code: "unexpected_type", message: `unexpected ${message.type}`, requestId: message.requestId });
			return;
		}
		const params = message.params;
		addon.executes.push(params);
		const outcome = execute(params, addon.executes.length);
		if (outcome?.error) {
			addon.send({ status: "error", stage: "addon", code: outcome.code || "addon_error", message: outcome.error, requestId: message.requestId });
			return;
		}
		addon.send({ status: "success", result: { executed: true, result: typeof outcome?.raw === "string" ? outcome.raw : `LOOP ${JSON.stringify(outcome?.value ?? { ok: true })}` }, requestId: message.requestId });
	};
	addon.send({ type: "handshake", instanceId, kind: "user-gui", version: "2.1.1", protocol: 13, project: "Op Fixture", capabilities: ["scene.read", "scene.write", "python.eval", "presence_update"] });
	const handshake = await waitFor(() => addon.messages.find((message) => message.type === "handshake_ok"), { label: "handshake_ok" });
	addon.send({
		type: "settings_ack",
		settings: {
			applied: ["runtime", "env", "engine", "capture", "diagnostics", "features"],
			pending: [],
			ignored: [],
			failed: [],
			blocked: [],
			loaded_versions: { ...handshake.settings.runtime.versions },
			runtime: { root: handshake.settings.runtime.root, form: handshake.settings.runtime.form, manifest_mismatch: [], stale_tree: [], manifest_ms: handshake.settings.runtime.manifest_ms, import_ms: 3 },
		},
	});
	await waitFor(() => gateway.status().addon.instances.some((instance) => instance.instanceId === instanceId && instance.ready), { label: "addon readiness" });
	return addon;
}

function callerHeaders(caller) {
	return {
		"x-pi-host-id": caller.hostId,
		"x-pi-session-id": caller.sessionId,
		"x-pi-agent-id": caller.agentId,
		"x-pi-agent-role": caller.role,
		"content-type": "application/json",
	};
}

async function post(port, pathname, body, caller = MAIN) {
	const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
		method: "POST",
		headers: caller ? callerHeaders(caller) : { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	return { status: response.status, json: await response.json() };
}

test("live Gateway routes ticket-16 alias, render and montage families to the bundled module shapes", async () => {
	const paths = fixture("ticket16-routes");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const coverage = JSON.parse(readFileSync(join(assetRoot, "op-coverage.json"), "utf8"));
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	let current = () => ({ ok: true });
	const addon = await connectScriptedAddon(gateway, () => ({ value: current() }));
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const sessionId = attached.session.id;
	const routed = coverage.ops.filter((row) => row.owner_ticket === 16 && row.status === "delivered" && ["deliver", "render", "qc-render"].includes(row.route.kind));
	assert.deepEqual(routed.map((row) => row.full_name).sort(), ["deliver_export", "deliver_help", "deliver_verify", "qc_render_catalog", "qc_render_help", "qc_render_views", "render_help", "render_lock", "render_status"]);
	for (const row of routed) {
		const behavior = manifest.fixtures[row.fixture];
		current = () => structuredClone(behavior.response);
		const before = addon.executes.length;
		const response = await post(port, "/plan", { op: row.full_name, args: behavior.args, sessionId });
		assert.equal(response.status, 200, row.full_name);
		assert.equal(response.json.ok, true, row.full_name);
		assert.equal(response.json.op, row.full_name);
		assert.deepEqual(response.json.result, behavior.response, row.full_name);
		assert.equal(addon.executes.length, before + 1, row.full_name);
		const code = addon.executes.at(-1).code;
		assert.match(code, /_pi_op_boot\.invoke/);
		assert.ok(code.includes(`K.api(${JSON.stringify(row.route.address)})`), row.full_name);
		if (row.route.kind === "deliver") {
			const rest = row.full_name.slice(8);
			assert.ok(code.includes(`K.api("export.deliver")["dispatch"](${JSON.stringify(rest)}, ${JSON.stringify(JSON.stringify(behavior.args))})`), row.full_name);
		} else {
			const rest = row.full_name.slice(row.route.kind === "render" ? 7 : 3);
			assert.ok(code.includes(`["dispatch"](${JSON.stringify(rest)}, `), `${row.full_name}: ${rest}`);
		}
		assert.ok(code.includes(JSON.stringify(JSON.stringify(behavior.args))), row.full_name);
	}
	const beforeMontage = addon.executes.length;
	const montage = manifest.fixtures["t16-montage"];
	const montageArgs = structuredClone(montage.args);
	current = () => structuredClone(montage.response);
	const montageResponse = await post(port, "/plan", { op: "montage", args: montageArgs, sessionId });
	assert.equal(montageResponse.status, 200);
	assert.equal(montageResponse.json.ok, true);
	assert.deepEqual(montageResponse.json.result, montage.response);
	assert.equal(addon.executes.length, beforeMontage + 1);
	const montageCode = addon.executes.at(-1).code;
	assert.ok(montageCode.includes('K.api("render.montage")["montage"](**_pi_op_args)'));
	const reviewedMontageOut = resolve(gateway.config.cwd, montageArgs.out);
	assert.ok(montageCode.includes(JSON.stringify(JSON.stringify({ ...montageKwargs(montageArgs).kwargs, out: reviewedMontageOut }))), montageCode);
	assert.equal(montageCode.includes(JSON.stringify(montageArgs.out)), false);
	assert.equal(montageCode.includes('"images"'), false);
	for (const badArgs of [
		{ paths: ["a.png"], unexpected: true },
		{ images: "a.png" },
		{ images: ["a.png"], paths: ["b.png"] },
		{ paths: [] },
		{ paths: [null] },
		{ paths: ["a.png"], cols: "bad" },
	]) {
		const response = await post(port, "/plan", { op: "montage", args: badArgs, sessionId });
		assert.equal(response.status, 200);
		assert.deepEqual(response.json, { ok: true, op: "montage", result: montageKwargs(badArgs) });
		assert.equal(response.json.result.ok, false);
		assert.equal(response.json.result.code, "invalid_params");
		assert.equal(addon.executes.length, beforeMontage + 1);
	}
	for (const pendingOp of ["motion_measure", "gui_frame"]) {
		const response = await post(port, "/plan", { op: pendingOp, args: {}, sessionId });
		assert.equal(response.status, 501, pendingOp);
		assert.equal(response.json.ok, false, pendingOp);
		assert.equal(response.json.code, "route_unimplemented", pendingOp);
		assert.equal(response.json.retryable, false, pendingOp);
		assert.equal(addon.executes.length, beforeMontage + 1, pendingOp);
	}
});

test("live Gateway serves ticket-28 external validators and render guard through host-local runtimes", async () => {
	const paths = fixture("ticket28-host-local");
	const extDir = join(paths.agentDir, "blender/runtime/ext");
	const validatorDir = join(extDir, "node_modules/gltf-validator");
	mkdirSync(validatorDir, { recursive: true });
	writeFileSync(join(validatorDir, "package.json"), JSON.stringify({ name: "gltf-validator", version: "2.0.0-fixture", main: "index.js" }));
	writeFileSync(
		join(validatorDir, "index.js"),
		[
			"exports.validateBytes = async () => ({",
			"  issues: { numErrors: 0, numWarnings: 1, numInfos: 0, numHints: 0, messages: [{ code: \"FIXTURE\", severity: 2, pointer: \"/asset\", message: \"fixture report\" }] },",
			"  validatorVersion: \"2.0.0-fixture\",",
			"  info: { version: \"2.0\", generator: \"fixture\", drawCallCount: 1, totalVertexCount: 3, totalTriangleCount: 1, maxUVs: 0 },",
			"});",
		].join("\n"),
	);
	const fakePython = join(extDir, "venv/bin/python");
	mkdirSync(dirname(fakePython), { recursive: true });
	writeFileSync(
		fakePython,
		["#!/bin/sh", "echo 'EXT {\"ok\":true,\"tool\":\"open3d\",\"version\":\"fixture\",\"vertices\":8,\"triangles\":12,\"watertight\":true}'"].join("\n"),
	);
	chmodSync(fakePython, 0o755);
	const glbPath = join(paths.root, "fixture.glb");
	writeFileSync(glbPath, "glTF fixture bytes");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const gltf = await post(port, "/plan", { op: "gltf_validate", args: { path: glbPath } });
	assert.equal(gltf.status, 200);
	assert.equal(gltf.json.ok, true);
	assert.equal(gltf.json.result.ok, true, JSON.stringify(gltf.json.result));
	assert.equal(gltf.json.result.tool, "gltf-validator");
	assert.equal(gltf.json.result.path, glbPath);
	assert.equal(gltf.json.result.validatorVersion, "2.0.0-fixture");
	assert.deepEqual(gltf.json.result.messages, [{ code: "FIXTURE", severity: 2, pointer: "/asset", message: "fixture report" }]);
	assert.equal(gltf.json.result.used.includes("gltf-validate-runner.mjs"), true);
	const mesh = await post(port, "/plan", { op: "ext_mesh_check", args: { path: "fixture.stl" } });
	assert.equal(mesh.status, 200);
	assert.equal(mesh.json.ok, true);
	assert.equal(mesh.json.result.ok, true);
	assert.equal(mesh.json.result.tool, "open3d");
	assert.equal(mesh.json.result.vertices, 8);
	assert.equal(mesh.json.result.triangles, 12);
	assert.equal(mesh.json.result.watertight, true);
	assert.equal(mesh.json.result.used.includes("venv/bin/python"), true);
	const idle = await post(port, "/plan", { op: "render_state", args: {} });
	assert.equal(idle.status, 200);
	assert.equal(idle.json.result.ok, true);
	assert.equal(idle.json.result.busy, false);
	assert.equal(idle.json.result.stale, false);
	assert.equal(idle.json.result.flag, null);
	assert.equal(idle.json.result.flagPath, join(paths.agentDir, "blender/snapshots/renders/render_state.json"));
	const flagPath = gateway.renderGuard.flagPath;
	mkdirSync(dirname(flagPath), { recursive: true });
	writeFileSync(flagPath, JSON.stringify({ state: "rendering", since: Date.now() / 1000 - 3600, pid: 7 }));
	const stale = await post(port, "/plan", { op: "render_state", args: {} });
	assert.equal(stale.status, 200);
	assert.equal(stale.json.result.busy, false);
	assert.equal(stale.json.result.stale, true);
	assert.equal(stale.json.result.flag.pid, 7);
	const waited = await post(port, "/plan", { op: "render_wait", args: { timeout_ms: 1000 } });
	assert.equal(waited.status, 200);
	assert.equal(waited.json.result.ok, true);
	assert.equal(waited.json.result.idle, true);
	assert.equal(waited.json.result.stale_cleared, true);
	assert.equal(existsSync(flagPath), false);
	let remote = { ok: true };
	const addon = await connectScriptedAddon(gateway, (params) => {
		if (params.code.includes('K.api("render.render_guard")')) return { value: structuredClone(remote) };
		return { value: { ok: true } };
	});
	writeFileSync(flagPath, JSON.stringify({ state: "rendering", since: Date.now() / 1000, pid: 9 }));
	const denied = await post(port, "/plan", { op: "render_reset", args: { why: "denied" } });
	assert.equal(denied.json.ok, false);
	assert.equal(denied.status >= 400, true);
	assert.equal(existsSync(flagPath), true);
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const sessionId = attached.session.id;
	const executesBeforeReset = addon.executes.length;
	const busyPlan = await post(port, "/plan", { op: "render_help", args: {}, sessionId });
	assert.equal(busyPlan.status, 409);
	assert.equal(busyPlan.json.ok, false);
	assert.equal(busyPlan.json.code, "render_busy");
	assert.match(busyPlan.json.message, /^BUSY_RENDER/);
	assert.match(busyPlan.json.next_action, /render_wait/);
	assert.match(busyPlan.json.next_action, /kind="render".*GUI 主线程/);
	assert.match(busyPlan.json.next_action, /kind="headless"/);
	assert.equal(addon.executes.length, executesBeforeReset);
	const busyAct = await post(port, "/act", { code: "1 + 1", sessionId, timeoutMs: 1000 });
	assert.equal(busyAct.status, 409);
	assert.equal(busyAct.json.ok, false);
	assert.equal(busyAct.json.code, "render_busy");
	assert.equal(busyAct.json.stage, "render_guard");
	assert.equal(busyAct.json.busy, true);
	assert.equal(busyAct.json.errorKind, "render_busy");
	assert.equal(busyAct.json.retryable, true);
	assert.match(busyAct.json.error, /^BUSY_RENDER/);
	assert.match(busyAct.json.next_action, /kind="render".*GUI 主线程/);
	assert.equal(addon.executes.length, executesBeforeReset);
	await assert.rejects(
		gateway.send("execute_code", { code: "1 + 1" }, { instanceId: "inst-op", timeoutMs: 1000 }),
		(error) => error.code === "render_busy" && error.stage === "render_guard" && /^BUSY_RENDER/.test(error.message) && /kind="render".*GUI 主线程/.test(error.message) && /kind="headless"/.test(error.message),
	);
	assert.equal(addon.executes.length, executesBeforeReset);
	assert.equal(existsSync(flagPath), true);
	remote = { ok: true, cleared: 1 };
	const reset = await post(port, "/plan", { op: "render_reset", args: { why: "crashed" }, sessionId });
	assert.equal(reset.status, 200);
	assert.equal(reset.json.ok, true);
	assert.equal(reset.json.result.ok, true);
	assert.equal(reset.json.result.cleared, true);
	assert.equal(reset.json.result.previous.pid, 9);
	assert.deepEqual(reset.json.result.blender, remote);
	assert.equal(existsSync(flagPath), false);
	assert.equal(addon.executes.length, executesBeforeReset + 1);
	assert.ok(addon.executes.at(-1).code.includes('K.api("render.render_guard")["dispatch"]("clear"'));
	assert.ok(addon.executes.at(-1).code.includes('\\"why\\":\\"crashed\\"'));
	remote = { ok: true, state: "idle" };
	const probe = await post(port, "/plan", { op: "render_state", args: { probe: true } });
	assert.equal(probe.status, 200);
	assert.deepEqual(probe.json.result.blender, remote);
	assert.equal(addon.executes.length, executesBeforeReset + 2);
	assert.ok(addon.executes.at(-1).code.includes('K.api("render.render_guard")["dispatch"]("state"'));
	remote = { ok: true, installed: true, added: ["render_init"] };
	const install = await post(port, "/plan", { op: "render_guard_install", args: { force: true }, sessionId });
	assert.equal(install.status, 200);
	assert.deepEqual(install.json.result, { ok: true, install: remote, flagPath });
	const installCode = addon.executes.at(-1).code;
	assert.ok(installCode.includes(`K.paths.render_flag_win = ${JSON.stringify(gateway.renderGuard.runtimeFlagPath)}`));
	assert.ok(installCode.includes('["dispatch"]("install"'));
	assert.ok(installCode.includes("force"));
	remote = { ok: true, checks: 6, installed: true };
	const selftest = await post(port, "/plan", { op: "render_guard_selftest", args: {}, sessionId });
	assert.equal(selftest.status, 200);
	assert.deepEqual(selftest.json.result, remote);
	assert.ok(addon.executes.at(-1).code.includes('["dispatch"]("selftest"'));
});

test("live Gateway hands render jobs to the queue without executing or claiming completion", async () => {
	const paths = fixture("ticket16-jobs");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	let current = () => ({ ok: true, unexpected: true });
	const addon = await connectScriptedAddon(gateway, () => ({ value: current() }));
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const sessionId = attached.session.id;
	const queue = gateway.jobQueue;
	assert.ok(queue);
	const originalSubmit = queue.submit;
	const submissions = [];
	queue.submit = async (identity, input) => {
		submissions.push({ identity, input });
		return { id: `job-fixture-${submissions.length}`, status: "queued", kind: input.kind };
	};
	try {
		const catalog = manifest.fixtures["t16-qc-render-catalog"];
		current = () => structuredClone(catalog.response);
		const catalogResponse = await post(port, "/plan", { op: "qc_render_catalog", args: { ...catalog.args, asJob: true }, sessionId });
		assert.equal(catalogResponse.status, 200);
		assert.equal(catalogResponse.json.ok, true);
		assert.deepEqual(catalogResponse.json.result, catalog.response);
		assert.equal(submissions.length, 0);
		assert.equal(addon.executes.length, 1);
		const baselineExecutions = addon.executes.length;
		const views = manifest.fixtures["t16-qc-render-views"];
		current = () => ({ ok: true, unexpected: true });
		const qcArgs = { ...views.args, asJob: true };
		const qcResponse = await post(port, "/plan", { op: "qc_render_views", args: qcArgs, sessionId });
		assert.equal(qcResponse.status, 200);
		assert.equal(qcResponse.json.ok, true);
		assert.equal(addon.executes.length, baselineExecutions);
		assert.equal(submissions.length, 1);
		const qcInput = submissions[0].input;
		assert.equal(submissions[0].identity && typeof submissions[0].identity, "object");
		assert.deepEqual(Object.keys(qcInput).sort(), ["engine", "kind", "outdir", "script", "timeout_ms"]);
		assert.equal(qcInput.kind, "headless");
		assert.equal(qcInput.timeout_ms, 900000);
		assert.equal(qcInput.outdir, views.args.outdir);
		assert.equal(qcInput.engine, "eevee");
		assert.ok(qcInput.script.includes('_pi_op_out = K.api("render.qc_render")["render_views"](_pi_op_args)'));
		assert.ok(qcInput.script.includes('print("HEADLESS " + (_pi_op_out if isinstance(_pi_op_out, str) else _pi_op_json.dumps(_pi_op_out, ensure_ascii=False)))'));
		assert.ok(qcInput.script.includes(JSON.stringify(JSON.stringify({ res: views.args.res, samples: views.args.samples, views: views.args.views, outdir: views.args.outdir, tag: views.args.tag }))));
		assert.equal(qcInput.script.includes("asJob"), false);
		assert.deepEqual(qcResponse.json.result, {
			ok: true,
			mode: "job",
			jobId: "job-fixture-1",
			ms: 0,
			outdir: views.args.outdir,
			logDir: null,
			jsonl: join(views.args.outdir, "render_views.jsonl"),
			job: { id: "job-fixture-1", status: "queued", kind: "headless" },
			hint: '长活已转作业层：用 blender_run(action="status", id="job-fixture-1") 跟进；不要当作已完成渲染',
		});
		const turnArgs = {
			objects: ["BO-fixturebench-top"],
			out_dir: "tmp/turn-job-output",
			frames: 4,
			fps: 4,
			res: [96, 96],
			fmt: "mp4",
			asJob: true,
			file: "source-scene.blend",
			timeoutMs: 43210,
		};
		const turnResponse = await post(port, "/plan", { op: "blockout_turntable", args: turnArgs, sessionId });
		assert.equal(turnResponse.status, 200);
		assert.equal(turnResponse.json.ok, true);
		assert.equal(addon.executes.length, baselineExecutions);
		assert.equal(submissions.length, 2);
		const turnInput = submissions[1].input;
		assert.deepEqual(Object.keys(turnInput).sort(), ["file", "kind", "outdir", "script", "timeout_ms"]);
		assert.equal(turnInput.kind, "headless");
		assert.equal(turnInput.file, "source-scene.blend");
		assert.equal(turnInput.outdir, "tmp/turn-job-output");
		assert.equal(turnInput.timeout_ms, 43210);
		assert.ok(turnInput.script.includes('_pi_op_out = K.api("geometry.blockout")["turntable"](**_pi_op_args)'));
		assert.ok(turnInput.script.includes('print("HEADLESS " + (_pi_op_out if isinstance(_pi_op_out, str) else _pi_op_json.dumps(_pi_op_out, ensure_ascii=False)))'));
		for (const removed of ["asJob", "timeoutMs", "source-scene.blend", "file"]) assert.equal(turnInput.script.includes(removed), false, removed);
		assert.ok(turnInput.script.includes(JSON.stringify(JSON.stringify({ objects: turnArgs.objects, out_dir: turnArgs.out_dir, frames: 4, fps: 4, res: [96, 96], fmt: "mp4" }))));
		assert.equal(turnResponse.json.result.ok, true);
		assert.equal(turnResponse.json.result.mode, "job");
		assert.equal(turnResponse.json.result.jobId, "job-fixture-2");
		assert.equal(turnResponse.json.result.jsonl, undefined);
		assert.equal(turnResponse.json.result.hint.includes("不要当作已完成渲染"), true);
		assert.deepEqual(turnResponse.json.result.job, { id: "job-fixture-2", status: "queued", kind: "headless" });
		const available = gateway.jobQueue;
		gateway.jobQueue = null;
		const unavailable = await post(port, "/plan", { op: "qc_render_views", args: qcArgs, sessionId });
		gateway.jobQueue = available;
		assert.notEqual(unavailable.status, 200);
		assert.equal(unavailable.json.ok, false);
		assert.equal(unavailable.json.code, "job_queue_unavailable");
		assert.equal(unavailable.json.stage, "job");
		assert.equal(unavailable.json.retryable, false);
		assert.match(unavailable.json.error, /requires the Gateway job queue/);
		queue.submit = async () => {
			const error = new Error("queue capacity reached");
			error.code = "queue_full";
			error.stage = "job";
			throw error;
		};
		const rejected = await post(port, "/plan", { op: "qc_render_views", args: qcArgs, sessionId });
		assert.equal(rejected.json.ok, false);
		assert.equal(rejected.json.code, "queue_full");
		assert.equal(rejected.json.stage, "job");
		assert.equal(rejected.json.error, "queue capacity reached");
		assert.equal(rejected.json.retryable, false);
		assert.equal(submissions.length, 2);
	} finally {
		queue.submit = originalSubmit;
		gateway.jobQueue = queue;
	}
});

test("live Gateway executes fixture-backed fix ops through scripted addon and enforces gates over HTTP", async () => {
	const paths = fixture("gateway");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const coverage = JSON.parse(readFileSync(join(assetRoot, "op-coverage.json"), "utf8"));
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	const repairFixture = manifest.fixtures["fix-repair-logical"];
	let current = () => repairFixture.response;
	let scriptedError = null;
	const addon = await connectScriptedAddon(gateway, (params) => {
		if (scriptedError) return scriptedError;
		return { value: current(params) };
	});
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const sessionId = attached.session.id;
	assert.equal(attached.session.status, "ready");
	assert.equal(attached.session.instanceId, "inst-op");
	const noCaller = await post(port, "/plan", { op: "catalog", args: {} }, null);
	assert.equal(noCaller.status, 400);
	assert.equal(noCaller.json.code, "caller_identity_required");
	const catalog = await post(port, "/plan", { op: "catalog", args: { family: "fix", full: true } });
	assert.equal(catalog.status, 200, JSON.stringify(catalog.json));
	assert.equal(catalog.json.ok, true);
	assert.equal(catalog.json.op, "catalog");
	assert.equal(catalog.json.result.ok, true);
	assert.equal(catalog.json.result.family, "fix");
	assert.equal(catalog.json.result.detail[0].caps.length, 4);
	assert.equal(addon.executes.length, 0);
	const catalogHelp = await post(port, "/plan", { op: "catalog_help", args: {} });
	assert.equal(catalogHelp.status, 200);
	assert.equal(catalogHelp.json.ok, true);
	assert.match(catalogHelp.json.result.text, /pagination/);
	const fixDry = await post(port, "/plan", { op: "fix_decimate", args: { dry_run: true, ratio: 0.5 } }, OTHER);
	assert.equal(fixDry.status, 200);
	assert.equal(fixDry.json.ok, true);
	assert.equal(fixDry.json.result.dry_run, true);
	assert.equal(fixDry.json.result.gate.readOnly, true);
	assert.equal(fixDry.json.result.gate.needsSession, false);
	assert.equal(fixDry.json.result.gate.authorization, null);
	assert.match(fixDry.json.result.summary, /仅本地检查参数/);
	assert.equal(fixDry.json.result.summary.includes("检查通过"), false);
	assert.equal(fixDry.json.result.route.address, "geometry.mesh_fix");
	assert.equal(addon.executes.length, 0);
	const unknown = await post(port, "/plan", { op: "fix_repir", args: {} });
	assert.equal(unknown.status, 400);
	assert.equal(unknown.json.ok, false);
	assert.equal(unknown.json.code, "invalid_params");
	assert.equal(unknown.json.did_you_mean.op, "fix_repair");
	const invalidArgs = await post(port, "/plan", { op: "fix_repair", args: "[1]" });
	assert.equal(invalidArgs.status, 400);
	assert.equal(invalidArgs.json.code, "invalid_params");
	const foreign = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId }, OTHER);
	assert.equal(foreign.status, 409);
	assert.equal(foreign.json.ok, false);
	assert.equal(foreign.json.code, "session_in_use");
	const unauthorizedSub = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId }, SUB);
	assert.equal(unauthorizedSub.status, 409);
	assert.notEqual(unauthorizedSub.json.ok, true);
	const noSessionRead = await post(port, "/plan", { op: "audit_mesh", args: {} }, OTHER);
	assert.equal(noSessionRead.status, 503);
	assert.equal(noSessionRead.json.ok, false);
	assert.equal(noSessionRead.json.code, "session_unavailable");
	const sessionReadDry = await post(port, "/plan", { op: "animation_report", args: { dry_run: true } }, OTHER);
	assert.equal(sessionReadDry.status, 503);
	assert.equal(sessionReadDry.json.ok, false);
	assert.equal(addon.executes.length, 0);
	let previousWrites = addon.executes.length;
	for (const row of coverage.ops.filter((item) => item.status === "delivered" && item.route.kind === "dispatch")) {
		const behavior = manifest.fixtures[row.fixture];
		current = () => structuredClone(behavior.response);
		const response = await post(port, "/plan", { op: row.full_name, args: behavior.args, sessionId });
		assert.equal(response.status, 200, row.full_name);
		assert.equal(response.json.ok, true, row.full_name);
		assert.equal(response.json.op, row.full_name);
		assert.deepEqual(response.json.result, behavior.response);
		assert.equal(addon.executes.length, previousWrites + 1);
		previousWrites += 1;
		const code = addon.executes.at(-1).code;
		assert.match(code, /_pi_op_boot\.invoke/);
		assert.ok(code.includes(`K.api(${JSON.stringify(row.route.address)})["dispatch"](${JSON.stringify(row.route.sub_op)}, `), row.full_name);
		assert.ok(code.includes(JSON.stringify(JSON.stringify(behavior.args))));
		if (["shape_plan", "vehicle_sections", "human_spec"].includes(row.full_name)) {
			assert.ok(code.includes("_pi_op_kit.api = _pi_op_compat_api"));
			assert.ok(code.includes('"vehicle": "assembly.vehicle"'));
			assert.ok(code.includes('"img": "render.imgtools"'));
			assert.ok(code.includes('"gate": "workflow.gate"'));
			assert.ok(code.includes("if isinstance(address, str):"));
			assert.ok(code.includes("_pi_op_module._api = _pi_op_kit.api"));
		}
		if (row.full_name === "generator_save") assert.equal(code.includes("--python-use-system-env"), false);
		if (["generator_run", "generator_selftest"].includes(row.full_name)) {
			assert.equal(code.includes("--python-use-system-env"), true);
			assert.ok(code.includes(`${dirname(gateway.runtimePackageDir)}`));
		}
	}
	gateway.sessions.applyHumanPause("inst-op", true);
	const paused = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId });
	assert.equal(paused.status, 409);
	assert.equal(paused.json.ok, false);
	assert.match(paused.json.code, /human_paused|paused/);
	gateway.sessions.applyHumanPause("inst-op", false);
	current = () => ({ ok: false, error: "logical failure", actions: ["repair"] });
	const logical = await post(port, "/plan", { op: "fix_repair", args: { objects: ["P01"] }, sessionId });
	assert.equal(logical.status, 200);
	assert.equal(logical.json.ok, true);
	assert.equal(logical.json.result.ok, false);
	scriptedError = { error: "scripted timeout", code: "addon_timeout" };
	const beforeTimeout = addon.executes.length;
	const timeout = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId });
	assert.equal(timeout.json.ok, false);
	assert.equal(timeout.json.code, "addon_timeout");
	assert.equal(addon.executes.length, beforeTimeout + 1);
});

test("live Gateway routes loop, opt and preset with canned addon receipts and structured errors", async () => {
	const paths = fixture("extensions");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const addon = await connectScriptedAddon(gateway, (params) => {
		if (params.code.includes("kernel.runner")) {
			if (params.code.includes('["status"](2, 0)')) return { value: { ok: true, running: false, i: 7, fixture: "loop-status" } };
			if (params.code.includes('["board"](3, False)')) return { value: { ok: true, best: { score: 2 }, board: [1, 2], fixture: "loop-board" } };
			if (params.code.includes('["start"]')) return { value: { ok: true, started: true, fixture: "loop-start" } };
			return { value: { ok: true, fixture: "loop-other" } };
		}
		if (params.code.includes("render.perf")) {
			if (params.code.includes('"opt_analyze"')) return { value: { ok: true, candidates: [{ suggested_keep: 0.6 }], fixture: "opt-analyze" } };
			return { value: { ok: true, joined: 2, fixture: "opt-join" } };
		}
		if (params.code.includes("workflow.presets")) {
			if (params.code.includes('"save"')) return { value: { ok: true, name: "r", keys: 2, fixture: "preset-save" } };
			if (params.code.includes('"apply"')) return { value: { ok: true, result: { applied: [1], skipped: [], errors: [] } } };
			return { value: { ok: true, count: 1, presets: [{ name: "r", kind: "material", keys: 2 }], dir: "/presets", fixture: "preset-list" } };
		}
		return { error: "unexpected module" };
	});
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const sessionId = attached.session.id;
	const noCaller = await post(port, "/loop", { op: "status" }, null);
	assert.equal(noCaller.status, 400);
	assert.equal(noCaller.json.code, "caller_identity_required");
	const loopStatus = await post(port, "/loop", { op: "status", target: "gui", history: 2, board: 0 });
	assert.equal(loopStatus.status, 200);
	assert.equal(loopStatus.json.ok, true);
	assert.equal(loopStatus.json.result.running, false);
	assert.match(addon.executes.at(-1).code, /K\.api\("kernel\.runner"\)\["status"\]\(2, 0\)/);
	const loopBoard = await post(port, "/loop", { op: "board", target: "gui", limit: 3, groups: false });
	assert.equal(loopBoard.status, 200);
	assert.equal(loopBoard.json.result.fixture, "loop-board");
	assert.match(addon.executes.at(-1).code, /\["board"\]\(3, False\)/);
	const loopStart = await post(port, "/loop", { op: "start", spec: { iterations: 12, minimize: true }, sessionId });
	assert.equal(loopStart.status, 200);
	assert.equal(loopStart.json.result.started, true);
	assert.match(addon.executes.at(-1).code, /\["start"\]\(_pi_op_json\.loads\(/);
	assert.ok(addon.executes.at(-1).code.includes("{\\\"iterations\\\":12,\\\"minimize\\\":true}"));
	const loopHelp = await post(port, "/loop", { op: "help", sessionId });
	assert.equal(loopHelp.status, 200);
	assert.match(addon.executes.at(-1).code, /\["help"\]\(\)/);
	const loopWorker = await post(port, "/loop", { op: "status", target: "session", session: "worker-a" });
	assert.equal(loopWorker.status, 503);
	assert.equal(loopWorker.json.code, "worker_unavailable");
	const loopBadTarget = await post(port, "/loop", { op: "status", target: "planet" });
	assert.equal(loopBadTarget.status, 400);
	assert.equal(loopBadTarget.json.code, "invalid_params");
	const loopBadOp = await post(port, "/loop", { op: "explode" });
	assert.equal(loopBadOp.status, 400);
	assert.equal(loopBadOp.json.code, "invalid_params");
	const loopForeignWrite = await post(port, "/loop", { op: "start", target: "gui", spec: {} }, OTHER);
	assert.equal(loopForeignWrite.status, 503);
	assert.equal(loopForeignWrite.json.ok, false);
	const analyze = await post(port, "/opt", { op: "analyze", args: { objects: ["P01"] }, sessionId });
	assert.equal(analyze.status, 200);
	assert.equal(analyze.json.ok, true);
	assert.equal(analyze.json.result.fixture, "opt-analyze");
	assert.match(addon.executes.at(-1).code, /K\.api\("render\.perf"\)\["dispatch"\]\("opt_analyze"/);
	assert.ok(addon.executes.at(-1).code.includes("{\\\"objects\\\":[\\\"P01\\\"]}"));
	const analyzeDefault = await post(port, "/opt", { args: "{}", sessionId });
	assert.equal(analyzeDefault.json.ok, true);
	assert.equal(analyzeDefault.json.op, "opt_analyze");
	const join = await post(port, "/opt", { op: "opt_join", args: { objects: ["P01"] }, sessionId });
	assert.equal(join.status, 200);
	assert.equal(join.json.result.fixture, "opt-join");
	assert.match(addon.executes.at(-1).code, /\["dispatch"\]\("opt_join"/);
	const optHelp = await post(port, "/opt", { op: "help" }, OTHER);
	assert.equal(optHelp.status, 200);
	assert.equal(optHelp.json.ok, true);
	assert.match(optHelp.json.result, /^OPT help/);
	const optBadOp = await post(port, "/opt", { op: "boil" });
	assert.equal(optBadOp.status, 400);
	const optForeignJoin = await post(port, "/opt", { op: "join", args: {} }, OTHER);
	assert.equal(optForeignJoin.status, 503);
	const optNoSessionAnalyze = await post(port, "/opt", { op: "analyze", args: {} }, OTHER);
	assert.equal(optNoSessionAnalyze.status, 503);
	const presetList = await post(port, "/preset", { op: "list" });
	assert.equal(presetList.status, 200);
	assert.equal(presetList.json.ok, true);
	assert.equal(presetList.json.result.fixture, "preset-list");
	assert.match(addon.executes.at(-1).code, /K\.api\("workflow\.presets"\)\["dispatch"\]\("list"/);
	const presetSave = await post(port, "/preset", { op: "save", args: { name: "r", tags: "a,b", targets: "MAT:x", data: { Roughness: 0.4 }, overwrite: false }, sessionId });
	assert.equal(presetSave.status, 200);
	assert.equal(presetSave.json.result.fixture, "preset-save");
	const saveCode = addon.executes.at(-1).code;
	assert.match(saveCode, /\["dispatch"\]\("save"/);
	assert.ok(saveCode.includes("\\\"tags\\\":[\\\"a\\\",\\\"b\\\"]"));
	assert.ok(saveCode.includes("\\\"overwrite\\\":false"));
	const presetHelp = await post(port, "/preset", { op: "help" });
	assert.equal(presetHelp.status, 200);
	assert.equal(presetHelp.json.result.ok, true);
	const presetBad = await post(port, "/preset", { op: "save", args: { data: [1] } });
	assert.equal(presetBad.status, 400);
	assert.equal(presetBad.json.code, "invalid_params");
	const presetBadOp = await post(port, "/preset", { op: "brew" });
	assert.equal(presetBadOp.status, 400);
	const presetForeignWrite = await post(port, "/preset", { op: "save", args: { name: "x" } }, OTHER);
	assert.equal(presetForeignWrite.status, 503);
	const presetUnavailableList = await post(port, "/preset", { op: "list" }, OTHER);
	assert.equal(presetUnavailableList.status, 503);
});

test("live Gateway returns structured host-local and transport failures without false success", async () => {
	const paths = fixture("failures");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	const addon = await connectScriptedAddon(gateway, () => ({ error: "synthetic transport failure", code: "addon_error" }));
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	const sessionId = attached.session.id;
	const vision = await post(port, "/plan", { op: "vision_status", args: {} });
	assert.equal(vision.status, 200);
	assert.equal(vision.json.ok, true);
	assert.equal(vision.json.result.ok, true);
	assert.equal(vision.json.result.install, null);
	assert.equal(vision.json.result.worker.state, "stopped");
	const visionWorker = await post(port, "/plan", { op: "vision_analyze", args: { path: "missing.png" } });
	assert.equal(visionWorker.status, 503);
	assert.equal(visionWorker.json.ok, false);
	assert.equal(visionWorker.json.code, "vision_unavailable");
	assert.equal(visionWorker.json.retryable, false);
	const ext = await post(port, "/plan", { op: "gltf_validate", args: { path: "missing.glb" } });
	assert.equal(ext.status, 200);
	assert.equal(ext.json.ok, true);
	assert.equal(ext.json.op, "gltf_validate");
	assert.equal(ext.json.result.ok, false);
	assert.equal(ext.json.result.code, "validator_unavailable");
	assert.equal(ext.json.result.installed, false);
	assert.equal(ext.json.result.tool, "gltf-validator");
	assert.equal(ext.json.result.path, "missing.glb");
	assert.equal(ext.json.result.tried.length, 1);
	assert.match(ext.json.result.install, /gltf-validator/);
	const searchArgs = {
		objective: "aabb_err",
		params: { dx_mm: { values: [1, 2] } },
		target: "Cube",
		target_size: [10, 20, 30],
		measure: 'ns["score"] = 0.5',
		iterations: 2,
		budget_ms: 1000,
	};
	const orchestration = await post(port, "/plan", { op: "shape_search", args: { ...searchArgs, dry_run: false }, sessionId });
	assert.equal(orchestration.status, 200);
	assert.equal(orchestration.json.ok, true);
	assert.equal(orchestration.json.result.ok, false);
	assert.equal(orchestration.json.result.stage, "start");
	assert.match(orchestration.json.result.error, /addon_error|synthetic transport failure/);
	assert.match(orchestration.json.result.hint, /stop/);
	const executesBeforeDry = addon.executes.length;
	const topLevelDry = await post(port, "/plan", { op: "shape_search", dry_run: true, args: searchArgs, sessionId });
	assert.equal(topLevelDry.status, 200);
	assert.equal(topLevelDry.json.ok, true);
	assert.equal(topLevelDry.json.result.dry_run, true);
	assert.equal(topLevelDry.json.result.ok, true);
	assert.equal(topLevelDry.json.result.spec_echo.strategy, "grid");
	assert.equal(addon.executes.length, executesBeforeDry);
	const drySearch = await post(port, "/plan", { op: "shape_search", args: { ...searchArgs, dry_run: true }, sessionId });
	assert.equal(drySearch.json.ok, true);
	assert.equal(drySearch.json.result.dry_run, true);
	assert.equal(drySearch.json.result.ok, true);
	assert.equal(addon.executes.length, executesBeforeDry);
	const addonFailure = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId });
	assert.equal(addonFailure.json.ok, false);
	assert.equal(addonFailure.json.code, "addon_error");
	assert.equal(addonFailure.status, 502);
	const addonFailureLoop = await post(port, "/loop", { op: "status", sessionId });
	assert.equal(addonFailureLoop.json.ok, false);
	assert.equal(addonFailureLoop.json.code, "addon_error");
	assert.equal(addonFailureLoop.status, 502);
	const gatewayStillHealthy = await post(port, "/plan", { op: "catalog", args: {} });
	assert.equal(gatewayStillHealthy.status, 200, JSON.stringify(gatewayStillHealthy.json));
	assert.equal(gatewayStillHealthy.json.ok, true);
});

test("live Gateway rejects ambiguous sessions, ignores narrow-scope bypasses and redacts transport errors", async () => {
	const paths = fixture("scope-safety");
	const gateway = makeGateway(paths);
	await gateway.start();
	const port = gateway.port;
	let scriptedError = null;
	const first = await connectScriptedAddon(gateway, () => {
		if (scriptedError) return scriptedError;
		return { value: { ok: true, which: "first" } };
	});
	const second = await connectScriptedAddon(gateway, () => ({ value: { ok: true, which: "second" } }), "inst-op-two");
	const firstSession = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	const secondSession = gateway.sessions.attach(MAIN, { instanceId: "inst-op-two" });
	assert.equal(firstSession.ok, true);
	assert.equal(secondSession.ok, true);
	assert.equal(gateway.listInstances().filter((instance) => instance.ready).length, 2);
	const ambiguousPlan = await post(port, "/plan", { op: "fix_repair", args: {} }, MAIN);
	assert.equal(ambiguousPlan.status, 409);
	assert.equal(ambiguousPlan.json.ok, false);
	assert.equal(ambiguousPlan.json.code, "session_ambiguous");
	assert.equal(ambiguousPlan.json.evidence.sessions.length, 2);
	const ambiguousLoop = await post(port, "/loop", { op: "status" }, MAIN);
	assert.equal(ambiguousLoop.status, 409);
	assert.equal(ambiguousLoop.json.code, "session_ambiguous");
	const ambiguousOpt = await post(port, "/opt", { op: "analyze", args: {} }, MAIN);
	assert.equal(ambiguousOpt.status, 409);
	assert.equal(ambiguousOpt.json.code, "session_ambiguous");
	assert.equal(first.executes.length + second.executes.length, 0);
	const explicit = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId: firstSession.session.id }, MAIN);
	assert.equal(explicit.status, 200);
	assert.equal(explicit.json.result.which, "first");
	assert.equal(first.executes.length, 1);
	assert.equal(second.executes.length, 0);
	const CHILD = { ...SUB, sessionId: MAIN.sessionId };
	const subAttached = gateway.sessions.attach(CHILD, { instanceId: "inst-op" });
	assert.equal(subAttached.ok, true, JSON.stringify(subAttached));
	const granted = gateway.sessions.grant(MAIN, firstSession.session.id, ["collection:COL_Lights"], { agentId: CHILD.agentId });
	assert.equal(granted.ok, true);
	const denied = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId: firstSession.session.id }, CHILD);
	assert.equal(denied.status, 409);
	assert.equal(denied.json.code, "scope_required");
	assert.equal(first.executes.length, 1);
	const forged = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId: firstSession.session.id, write_scope: "collection:COL_Lights" }, CHILD);
	assert.equal(forged.status, 400);
	assert.equal(forged.json.ok, false);
	assert.equal(forged.json.code, "invalid_params");
	assert.match(forged.json.message, /write_scope=exclusive/);
	assert.equal(first.executes.length, 1);
	const revoked = gateway.sessions.revoke(MAIN, firstSession.session.id, granted.grant.id);
	assert.equal(revoked.ok, true);
	assert.deepEqual(revoked.revoked, [granted.grant.id]);
	scriptedError = { error: "upstream leaked sk-abcdefghijklmnop password=hunter2", code: "addon_error" };
	const failed = await post(port, "/plan", { op: "fix_repair", args: {}, sessionId: firstSession.session.id }, MAIN);
	assert.equal(failed.status, 502);
	assert.equal(failed.json.ok, false);
	assert.equal(JSON.stringify(failed.json).includes("sk-abcdefghijklmnop"), false);
	assert.equal(JSON.stringify(failed.json).includes("hunter2"), false);
	assert.match(failed.json.error, /\*\*\*/);
});

test("live Gateway bootstraps op runtime with host platform facts and mapped paths", async () => {
	const paths = fixture("runtime-env");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectScriptedAddon(gateway, () => ({ value: { ok: true } }));
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const response = await post(gateway.port, "/plan", { op: "fix_decimate", args: { objects: ["P01"] }, sessionId: attached.session.id });
	assert.equal(response.status, 200, JSON.stringify(response.json));
	const code = addon.executes.at(-1).code;
	const match = /_pi_op_boot\.invoke\(_pi_op_json\.loads\(("(?:\\.|[^"\\])*")\)/.exec(code);
	assert.ok(match, code.slice(0, 400));
	const payload = JSON.parse(JSON.parse(match[1]));
	assert.equal(payload.runtime_dir, dirname(gateway.runtimePackageDir));
	assert.equal(payload.win_tmp, gateway.paths.dirs.snapshots);
	assert.equal(payload.env.os, "macos");
	assert.equal(payload.env.home, paths.operatorHome);
	assert.equal(payload.env.distro, "Ubuntu");
	assert.equal(code.includes('"env":{}'), false);
});

test("shape_search validates declarative search specs and builds the Blender loop locally", async () => {
	const paths = fixture("shape-search-preview");
	const gateway = makeGateway(paths);
	await gateway.start();
	const base = {
		objective: "silhouette_iou",
		views: [{ from: [0, -6, 1], look_at: [0, 0, 0.5], lens: 50 }],
		ref: "/refs/side.png",
		apply: "ob.location.x = p['dx_mm'] / 1000.0\nbpy.context.view_layer.update()",
		params: { dx_mm: { min: -10, max: 10, step: 5 } },
		iterations: 12,
		top_k: 3,
		dry_run: true,
	};
	const preview = await gateway.planAction(MAIN, { op: "shape_search", args: base });
	assert.equal(preview.ok, true, JSON.stringify(preview));
	assert.equal(preview.result.ok, true);
	assert.equal(preview.result.dry_run, true);
	assert.equal(preview.result.spec_echo.objective, "silhouette_iou");
	assert.equal(preview.result.spec_echo.strategy, "grid");
	assert.equal(preview.result.spec_echo.combos, 5);
	assert.equal(preview.result.spec_echo.iterations, 5);
	assert.deepEqual(preview.result.spec_echo.param_names, ["dx_mm"]);
	assert.equal(preview.result.spec_echo.views, 1);
	assert.equal(preview.result.spec_echo.top_k, 3);
	assert.deepEqual(preview.result.warnings, []);
	const spec = preview.result.spec;
	assert.equal(spec.iterations, 5);
	assert.equal(spec.top_k, 3);
	assert.equal(spec.redraw_every, 0);
	assert.equal(spec.budget_ms, 30000);
	assert.match(spec.setup, /def apply\(p\):/);
	assert.match(spec.setup, /ob\.location\.x = p\['dx_mm'\] \/ 1000\.0/);
	assert.match(spec.setup, /bpy\.context\.view_layer\.update\(\)/);
	assert.match(spec.step, /_axes = \[\["dx_mm", \[-10, -5, 0, 5, 10\]\]\]/);
	assert.match(spec.step, /ns\["params"\] = _p/);
	assert.match(spec.measure, /apply\(ns\["params"\]\)/);
	assert.match(spec.measure, /render\.qc/);
	assert.match(spec.measure, /silhouette_iou/);
	assert.match(spec.measure, /\/refs\/side\.png/);
	for (const [args, fragment] of [
		[{ ...base, objective: "unknown" }, "objective 只支持"],
		[{ ...base, params: {} }, "params 必填"],
		[{ ...base, params: { dx: { min: 5, max: 1 } } }, "参数区间有问题"],
		[{ ...base, strategy: "anneal" }, "strategy 只支持"],
		[{ ...base, views: [], view: null }, "需要 view 或 views"],
		[{ ...base, ref: "" }, "需要 ref"],
		[{ ...base, apply: "", measure: "", objective: "aabb_err", target: "" }, "aabb_err 需要 target"],
		[{ ...base, apply: "", measure: "", objective: "aabb_err", target: "Body", target_size: [1, 2] }, "aabb_err 需要 target_size"],
		[{ ...base, apply: "" }, "渲染类目标需要 apply"],
	]) {
		const invalid = await gateway.planAction(MAIN, { op: "shape_search", args: { ...args, dry_run: true } });
		assert.equal(invalid.ok, true);
		assert.equal(invalid.result.ok, false);
		assert.equal(invalid.result.stage, "validate");
		assert.match(invalid.result.error, new RegExp(fragment));
		assert.match(invalid.result.skeleton, /shape_search/);
	}
	const aabb = await gateway.planAction(MAIN, { op: "shape_search", args: { objective: "aabb_err", target: "Body", target_size: [2, 3, 4], params: { sx: { values: [1, 2] }, sy: { min: 0, max: 1, integer: true } }, dry_run: true } });
	assert.equal(aabb.result.ok, true);
	assert.equal(aabb.result.spec_echo.strategy, "grid");
	assert.equal(aabb.result.spec_echo.combos, 20);
	assert.equal(aabb.result.spec_echo.iterations, 20);
	assert.match(aabb.result.spec.measure, /measure.*aabb_err/);
	assert.match(aabb.result.spec.measure, /Body/);
	assert.ok(aabb.result.warnings.some((line) => line.includes("只改 ns[\"params\"]")));
});

test("shape_search orchestrates loop start, status, board, export and best restore through Gateway", async () => {
	const paths = fixture("shape-search-run");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectScriptedAddon(gateway, (params) => {
		const code = params.code;
		if (code.includes("SEARCH_APPLIED")) return { raw: "noise\nSEARCH_APPLIED {\"ok\": true, \"params\": {\"dx_mm\": 5}}\n" };
		if (code.includes("kernel.runner") && code.includes('["start"]')) return { value: { ok: true, started: true } };
		if (code.includes("kernel.runner") && code.includes('["status"]')) return { value: { running: false, i: 5, tps: 42, elapsed_ms: 88, best: { params: { dx_mm: 5 }, score: 0.97 }, stop_reason: "grid_done", error: null } };
		if (code.includes("kernel.runner") && code.includes('["board"]')) return { value: { ok: true, best: { params: { dx_mm: 5 }, score: 0.97 }, board: [{ rank: 1, params: { dx_mm: 5 }, score: 0.97 }] } };
		if (code.includes("kernel.runner") && code.includes('["export"]')) return { value: { ok: true, path: "/out/best_fit.py" } };
		return { error: "unexpected execute", code: "unexpected_execute" };
	});
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const response = await post(gateway.port, "/plan", {
		op: "shape_search",
		sessionId: attached.session.id,
		args: {
			objective: "silhouette_iou",
			view: { from: [0, -6, 1], look_at: [0, 0, 0.5], lens: 50 },
			ref: "/refs/side.png",
			apply: "ob.location.x = p['dx_mm'] / 1000.0\nbpy.context.view_layer.update()",
			params: { dx_mm: { min: -10, max: 10, step: 5 } },
			iterations: 5,
			top_k: 2,
			export: "/out/best_fit.py",
		},
	});
	assert.equal(response.status, 200, JSON.stringify(response.json));
	assert.equal(response.json.ok, true);
	assert.equal(response.json.result.ok, true);
	assert.equal(response.json.result.stop_reason, "grid_done");
	assert.equal(response.json.result.timed_out, false);
	assert.equal(response.json.result.iterations_done, 5);
	assert.equal(response.json.result.tps, 42);
	assert.equal(response.json.result.elapsed_ms, 88);
	assert.deepEqual(response.json.result.best.params, { dx_mm: 5 });
	assert.deepEqual(response.json.result.board, [{ rank: 1, params: { dx_mm: 5 }, score: 0.97 }]);
	assert.deepEqual(response.json.result.applied, { ok: true, params: { dx_mm: 5 } });
	assert.deepEqual(response.json.result.exported, { ok: true, path: "/out/best_fit.py" });
	assert.equal(response.json.result.spec_echo.top_k, 2);
	for (const fragment of ["复核", "必要不充分"]) assert.ok(response.json.result.next_steps.some((line) => line.includes(fragment)), fragment);
	assert.equal(addon.executes.length, 5);
	const [start, status, board, exported, applyRun] = addon.executes.map((entry) => entry.code);
	assert.match(start, /_pi_op_boot\.invoke/);
	assert.ok(start.includes('\\"os\\":\\"macos\\"'));
	assert.match(start, /K\.api\("kernel\.runner"\)\["start"\]/);
	assert.ok(start.includes('\\"iterations\\":5'));
	assert.match(status, /K\.api\("kernel\.runner"\)\["status"\]\(8, 0\)/);
	assert.match(board, /K\.api\("kernel\.runner"\)\["board"\]\(2, False\)/);
	assert.match(applyRun, /apply\(\{"dx_mm": 5\}\)/);
	assert.match(applyRun, /SEARCH_APPLIED/);
	assert.match(exported, /\/out\/best_fit\.py/);
	assert.match(exported, /shape_search silhouette_iou/);
});

test("live Gateway exposes the bundled runtime to generator_run fresh Blender processes", async () => {
	const paths = fixture("generator-runtime");
	const gateway = makeGateway(paths);
	await gateway.start();
	const addon = await connectScriptedAddon(gateway, () => ({ value: { ok: true, verdict: "supported", objects: 3 } }));
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	assert.equal(attached.ok, true);
	const response = await post(gateway.port, "/plan", { op: "generator_run", args: { name: "sprocket", args: { n: 3 }, expect: { objects: 3 } }, sessionId: attached.session.id });
	assert.equal(response.status, 200, JSON.stringify(response.json));
	const code = addon.executes.at(-1).code;
	assert.ok(code.includes("--python-use-system-env"));
	assert.ok(code.includes("PYTHONPATH"));
	assert.ok(code.includes(JSON.stringify(dirname(gateway.runtimePackageDir))));
	assert.match(code, /K\.api\("geometry\.generator"\)\["dispatch"\]\("run"/);
	assert.match(code, /subprocess/);
});

test("shape_search reports start failures and wait timeouts without claiming a best result", async () => {
	const args = {
		objective: "silhouette_iou",
		ref: "refs/side.png",
		view: { from: [0, -6, 1], look_at: [0, 0, 0.5], lens: 50 },
		apply: "ob.location.y = p['dy_mm'] / 1000.0\nbpy.context.view_layer.update()",
		params: { dy_mm: { min: -10, max: 10, step: 5 } },
		iterations: 3,
		budget_ms: 5000,
		wait_ms: 5000,
	};
	const parse = parseShapeSearchPayload(args);
	assert.equal(parse.ok, true);
	assert.equal(parse.input.strategy.strategy, "random");
	assert.equal(parse.input.strategy.iterations, 3);
	const startFailed = await runShapeSearch(args, {
		loopStart: async () => ({ ok: false, error: "loop already running" }),
	});
	assert.equal(startFailed.ok, false);
	assert.equal(startFailed.stage, "start");
	assert.equal(startFailed.error, "loop already running");
	assert.equal(startFailed.spec_echo.iterations, 3);
	assert.match(startFailed.hint, /op="status"/);
	let clock = 0;
	let stops = 0;
	let sleeps = 0;
	let polls = 0;
	let stopped = false;
	const timedOut = await runShapeSearch(args, {
		loopStart: async () => ({ ok: true }),
		loopStatus: async () => {
			polls += 1;
			return { running: !stopped, i: 1, tps: 2, elapsed_ms: Math.min(clock, 800), best: null };
		},
		loopStop: async () => {
			stops += 1;
			stopped = true;
			return { ok: true };
		},
		loopBoard: async () => ({ best: null, board: [] }),
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
			sleeps += 1;
		},
	});
	assert.equal(timedOut.ok, false);
	assert.equal(timedOut.timed_out, true);
	assert.equal(timedOut.stop_reason, "wait_timeout");
	assert.equal(timedOut.iterations_done, 1);
	assert.equal(timedOut.best, null);
	assert.equal(stops, 1);
	assert.equal(sleeps, 18);
	assert.equal(polls, 19);
	assert.equal(timedOut.elapsed_ms, 800);
	assert.ok(timedOut.next_steps.some((line) => line.includes("wait_ms")));
});

test("shape_search keeps nested setup and apply indentation when normalizing generated Python", () => {
	const payload = {
		objective: "aabb_err",
		target: "Cube",
		target_size: [1, 2, 3],
		params: { dx_mm: { values: [0, 1] } },
		setup: "    import bpy\n    for i in range(2):\n        if i:\n            bpy.context.scene['fixture_i'] = i\n",
		apply: "        if p['dx_mm'] > 0:\n            ob.location.x = p['dx_mm'] / 1000.0\n        else:\n            for i in range(1):\n                ob.location.x = 0\n",
		measure: 'ns["score"] = 0.5',
	};
	const parsed = parseShapeSearchPayload(payload);
	assert.equal(parsed.ok, true);
	const { setupSrc, spec, specEcho } = buildShapeSearchPlan(parsed.input);
	assert.equal(spec.setup, setupSrc);
	assert.equal(setupSrc, [
		"import bpy",
		"import math",
		"import random",
		"import bpy",
		"for i in range(2):",
		"    if i:",
		"        bpy.context.scene['fixture_i'] = i",
		"",
		"def apply(p):",
		"    if p['dx_mm'] > 0:",
		"        ob.location.x = p['dx_mm'] / 1000.0",
		"    else:",
		"        for i in range(1):",
		"            ob.location.x = 0",
		"",
		"",
	].join("\n"));
	assert.equal(spec.measure, 'apply(ns["params"])\nns["score"] = 0.5\n');
	assert.equal(specEcho.strategy, "grid");
	const compiled = spawnSync("python3", ["-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: setupSrc, encoding: "utf8" });
	assert.equal(compiled.error, undefined);
	assert.equal(compiled.status, 0, compiled.stderr);
});

test("shape_search public skeleton generates syntactically valid Python through the normalizer", () => {
	const encodedApply = /apply:("(?:\\.|[^"\\])*")/.exec(SHAPE_SEARCH_SKELETON);
	assert.ok(encodedApply);
	const apply = JSON.parse(encodedApply[1]);
	assert.equal(apply.split("\n").length, 3);
	const parsed = parseShapeSearchPayload({ objective: "silhouette_iou", ref: "reference.png", view: { from: [0, -6, 1] }, apply, params: { dy_mm: { values: [0] }, dz_mm: { values: [0] } }, iterations: 2 });
	assert.equal(parsed.ok, true);
	const { setupSrc } = buildShapeSearchPlan(parsed.input);
	assert.ok(setupSrc.includes([
		"def apply(p):",
		"    ob.location.y = p['dy_mm']/1000.0",
		"    ob.location.z = p['dz_mm']/1000.0",
		"    bpy.context.view_layer.update()",
		"",
	].join("\n")));
	const compiled = spawnSync("python3", ["-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: setupSrc, encoding: "utf8" });
	assert.equal(compiled.error, undefined);
	assert.equal(compiled.status, 0, compiled.stderr);
});
