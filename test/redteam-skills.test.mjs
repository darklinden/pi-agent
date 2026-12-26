import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	REDTEAM_BUNDLED_SKILL_NAMES,
	REDTEAM_SKILL_MANIFEST,
	syncBundledRedteamSkills,
} from "../assets/redteam/bundled-skills.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REFERENCE = join(ROOT, "../dsh-agent/third-party/dsh-purge-community");
const TRASH = join(ROOT, "bin", "trash");
const EXPECTED_NAMES = [
	"active-scan",
	"asset-correlation",
	"browser-automation",
	"chisel-tunnel",
	"cn-proxy-pool",
	"credential-attack",
	"dir-bruteforce",
	"fofa-recon",
	"frp-tunnel",
	"fscan-intranet",
	"gogo-intranet",
	"kimi-webbridge",
	"lateral-movement",
	"nuclei-scan",
	"passive-recon",
	"recon-pipeline",
	"redteam-setup",
	"shell-handler",
	"suo5-tunnel",
	"unauth-exploit",
	"vps-reverse-shell",
	"web-fingerprint",
	"webshell-toolkit",
];

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function fixture(t, label = "skills") {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `redteam-${label}-`));
	t.after(() => {
		const cleaned = spawnSync(TRASH, [dir], {
			encoding: "utf8",
			timeout: 30000,
			env: { PATH: process.env.PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr || cleaned.error?.message);
	});
	const home = join(dir, "pi-home", "pi-jailbreak");
	mkdirSync(home, { recursive: true });
	return { dir, home };
}

test("bundled skill manifest pins exactly twenty-three reference runbooks and upstream notices", () => {
	assert.deepEqual([...REDTEAM_BUNDLED_SKILL_NAMES], EXPECTED_NAMES);
	assert.equal(new Set(REDTEAM_BUNDLED_SKILL_NAMES).size, 23);
	assert.equal(REDTEAM_SKILL_MANIFEST.total, 23);
	assert.equal(REDTEAM_SKILL_MANIFEST.schema, "pi-jailbreak.redteam-skill-catalog.v1");
	assert.equal(REDTEAM_SKILL_MANIFEST.reference.package, "dsh-purge-community");
	assert.equal(REDTEAM_SKILL_MANIFEST.reference.version, "1.8.22");
	assert.equal(REDTEAM_SKILL_MANIFEST.reference.commit, "1ef536a6df80e09db1d488bc5b5dd37a0c36548c");
	assert.equal(REDTEAM_SKILL_MANIFEST.reference.path, "skills/redteam");
	assert.deepEqual(REDTEAM_SKILL_MANIFEST.skills.map((entry) => entry.name), EXPECTED_NAMES);
	for (const entry of REDTEAM_SKILL_MANIFEST.skills) {
		const file = join(ROOT, "assets/redteam/skills", entry.file);
		const bytes = readFileSync(file);
		assert.equal(entry.file, `${entry.name}.md`);
		assert.equal(entry.bytes, bytes.length);
		assert.equal(entry.sha256, sha256(bytes));
		const header = bytes.toString("utf8").split("\n").slice(0, 8).join("\n");
		assert.match(header, new RegExp(`^name: ${entry.name}$`, "m"));
		if (existsSync(REFERENCE)) {
			assert.deepEqual(bytes, readFileSync(join(REFERENCE, "skills/redteam", entry.file)));
		}
	}
	for (const [local, reference] of [
		["LICENSE", "LICENSE"],
		["UPSTREAM-LICENSE", "docs/redteam-upstream-LICENSE"],
		["DISCLOSURE", "docs/redteam-upstream-DISCLOSURE"],
	]) {
		const bytes = readFileSync(join(ROOT, "assets/redteam", local));
		assert.equal(bytes.length > 0, true);
		if (existsSync(REFERENCE)) assert.deepEqual(bytes, readFileSync(join(REFERENCE, reference)));
	}
	const catalog = JSON.parse(readFileSync(join(ROOT, "assets/redteam/catalog.json"), "utf8"));
	assert.deepEqual(catalog.skills, {
		manifest: "skills-manifest.json",
		schema: REDTEAM_SKILL_MANIFEST.schema,
		total: REDTEAM_SKILL_MANIFEST.total,
		scope: "explicit redteam mode only",
	});
	const notice = readFileSync(join(ROOT, "assets/redteam/NOTICE.md"), "utf8");
	assert.match(notice, /23 reference runbooks/);
	assert.match(notice, /copied byte-for-byte/);
	assert.match(notice, /standard.*unrestricted.*neither registers redteam tools/s);
	assert.doesNotMatch(notice, /Pending ticket|Until those tickets land/);
});

test("explicit sync copies all bundled skills and notices privately, idempotently and without touching personal skills", (t) => {
	const { home } = fixture(t, "sync");
	mkdirSync(join(home, "skills"), { recursive: true });
	const personal = join(home, "skills", "passive-recon.md");
	const personalBytes = Buffer.from("---\nname: passive-recon\ndescription: PERSONAL COPY\n---\nkeep me\n");
	writeFileSync(personal, personalBytes, { mode: 0o600 });
	const first = syncBundledRedteamSkills({ agentDir: home });
	const skillRoot = join(home, "redteam", "skills");
	assert.equal(first.root, skillRoot);
	assert.equal(first.total, 23);
	assert.deepEqual(first.written, EXPECTED_NAMES);
	assert.deepEqual(first.unchanged, []);
	assert.equal(statSync(join(home, "redteam")).mode & 0o777, 0o700);
	assert.equal(statSync(skillRoot).mode & 0o777, 0o700);
	assert.deepEqual(readdirSync(skillRoot).sort(), EXPECTED_NAMES.map((name) => `${name}.md`));
	for (const entry of REDTEAM_SKILL_MANIFEST.skills) {
		const dest = join(skillRoot, entry.file);
		assert.deepEqual(readFileSync(dest), readFileSync(join(ROOT, "assets/redteam/skills", entry.file)));
		assert.equal(lstatSync(dest).isFile(), true);
		assert.equal(lstatSync(dest).nlink, 1);
		assert.equal(statSync(dest).mode & 0o777, 0o600);
	}
	for (const name of ["LICENSE", "UPSTREAM-LICENSE", "DISCLOSURE", "NOTICE.md"]) {
		const dest = join(home, "redteam", name);
		assert.deepEqual(readFileSync(dest), readFileSync(join(ROOT, "assets/redteam", name)));
		assert.equal(statSync(dest).mode & 0o777, 0o600);
		assert.ok(first.attribution.includes(dest));
	}
	assert.deepEqual(readFileSync(personal), personalBytes);
	const second = syncBundledRedteamSkills({ agentDir: home });
	assert.deepEqual(second.written, []);
	assert.deepEqual(second.unchanged, EXPECTED_NAMES);
	writeFileSync(join(skillRoot, "active-scan.md"), "drifted", { mode: 0o644 });
	chmodSync(join(skillRoot, "asset-correlation.md"), 0o644);
	const repaired = syncBundledRedteamSkills({ agentDir: home });
	assert.deepEqual(repaired.written, ["active-scan", "asset-correlation"]);
	assert.equal(statSync(join(skillRoot, "active-scan.md")).mode & 0o777, 0o600);
	assert.equal(statSync(join(skillRoot, "asset-correlation.md")).mode & 0o777, 0o600);
	assert.deepEqual(readFileSync(join(skillRoot, "active-scan.md")), readFileSync(join(ROOT, "assets/redteam/skills/active-scan.md")));
	assert.deepEqual(readFileSync(personal), personalBytes);
});

test("bundled skill sync refuses linked or hard-linked destinations before writing anything", (t) => {
	const { dir, home } = fixture(t, "sync-guard");
	const root = join(home, "redteam");
	const skillRoot = join(root, "skills");
	mkdirSync(skillRoot, { recursive: true });
	const outside = join(dir, "outside.md");
	writeFileSync(outside, "outside", { mode: 0o600 });
	symlinkSync(outside, join(skillRoot, "active-scan.md"));
	assert.throws(() => syncBundledRedteamSkills({ agentDir: home }), (error) => error.code === "REDTEAM_SKILL_SYNC_UNSAFE");
	assert.equal(readFileSync(outside, "utf8"), "outside");
	assert.equal(existsSync(join(skillRoot, "asset-correlation.md")), false);
	assert.equal(existsSync(join(root, "LICENSE")), false);

	const secondHome = join(dir, "second", "pi-jailbreak");
	mkdirSync(join(secondHome, "redteam", "skills"), { recursive: true });
	const linked = join(secondHome, "redteam", "skills", "passive-recon.md");
	writeFileSync(outside, "outside-hardlink", { mode: 0o600 });
	linkSync(outside, linked);
	assert.throws(() => syncBundledRedteamSkills({ agentDir: secondHome }), (error) => error.code === "REDTEAM_SKILL_SYNC_UNSAFE");
	assert.equal(readFileSync(outside, "utf8"), "outside-hardlink");
	assert.equal(existsSync(join(secondHome, "redteam", "LICENSE")), false);
	assert.equal(existsSync(join(secondHome, "redteam", "skills", "active-scan.md")), false);
});
