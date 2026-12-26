import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const [file, extDir] = process.argv.slice(2);

function emit(payload) {
	console.log(`RAW ${JSON.stringify(payload)}`);
}

function message(error) {
	return String(error?.message ?? error).slice(0, 300);
}

if (!file || !extDir) {
	emit({ ok: false, stage: "args", error: "usage: gltf-validate-runner.mjs <file> <extDir>" });
	process.exit(0);
}

let validator;
try {
	const requireFromExt = createRequire(join(extDir, "package.json"));
	validator = requireFromExt("gltf-validator");
} catch (error) {
	emit({ ok: false, installed: false, stage: "load", error: `gltf-validator unavailable: ${message(error)}` });
	process.exit(0);
}

let bytes;
try {
	bytes = new Uint8Array(readFileSync(file));
} catch (error) {
	emit({ ok: false, installed: true, stage: "read", error: message(error) });
	process.exit(0);
}

let pending;
try {
	pending = validator.validateBytes(bytes, { maxIssues: 200 });
} catch (error) {
	emit({ ok: false, installed: true, stage: "validate", error: message(error) });
	process.exit(0);
}

Promise.resolve(pending)
	.then((report) => emit(report))
	.catch((error) => emit({ ok: false, installed: true, stage: "validate", error: message(error) }));
