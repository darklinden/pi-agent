import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { HomeExtensionError, reconcileHomeExtensions, skillEntries } from "../assets/home-extensions.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const skillSource = join(projectRoot, "assets/blender/skills/blender-modeling");
const fixtures = new Set();

after(() => {
	const failures = [];
	for (const root of fixtures) {
		const result = spawnSync(join(projectRoot, "bin/trash"), [root], { encoding: "utf8" });
		if (result.status !== 0) failures.push(`${root}: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
	}
	assert.deepEqual(failures, []);
});

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	const root = mkdtempSync(join(projectRoot, "tmp", `blender-skill-mount-${label}-`));
	fixtures.add(root);
	return root;
}

function reconcile(root, homeName, options = {}) {
	const agentDir = join(root, "pi-home", homeName);
	const backupsRoot = join(root, "backups");
	const result = reconcileHomeExtensions({
		root: projectRoot,
		agentDir,
		homeName,
		backupsRoot,
		...options,
	});
	return { agentDir, backupsRoot, result };
}

test("only pi-blender owns the bundled blender-modeling skill and repeated reconciliation is unchanged", () => {
	const root = fixture("owners");
	const patterns = /(?:~\/|\/)\.dsh(?:\/|\b)/;
	for (const homeName of ["pi-blender", "pi-agent", "pi-jailbreak", "pi-photocraft", "pi-sillytavern", "pi-unity"]) {
		const { agentDir, result } = reconcile(root, homeName);
		const skillPath = join(agentDir, "skills/blender-modeling");
		if (homeName === "pi-blender") {
			assert.deepEqual(result.skills, [skillPath]);
			assert.deepEqual(result.skillActions, [{ entry: "skill:blender-modeling", state: "created", target: skillSource }]);
			assert.equal(Object.hasOwn(result, "skillActions"), true);
			assert.equal(result.actions.filter((action) => action.entry === "skill:blender-modeling").length, 1);
			assert.equal(lstatSync(skillPath).isSymbolicLink(), true);
			assert.equal(realpathSync(skillPath), realpathSync(skillSource));
			assert.match(readFileSync(join(skillPath, "SKILL.md"), "utf8"), /^---\nname: blender-modeling\n/);
			assert.match(readFileSync(join(skillPath, "LICENSE"), "utf8"), /^MIT License\n/);
			assert.match(readFileSync(join(skillPath, "NOTICE.md"), "utf8"), /MIT/);
			assert.equal(existsSync(join(result.agentDir, ".dsh")), false);
			assert.doesNotMatch(JSON.stringify(result), patterns);
		} else {
			assert.deepEqual(result.skills, [], homeName);
			assert.deepEqual(result.skillActions, [], homeName);
			assert.equal(result.actions.some((action) => String(action.entry).startsWith("skill:")), false, homeName);
			assert.equal(existsSync(join(agentDir, "skills")), false, homeName);
			assert.equal(existsSync(join(agentDir, "skills/blender-modeling")), false, homeName);
			assert.equal(existsSync(join(agentDir, ".dsh")), false, homeName);
		}
	}
	const second = reconcile(root, "pi-blender");
	assert.deepEqual(second.result.skillActions, [{ entry: "skill:blender-modeling", state: "unchanged", target: skillSource }]);
	assert.equal(second.result.actions.every((action) => action.state === "unchanged"), true);
	assert.equal(existsSync(second.backupsRoot), false);
	assert.deepEqual(skillEntries({ root: projectRoot, homeName: "pi-agent" }), []);
	assert.deepEqual(skillEntries({ root: projectRoot, homeName: "pi-blender" }), [
		{ id: "skill:blender-modeling", name: "blender-modeling", relativeSource: "assets/blender/skills/blender-modeling", sourcePath: skillSource },
	]);
});

test("skill mounting honors dry-run and backs up conflicting user content without deleting it", () => {
	const dryRoot = fixture("dry");
	const agentDir = join(dryRoot, "pi-home/pi-blender");
	const dry = reconcile(dryRoot, "pi-blender", { dryRun: true });
	assert.equal(dry.result.dryRun, true);
	assert.deepEqual(dry.result.skills, [join(agentDir, "skills/blender-modeling")]);
	assert.deepEqual(dry.result.skillActions, [
		{ entry: "skill:blender-modeling", state: "planned-created", target: skillSource },
	]);
	assert.equal(existsSync(agentDir), false);
	assert.equal(existsSync(dry.backupsRoot), false);

	const conflictRoot = fixture("conflict");
	const conflictAgent = join(conflictRoot, "pi-home/pi-blender");
	const userSkill = join(conflictAgent, "skills/blender-modeling");
	mkdirSync(userSkill, { recursive: true });
	writeFileSync(join(userSkill, "SKILL.md"), "---\nname: blender-modeling\ndescription: user-owned\n---\n");
	writeFileSync(join(userSkill, "notes.txt"), "keep me\n");
	const planned = reconcile(conflictRoot, "pi-blender", { dryRun: true });
	const plannedSkill = planned.result.skillActions.find((action) => action.entry === "skill:blender-modeling");
	assert.equal(plannedSkill.state, "planned-conflict-backed-up");
	assert.equal(lstatSync(userSkill).isDirectory(), true);
	assert.equal(readFileSync(join(userSkill, "notes.txt"), "utf8"), "keep me\n");
	assert.equal(existsSync(planned.backupsRoot), false);

	const applied = reconcile(conflictRoot, "pi-blender");
	const appliedSkill = applied.result.skillActions.find((action) => action.entry === "skill:blender-modeling");
	assert.equal(appliedSkill.state, "conflict-backed-up");
	assert.equal(lstatSync(userSkill).isSymbolicLink(), true);
	assert.equal(realpathSync(userSkill), realpathSync(skillSource));
	assert.match(appliedSkill.backup, /backups\/skills\/pi-blender\/.*-blender-modeling$/);
	assert.equal(readFileSync(join(appliedSkill.backup, "notes.txt"), "utf8"), "keep me\n");
	assert.match(readFileSync(join(appliedSkill.backup, "SKILL.md"), "utf8"), /description: user-owned/);
	assert.equal(applied.result.warnings.some((warning) => warning.includes("conflicts with a managed skill link")), true);

	const directoryRoot = fixture("skills-directory");
	const blockedAgent = join(directoryRoot, "pi-home/pi-blender");
	mkdirSync(blockedAgent, { recursive: true });
	writeFileSync(join(blockedAgent, "skills"), "not a directory\n");
	const replaced = reconcile(directoryRoot, "pi-blender");
	const directoryAction = replaced.result.skillActions.find((action) => action.entry === "skills");
	assert.equal(directoryAction.state, "conflict-backed-up");
	assert.equal(readFileSync(directoryAction.backup, "utf8"), "not a directory\n");
	assert.equal(lstatSync(join(blockedAgent, "skills")).isDirectory(), true);
	assert.equal(lstatSync(join(blockedAgent, "skills")).isSymbolicLink(), false);
	assert.equal(realpathSync(join(blockedAgent, "skills/blender-modeling")), realpathSync(skillSource));
});

test("an incomplete bundled skill fails reconciliation before writing any agent state", () => {
	const root = fixture("missing-skill");
	const realAssets = join(projectRoot, "assets");
	const realBlender = join(realAssets, "blender");
	mkdirSync(join(root, "assets/blender/skills/blender-modeling"), { recursive: true });
	for (const name of readdirSync(realAssets)) {
		if (name === "blender") continue;
		const source = join(realAssets, name);
		symlinkSync(source, join(root, "assets", name), lstatSync(source).isDirectory() ? "dir" : "file");
	}
	for (const name of readdirSync(realBlender)) {
		if (name === "skills") continue;
		const source = join(realBlender, name);
		symlinkSync(source, join(root, "assets/blender", name), lstatSync(source).isDirectory() ? "dir" : "file");
	}
	const partialSkill = join(root, "assets/blender/skills/blender-modeling");
	symlinkSync(join(skillSource, "LICENSE"), join(partialSkill, "LICENSE"));
	symlinkSync(join(skillSource, "NOTICE.md"), join(partialSkill, "NOTICE.md"));
	symlinkSync(join(skillSource, "references"), join(partialSkill, "references"), "dir");
	symlinkSync(join(projectRoot, "third-party"), join(root, "third-party"), "dir");
	const agentDir = join(root, "pi-home/pi-blender");
	assert.throws(
		() =>
			reconcileHomeExtensions({
				root,
				agentDir,
				homeName: "pi-blender",
				backupsRoot: join(root, "backups"),
				env: {},
				platform: process.platform,
				arch: process.arch,
			}),
		(error) => error instanceof HomeExtensionError && error.code === "missing_shared_plumbing" && /bundled skill assets are incomplete/.test(error.message) && /blender-modeling SKILL\.md/.test(error.message),
	);
	assert.equal(existsSync(agentDir), false);
	assert.equal(existsSync(join(root, "backups")), false);
});
