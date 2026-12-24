import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	installPinnedDependencies,
	inspectPinnedDependencies,
	loadPinnedBaseline,
	verifyPinnedSources,
} from "../assets/pinned-dependencies.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
let fixtureNumber = 0;

function createFixtureRoot(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	fixtureNumber += 1;
	return mkdtempSync(join(projectRoot, "tmp", `pinned-dependencies-${label}-${fixtureNumber}-`));
}

function sha512Integrity(content) {
	return `sha512-${createHash("sha512").update(content).digest("base64")}`;
}

function sha256(content) {
	return createHash("sha256").update(content).digest("hex");
}

function treeDigestFromFiles(files) {
	const digest = createHash("sha256");
	for (const name of Object.keys(files).sort()) {
		const content = Buffer.from(files[name]);
		digest.update(`f\0${name}\0-\0${content.length}\0`);
		digest.update(content);
	}
	return digest.digest("hex");
}

function cacheEntry(integrity) {
	return `${Buffer.from(integrity.slice("sha512-".length), "base64").toString("hex")}.tgz`;
}

function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeManifest(root, relativePath, manifest) {
	writeJson(join(root, relativePath, "package.json"), manifest);
}

function attachReview(root, baseline) {
	const review = "docs/security/third-party-plugins.md";
	const text = "# Fixture security review\n\nReviewed 2026-12-24.\n";
	mkdirSync(dirname(join(root, review)), { recursive: true });
	writeFileSync(join(root, review), text);
	baseline.review = review;
	baseline.reviewSha256 = sha256(Buffer.from(text));
	return baseline;
}

function createTarball(root, name, manifest, files = {}) {
	const work = join(root, `.tar-work-${name.replace(/[^a-z0-9-]/gi, "-")}`);
	const packageDir = join(work, "package");
	writeJson(join(packageDir, "package.json"), manifest);
	for (const [relativePath, content] of Object.entries(files)) {
		const target = join(packageDir, relativePath);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
	const archive = join(work, "archive.tgz");
	const tar = spawnSync("tar", ["-czf", archive, "-C", work, "package"], { encoding: "utf8" });
	assert.equal(tar.status, 0, tar.stderr);
	return readFileSync(archive);
}

function writeCache(root, content, integrity) {
	const cacheDir = join(root, "cache");
	mkdirSync(cacheDir, { recursive: true });
	writeFileSync(join(cacheDir, cacheEntry(integrity)), content);
	return cacheDir;
}

function createSinglePackageFixture(options = {}) {
	const root = createFixtureRoot(options.label ?? "single");
	const extensionManifest = {
		name: "@fixture/extension",
		version: "1.0.0",
		dependencies: { "@fixture/runtime": "1.2.3" },
	};
	writeManifest(root, "third-party/fixture/packages/extension", extensionManifest);
	const runtimeManifest = {
		name: "@fixture/runtime",
		version: "1.2.3",
		license: "MIT",
		engines: { node: ">=1" },
		scripts: {
			preinstall: "node lifecycle.cjs preinstall",
			install: "node lifecycle.cjs install",
			postinstall: "node lifecycle.cjs postinstall",
			prepare: "node lifecycle.cjs prepare",
		},
	};
	if (options.archiveManifest) Object.assign(runtimeManifest, options.archiveManifest);
	const licenseText = "MIT License\n\nCopyright (c) fixture\n";
	const files = {
		"index.js": 'export const fixture = "locked";\n',
		...(options.withLicense ? { LICENSE: licenseText } : {}),
		"lifecycle.cjs": [
			'const { writeFileSync } = require("node:fs");',
			'const { join } = require("node:path");',
			'writeFileSync(join(__dirname, "lifecycle-ran"), process.argv[2] ?? "unknown");',
			"",
		].join("\n"),
	};
	const archive = createTarball(root, "runtime", runtimeManifest, files);
	const integrity = options.integrity ?? sha512Integrity(archive);
	const runtime = {
		name: "@fixture/runtime",
		version: "1.2.3",
		integrity,
		resolved: "https://registry.invalid/@fixture/runtime/-/runtime-1.2.3.tgz",
		license: "MIT",
		engines: { node: ">=1" },
		installedTreeSha256: options.installedTreeSha256 ?? treeDigestFromFiles({
			"package.json": `${JSON.stringify(runtimeManifest, null, 2)}\n`,
			...files,
		}),
		destination: "third-party/fixture/packages/extension/node_modules/@fixture/runtime",
	};
	if (options.omitEngines) delete runtime.engines;
	if (options.artifactEngine) runtime.engines = { node: options.artifactEngine };
	if (options.withLicense) {
		runtime.licenseFile = {
			path: "LICENSE",
			spdx: "MIT",
			sha256: options.licenseFileHash ?? sha256(Buffer.from(licenseText)),
		};
	}
	const lockfile = {
		name: extensionManifest.name,
		version: extensionManifest.version,
		lockfileVersion: 3,
		packages: {
			"": { name: extensionManifest.name, version: extensionManifest.version },
			"node_modules/@fixture/runtime": {
				name: "@fixture/runtime",
				version: "1.2.3",
				resolved: runtime.resolved,
				integrity,
				license: "MIT",
				engines: { node: ">=1" },
			},
		},
	};
	if (options.lockfile) options.lockfile(lockfile, runtime);
	const lockPath = join(root, "third-party/fixture/package-lock.json");
	writeJson(lockPath, lockfile);
	const baseline = {
		schemaVersion: 1,
		reviewedAt: "2026-12-24",
		review: "docs/security/third-party-plugins.md",
		sources: [],
		installs: [
			{
				id: "fixture-extension",
				package: {
					name: extensionManifest.name,
					version: extensionManifest.version,
					manifest: "third-party/fixture/packages/extension/package.json",
				},
				engine: options.engine ?? { node: ">=1" },
				lockfile: {
					path: "third-party/fixture/package-lock.json",
					format: "npm-lockfile-v3",
					sha256: options.lockSha256 ?? sha256(readFileSync(lockPath)),
				},
				roots: ["third-party/fixture/packages/extension/node_modules"],
				artifacts: [runtime],
			},
		],
	};
	attachReview(root, baseline);
	const baselinePath = join(root, "assets/third-party-baseline.json");
	writeJson(baselinePath, baseline);
	const cacheDir = options.archive === null
		? join(root, "cache")
		: writeCache(root, options.archive ?? archive, integrity);
	mkdirSync(cacheDir, { recursive: true });
	return {
		root,
		baselinePath,
		cacheDir,
		archive,
		integrity,
		baseline,
		writeBaseline() {
			writeJson(baselinePath, baseline);
		},
	};
}

test("offline fixture install extracts only the locked package and never runs lifecycle scripts", async () => {
	const fixture = createSinglePackageFixture();
	const before = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(before.ok, false);
	assert.equal(before.installs[0].state, "missing");
	assert.equal(existsSync(join(fixture.root, "third-party/fixture/packages/extension/node_modules")), false);

	const result = await installPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(result.ok, true);
	const installed = join(fixture.root, "third-party/fixture/packages/extension/node_modules");
	assert.deepEqual(readdirSync(installed), ["@fixture"]);
	const runtimeDir = join(installed, "@fixture/runtime");
	assert.deepEqual(readdirSync(runtimeDir).sort(), ["index.js", "lifecycle.cjs", "package.json"]);
	assert.equal(readFileSync(join(runtimeDir, "index.js"), "utf8"), 'export const fixture = "locked";\n');
	assert.equal(existsSync(join(runtimeDir, "lifecycle-ran")), false);
	const after = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(after.ok, true);
	assert.equal(after.installs[0].state, "ready");
	assert.deepEqual(result.installs[0].installed, ["@fixture/runtime@1.2.3"]);
});

test("lock drift, a missing lock entry, and a corrupted offline cache fail before replacing installed dependencies", async () => {
	const fixture = createSinglePackageFixture({ label: "fail-closed" });
	await installPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	const runtimeDir = join(fixture.root, "third-party/fixture/packages/extension/node_modules/@fixture/runtime");
	writeFileSync(join(runtimeDir, "keep.txt"), "previous install");

	fixture.baseline.installs[0].lockfile.sha256 = "0".repeat(64);
	fixture.writeBaseline();
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
		}),
		(error) => error.code === "lock_drift",
	);
	assert.equal(readFileSync(join(runtimeDir, "keep.txt"), "utf8"), "previous install");

	const missingEntry = createSinglePackageFixture({
		label: "missing-lock-entry",
		lockfile(lock) {
			delete lock.packages["node_modules/@fixture/runtime"];
		},
	});
	await assert.rejects(
		installPinnedDependencies({
			root: missingEntry.root,
			baselinePath: missingEntry.baselinePath,
			cacheDir: missingEntry.cacheDir,
			offline: true,
		}),
		(error) => error.code === "lock_mismatch",
	);
	assert.equal(existsSync(join(missingEntry.root, "third-party/fixture/packages/extension/node_modules")), false);

	fixture.baseline.installs[0].lockfile.sha256 = sha256(readFileSync(join(fixture.root, "third-party/fixture/package-lock.json")));
	fixture.writeBaseline();
	writeFileSync(join(fixture.cacheDir, cacheEntry(fixture.integrity)), "not the reviewed tarball");
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
		}),
		(error) => error.code === "integrity_mismatch",
	);
	assert.equal(readFileSync(join(runtimeDir, "keep.txt"), "utf8"), "previous install");
});

test("missing, unsupported, and archive-missing engines fail closed without installing", async () => {
	const missing = createSinglePackageFixture({ label: "missing-engine", omitEngines: true });
	await assert.rejects(
		installPinnedDependencies({
			root: missing.root,
			baselinePath: missing.baselinePath,
			cacheDir: missing.cacheDir,
			offline: true,
		}),
		(error) => error.code === "missing_engine",
	);
	assert.equal(existsSync(join(missing.root, "third-party/fixture/packages/extension/node_modules")), false);

	const unsupported = createSinglePackageFixture({ label: "unsupported-engine", artifactEngine: ">=999" });
	await assert.rejects(
		installPinnedDependencies({
			root: unsupported.root,
			baselinePath: unsupported.baselinePath,
			cacheDir: unsupported.cacheDir,
			offline: true,
		}),
		(error) => error.code === "unsupported_engine",
	);
	assert.equal(existsSync(join(unsupported.root, "third-party/fixture/packages/extension/node_modules")), false);

	const archiveMissing = createSinglePackageFixture({
		label: "archive-missing-engine",
		archiveManifest: { engines: undefined },
	});
	await assert.rejects(
		installPinnedDependencies({
			root: archiveMissing.root,
			baselinePath: archiveMissing.baselinePath,
			cacheDir: archiveMissing.cacheDir,
			offline: true,
		}),
		(error) => error.code === "missing_engine",
	);
	assert.equal(existsSync(join(archiveMissing.root, "third-party/fixture/packages/extension/node_modules")), false);
});

test("reviewed license text is verified and a mismatch fails closed", async () => {
	const reviewed = createSinglePackageFixture({ label: "license-reviewed", withLicense: true });
	const installed = await installPinnedDependencies({
		root: reviewed.root,
		baselinePath: reviewed.baselinePath,
		cacheDir: reviewed.cacheDir,
		offline: true,
	});
	assert.equal(installed.ok, true);
	const runtimeDir = join(reviewed.root, "third-party/fixture/packages/extension/node_modules/@fixture/runtime");
	assert.equal(readFileSync(join(runtimeDir, "LICENSE"), "utf8"), "MIT License\n\nCopyright (c) fixture\n");
	const ready = await inspectPinnedDependencies({
		root: reviewed.root,
		baselinePath: reviewed.baselinePath,
		cacheDir: reviewed.cacheDir,
		offline: true,
	});
	assert.equal(ready.ok, true);
	writeFileSync(join(runtimeDir, "LICENSE"), "different license text\n");
	const drifted = await inspectPinnedDependencies({
		root: reviewed.root,
		baselinePath: reviewed.baselinePath,
		cacheDir: reviewed.cacheDir,
		offline: true,
	});
	assert.equal(drifted.ok, false);
	assert.equal(drifted.installs[0].state, "drifted");

	const mismatched = createSinglePackageFixture({ label: "license-mismatch", withLicense: true, licenseFileHash: "0".repeat(64) });
	await assert.rejects(
		installPinnedDependencies({
			root: mismatched.root,
			baselinePath: mismatched.baselinePath,
			cacheDir: mismatched.cacheDir,
			offline: true,
		}),
		(error) => error.code === "license_mismatch",
	);
	assert.equal(existsSync(join(mismatched.root, "third-party/fixture/packages/extension/node_modules")), false);
});

test("installed runtime code, extra files, and symlink replacement are detected", async () => {
	const fixture = createSinglePackageFixture({ label: "tree-digest" });
	await installPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	const runtimeDir = join(fixture.root, "third-party/fixture/packages/extension/node_modules/@fixture/runtime");
	const entryPath = join(runtimeDir, "index.js");
	const original = readFileSync(entryPath, "utf8");
	writeFileSync(entryPath, 'export const fixture = "tampered";\n');
	const tampered = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(tampered.ok, false);
	assert.equal(tampered.installs[0].state, "drifted");
	assert.match(tampered.installs[0].issues.join("\n"), /tree digest differs/);
	writeFileSync(entryPath, original);
	assert.equal((await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	})).ok, true);
	writeFileSync(join(runtimeDir, "extra.js"), "export const extra = true;\n");
	const extra = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(extra.ok, false);
	assert.match(extra.installs[0].issues.join("\n"), /tree digest differs/);
	const moved = join(runtimeDir, "..", "runtime-moved");
	renameSync(runtimeDir, moved);
	symlinkSync(moved, runtimeDir, "dir");
	const linked = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(linked.ok, false);
	assert.match(linked.installs[0].issues.join("\n"), /not a regular file or directory|not a regular directory/);

	const wrongTree = createSinglePackageFixture({ label: "tree-mismatch", installedTreeSha256: "0".repeat(64) });
	await assert.rejects(
		installPinnedDependencies({
			root: wrongTree.root,
			baselinePath: wrongTree.baselinePath,
			cacheDir: wrongTree.cacheDir,
			offline: true,
		}),
		(error) => error.code === "installed_tree_mismatch",
	);
	assert.equal(existsSync(join(wrongTree.root, "third-party/fixture/packages/extension/node_modules")), false);
});

test("missing or stale review records are unverified and block installation", async () => {
	const fixture = createSinglePackageFixture({ label: "review-stale" });
	const reviewPath = join(fixture.root, fixture.baseline.review);
	writeFileSync(reviewPath, `${readFileSync(reviewPath, "utf8")}\nchanged after review\n`);
	const stale = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(stale.ok, false);
	assert.equal(stale.reviewStatus.issue, "review_stale");
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
		}),
		(error) => error.code === "review_unverified",
	);
	fixture.baseline.review = "docs/security/missing-review.md";
	fixture.writeBaseline();
	const missing = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(missing.ok, false);
	assert.equal(missing.reviewStatus.issue, "review_missing");
});

test("a later root swap failure restores earlier roots and reports the original failure", async () => {
	const fixture = createSinglePackageFixture({ label: "rollback" });
	const firstRoot = join(fixture.root, "third-party/fixture/packages/extension/node_modules");
	mkdirSync(firstRoot, { recursive: true });
	writeFileSync(join(firstRoot, "previous.txt"), "previous install\n");
	const blockedParent = join(fixture.root, "third-party/fixture/blocked");
	writeFileSync(blockedParent, "not a directory\n");
	fixture.baseline.installs[0].roots.push("third-party/fixture/blocked/node_modules");
	fixture.writeBaseline();
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
		}),
		(error) => error.code !== "rollback_failed",
	);
	assert.equal(readFileSync(join(firstRoot, "previous.txt"), "utf8"), "previous install\n");
	assert.deepEqual(readdirSync(firstRoot), ["previous.txt"]);
});

test("a failed multi-root fresh install removes earlier roots that had no previous tree", async () => {
	const fixture = createSinglePackageFixture({ label: "rollback-fresh" });
	const firstRoot = join(fixture.root, "third-party/fixture/packages/extension/node_modules");
	assert.equal(existsSync(firstRoot), false);
	const blockedParent = join(fixture.root, "third-party/fixture/blocked");
	writeFileSync(blockedParent, "not a directory\n");
	fixture.baseline.installs[0].roots.push("third-party/fixture/blocked/node_modules");
	fixture.writeBaseline();
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
		}),
		(error) => error.code !== "rollback_failed",
	);
	assert.equal(existsSync(firstRoot), false);
});

test("workspace links resolve from the package-local dependency layout", async () => {
	const root = createFixtureRoot("workspace-link");
	const extensionDir = "third-party/fixture/packages/extension";
	const workspaceDir = "third-party/fixture/packages/workspace";
	const extensionManifest = {
		name: "@fixture/extension",
		version: "1.0.0",
		dependencies: { "@fixture/workspace": "1.0.0" },
	};
	const workspaceManifest = {
		name: "@fixture/workspace",
		version: "1.0.0",
		license: "MIT",
		dependencies: { "@fixture/runtime": "1.2.3" },
	};
	writeManifest(root, extensionDir, extensionManifest);
	writeManifest(root, workspaceDir, workspaceManifest);
	const runtimeManifest = {
		name: "@fixture/runtime",
		version: "1.2.3",
		license: "MIT",
		engines: { node: ">=1" },
	};
	const archive = createTarball(root, "workspace-runtime", runtimeManifest, {
		"index.js": 'export const runtime = "present";\n',
	});
	const integrity = sha512Integrity(archive);
	const resolved = "https://registry.invalid/@fixture/runtime/-/runtime-1.2.3.tgz";
	const lockfile = {
		lockfileVersion: 3,
		packages: {
			"": { name: "@fixture/extension", version: "1.0.0" },
			[`${workspaceDir}/node_modules/@fixture/runtime`]: {
				name: "@fixture/runtime",
				version: "1.2.3",
				resolved,
				integrity,
				license: "MIT",
				engines: { node: ">=1" },
			},
		},
	};
	const lockPath = join(root, "third-party/fixture/package-lock.json");
	writeJson(lockPath, lockfile);
	const baseline = {
		schemaVersion: 1,
		reviewedAt: "2026-12-24",
		review: "docs/security/third-party-plugins.md",
		sources: [],
		installs: [
			{
				id: "linked-extension",
				package: {
					name: extensionManifest.name,
					version: extensionManifest.version,
					manifest: `${extensionDir}/package.json`,
				},
				engine: { node: ">=1" },
				lockfile: {
					path: "third-party/fixture/package-lock.json",
					format: "npm-lockfile-v3",
					sha256: sha256(readFileSync(lockPath)),
				},
				roots: [`${extensionDir}/node_modules`, `${workspaceDir}/node_modules`],
				artifacts: [
					{
						name: "@fixture/runtime",
						version: "1.2.3",
						integrity,
						resolved,
						license: "MIT",
						engines: { node: ">=1" },
						installedTreeSha256: treeDigestFromFiles({
							"package.json": `${JSON.stringify(runtimeManifest, null, 2)}\n`,
							"index.js": 'export const runtime = "present";\n',
						}),
						destination: `${workspaceDir}/node_modules/@fixture/runtime`,
					},
					{
						name: "@fixture/workspace",
						version: "1.0.0",
						license: "MIT",
						source: workspaceDir,
						link: `${extensionDir}/node_modules/@fixture/workspace`,
					},
				],
			},
		],
	};
	attachReview(root, baseline);
	const baselinePath = join(root, "assets/third-party-baseline.json");
	writeJson(baselinePath, baseline);
	const cacheDir = writeCache(root, archive, integrity);
	const result = await installPinnedDependencies({ root, baselinePath, cacheDir, offline: true });
	assert.equal(result.ok, true);
	const linkPath = join(root, extensionDir, "node_modules/@fixture/workspace");
	assert.equal(readlinkSync(linkPath), "../../../workspace");
	const runtimePath = join(root, workspaceDir, "node_modules/@fixture/runtime/index.js");
	assert.equal(readFileSync(runtimePath, "utf8"), 'export const runtime = "present";\n');
	const inspected = await inspectPinnedDependencies({ root, baselinePath, cacheDir, offline: true });
	assert.equal(inspected.ok, true);
});

test("platform artifacts install only the matching native engine and absence fails closed", async () => {
	const root = createFixtureRoot("platform");
	writeManifest(root, "third-party/fixture/extension", { name: "@fixture/native-user", version: "1.0.0" });
	const baseManifest = { name: "@fixture/native-base", version: "2.0.0", license: "MIT", engines: { node: ">=1" } };
	const variantManifest = { name: "@fixture/native-base-darwin-arm64", version: "2.0.0", license: "MIT", engines: { node: ">=1" }, os: ["darwin"], cpu: ["arm64"] };
	const otherVariantManifest = { name: "@fixture/native-base-linux-x64", version: "2.0.0", license: "MIT", engines: { node: ">=1" }, os: ["linux"], cpu: ["x64"] };
	const baseArchive = createTarball(root, "native-base", baseManifest, { "index.js": "export default 2;\n" });
	const variantArchive = createTarball(root, "native-variant", variantManifest, { "index.js": "export default 2;\n" });
	const otherVariantArchive = createTarball(root, "native-other", otherVariantManifest, { "index.js": "export default 2;\n" });
	const baseIntegrity = sha512Integrity(baseArchive);
	const variantIntegrity = sha512Integrity(variantArchive);
	const otherVariantIntegrity = sha512Integrity(otherVariantArchive);
	const lockText = [
		"lockfileVersion: '9.0'",
		"",
		"packages:",
		"",
		...[
			["@fixture/native-base@2.0.0", baseIntegrity],
			["@fixture/native-base-darwin-arm64@2.0.0", variantIntegrity],
			["@fixture/native-base-linux-x64@2.0.0", otherVariantIntegrity],
		].flatMap(([name, integrity]) => [`  '${name}':`, `    resolution: {integrity: ${integrity}}`, ""]),
	].join("\n");
	const lockPath = join(root, "third-party/fixture/pnpm-lock.yaml");
	mkdirSync(dirname(lockPath), { recursive: true });
	writeFileSync(lockPath, lockText);
	const manifests = {
		"native-base": baseManifest,
		"native-base-darwin-arm64": variantManifest,
		"native-base-linux-x64": otherVariantManifest,
	};
	const makeArtifact = (name, integrity, platform) => ({
		name: `@fixture/${name}`,
		version: "2.0.0",
		integrity,
		resolved: `https://registry.invalid/@fixture/${name}/-/${name}-2.0.0.tgz`,
		license: "MIT",
		engines: { node: ">=1" },
		installedTreeSha256: treeDigestFromFiles({
			"package.json": `${JSON.stringify(manifests[name], null, 2)}\n`,
			"index.js": "export default 2;\n",
		}),
		...(platform ? { os: platform.os, cpu: platform.cpu } : {}),
		destination: `third-party/fixture/extension/node_modules/@fixture/${name}`,
	});
	const artifacts = [
		makeArtifact("native-base", baseIntegrity),
		makeArtifact("native-base-darwin-arm64", variantIntegrity, { os: "darwin", cpu: "arm64" }),
		makeArtifact("native-base-linux-x64", otherVariantIntegrity, { os: "linux", cpu: "x64" }),
	];
	const baseline = {
		schemaVersion: 1,
		reviewedAt: "2026-12-24",
		review: "docs/security/third-party-plugins.md",
		sources: [],
		installs: [
			{
				id: "native-fixture",
				package: {
					name: "@fixture/native-user",
					version: "1.0.0",
					manifest: "third-party/fixture/extension/package.json",
				},
				engine: { node: ">=1" },
				supportedPlatforms: ["darwin", "linux", "win32"],
				lockfile: { path: "third-party/fixture/pnpm-lock.yaml", format: "pnpm-lockfile-v9", sha256: sha256(readFileSync(lockPath)) },
				roots: ["third-party/fixture/extension/node_modules"],
				platformGroup: ["@fixture/native-base-darwin-arm64", "@fixture/native-base-linux-x64"],
				artifacts,
			},
		],
	};
	attachReview(root, baseline);
	const baselinePath = join(root, "assets/third-party-baseline.json");
	writeJson(baselinePath, baseline);
	const cacheDir = join(root, "cache");
	mkdirSync(cacheDir, { recursive: true });
	writeFileSync(join(cacheDir, cacheEntry(baseIntegrity)), baseArchive);
	writeFileSync(join(cacheDir, cacheEntry(variantIntegrity)), variantArchive);
	const result = await installPinnedDependencies({ root, baselinePath, cacheDir, offline: true, platform: "darwin", arch: "arm64" });
	assert.deepEqual(result.installs[0].installed, ["@fixture/native-base@2.0.0", "@fixture/native-base-darwin-arm64@2.0.0"]);
	assert.deepEqual(result.installs[0].skipped, ["@fixture/native-base-linux-x64@2.0.0"]);
	const nodeModules = join(root, "third-party/fixture/extension/node_modules/@fixture");
	assert.deepEqual(readdirSync(nodeModules).sort(), ["native-base", "native-base-darwin-arm64"]);

	await assert.rejects(
		installPinnedDependencies({ root, baselinePath, cacheDir, offline: true, platform: "win32", arch: "x64" }),
		(error) => error.code === "missing_engine",
	);
});

test("the CLI installs and checks a fixture offline with machine-readable output", () => {
	const fixture = createSinglePackageFixture({ label: "cli" });
	const script = join(projectRoot, "assets/pinned-dependencies.mjs");
	const shared = ["--root", fixture.root, "--baseline", fixture.baselinePath, "--cache-dir", fixture.cacheDir, "--offline", "--json"];
	const installed = spawnSync(process.execPath, [script, "install", ...shared], { encoding: "utf8" });
	assert.equal(installed.status, 0, installed.stderr);
	const report = JSON.parse(installed.stdout);
	assert.equal(report.ok, true);
	assert.equal(report.offline, true);
	assert.deepEqual(report.installs[0].installed, ["@fixture/runtime@1.2.3"]);
	const checked = spawnSync(process.execPath, [script, "check", ...shared], { encoding: "utf8" });
	assert.equal(checked.status, 0, checked.stderr);
	const state = JSON.parse(checked.stdout);
	assert.equal(state.ok, true);
	assert.equal(state.installs[0].state, "ready");
	const help = spawnSync(process.execPath, [script, "--help"], { encoding: "utf8" });
	assert.equal(help.status, 0);
	assert.match(help.stdout, /^Usage:/);
	const usage = spawnSync(process.execPath, [script, "--not-a-flag"], { encoding: "utf8" });
	assert.equal(usage.status, 2);
});

test("source commit drift is reported and blocks installation", async () => {
	const fixture = createSinglePackageFixture({ label: "source-drift" });
	const sourcePath = "third-party/fixture-source";
	const sourceDir = join(fixture.root, sourcePath);
	mkdirSync(sourceDir, { recursive: true });
	writeFileSync(join(sourceDir, "source.txt"), "reviewed\n");
	const git = (args) => {
		const result = spawnSync("git", ["-C", sourceDir, ...args], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	git(["init", "-q"]);
	git(["add", "source.txt"]);
	git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "reviewed"]);
	const reviewed = git(["rev-parse", "HEAD"]);
	fixture.baseline.sources = [{ path: sourcePath, url: "https://example.invalid/fixture.git", commit: reviewed }];
	fixture.writeBaseline();
	assert.equal(verifyPinnedSources(fixture.root, fixture.baseline)[0].ok, true);
	writeFileSync(join(sourceDir, "source.txt"), "unreviewed working-tree edit\n");
	const dirty = verifyPinnedSources(fixture.root, fixture.baseline)[0];
	assert.equal(dirty.ok, false);
	assert.equal(dirty.issue, "worktree_drift");
	assert.equal(dirty.worktreeClean, false);
	const dirtyInspection = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(dirtyInspection.ok, false);
	assert.equal(dirtyInspection.sources[0].issue, "worktree_drift");
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
		}),
		(error) => error.code === "source_drift",
	);
	assert.equal(existsSync(join(fixture.root, "third-party/fixture/packages/extension/node_modules")), false);
	writeFileSync(join(sourceDir, "source.txt"), "changed\n");
	git(["add", "source.txt"]);
	git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "changed"]);
	const inspected = await inspectPinnedDependencies({
		root: fixture.root,
		baselinePath: fixture.baselinePath,
		cacheDir: fixture.cacheDir,
		offline: true,
	});
	assert.equal(inspected.ok, false);
	assert.equal(inspected.sources[0].issue, "commit_drift");
	await assert.rejects(
		installPinnedDependencies({
			root: fixture.root,
			baselinePath: fixture.baselinePath,
			cacheDir: fixture.cacheDir,
			offline: true,
			verifySources: false,
		}),
		(error) => error.code === "source_drift",
	);
	assert.equal(existsSync(join(fixture.root, "third-party/fixture/packages/extension/node_modules")), false);
});

test("the production baseline matches tracked submodules, lockfiles, and the recorded review", () => {
	const baseline = loadPinnedBaseline(projectRoot);
	const expectedSources = new Map([
		["third-party/narumiruna-pi-extensions", "3c2f0cbb8a3f53fe6e40c572883b503f93a199d4"],
		["third-party/yandy-pi-packages", "01176b6e412c6a75b4b344bed4a923f8eeed6ad3"],
		["third-party/ai-bridge", "2873a11a714b7be5b136085ab683758cead29d85"],
		["third-party/micro-agent", "342c524fca7bfaf9fa2ade3d666f70b377359ccf"],
		["third-party/dsh-blender-plugin", "b56b892bdcc28e8e8798a30e985b9ecf8329ba6d"],
		["third-party/dsh-sillytavern-presets", "ee6edd916c005c92b180531e7d406dd4aef0335f"],
		["third-party/dsh-purge-community", "1ef536a6df80e09db1d488bc5b5dd37a0c36548c"],
		["third-party/pi-permission-rules", "380f3a3150025d60a682b75d26a6414ca92a86c9"],
	]);
	assert.equal(baseline.sources.length, expectedSources.size);
	const gitmodules = readFileSync(join(projectRoot, ".gitmodules"), "utf8");
	const configuredPaths = [...gitmodules.matchAll(/^\s*path = (.+)$/gm)].map((match) => match[1]);
	assert.deepEqual(new Set(configuredPaths), new Set(expectedSources.keys()));
	assert.equal(configuredPaths.includes("third-party/picc-permission-modes"), false);
	for (const source of baseline.sources) {
		assert.equal(source.commit, expectedSources.get(source.path));
		const head = spawnSync("git", ["-C", join(projectRoot, source.path), "rev-parse", "HEAD"], { encoding: "utf8" });
		assert.equal(head.status, 0, head.stderr);
		assert.equal(head.stdout.trim(), source.commit);
		if (source.licensePath) {
			assert.equal(existsSync(join(projectRoot, source.path, source.licensePath)), true);
		} else {
			assert.equal(source.license, "NOASSERTION");
			assert.match(source.notice, /No LICENSE file/);
		}
		if (source.lockfile) {
			assert.equal(sha256(readFileSync(join(projectRoot, source.lockfile.path))), source.lockfile.sha256);
		}
	}
	const sourceStates = verifyPinnedSources(projectRoot, baseline);
	assert.equal(sourceStates.every((source) => source.ok), true);
	const review = readFileSync(join(projectRoot, baseline.review), "utf8");
	assert.equal(baseline.reviewSha256, sha256(readFileSync(join(projectRoot, baseline.review))));
	assert.match(review, new RegExp(baseline.reviewedAt));
	for (const source of baseline.sources) {
		assert.match(review, new RegExp(source.commit));
		assert.match(review, new RegExp(source.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		assert.match(review, new RegExp(source.license));
		if (source.lockfile) assert.match(review, new RegExp(source.lockfile.sha256));
	}
	for (const install of baseline.installs) {
		assert.equal(sha256(readFileSync(join(projectRoot, install.lockfile.path))), install.lockfile.sha256);
		assert.match(review, new RegExp(install.lockfile.sha256));
		for (const artifact of install.artifacts) {
			assert.match(review, new RegExp(artifact.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
			assert.match(review, new RegExp(artifact.version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
			assert.match(review, new RegExp(artifact.license));
			if (artifact.integrity) {
				assert.match(review, new RegExp(artifact.integrity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
				assert.match(artifact.installedTreeSha256, /^[a-f0-9]{64}$/);
				assert.match(review, new RegExp(artifact.installedTreeSha256));
				assert.match(artifact.licenseFile.sha256, /^[a-f0-9]{64}$/);
				assert.match(review, new RegExp(artifact.licenseFile.sha256));
				assert.match(review, new RegExp(artifact.licenseFile.spdx));
			}
		}
	}
	const addon = baseline.installs.find((install) => install.id === "pi-sandbox").artifacts.find((artifact) => artifact.name === "@deepseek-ai/node-addon-system");
	assert.equal(addon.license, "BSD-3-Clause");
	assert.equal(addon.licenseFile.spdx, "MIT");
	assert.match(addon.licenseNotice, /manifest declares BSD-3-Clause.*LICENSE text is MIT/);
	const shared = baseline.installs.find((install) => install.id === "pi-sandbox").artifacts.find((artifact) => artifact.name === "@yandy0725/pi-shared");
	assert.equal(shared.version, "0.0.0");
	assert.equal(shared.license, "MIT");
	assert.equal(shared.source, "third-party/yandy-pi-packages/pi-shared");
	assert.equal(shared.link, "third-party/yandy-pi-packages/pi-sandbox/node_modules/@yandy0725/pi-shared");
	const cargoInventory = readFileSync(join(projectRoot, "docs/security/third-party-cargo-inventory.md"), "utf8");
	for (const name of ["ai-bridge", "micro-agent"]) {
		const source = baseline.sources.find((candidate) => candidate.path === `third-party/${name}`);
		assert.match(cargoInventory, new RegExp(source.lockfile.sha256));
	}
	assert.match(cargoInventory, /\| `ai-bridge` \| 0\.1\.0 \| NOASSERTION \|/);
	assert.match(cargoInventory, /\| `ma` \| 0\.1\.0 \| NOASSERTION \|/);
});

test("production workspace links resolve the sandbox shared runtime modules", () => {
	const sandboxEntry = join(projectRoot, "third-party/yandy-pi-packages/pi-sandbox/index.ts");
	const requireFromSandbox = createRequire(sandboxEntry);
	for (const moduleName of ["settings", "host", "notify-contract", "dialog", "subagent-contract"]) {
		assert.equal(
			requireFromSandbox.resolve(`@yandy0725/pi-shared/${moduleName}`),
			join(projectRoot, `third-party/yandy-pi-packages/pi-shared/src/${moduleName}.ts`),
		);
	}
	assert.equal(
		readlinkSync(join(projectRoot, "third-party/yandy-pi-packages/pi-sandbox/node_modules/@yandy0725/pi-shared")),
		"../../../pi-shared",
	);
});
