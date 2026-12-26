import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RedteamStore } from "../assets/redteam-store.mjs";
import { createRedteamToolDefinitions } from "../assets/redteam-tools.mjs";
import { movePathToTrashSync } from "../assets/redteam/trash.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");

function fixture(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-report-${label}-`));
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
	const id = store.openEngagement("Synthetic Fixture Lab", ["10.60.0.0/24"]).id;
	const definitions = createRedteamToolDefinitions(store);
	const tools = new Map(definitions.map((tool) => [tool.name, tool]));
	async function call(name, args = {}) {
		const tool = tools.get(name);
		assert.ok(tool, `missing tool ${name}`);
		const result = await tool.execute(`synthetic-${name}`, { engagement: id, ...args }, undefined, undefined, { cwd: ROOT });
		assert.ok(result.content[0].text.length > 0);
		assert.equal(result.isError, undefined, result.content[0].text);
		assert.equal(result.details.ok, true, result.content[0].text);
		return result.details;
	}
	return { dir, agentDir, root: join(agentDir, "redteam"), store, id, call };
}

test("fresh local databases expose the full redteam schema, pass SQLite integrity checks and reopen idempotently", (t) => {
	const { dir, agentDir, root, store, id } = fixture(t, "schema");
	const db = store.db(id);
	const tables = new Map(db.prepare("SELECT name, type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all().map((row) => [row.name, row.type]));
	for (const table of [
		"access_session",
		"asset",
		"asset_name",
		"attack_file",
		"attack_step",
		"credential",
		"edge",
		"fingerprint",
		"http_evidence",
		"observation",
		"port",
		"scan_run",
		"score_hit",
		"score_point",
		"segment",
		"service",
		"shot",
		"stage",
		"tag",
		"tunnel",
		"vuln",
		"webshell",
	]) {
		assert.equal(tables.get(table), "table", `missing base table ${table}`);
	}
	assert.equal(tables.get("v_asset_service"), "view");
	assert.equal(tables.get("v_asset_summary"), "view");
	assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
	assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
	assert.equal(store.listScorePoints(id).items.length, 25);
	assert.equal(store.listStages(id).length, 5);
	assert.deepEqual(readdirSync(agentDir), ["redteam"]);
	assert.equal(existsSync(root), true);
	const columns = db.prepare("PRAGMA table_info(asset)").all().map((row) => row.name);
	for (const column of ["test_status", "blocked_count", "priority", "assessed_at", "discovered_at", "scope"]) {
		assert.equal(columns.includes(column), true, `missing migrated asset column ${column}`);
	}
	store.close();
	const reopened = new RedteamStore({ agentDir });
	t.after(() => reopened.close());
	assert.equal(reopened.listEngagements({ includeStats: false }).some((entry) => entry.id === id && entry.name === "Synthetic Fixture Lab"), true);
	assert.equal(reopened.listScorePoints(id).items.length, 25);
	assert.deepEqual(reopened.db(id).prepare("PRAGMA foreign_key_check").all(), []);
	assert.equal(existsSync(join(dir, "redteam")), false);
});

test("synthetic asset, vulnerability, session and evidence records drive the implemented queries and reports", async (t) => {
	const { root, store, id, call } = fixture(t, "workflow");
	const sensitivity = "synthetic-fixture-only";
	await call("redteam_asset_add", {
		ip: "10.60.0.5",
		provenance: "passive",
		primary_name: "portal.synthetic.internal",
		state: "live",
		names: [
			{ name: "portal.synthetic.internal", kind: "domain" },
			{ name: "portal", kind: "alias" },
		],
		ports: [
			{
				port: 8080,
				proto: "tcp",
				service: "http",
				product: "synthetic-web",
				version: "1.0",
				banner: "SyntheticPortal/1.0",
				title: "Synthetic Fixture Portal",
				url: "http://portal.synthetic.internal:8080/",
				provenance: "passive",
			},
		],
	});
	await call("redteam_asset_add", {
		ip: "10.60.0.9",
		provenance: "active",
		primary_name: "db.synthetic.internal",
		names: [{ name: "db.synthetic.internal", kind: "domain" }],
		ports: [{ port: 5432, proto: "tcp", service: "postgresql", product: "PostgreSQL", version: "15.0", provenance: "active" }],
	});
	const linked = await call("redteam_asset_link", { src_kind: "asset", src_id: "1", dst_kind: "asset", dst_id: "2", relation: "synthetic-dependency" });
	assert.equal(linked.edges, 1);
	const queried = await call("redteam_asset_query", { q: "portal.synthetic.internal" });
	assert.deepEqual(queried.items.map((asset) => asset.ip), ["10.60.0.5"]);
	assert.equal(queried.items[0].ports.includes("8080/tcp http synthetic-web 1.0 [passive]"), true);
	const byService = await call("redteam_asset_query", { service: "postgresql" });
	assert.deepEqual(byService.items.map((asset) => asset.ip), ["10.60.0.9"]);
	const detailed = await call("redteam_asset_get", { id: 1 });
	assert.equal(detailed.asset.ip, "10.60.0.5");
	assert.equal(detailed.asset.ports[0].url, "http://portal.synthetic.internal:8080/");
	assert.equal(detailed.asset.names.length, 2);
	const graph = await call("redteam_asset_graph", {});
	assert.equal(graph.nodes.some((node) => node.kind === "asset" && node.label === "10.60.0.5"), true);
	assert.equal(graph.edges.some((edge) => edge.source === "asset:1" && edge.target === "port:1" && edge.relation === "exposes"), true);
	await call("redteam_asset_assess", { asset_id: 1, priority: "high", potential: "high", reason: "synthetic exposed fixture" });
	await call("redteam_asset_test", { asset_id: 1, status: "tested", surface: "http", notes: "synthetic local fixture test" });
	const stats = await call("redteam_asset_stats", {});
	assert.equal(stats.stats.assets, 2);
	assert.equal(stats.stats.openPorts, 2);
	assert.equal(stats.stats.services, 2);
	const timeline = await call("redteam_asset_timeline", {});
	assert.equal(timeline.span.total, 2);
	const web = await call("redteam_web_list", {});
	assert.equal(web.total, 1);
	assert.equal(web.items[0].title, "Synthetic Fixture Portal");
	const domains = await call("redteam_domain_index", {});
	assert.equal(domains.items.some((entry) => entry.domain === "portal.synthetic.internal"), true);

	const firstVuln = await call("redteam_vuln_add", {
		asset_id: 1,
		title: "Synthetic Fixture Exposure",
		severity: "high",
		cve: "CVE-2099-0001",
		status: "candidate",
		source: "synthetic-fixture",
		confidence: 0.99,
		evidence: "synthetic fixture response header",
		target: "10.60.0.5:8080",
		found_by_agent: "assess",
	});
	const lowVuln = await call("redteam_vuln_add", {
		asset_id: 1,
		title: "Synthetic Low Severity Observation",
		severity: "low",
		status: "confirmed",
		evidence: "synthetic low severity fixture",
		target: "10.60.0.5:8080",
	});
	const falsePositive = await call("redteam_vuln_add", {
		asset_id: 1,
		title: "Synthetic False Positive",
		severity: "critical",
		status: "false-positive",
		evidence: "synthetic rejected fixture",
		target: "10.60.0.5:8080",
	});
	const candidates = await call("redteam_vuln_query", { status: "candidate" });
	assert.deepEqual(candidates.items.map((item) => item.id), [firstVuln.id]);
	await call("redteam_vuln_update", {
		id: firstVuln.id,
		status: "exploited",
		gained: "synthetic read-only fixture access",
		evidence: sensitivity,
	});
	const allVulns = await call("redteam_vuln_query", {});
	assert.equal(allVulns.total, 3);
	assert.equal(allVulns.items.find((item) => item.id === firstVuln.id).status, "exploited");
	assert.equal(allVulns.items.some((item) => item.id === lowVuln.id), true);
	assert.equal(allVulns.items.some((item) => item.id === falsePositive.id), true);

	await call("redteam_credential_add", {
		asset_id: 1,
		host: "10.60.0.5",
		username: "fixture-operator",
		secret_type: "reference",
		secret_ref: "fixture://not-a-real-secret",
		privilege: "user",
		source: "fixture",
		tool: "manual",
		note: sensitivity,
		found_by_agent: "assess",
	});
	const credentials = await call("redteam_credential_list", { host: "10.60.0.5" });
	assert.equal(credentials.items.length, 1);
	assert.equal(credentials.items[0].secret_ref, "fixture://not-a-real-secret");
	await call("redteam_access_add", {
		asset_id: 1,
		host: "10.60.0.5",
		username: "fixture-operator",
		method: "synthetic-session",
		privilege: "user",
		session_ref: "fixture://synthetic-session",
		note: sensitivity,
		found_by_agent: "assess",
	});
	const accesses = await call("redteam_access_list", { host: "10.60.0.5" });
	assert.equal(accesses.items.length, 1);
	assert.equal(accesses.items[0].method, "synthetic-session");

	const request = "GET /synthetic-fixture HTTP/1.1\r\nHost: 10.60.0.5:8080\r\n\r\n";
	const response = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nsynthetic-fixture-response";
	await call("redteam_http_evidence_add", {
		vuln_id: firstVuln.id,
		asset_id: 1,
		label: "Synthetic replay request",
		method: "GET",
		url: "http://10.60.0.5:8080/synthetic-fixture",
		status: 200,
		request,
		response,
		captured_by: "assess",
	});
	await call("redteam_shot_add", {
		label: "Synthetic evidence card",
		data_base64: Buffer.from("inert synthetic image fixture").toString("base64"),
		asset_id: 1,
		point_code: "server-host",
		target: "10.60.0.5:8080",
	});
	assert.equal((await call("redteam_shot_list", {})).items.length, 1);

	await call("redteam_webshell_add", {
		url: "http://10.60.0.5:8080/synthetic-fixture-marker",
		shell_type: "godzilla",
		note: sensitivity,
		asset_id: 1,
	});
	assert.equal((await call("redteam_webshell_list", {})).items[0].note, sensitivity);
	await call("redteam_webshell_update", { id: 1, status: "offline", check_note: "synthetic offline fixture" });
	assert.equal((await call("redteam_webshell_list", { status: "offline" })).items.length, 1);
	await call("redteam_tunnel_add", {
		kind: "suo5",
		listen: "127.0.0.1:10801",
		entry: "http://10.60.0.5:8080/synthetic-fixture-marker",
		reach: "10.60.1.0/24",
		entry_kind: "target-http",
		webshell_id: 1,
		asset_id: 1,
		command: "synthetic-fixture-command",
	});
	assert.equal((await call("redteam_tunnel_list", {})).items[0].legit, true);
	await call("redteam_tunnel_update", { id: 1, status: "active", check_note: "synthetic active fixture" });
	const sessions = await call("redteam_sessions", {});
	assert.equal(sessions.totals.webshells, 1);
	assert.equal(sessions.totals.tunnels, 1);
	assert.equal(sessions.totals.credentials, 1);
	assert.equal(sessions.totals.access, 1);

	const savePoint = await call("redteam_score_point_save", {
		name: "Synthetic Fixture Point",
		code: "synthetic-fixture-point",
		category: "Fixture",
		points: 42,
		description: "synthetic custom scoring fixture",
		enabled: true,
	});
	assert.equal(savePoint.ok, true);
	const primaryHit = await call("redteam_score_hit", {
		code: "server-host",
		target: "10.60.0.5:8080",
		asset_id: 1,
		port: 8080,
		vuln_id: firstVuln.id,
		evidence: sensitivity,
	});
	assert.equal(primaryHit.counted, true);
	assert.equal(primaryHit.points, 50);
	const customHit = await call("redteam_score_hit", {
		code: "synthetic-fixture-point",
		target: "10.60.0.5:8080",
		asset_id: 1,
		evidence: "synthetic custom point hit",
	});
	assert.equal(customHit.points, 42);
	const scoreList = await call("redteam_score_list", {});
	assert.equal(scoreList.items.length, 26);
	assert.equal(scoreList.summary.achievedPoints, 92);
	await call("redteam_chain_add", {
		stage: "exploit",
		stage_code: "target",
		title: "Synthetic access step",
		detail: "synthetic local fixture only",
		tool: "synthetic-fixture-command --fixture",
		result: "synthetic fixture output",
		asset_id: 1,
		vuln_id: firstVuln.id,
		recorded_by: "assess",
	});
	assert.equal((await call("redteam_chain", {})).items.length, 1);
	await call("redteam_attack_file_add", {
		target: "10.60.0.5",
		name: "synthetic-fixture.txt",
		kind: "script",
		description: "synthetic demonstration file",
		evidence: "synthetic fixture output",
		content: "inert synthetic fixture script body\n",
		asset_id: 1,
		vuln_id: firstVuln.id,
		created_by: "assess",
	});
	const files = await call("redteam_attack_file_list", {});
	assert.equal(files.folders.length, 1);
	assert.equal(files.folders[0].files[0].evidence, "synthetic fixture output");
	const diskFile = join(root, "engagements", id, "attack-files", "10.60.0.5", "synthetic-fixture.txt");
	assert.equal(readFileSync(diskFile, "utf8"), "inert synthetic fixture script body\n");
	const attackPath = await call("redteam_attack_path", {});
	assert.equal(attackPath.owned.includes("10.60.0.5"), true);

	const scoreSummary = await call("redteam_score_report", { markdown: false });
	assert.equal(scoreSummary.summary.count, 2);
	assert.equal(scoreSummary.summary.points, 92);
	assert.equal(scoreSummary.summary.withRequests, 2);
	assert.equal(scoreSummary.summary.autoMatched, 1);
	assert.equal(scoreSummary.summary.withSteps, 2);
	assert.equal(scoreSummary.summary.withCommands, 2);
	assert.equal(scoreSummary.items[0].point, "服务器主机权限（含 webshell 权限）");
	assert.equal(scoreSummary.items[0].gained, "synthetic read-only fixture access");
	assert.equal(scoreSummary.items[0].requests, 1);
	assert.equal(scoreSummary.items[0].missing_evidence, false);
	assert.equal(scoreSummary.items[1].gained, "");
	assert.equal(scoreSummary.items[1].requests, 1);
	const scoreReport = await call("redteam_score_report", {});
	assert.match(scoreReport.markdown, /Synthetic Fixture Exposure/);
	assert.match(scoreReport.markdown, /GET \/synthetic-fixture HTTP\/1\.1/);
	assert.match(scoreReport.markdown, /synthetic read-only fixture access/);
	const legacyReport = await call("redteam_report", {});
	assert.equal(legacyReport.stats.results, 1);
	assert.equal(legacyReport.stats.filteredOut, 2);
	assert.match(legacyReport.markdown, /Synthetic Fixture Exposure/);
	assert.doesNotMatch(legacyReport.markdown, /Synthetic Low Severity Observation/);
	assert.doesNotMatch(legacyReport.markdown, /Synthetic False Positive/);
	const targets = await call("redteam_report_targets", {});
	assert.equal(targets.totals.targets, 1);
	assert.equal(targets.totals.vulns, 1);
	assert.equal(targets.totals.credentials, 1);
	assert.equal(targets.totals.files, 1);
	assert.match(targets.targets[0].markdown, /Synthetic Fixture Exposure/);
	const chain = await call("redteam_attack_chain", {});
	assert.equal(chain.totals.points, 92);
	assert.equal(chain.stages.length, 5);
});

test("PoC storage, feedback and lifecycle remain local to the owning home", async (t) => {
	const { dir, agentDir, root, store, id, call } = fixture(t, "poc");
	const added = await call("redteam_poc_add", {
		engagement: "Synthetic Fixture Lab",
		asset_target: "10.60.0.5",
		title: "Synthetic Fixture Proof",
		kind: "poc",
		category: "info-leak",
		cve: "CVE-2099-0001",
		component: "synthetic-web",
		versions: "1.0",
		severity: "high",
		language: "python",
		source: "self",
		description: "Inert synthetic proof fixture",
		usage: "python fixture.py",
		content: 'print("synthetic fixture only")\n',
		filename: "fixture.py",
		verified: true,
		verified_note: "synthetic fixture observation",
		found_by_agent: "assess",
		tags: "synthetic,fixture",
		created_by: "assess",
	});
	assert.equal(added.created, true);
	assert.equal(added.code, "cve-2099-0001-synthetic-fixture-proof");
	assert.equal(added.path.startsWith(join(root, "pocs")), true);
	assert.equal(existsSync(added.path), true);
	assert.equal(readFileSync(added.path, "utf8"), 'print("synthetic fixture only")\n');
	const listed = await call("redteam_poc_list", {});
	assert.equal(listed.count, 1);
	assert.equal(listed.items[0].verified, true);
	const searched = await call("redteam_poc_search", { q: "synthetic" });
	assert.equal(searched.count, 1);
	assert.equal(searched.knowledge_base.verified, 1);
	assert.equal(searched.items[0].category, "info-leak");
	const fetched = await call("redteam_poc_get", { code: added.code });
	assert.equal(fetched.content, 'print("synthetic fixture only")\n');
	await call("redteam_poc_update", {
		code: added.code,
		patch: {
			content: 'print("updated synthetic fixture only")\n',
			verified: true,
			verified_note: "synthetic fixture verified update",
		},
	});
	const used = await call("redteam_poc_use", { code: added.code, used_on: "Synthetic Fixture Lab" });
	assert.equal(used.hit_count, 1);
	assert.equal(store.pocStats().reused, 1);
	assert.equal(readFileSync(added.path, "utf8"), 'print("updated synthetic fixture only")\n');
	const sourceFile = join(store.pocsDirOf(), "source-fixture.txt");
	writeFileSync(sourceFile, "inert source fixture\n");
	const fromPath = await call("redteam_poc_add", {
		title: "Synthetic Path Proof",
		kind: "script",
		source: "manual",
		description: "inert path fixture",
		path: sourceFile,
	});
	assert.equal(fromPath.created, true);
	assert.equal(readFileSync(fromPath.path, "utf8"), "inert source fixture\n");
	const trashed = [];
	const trash = (target) => {
		trashed.push({ source: target });
		movePathToTrashSync(target, { trashExecutable: TRASH });
	};
	const deleting = new RedteamStore({ agentDir, trash });
	t.after(() => deleting.close());
	const removed = deleting.deletePoc(added.code);
	assert.equal(removed.ok, true);
	assert.equal(removed.removed_files, 1);
	assert.equal(existsSync(added.path), false);
	assert.equal(trashed[0].source, join(root, "pocs", added.code));
	assert.equal((await call("redteam_poc_list", {})).count, 1);
	assert.equal(store.pocStats().reused, 0);
});

test("PoC search filters configured local templates by query and category", async (t) => {
	const { root, store, call } = fixture(t, "templates");
	const templates = join(root, "synthetic-templates");
	mkdirSync(join(templates, "http"), { recursive: true });
	writeFileSync(
		join(templates, "http", "rce-fixture.yaml"),
		"id: synthetic-rce-fixture\ninfo:\n  name: Synthetic RCE Fixture\n  severity: high\n  tags: synthetic,rce\n",
	);
	writeFileSync(
		join(templates, "http", "sqli-fixture.yaml"),
		"id: synthetic-sqli-fixture\ninfo:\n  name: Synthetic SQL Fixture\n  severity: medium\n  tags: synthetic,sqli\n",
	);
	writeFileSync(join(root, "config.json"), JSON.stringify({ nucleiTemplatesDir: templates }));
	const stats = store.templateStats();
	assert.equal(stats.total, 2);
	assert.equal(stats.byCategory.find((item) => item.code === "rce").n, 1);
	assert.equal(stats.byCategory.find((item) => item.code === "sqli").n, 1);
	const byCategory = await call("redteam_poc_search", { category: "rce" });
	assert.equal(byCategory.templates.length, 1);
	assert.equal(byCategory.templates[0].path, "http/rce-fixture.yaml");
	assert.equal(byCategory.local_templates.matched, 1);
	assert.equal(byCategory.local_templates.by_category.some((line) => line.includes("远程命令执行") && line.endsWith(" 1")), true);
	const both = await call("redteam_poc_search", { q: "sqli", category: "rce" });
	assert.equal(both.templates.length, 0);
	const all = await call("redteam_poc_search", { q: "synthetic" });
	assert.equal(all.templates.length, 2);
});
