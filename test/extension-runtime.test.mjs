import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, "assets/prepare-extension-runtime.mjs");
const KIT = "third-party/narumiruna-pi-extensions/packages/pi-tui-kit";

function fixture(t, label) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const root = mkdtempSync(join(ROOT, "tmp/extension-runtime-" + label + "-"));
	t.after(() => {
		const cleaned = spawnSync(join(ROOT, "bin/trash"), [root], { encoding: "utf8" });
		assert.equal(cleaned.status, 0, cleaned.stderr);
	});
	mkdirSync(join(root, "assets"), { recursive: true });
	cpSync(join(ROOT, "assets/extension-runtime-baseline.json"), join(root, "assets/extension-runtime-baseline.json"));
	for (const file of ["package.json", "tsconfig.build.json"]) cpSync(join(ROOT, KIT, file), join(root, KIT, file));
	cpSync(join(ROOT, KIT, "dist"), join(root, KIT, "dist"), { recursive: true });
	mkdirSync(join(root, "tmp"), { recursive: true });
	return root;
}

function check(root, extra = []) {
	return spawnSync(process.execPath, [SCRIPT, "--root", root, "--check", ...extra], { encoding: "utf8" });
}

test("prepared extension runtime check pins every file, byte count, tree digest and compiler version", (t) => {
	const root = fixture(t, "baseline");
	const passed = check(root);
	assert.equal(passed.status, 0, passed.stderr);
	const report = JSON.parse(passed.stdout);
	assert.equal(report.files, 130);
	assert.equal(report.bytes, 589778);
	assert.equal(report.treeSha256, "98cd148ffe6bde0c11aa01997f01e8928b1c932000558c3b316d4ef43607f131");
	assert.equal(report.compilerVersion, "6.0.2");
	const dist = join(root, KIT, "dist");
	appendFileSync(join(dist, "types.js"), "\n;globalThis.__syntheticTamper = 1;\n");
	const tampered = check(root);
	assert.equal(tampered.status, 1);
	assert.match(tampered.stderr, /digest mismatch/);
});

test("prepared extension runtime check rejects extra outputs, hard links, symlinks and invalid baselines", (t) => {
	const extraRoot = fixture(t, "extra");
	writeFileSync(join(extraRoot, KIT, "dist", "unreviewed.js"), "export const synthetic = true;\n");
	const extra = check(extraRoot);
	assert.equal(extra.status, 1);
	assert.match(extra.stderr, /digest mismatch/);

	const hardRoot = fixture(t, "hardlink");
	const outside = join(hardRoot, "outside.txt");
	writeFileSync(outside, "synthetic");
	renameSync(join(hardRoot, KIT, "dist", "types.js"), join(hardRoot, "types-original.js"));
	linkSync(outside, join(hardRoot, KIT, "dist", "types.js"));
	const hard = check(hardRoot);
	assert.equal(hard.status, 1);
	assert.match(hard.stderr, /hard links/);

	const linkRoot = fixture(t, "symlink");
	renameSync(join(linkRoot, KIT, "dist", "types.js"), join(linkRoot, "types-original.js"));
	symlinkSync(outside, join(linkRoot, KIT, "dist", "types.js"));
	const linked = check(linkRoot);
	assert.equal(linked.status, 1);
	assert.match(linked.stderr, /not regular|links/);
	const rootLink = fixture(t, "root-symlink");
	renameSync(join(rootLink, KIT, "dist"), join(rootLink, "dist-reviewed"));
	symlinkSync(join(rootLink, "dist-reviewed"), join(rootLink, KIT, "dist"));
	const linkedRoot = check(rootLink);
	assert.equal(linkedRoot.status, 1);
	assert.match(linkedRoot.stderr, /dist/);

	const baselineRoot = fixture(t, "baseline-bad");
	const baselinePath = join(baselineRoot, "assets/extension-runtime-baseline.json");
	const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
	baseline.treeDigest.files = 129;
	writeFileSync(baselinePath, JSON.stringify(baseline));
	const badBaseline = check(baselineRoot);
	assert.equal(badBaseline.status, 1);
	assert.match(badBaseline.stderr, /digest mismatch/);
});

test("extension runtime generation refuses a compiler that is not the reviewed exact version", (t) => {
	const root = fixture(t, "compiler");
	const fake = join(root, "fake-tsc");
	const log = join(root, "fake-tsc.log");
	writeFileSync(fake, ["#!/bin/sh", 'if [ "$1" = "--version" ]; then echo "Version 6.0.0"; exit 0; fi', `echo invoked >> '${log}'`, "exit 0", ""].join("\n"));
	chmodSync(fake, 0o700);
	const result = spawnSync(process.execPath, [SCRIPT, "--root", root, "--tsc", fake], { encoding: "utf8" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /reviewed TypeScript compiler 6\.0\.2 is required.*reports 6\.0\.0/);
	assert.throws(() => readFileSync(log, "utf8"), { code: "ENOENT" });
});
