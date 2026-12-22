import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluate, parseRules } from "../third-party/pi-permission-rules/lib/rules.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRASH = join(ROOT, "bin/trash");
const RULES = join(ROOT, "assets/permission-rules.json");
const TMP_ROOT = join(ROOT, "tmp");
const DARWIN = process.platform === "darwin";
const LINUX = process.platform === "linux";
const SYSTEM_PATH = DARWIN
	? "/usr/bin:/bin:/usr/sbin:/sbin"
	: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const RUN_ID = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const OS_HOME = userInfo().homedir;

mkdirSync(TMP_ROOT, { recursive: true });

function sandbox(label) {
	return mkdtempSync(join(TMP_ROOT, `os-trash-${label}-`));
}

function runTrash(args, env, cwd = ROOT) {
	return spawnSync(TRASH, args, { cwd, env, encoding: "utf8", timeout: 30000 });
}

function assertMissing(path) {
	assert.throws(() => lstatSync(path), (error) => error.code === "ENOENT");
}

function writeStub(directory, name, body = "exit 127") {
	mkdirSync(directory, { recursive: true });
	const stub = join(directory, name);
	writeFileSync(stub, `#!/bin/sh\n${body}\n`);
	chmodSync(stub, 0o755);
	return stub;
}

function readTrashInfo(root, name) {
	const infoPath = join(root, "xdg-data", "Trash", "info", `${name}.trashinfo`);
	const lines = readFileSync(infoPath, "utf8").split(/\r?\n/);
	assert.equal(lines[0], "[Trash Info]");
	assert.ok(lines[1].startsWith("Path="));
	assert.match(lines[2], /^DeletionDate=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
	return { originalPath: decodeURIComponent(lines[1].slice("Path=".length)), deletionDate: lines[2].slice("DeletionDate=".length) };
}

function realEnvironment(root) {
	const temporary = join(root, "tmp");
	mkdirSync(temporary, { recursive: true });
	if (DARWIN) {
		return { PATH: SYSTEM_PATH, HOME: OS_HOME, TMPDIR: temporary };
	}
	const home = join(root, "home");
	const runtime = join(root, "runtime");
	mkdirSync(home, { recursive: true });
	mkdirSync(runtime, { recursive: true, mode: 0o700 });
	return {
		PATH: SYSTEM_PATH,
		HOME: home,
		TMPDIR: temporary,
		LANG: "C.UTF-8",
		XDG_RUNTIME_DIR: runtime,
		XDG_DATA_HOME: join(root, "xdg-data"),
		XDG_CONFIG_HOME: join(root, "xdg-config"),
		XDG_CACHE_HOME: join(root, "xdg-cache"),
	};
}

function realDestination(root, name) {
	return DARWIN
		? join(OS_HOME, ".Trash", name)
		: join(root, "xdg-data", "Trash", "files", name);
}

test("real OS trash stores and restores files, directories and links with spaces and Unicode", { skip: !DARWIN && !LINUX }, () => {
	const root = sandbox("real");
	const env = realEnvironment(root);
	const work = join(root, "work");
	const directory = join(work, `folder with spaces 文件夹 ${RUN_ID}`);
	const file = join(directory, `payload file 文件 ${RUN_ID}.txt`);
	const target = join(work, `link target 目标 ${RUN_ID}.txt`);
	const link = join(work, `symbolic link 链接 ${RUN_ID}`);
	mkdirSync(directory, { recursive: true });
	const payload = `synthetic payload ${RUN_ID}\n`;
	const targetPayload = `synthetic target ${RUN_ID}\n`;
	const directoryPayload = `synthetic nested payload ${RUN_ID}\n`;
	writeFileSync(file, payload);
	writeFileSync(target, targetPayload);
	writeFileSync(join(directory, "nested.txt"), directoryPayload);
	const linkTarget = relative(work, target);
	symlinkSync(linkTarget, link);

	const canonicalRoot = realpathSync(root);
	assert.equal(realpathSync(work), join(canonicalRoot, "work"));
	assert.equal(realpathSync(directory), join(canonicalRoot, "work", basename(directory)));
	assert.equal(realpathSync(file), join(canonicalRoot, "work", basename(directory), basename(file)));
	assert.equal(realpathSync(link), join(canonicalRoot, "work", basename(target)));
	assert.equal(lstatSync(file).isFile(), true);
	assert.equal(lstatSync(directory).isDirectory(), true);
	assert.equal(lstatSync(link).isSymbolicLink(), true);
	assert.equal(readlinkSync(link), linkTarget);

	const result = runTrash([file, link, directory], env);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout, "");
	assert.equal(result.stderr.trim().split("\n").length, 3);

	const fileDest = realDestination(root, basename(file));
	const linkDest = realDestination(root, basename(link));
	const directoryDest = realDestination(root, basename(directory));
	for (const source of [file, link, directory]) assertMissing(source);
	assert.equal(lstatSync(fileDest).isFile(), true);
	assert.equal(readFileSync(fileDest, "utf8"), payload);
	assert.equal(lstatSync(linkDest).isSymbolicLink(), true);
	assert.equal(readlinkSync(linkDest), linkTarget);
	assert.equal(lstatSync(directoryDest).isDirectory(), true);
	assert.equal(readFileSync(join(directoryDest, "nested.txt"), "utf8"), directoryPayload);
	assert.equal(readFileSync(target, "utf8"), targetPayload);

	let directoryRestore = directory;
	let fileRestore = file;
	let linkRestore = link;
	if (LINUX) {
		directoryRestore = readTrashInfo(root, basename(directory)).originalPath;
		fileRestore = readTrashInfo(root, basename(file)).originalPath;
		linkRestore = readTrashInfo(root, basename(link)).originalPath;
		assert.equal(directoryRestore, directory);
		assert.equal(fileRestore, file);
		assert.equal(linkRestore, link);
	}

	renameSync(directoryDest, directoryRestore);
	assert.equal(lstatSync(directoryRestore).isDirectory(), true);
	assert.equal(readFileSync(join(directoryRestore, "nested.txt"), "utf8"), directoryPayload);
	renameSync(fileDest, fileRestore);
	assert.equal(lstatSync(fileRestore).isFile(), true);
	assert.equal(readFileSync(fileRestore, "utf8"), payload);
	renameSync(linkDest, linkRestore);
	assert.equal(lstatSync(linkRestore).isSymbolicLink(), true);
	assert.equal(readlinkSync(linkRestore), linkTarget);
	assert.equal(realpathSync(linkRestore), realpathSync(target));

	renameSync(file, fileDest);
	renameSync(link, linkDest);
	renameSync(directory, directoryDest);
	assertMissing(file);
	assertMissing(link);
	assertMissing(directory);
	assert.equal(lstatSync(fileDest).isFile(), true);
	assert.equal(lstatSync(linkDest).isSymbolicLink(), true);
	assert.equal(lstatSync(directoryDest).isDirectory(), true);
});

test("trash never delegates to a dsh-agent executable on PATH", { skip: !DARWIN && !LINUX }, () => {
	const root = sandbox("delegation");
	const env = realEnvironment(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const file = join(work, `delegation probe 探测 ${RUN_ID}.txt`);
	const payload = `delegation probe ${RUN_ID}\n`;
	writeFileSync(file, payload);
	const fakeBin = join(root, "dsh-agent", "bin");
	const marker = join(root, "delegated.marker");
	mkdirSync(fakeBin, { recursive: true });
	const fakeTrash = join(fakeBin, "trash");
	writeFileSync(fakeTrash, "#!/bin/sh\n: > \"$PIA_TRASH_SPY_MARKER\"\nexit 0\n");
	chmodSync(fakeTrash, 0o755);
	const result = runTrash([file], {
		...env,
		PATH: `${fakeBin}:${SYSTEM_PATH}`,
		PIA_TRASH_SPY_MARKER: marker,
	});
	assert.equal(result.status, 0, result.stderr);
	assertMissing(marker);
	assertMissing(file);
	const destination = realDestination(root, basename(file));
	assert.equal(lstatSync(destination).isFile(), true);
	assert.equal(readFileSync(destination, "utf8"), payload);
	renameSync(destination, file);
	assert.equal(lstatSync(file).isFile(), true);
	renameSync(file, destination);
	assertMissing(file);
	assert.equal(lstatSync(destination).isFile(), true);
});

test("trash refuses dsh-agent aliases and helper lookups on relative PATH entries", { skip: !DARWIN && !LINUX }, () => {
	const root = sandbox("alias");
	const env = realEnvironment(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const file = join(work, `alias probe 别名 ${RUN_ID}.txt`);
	const payload = `alias probe ${RUN_ID}\n`;
	writeFileSync(file, payload);
	const marker = join(root, "dsh-helper.marker");
	const fakeBody = ": > \"$PIA_TRASH_SPY_MARKER\"\nexit 0";
	const dshBin = join(root, "dsh-agent", "bin");
	for (const adapter of ["trash", "gio", "trash-put", "osascript"]) {
		writeStub(dshBin, adapter, fakeBody);
	}
	const aliasBin = join(root, "alias-bin");
	mkdirSync(aliasBin, { recursive: true });
	symlinkSync(join(dshBin, "trash"), join(aliasBin, "trash"));
	const shadowBin = join(root, "shadow-bin");
	writeStub(shadowBin, DARWIN ? "trash" : "gio");
	const relativeDsh = relative(root, dshBin);
	const result = runTrash([file], {
		...env,
		PATH: `${aliasBin}:${relativeDsh}:${shadowBin}:${SYSTEM_PATH}`,
		PIA_TRASH_SPY_MARKER: marker,
	}, root);
	assert.equal(result.status, 0, result.stderr);
	assertMissing(marker);
	assertMissing(file);
	const destination = realDestination(root, basename(file));
	assert.equal(lstatSync(destination).isFile(), true);
	assert.equal(readFileSync(destination, "utf8"), payload);
	renameSync(destination, file);
	assert.equal(readFileSync(file, "utf8"), payload);
	renameSync(file, destination);
	assertMissing(file);
});

test("macOS native Trash fallback works when no trash executable is available", { skip: !DARWIN }, () => {
	const root = sandbox("native");
	const env = realEnvironment(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const file = join(work, `native fallback 文件 ${RUN_ID}.txt`);
	const payload = `native fallback ${RUN_ID}\n`;
	writeFileSync(file, payload);
	const bin = join(root, "bin");
	writeStub(bin, "trash");
	const osascriptLog = join(root, "osascript.log");
	writeStub(
		bin,
		"osascript",
		"printf '%s %s\\n' \"$1\" \"$2\" >> \"$PIA_TRASH_OSASCRIPT_LOG\"\nexec /usr/bin/osascript \"$@\"",
	);
	const result = runTrash([file], {
		...env,
		PATH: `${bin}:${SYSTEM_PATH}`,
		PIA_TRASH_OSASCRIPT_LOG: osascriptLog,
	});
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(osascriptLog, "utf8"), "-l JavaScript\n");
	assertMissing(file);
	const destination = realDestination(root, basename(file));
	assert.equal(lstatSync(destination).isFile(), true);
	assert.equal(readFileSync(destination, "utf8"), payload);
	renameSync(destination, file);
	assert.equal(readFileSync(file, "utf8"), payload);
	renameSync(file, destination);
	assertMissing(file);
});

test("unavailable adapters fail and leave the source intact", { skip: !DARWIN && !LINUX }, () => {
	const root = sandbox("unavailable");
	const env = realEnvironment(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const file = join(work, `unavailable source 来源 ${RUN_ID}.txt`);
	const payload = `unavailable payload ${RUN_ID}\n`;
	writeFileSync(file, payload);
	const bin = join(root, "bin");
	const adapters = DARWIN ? ["trash", "osascript"] : ["trash", "gio", "trash-put"];
	for (const adapter of adapters) writeStub(bin, adapter);
	const before = lstatSync(file);
	const result = runTrash([file], {
		...env,
		PATH: `${bin}:${SYSTEM_PATH}`,
		HOME: DARWIN ? env.HOME : "",
		XDG_DATA_HOME: LINUX ? "" : env.XDG_DATA_HOME,
	});
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /trash: /);
	const after = lstatSync(file);
	assert.equal(after.isFile(), true);
	assert.equal(after.ino, before.ino);
	assert.equal(after.dev, before.dev);
	assert.equal(after.size, before.size);
	assert.equal(readFileSync(file, "utf8"), payload);
});

test("adapters that exit successfully without moving the source are rejected", { skip: !DARWIN && !LINUX }, () => {
	const root = sandbox("false-success");
	const env = realEnvironment(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const file = join(work, `still present 仍在 ${RUN_ID}.txt`);
	const payload = `still present payload ${RUN_ID}\n`;
	writeFileSync(file, payload);
	const bin = join(root, "bin");
	const adapters = DARWIN ? ["trash", "osascript"] : ["trash", "gio", "trash-put"];
	for (const adapter of adapters) writeStub(bin, adapter, "exit 0");
	const before = lstatSync(file);
	const result = runTrash([file], {
		...env,
		PATH: `${bin}:${SYSTEM_PATH}`,
		HOME: DARWIN ? env.HOME : "",
		XDG_DATA_HOME: LINUX ? "" : env.XDG_DATA_HOME,
	});
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /trash: /);
	const after = lstatSync(file);
	assert.equal(after.isFile(), true);
	assert.equal(after.ino, before.ino);
	assert.equal(after.dev, before.dev);
	assert.equal(after.size, before.size);
	assert.equal(readFileSync(file, "utf8"), payload);
});

test("Linux XDG fallback records the original path when external adapters are unavailable", { skip: !LINUX }, () => {
	const root = sandbox("xdg");
	const env = realEnvironment(root);
	const work = join(root, "work");
	const directory = join(work, `xdg folder 目录 ${RUN_ID}`);
	const file = join(directory, `xdg payload 文件 ${RUN_ID}.txt`);
	const payload = `xdg payload ${RUN_ID}\n`;
	mkdirSync(directory, { recursive: true });
	writeFileSync(file, payload);
	const bin = join(root, "bin");
	for (const adapter of ["trash", "gio", "trash-put"]) writeStub(bin, adapter);
	const result = runTrash([file], { ...env, PATH: `${bin}:${SYSTEM_PATH}` });
	assert.equal(result.status, 0, result.stderr);
	assertMissing(file);
	const destination = realDestination(root, basename(file));
	assert.equal(lstatSync(destination).isFile(), true);
	assert.equal(readFileSync(destination, "utf8"), payload);
	const { originalPath, deletionDate } = readTrashInfo(root, basename(file));
	assert.equal(originalPath, file);
	assert.match(deletionDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
	renameSync(destination, originalPath);
	assert.equal(lstatSync(originalPath).isFile(), true);
	assert.equal(readFileSync(originalPath, "utf8"), payload);
	renameSync(originalPath, destination);
	assertMissing(originalPath);
	assert.equal(lstatSync(destination).isFile(), true);
});

test("unsupported and invalid targets are refused without invoking an adapter", { skip: !DARWIN && !LINUX }, () => {
	const root = sandbox("refusal");
	const env = realEnvironment(root);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const bin = join(root, "bin");
	const marker = join(root, "adapter-called.marker");
	const adapters = DARWIN ? ["trash", "osascript"] : ["trash", "gio", "trash-put"];
	for (const adapter of adapters) {
		writeStub(bin, adapter, ": > \"$PIA_TRASH_SPY_MARKER\"\nexit 0");
	}
	const guardedEnv = { ...env, PATH: `${bin}:${SYSTEM_PATH}`, PIA_TRASH_SPY_MARKER: marker };
	const missing = join(work, `missing target 不存在 ${RUN_ID}`);
	const rootResult = runTrash(["/"], guardedEnv);
	assert.equal(rootResult.status, 1);
	assert.match(rootResult.stderr, /refusing to trash \//);
	const dotResult = runTrash(["."], guardedEnv, work);
	assert.equal(dotResult.status, 1);
	assert.match(dotResult.stderr, /invalid path/);
	const missingResult = runTrash([missing], guardedEnv);
	assert.equal(missingResult.status, 1);
	assert.match(missingResult.stderr, /no such file or directory/);
	const usageResult = runTrash([], guardedEnv);
	assert.equal(usageResult.status, 2);
	assert.match(usageResult.stderr, /^Usage: trash/m);
	assertMissing(marker);
	assert.equal(lstatSync("/").isDirectory(), true);
	assert.equal(lstatSync(work).isDirectory(), true);
	assertMissing(missing);
});

test("permission policy denies permanent deletion and allows the trash entry", () => {
	const ruleSet = parseRules(JSON.parse(readFileSync(RULES, "utf8")));
	const cases = [
		["bash", "rm synthetic-target.txt", "no-rm"],
		["powershell", "Remove-Item synthetic-target.txt", "no-powershell-delete"],
	];
	for (const [tool, command, ruleId] of cases) {
		const verdict = evaluate(ruleSet, { name: tool, arguments: { command } });
		assert.ok(verdict);
		assert.equal(verdict.action, "deny");
		assert.equal(verdict.ruleId, ruleId);
		assert.match(verdict.reason, /OS trash/);
	}
	const trashVerdict = evaluate(ruleSet, {
		name: "bash",
		arguments: { command: "./bin/trash \"synthetic target 文件.txt\"" },
	});
	assert.equal(trashVerdict, undefined);
});
