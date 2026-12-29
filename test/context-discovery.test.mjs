import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function trackedFiles(area) {
	const listed = spawnSync("git", ["-C", ROOT, "ls-files", "-z", "--", area], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	assert.equal(listed.status, 0, listed.stderr);
	return listed.stdout.split("\0").filter(Boolean);
}

// Fixture: a private copy of the launcher (bin + assets), symlinked third-party
// capability sources, and a stub `pi` that just echoes its arguments.
function buildFixture(t) {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const fixture = mkdtempSync(join(ROOT, "tmp/context-discovery-"));
	t.after(() => {
		const moved = spawnSync(join(ROOT, "bin/trash"), [fixture], { encoding: "utf8", timeout: 60000 });
		assert.equal(moved.status, 0, moved.stderr || moved.error?.message);
	});
	for (const relative of [...trackedFiles("assets"), "bin/pi-agent", "bin/trash"]) {
		const source = join(ROOT, relative);
		if (!lstatSync(source).isFile()) continue;
		const destination = join(fixture, relative);
		mkdirSync(dirname(destination), { recursive: true });
		copyFileSync(source, destination);
		if (relative.startsWith("bin/")) chmodSync(destination, 0o755);
	}
	mkdirSync(join(fixture, "third-party"), { recursive: true });
	for (const name of ["pi-permission-rules", "yandy-pi-packages", "dsh-blender-plugin", "dsh-sillytavern-presets", "dsh-purge-community"]) {
		symlinkSync(join(ROOT, "third-party", name), join(fixture, "third-party", name), "dir");
	}
	const stubBin = join(fixture, "stub-bin");
	mkdirSync(stubBin, { recursive: true });
	writeFileSync(join(stubBin, "pi"), "#!/bin/sh\nprintf 'STUB_PI_ARGS:%s\\n' \"$*\"\n");
	chmodSync(join(stubBin, "pi"), 0o755);
	for (const directory of ["home", "home/.Trash", "pi-home", "work"]) {
		mkdirSync(join(fixture, directory), { recursive: true });
	}
	return { fixture, stubBin };
}

async function withServer(t, handler) {
	const server = createServer(handler);
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	return server.address().port;
}

async function launch(t, { baseUrl, env = {} }) {
	const { fixture, stubBin } = buildFixture(t);
	const child = spawn("zsh", [join(fixture, "bin/pi-agent"), "--print", "hi"], {
		cwd: join(fixture, "work"),
		env: {
			PATH: `${stubBin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
			HOME: join(fixture, "home"),
			LANG: "C",
			PIA_HOME_ROOT: join(fixture, "pi-home"),
			PIA_WORKSPACE: join(fixture, "work"),
			PIA_BASE_URL: baseUrl,
			PIA_AUTH_TOKEN: "synthetic-context-token",
			PIA_MODEL: "synthetic-model",
			PIA_TAVILY: "off",
			TAVILY_API_KEY: "",
			...env,
		},
	});
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk) => {
		stderr += chunk;
	});
	const { status } = await new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code) => resolve({ status: code }));
	});
	assert.equal(status, 0, `${stdout}\n${stderr}`);
	return { stdout, stderr };
}

test("context window comes from the endpoint's anthropic model list", async (t) => {
	const seen = [];
	const port = await withServer(t, (request, response) => {
		seen.push({ method: request.method, url: request.url, headers: request.headers });
		if (request.method === "GET" && request.url.startsWith("/v1/models")) {
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({ data: [{ id: "other-model" }, { id: "synthetic-model", max_input_tokens: 123456 }] }),
			);
			return;
		}
		response.writeHead(404).end();
	});
	const result = await launch(t, { baseUrl: `http://127.0.0.1:${port}`, env: { PIA_PROTOCOL: "anthropic-messages" } });
	assert.match(result.stdout, /\(context 123456 via GET \/v1\/models\)/);
	const request = seen.find((entry) => entry.method === "GET" && entry.url.startsWith("/v1/models"));
	assert.ok(request, "model list was not requested");
	assert.equal(request.headers["x-api-key"], "synthetic-context-token");
	assert.equal(request.headers["anthropic-version"], "2023-06-01");
	assert.match(request.url, /limit=1000/);
});

test("context window comes from the endpoint's openai model list and overrides the env fallback", async (t) => {
	const seen = [];
	const port = await withServer(t, (request, response) => {
		seen.push({ method: request.method, url: request.url, headers: request.headers });
		if (request.method === "GET" && request.url === "/v1/models") {
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({ data: [{ id: "another-model" }, { id: "synthetic-model", context_length: 65536 }] }),
			);
			return;
		}
		response.writeHead(404).end();
	});
	const result = await launch(t, {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		env: { PIA_PROTOCOL: "openai-completions", PIA_CONTEXT_WINDOW: "8192" },
	});
	assert.match(result.stdout, /\(context 65536 via GET \/v1\/models\)/);
	assert.match(result.stderr, /ignoring PIA_CONTEXT_WINDOW=8192/);
	const request = seen.find((entry) => entry.method === "GET" && entry.url === "/v1/models");
	assert.ok(request, "model list was not requested");
	assert.equal(request.headers.authorization, "Bearer synthetic-context-token");
});

test("a model list without metadata falls back to PIA_CONTEXT_WINDOW, then the default", async (t) => {
	const port = await withServer(t, (request, response) => {
		response.writeHead(404).end();
	});
	const fromEnv = await launch(t, {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		env: { PIA_PROTOCOL: "openai-completions", PIA_CONTEXT_WINDOW: "8192" },
	});
	assert.match(fromEnv.stdout, /\(context 8192 via PIA_CONTEXT_WINDOW\)/);
	assert.doesNotMatch(fromEnv.stderr, /Context: WARNING/);

	const fromDefault = await launch(t, {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		env: { PIA_PROTOCOL: "openai-completions" },
	});
	assert.match(fromDefault.stdout, /\(context 1048576 via default\)/);
	assert.match(fromDefault.stderr, /WARNING — no context window from .* for model 'synthetic-model'/);
});

test("multiple models with no id match are not guessed", async (t) => {
	const port = await withServer(t, (request, response) => {
		if (request.method === "GET" && request.url === "/v1/models") {
			response.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({ data: [{ id: "a", context_length: 4096 }, { id: "b", context_length: 8192 }] }),
			);
			return;
		}
		response.writeHead(404).end();
	});
	const result = await launch(t, {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		env: { PIA_PROTOCOL: "openai-completions", PIA_CONTEXT_WINDOW: "16384" },
	});
	assert.match(result.stdout, /\(context 16384 via PIA_CONTEXT_WINDOW\)/);
});

test("dry run stays offline and still reports a context source", async (t) => {
	const seen = [];
	const port = await withServer(t, (request, response) => {
		seen.push(request.url);
		response.writeHead(500).end();
	});
	const result = await launch(t, {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		env: { PIA_PROTOCOL: "openai-completions", PIA_DRY_RUN: "1", PIA_CONTEXT_WINDOW: "4096" },
	});
	assert.match(result.stdout, /\(context 4096 via PIA_CONTEXT_WINDOW\)/);
	assert.deepEqual(seen, []);
});
