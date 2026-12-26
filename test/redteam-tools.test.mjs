import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RedteamStore } from "../assets/redteam-store.mjs";
import {
	REDTEAM_TOOL_CATALOG,
	REDTEAM_TOOL_NAMES,
	createRedteamToolDefinitions,
	registerRedteamTools,
} from "../assets/redteam-tools.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");
const REFERENCE_TOOLS = join(
	dirname(ROOT),
	"dsh-agent",
	"third-party",
	"dsh-purge-community",
	"lib",
	"redteam",
	"tools.js",
);

const EXPECTED_NAMES = [
	"redteam_engagement_open",
	"redteam_session_bind",
	"redteam_session_info",
	"redteam_preflight",
	"redteam_agent_slot",
	"redteam_asset_add",
	"redteam_asset_link",
	"redteam_asset_query",
	"redteam_asset_get",
	"redteam_asset_stats",
	"redteam_asset_graph",
	"redteam_role_prompt",
	"redteam_roles",
	"redteam_asset_test",
	"redteam_vuln_add",
	"redteam_vuln_query",
	"redteam_vuln_update",
	"redteam_credential_add",
	"redteam_shot_add",
	"redteam_shot_list",
	"redteam_shot_delete",
	"redteam_credential_list",
	"redteam_access_add",
	"redteam_access_list",
	"redteam_role_prompt_reset",
	"redteam_sessions",
	"redteam_webshell_add",
	"redteam_webshell_list",
	"redteam_webshell_update",
	"redteam_tunnel_add",
	"redteam_tunnel_list",
	"redteam_tunnel_update",
	"redteam_session_check",
	"redteam_attack_path",
	"redteam_web_list",
	"redteam_domain_index",
	"redteam_score_list",
	"redteam_score_hit",
	"redteam_score_point_save",
	"redteam_asset_assess",
	"redteam_http_evidence_add",
	"redteam_chain_add",
	"redteam_chain",
	"redteam_attack_file_add",
	"redteam_attack_file_list",
	"redteam_report_targets",
	"redteam_attack_chain",
	"redteam_score_report",
	"redteam_report",
	"redteam_evidence_record",
	"redteam_evidence_verify",
	"redteam_evidence_upgrade",
	"redteam_evidence_list",
	"redteam_unverified_count",
	"redteam_unknown_record",
	"redteam_unknown_resolve",
	"redteam_unknown_list",
	"redteam_poc_search",
	"redteam_poc_get",
	"redteam_poc_add",
	"redteam_poc_list",
	"redteam_poc_update",
	"redteam_poc_use",
	"redteam_asset_timeline",
];

const PROCESS_NAMES = [
	"redteam_engagement_open",
	"redteam_session_bind",
	"redteam_session_info",
	"redteam_preflight",
	"redteam_agent_slot",
	"redteam_role_prompt",
	"redteam_roles",
	"redteam_role_prompt_reset",
	"redteam_session_check",
];

function fixture(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-tools-${label}-`));
	const agentDir = join(dir, "pi-home", "pi-jailbreak");
	mkdirSync(agentDir, { recursive: true });
	const store = new RedteamStore({ agentDir });
	t.after(() => {
		try {
			store.close();
		} finally {
			const cleaned = spawnSync(TRASH, [dir], {
				encoding: "utf8",
				timeout: 30000,
				env: { PATH: process.env.PATH, HOME: process.env.HOME },
			});
			assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
		}
	});
	return { dir, agentDir, store };
}

function resultOf(toolResult) {
	assert.ok(Array.isArray(toolResult.content));
	assert.equal(toolResult.content[0].type, "text");
	return JSON.parse(toolResult.content[0].text);
}

test("catalog keeps every reference tool name and marks all sixty-four implemented", () => {
	assert.deepEqual(REDTEAM_TOOL_NAMES, EXPECTED_NAMES);
	assert.equal(new Set(REDTEAM_TOOL_NAMES).size, 64);
	assert.equal(REDTEAM_TOOL_CATALOG.total, 64);
	assert.deepEqual(REDTEAM_TOOL_CATALOG.tools.map((tool) => tool.name), EXPECTED_NAMES);
	const pending = REDTEAM_TOOL_CATALOG.tools.filter((tool) => tool.coverage === "pending");
	assert.deepEqual(pending, []);
	assert.equal(REDTEAM_TOOL_CATALOG.implemented, 64);
	assert.equal(REDTEAM_TOOL_CATALOG.pending, 0);
	const implemented = REDTEAM_TOOL_CATALOG.tools.filter((tool) => tool.coverage === "implemented");
	assert.equal(implemented.length, 64);
	assert.equal(implemented.filter((tool) => tool.ticket === 22).length, 55);
	assert.equal(implemented.filter((tool) => tool.ticket === 23).length, 9);
	assert.deepEqual(implemented.filter((tool) => tool.ticket === 23).map((tool) => tool.name), PROCESS_NAMES);
});

test("catalog names and count match the pinned reference source when it is present", {
	skip: !existsSync(REFERENCE_TOOLS),
}, () => {
	const source = readFileSync(REFERENCE_TOOLS, "utf8");
	const referenceNames = [...source.matchAll(/name: '(redteam_[a-z0-9_]+)'/g)].map((match) => match[1]);
	assert.equal(referenceNames.length, 64);
	assert.deepEqual(REDTEAM_TOOL_CATALOG.tools.map((tool) => tool.name), referenceNames);
	assert.equal(REDTEAM_TOOL_CATALOG.reference.commit, "1ef536a6df80e09db1d488bc5b5dd37a0c36548c");
});

test("coverage manifest schemas are closed object schemas with required and nested fields preserved", () => {
	for (const tool of REDTEAM_TOOL_CATALOG.tools) {
		assert.match(tool.name, /^redteam_[a-z0-9_]+$/);
		assert.equal(typeof tool.semantics, "string");
		assert.ok(tool.semantics.length > 10);
		assert.equal(tool.semantics.includes("undefined"), false);
		assert.equal(tool.schema.type, "object");
		assert.equal(typeof tool.schema.properties, "object");
		assert.equal(Array.isArray(tool.schema.required) || tool.schema.required === undefined, true);
		for (const property of Object.values(tool.schema.properties)) {
			assert.equal(typeof property.type, "string");
			assert.equal("required" in property, false);
		}
	}
	const byName = new Map(REDTEAM_TOOL_CATALOG.tools.map((tool) => [tool.name, tool]));
	const assetAdd = byName.get("redteam_asset_add").schema;
	assert.deepEqual(assetAdd.required, ["ip", "provenance"]);
	assert.equal(assetAdd.properties.ports.type, "array");
	assert.equal(assetAdd.properties.ports.items.type, "object");
	assert.deepEqual(assetAdd.properties.ports.items.required, ["port"]);
	assert.deepEqual(assetAdd.properties.names.items.required, ["name"]);
	const evidenceRecord = byName.get("redteam_evidence_record").schema;
	assert.deepEqual(evidenceRecord.required, ["operation", "result"]);
	assert.equal(evidenceRecord.properties.result.type, "object");
	assert.equal(evidenceRecord.properties.result.additionalProperties, true);
	const evidenceList = byName.get("redteam_evidence_list").schema;
	assert.equal(evidenceList.required, undefined);
});

test("implemented manifest schemas and semantics match the definitions exposed through pi", async (t) => {
	const { store } = fixture(t, "manifest-fidelity");
	const definitions = new Map(createRedteamToolDefinitions(store).map((definition) => [definition.name, definition]));
	const implemented = REDTEAM_TOOL_CATALOG.tools.filter((tool) => tool.coverage === "implemented");
	assert.equal(implemented.length, definitions.size);
	for (const entry of implemented) {
		const definition = definitions.get(entry.name);
		assert.ok(definition, `missing runtime tool ${entry.name}`);
		assert.deepEqual(entry.schema, definition.parameters, `schema mismatch for ${entry.name}`);
		assert.equal(entry.semantics, definition.description, `semantics mismatch for ${entry.name}`);
	}
});

test("pi factory registers all implemented tools and wraps reference results as pi tool results", async (t) => {
	const { store } = fixture(t, "factory");
	const id = store.openEngagement("Synthetic Tool Fixture", ["10.23.0.0/24"]).id;
	const definitions = createRedteamToolDefinitions(store);
	assert.equal(definitions.length, 64);
	assert.deepEqual(definitions.map((tool) => tool.name).sort(), [...EXPECTED_NAMES].sort());
	for (const tool of definitions) {
		assert.equal(typeof tool.execute, "function");
		assert.equal(tool.parameters.type, "object");
		assert.equal(typeof tool.parameters.properties, "object");
	}
	const pi = { registerTool(tool) { this.registered.push(tool); }, registered: [] };
	const registered = registerRedteamTools(pi, store);
	assert.deepEqual(registered, definitions.map((tool) => tool.name));
	assert.equal(pi.registered.length, 64);
	const tools = new Map(registered.map((name) => [name, pi.registered.find((tool) => tool.name === name)]));
	const added = await tools.get("redteam_asset_add").execute(
		"synthetic-call-1",
		{
			engagement: id,
			ip: "10.23.0.5",
			provenance: "passive",
			primary_name: "portal.synthetic.internal",
			names: [{ name: "portal.synthetic.internal", kind: "domain" }],
			ports: [{ port: 8080, proto: "tcp", service: "http", product: "synthetic-web", version: "1.0" }],
		},
		undefined,
		undefined,
		{ cwd: ROOT },
	);
	assert.equal(added.isError, undefined);
	assert.equal(added.details.ok, true);
	assert.equal(resultOf(added).ok, true);
	const queried = await tools.get("redteam_asset_query").execute(
		"synthetic-call-2",
		{ engagement: id, q: "portal.synthetic.internal" },
		undefined,
		undefined,
		{ cwd: ROOT },
	);
	assert.equal(queried.details.ok, true);
	assert.equal(resultOf(queried).items.some((asset) => asset.ip === "10.23.0.5"), true);
	const failed = await tools.get("redteam_asset_get").execute(
		"synthetic-call-3",
		{ engagement: id, id: 999999 },
		undefined,
		undefined,
		{ cwd: ROOT },
	);
	assert.equal(failed.isError, true);
	assert.equal(failed.details.ok, false);
});

test("evidence ledger tools are live through the pi adapter", async (t) => {
	const { store } = fixture(t, "evidence-tools");
	const id = store.openEngagement("Evidence Tool Fixture", ["10.24.0.0/24"]).id;
	const tools = new Map(createRedteamToolDefinitions(store).map((tool) => [tool.name, tool]));
	const recorded = await tools.get("redteam_evidence_record").execute(
		"evidence-1",
		{
			engagement: id,
			operation: "synthetic_probe",
			parameters: { fixture: "alpha" },
			result: { observed: "fixture-output" },
			confidence: "observed",
		},
		undefined,
		undefined,
		{},
	);
	assert.equal(recorded.details.ok, true);
	assert.match(recorded.details.ev_id, /^ev_[0-9a-f]{64}$/);
	const listed = await tools.get("redteam_evidence_list").execute(
		"evidence-2",
		{ engagement: id, operation: "synthetic_probe" },
		undefined,
		undefined,
		{},
	);
	assert.equal(listed.details.items.length, 1);
	const verified = await tools.get("redteam_evidence_verify").execute(
		"evidence-verify",
		{
			engagement: id,
			operation: "synthetic_probe",
			parameters: { fixture: "alpha" },
			result: { observed: "fixture-output" },
			confidence: "observed",
		},
		undefined,
		undefined,
		{},
	);
	assert.equal(verified.details.ok, true);
	assert.equal(verified.details.matched, true);
	const claim = await tools.get("redteam_evidence_record").execute(
		"evidence-claim",
		{
			engagement: id,
			operation: "synthetic_claim",
			result: { reported: "fixture-claim" },
			confidence: "claimed",
			authority: "subagent-report",
			source_agent: "synthetic-exploit-role",
		},
		undefined,
		undefined,
		{},
	);
	assert.equal(claim.details.ok, true);
	const unverified = await tools.get("redteam_unverified_count").execute(
		"evidence-unverified",
		{ engagement: id },
		undefined,
		undefined,
		{},
	);
	assert.equal(unverified.details.unverified_count, 1);
	const upgraded = await tools.get("redteam_evidence_upgrade").execute(
		"evidence-upgrade",
		{
			engagement: id,
			claimed_ev_id: claim.details.ev_id,
			verified_result: { measured: "fixture-observation" },
			verified_by: "synthetic-verifier",
		},
		undefined,
		undefined,
		{},
	);
	assert.equal(upgraded.details.ok, true);
	assert.match(upgraded.details.ev_id, /^ev_[0-9a-f]{64}$/);
	const cleared = await tools.get("redteam_unverified_count").execute(
		"evidence-cleared",
		{ engagement: id },
		undefined,
		undefined,
		{},
	);
	assert.equal(cleared.details.unverified_count, 0);
	const unknown = await tools.get("redteam_unknown_record").execute(
		"unknown-1",
		{ engagement: id, question: "is synthetic port 8080 exposed?", domain: "web" },
		undefined,
		undefined,
		{},
	);
	assert.equal(unknown.details.ok, true);
	const unknowns = await tools.get("redteam_unknown_list").execute(
		"unknown-2",
		{ engagement: id },
		undefined,
		undefined,
		{},
	);
	assert.equal(unknowns.details.items.length, 1);
	assert.equal(unknowns.details.items[0].unk_id, unknown.details.unk_id);
	const resolved = await tools.get("redteam_unknown_resolve").execute(
		"unknown-3",
		{ engagement: id, unk_id: unknown.details.unk_id, disposition: "resolved", resolution: "synthetic fixture verified" },
		undefined,
		undefined,
		{},
	);
	assert.equal(resolved.details.ok, true);
	assert.equal((await tools.get("redteam_unknown_list").execute("unknown-4", { engagement: id }, undefined, undefined, {})).details.items.length, 0);
});
