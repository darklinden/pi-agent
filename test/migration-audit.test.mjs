import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	AUDIT_SCHEMA,
	RUNTIME_EVIDENCE_SCHEMA,
	auditReference,
	auditMigration,
	buildPlatformMatrix,
	scanRuntimeReferences,
	shippedSurfaceFingerprint,
} from "../scripts/migration-audit.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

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

test("the current repository passes mechanical isolation and manifest checks but is honestly blocked from completion", async () => {
	const report = await auditMigration({ root: ROOT, referenceRoot: join(ROOT, "..", "dsh-agent") });
	assert.equal(report.schema, AUDIT_SCHEMA);
	assert.equal(report.complete, false);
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
	assert.deepEqual(checks.get("isolation.runtime-references").reviewedCompatibility.map((entry) => `${entry.file}:${entry.line}`), ["assets/blender/gateway.mjs:412", "bin/ai-write:79", "bin/ai-write:268"]);
	assert.equal(checks.get("manifests.redteam").tools, 64);
	assert.equal(checks.get("manifests.redteam").skills, 23);
	assert.deepEqual(checks.get("manifests.blender").counts, {
		components: 9,
		files: 212,
		ops: 239,
		delivered: 201,
		pending: 38,
		families: 36,
	});
	assert.equal(checks.get("security.adapted-review").status, "blocked");
	assert.equal(checks.get("security.ticket-26").status, "blocked");
	assert.equal(checks.get("security.digest-coverage").status, "blocked");
	assert.equal(checks.get("parity.blender-coverage").status, "blocked");
	assert.deepEqual(checks.get("parity.blender-coverage").pendingOpNames.slice(0, 4), ["qc_align_rotate", "qc_mask_auto", "qc_metrics", "qc_profile"]);
	assert.equal(checks.get("parity.blender-coverage").pendingOpNames.length, 38);
	assert.equal(checks.get("parity.blender-coverage").pendingOwners["15"], 3);
	assert.equal(Object.values(checks.get("parity.blender-coverage").pendingOwners).reduce((total, count) => total + count, 0), 38);
	assert.ok(report.gaps.some((gap) => gap.id === "security.adapted-review"));
	assert.ok(report.gaps.some((gap) => gap.id === "security.ticket-26"));
	assert.ok(report.gaps.some((gap) => gap.id === "parity.blender-coverage"));
	assert.equal(report.platformMatrix.cells.macOS["pi-agent"].state, "not yet verified");
	assert.equal(report.platformMatrix.cells.macOS["pi-upgrade-and-delivery"].state, "not yet verified");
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
	assert.equal(verified.evidenceAccepted, true);
	assert.equal(verified.cells.macOS["pi-agent"].state, "supported and tested");
	assert.equal(verified.cells.macOS["pi-unity"].state, "supported and tested");
	assert.equal(verified.cells.macOS["pi-upgrade-and-delivery"].state, "not yet verified");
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
	assert.match(help.stdout, /^Read-only migration completion audit/);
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
