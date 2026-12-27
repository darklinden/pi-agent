import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	AUDIT_SCHEMA,
	RUNTIME_EVIDENCE_SCHEMA,
	auditReference,
	auditMigration,
	buildPlatformMatrix,
	deriveAuditConclusions,
	scanRuntimeReferences,
	shippedSurfaceFingerprint,
} from "../scripts/migration-audit.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BASELINE_CHECK_IDS = [
	"isolation.shared-plumbing",
	"isolation.homes",
	"isolation.runtime-references",
	"isolation.dry-run.pi-agent",
	"isolation.dry-run.pi-blender",
	"isolation.dry-run.pi-jailbreak",
	"isolation.dry-run.pi-photocraft",
	"isolation.dry-run.pi-sillytavern",
	"isolation.dry-run.pi-unity",
	"manifests.redteam",
	"manifests.blender",
	"parity.blender-coverage",
	"security.reviewed-baseline",
	"security.adapted-review",
	"security.ticket-26",
	"security.digest-coverage",
	"parity.reference-inventory",
];
const REFERENCE_CLASSIFICATIONS = [
	["ai-bridge", "built"],
	["ai-bridge-with-log", "copied"],
	["ai-speed-test", "copied"],
	["ai-write", "copied"],
	["ccc", "copied"],
	["comment-remover", "copied"],
	["commit", "copied"],
	["data", "downloaded"],
	["deepseek-asr", "copied"],
	["deepseek-tts", "copied"],
	["dsh-agent", "front"],
	["dsh-blender", "front"],
	["dsh-jailbreak", "front"],
	["dsh-photocraft", "front"],
	["dsh-pi-tui-build", "excluded"],
	["dsh-sillytavern", "front"],
	["dsh-stop", "excluded"],
	["dsh-unity", "front"],
	["dsh-upgrade", "front"],
	["gen-img-grsai", "copied"],
	["ma", "built"],
	["magpie", "downloaded"],
	["photocraft-cli", "downloaded"],
	["pull-all", "copied"],
	["push-all", "copied"],
	["trash", "copied"],
	["wrong-cmd", "excluded"],
	["wrong-cmd-subcmd", "excluded"],
	["wrong-cmd.d", "excluded"],
];
const MATRIX_PLATFORMS = ["macOS", "Linux", "WSL2", "Native Windows"];
const MATRIX_ROWS = ["pi-agent", "pi-blender", "pi-jailbreak", "pi-photocraft", "pi-sillytavern", "pi-unity", "pi-upgrade-and-delivery"];

function syntheticAcceptedInput() {
	const cells = Object.fromEntries(MATRIX_PLATFORMS.map((platform) => [platform, Object.fromEntries(MATRIX_ROWS.map((row) => [row, { state: "supported and tested" }]))]));
	return {
		checks: BASELINE_CHECK_IDS.map((id) => ({ id, status: "pass" })),
		referenceSurface: REFERENCE_CLASSIFICATIONS.map(([reference, kind]) => ({ reference, kind, status: "pass" })),
		platformMatrix: {
			schema: "pi-agent.platform-matrix.v1",
			platforms: [...MATRIX_PLATFORMS],
			rows: [...MATRIX_ROWS],
			cells,
			evidenceAccepted: true,
			evidenceRejection: null,
		},
	};
}

function temporaryDirectory(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const directory = mkdtempSync(join(ROOT, "tmp", `${label}-`));
	t.after(() => {
		const moved = spawnSync(join(ROOT, "bin/trash"), [directory], { encoding: "utf8", timeout: 60000 });
		assert.equal(moved.status, 0, moved.stderr || moved.error?.message);
	});
	return directory;
}

function checksById(report) {
	return new Map(report.checks.map((check) => [check.id, check]));
}

function sha256(value) {
	return createHash("sha256").update(value).digest("hex");
}

test("the current repository delivers an honest audit but full migration acceptance remains not accepted", async () => {
	const report = await auditMigration({ root: ROOT, referenceRoot: join(ROOT, "..", "dsh-agent") });
	assert.equal(report.schema, AUDIT_SCHEMA);
	assert.equal(report.complete, false);
	assert.deepEqual(report.conclusions, {
		fullMigrationAcceptance: "not-accepted",
		auditDelivery: "delivered",
	});
	const checks = checksById(report);
	for (const id of [
		"isolation.homes",
		"isolation.shared-plumbing",
		"isolation.runtime-references",
		"manifests.redteam",
		"manifests.blender",
		"security.reviewed-baseline",
		"parity.reference-inventory",
	]) {
		assert.equal(checks.get(id)?.status, "pass", `${id}: ${checks.get(id)?.detail}`);
	}
	for (const home of ["pi-agent", "pi-blender", "pi-jailbreak", "pi-photocraft", "pi-sillytavern", "pi-unity"]) {
		const dryRun = checks.get(`isolation.dry-run.${home}`);
		assert.equal(dryRun?.status, "pass", `${home}: ${dryRun?.detail}`);
		assert.equal(dryRun.argv.filter((token) => token === "--extension").length, home === "pi-agent" || home === "pi-photocraft" || home === "pi-unity" ? 3 : 4);
	}
	assert.equal(checks.get("isolation.runtime-references").forbidden.length, 0);
	assert.deepEqual(checks.get("isolation.runtime-references").reviewedCompatibility.map((entry) => `${entry.file}:${entry.line}`), ["assets/blender/gateway.mjs:446", "bin/ai-write:79", "bin/ai-write:268"]);
	assert.equal(checks.get("manifests.redteam").tools, 64);
	assert.equal(checks.get("manifests.redteam").skills, 23);
	assert.deepEqual(checks.get("manifests.blender").counts, {
		components: 9,
		files: 212,
		ops: 239,
		delivered: 208,
		pending: 31,
		families: 36,
	});
	assert.equal(checks.get("security.adapted-review").status, "pass");
	assert.equal(checks.get("security.ticket-26").status, "pass");
	assert.equal(checks.get("security.digest-coverage").status, "pass");
	assert.equal(checks.get("parity.blender-coverage").status, "blocked");
	assert.deepEqual(checks.get("parity.blender-coverage").pendingOpNames.slice(0, 4), ["qc_align_rotate", "qc_mask_auto", "qc_metrics", "qc_profile"]);
	assert.equal(checks.get("parity.blender-coverage").pendingOpNames.length, 31);
	assert.equal(checks.get("parity.blender-coverage").pendingOwners["15"], 3);
	assert.deepEqual(checks.get("parity.blender-coverage").pendingOwners, { 15: 3, 29: 4, 30: 10, 31: 8, 32: 2, 33: 2, 34: 1, 35: 1 });
	assert.equal(Object.values(checks.get("parity.blender-coverage").pendingOwners).reduce((total, count) => total + count, 0), 31);
	assert.ok(report.gaps.some((gap) => gap.id === "parity.blender-coverage"));
	assert.equal(report.platformMatrix.cells.macOS["pi-agent"].state, "not yet verified");
	assert.equal(report.platformMatrix.cells.macOS["pi-upgrade-and-delivery"].state, "not yet verified");
	assert.equal(report.summary.totalMatrixCells, 28);
	assert.equal(report.summary.verifiedMatrixCells, 0);
	assert.equal(report.referenceSurface.filter((row) => row.status === "unverified").length, 5);
});

test("T2 recorded runtime evidence stays byte-identical, is rejected as stale, and only the explicit delivery gate exits zero", async () => {
	const evidencePath = "docs/audits/2026-12-26-macos-home-runtime-evidence.json";
	const before = readFileSync(join(ROOT, evidencePath));
	const recorded = JSON.parse(before.toString("utf8"));
	const fingerprint = shippedSurfaceFingerprint(ROOT);
	assert.notEqual(fingerprint.sha256, recorded.subject.sha256);
	const matrix = buildPlatformMatrix(recorded, { root: ROOT });
	assert.equal(matrix.evidenceAccepted, false);
	assert.match(matrix.evidenceRejection, new RegExp(fingerprint.sha256));
	assert.deepEqual(matrix.evidenceSubject, fingerprint);
	for (const platform of matrix.platforms) {
		for (const row of matrix.rows) assert.equal(matrix.cells[platform][row].state, "not yet verified");
	}
	const report = await auditMigration({ root: ROOT, referenceRoot: join(ROOT, "..", "dsh-agent"), runtimeEvidence: recorded });
	assert.equal(report.complete, false);
	assert.deepEqual(report.conclusions, { fullMigrationAcceptance: "not-accepted", auditDelivery: "delivered" });
	assert.equal(report.summary.verifiedMatrixCells, 0);
	assert.equal(report.summary.unverifiedMatrixCells, 28);
	const script = join(ROOT, "scripts/migration-audit.mjs");
	const strict = spawnSync(process.execPath, [script, "--json", "--runtime-evidence", evidencePath], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
	assert.equal(strict.status, 1, strict.stderr);
	assert.equal(strict.stderr, "");
	const strictReport = JSON.parse(strict.stdout);
	assert.equal(strictReport.complete, false);
	assert.deepEqual(strictReport.conclusions, { fullMigrationAcceptance: "not-accepted", auditDelivery: "delivered" });
	assert.equal(strictReport.summary.verifiedMatrixCells, 0);
	assert.equal(strictReport.platformMatrix.evidenceAccepted, false);
	assert.match(strictReport.platformMatrix.evidenceRejection, new RegExp(fingerprint.sha256));
	const delivery = spawnSync(process.execPath, [script, "--gate", "audit-delivery", "--json", "--runtime-evidence", evidencePath], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
	assert.equal(delivery.status, 0, delivery.stderr);
	assert.equal(delivery.stderr, "");
	const deliveryReport = JSON.parse(delivery.stdout);
	assert.deepEqual(deliveryReport, strictReport);
	assert.equal(deliveryReport.summary.verifiedMatrixCells, 0);
	assert.equal(sha256(readFileSync(join(ROOT, evidencePath))), sha256(before));
});

test("T3 deriveAuditConclusions accepts only complete all-green domains and fails closed item by item", () => {
	const assertConclusions = (input, fullMigrationAcceptance, auditDelivery) => {
		assert.deepEqual(deriveAuditConclusions(input), { fullMigrationAcceptance, auditDelivery });
	};
	const accepted = syntheticAcceptedInput();
	assert.equal(accepted.checks.length, 17);
	assert.equal(accepted.referenceSurface.length, 29);
	assert.equal(Object.keys(accepted.platformMatrix.cells).length, 4);
	assert.equal(Object.values(accepted.platformMatrix.cells).reduce((total, rows) => total + Object.keys(rows).length, 0), 28);
	const before = structuredClone(accepted);
	assertConclusions(accepted, "accepted", "delivered");
	assert.deepEqual(accepted, before);

	for (const status of ["blocked", "unverified"]) {
		for (const id of BASELINE_CHECK_IDS) {
			const input = syntheticAcceptedInput();
			input.checks.find((check) => check.id === id).status = status;
			assertConclusions(input, "not-accepted", "delivered");
		}
	}
	for (const status of ["unknown", "PASS", "pass ", "", null, undefined, 1]) {
		const input = syntheticAcceptedInput();
		input.checks[0].status = status;
		assertConclusions(input, "not-accepted", "not-delivered");
	}
	for (const id of BASELINE_CHECK_IDS) {
		const input = syntheticAcceptedInput();
		input.checks = input.checks.filter((check) => check.id !== id);
		assertConclusions(input, "not-accepted", "not-delivered");
	}
	const duplicatedCheck = syntheticAcceptedInput();
	duplicatedCheck.checks.push({ ...duplicatedCheck.checks[0] });
	assertConclusions(duplicatedCheck, "not-accepted", "not-delivered");
	const diagnostic = syntheticAcceptedInput();
	diagnostic.checks.push({ id: "isolation.inventory.pi-blender", status: "blocked" });
	assertConclusions(diagnostic, "not-accepted", "delivered");
	const unknownDiagnostic = syntheticAcceptedInput();
	unknownDiagnostic.checks.push({ id: "isolation.invented", status: "blocked" });
	assertConclusions(unknownDiagnostic, "not-accepted", "not-delivered");
	const passingDiagnostic = syntheticAcceptedInput();
	passingDiagnostic.checks.push({ id: "isolation.inventory.pi-agent", status: "pass" });
	assertConclusions(passingDiagnostic, "not-accepted", "not-delivered");
	const malformedCheck = syntheticAcceptedInput();
	malformedCheck.checks.push(null);
	assertConclusions(malformedCheck, "not-accepted", "not-delivered");

	for (const status of ["blocked", "unverified"]) {
		for (const [reference] of REFERENCE_CLASSIFICATIONS) {
			const input = syntheticAcceptedInput();
			input.referenceSurface.find((row) => row.reference === reference).status = status;
			assertConclusions(input, "not-accepted", "delivered");
		}
	}
	for (const status of ["unknown", "PASS", "pass ", "", null, undefined, 1]) {
		const input = syntheticAcceptedInput();
		input.referenceSurface[0].status = status;
		assertConclusions(input, "not-accepted", "not-delivered");
	}
	for (const [reference, kind] of REFERENCE_CLASSIFICATIONS) {
		const missing = syntheticAcceptedInput();
		missing.referenceSurface = missing.referenceSurface.filter((row) => row.reference !== reference);
		assertConclusions(missing, "not-accepted", "not-delivered");
		const wrongKind = syntheticAcceptedInput();
		wrongKind.referenceSurface.find((row) => row.reference === reference).kind = kind === "built" ? "downloaded" : "built";
		assertConclusions(wrongKind, "not-accepted", "not-delivered");
	}
	const extraReference = syntheticAcceptedInput();
	extraReference.referenceSurface.push({ reference: "unreviewed-tool", kind: "copied", status: "pass" });
	assertConclusions(extraReference, "not-accepted", "not-delivered");
	const duplicatedReference = syntheticAcceptedInput();
	duplicatedReference.referenceSurface.push({ ...duplicatedReference.referenceSurface[0] });
	assertConclusions(duplicatedReference, "not-accepted", "not-delivered");
	const mismatchedReference = syntheticAcceptedInput();
	mismatchedReference.referenceSurface[0].reference = "renamed-reference";
	assertConclusions(mismatchedReference, "not-accepted", "not-delivered");
	const disguisedReference = syntheticAcceptedInput();
	disguisedReference.referenceSurface[0] = { reference: "renamed-reference", kind: undefined, status: "pass" };
	assertConclusions(disguisedReference, "not-accepted", "not-delivered");
	const malformedReference = syntheticAcceptedInput();
	malformedReference.referenceSurface.push(null);
	assertConclusions(malformedReference, "not-accepted", "not-delivered");

	for (const state of ["not yet verified", "unsupported"]) {
		for (const platform of MATRIX_PLATFORMS) {
			for (const row of MATRIX_ROWS) {
				const input = syntheticAcceptedInput();
				input.platformMatrix.cells[platform][row].state = state;
				assertConclusions(input, "not-accepted", "delivered");
			}
		}
	}
	for (const state of ["verified", "accepted", "pass", "SUPPORTED AND TESTED", "supported with external prerequisite", "unsupported with approved exception", "", null, undefined, 1]) {
		const input = syntheticAcceptedInput();
		input.platformMatrix.cells.macOS["pi-agent"].state = state;
		assertConclusions(input, "not-accepted", "not-delivered");
	}
	for (const platform of MATRIX_PLATFORMS) {
		for (const row of MATRIX_ROWS) {
			const missing = syntheticAcceptedInput();
			delete missing.platformMatrix.cells[platform][row];
			assertConclusions(missing, "not-accepted", "not-delivered");
			const malformed = syntheticAcceptedInput();
			malformed.platformMatrix.cells[platform][row] = null;
			assertConclusions(malformed, "not-accepted", "not-delivered");
		}
	}
	const extraCell = syntheticAcceptedInput();
	extraCell.platformMatrix.cells.macOS["unreviewed-home"] = { state: "supported and tested" };
	assertConclusions(extraCell, "not-accepted", "not-delivered");
	const extraPlatform = syntheticAcceptedInput();
	extraPlatform.platformMatrix.cells.Android = Object.fromEntries(MATRIX_ROWS.map((row) => [row, { state: "supported and tested" }]));
	assertConclusions(extraPlatform, "not-accepted", "not-delivered");
	const extraRow = syntheticAcceptedInput();
	extraRow.platformMatrix.rows.push("unreviewed-home");
	assertConclusions(extraRow, "not-accepted", "not-delivered");
	const extraPlatformName = syntheticAcceptedInput();
	extraPlatformName.platformMatrix.platforms.push("Android");
	assertConclusions(extraPlatformName, "not-accepted", "not-delivered");
	const wrongMatrixSchema = syntheticAcceptedInput();
	wrongMatrixSchema.platformMatrix.schema = "unknown";
	assertConclusions(wrongMatrixSchema, "not-accepted", "not-delivered");
	const missingCells = syntheticAcceptedInput();
	delete missingCells.platformMatrix.cells.Linux;
	assertConclusions(missingCells, "not-accepted", "not-delivered");

	const evidenceNotAccepted = syntheticAcceptedInput();
	evidenceNotAccepted.platformMatrix.evidenceAccepted = false;
	assertConclusions(evidenceNotAccepted, "not-accepted", "delivered");
	for (const value of [undefined, null, "true", 1, {}, []]) {
		const input = syntheticAcceptedInput();
		input.platformMatrix.evidenceAccepted = value;
		assertConclusions(input, "not-accepted", "not-delivered");
	}
	for (const input of [undefined, null, {}, [], { checks: [], referenceSurface: [], platformMatrix: null }, { ...syntheticAcceptedInput(), checks: null }, { ...syntheticAcceptedInput(), referenceSurface: {} }, { ...syntheticAcceptedInput(), platformMatrix: [] }]) {
		assertConclusions(input, "not-accepted", "not-delivered");
	}
});

test("T4 missing, stale or untracked adapted security review blocks acceptance even when the audit is delivered", async (t) => {
	const reviewPath = "docs/security/adapted-plugins.md";
	const ticketPath = ".scratch/pi-dsh-full-migration/issues/26-security-verification-and-adversarial-review.md";
	const originalReview = readFileSync(join(ROOT, reviewPath));
	const originalTicket = readFileSync(join(ROOT, ticketPath));
	assert.equal(sha256(originalReview), "5587e9f3bdf066c5f66953bd2aff5d59a4e022fe5655ed767acb6bfe8178e095");
	assert.equal(sha256(originalTicket), "9f2210e4a4b0eff377be64dd6f6af16bd0cb9f18f76c246ef96b56198950c6fb");
	const fixture = temporaryDirectory(t, "migration-audit-security-copy");
	const clone = join(fixture, "audited-tree");
	const cloned = spawnSync("git", ["clone", "--shared", "--quiet", ROOT, clone], { encoding: "utf8", timeout: 120000 });
	assert.equal(cloned.status, 0, cloned.stderr);
	const mutatedReviewPath = join(clone, reviewPath);
	const withheld = join(fixture, "withheld-review.md");
	renameSync(mutatedReviewPath, withheld);
	const assertSecurityBlocked = async (reason) => {
		const report = await auditMigration({ root: clone, referenceRoot: join(ROOT, "..", "dsh-agent") });
		const checks = checksById(report);
		assert.equal(checks.get("security.adapted-review")?.status, "blocked");
		assert.match(checks.get("security.adapted-review")?.detail ?? "", reason);
		assert.equal(checks.get("security.digest-coverage")?.status, "blocked");
		assert.equal(report.complete, false);
		assert.deepEqual(report.conclusions, { fullMigrationAcceptance: "not-accepted", auditDelivery: "delivered" });
	};
	await assertSecurityBlocked(/is missing/);
	const originalBytes = readFileSync(withheld);
	writeFileSync(mutatedReviewPath, originalBytes);
	appendFileSync(mutatedReviewPath, "\n");
	await assertSecurityBlocked(/does not match an admitted digest/);
	writeFileSync(mutatedReviewPath, originalBytes);
	const untracked = spawnSync("git", ["-C", clone, "update-index", "--force-remove", reviewPath], { encoding: "utf8", timeout: 30000 });
	assert.equal(untracked.status, 0, untracked.stderr);
	await assertSecurityBlocked(/is untracked/);
	assert.equal(sha256(readFileSync(join(ROOT, reviewPath))), sha256(originalReview));
	assert.equal(sha256(readFileSync(join(ROOT, ticketPath))), sha256(originalTicket));
});

test("T5 manifest integrity and executable placeholder targets do not promote pending coverage or external artifacts", async (t) => {
	const report = await auditMigration({ root: ROOT, referenceRoot: join(ROOT, "..", "dsh-agent") });
	const checks = checksById(report);
	assert.equal(checks.get("manifests.blender").status, "pass");
	assert.equal(checks.get("parity.blender-coverage").status, "blocked");
	assert.equal(report.conclusions.fullMigrationAcceptance, "not-accepted");
	assert.equal(report.complete, false);
	const coverage = JSON.parse(readFileSync(join(ROOT, "assets/blender/op-coverage.json"), "utf8"));
	const pending = coverage.ops.filter((op) => op.status === "pending");
	const owners = {};
	for (const op of pending) owners[op.owner_ticket] = (owners[op.owner_ticket] ?? 0) + 1;
	assert.equal(pending.length, 31);
	assert.equal(coverage.ops.length, 239);
	assert.deepEqual(owners, { 15: 3, 29: 4, 30: 10, 31: 8, 32: 2, 33: 2, 34: 1, 35: 1 });
	for (const ticket of ["29", "30", "31", "32", "33", "34", "35"]) assert.ok(owners[ticket] > 0);
	assert.deepEqual(checks.get("parity.blender-coverage").pendingOwners, owners);
	const fixture = temporaryDirectory(t, "migration-audit-external-targets");
	mkdirSync(join(fixture, "bin"), { recursive: true });
	for (const name of ["ai-bridge", "ma", "data", "magpie", "photocraft-cli"]) {
		const path = join(fixture, "bin", name);
		writeFileSync(path, "#!/bin/sh\nexit 0\n");
		chmodSync(path, 0o755);
	}
	const reference = auditReference(fixture, join(ROOT, "..", "dsh-agent"));
	const rows = new Map(reference.rows.map((row) => [row.reference, row]));
	for (const name of ["ai-bridge", "ma", "data", "magpie", "photocraft-cli"]) {
		assert.equal(rows.get(name)?.status, "unverified", name);
	}
});

test("T6 CLI keeps full acceptance strict, exposes the explicit delivery gate, and renders both conclusions", (t) => {
	const script = join(ROOT, "scripts/migration-audit.mjs");
	const help = spawnSync(process.execPath, [script, "--help"], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
	assert.equal(help.status, 0, help.stderr);
	assert.equal(help.stderr, "");
	assert.match(help.stdout, /default[^\n]*full-acceptance/i);
	assert.match(help.stdout, /--gate[^\n]*audit-delivery/);
	assert.match(help.stdout, /audit-delivery[^\n]*(?:delivered|delivery)/i);
	const fixture = temporaryDirectory(t, "migration-audit-cli-errors");
	const malformedEvidence = join(fixture, "malformed-evidence.json");
	writeFileSync(malformedEvidence, "{not-json\n");
	const missingEvidence = join(fixture, "absent-evidence.json");
	for (const args of [
		["--gate"],
		["--gate", "--json"],
		["--gate", "-h"],
		["--gate", "nope"],
		["--gate", ""],
		["--gate", "AUDIT-DELIVERY"],
		["--gate=audit-delivery"],
		["--gate", "bogus", "--json"],
		["--unknown"],
		["--runtime-evidence", missingEvidence],
		["--runtime-evidence", malformedEvidence],
		["--gate", "audit-delivery", "--runtime-evidence", malformedEvidence],
	]) {
		const result = spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
		assert.equal(result.status, 2, `${JSON.stringify(args)}: ${result.stderr}`);
		assert.equal(result.stdout, "", JSON.stringify(args));
		assert.match(result.stderr, /^migration-audit:/, JSON.stringify(args));
	}
	assert.equal(existsSync(malformedEvidence), true);
	assert.equal(existsSync(missingEvidence), false);
	assert.equal(existsSync(join(ROOT, "tmp", "--json")), false);
	const reports = [];
	for (const [gate, expectedStatus] of [[[], 1], [["--gate", "full-acceptance"], 1], [["--gate", "audit-delivery"], 0]]) {
		const result = spawnSync(process.execPath, [script, ...gate, "--json"], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
		assert.equal(result.status, expectedStatus, `${gate.join(" ")}: ${result.stderr}`);
		assert.equal(result.stderr, "");
		const report = JSON.parse(result.stdout);
		assert.equal(report.schema, AUDIT_SCHEMA);
		assert.equal(report.complete, false);
		assert.deepEqual(report.conclusions, { fullMigrationAcceptance: "not-accepted", auditDelivery: "delivered" });
		assert.equal(report.summary.passed, 16);
		assert.equal(report.summary.blocked, 1);
		assert.equal(report.summary.total, 17);
		assert.equal(report.summary.verifiedMatrixCells, 0);
		assert.equal(report.summary.unverifiedMatrixCells, 28);
		assert.equal(report.summary.unverifiedReferenceEntries, 5);
		reports.push(report);
	}
	assert.deepEqual(reports[1], reports[0]);
	assert.deepEqual(reports[2], reports[0]);
	for (const [gate, expectedStatus] of [[[], 1], [["--gate", "full-acceptance"], 1], [["--gate", "audit-delivery"], 0]]) {
		const result = spawnSync(process.execPath, [script, ...gate], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
		assert.equal(result.status, expectedStatus, `${gate.join(" ")}: ${result.stderr}`);
		assert.equal(result.stderr, "");
		assert.match(result.stdout, /^audit delivery: DELIVERED$/m);
		assert.match(result.stdout, /^full migration acceptance: NOT ACCEPTED$/m);
		assert.doesNotMatch(result.stdout, /^migration audit: COMPLETE/m);
	}
});

test("T7 structural early return reports not-delivered and never lets the delivery gate succeed", async (t) => {
	const fixture = temporaryDirectory(t, "migration-audit-incomplete-tree");
	const incompleteRoot = join(fixture, "audited-tree");
	const cloned = spawnSync("git", ["clone", "--shared", "--quiet", ROOT, incompleteRoot], { encoding: "utf8", timeout: 120000 });
	assert.equal(cloned.status, 0, cloned.stderr);
	renameSync(join(incompleteRoot, "assets", "home-extensions.mjs"), join(fixture, "withheld-home-extensions.mjs"));
	assert.equal(existsSync(join(ROOT, "assets", "home-extensions.mjs")), true);
	const referenceRoot = join(ROOT, "..", "dsh-agent");
	const report = await auditMigration({ root: incompleteRoot, referenceRoot });
	assert.equal(report.schema, AUDIT_SCHEMA);
	assert.equal(report.complete, false);
	assert.deepEqual(report.conclusions, { fullMigrationAcceptance: "not-accepted", auditDelivery: "not-delivered" });
	assert.equal(checksById(report).get("isolation.homes")?.status, "blocked");
	const expectedPresent = BASELINE_CHECK_IDS.filter((id) => id === "isolation.homes" || !id.startsWith("isolation."));
	for (const id of BASELINE_CHECK_IDS.filter((candidate) => !expectedPresent.includes(candidate))) {
		assert.equal(checksById(report).has(id), false, id);
	}
	assert.deepEqual(report.checks.map((check) => check.id), expectedPresent);
	assert.equal(report.summary.total, 9);
	assert.equal(report.summary.verifiedMatrixCells, 0);
	assert.equal(report.summary.unverifiedMatrixCells, 28);
	const script = join(ROOT, "scripts/migration-audit.mjs");
	for (const gate of [[], ["--gate", "full-acceptance"], ["--gate", "audit-delivery"]]) {
		const result = spawnSync(process.execPath, [script, ...gate, "--json", "--root", incompleteRoot, "--reference", referenceRoot], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
		assert.equal(result.status, 1, `${gate.join(" ")}: ${result.stderr}`);
		assert.equal(result.stderr, "");
		assert.deepEqual(JSON.parse(result.stdout), report);
	}
	const text = spawnSync(process.execPath, [script, "--gate", "audit-delivery", "--root", incompleteRoot, "--reference", referenceRoot], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
	assert.equal(text.status, 1, text.stderr);
	assert.equal(text.stderr, "");
	assert.match(text.stdout, /^audit delivery: NOT DELIVERED$/m);
	assert.match(text.stdout, /^full migration acceptance: NOT ACCEPTED$/m);
});

test("reference parity distinguishes copied tools, managed acquisition and explicit exclusions", async () => {
	const report = await auditMigration({ root: ROOT, referenceRoot: join(ROOT, "..", "dsh-agent") });
	const rows = new Map(report.referenceSurface.map((row) => [row.reference, row]));
	for (const name of ["ai-bridge-with-log", "ai-speed-test", "ai-write", "ccc", "comment-remover", "commit", "deepseek-asr", "deepseek-tts", "gen-img-grsai", "pull-all", "push-all", "trash"]) {
		assert.equal(rows.get(name)?.kind, "copied");
		assert.equal(rows.get(name)?.status, "pass", name);
	}
	for (const name of ["dsh-stop", "dsh-pi-tui-build", "wrong-cmd", "wrong-cmd-subcmd", "wrong-cmd.d"]) {
		assert.equal(rows.get(name)?.kind, "excluded");
		assert.equal(rows.get(name)?.status, "pass", name);
		assert.match(rows.get(name)?.decision ?? "", /ADR/);
	}
	for (const name of ["ai-bridge", "ma", "photocraft-cli", "magpie", "data"]) {
		assert.equal(rows.get(name)?.status, "unverified", name);
	}
	for (const [reference, target] of [["dsh-agent", "pi-agent"], ["dsh-blender", "pi-blender"], ["dsh-jailbreak", "pi-jailbreak"], ["dsh-photocraft", "pi-photocraft"], ["dsh-sillytavern", "pi-sillytavern"], ["dsh-unity", "pi-unity"], ["dsh-upgrade", "pi-upgrade"]]) {
		assert.equal(rows.get(reference)?.kind, "front");
		assert.equal(rows.get(reference)?.target, `bin/${target}`);
		assert.equal(rows.get(reference)?.status, "pass", reference);
	}
	assert.equal(report.referenceSurface.length, 29);
});

test("runtime reference scanning catches real imports and commands but not comments or attribution", (t) => {
	const fixture = temporaryDirectory(t, "migration-audit-scan");
	mkdirSync(join(fixture, "assets"), { recursive: true });
	mkdirSync(join(fixture, "bin"), { recursive: true });
	writeFileSync(join(fixture, "assets/clean.mjs"), "// dsh-agent in a comment\nconst label = 'reference dsh-blender-plugin';\nexport { label };\n");
	writeFileSync(join(fixture, "assets/bad-import.mjs"), "import runtime from '@deepseek-ai/node-addon-system';\nexport default runtime;\n");
	writeFileSync(join(fixture, "assets/bad-command.mjs"), "import { spawnSync } from 'node:child_process';\nspawnSync('dsh-jailbreak', ['--help']);\n");
	writeFileSync(join(fixture, "assets/bad-path.mjs"), "import { readFileSync } from 'node:fs';\nexport const value = readFileSync(join(process.env.HOME, '.dsh/config.json'));\n");
	writeFileSync(join(fixture, "assets/bad-path.py"), "import os\nTARGET = os.path.expanduser(\"~/.dsh\")\n");
	writeFileSync(join(fixture, "assets/bad-shell.sh"), "rm -rf ~/.dsh && cp -a \"$HOME/.dsh\" /backup\n");
	writeFileSync(join(fixture, "assets/bad-worker.py"), "import subprocess\nsubprocess.run([\"dsh-jailbreak\", \"--help\"], check=True)\n");
	writeFileSync(join(fixture, "assets/bad-dynamic.py"), "import importlib\nruntime = importlib.import_module(\"dsh_runtime\")\n");
	writeFileSync(join(fixture, "assets/bad-multi.py"), "import os, dsh_runtime\n");
	mkdirSync(join(fixture, "assets/blender"), { recursive: true });
	writeFileSync(join(fixture, "assets/blender/gateway.mjs"), `${Array(411).fill("").join("\n")}\nconst actual = join(process.env.HOME, "~/.dsh");\n`);
	writeFileSync(join(fixture, "bin/helper"), "#!/bin/sh\n# dsh-agent is only named here\nexec dsh-upgrade --check\n");
	const scan = scanRuntimeReferences(fixture);
	assert.deepEqual(scan.forbidden.map((entry) => `${entry.file}:${entry.kind}`).sort(), [
		"assets/bad-command.mjs:runtime-command",
		"assets/bad-dynamic.py:runtime-import",
		"assets/bad-import.mjs:runtime-import",
		"assets/bad-multi.py:runtime-import",
		"assets/bad-path.mjs:dsh-state-path",
		"assets/bad-path.py:dsh-state-path",
		"assets/bad-shell.sh:dsh-state-path",
		"assets/bad-worker.py:runtime-command",
		"assets/blender/gateway.mjs:dsh-state-path",
		"bin/helper:runtime-command",
	]);
	assert.deepEqual(scan.reviewedCompatibility, []);
});

test("platform matrix accepts only complete shaped runtime evidence for the matching platform", () => {
	const empty = buildPlatformMatrix();
	assert.equal(empty.platforms.length, 4);
	for (const platform of empty.platforms) {
		for (const row of empty.rows) assert.equal(empty.cells[platform][row].state, "not yet verified");
	}
	assert.equal(empty.cells["Native Windows"]["pi-unity"].note.includes("unsupported"), true);

	const invalid = buildPlatformMatrix({
		schema: "unknown",
		platform: "darwin",
		rows: { "pi-agent": { state: "supported and tested", command: "fake", observation: "pretend" } },
	});
	assert.equal(invalid.cells.macOS["pi-agent"].state, "not yet verified");
	assert.equal(invalid.evidenceAccepted, false);

	const fingerprint = shippedSurfaceFingerprint(ROOT);
	const subject = { schema: fingerprint.schema, sourceBase: "f882d8e282fa321dfa8244a059203acc72f7cfd1", sha256: fingerprint.sha256 };
	const rows = {};
	for (const row of empty.rows) {
		rows[row] = {
			state: "supported and tested",
			command: "node --test test/home-runtime-smoke.test.mjs",
			observation: `offline probe passed for ${row}`,
		};
	}
	const passing = buildPlatformMatrix({ schema: RUNTIME_EVIDENCE_SCHEMA, platform: "darwin", subject, rows });
	assert.equal(passing.evidenceAccepted, true);
	for (const row of empty.rows) {
		assert.equal(passing.cells.macOS[row].state, "supported and tested");
		assert.equal(passing.cells.Linux[row].state, "not yet verified");
		assert.equal(passing.cells.WSL2[row].state, "not yet verified");
		assert.equal(passing.cells["Native Windows"][row].state, "not yet verified");
	}
	const homesOnly = { ...rows };
	delete homesOnly["pi-upgrade-and-delivery"];
	const partial = buildPlatformMatrix({ schema: RUNTIME_EVIDENCE_SCHEMA, platform: "darwin", subject, rows: homesOnly });
	assert.equal(partial.evidenceAccepted, true);
	assert.equal(partial.cells.macOS["pi-blender"].state, "supported and tested");
	assert.equal(partial.cells.macOS["pi-upgrade-and-delivery"].state, "not yet verified");
	const unknown = buildPlatformMatrix({ schema: RUNTIME_EVIDENCE_SCHEMA, platform: "darwin", subject, rows: { ...rows, "unmapped-home": rows["pi-agent"] } });
	assert.equal(unknown.evidenceAccepted, false);
	assert.equal(unknown.cells.macOS["pi-agent"].state, "not yet verified");
	const incomplete = buildPlatformMatrix({
		schema: RUNTIME_EVIDENCE_SCHEMA,
		platform: "darwin",
		subject,
		rows: { "pi-agent": { state: "supported and tested", command: "node --test", observation: "" } },
	});
	assert.equal(incomplete.evidenceAccepted, false);
	assert.equal(incomplete.cells.macOS["pi-agent"].state, "not yet verified");
	const recorded = JSON.parse(readFileSync(join(ROOT, "docs/audits/2026-12-26-macos-home-runtime-evidence.json"), "utf8"));
	const verified = buildPlatformMatrix(recorded, { root: ROOT });
	assert.equal(verified.evidenceAccepted, false);
	assert.match(verified.evidenceRejection, /not bound to the current shipped surface/);
	assert.equal(verified.cells.macOS["pi-agent"].state, "not yet verified");
	assert.equal(verified.cells.macOS["pi-unity"].state, "not yet verified");
	assert.equal(verified.cells.Linux["pi-agent"].state, "not yet verified");
	const stale = buildPlatformMatrix({ ...recorded, subject: { ...subject, sha256: "0".repeat(64) } }, { root: ROOT });
	assert.equal(stale.evidenceAccepted, false);
	assert.match(stale.evidenceRejection, /not bound to the current shipped surface/);
	assert.equal(stale.cells.macOS["pi-agent"].state, "not yet verified");
	const unbound = buildPlatformMatrix({ schema: RUNTIME_EVIDENCE_SCHEMA, platform: "darwin", rows }, { root: ROOT });
	assert.equal(unbound.evidenceAccepted, false);
	for (const platform of ["wsl2", "win32"]) {
		const deferred = buildPlatformMatrix({ schema: RUNTIME_EVIDENCE_SCHEMA, platform, subject, rows }, { root: ROOT });
		assert.equal(deferred.evidenceAccepted, false);
		assert.match(deferred.evidenceRejection, /deferred or unsupported/);
		assert.equal(deferred.cells.WSL2["pi-agent"].state, "not yet verified");
		assert.equal(deferred.cells["Native Windows"]["pi-unity"].state, "not yet verified");
	}
	const linux = buildPlatformMatrix({ schema: RUNTIME_EVIDENCE_SCHEMA, platform: "linux", subject, rows }, { root: ROOT });
	assert.equal(linux.evidenceAccepted, true);
	assert.equal(linux.cells.Linux["pi-agent"].state, "supported and tested");
	assert.equal(linux.cells.macOS["pi-agent"].state, "not yet verified");
});

test("copied helpers are compared with the pinned reference blob rather than a mutable worktree", (t) => {
	const fixture = temporaryDirectory(t, "migration-audit-pinned-reference");
	const reference = join(ROOT, "..", "dsh-agent");
	const clone = join(fixture, "reference-clone");
	const targetRoot = join(fixture, "migrated");
	const cloned = spawnSync("git", ["clone", "--shared", "--no-checkout", reference, clone], { encoding: "utf8", timeout: 30000 });
	assert.equal(cloned.status, 0, cloned.stderr);
	const checkedOut = spawnSync("git", ["-C", clone, "checkout", "981f45bfeea037580a66aedcadcc2b8ec6646a6e", "--", "bin"], { encoding: "utf8", timeout: 30000 });
	assert.equal(checkedOut.status, 0, checkedOut.stderr);
	cpSync(join(ROOT, "bin"), join(targetRoot, "bin"), { recursive: true });
	const tampered = Buffer.concat([readFileSync(join(clone, "bin/trash")), Buffer.from("\n: audit-tamper\n")]);
	writeFileSync(join(clone, "bin/trash"), tampered);
	writeFileSync(join(targetRoot, "bin/trash"), tampered);
	const audit = auditReference(targetRoot, clone);
	const rows = new Map(audit.rows.map((row) => [row.reference, row]));
	assert.equal(rows.get("trash").status, "blocked");
	assert.equal(rows.get("trash").referenceSha256 !== rows.get("trash").sha256, true);
	assert.equal(rows.get("ccc").status, "pass");
	assert.equal(audit.inventoryCheck.status, "blocked");
});

test("CLI enforces help, usage, incomplete and malformed-evidence exit contracts without ambiguous option values", () => {
	const script = join(ROOT, "scripts/migration-audit.mjs");
	const help = spawnSync(process.execPath, [script, "--help"], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
	assert.equal(help.status, 0, help.stderr);
	assert.match(help.stdout, /^Read-only migration audit/);
	for (const args of [["--root", "--json"], ["--unknown"], ["--runtime-evidence", join(ROOT, "tmp/absent-audit-evidence.json")]]) {
		const invalid = spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
		assert.equal(invalid.status, 2, `${args.join(" ")}: ${invalid.stderr}`);
		assert.equal(invalid.stdout, "");
		assert.match(invalid.stderr, /^migration-audit:/);
	}
	assert.equal(existsSync(join(ROOT, "tmp", "--json")), false);
	const incomplete = spawnSync(process.execPath, [script, "--json"], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
	assert.equal(incomplete.status, 1, incomplete.stderr);
	const report = JSON.parse(incomplete.stdout);
	assert.equal(report.schema, AUDIT_SCHEMA);
	assert.equal(report.complete, false);
	assert.equal(report.summary.verifiedMatrixCells, 0);
	assert.equal(report.summary.unverifiedReferenceEntries, 5);
});

test("T8 CLI maps failures to form a report to exit 2 with one prefixed diagnostic and empty stdout", () => {
	const script = join(ROOT, "scripts/migration-audit.mjs");
	const missingRoot = join(ROOT, "tmp", `migration-audit-absent-root-${process.pid}-${Date.now()}`);
	assert.equal(existsSync(missingRoot), false);
	let diagnostic;
	for (const args of [[], ["--gate", "full-acceptance"], ["--gate", "audit-delivery"]]) {
		const result = spawnSync(process.execPath, [script, "--root", missingRoot, ...args, "--json"], { cwd: ROOT, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
		const label = args.join(" ") || "default";
		assert.equal(result.status, 2, `${label}: ${result.stderr}`);
		assert.equal(result.stdout, "", label);
		assert.match(result.stderr, /^migration-audit: \S[^\n]*\n$/, label);
		assert.equal(result.stderr.includes(missingRoot), true, label);
		assert.doesNotMatch(result.stderr, /\n\s+at |node:internal|scripts\/migration-audit\.mjs/, label);
		if (diagnostic === undefined) diagnostic = result.stderr;
		assert.equal(result.stderr, diagnostic, label);
	}
	assert.equal(existsSync(missingRoot), false);
});
