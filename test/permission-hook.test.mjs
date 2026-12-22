import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import permissionExtension from "../assets/pi-permission.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_PATH = resolve(ROOT, "third-party/pi-permission-rules/lib/rules.js");
const RULES_PATH = resolve(ROOT, "assets/permission-rules.json");
const ENV_KEYS = ["PIA_PERMISSION_ENGINE", "PIA_PERMISSION_RULES"];
const FIXTURE_ROOT = join(ROOT, "tmp");
mkdirSync(FIXTURE_ROOT, { recursive: true });
const FIXTURE_DIR = mkdtempSync(join(FIXTURE_ROOT, "permission-hook-"));
let fixtureSequence = 0;

function writeFixture(contents) {
	const path = join(FIXTURE_DIR, `table-${++fixtureSequence}.json`);
	writeFileSync(path, typeof contents === "string" ? contents : JSON.stringify(contents, null, 2));
	return path;
}

function writeRules(rules, maxSurfaceBytes) {
	return writeFixture({
		...(maxSurfaceBytes === undefined ? {} : { maxSurfaceBytes }),
		rules,
	});
}

function loadPolicy() {
	const handlers = [];
	permissionExtension({
		on(event, handler) {
			if (event === "tool_call") handlers.push(handler);
		},
	});
	assert.equal(handlers.length, 1, "the extension registers exactly one tool_call handler");
	return handlers[0];
}

function createHarness({ hasUI = true, decision = "Deny" } = {}) {
	const prompts = [];
	const notices = [];
	const dispatches = [];
	let callSequence = 0;
	const ctx = {
		hasUI,
		ui: {
			async select(title, options) {
				prompts.push({ title, options: [...options] });
				if (decision instanceof Error) throw decision;
				if (typeof decision === "function") return decision(prompts.length);
				return decision === null ? undefined : decision;
			},
			notify(message, level) {
				notices.push({ message, level });
			},
		},
	};
	async function invoke(handler, toolName, input) {
		const result = await handler(
			{ type: "tool_call", toolCallId: `synthetic-${++callSequence}`, toolName, input },
			ctx,
		);
		const blocked = result?.block === true;
		if (!blocked) dispatches.push({ toolName, input });
		return { blocked, result, dispatches: [...dispatches] };
	}
	return { prompts, notices, dispatches, invoke };
}

async function withPolicyEnv(overrides, run) {
	const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
	for (const key of ENV_KEYS) {
		const value = overrides[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return await run();
	} finally {
		for (const key of ENV_KEYS) {
			const value = saved.get(key);
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		assert.equal(process.env.PIA_PERMISSION_ENGINE, saved.get("PIA_PERMISSION_ENGINE"));
		assert.equal(process.env.PIA_PERMISSION_RULES, saved.get("PIA_PERMISSION_RULES"));
	}
}

const DEFAULT_ENV = { PIA_PERMISSION_ENGINE: undefined, PIA_PERMISSION_RULES: undefined };
const REMOTE_COPY = { command: "scp ./synthetic.txt example@host:/tmp/destination" };

test("permission tool_call hook", async (t) => {
	await t.test("an ordinary allowed read reaches simulated dispatch without prompting", async () => {
		await withPolicyEnv(DEFAULT_ENV, async () => {
			const harness = createHarness({ hasUI: true, decision: "Allow once" });
			const outcome = await harness.invoke(loadPolicy(), "read", { path: "README.md" });
			assert.equal(outcome.blocked, false);
			assert.equal(outcome.result, undefined);
			assert.deepEqual(outcome.dispatches, [{ toolName: "read", input: { path: "README.md" } }]);
			assert.equal(harness.prompts.length, 0);
			assert.equal(harness.notices.length, 0);
		});
	});

	await t.test("shipped deny rules block without prompting even when the UI would approve", async () => {
		await withPolicyEnv(DEFAULT_ENV, async () => {
			const harness = createHarness({ hasUI: true, decision: "Allow once" });
			const handler = loadPolicy();
			const cases = [
				["bash", { command: "rm synthetic-target.txt" }, "no-rm"],
				["powershell", { command: "Remove-Item synthetic-target.txt" }, "no-powershell-delete"],
				["read", { path: ".env" }, "no-secret-read"],
			];
			for (const [toolName, input, ruleId] of cases) {
				const outcome = await harness.invoke(handler, toolName, input);
				assert.equal(outcome.blocked, true, `${toolName} must be blocked`);
				assert.equal(outcome.result.block, true);
				assert.ok(outcome.result.reason.includes(`[rule ${ruleId}]`), outcome.result.reason);
			}
			assert.equal(harness.prompts.length, 0);
			assert.equal(harness.dispatches.length, 0);
			assert.equal(harness.notices.length, 0);
		});
	});

	for (const order of [
		["ask", "deny"],
		["deny", "ask"],
	]) {
		await t.test(`deny wins when matching ask and deny rules are ordered ${order.join(" then ")}`, async () => {
			const rulesPath = writeRules(
				order.map((action) => ({
					id: `${action}-probe`,
					tool: "bash",
					match: "command",
					pattern: "^echo policy-order$",
					action,
					reason: `${action} probe reason`,
				})),
			);
			await withPolicyEnv(
				{ PIA_PERMISSION_ENGINE: ENGINE_PATH, PIA_PERMISSION_RULES: rulesPath },
				async () => {
					const harness = createHarness({ hasUI: true, decision: "Allow once" });
					const outcome = await harness.invoke(loadPolicy(), "bash", { command: "echo policy-order" });
					assert.equal(outcome.blocked, true);
					assert.equal(outcome.result.block, true);
					assert.ok(outcome.result.reason.includes("[rule deny-probe]"), outcome.result.reason);
					assert.ok(outcome.result.reason.includes("deny probe reason"), outcome.result.reason);
					assert.equal(outcome.result.reason.includes("ask probe reason"), false);
					assert.equal(harness.prompts.length, 0);
					assert.equal(harness.dispatches.length, 0);
					assert.equal(harness.notices.length, 0);
				},
			);
		});
	}

	await t.test("an oversized matched surface is denied without prompting", async () => {
		await withPolicyEnv(DEFAULT_ENV, async () => {
			const harness = createHarness({ hasUI: true, decision: "Allow once" });
			const command = `echo ${"x".repeat(65536)}`;
			const outcome = await harness.invoke(loadPolicy(), "bash", { command });
			assert.equal(outcome.blocked, true);
			assert.equal(outcome.result.block, true);
			assert.match(
				outcome.result.reason,
				/\[rule [^\]]+ \(surface 65541 bytes exceeds the 65536-byte cap\)\]/,
			);
			assert.equal(harness.prompts.length, 0);
			assert.equal(harness.dispatches.length, 0);
			assert.equal(harness.notices.length, 0);
		});
	});

	await t.test("unattended ask refuses without selecting or dispatching", async () => {
		await withPolicyEnv(DEFAULT_ENV, async () => {
			const harness = createHarness({ hasUI: false, decision: "Allow once" });
			const outcome = await harness.invoke(loadPolicy(), "bash", REMOTE_COPY);
			assert.equal(outcome.blocked, true);
			assert.equal(outcome.result.block, true);
			assert.match(outcome.result.reason, /needs approval but no interactive UI is available/);
			assert.ok(outcome.result.reason.includes("[rule ask-remote-copy]"), outcome.result.reason);
			assert.equal(harness.prompts.length, 0);
			assert.equal(harness.dispatches.length, 0);
			assert.equal(harness.notices.length, 0);
		});
	});

	for (const [label, decision] of [
		["rejection", "Deny"],
		["dismissal", null],
	]) {
		await t.test(`ask ${label} blocks without dispatching`, async () => {
			await withPolicyEnv(DEFAULT_ENV, async () => {
				const harness = createHarness({ hasUI: true, decision });
				const outcome = await harness.invoke(loadPolicy(), "bash", REMOTE_COPY);
				assert.equal(outcome.blocked, true);
				assert.equal(outcome.result.block, true);
				assert.match(outcome.result.reason, /not approved/);
				assert.ok(outcome.result.reason.includes("[rule ask-remote-copy]"), outcome.result.reason);
				assert.equal(harness.prompts.length, 1);
				assert.deepEqual(harness.prompts[0].options, ["Deny", "Allow once"]);
				assert.equal(harness.dispatches.length, 0);
				assert.equal(harness.notices.length, 0);
			});
		});
	}

	await t.test("allow once prompts again for the next identical call", async () => {
		await withPolicyEnv(DEFAULT_ENV, async () => {
			const harness = createHarness({ hasUI: true, decision: "Allow once" });
			const handler = loadPolicy();
			const first = await harness.invoke(handler, "bash", REMOTE_COPY);
			assert.equal(first.blocked, false);
			assert.equal(first.result, undefined);
			assert.equal(harness.prompts.length, 1);
			assert.deepEqual(harness.prompts[0].options, ["Deny", "Allow once"]);
			assert.ok(harness.prompts[0].title.includes("copying files to or from a remote host leaves this machine"));
			assert.ok(harness.prompts[0].title.includes("scp ./synthetic.txt example@host:/tmp/destination"));
			assert.equal(harness.dispatches.length, 1);
			const second = await harness.invoke(handler, "bash", REMOTE_COPY);
			assert.equal(second.blocked, false);
			assert.equal(second.result, undefined);
			assert.equal(harness.prompts.length, 2);
			assert.deepEqual(harness.prompts[1].options, ["Deny", "Allow once"]);
			assert.equal(harness.dispatches.length, 2);
			assert.equal(harness.notices.length, 0);
		});
	});

	const malformedJsonPath = writeFixture('{"rules": [');
	const invalidSchemaPath = writeRules([
		{ id: "bad-probe", tool: "bash", action: "sometimes", pattern: "^echo bad$", reason: "invalid action" },
	]);
	const missingEnginePath = join(FIXTURE_DIR, "missing-engine", "rules.js");
	const missingRulesPath = join(FIXTURE_DIR, "missing-table.json");
	const failureCases = [
		["missing engine", missingEnginePath, RULES_PATH],
		["missing table", ENGINE_PATH, missingRulesPath],
		["malformed JSON table", ENGINE_PATH, malformedJsonPath],
		["schema-invalid table", ENGINE_PATH, invalidSchemaPath],
	];
	const failClosedCalls = [
		["bash", { command: "echo diagnostic-probe" }],
		["powershell", { command: "Get-Date" }],
		["write", { path: "synthetic-output.txt", content: "synthetic" }],
		["edit", { path: "synthetic-output.txt", oldText: "old", newText: "new" }],
		["read", { path: "README.md" }],
		["grep", { pattern: "synthetic", path: "." }],
	];

	for (const [label, enginePath, rulesPath] of failureCases) {
		await t.test(`${label} fails closed, notifies once and leaves diagnostics available`, async () => {
			await withPolicyEnv(
				{ PIA_PERMISSION_ENGINE: enginePath, PIA_PERMISSION_RULES: rulesPath },
				async () => {
					const harness = createHarness({ hasUI: true, decision: "Allow once" });
					const handler = loadPolicy();
					for (const [toolName, input] of failClosedCalls) {
						const outcome = await harness.invoke(handler, toolName, input);
						assert.equal(outcome.blocked, true, `${toolName} must fail closed`);
						assert.equal(outcome.result.block, true);
						assert.ok(outcome.result.reason.includes(`${toolName} is blocked until it is fixed`));
						assert.ok(outcome.result.reason.includes(`Rules: ${rulesPath}`), outcome.result.reason);
						assert.ok(outcome.result.reason.includes(`engine: ${enginePath}`), outcome.result.reason);
						assert.ok(outcome.result.reason.includes("PIA_PERMISSION=off"));
					}
					assert.equal(harness.dispatches.length, 0);
					assert.equal(harness.prompts.length, 0);
					assert.equal(harness.notices.length, 1);
					assert.equal(harness.notices[0].level, "error");
					assert.match(harness.notices[0].message, /^pi-agent permission rules unavailable: /);
					const diagnostic = await harness.invoke(handler, "diagnostic", { probe: "read-only-synthetic" });
					assert.equal(diagnostic.blocked, false);
					assert.equal(diagnostic.result, undefined);
					assert.deepEqual(harness.dispatches, [
						{ toolName: "diagnostic", input: { probe: "read-only-synthetic" } },
					]);
					assert.equal(harness.notices.length, 1);
					assert.equal(harness.prompts.length, 0);
				},
			);
		});
	}
});
