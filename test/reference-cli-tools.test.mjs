import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluate, parseRules } from "../third-party/pi-permission-rules/lib/rules.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP_ROOT = join(ROOT, "tmp");
const BASE_PATH = [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
const LOCALE = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
const ZSH_MISSING = spawnSync("zsh", ["--version"], { encoding: "utf8", env: { PATH: BASE_PATH } }).status === 0 ? false : "zsh unavailable; CLI help not verified";
const PYTHON_MISSING = spawnSync("python3", ["--version"], { encoding: "utf8", env: { PATH: BASE_PATH } }).status === 0 ? false : "python3 unavailable; CLI help not verified";
const REFERENCE_COMMIT = "981f45bfeea037580a66aedcadcc2b8ec6646a6e";
const COPIED = {
	"ai-bridge-with-log": "13b1bff7a44723c4a3fa841d3181d3ab83d569f6a853c8a9e8cf19d675ad241f",
	"ai-speed-test": "fa5e8f7b90b05634dfcf743088c59df25e33d195b39c96f61a59604d24c6271e",
	"ai-write": "30b4a5689d0cf8baff6fcb890a0b2aa949a1a812e6afcea42ef810577c3bfff4",
	ccc: "198cd066d76bd35a34dda73a8403392521140b5bf466a8f512e4de5fc408b21d",
	"comment-remover": "df446672e366ffd85360f3c3f5441873700035291e80e100e320c55c0ad10e58",
	commit: "9534d4abc0ba1e3613f34f4d0b85d36bdc3fb65a15c97ab61f0f0adc67dde94a",
	"deepseek-asr": "7b1e7003e6289bedc793778935d0a2466d04d8f3850c4363ce40c73329bfd054",
	"deepseek-tts": "04e3850ef923cb8ab8240290025bbcad168b10fbce356a7a5e734e2ab8b52db2",
	"gen-img-grsai": "fffd9cc067437a7e67b8e75ee14109005f9dc2f785b80af0208bc5385ade7aa1",
	"pull-all": "03d4a022a34a80f92fa99d923ea44252fdec7eccdd284880a1702f355d110530",
	"push-all": "6abf2c00720191a321da0f690bb5a7a94d84a7e9aff20dde29ad458cf8321b82",
	trash: "2acdd405711d34d7065e5bf8bae3689f0efda64056a23a918eafc5e64417bf18",
};
const RETIRED = [
	"bin/pi-agent-apps",
	"bin/pi-agent-services",
	"bin/pi-agent-commit",
	"bin/pi-agent-sync",
	"bin/pi-agent-comment-remover",
	"bin/pi-agent-tavily",
	"bin/pi-agent-check.mjs",
	"assets/check-installation.mjs",
	"assets/commit-helper.mjs",
	"assets/repo-sync.mjs",
	"assets/comment-remover.mjs",
	"assets/tavily.mjs",
	"assets/deepseek-speech.mjs",
	"assets/deepseek-speech.ts",
	"assets/grsai-images.mjs",
	"assets/grsai-images.ts",
	"assets/blender-bridge.py",
	"assets/blender.mjs",
	"assets/blender.ts",
	"assets/unity.mjs",
	"assets/unity.ts",
	"assets/unity-bridge",
	"assets/sillytavern.mjs",
	"assets/sillytavern.ts",
	"assets/sillytavern.LICENSE.txt",
	"assets/purge.mjs",
	"assets/purge.ts",
	"assets/purge.d.mts",
	"assets/model-bridge.mjs",
	"assets/model-bridge.ts",
	"assets/model-bridge.d.mts",
	"assets/photocraft.mjs",
	"assets/photocraft.ts",
	"assets/photocraft.d.mts",
	"test/blender.test.mjs",
	"test/check-installation.test.mjs",
	"test/comment-remover.test.mjs",
	"test/commit-helper.test.mjs",
	"test/deepseek-speech.test.mjs",
	"test/image-generation.test.mjs",
	"test/model-bridge.test.mjs",
	"test/os-trash.test.mjs",
	"test/photocraft.test.mjs",
	"test/pi-agent-apps.test.mjs",
	"test/pi-agent-services.test.mjs",
	"test/purge.test.mjs",
	"test/repo-sync.test.mjs",
	"test/sillytavern.test.mjs",
	"test/tavily.test.mjs",
	"test/unity.test.mjs",
	"test/fixtures/speech",
	"docs/app-integrations.md",
	"docs/installation-check.md",
	"docs/maintenance-helpers.md",
	"docs/specialized-services.md",
];

function present(path) {
	try {
		lstatSync(path);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

function makeFixture(t, scripts) {
	mkdirSync(TMP_ROOT, { recursive: true });
	const dir = mkdtempSync(join(TMP_ROOT, "reference-cli-tools-"));
	mkdirSync(join(dir, "bin"));
	mkdirSync(join(dir, "tmp"));
	for (const name of scripts) copyFileSync(join(ROOT, "bin", name), join(dir, "bin", name));
	copyFileSync(join(ROOT, "bin", "trash"), join(dir, "bin", "trash"));
	t.after(() => {
		const cleaned = spawnSync(join(dir, "bin", "trash"), [dir], {
			encoding: "utf8",
			timeout: 30000,
			env: { PATH: BASE_PATH, HOME: process.env.HOME },
		});
		assert.equal(cleaned.status, 0, cleaned.stderr);
	});
	return dir;
}

function writeDouble(dir, name, body) {
	const path = join(dir, "bin", name);
	writeFileSync(path, body);
	chmodSync(path, 0o755);
	return path;
}

function runFixture(dir, name, args = [], extraEnv = {}) {
	return spawnSync(join(dir, "bin", name), args, {
		cwd: dir,
		encoding: "utf8",
		timeout: 20000,
		env: {
			PATH: `${join(dir, "bin")}:${BASE_PATH}`,
			HOME: dir,
			TMPDIR: join(dir, "tmp"),
			LANG: LOCALE,
			LC_ALL: LOCALE,
			...extraEnv,
		},
	});
}

test("the target CLI surface contains the exact reviewed reference scripts", () => {
	for (const [name, digest] of Object.entries(COPIED)) {
		const path = join(ROOT, "bin", name);
		assert.equal(present(path), true, `missing copied CLI tool bin/${name}`);
		const info = lstatSync(path);
		assert.equal(info.isFile(), true, `bin/${name} must be a regular file`);
		assert.notEqual(info.mode & 0o111, 0, `bin/${name} must be executable`);
		const bytes = readFileSync(path);
		assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, `bin/${name} differs from ${REFERENCE_COMMIT}`);
	}
});

test("copied scripts invoke no DSH runtime and reference no retired pi paths", () => {
	const retiredReferences = [
		"../dsh-agent",
		"bin/dsh-",
		"pi-agent-apps",
		"pi-agent-services",
		"pi-agent-commit",
		"pi-agent-sync",
		"pi-agent-comment-remover",
		"pi-agent-tavily",
		"pi-agent-check",
		"check-installation",
		"commit-helper.mjs",
		"repo-sync.mjs",
		"model-bridge.mjs",
		"grsai-images",
		"deepseek-speech",
		"unity-bridge",
		"blender-bridge.py",
		"photocraft.mjs",
		"sillytavern.mjs",
		"purge.mjs",
		"tavily.mjs",
	];
	const dshInvocation = /\b(?:exec|nohup|command|source)\b[^\n]*\bdsh-[a-z]/;
	for (const name of Object.keys(COPIED)) {
		const source = readFileSync(join(ROOT, "bin", name), "utf8");
		for (const marker of retiredReferences) {
			assert.equal(source.includes(marker), false, `bin/${name} references retired path ${marker}`);
		}
		const executableLines = source.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");
		assert.doesNotMatch(executableLines, dshInvocation, `bin/${name} invokes a DSH launcher`);
		assert.doesNotMatch(executableLines, /\bdsh-(?!home\b)[a-z]/, `bin/${name} executes a DSH entry point`);
		if (name !== "ai-write" && name !== "trash") assert.doesNotMatch(executableLines, /DSH_/, `bin/${name} unexpectedly reads DSH-prefixed state`);
	}
});

test("ai-bridge-with-log delegates help to the prepared ai-bridge artifact", { skip: ZSH_MISSING }, (t) => {
	const dir = makeFixture(t, ["ai-bridge-with-log"]);
	writeDouble(dir, "ai-bridge", "#!/bin/sh\nprintf 'synthetic ai-bridge argv=%s\\n' \"$*\"\n");
	const result = runFixture(dir, "ai-bridge-with-log", ["--help", "--synthetic"]);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stderr, "");
	assert.match(result.stdout, /synthetic ai-bridge argv=--help --synthetic/);
});

const helpCases = [
	{ name: "ai-speed-test", skip: ZSH_MISSING, fragments: ["Usage:", "ai-speed-test", "--base-url", "--protocol"] },
	{ name: "ai-write", skip: ZSH_MISSING, fragments: ["usage: ai-write", "-f, --file", "--dry-run", "ai-write"] },
	{ name: "comment-remover", skip: false, fragments: ["Usage: comment-remover", "--self-test", "--no-verify"] },
	{ name: "commit", skip: ZSH_MISSING, fragments: ["Usage: commit", "Conventional Commits", "--staged"] },
	{ name: "deepseek-asr", skip: PYTHON_MISSING, fragments: ["usage: deepseek-asr", "--split", "DEEPSEEK_API_KEY"] },
	{ name: "deepseek-tts", skip: PYTHON_MISSING, fragments: ["usage: deepseek-tts", "--voice", "--format", "--output"] },
	{ name: "gen-img-grsai", skip: PYTHON_MISSING, fragments: ["usage: gen-img-grsai", "--aspect-ratio", "--image", "nano-banana-2"] },
	{ name: "trash", skip: false, fragments: ["Usage: trash", "--help", "Recycle Bin"] },
];
for (const { name, skip, fragments } of helpCases) {
	test(`${name} exposes offline CLI help without touching the fixture`, { skip }, (t) => {
		const dir = makeFixture(t, [name]);
		const before = lstatSync(join(dir, "bin", name)).mtimeMs;
		const result = runFixture(dir, name, ["--help"]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stderr, "");
		for (const fragment of fragments) assert.ok(result.stdout.includes(fragment), `${name} help missing ${fragment}`);
		assert.equal(lstatSync(join(dir, "bin", name)).mtimeMs, before);
	});
}

test("ccc reports missing configuration without starting an external client", { skip: ZSH_MISSING }, (t) => {
	const dir = makeFixture(t, ["ccc"]);
	writeDouble(dir, "claude", "#!/bin/sh\nexit 99\n");
	const result = runFixture(dir, "ccc");
	assert.equal(result.status, 1, result.stderr);
	assert.match(result.stdout, /CCC_BASE_URL is not set/);
});

test("ccc maps synthetic configuration through a client test double", { skip: ZSH_MISSING }, (t) => {
	const dir = makeFixture(t, ["ccc"]);
	writeDouble(
		dir,
		"claude",
		"#!/bin/sh\nprintf 'base=%s model=%s token=%s argv=%s\\n' \"$ANTHROPIC_BASE_URL\" \"$ANTHROPIC_MODEL\" \"${ANTHROPIC_AUTH_TOKEN:+present}\" \"$*\"\n",
	);
	const token = "synthetic-ccc-token";
	const result = runFixture(dir, "ccc", ["--version", "synthetic-flag"], {
		CCC_BASE_URL: "https://synthetic.invalid",
		CCC_AUTH_TOKEN: token,
		CCC_MODEL: "synthetic-model",
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /base=https:\/\/synthetic\.invalid model=synthetic-model token=present argv=--verbose --version synthetic-flag/);
	assert.equal(result.stdout.includes(token), false);
});

test("pull-all and push-all pass offline syntax checks without executing remote actions", { skip: ZSH_MISSING }, (t) => {
	const dir = makeFixture(t, ["pull-all", "push-all"]);
	for (const name of ["pull-all", "push-all"]) {
		const result = spawnSync("zsh", ["-n", join(dir, "bin", name)], {
			encoding: "utf8",
			env: { PATH: BASE_PATH, HOME: dir },
		});
		assert.equal(result.status, 0, `${name}: ${result.stderr}`);
		assert.equal(result.stderr, "");
	}
});

test("the copied trash moves a synthetic file to the real OS trash", { skip: !["darwin", "linux"].includes(process.platform) ? "real OS trash adapter unavailable for platform" : false }, (t) => {
	const dir = makeFixture(t, ["trash"]);
	const name = `synthetic payload ${basename(dir)}.txt`;
	const target = join(dir, name);
	writeFileSync(target, "synthetic payload\n");
	const result = spawnSync(join(dir, "bin", "trash"), [target], {
		cwd: dir,
		encoding: "utf8",
		timeout: 30000,
		env: { PATH: BASE_PATH, HOME: process.env.HOME },
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stderr, /^trash .+ => /m);
	assert.equal(present(target), false);
	if (process.platform === "darwin") {
		const trashed = join(process.env.HOME, ".Trash", name);
		assert.equal(present(trashed), true, "synthetic file is absent from the host Trash");
		assert.equal(readFileSync(trashed, "utf8"), "synthetic payload\n");
	}
});

test("retired pi wrappers and their obsolete slices are absent", () => {
	for (const path of RETIRED) {
		assert.equal(present(join(ROOT, path)), false, `retired path still present: ${path}`);
	}
});

test("the repository deletion policy still allows the copied trash entry", () => {
	const rules = parseRules(JSON.parse(readFileSync(join(ROOT, "assets/permission-rules.json"), "utf8")));
	const removed = evaluate(rules, { name: "bash", arguments: { command: "rm synthetic-target.txt" } });
	assert.equal(removed?.action, "deny");
	assert.equal(removed?.ruleId, "no-rm");
	assert.match(removed?.reason, /OS trash/);
	assert.equal(evaluate(rules, { name: "bash", arguments: { command: "./bin/trash \"synthetic target 文件.txt\"" } }), undefined);
});
