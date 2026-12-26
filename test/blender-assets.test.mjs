import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const referenceRoot = join(projectRoot, "third-party/dsh-blender-plugin");
const assetRoot = join(projectRoot, "assets/blender");

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function walkFiles(root) {
	const files = [];
	const visit = (directory) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const full = join(directory, entry.name);
			if (entry.isDirectory()) visit(full);
			else if (entry.isFile()) files.push(relative(root, full).split(sep).join("/"));
		}
	};
	visit(root);
	return files.sort();
}

test("bundled Blender assets carry an unchanged addon archive, runtime tree and required licenses", () => {
	const manifestPath = join(assetRoot, "manifest.json");
	assert.equal(existsSync(manifestPath), true, "assets/blender/manifest.json is missing");
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	assert.equal(manifest.schemaVersion, 1);
	assert.equal(manifest.source.revision, "b56b892bdcc28e8e8798a30e985b9ecf8329ba6d");
	assert.equal(manifest.source.version, "3.1.0-alpha.2");
	const byId = new Map(manifest.components.map((component) => [component.id, component]));
	assert.deepEqual([...byId.keys()], ["addon", "addon-license", "addon-notice", "host-license", "host-notice", "runtime-python", "skill-blender-modeling", "op-contracts", "runtime-vision-worker"]);
	const addon = byId.get("addon");
	assert.equal(addon.version, "2.1.1");
	assert.equal(addon.protocol, 13);
	assert.equal(addon.license, "GPL-3.0-or-later");
	assert.equal(addon.path, "assets/blender/addon/dsh_blender_bridge.zip");
	const referenceArchive = readFileSync(join(referenceRoot, "blender/addon/dsh_blender_bridge.zip"));
	const bundledArchive = readFileSync(join(projectRoot, addon.path));
	assert.deepEqual(bundledArchive, referenceArchive);
	assert.equal(addon.bytes, referenceArchive.length);
	assert.equal(addon.sha256, sha256(referenceArchive));
	for (const [id, license, source, path] of [
		["addon-license", "GPL-3.0-or-later", "blender/addon/LICENSE", "assets/blender/addon/LICENSE"],
		["addon-notice", "GPL-3.0-or-later", "blender/addon/NOTICE", "assets/blender/addon/NOTICE"],
		["host-license", "BSD-3-Clause", "LICENSE", "assets/blender/LICENSE"],
	]) {
		const component = byId.get(id);
		assert.equal(component.license, license);
		assert.equal(component.source, source);
		assert.equal(component.path, path);
		const bytes = readFileSync(join(projectRoot, path));
		assert.deepEqual(bytes, readFileSync(join(referenceRoot, source)));
		assert.equal(component.sha256, sha256(bytes));
		assert.equal(component.bytes, bytes.length);
	}
	const notice = byId.get("host-notice");
	assert.equal(notice.license, "BSD-3-Clause");
	assert.equal(notice.path, "assets/blender/NOTICE.md");
	const noticeText = readFileSync(join(projectRoot, notice.path), "utf8");
	assert.match(noticeText, /sixtyseven67/);
	assert.match(noticeText, /BSD 3-Clause/);
	assert.match(noticeText, /GPL-3\.0-or-later/);
	assert.match(noticeText, /blender-mcp/);
	assert.match(noticeText, /Siddharth Ahuja/);
	assert.match(noticeText, /blender-modeling/);
	assert.match(noticeText, /MIT/);
	assert.equal(notice.sha256, sha256(Buffer.from(noticeText)));
	assert.equal(notice.bytes, Buffer.byteLength(noticeText));
	const runtime = byId.get("runtime-python");
	assert.equal(runtime.license, "BSD-3-Clause");
	assert.equal(runtime.source, "blender/python/dsh_blender_runtime");
	assert.equal(runtime.path, "assets/blender/python/dsh_blender_runtime");
	const referenceFiles = walkFiles(join(referenceRoot, runtime.source));
	const bundledFiles = walkFiles(join(projectRoot, runtime.path));
	assert.deepEqual(bundledFiles, referenceFiles);
	assert.equal(runtime.files.length, referenceFiles.length);
	for (let index = 0; index < referenceFiles.length; index += 1) {
		const relativePath = referenceFiles[index];
		const expected = readFileSync(join(referenceRoot, runtime.source, relativePath));
		const actual = readFileSync(join(projectRoot, runtime.path, relativePath));
		assert.deepEqual(actual, expected, `${relativePath} differs from the pinned reference`);
	assert.deepEqual(runtime.files[index], { path: relativePath, sha256: sha256(expected) });
	}
	const skill = byId.get("skill-blender-modeling");
	assert.equal(skill.license, "MIT");
	assert.equal(skill.source, "skills/blender-modeling");
	assert.equal(skill.path, "assets/blender/skills/blender-modeling");
	const bundledSkillFiles = walkFiles(join(projectRoot, skill.path));
	assert.deepEqual(bundledSkillFiles, [
		"LICENSE",
		"NOTICE.md",
		"SKILL.md",
		"references/modeling-overview.md",
		"references/multiview-calibration.md",
		"references/参考图通用还原SOP.md",
		"references/曲面算法.md",
		"references/验收清单.md",
	]);
	assert.equal(skill.files.length, bundledSkillFiles.length);
	for (let index = 0; index < bundledSkillFiles.length; index += 1) {
		const relativePath = bundledSkillFiles[index];
		const expected = readFileSync(join(referenceRoot, skill.source, relativePath));
		const actual = readFileSync(join(projectRoot, skill.path, relativePath));
		assert.deepEqual(actual, expected, `skill ${relativePath} differs from the pinned reference`);
		assert.deepEqual(skill.files[index], { path: relativePath, sha256: sha256(expected), bytes: expected.length });
		assert.doesNotMatch(actual.toString("utf8"), /(?:~\/|\/)\.dsh(?:\/|\b)/, `skill ${relativePath} must not carry a DSH state path`);
	}
	assert.equal(existsSync(join(projectRoot, skill.path, "README.md")), false);
	assert.equal(existsSync(join(projectRoot, skill.path, "install.sh")), false);
	const skillText = readFileSync(join(projectRoot, skill.path, "SKILL.md"), "utf8");
	assert.match(skillText, /^---\nname: blender-modeling\n/);
	assert.match(skillText, /^license: MIT（融合自 RobLe3\/cc-blender-skill 与 arjun988\/blender-skills，见 NOTICE\.md）$/m);
	assert.match(readFileSync(join(projectRoot, skill.path, "LICENSE"), "utf8"), /^MIT License\n/);
	assert.match(readFileSync(join(projectRoot, skill.path, "NOTICE.md"), "utf8"), /RobLe3\/cc-blender-skill/);
	assert.match(readFileSync(join(projectRoot, skill.path, "NOTICE.md"), "utf8"), /arjun988\/blender-skills/);
	assert.equal(statSync(join(assetRoot, "python/dsh_blender_runtime/__init__.py")).isFile(), true);
	const protocolSource = readFileSync(join(referenceRoot, "runtime/transport/gateway-schema.generated.ts"), "utf8");
	assert.match(protocolSource, /export const ADDON_PROTOCOL_VERSION = 13/);
	assert.match(protocolSource, /export const ADDON_VERSION = '2\.1\.1'/);
});

test("the Blender host keeps one bundled addon and has no alternate bridge or legacy slice", () => {
	for (const retired of ["assets/blender-bridge.py", "assets/blender.mjs", "assets/blender.ts"]) {
		assert.equal(existsSync(join(projectRoot, retired)), false, `${retired} should remain retired`);
	}
	const pythonFiles = walkFiles(join(assetRoot, "python"));
	assert.ok(pythonFiles.every((file) => file.startsWith("dsh_blender_runtime/")));
	const topLevel = readdirSync(assetRoot).sort();
	assert.deepEqual(topLevel, ["LICENSE", "NOTICE.md", "addon", "config.mjs", "contracts", "display", "ext", "ext-check.mjs", "extension.mjs", "gateway.mjs", "home.mjs", "inspect-tool.mjs", "inspect.mjs", "job-args.mjs", "job-executors.mjs", "job-model.mjs", "job-queue.mjs", "job-store.mjs", "manifest.json", "op-catalog.mjs", "op-coverage.json", "op-fixtures.json", "op-gateway.mjs", "op-response.mjs", "op-shape-search.mjs", "op-tool.mjs", "path-guard.mjs", "process-supervisor.mjs", "protocol.mjs", "python", "python-kernel.mjs", "python-tool.mjs", "render-guard.mjs", "run-tool.mjs", "see-tool.mjs", "session-tool.mjs", "session.mjs", "settings.mjs", "skills", "txn.mjs", "virtual-gui-doctor.mjs", "virtual-gui-permission.mjs", "virtual-gui.mjs", "vision", "ws.mjs"]);
});
