import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
	assert.deepEqual(OP_POLICY.readOnlyOps, policy.readOnlyOps);
	assert.deepEqual(OP_POLICY.hostLocalOps, policy.hostLocalOps);
	assert.deepEqual(OP_POLICY.sessionReadOps, policy.sessionReadOps);
	assert.deepEqual(OP_POLICY.sessionFreeOps, policy.sessionFreeOps);
	assert.equal(OP_POLICY.readOnlyOps.length, 98);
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
		assert.equal(entry.caps.readOnly, policy.readOnlyOps.includes(entry.fullName) || policy.hostLocalOps.includes(entry.fullName) || policy.sessionFreeOps.includes(entry.fullName));
		assert.equal(entry.caps.hostLocal, policy.hostLocalOps.includes(entry.fullName));
		assert.equal(entry.caps.sessionRead, policy.sessionReadOps.includes(entry.fullName));
		assert.equal(entry.caps.sessionFree, policy.sessionFreeOps.includes(entry.fullName));
		assert.equal(entry.caps.write, !entry.caps.readOnly && !entry.caps.sessionRead);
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
		assert.ok([14, 15, 16].includes(row.owner_ticket));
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
			assert.equal(row.owner_ticket, 14);
			assert.equal(typeof row.fixture, "string");
			const behavior = fixtures.fixtures[row.fixture];
			assert.ok(behavior, `${row.full_name} requires a behavioral fixture`);
			assert.equal(behavior.op, row.full_name);
			assert.equal(behavior.family, row.family);
			assert.equal(typeof behavior.action, "string");
			assert.equal(behavior.route.address, entry.route.address);
			assert.equal(behavior.route.sub_op, entry.route.subOp);
			assert.equal(behavior.route.timeout_ms, entry.route.timeoutMs);
			assert.equal(typeof behavior.response, "object");
			assert.equal(behavior.expect.verdict === null || typeof behavior.expect.verdict === "string", true);
			delivered.push(row);
		} else {
			assert.equal(row.status, "pending");
			assert.notEqual(row.owner_ticket, 14);
			assert.equal(row.fixture, null);
		}
	}
	assert.equal(coverage.counts.delivered, delivered.length);
	assert.equal(delivered.length, 4);
	assert.deepEqual(delivered.map((row) => row.full_name).sort(), ["fix_decimate", "fix_help", "fix_repair", "fix_selftest"]);
	assert.equal(Object.keys(fixtures.fixtures).length, delivered.length);
	const ownerCounts = { 14: 0, 15: 0, 16: 0 };
	for (const row of coverage.ops) ownerCounts[row.owner_ticket] += 1;
	assert.deepEqual(coverage.counts.by_owner_ticket, ownerCounts);
	assert.ok(ownerCounts[15] > 0 && ownerCounts[16] > 0);
	for (const ticket of [14, 15, 16]) assert.ok(coverage.tickets[ticket].title.length > 0);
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

test("delivered vertical family fixtures exercise every manifest entry through blender_op", async () => {
	const coverage = JSON.parse(readFileSync(join(assetRoot, "op-coverage.json"), "utf8"));
	const manifest = JSON.parse(readFileSync(join(assetRoot, "op-fixtures.json"), "utf8"));
	const delivered = coverage.ops.filter((row) => row.status === "delivered");
	assert.equal(delivered.length, 4);
	for (const row of delivered) {
		const behavior = manifest.fixtures[row.fixture];
		const h = fakeGateway({ planAction: (_caller, body) => ({ ok: true, op: body.op, result: structuredClone(behavior.response) }) });
		const result = await h.run({ op: row.full_name, args: JSON.stringify(behavior.args) });
		assert.equal(result.isError, behavior.expect.isError, row.full_name);
		assert.equal(result.details.ok, true, row.full_name);
		assert.equal(result.details.action, behavior.action);
		assert.equal(result.details.op, row.full_name);
		assert.equal(result.details.envelope.op, row.full_name);
		assert.equal(result.details.envelope.contract, "receipt.v2");
		assert.equal(result.details.envelope.verdict, behavior.expect.verdict, row.full_name);
		assert.deepEqual(h.calls[0].body.args, behavior.args);
		assert.match(result.content[0].text, new RegExp(`^OP ${row.full_name} ok`));
	}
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
		addon.send({ status: "success", result: { executed: true, result: `LOOP ${JSON.stringify(outcome?.value ?? { ok: true })}` }, requestId: message.requestId });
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
	for (const row of coverage.ops.filter((item) => item.status === "delivered")) {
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
		assert.match(code, /K\.api\("geometry\.mesh_fix"\)\["dispatch"\]/);
		assert.ok(code.includes(JSON.stringify(row.op)));
		assert.ok(code.includes(JSON.stringify(JSON.stringify(behavior.args))));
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
	await connectScriptedAddon(gateway, () => ({ error: "synthetic transport failure", code: "addon_error" }));
	const attached = gateway.sessions.attach(MAIN, { instanceId: "inst-op" });
	const sessionId = attached.session.id;
	const vision = await post(port, "/plan", { op: "vision_status", args: {} });
	assert.equal(vision.status, 503);
	assert.equal(vision.json.ok, false);
	assert.equal(vision.json.code, "vision_unavailable");
	assert.equal(vision.json.retryable, false);
	const ext = await post(port, "/plan", { op: "gltf_validate", args: {} });
	assert.equal(ext.status, 503);
	assert.equal(ext.json.ok, false);
	assert.equal(ext.json.code, "host_local_unavailable");
	const orchestration = await post(port, "/plan", { op: "shape_search", args: { dry_run: false }, sessionId });
	assert.equal(orchestration.status, 503);
	assert.equal(orchestration.json.ok, false);
	assert.equal(orchestration.json.code, "orchestration_unavailable");
	const drySearch = await post(port, "/plan", { op: "shape_search", args: { dry_run: true }, sessionId });
	assert.equal(drySearch.json.ok, true);
	assert.equal(drySearch.json.result.dry_run, true);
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
