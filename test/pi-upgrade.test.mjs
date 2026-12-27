import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { baselineSummary, inspectReviewedBaseline } from "../assets/reviewed-baseline.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const hasZsh = spawnSync("zsh", ["--version"], { encoding: "utf8" }).status === 0;

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	return mkdtempSync(join(projectRoot, "tmp", `pi-upgrade-${label}-`));
}

function writeText(path, content) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function writeExecutable(path, content) {
	writeText(path, content);
	chmodSync(path, 0o755);
}

function sha256(content) {
	return createHash("sha256").update(content).digest("hex");
}

function git(args, cwd, env = {}) {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...env },
	});
	assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
	return result.stdout.trim();
}

function gitRepo(dir) {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	git(["config", "user.name", "Fixture"], dir);
	git(["config", "user.email", "fixture@example.invalid"], dir);
	git(["config", "commit.gpgsign", "false"], dir);
	return {
		commit(message) {
			git(["add", "-A"], dir);
			git(["commit", "-q", "-m", message], dir);
			return git(["rev-parse", "HEAD"], dir);
		},
	};
}

function basePath(root) {
	return [join(root, "fakebin"), dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
}

function upgrade(root, args, env = {}) {
	mkdirSync(join(root, "tmpdir"), { recursive: true });
	mkdirSync(join(root, "operator-home"), { recursive: true });
	return spawnSync("zsh", [join(root, "bin/pi-upgrade"), ...args], {
		cwd: root,
		encoding: "utf8",
		env: {
			PATH: basePath(root),
			HOME: join(root, "operator-home"),
			TMPDIR: join(root, "tmpdir"),
			LANG: "C",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_ALLOW_PROTOCOL: "file",
			...env,
		},
	});
}

const PINNED_STUB = [
	'import { appendFileSync } from "node:fs";',
	"const args = process.argv.slice(2);",
	'if (process.env.PI_UPGRADE_TEST_PINNED_LOG) appendFileSync(process.env.PI_UPGRADE_TEST_PINNED_LOG, `pinned ${args.join(" ")}\\n`);',
	'const action = args.includes("install") ? "install" : "check";',
	'if (action === "check") { process.stdout.write("ready   pi-sandbox\\n"); process.exit(0); }',
	'process.exit(Number(process.env.PI_UPGRADE_TEST_DEPS_EXIT ?? "0"));',
	"",
].join("\n");

function copyCore(root) {
	mkdirSync(join(root, "bin"), { recursive: true });
	mkdirSync(join(root, "assets"), { recursive: true });
	mkdirSync(join(root, "fakebin"), { recursive: true });
	for (const relative of [
		"bin/pi-upgrade",
		"assets/reviewed-baseline.mjs",
		"assets/home-extensions.mjs",
		"assets/external-tools-baseline.json",
	]) {
		const destination = join(root, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(join(projectRoot, relative), destination);
		if (relative === "bin/pi-upgrade") chmodSync(destination, 0o755);
	}
	writeText(join(root, "assets/pinned-dependencies.mjs"), PINNED_STUB);
	writeText(
		join(root, "assets/third-party-baseline.json"),
		JSON.stringify({
			schemaVersion: 1,
			reviewedAt: "2026-12-24",
			review: "docs/security/third-party-plugins.md",
			reviewSha256: "0".repeat(64),
			sources: [],
			installs: [],
		}),
	);
	return root;
}

function coreFixture(label) {
	const root = fixture(label);
	copyCore(root);
	return root;
}

function snapshot(root) {
	const rows = [];
	const visit = (path, relativePath) => {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) rows.push({ path: relativePath, type: "link", target: readlinkSync(path) });
		else if (stat.isDirectory()) {
			rows.push({ path: relativePath, type: "directory" });
			for (const name of readdirSync(path).sort()) visit(join(path, name), relativePath ? `${relativePath}/${name}` : name);
		} else rows.push({ path: relativePath, type: "file", content: readFileSync(path, "utf8"), mtimeMs: stat.mtimeMs });
	};
	visit(root, "");
	return rows;
}

function seedRustCurrent(root, name) {
	const subdir = name === "ma" ? "micro-agent" : "ai-bridge";
	const sub = join(root, "third-party", subdir);
	mkdirSync(sub, { recursive: true });
	writeText(join(sub, "Cargo.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
	const repo = gitRepo(sub);
	const commit = repo.commit("seed");
	mkdirSync(join(root, "bin"), { recursive: true });
	writeExecutable(join(root, "bin", name), "#!/bin/sh\nexit 0\n");
	writeText(join(root, "var/build", `${name}.commit`), commit);
	return commit;
}

function fakeCargo(root, exitCode) {
	writeExecutable(
		join(root, "fakebin", "cargo"),
		["#!/bin/sh", 'if [ -n "$PI_UPGRADE_TEST_LOG" ]; then printf "cargo %s\\n" "$*" >> "$PI_UPGRADE_TEST_LOG"; fi', `exit ${exitCode}`, ""].join("\n"),
	);
}

function makeSubmoduleSuper(root) {
	const origin = join(root, "origin-repo");
	const originRepo = gitRepo(origin);
	writeText(join(origin, "file.txt"), "one\n");
	const c1 = originRepo.commit("one");
	writeText(join(origin, "file.txt"), "two\n");
	git(["add", "-A"], origin);
	git(["commit", "-q", "-m", "two"], origin);
	const c2 = git(["rev-parse", "HEAD"], origin);
	git(["init", "-q", "-b", "main"], root);
	git(["config", "user.name", "Fixture"], root);
	git(["config", "user.email", "fixture@example.invalid"], root);
	git(["config", "commit.gpgsign", "false"], root);
	git(["add", "-A"], root);
	git(["commit", "-q", "-m", "core"], root);
	git(["-c", "protocol.file.allow=always", "submodule", "add", "-b", "main", origin, "third-party/demo"], root);
	const sub = join(root, "third-party/demo");
	git(["checkout", "-q", c1], sub);
	git(["add", "third-party/demo"], root);
	git(["commit", "-q", "-m", "pin c1"], root);
	return { origin, c1, c2, sub };
}

function writeBaseline(root, sources, extra = {}) {
	writeText(
		join(root, "assets/third-party-baseline.json"),
		JSON.stringify(
			{
				schemaVersion: 1,
				reviewedAt: "2026-12-24",
				review: "docs/security/third-party-plugins.md",
				reviewSha256: "0".repeat(64),
				sources,
				installs: extra.installs ?? [],
			},
			null,
			2,
		),
	);
}

test("--help lists every documented flag and environment override", { skip: !hasZsh }, () => {
	const root = coreFixture("help");
	const result = upgrade(root, ["--help"]);
	assert.equal(result.status, 0, result.stderr);
	for (const token of [
		"-n, --check",
		"--no-pi",
		"--no-submodules",
		"--no-build",
		"--no-photocraft",
		"--no-magpie",
		"--no-magpie-portable",
		"--no-home-links",
		"PHOTOCRAFT_CLI",
		"PHOTOCRAFT_CLI_VERSION",
		"MAGPIE_CLI_VERSION",
		"MAGPIE_CLI_PORTABLE",
		"@earendil-works/pi-coding-agent@latest",
	]) {
		assert.ok(result.stdout.includes(token), `help is missing ${token}`);
	}
	assert.equal(statSync(join(root, "bin/pi-upgrade")).mode & 0o111, 0o111);
});

test("usage errors exit 2 before any work", { skip: !hasZsh }, () => {
	const root = coreFixture("usage");
	for (const args of [
		["--not-a-flag"],
		["stray"],
		["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"],
	]) {
		const result = upgrade(root, args);
		assert.equal(result.status, 2, `expected usage exit for ${args.join(" ")}: ${result.stderr}`);
	}
	assert.match(upgrade(root, ["--not-a-flag"]).stderr, /unknown option/);
	assert.match(
		upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"]).stderr,
		/nothing to do/,
	);
});

test("--check reports state and changes no file or link", { skip: !hasZsh }, () => {
	const root = coreFixture("check-nomutation");
	const log = join(root, "invocation.log");
	for (const [name, body] of [
		["npm", "exit 0"],
		["curl", "exit 0"],
	]) {
		writeExecutable(join(root, "fakebin", name), `#!/bin/sh\nprintf '${name} %s\\n' "$*" >> "${log}"\n${body}\n`);
	}
	seedHomeSources(root);
	mkdirSync(join(root, "pi-home/pi-agent/extensions"), { recursive: true });
	mkdirSync(join(root, "operator-home"), { recursive: true });
	mkdirSync(join(root, "tmpdir"), { recursive: true });
	const before = snapshot(root);
	const result = upgrade(root, ["--check"], { PI_UPGRADE_TEST_LOG: log });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.deepEqual(snapshot(root), before);
	assert.equal(existsSync(log), false, "check must not invoke npm or curl");
	for (const token of [
		"pi-upgrade --check",
		"submodules",
		"reviewed baseline",
		"dependencies: ready",
		"rust ai-bridge",
		"photocraft-cli:",
		"magpie-cli:",
		"home links:",
		"home links: pi-agent: incomplete (00-pi-permission.ts:planned-created",
		"pi: global npm available",
	]) {
		assert.ok(result.stdout.includes(token), `check output missing ${token}: ${result.stdout}`);
	}
});

test("--check reports submodule ahead/behind from the last fetch without fetching", { skip: !hasZsh }, () => {
	const root = coreFixture("check-submodule");
	const { c1, c2, sub } = makeSubmoduleSuper(root);
	const result = upgrade(root, ["--check", "--no-pi", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"]);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /third-party\/demo: behind 1 vs origin\/main/);
	assert.equal(git(["rev-parse", "HEAD"], sub), c1);
	assert.notEqual(c1, c2);
});

test("submodule update fast-forwards every tracked submodule to its branch tip", { skip: !hasZsh }, () => {
	const root = coreFixture("submodule-ff");
	const { c2, sub } = makeSubmoduleSuper(root);
	const result = upgrade(root, ["--no-pi", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"]);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.equal(git(["rev-parse", "HEAD"], sub), c2);
	assert.match(result.stdout, /updated: third-party\/demo/);
	assert.match(result.stdout, /submodules: 1 updated, 0 skipped, 0 failed/);
});

test("reviewed baseline reports matching, stale and lockfile drift as unreviewed", () => {
	const root = fixture("reviewed-baseline");
	const repo = join(root, "third-party/demo");
	writeText(join(repo, "file.txt"), "reviewed\n");
	writeText(join(repo, "package-lock.json"), '{\n  "lockfileVersion": 3\n}\n');
	const r = gitRepo(repo);
	const reviewed = r.commit("reviewed");
	const lockHash = sha256(readFileSync(join(repo, "package-lock.json")));
	writeBaseline(root, [{ path: "third-party/demo", commit: reviewed, lockfile: { path: "third-party/demo/package-lock.json", sha256: lockHash } }]);
	const matching = inspectReviewedBaseline({ root });
	assert.equal(matching.ok, true);
	assert.equal(matching.sources[0].state, "match");
	assert.equal(matching.lockfiles[0].state, "match");
	assert.match(baselineSummary(matching), /match \(1\/1 sources, 1\/1 lockfiles\)/);
	assert.equal(baselineSummary(matching).includes("security-accepted"), false);

	writeText(join(repo, "file.txt"), "changed\n");
	const changed = r.commit("changed");
	assert.notEqual(changed, reviewed);
	const drifted = inspectReviewedBaseline({ root });
	assert.equal(drifted.ok, false);
	assert.equal(drifted.sources[0].state, "drift");
	assert.match(baselineSummary(drifted), /DRIFT/);
	assert.equal(baselineSummary(drifted).includes("security-accepted"), false);

	git(["reset", "--hard", reviewed], repo);
	writeText(join(repo, "package-lock.json"), "{}\n");
	const lockDrift = inspectReviewedBaseline({ root });
	assert.equal(lockDrift.sources[0].state, "match");
	assert.equal(lockDrift.lockfiles[0].state, "drift");
	assert.equal(lockDrift.ok, false);
});

test("checked-in external tool baseline pins the supported release assets", () => {
	const manifest = JSON.parse(readFileSync(join(projectRoot, "assets/external-tools-baseline.json"), "utf8"));
	assert.equal(manifest.schemaVersion, 1);
	assert.match(manifest.source["photocraft-cli"], /SHA256SUMS\.txt$/);
	assert.match(manifest.source.magpie, /SHA256SUMS$/);
	assert.deepEqual(Object.keys(manifest.tools.magpie["0.1.7201"]).sort(), [
		"magpie-cli-darwin-amd64",
		"magpie-cli-darwin-arm64",
		"magpie-cli-linux-amd64",
		"magpie-cli-linux-arm64",
	]);
	const hashes = [...Object.values(manifest.tools.magpie["0.1.7201"]), ...Object.values(manifest.tools["photocraft-cli"]["0.24.6"])];
	for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/);
	assert.ok(Object.hasOwn(manifest.tools["photocraft-cli"]["0.24.6"], "photocraft-cli-0.24.6-macos-universal.zip"));
});

test("baseline drift is reported in --check and summary without changing fast-forward behavior", { skip: !hasZsh }, () => {
	const root = coreFixture("baseline-drift");
	const { c1, c2, sub } = makeSubmoduleSuper(root);
	writeBaseline(root, [{ path: "third-party/demo", commit: c1 }]);
	const checked = upgrade(root, ["--check", "--no-pi", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"]);
	assert.equal(checked.status, 0, checked.stderr || checked.stdout);
	assert.match(checked.stdout, /reviewed baseline: match \(1\/1 sources, 0\/0 lockfiles\)/);
	assert.equal(git(["rev-parse", "HEAD"], sub), c1);
	const updated = upgrade(root, ["--no-pi", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"]);
	assert.equal(updated.status, 0, updated.stderr || updated.stdout);
	assert.equal(git(["rev-parse", "HEAD"], sub), c2);
	assert.match(updated.stdout, /reviewed baseline: DRIFT/);
	assert.equal(updated.stdout.includes("security-accepted"), false);
});

test("pinned dependency install runs in the build phase and a failure is followed by independent steps", { skip: !hasZsh }, () => {
	const root = coreFixture("deps");
	seedRustCurrent(root, "ai-bridge");
	seedRustCurrent(root, "ma");
	const log = join(root, "invocation.log");
	const ok = upgrade(root, ["--no-pi", "--no-submodules", "--no-photocraft", "--no-magpie", "--no-home-links"], { PI_UPGRADE_TEST_PINNED_LOG: log });
	assert.equal(ok.status, 0, ok.stderr || ok.stdout);
	assert.match(readFileSync(log, "utf8"), /pinned install --root /);
	const failed = upgrade(root, ["--no-pi", "--no-submodules", "--no-photocraft", "--no-magpie", "--no-home-links"], {
		PI_UPGRADE_TEST_PINNED_LOG: log,
		PI_UPGRADE_TEST_DEPS_EXIT: "1",
	});
	assert.equal(failed.status, 1, failed.stderr || failed.stdout);
	assert.match(failed.stdout, /rust ai-bridge: current/);
	assert.match(failed.stdout, /rust ma: current/);
});

test("a failed cargo build keeps the previous binary and invalidates the stamp", { skip: !hasZsh }, () => {
	const root = coreFixture("build-failure");
	const sub = join(root, "third-party/ai-bridge");
	mkdirSync(sub, { recursive: true });
	writeText(join(sub, "Cargo.toml"), '[package]\nname = "ai-bridge"\n');
	const repo = gitRepo(sub);
	const commit = repo.commit("seed");
	writeBaseline(root, [{ path: "third-party/ai-bridge", commit }]);
	writeText(join(root, "bin/ai-bridge"), "OLD-BINARY\n");
	chmodSync(join(root, "bin/ai-bridge"), 0o755);
	const log = join(root, "invocation.log");
	fakeCargo(root, 1);
	const result = upgrade(root, ["--no-pi", "--no-submodules", "--no-photocraft", "--no-magpie", "--no-home-links"], { PI_UPGRADE_TEST_LOG: log });
	assert.equal(result.status, 1, result.stderr || result.stdout);
	assert.equal(readFileSync(join(root, "bin/ai-bridge"), "utf8"), "OLD-BINARY\n");
	assert.equal(readFileSync(join(root, "var/build/ai-bridge.commit"), "utf8"), "unknown\n");
	assert.match(readFileSync(log, "utf8"), /cargo build --release --locked --manifest-path/);
	assert.match(result.stderr, /previous binary is kept/);
});

test("build gate refuses drifting or missing reviewed baselines before cargo or binary replacement", { skip: !hasZsh }, () => {
	const args = ["--no-pi", "--no-submodules", "--no-photocraft", "--no-magpie", "--no-home-links"];
	const root = coreFixture("build-baseline-drift");
	const sub = join(root, "third-party/ai-bridge");
	mkdirSync(sub, { recursive: true });
	writeText(join(sub, "Cargo.toml"), '[package]\nname = "ai-bridge"\n');
	const repo = gitRepo(sub);
	const reviewed = repo.commit("reviewed");
	writeText(join(sub, "src.txt"), "unreviewed\n");
	const current = repo.commit("unreviewed");
	assert.notEqual(current, reviewed);
	writeBaseline(root, [{ path: "third-party/ai-bridge", commit: reviewed }]);
	writeText(join(root, "bin/ai-bridge"), "OLD-BINARY\n");
	chmodSync(join(root, "bin/ai-bridge"), 0o755);
	writeText(join(root, "var/build/ai-bridge.commit"), "OLD-STAMP\n");
	fakeCargo(root, 0);
	const log = join(root, "invocation.log");
	const drifted = upgrade(root, args, { PI_UPGRADE_TEST_LOG: log });
	assert.equal(drifted.status, 1, drifted.stderr || drifted.stdout);
	assert.match(drifted.stdout, /rust-blocked-unreviewed ai-bridge/);
	assert.match(drifted.stderr, /refusing to build ai-bridge.*DRIFT/);
	assert.equal(existsSync(log), false);
	assert.equal(readFileSync(join(root, "bin/ai-bridge"), "utf8"), "OLD-BINARY\n");
	assert.equal(readFileSync(join(root, "var/build/ai-bridge.commit"), "utf8"), "OLD-STAMP\n");

	const missingRoot = coreFixture("build-baseline-missing");
	const missingSub = join(missingRoot, "third-party/ai-bridge");
	mkdirSync(missingSub, { recursive: true });
	writeText(join(missingSub, "Cargo.toml"), '[package]\nname = "ai-bridge"\n');
	gitRepo(missingSub).commit("unreviewed-without-baseline");
	writeText(join(missingRoot, "bin/ai-bridge"), "OLD-BINARY\n");
	chmodSync(join(missingRoot, "bin/ai-bridge"), 0o755);
	writeText(join(missingRoot, "var/build/ai-bridge.commit"), "OLD-STAMP\n");
	writeText(join(missingRoot, "assets/third-party-baseline.json"), JSON.stringify({ schemaVersion: 1, reviewedAt: "2026-12-24", sources: [], installs: [] }));
	fakeCargo(missingRoot, 0);
	const missingLog = join(missingRoot, "invocation.log");
	const missing = upgrade(missingRoot, args, { PI_UPGRADE_TEST_LOG: missingLog });
	assert.equal(missing.status, 1, missing.stderr || missing.stdout);
	assert.match(missing.stdout, /rust-blocked-unreviewed ai-bridge/);
	assert.match(missing.stderr, /refusing to build ai-bridge[\s\S]*no reviewed sources/);
	assert.equal(existsSync(missingLog), false);
	assert.equal(readFileSync(join(missingRoot, "bin/ai-bridge"), "utf8"), "OLD-BINARY\n");
	assert.equal(readFileSync(join(missingRoot, "var/build/ai-bridge.commit"), "utf8"), "OLD-STAMP\n");
	renameSync(join(missingRoot, "assets/third-party-baseline.json"), join(missingRoot, "assets/baseline-not-provided.json"));
	const absent = upgrade(missingRoot, args, { PI_UPGRADE_TEST_LOG: missingLog });
	assert.equal(absent.status, 1, absent.stderr || absent.stdout);
	assert.match(absent.stdout, /rust-blocked-unreviewed ai-bridge/);
	assert.match(absent.stderr, /refusing to build ai-bridge.*baseline unreadable/);
	assert.equal(existsSync(missingLog), false);
	assert.equal(readFileSync(join(missingRoot, "bin/ai-bridge"), "utf8"), "OLD-BINARY\n");
	assert.equal(readFileSync(join(missingRoot, "var/build/ai-bridge.commit"), "utf8"), "OLD-STAMP\n");
});

function makePhotocraftZip(root, version) {
	const pack = join(root, "pack");
	const binary = join(pack, "photocraft-cli");
	writeExecutable(binary, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "photocraft-cli ${version}"; exit 0; fi\nexit 0\n`);
	const zipPath = join(root, "pc.zip");
	const zip = spawnSync("/usr/bin/zip", ["-q", "-r", zipPath, "photocraft-cli"], { cwd: pack, encoding: "utf8" });
	assert.equal(zip.status, 0, zip.stderr);
	return zipPath;
}

function fakeCurlCopier(root, zipPath) {
	writeExecutable(
		join(root, "fakebin/curl"),
		[
			"#!/usr/bin/env node",
			'const fs = require("node:fs");',
			"const argv = process.argv.slice(2);",
			'let out = null;',
			'for (let i = 0; i < argv.length; i += 1) if (argv[i] === "-o") out = argv[i + 1];',
			`if (out && out.endsWith("pc.zip")) { fs.copyFileSync(${JSON.stringify(zipPath)}, out); process.exit(0); }`,
			'if (argv.some((a) => a.includes("/releases/latest"))) { process.stdout.write("https://github.com/storytold/photocraft/releases/tag/v0.2.0"); process.exit(0); }',
			"process.exit(1);",
			"",
		].join("\n"),
	);
}

test("photocraft checksum mismatch keeps the old binary, and a matching checksum installs it", { skip: !hasZsh }, () => {
	const root = coreFixture("photocraft-checksum");
	writeExecutable(join(root, "bin/photocraft-cli"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "photocraft-cli 0.1.0"; exit 0; fi\nexit 0\n');
	const old = readFileSync(join(root, "bin/photocraft-cli"), "utf8");
	const zipPath = makePhotocraftZip(root, "0.2.0");
	fakeCurlCopier(root, zipPath);
	writeText(
		join(root, "assets/external-tools-baseline.json"),
		JSON.stringify({
			schemaVersion: 1,
			tools: { "photocraft-cli": { "0.2.0": { "photocraft-cli-0.2.0-macos-universal.zip": "f".repeat(64) } } },
		}),
	);
	const mismatch = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-magpie", "--no-home-links"], { PHOTOCRAFT_CLI_VERSION: "0.2.0" });
	assert.equal(mismatch.status, 1, mismatch.stderr || mismatch.stdout);
	assert.equal(readFileSync(join(root, "bin/photocraft-cli"), "utf8"), old);
	assert.match(mismatch.stderr, /checksum mismatch/);

	const newContent = '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "photocraft-cli 0.2.0"; exit 0; fi\nexit 0\n';
	writeText(join(root, "pack/photocraft-cli"), newContent);
	const zip2 = join(root, "pc2.zip");
	const zip = spawnSync("/usr/bin/zip", ["-q", "-r", zip2, "photocraft-cli"], { cwd: join(root, "pack"), encoding: "utf8" });
	assert.equal(zip.status, 0, zip.stderr);
	fakeCurlCopier(root, zip2);
	writeText(
		join(root, "assets/external-tools-baseline.json"),
		JSON.stringify({
			schemaVersion: 1,
			tools: { "photocraft-cli": { "0.2.0": { "photocraft-cli-0.2.0-macos-universal.zip": sha256(readFileSync(zip2)) } } },
		}),
	);
	const installed = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-magpie", "--no-home-links"], { PHOTOCRAFT_CLI_VERSION: "0.2.0" });
	assert.equal(installed.status, 0, installed.stderr || installed.stdout);
	assert.equal(readFileSync(join(root, "bin/photocraft-cli"), "utf8"), newContent);
	assert.match(installed.stdout, /photocraft-installed/);
});

function fakeMagpieCurl(root, binaryContent, version) {
	const script = [
		"#!/usr/bin/env node",
		'const fs = require("node:fs");',
		"const argv = process.argv.slice(2);",
		'let out = null;',
		'for (let i = 0; i < argv.length; i += 1) if (argv[i] === "-o") out = argv[i + 1];',
		`if (out && out.endsWith(${JSON.stringify("magpie-cli-darwin-arm64")}) || out && out.includes("magpie-cli")) { fs.writeFileSync(out, ${JSON.stringify(binaryContent)}); fs.chmodSync(out, 0o755); process.exit(0); }`,
		'if (argv.some((a) => a.includes("/releases/latest"))) { process.stdout.write("https://github.com/yetone/magpie/releases/tag/v" + ' + JSON.stringify(version) + '); process.exit(0); }',
		"process.exit(1);",
		"",
	].join("\n");
	writeExecutable(join(root, "fakebin/curl"), script);
}

test("magpie checksum verification installs the binary and maintains bin/data -> pi-home/magpie", { skip: !hasZsh }, () => {
	const root = coreFixture("magpie-install");
	const content = '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "magpie 0.1.7201"; exit 0; fi\nexit 0\n';
	fakeMagpieCurl(root, content, "0.1.7201");
	const asset = `magpie-cli-${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "amd64"}`;
	writeText(
		join(root, "assets/external-tools-baseline.json"),
		JSON.stringify({ schemaVersion: 1, tools: { magpie: { "0.1.7201": { [asset]: sha256(content) } } } }),
	);
	const result = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-home-links"], { MAGPIE_CLI_VERSION: "0.1.7201" });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.equal(readFileSync(join(root, "bin/magpie"), "utf8"), content);
	assert.equal(lstatSync(join(root, "bin/data")).isSymbolicLink(), true);
	assert.equal(readlinkSync(join(root, "bin/data")), "../pi-home/magpie");
	assert.equal(statSync(join(root, "pi-home/magpie")).isDirectory(), true);
});

test("a conflicting real bin/data path is left untouched and reported by --check", { skip: !hasZsh }, () => {
	const root = coreFixture("magpie-conflict");
	writeText(join(root, "bin/data"), "user data\n");
	const result = upgrade(root, ["--check", "--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-home-links"]);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /bin\/data \(not the pi-home\/magpie link\)/);
	assert.equal(readFileSync(join(root, "bin/data"), "utf8"), "user data\n");
});

function seedHomeSources(root) {
	for (const [relative, content] of [
		["assets/pi-permission.ts", "export {};\n"],
		["assets/pi-tps.ts", "export {};\n"],
		["assets/subagent/index.ts", "export {};\n"],
		["assets/subagent/agents.ts", "export {};\n"],
		["assets/subagent/LICENSE", "MIT\n"],
		["assets/subagent/NOTICE.md", "# notice\n"],
		...["planner", "reviewer", "scout", "worker"].map((name) => [
			`assets/subagent/agents/${name}.md`,
			`---\nname: ${name}\ndescription: fixture\n---\n`,
		]),
		...["implement", "implement-and-review", "scout-and-plan"].map((name) => [
			`assets/subagent/prompts/${name}.md`,
			`---\ndescription: fixture\n---\n`,
		]),
		["assets/plan-mode/index.ts", "export default function () {}\n"],
		["assets/plan-mode/utils.ts", "export {};\n"],
		["assets/plan-mode/LICENSE", "MIT\n"],
		["assets/plan-mode/NOTICE.md", "# notice\n"],
		["third-party/yandy-pi-packages/pi-sandbox/index.ts", "export {};\n"],
	]) {
		writeText(join(root, relative), content);
	}
}

test("home link reconciliation backs up a non-symlink conflict and reports it", { skip: !hasZsh }, () => {
	const root = coreFixture("home-link-conflict");
	seedHomeSources(root);
	writeText(join(root, "pi-home/pi-agent/extensions/00-pi-permission.ts"), "USER FILE\n");
	const result = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-magpie"]);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const link = join(root, "pi-home/pi-agent/extensions/00-pi-permission.ts");
	assert.equal(lstatSync(link).isSymbolicLink(), true);
	assert.equal(readlinkSync(link), join(root, "assets/pi-permission.ts"));
	assert.match(result.stdout, /00-pi-permission\.ts:conflict-backed-up/);
	const backups = join(root, "backups/extensions/pi-agent");
	const names = readdirSync(backups);
	assert.equal(names.length, 1);
	assert.equal(readFileSync(join(backups, names[0]), "utf8"), "USER FILE\n");
	assert.equal(lstatSync(join(root, "pi-home/pi-agent/extensions/10-pi-plan-mode.ts")).isSymbolicLink(), true);
	assert.equal(lstatSync(join(root, "pi-home/pi-agent/extensions/20-pi-sandbox.ts")).isSymbolicLink(), true);
	const again = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-magpie"]);
	assert.equal(again.status, 0, again.stderr || again.stdout);
	assert.match(again.stdout, /home links: pi-agent: complete/);
});

test("an unknown extension link fails the home-link step without replacing prior links", { skip: !hasZsh }, () => {
	const root = coreFixture("home-link-unknown");
	seedHomeSources(root);
	mkdirSync(join(root, "pi-home/pi-agent/extensions"), { recursive: true });
	writeText(join(root, "elsewhere.ts"), "export {};\n");
	spawnSync("ln", ["-s", join(root, "elsewhere.ts"), join(root, "pi-home/pi-agent/extensions/99-unknown.ts")]);
	const result = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-magpie"]);
	assert.equal(result.status, 1, result.stderr || result.stdout);
	assert.equal(lstatSync(join(root, "pi-home/pi-agent/extensions/99-unknown.ts")).isSymbolicLink(), true);
	assert.equal(existsSync(join(root, "pi-home/pi-agent/extensions/00-pi-permission.ts")), false);
});

test("--no-build skips both the pinned dependency install and the Rust builds", { skip: !hasZsh }, () => {
	const root = coreFixture("no-build");
	seedRustCurrent(root, "ai-bridge");
	seedRustCurrent(root, "ma");
	const log = join(root, "invocation.log");
	const result = upgrade(root, ["--no-pi", "--no-submodules", "--no-build", "--no-photocraft", "--no-magpie"], { PI_UPGRADE_TEST_LOG: log });
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.equal(existsSync(log), false);
	assert.match(result.stdout, /build: skipped \(--no-build\)/);
});

test("global pi upgrade invokes npm install -g @earendil-works/pi-coding-agent@latest and reports versions", { skip: !hasZsh }, () => {
	const root = coreFixture("global-pi");
	writeExecutable(join(root, "fakebin/npm"), '#!/bin/sh\nif [ "$1" = "install" ]; then echo "installed"; exit 0; fi\nexit 1\n');
	writeExecutable(join(root, "fakebin/pi"), '#!/bin/sh\necho "0.1.0"\n');
	const result = upgrade(root, ["--no-submodules", "--no-build", "--no-photocraft", "--no-magpie", "--no-home-links"]);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	assert.match(result.stdout, /npm install -g @earendil-works\/pi-coding-agent@latest/);
	assert.match(result.stdout, /pi: 0\.1\.0 -> 0\.1\.0/);
});
