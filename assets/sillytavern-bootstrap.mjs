import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolvePresetStorePaths, SillyTavernPresetStore } from "./sillytavern-presets.mjs";

const execFileAsync = promisify(execFile);
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INVALID_SOURCE_CODES = new Set([
	"INVALID_PRESET",
	"INVALID_PRESET_JSON",
	"NOT_A_SILLYTAVERN_PRESET",
	"EMPTY_PRESET",
	"PAYLOAD_TOO_LARGE",
]);

function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function truthyFlag(value) {
	return ["1", "on", "true"].includes(String(value ?? "").trim().toLowerCase());
}

async function readMarker(markerFile, warnings) {
	let info;
	try {
		info = await lstat(markerFile);
	} catch (error) {
		if (error?.code === "ENOENT") return null;
		warnings.push(`cannot read ${markerFile}: ${messageOf(error)}`);
		return null;
	}
	if (info.isSymbolicLink() || !info.isFile()) {
		warnings.push(`${markerFile} is not a regular file; ignoring it`);
		return null;
	}
	let raw;
	try {
		raw = await readFile(markerFile, "utf8");
	} catch (error) {
		warnings.push(`cannot read ${markerFile}: ${messageOf(error)}`);
		return null;
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		warnings.push(`${markerFile} contains invalid JSON; ignoring it (${messageOf(error)})`);
		return null;
	}
	if (!isPlainObject(parsed)) {
		warnings.push(`${markerFile} does not contain a marker object; ignoring it`);
		return null;
	}
	return parsed;
}

async function discardTemporary(target, trashExecutable) {
	try {
		await lstat(target);
	} catch {
		return;
	}
	try {
		await execFileAsync(trashExecutable, [target], {
			encoding: "utf8",
			timeout: 30000,
			maxBuffer: 1024 * 1024,
		});
	} catch {
		return;
	}
}

async function writeMarker(markerFile, payload, trashExecutable) {
	await mkdir(dirname(markerFile), { recursive: true, mode: 0o700 });
	let existing = null;
	try {
		existing = await lstat(markerFile);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
	}
	if (existing !== null && (existing.isSymbolicLink() || !existing.isFile())) {
		throw new Error(`${markerFile} is not a regular file`);
	}
	const temporary = `${markerFile}.tmp-${process.pid}-${randomUUID()}`;
	let handle;
	try {
		handle = await open(temporary, "wx", 0o600);
		await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
		await handle.sync();
		await handle.close();
		handle = undefined;
		await rename(temporary, markerFile);
	} catch (error) {
		if (handle !== undefined) {
			try {
				await handle.close();
			} catch {}
		}
		await discardTemporary(temporary, trashExecutable);
		throw error;
	}
}

export async function bootstrapSillyTavernPreset(options = {}) {
	const agentDir = options.agentDir;
	const paths = resolvePresetStorePaths(agentDir);
	const markerFile = join(paths.root, "launcher-import.json");
	const projectRoot = resolve(options.projectRoot ?? PROJECT_ROOT);
	const cwd = resolve(options.cwd ?? process.cwd());
	const env = options.env ?? process.env;
	const now = typeof options.now === "function" ? options.now : Date.now;
	const trashExecutable = resolve(options.trashExecutable ?? join(PROJECT_ROOT, "bin", "trash"));
	const configured = env.PIA_SILLYTAVERN_PRESET;
	const source = resolve(
		cwd,
		typeof configured === "string" && configured.trim() !== ""
			? configured
			: join(projectRoot, "assets", "sillytavern", "preset.json"),
	);
	const fileName = basename(source);
	if (String(env.PIA_SILLYTAVERN_IMPORT ?? "").trim().toLowerCase() === "off") {
		return {
			status: "off",
			source,
			fileName,
			dataFile: paths.dataFile,
			markerFile,
			warnings: [],
		};
	}
	const warnings = [];
	const failure = (status, warning) => {
		warnings.push(warning);
		return { status, source, fileName, dataFile: paths.dataFile, markerFile, warnings };
	};
	let info;
	try {
		info = await stat(source);
	} catch (error) {
		return failure(
			error?.code === "ENOENT" || error?.code === "ENOTDIR" ? "missing" : "error",
			`preset file not found or not accessible: ${source} (${messageOf(error)})`,
		);
	}
	if (!info.isFile()) {
		return failure("missing", `preset file not found or not a regular file: ${source}`);
	}
	let bytes;
	try {
		bytes = await readFile(source);
	} catch (error) {
		return failure("invalid", `cannot read preset file ${source}: ${messageOf(error)}`);
	}
	const digest = createHash("sha256").update(bytes).digest("hex");
	const base = {
		source,
		fileName,
		sha256: digest,
		dataFile: paths.dataFile,
		markerFile,
		warnings,
	};
	const store = new SillyTavernPresetStore({
		agentDir,
		now,
		trashExecutable: options.trashExecutable,
	});
	let state;
	try {
		state = await store.getState();
	} catch (error) {
		warnings.push(`cannot load preset store in ${agentDir}: ${messageOf(error)}`);
		return { status: "error", ...base };
	}
	const marker = await readMarker(markerFile, warnings);
	const markerPreset =
		typeof marker?.presetId === "string"
			? state.presets.find((preset) => preset.id === marker.presetId) ?? null
			: null;
	const sameSource = marker?.source === source;
	const sameContent = sameSource && marker?.sha256 === digest;
	const forceImport = truthyFlag(env.PIA_SILLYTAVERN_FORCE_IMPORT);
	const remember = async (preset) => {
		try {
			await writeMarker(
				markerFile,
				{
					source,
					sha256: digest,
					presetId: preset.id,
					importedAt: now(),
				},
				trashExecutable,
			);
		} catch (error) {
			warnings.push(`cannot write ${markerFile}: ${messageOf(error)}`);
		}
	};
	const selected = (status, preset, extra = {}) => ({
		status,
		...base,
		presetId: preset.id,
		presetName: preset.name,
		...extra,
	});
	const selectionFailed = (preset, error) => {
		warnings.push(`cannot select preset "${preset.name}" [${preset.id}]: ${messageOf(error)}`);
		return { status: "error", ...base, presetId: preset.id, presetName: preset.name };
	};

	if (!forceImport && sameContent && markerPreset !== null && !markerPreset.archived) {
		try {
			await store.selectPreset(markerPreset.id);
		} catch (error) {
			return selectionFailed(markerPreset, error);
		}
		await remember(markerPreset);
		return selected("unchanged", markerPreset);
	}

	const adoptable =
		!forceImport && (marker === null || sameContent)
			? state.presets.find((preset) => preset.sourceFileName === fileName && !preset.archived)
			: undefined;
	if (adoptable !== undefined) {
		try {
			await store.selectPreset(adoptable.id);
		} catch (error) {
			return selectionFailed(adoptable, error);
		}
		await remember(adoptable);
		return selected("adopted", adoptable);
	}

	let imported;
	try {
		imported = await store.importPreset(bytes.toString("utf8"), { fileName });
	} catch (error) {
		const invalid = INVALID_SOURCE_CODES.has(error?.code);
		warnings.push(`cannot import preset ${source}: ${messageOf(error)}`);
		return { status: invalid ? "invalid" : "error", ...base };
	}
	await remember(imported);
	try {
		await store.selectPreset(imported.id);
	} catch (error) {
		return selectionFailed(imported, error);
	}
	const extra = {};
	if (markerPreset !== null && markerPreset.id !== imported.id && !markerPreset.archived) {
		try {
			await store.archivePreset(markerPreset.id);
			extra.archivedPrevious = markerPreset.id;
		} catch (error) {
			warnings.push(`cannot archive previous launcher-managed preset "${markerPreset.name}" [${markerPreset.id}]: ${messageOf(error)}`);
		}
	}
	return selected("imported", imported, extra);
}

function parseCliArguments(argv) {
	let agentDir;
	let projectRoot;
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--help" || argument === "-h") return { help: true };
		if (argument === "--agent-dir") {
			agentDir = argv[index + 1];
			index += 1;
		} else if (argument.startsWith("--agent-dir=")) {
			agentDir = argument.slice("--agent-dir=".length);
		} else if (argument === "--root") {
			projectRoot = argv[index + 1];
			index += 1;
		} else if (argument.startsWith("--root=")) {
			projectRoot = argument.slice("--root=".length);
		} else {
			throw new Error(`Unknown bootstrap argument: ${argument}`);
		}
	}
	return { agentDir, projectRoot };
}

export async function runSillyTavernBootstrapCli(argv = process.argv.slice(2), io = process) {
	let parsed;
	try {
		parsed = parseCliArguments(argv);
	} catch (error) {
		io.stderr.write(`SillyTavern: ${messageOf(error)}\n`);
		return 2;
	}
	if (parsed.help) {
		io.stdout.write("Usage: node assets/sillytavern-bootstrap.mjs --agent-dir <pi-home/pi-sillytavern> [--root <pi-agent checkout>]\n");
		return 0;
	}
	if (typeof parsed.agentDir !== "string" || parsed.agentDir.trim() === "") {
		io.stderr.write("SillyTavern: --agent-dir <pi-home/pi-sillytavern> is required.\n");
		return 2;
	}
	let result;
	try {
		result = await bootstrapSillyTavernPreset({
			agentDir: parsed.agentDir,
			projectRoot: parsed.projectRoot,
			env: process.env,
			cwd: process.cwd(),
			now: Date.now,
		});
	} catch (error) {
		io.stderr.write(`SillyTavern: WARNING - launcher bootstrap failed without replacing any existing preset: ${messageOf(error)}\n`);
		return 0;
	}
	for (const warning of result.warnings) {
		io.stderr.write(`SillyTavern: WARNING - ${warning}\n`);
	}
	if (result.status === "imported") {
		io.stdout.write(`SillyTavern: imported "${result.presetName}" [${result.presetId}] from ${result.source}.\n`);
		if (result.archivedPrevious !== undefined) {
			io.stdout.write(`SillyTavern: archived previous launcher-managed preset [${result.archivedPrevious}].\n`);
		}
	} else if (result.status === "adopted") {
		io.stdout.write(`SillyTavern: adopted existing preset "${result.presetName}" [${result.presetId}] for ${result.source}.\n`);
	} else if (result.status === "unchanged") {
		io.stdout.write(`SillyTavern: using "${result.presetName}" [${result.presetId}]; ${result.fileName} is unchanged.\n`);
	} else if (result.status === "off") {
		io.stdout.write("SillyTavern: launcher import disabled by PIA_SILLYTAVERN_IMPORT=off; selection left untouched.\n");
	}
	return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runSillyTavernBootstrapCli().then((code) => {
		process.exitCode = code;
	});
}
