import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	CONFIDENCE_REQUIRES_VERIFICATION,
	EVIDENCE_AUTHORITY,
	EVIDENCE_CONFIDENCE,
	EVIDENCE_LEDGER_DDL,
	EvidenceLedger,
	RedteamStore,
	UnknownRegistry,
	evidenceId,
} from "../assets/redteam-store.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");

function fixture(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-evidence-${label}-`));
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
	return { dir, store };
}

test("evidence identifiers are content addressed and ledger records survive querying", (t) => {
	const { store } = fixture(t, "record");
	const id = store.openEngagement("Ledger Fixture", ["10.0.0.0/24"]).id;
	const { operation, result } = { operation: "nmap_scan", result: { port: 22 } };
	const first = evidenceId({ operation, result });
	assert.equal(first, evidenceId({ result: { port: 22 }, operation }));
	assert.notEqual(first, evidenceId({ operation, result: { port: 2222 } }));
	assert.match(first, /^ev_[0-9a-f]{64}$/);
	assert.deepEqual([...EVIDENCE_CONFIDENCE], ["claimed", "observed", "derived", "inferred"]);
	assert.deepEqual(EVIDENCE_AUTHORITY, [
		"tool-output",
		"database-record",
		"screenshot",
		"request-replay",
		"subagent-report",
		"operator-input",
	]);
	assert.equal(CONFIDENCE_REQUIRES_VERIFICATION.has("claimed"), true);
	assert.equal(CONFIDENCE_REQUIRES_VERIFICATION.has("inferred"), true);
	assert.equal(CONFIDENCE_REQUIRES_VERIFICATION.has("observed"), false);
	const ledger = new EvidenceLedger(store.db(id));
	const recorded = ledger.record({
		operation,
		parameters: { target: "10.0.0.5" },
		result,
		confidence: "observed",
		engagement_id: id,
	});
	assert.equal(recorded.ok, true);
	assert.equal(recorded.ev_id.startsWith("ev_"), true);
	assert.equal(ledger.list({ engagement_id: id })[0].result.port, 22);
	assert.equal(ledger.record({ operation: "x", result: { ok: 1 }, confidence: "certain" }).ok, false);
	const registry = new UnknownRegistry(store.db(id));
	const unknown = registry.record({ question: "is 10.0.0.5:8080 the admin panel?", domain: "web" });
	assert.equal(unknown.ok, true);
	assert.match(unknown.unk_id, /^unk_[0-9a-f]{64}$/);
	assert.equal(registry.record({ question: "is 10.0.0.5:8080 the admin panel?  ", domain: "web" }).unk_id, unknown.unk_id);
	assert.equal(registry.list({ engagement_id: id }).length, 0);
	assert.equal(registry.list().length, 1);
});

test("standalone evidence ledgers enforce declared foreign keys", () => {
	const db = new DatabaseSync(":memory:");
	try {
		new EvidenceLedger(db);
		assert.throws(
			() =>
				db
					.prepare("INSERT INTO evidence_verification(claim_id, observation_id) VALUES (?, ?)")
					.run("ev_missing_claim", "ev_missing_observation"),
			/FOREIGN KEY/i,
		);
		assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
	} finally {
		db.close();
	}
});

test("claims stay unresolved until an explicit non-empty verification result is recorded", (t) => {
	const { store } = fixture(t, "claims");
	const id = store.openEngagement("Claims Fixture", ["10.0.1.0/24"]).id;
	const ledger = new EvidenceLedger(store.db(id));
	const scope = { engagement_id: id, operation: "sample", result: { value: 1 } };
	const claim = ledger.record(scope).ev_id;
	ledger.record({ ...scope, confidence: "observed", supporting_ev_ids: [claim] });
	assert.equal(ledger.countUnresolvedClaims(id), 1);
	for (const invalid of [undefined, null, {}, []]) {
		assert.equal(ledger.upgrade({ claimed_ev_id: claim, verified_result: invalid }).ok, false);
	}
	assert.equal(ledger.countUnresolvedClaims(id), 1);
	assert.equal(ledger.get(claim).confidence, "inferred");
	const verified = ledger.upgrade({ claimed_ev_id: claim, verified_result: { measured: 1 } });
	assert.equal(verified.ok, true);
	assert.equal(ledger.get(verified.ev_id).confidence, "observed");
	assert.equal(ledger.countUnresolvedClaims(id), 0);
	assert.equal(ledger.get(claim).confidence, "inferred");
});

test("damaged evidence rows, missing references and broken schemas never look clean", (t) => {
	const { store } = fixture(t, "damage");
	const id = store.openEngagement("Damage Fixture", ["10.0.2.0/24"]).id;
	const db = store.db(id);
	const ledger = new EvidenceLedger(db);
	const args = { operation: "sample", engagement_id: id, result: { value: 1 }, confidence: "observed" };
	const { ev_id } = ledger.record(args);
	for (const invalid of ['{"value":2}', "truncated"]) {
		db.prepare("UPDATE evidence SET result = ? WHERE ev_id = ?").run(invalid, ev_id);
		assert.throws(() => ledger.countUnresolvedClaims(id));
		assert.throws(() => ledger.verify(args));
		assert.equal(ledger.record(args).ok, false);
	}
	db.prepare("UPDATE evidence SET result = ?, supporting_ev_ids = '{}' WHERE ev_id = ?").run(JSON.stringify(args.result), ev_id);
	assert.throws(() => ledger.countUnresolvedClaims(id));
	db.exec("DROP TABLE evidence");
	assert.throws(() => ledger.countUnverified(id));
});

test("unknown registry migration preserves rows and indexes through withdrawal", (t) => {
	const { dir } = fixture(t, "migration");
	const db = new DatabaseSync(join(dir, "legacy-unknown.sqlite"));
	try {
		db.exec(EVIDENCE_LEDGER_DDL.replace(",'withdrawn'", ""));
		db.exec("INSERT INTO residual_unknown(unk_id,question,resolution,revision) VALUES ('fixture','sample?','original',7)");
		db.exec("CREATE INDEX fixture_revision ON residual_unknown(revision)");
		const registry = new UnknownRegistry(db);
		const before = registry.list()[0];
		assert.equal(before.revision, 7);
		assert.equal(before.resolution, "original");
		assert.equal(registry.resolve("missing", "resolved").ok, false);
		assert.equal(registry.resolve("fixture", "withdrawn", "duplicate").ok, true);
		assert.equal(new UnknownRegistry(db).list({ status: "withdrawn" })[0].resolution, "duplicate");
		assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'fixture_revision'").get());
	} finally {
		db.close();
	}
});
