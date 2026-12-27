import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { delimiter, dirname, join, parse } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveTrashRoots } from "../assets/trash-roots.mjs";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const uid = 501;
const privateStat = () => ({ uid, mode: 0o700 });

const missing = () => {
	const error = new Error("missing");
	error.code = "ENOENT";
	throw error;
};
const syntheticFs = {
	lstat: missing,
	mkdir: () => {
		throw new Error("synthetic resolution must not create directories");
	},
	chmod: () => {
		throw new Error("synthetic resolution must not chmod directories");
	},
};

function realDirectory(path) {
	try {
		const physical = (realpathSync.native ?? realpathSync)(path);
		return statSync(physical).isDirectory() ? physical : undefined;
	} catch {
		return undefined;
	}
}

function fixture(label) {
	mkdirSync(join(projectRoot, "tmp"), { recursive: true });
	return mkdtempSync(join(projectRoot, "tmp", `trash-roots-${label}-`));
}

test("macOS resolves its user Trash directory when present", () => {
	const home = join("/Users", "test");
	const result = resolveTrashRoots({
		platform: "darwin",
		env: {},
		homedir: () => home,
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		directory: (path) => path,
		stat: privateStat,
	});
	assert.deepEqual(result, { roots: [join(home, ".Trash")], warnings: [] });
});

test("Linux uses an absolute XDG_DATA_HOME or falls back to ~/.local/share", () => {
	const home = join("/home", "test");
	const base = {
		platform: "linux",
		homedir: () => home,
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		directory: (path) => path,
		stat: privateStat,
		...syntheticFs,
	};
	assert.deepEqual(resolveTrashRoots({ ...base, env: { XDG_DATA_HOME: join("/data", "xdg") } }), {
		roots: [join("/data", "xdg", "Trash")],
		warnings: [],
	});
	const fallback = join(home, ".local", "share", "Trash");
	assert.deepEqual(resolveTrashRoots({ ...base, env: { XDG_DATA_HOME: "" } }), {
		roots: [fallback],
		warnings: [],
	});
	assert.deepEqual(resolveTrashRoots({ ...base, env: { XDG_DATA_HOME: "relative/xdg" } }), {
		roots: [fallback],
		warnings: [],
	});
});

test("Windows grants no trash root and does not probe the filesystem", () => {
	const result = resolveTrashRoots({
		platform: "win32",
		env: {},
		homedir: () => "C:\\Users\\test",
		cwd: "C:\\work",
		agentDir: "C:\\work\\home",
		uid: undefined,
		directory: () => {
			throw new Error("Windows must not probe or create directories");
		},
	});
	assert.deepEqual(result, { roots: [], warnings: [] });
});

test("Linux creates private XDG Trash, files and info directories", { skip: process.platform === "win32" }, () => {
	const root = fixture("xdg-create");
	const xdg = join(root, "xdg");
	const home = join(root, "operator-home");
	const result = resolveTrashRoots({
		platform: "linux",
		env: { XDG_DATA_HOME: xdg, HOME: home },
		homedir: () => home,
		cwd: join(root, "workspace"),
		agentDir: join(root, "home"),
		uid: process.getuid(),
		directory: realDirectory,
		stat: (path) => statSync(path),
	});
	const trash = join(xdg, "Trash");
	assert.deepEqual(result, { roots: [trash], warnings: [] });
	for (const path of [trash, join(trash, "files"), join(trash, "info")]) {
		assert.equal(statSync(path).isDirectory(), true);
		assert.equal(statSync(path).mode & 0o777, 0o700);
	}
});

test("Linux refuses to create XDG trash through a symlink ancestor", { skip: process.platform === "win32" }, () => {
	const root = fixture("xdg-symlink");
	const external = join(root, "external");
	mkdirSync(external, { mode: 0o700 });
	chmodSync(external, 0o700);
	const link = join(root, "xdg-link");
	symlinkSync(external, link, "dir");
	const home = join(root, "operator-home");
	const result = resolveTrashRoots({
		platform: "linux",
		env: { XDG_DATA_HOME: join(link, "data"), HOME: home },
		homedir: () => home,
		cwd: join(root, "workspace"),
		agentDir: join(root, "home"),
		uid: process.getuid(),
		directory: realDirectory,
		stat: (path) => statSync(path),
	});
	assert.deepEqual(result.roots, []);
	assert.ok(result.warnings.length > 0);
	assert.match(result.warnings[0], /default trash path/);
	assert.deepEqual(readdirSync(external), []);
	assert.equal(existsSync(join(external, "data")), false);
});

test("PIA_TRASH=off disables defaults and XDG creation but still validates explicit roots", { skip: process.platform === "win32" }, () => {
	const root = fixture("off");
	const xdg = join(root, "xdg");
	const result = resolveTrashRoots({
		platform: "linux",
		env: { XDG_DATA_HOME: xdg, PIA_TRASH: "oFf", HOME: join(root, "operator-home") },
		homedir: () => join(root, "operator-home"),
		cwd: join(root, "workspace"),
		agentDir: join(root, "home"),
		uid: process.getuid(),
		directory: realDirectory,
		stat: (path) => statSync(path),
	});
	assert.deepEqual(result, { roots: [], warnings: [] });
	assert.equal(existsSync(xdg), false);

	const base = {
		platform: "linux",
		homedir: () => join("/home", "test"),
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		directory: (path) => path,
		stat: privateStat,
	};
	assert.deepEqual(
		resolveTrashRoots({ ...base, env: { PIA_TRASH: "OFF", PIA_TRASH_ROOTS: join("/srv", "trash") } }),
		{ roots: [], warnings: [] },
	);
	assert.throws(
		() =>
			resolveTrashRoots({
				...base,
				env: { PIA_TRASH: "off", PIA_TRASH_ROOTS: join("/srv", "missing") },
				directory: () => undefined,
			}),
		/not an existing physical directory/,
	);
});

test("explicit PIA_TRASH_ROOTS are validated, resolved and deduplicated in order", () => {
	const first = join("/srv", "trash-a");
	const second = join("/srv", "trash-b");
	const result = resolveTrashRoots({
		platform: "darwin",
		env: {
			PIA_TRASH_ROOTS: [first, first, "", second, first].join(delimiter),
			HOME: join("/Users", "operator"),
		},
		homedir: () => join("/Users", "operator"),
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		directory: (path) => path,
		stat: privateStat,
	});
	assert.deepEqual(result, { roots: [first, second], warnings: [] });
});

test("an explicit empty PIA_TRASH_ROOTS grants nothing with a warning", () => {
	const result = resolveTrashRoots({
		platform: "darwin",
		env: { PIA_TRASH_ROOTS: "", HOME: join("/Users", "operator") },
		homedir: () => join("/Users", "operator"),
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		directory: (path) => path,
		stat: privateStat,
	});
	assert.deepEqual(result.roots, []);
	assert.equal(result.warnings.length, 1);
	assert.match(result.warnings[0], /PIA_TRASH_ROOTS is empty/);
});

test("invalid explicit PIA_TRASH_ROOTS entries fail loudly", () => {
	const base = {
		platform: "darwin",
		homedir: () => join("/Users", "operator"),
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		directory: (path) => path,
		stat: privateStat,
	};
	const roots = (value) => ({ ...base, env: { PIA_TRASH_ROOTS: value } });
	assert.throws(() => resolveTrashRoots(roots("relative/Trash")), /absolute path/);
	assert.throws(() => resolveTrashRoots(roots(join("/srv", "has\0nul"))), /without NUL bytes/);
	assert.throws(() => resolveTrashRoots(roots(parse(process.cwd()).root)), /must not be the filesystem root/);
	assert.throws(
		() => resolveTrashRoots({ ...roots(join("/srv", "missing")), directory: () => undefined }),
		/existing physical directory/,
	);
	assert.throws(
		() => resolveTrashRoots({ ...roots("/spelled"), directory: () => "/physical" }),
		/existing physical directory/,
	);
	assert.throws(
		() =>
			resolveTrashRoots({
				...roots(`${join("/srv", "dotdot")}/..`),
			}),
		/existing physical directory/,
	);
	assert.throws(
		() => resolveTrashRoots({ ...roots(join("/srv", "trash")), stat: () => ({ uid: 0, mode: 0o700 }) }),
		/is not owned by the current user/,
	);
	assert.throws(
		() => resolveTrashRoots({ ...roots(join("/srv", "trash")), stat: () => ({ uid, mode: 0o775 }) }),
		/is writable by group or others/,
	);
	assert.throws(
		() => resolveTrashRoots({ ...roots(join("/srv", "trash")), stat: () => ({ uid, mode: 0o702 }) }),
		/is writable by group or others/,
	);
});

test("missing or unsafe platform defaults warn and grant nothing", () => {
	const home = join("/Users", "test");
	const base = {
		platform: "darwin",
		env: {},
		homedir: () => home,
		cwd: join("/work", "project"),
		agentDir: join("/work", "home"),
		uid,
		stat: privateStat,
	};
	const missingRoot = resolveTrashRoots({ ...base, directory: () => undefined });
	assert.deepEqual(missingRoot.roots, []);
	assert.equal(missingRoot.warnings.length, 1);
	assert.match(missingRoot.warnings[0], /default trash path .* does not exist or is not a directory/);

	const aliased = resolveTrashRoots({
		...base,
		directory: (path) => (path === join(home, ".Trash") ? join("/physical", "Trash") : path),
	});
	assert.deepEqual(aliased.roots, []);
	assert.match(aliased.warnings[0], /resolves to .*configure that physical target in PIA_TRASH_ROOTS/);

	const writable = resolveTrashRoots({
		...base,
		directory: (path) => path,
		stat: () => ({ uid, mode: 0o777 }),
	});
	assert.deepEqual(writable.roots, []);
	assert.match(writable.warnings[0], /writable by group or others/);

	const foreign = resolveTrashRoots({
		...base,
		directory: (path) => path,
		stat: () => ({ uid: 0, mode: 0o700 }),
	});
	assert.deepEqual(foreign.roots, []);
	assert.match(foreign.warnings[0], /not owned by the current user/);
});

test("trash roots containing the agent home, HOME or launch cwd are skipped with a warning", () => {
	const base = {
		platform: "darwin",
		homedir: () => join("/Users", "operator"),
		cwd: join("/work", "project"),
		uid,
		directory: (path) => path,
		stat: privateStat,
	};
	const agent = resolveTrashRoots({
		...base,
		env: { PIA_TRASH_ROOTS: join("/workspace", "root") },
		agentDir: join("/workspace", "root", "agent"),
	});
	assert.deepEqual(agent.roots, []);
	assert.match(agent.warnings[0], /contains the agent directory/);

	const home = resolveTrashRoots({
		...base,
		env: { PIA_TRASH_ROOTS: join("/home"), HOME: join("/home", "operator") },
		agentDir: join("/work", "home"),
	});
	assert.deepEqual(home.roots, []);
	assert.match(home.warnings[0], /contains the home directory/);

	const cwd = resolveTrashRoots({
		...base,
		env: { PIA_TRASH_ROOTS: join("/work") },
		agentDir: join("/srv", "home"),
	});
	assert.deepEqual(cwd.roots, []);
	assert.match(cwd.warnings[0], /contains the working directory/);
});
