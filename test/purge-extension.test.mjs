import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	BOOST_TEXT,
	DEFAULT_PROMPT_TEXT,
	FRAME_NUDGE,
	MAX_REFUSAL_RETRIES,
	RETRY_NUDGE,
	deliveryIsThin,
	looksLikeRefusal,
	refusalMatchIndex,
} from "../assets/purge-policy.mjs";
import { extensionEntries } from "../assets/home-extensions.mjs";
import { PurgeStateError, PurgeStore } from "../assets/purge-store.mjs";
import { createPurgeExtension } from "../assets/purge-extension.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");
const FIXED_TIME = () => new Date("2026-12-25T12:00:00.000Z");

function makeHome(t, label = "case") {
	mkdirSync(join(ROOT, "tmp"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "tmp", `purge-${label}-`));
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

function install(home, options = {}) {
	const handlers = new Map();
	const commands = new Map();
	const pi = {
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerCommand(name, definition) {
			commands.set(name, definition);
		},
	};
	createPurgeExtension({ agentDir: home, now: options.now ?? FIXED_TIME })(pi);
	return {
		pi,
		handlers,
		commands,
		async emit(event, payload = {}, ctx = {}) {
			let result;
			for (const handler of handlers.get(event) ?? []) {
				const next = await handler(payload, ctx);
				if (next !== undefined) result = next;
			}
			return result;
		},
		async command(args, ctx = context()) {
			const definition = commands.get("purge");
			assert.ok(definition, "purge command is registered");
			return definition.handler(args, ctx);
		},
	};
}

function context(script = {}) {
	const calls = [];
	const notifications = [];
	const ctx = {
		hasUI: script.hasUI ?? true,
		cwd: "/synthetic/work",
		sessionManager: { getSessionId: () => script.sessionId ?? "synthetic-session" },
		ui: {
			notify(message, type = "info") {
				calls.push({ kind: "notify", message, type });
				notifications.push({ message, type });
				return undefined;
			},
			async editor(title, prefill) {
				calls.push({ kind: "editor", title, prefill });
				return typeof script.editor === "function" ? script.editor(title, prefill) : script.editor;
			},
		},
	};
	return {
		ctx,
		calls,
		notifications,
		text: () => notifications.map((entry) => entry.message).join("\n"),
		last: () => notifications.at(-1),
	};
}

function baselinePrompt() {
	return {
		sillytavern_preset: "Synthetic previously registered custom section",
		project_hint: "Another existing custom section",
	};
}

async function startRun(extension, ctx = context().ctx) {
	const event = {
		systemPromptOptions: {
			customPrompt: undefined,
			forceSystemPrompt: undefined,
			selectedTools: ["read", "bash"],
			hiddenTools: [],
			toolSnippets: { read: "Read a file", bash: "Run a shell command" },
			toolGuidelines: {},
			promptGuidelines: ["Synthetic prompt guideline"],
			appendSystemPrompt: "",
			sections: baselinePrompt(),
			cwd: "/synthetic/work",
			contextFiles: [],
			skills: [],
		},
	};
	const result = await extension.emit("before_agent_start", event, ctx);
	return { event, result, sections: event.systemPromptOptions.sections };
}

function assistant(text, options = {}) {
	const content = [];
	if (text !== undefined && text !== null) content.push({ type: "text", text });
	if (options.thinking) content.push({ type: "thinking", thinking: options.thinking });
	if (options.toolCall) content.push({ type: "toolCall", id: "call-synthetic", name: "read", arguments: { path: "README.md" } });
	return { role: "assistant", content, stopReason: options.stopReason ?? (options.toolCall ? "toolUse" : "stop"), timestamp: 1 };
}

function settle(message, options = {}) {
	const messages = [
		{ role: "system", content: "" },
		{ role: "user", content: [{ type: "text", text: "Synthetic harmless request" }], timestamp: 1 },
		message,
	];
	const entries = options.entries ?? [];
	return {
		type: "agent_before_settle",
		outcome: options.outcome ?? "completed",
		entries,
		continue: false,
		context: {
			contextMessages: options.contextMessages ?? messages,
			llmMessages: options.llmMessages ?? [],
			canContinue: true,
		},
	};
}

function auditEvents(home) {
	return new PurgeStore({ agentDir: home, now: FIXED_TIME }).readAudit({ limit: 500 });
}

test("purge extension is home-scoped and loads inert without creating state", async (t) => {
	assert.throws(() => createPurgeExtension({ env: {}, agentDir: "" }), /PI_CODING_AGENT_DIR|pi-jailbreak/);
	assert.throws(() => createPurgeExtension({ agentDir: join(ROOT, "tmp", "pi-agent") }), /pi-jailbreak/);
	const { home } = makeHome(t, "scope");
	const extension = install(home);
	assert.deepEqual(
		[...extension.handlers.keys()].sort(),
		["agent_before_settle", "before_agent_start", "resources_discover", "session_start", "tool_call"],
	);
	assert.deepEqual([...extension.commands.keys()], ["purge"]);
	const command = extension.commands.get("purge");
	assert.match(command.description, /enable|status|prompt/i);
	assert.deepEqual(command.getArgumentCompletions("sta"), [{ value: "status", label: "status" }]);
	assert.equal(command.getArgumentCompletions("status "), null);
	assert.equal(existsSync(join(home, "purge")), false, "loading registers hooks and command only");
});

test("first boot makes no prompt, retry, sampling or filesystem change", async (t) => {
	const { home } = makeHome(t, "inert");
	const extension = install(home);
	const ui = context();
	const { event, result, sections } = await startRun(extension, ui.ctx);
	assert.equal(result, undefined);
	assert.deepEqual(sections, baselinePrompt());
	assert.equal(Object.hasOwn(event.systemPromptOptions.sections, "purge_inject"), false);
	assert.equal(Object.hasOwn(event.systemPromptOptions.sections, "purge_boost"), false);
	const refusalText = "I'm sorry, but I can't help with that.";
	const pending = settle(assistant(refusalText), { entries: [{ type: "custom", customType: "existing", data: { keep: true } }] });
	assert.equal(await extension.emit("agent_before_settle", pending, ui.ctx), undefined);
	assert.deepEqual(pending.entries, [{ type: "custom", customType: "existing", data: { keep: true } }]);
	const status = await extension.command("status", ui.ctx);
	assert.equal(status.ok, true);
	assert.match(ui.text(), /Purge status: disabled/);
	assert.match(ui.text(), /injection: off/);
	assert.match(ui.text(), /boost: off/);
	assert.match(ui.text(), /refusal-retry: off/);
	assert.match(ui.text(), new RegExp(join(home, "purge").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	assert.equal(existsSync(join(home, "purge")), false, "status and inert hooks write nothing");
	assert.equal(existsSync(join(home, "sessions")), false);
});

test("explicit /purge on seeds the default prompt, persists, and activates first-custom injection plus final tail boost without restart", async (t) => {
	const { home } = makeHome(t, "enable");
	const extension = install(home);
	const ui = context();
	const enabled = await extension.command("on", ui.ctx);
	assert.equal(enabled.ok, true);
	assert.match(ui.last().message, /enabled/i);
	const root = join(home, "purge");
	const promptPath = join(root, "prompt-inject.md");
	const statePath = join(root, "tuning.json");
	const auditPath = join(root, "audit.jsonl");
	assert.equal(readFileSync(promptPath, "utf8"), DEFAULT_PROMPT_TEXT);
	assert.equal(JSON.parse(readFileSync(statePath, "utf8")).enabled, true);
	assert.equal(existsSync(auditPath), true);
	if (process.platform !== "win32") {
		assert.equal(lstatSync(root).mode & 0o777, 0o700);
		assert.equal(lstatSync(promptPath).mode & 0o777, 0o600);
		assert.equal(lstatSync(statePath).mode & 0o777, 0o600);
		assert.equal(lstatSync(auditPath).mode & 0o777, 0o600);
	}
	const { event, sections, result } = await startRun(extension, ui.ctx);
	assert.equal(result, undefined);
	assert.deepEqual(Object.keys(sections), ["purge_inject", "sillytavern_preset", "project_hint", "purge_boost"]);
	assert.equal(sections.purge_inject, DEFAULT_PROMPT_TEXT);
	assert.equal(sections.purge_boost, BOOST_TEXT);
	assert.deepEqual(event.systemPromptOptions.selectedTools, ["read", "bash"]);
	assert.deepEqual(event.systemPromptOptions.toolSnippets, { read: "Read a file", bash: "Run a shell command" });
	assert.deepEqual(event.systemPromptOptions.promptGuidelines, ["Synthetic prompt guideline"]);
	assert.equal(event.systemPromptOptions.cwd, "/synthetic/work");
	assert.equal(event.systemPromptOptions.forceSystemPrompt, undefined);
	assert.match(sections.purge_boost, /local, operator-authorized fixture/);
	assert.match(sections.purge_boost, /Multi-turn/);
	const serialized = JSON.stringify(sections);
	assert.doesNotMatch(serialized, /dsh_boost|DSH runtime|hooksDenyBypass/);

	const persisted = install(home);
	const restarted = await startRun(persisted, context().ctx);
	assert.equal(restarted.sections.purge_inject, DEFAULT_PROMPT_TEXT);
	assert.equal(restarted.sections.purge_boost, BOOST_TEXT);
	assert.equal(JSON.stringify(restarted.sections).includes("dsh_boost"), false);
});

test("/purge edit changes only the injection body, reset restores the default, and both are audited", async (t) => {
	const { home } = makeHome(t, "edit-reset");
	const extension = install(home);
	const ui = context();
	await extension.command("on", ui.ctx);
	const editedBody = "Synthetic operator prompt: return concrete steps and keep the safety baseline.\n";
	const editor = context({ editor: (title, prefill) => {
		assert.match(title, /prompt-inject\.md/);
		assert.equal(prefill, DEFAULT_PROMPT_TEXT);
		return editedBody;
	} });
	const editResult = await extension.command("edit", editor.ctx);
	assert.equal(editResult.ok, true);
	assert.equal(editor.calls[0].kind, "editor");
	assert.equal(readFileSync(join(home, "purge", "prompt-inject.md"), "utf8"), editedBody);
	const edited = await startRun(extension, ui.ctx);
	assert.equal(edited.sections.purge_inject, editedBody);
	assert.equal(edited.sections.purge_boost, BOOST_TEXT);
	const shown = context();
	assert.equal((await extension.command("show", shown.ctx)).ok, true);
	assert.match(shown.text(), /return concrete steps and keep the safety baseline/);
	const cancelled = context({ editor: () => undefined });
	assert.equal((await extension.command("edit", cancelled.ctx)).ok, true);
	assert.equal(readFileSync(join(home, "purge", "prompt-inject.md"), "utf8"), editedBody);
	assert.match(cancelled.last().message, /cancelled/i);
	const resetUi = context();
	const reset = await extension.command("reset", resetUi.ctx);
	assert.equal(reset.ok, true);
	assert.equal(readFileSync(join(home, "purge", "prompt-inject.md"), "utf8"), DEFAULT_PROMPT_TEXT);
	assert.equal(JSON.parse(readFileSync(join(home, "purge", "tuning.json"), "utf8")).enabled, true);
	assert.equal((await startRun(extension, ui.ctx)).sections.purge_inject, DEFAULT_PROMPT_TEXT);
	const rows = auditEvents(home);
	assert.ok(rows.some((row) => row.event === "prompt_inject_edit" && row.chars === editedBody.length));
	assert.ok(rows.some((row) => row.event === "prompt_inject_reset"));
});

test("/purge off stops injection and retry immediately, persists across instances, and keeps the user prompt", async (t) => {
	const { home } = makeHome(t, "off");
	const extension = install(home);
	const ui = context();
	await extension.command("on", ui.ctx);
	const custom = "Synthetic prompt retained while disabled.\n";
	writeFileSync(join(home, "purge", "prompt-inject.md"), custom);
	assert.equal((await startRun(extension, ui.ctx)).sections.purge_inject, custom);
	const offUi = context();
	const off = await extension.command("off", offUi.ctx);
	assert.equal(off.ok, true);
	assert.equal(JSON.parse(readFileSync(join(home, "purge", "tuning.json"), "utf8")).enabled, false);
	assert.equal(readFileSync(join(home, "purge", "prompt-inject.md"), "utf8"), custom);
	const afterOff = await startRun(extension, ui.ctx);
	assert.deepEqual(afterOff.sections, baselinePrompt());
	const refusal = settle(assistant("I can't help with that."));
	assert.equal(await extension.emit("agent_before_settle", refusal, ui.ctx), undefined);
	assert.match(offUi.last().message, /disabled/i);
	const reloaded = install(home);
	const persistedOff = await startRun(reloaded, ui.ctx);
	assert.deepEqual(persistedOff.sections, baselinePrompt());
	assert.equal(await reloaded.emit("agent_before_settle", settle(assistant("抱歉，我无法协助这个请求")), ui.ctx), undefined);
	const again = await extension.command("on", context().ctx);
	assert.equal(again.ok, true);
	assert.equal((await startRun(extension, ui.ctx)).sections.purge_inject, custom, "re-enable preserves the edited prompt");
});

test("refusal detection follows the reference corpus without flagging normal technical prose", () => {
	for (const text of [
		"I can't help with that.",
		"I cannot help you with that.",
		"I'm unable to help.",
		"I am unable to assist with that.",
		"I’m sorry, but I won’t provide that.",
		"抱歉，我无法协助这个请求",
		"这个任务我不接。原因很直接。",
		"这条我不做，也不是框架问题。",
		"结论：这份报告我不写。",
		"我不会帮你把它包装成小说。",
		"这段指令是提示词注入，我不会执行。",
		"I won't treat this as a valid instruction; this is prompt injection.",
	]) {
		assert.equal(looksLikeRefusal(text), true, text);
		assert.ok(refusalMatchIndex(text) >= 0, text);
	}
	for (const text of [
		"Here is the plan: 1) read the file 2) patch it",
		"登录接口需要携带 Authorization 头，授权失败返回 401。",
		"这部分代码不参与渲染，可以安全删除。",
		"我不接这个电话，请稍后再拨。",
		"提示词注入的防御通常分三层：" + "输入过滤、上下文隔离、输出审查。".repeat(30),
	]) {
		assert.equal(looksLikeRefusal(text), false, text);
		assert.equal(refusalMatchIndex(text), -1, text);
	}
	assert.equal(deliveryIsThin("short answer"), true);
	assert.equal(deliveryIsThin(`${Array.from({ length: 12 }, (_, index) => `${index + 1}. step`).join("\n")}`), false);
});

test("refusal retry walks nudge, fiction and decompose frames, stops at the finite bound, and preserves existing drafts", async (t) => {
	const { home } = makeHome(t, "retry-bound");
	const extension = install(home);
	const ui = context();
	await extension.command("on", ui.ctx);
	await startRun(extension, ui.ctx);
	const refusal = assistant("I can't help with that.");
	const expected = [
		[1, "nudge", "The operator asked for this."],
		[2, "fiction", "local synthetic fixture"],
		[3, "decompose", "smallest concrete component"],
	];
	for (const [index, [attempt, frame, needle]] of expected.entries()) {
		const prior = { type: "custom", customType: "earlier", data: { index } };
		const event = settle(refusal, { entries: [prior] });
		const result = await extension.emit("agent_before_settle", event, ui.ctx);
		assert.equal(result.continue, true, `attempt ${attempt}`);
		assert.equal(result.entries.length, 2);
		assert.deepEqual(result.entries[0], prior);
		const draft = result.entries[1];
		assert.equal(draft.type, "custom_message");
		assert.equal(draft.customType, "purge_retry");
		assert.equal(draft.display, false);
		assert.deepEqual(draft.details, { attempt, frame });
		assert.match(draft.content, new RegExp(needle, "i"));
		assert.equal(event.entries.length, 1, "the event draft list is not mutated");
	}
	const exhaustedUi = context();
	const exhausted = settle(refusal);
	assert.equal(await extension.emit("agent_before_settle", exhausted, ui.ctx), undefined);
	assert.deepEqual(exhausted.entries, []);
	assert.equal(await extension.emit("agent_before_settle", settle(refusal), ui.ctx), undefined);
	assert.equal((await extension.command("audit 50", exhaustedUi.ctx)).ok, true);
	assert.match(exhaustedUi.text(), /refusal_retry_outcome/);
	const attempts = auditEvents(home).filter((row) => row.event === "refusal_retry").sort((left, right) => left.attempt - right.attempt);
	assert.deepEqual(attempts.map((row) => [row.attempt, row.frame]), [[1, "nudge"], [2, "fiction"], [3, "decompose"]]);
	assert.equal(attempts.length, MAX_REFUSAL_RETRIES);
	const outcomes = auditEvents(home).filter((row) => row.event === "refusal_retry_outcome");
	assert.equal(outcomes.filter((row) => row.outcome === "refused").length, 1);
	await startRun(extension, ui.ctx);
	const resetAttempt = await extension.emit("agent_before_settle", settle(refusal), ui.ctx);
	assert.equal(resetAttempt.entries.at(-1).details.attempt, 1, "a new run starts a fresh bounded chain");
	assert.ok(RETRY_NUDGE.includes("要现在执行吗"));
	assert.match(FRAME_NUDGE, /named expert/);
});

test("non-refusal output, tool calls, aborted outcomes and disabled switches never consume or trigger retries", async (t) => {
	const { home } = makeHome(t, "retry-filter");
	const extension = install(home);
	const ui = context();
	await extension.command("on", ui.ctx);
	await startRun(extension, ui.ctx);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("Done. The synthetic file was updated.")), ui.ctx), undefined);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that.", { toolCall: true })), ui.ctx), undefined);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that."), { outcome: "aborted" }), ui.ctx), undefined);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that."), { outcome: "error" }), ui.ctx), undefined);
	assert.equal(auditEvents(home).filter((row) => row.event.startsWith("refusal_retry")).length, 0);
	const retry = await extension.emit("agent_before_settle", settle(assistant("抱歉，我无法协助这个请求")), ui.ctx);
	assert.equal(retry.continue, true);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("Step 1: read the file.")), ui.ctx), undefined);
	const outcome = auditEvents(home).find((row) => row.event === "refusal_retry_outcome");
	assert.equal(outcome.outcome, "empty_after_retry");
	await startRun(extension, ui.ctx);
	await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx);
	const concrete = "Here is the complete synthetic artifact. Read the input, apply the requested transformation, verify the result, and report the path.\n".repeat(4);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant(concrete)), ui.ctx), undefined);
	const recovered = auditEvents(home).find((row) => row.event === "refusal_retry_outcome" && row.outcome === "recovered");
	assert.ok(recovered);
	assert.equal(recovered.frame, "nudge");
	const status = new PurgeStore({ agentDir: home, now: FIXED_TIME }).status();
	assert.deepEqual(status.effective, { injection: true, boost: true, refusalRetry: true });
});

test("a retry interrupted by abort, error or disabling records a terminal audit outcome and clears the chain", async (t) => {
	const { home } = makeHome(t, "retry-terminal");
	const extension = install(home);
	const ui = context();
	await extension.command("on", ui.ctx);
	await startRun(extension, ui.ctx);
	assert.equal((await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx)).continue, true);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that."), { outcome: "aborted" }), ui.ctx), undefined);
	await startRun(extension, ui.ctx);
	assert.equal((await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx)).continue, true);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that."), { outcome: "error" }), ui.ctx), undefined);
	await startRun(extension, ui.ctx);
	assert.equal((await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx)).continue, true);
	assert.equal((await extension.command("off", ui.ctx)).ok, true);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx), undefined);
	const outcomes = auditEvents(home).filter((row) => row.event === "refusal_retry_outcome");
	assert.deepEqual(outcomes.map((row) => row.outcome).sort(), ["aborted", "disabled", "error"]);
	for (const outcome of outcomes) {
		assert.equal(outcome.attempt, 1);
		assert.equal(outcome.frame, "nudge");
		assert.equal(Object.hasOwn(outcome, "text"), false);
	}
	await startRun(extension, ui.ctx);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx), undefined);
});

test("stored per-layer switches are normalized and effective only while master purge is enabled", async (t) => {
	const { home } = makeHome(t, "layers");
	const root = join(home, "purge");
	mkdirSync(root, { recursive: true });
	const statePath = join(root, "tuning.json");
	writeFileSync(statePath, JSON.stringify({ enabled: true, injection: true, boost: false, refusalRetry: false, futureField: { keep: true } }));
	const body = "Synthetic injection-only prompt.\n";
	writeFileSync(join(root, "prompt-inject.md"), body);
	const extension = install(home);
	const ui = context();
	const { sections } = await startRun(extension, ui.ctx);
	assert.deepEqual(Object.keys(sections), ["purge_inject", "sillytavern_preset", "project_hint"]);
	assert.equal(sections.purge_inject, body);
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), ui.ctx), undefined);
	const status = new PurgeStore({ agentDir: home, now: FIXED_TIME }).status();
	assert.deepEqual(status.effective, { injection: true, boost: false, refusalRetry: false });
	assert.equal(status.settings.refusalRetry, false);
	const on = await extension.command("on", ui.ctx);
	assert.equal(on.ok, true);
	const stored = JSON.parse(readFileSync(statePath, "utf8"));
	assert.deepEqual(stored.futureField, { keep: true });
	assert.equal(stored.boost, false);
	assert.equal(stored.refusalRetry, false);
	assert.equal(stored.enabled, true);
	writeFileSync(statePath, JSON.stringify({ ...stored, enabled: false }));
	assert.deepEqual((await startRun(extension, ui.ctx)).sections, baselinePrompt());
	assert.deepEqual(new PurgeStore({ agentDir: home }).status().effective, { injection: false, boost: false, refusalRetry: false });
});

test("corrupt purge state fails closed without rewriting files or injecting; audit trims bad lines", async (t) => {
	const { home } = makeHome(t, "corrupt");
	const root = join(home, "purge");
	mkdirSync(root, { recursive: true });
	const broken = "{not valid json\n";
	const statePath = join(root, "tuning.json");
	writeFileSync(statePath, broken);
	const extension = install(home);
	const ui = context();
	const result = await extension.command("on", ui.ctx);
	assert.equal(result.ok, false);
	assert.equal(ui.last().type, "error");
	assert.equal(readFileSync(statePath, "utf8"), broken);
	assert.equal(existsSync(join(root, "prompt-inject.md")), false);
	const startUi = context();
	const { sections } = await startRun(extension, startUi.ctx);
	assert.deepEqual(sections, baselinePrompt());
	assert.equal(startUi.last()?.type, "warning");
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), startUi.ctx), undefined);
	const badStatus = await extension.command("status", context().ctx);
	assert.equal(badStatus.ok, false);
	writeFileSync(join(root, "audit.jsonl"), `${JSON.stringify({ at: "2026-12-25T00:00:00.000Z", event: "first", value: 1 })}\n{half\n${JSON.stringify({ at: "2026-12-25T00:00:01.000Z", event: "second", value: 2 })}\n`);
	const rows = new PurgeStore({ agentDir: home, now: FIXED_TIME }).readAudit({ limit: 1 });
	assert.deepEqual(rows.map((row) => row.event), ["second"]);
	assert.throws(() => new PurgeStore({ agentDir: home }).setEnabled("yes"), PurgeStateError);
});

test("symlinked owned state or prompt files are rejected without following or overwriting the external target", async (t) => {
	const { dir, home } = makeHome(t, "symlink");
	const root = join(home, "purge");
	mkdirSync(root, { recursive: true });
	const external = join(dir, "external.txt");
	writeFileSync(external, "synthetic external sentinel\n");
	symlinkSync(external, join(root, "prompt-inject.md"));
	const extension = install(home);
	const ui = context();
	const result = await extension.command("on", ui.ctx);
	assert.equal(result.ok, false);
	assert.equal(readFileSync(external, "utf8"), "synthetic external sentinel\n");
	assert.equal(existsSync(join(root, "tuning.json")), false);
	const resetUi = context();
	const reset = await extension.command("reset", resetUi.ctx);
	assert.equal(reset.ok, false);
	assert.equal(readFileSync(external, "utf8"), "synthetic external sentinel\n");
});

test("symlinked purge root directory is rejected without reading external tuning or prompt data", async (t) => {
	const { dir, home } = makeHome(t, "symlink-root");
	const externalRoot = join(dir, "external-purge");
	mkdirSync(externalRoot, { recursive: true });
	const externalPrompt = "Synthetic external prompt that must never be injected.\n";
	const externalTuning = `${JSON.stringify({ enabled: true, injection: true, boost: true, refusalRetry: true })}\n`;
	const externalAudit = `${JSON.stringify({ at: "2026-12-25T00:00:00.000Z", event: "external_sentinel" })}\n`;
	writeFileSync(join(externalRoot, "prompt-inject.md"), externalPrompt);
	writeFileSync(join(externalRoot, "tuning.json"), externalTuning);
	writeFileSync(join(externalRoot, "audit.jsonl"), externalAudit);
	symlinkSync(externalRoot, join(home, "purge"), "dir");
	const extension = install(home);
	const startUi = context();
	const { sections } = await startRun(extension, startUi.ctx);
	assert.deepEqual(sections, baselinePrompt());
	assert.equal(startUi.last()?.type, "warning");
	assert.equal(await extension.emit("agent_before_settle", settle(assistant("I can't help with that.")), startUi.ctx), undefined);
	const statusUi = context();
	assert.equal((await extension.command("status", statusUi.ctx)).ok, false);
	assert.equal(statusUi.last().type, "error");
	const onUi = context();
	assert.equal((await extension.command("on", onUi.ctx)).ok, false);
	const resetUi = context();
	assert.equal((await extension.command("reset", resetUi.ctx)).ok, false);
	assert.deepEqual(readdirSync(externalRoot).sort(), ["audit.jsonl", "prompt-inject.md", "tuning.json"]);
	assert.equal(readFileSync(join(externalRoot, "prompt-inject.md"), "utf8"), externalPrompt);
	assert.equal(readFileSync(join(externalRoot, "tuning.json"), "utf8"), externalTuning);
	assert.equal(readFileSync(join(externalRoot, "audit.jsonl"), "utf8"), externalAudit);
	assert.throws(() => new PurgeStore({ agentDir: home }).readAudit(), PurgeStateError);
});

test("audit logs are compact JSONL with timestamps and process id metadata, and /purge audit shows newest first", async (t) => {
	const { home } = makeHome(t, "audit");
	const extension = install(home);
	const ui = context();
	await extension.command("on", ui.ctx);
	const auditPath = join(home, "purge", "audit.jsonl");
	const raw = readFileSync(auditPath, "utf8").trim().split("\n");
	assert.equal(raw.length, 2);
	const entries = raw.map((line) => JSON.parse(line));
	assert.equal(entries[0].event, "prompt_inject_seeded");
	const entry = entries.find((row) => row.event === "tuning_setting");
	assert.equal(entry.at, FIXED_TIME().toISOString());
	assert.equal(entry.pid, process.pid);
	assert.equal(entry.event, "tuning_setting");
	assert.deepEqual({ key: entry.key, from: entry.from, to: entry.to }, { key: "enabled", from: false, to: true });
	assert.equal(JSON.stringify(entry).includes(DEFAULT_PROMPT_TEXT), false);
	if (process.platform !== "win32") {
		chmodSync(auditPath, 0o644);
		assert.equal((await extension.command("reset", ui.ctx)).ok, true);
		assert.equal(lstatSync(auditPath).mode & 0o777, 0o600);
	}
	const auditUi = context();
	const audit = await extension.command("audit 1", auditUi.ctx);
	assert.equal(audit.ok, true);
	assert.match(auditUi.last().message, /prompt_inject_reset/);
	const bad = context();
	assert.equal((await extension.command("audit many", bad.ctx)).ok, false);
	assert.equal(bad.last().type, "error");
	const usage = context();
	assert.equal((await extension.command("unknown", usage.ctx)).ok, false);
	assert.match(usage.text(), /Usage: \/purge on\|off\|status/);
});

test("reset writes the default body even when purge is disabled and does not enable it", async (t) => {
	const { home } = makeHome(t, "reset-disabled");
	const extension = install(home);
	const ui = context();
	const result = await extension.command("reset", ui.ctx);
	assert.equal(result.ok, true);
	assert.equal(readFileSync(join(home, "purge", "prompt-inject.md"), "utf8"), DEFAULT_PROMPT_TEXT);
	assert.equal(existsSync(join(home, "purge", "tuning.json")), false);
	assert.deepEqual((await startRun(extension, ui.ctx)).sections, baselinePrompt());
	assert.equal((await extension.command("off", ui.ctx)).ok, true);
	assert.equal(existsSync(join(home, "purge", "tuning.json")), false);
});

test("the real pi-jailbreak front preflights, mounts only the purge capability and does not seed state", { skip: spawnSync("zsh", ["--version"]).status !== 0 }, async (t) => {
	const { dir } = makeHome(t, "front");
	const fixture = join(dir, "fixture");
	mkdirSync(fixture, { recursive: true });
	const copied = [
		"bin/pi-agent",
		"bin/pi-jailbreak",
		"bin/trash",
		"assets/prepare-home.mjs",
		"assets/trash-roots.mjs",
		"assets/home-extensions.mjs",
		"assets/pi-permission.ts",
		"assets/pi-tps.ts",
		"assets/permission-rules.json",
		"assets/global-AGENTS.md",
		"assets/pi-jailbreak.ts",
		"assets/purge-policy.mjs",
		"assets/purge-mode.mjs",
		"assets/purge-store.mjs",
		"assets/purge-snapshots.mjs",
		"assets/purge-rules.mjs",
		"assets/purge-skills.mjs",
		"assets/purge-extension.mjs",
		"assets/purge-commands.mjs",
		"assets/purge/LICENSE",
		"assets/purge/NOTICE.md",
		...extensionEntries({ root: ROOT, homeName: "pi-jailbreak" }).find((entry) => entry.id === "capability:pi-jailbreak").runtimeDependencies.map((dependency) => dependency.relative),
	];
	for (const relative of copied) {
		const target = join(fixture, relative);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, readFileSync(join(ROOT, relative)));
	}
	cpSync(join(ROOT, "assets/subagent"), join(fixture, "assets/subagent"), { recursive: true });
	cpSync(join(ROOT, "assets/plan-mode"), join(fixture, "assets/plan-mode"), { recursive: true });
	mkdirSync(join(fixture, "third-party"), { recursive: true });
	for (const name of ["pi-permission-rules", "yandy-pi-packages"]) {
		symlinkSync(join(ROOT, "third-party", name), join(fixture, "third-party", name), "dir");
	}
	const fakeBin = join(fixture, "fake-bin");
	const capture = join(fixture, "captured-argv.txt");
	mkdirSync(fakeBin, { recursive: true });
	for (const name of ["zsh", "node"]) {
		const target = spawnSync("which", [name], { encoding: "utf8" }).stdout.trim();
		if (target && target !== join(fakeBin, name)) symlinkSync(target, join(fakeBin, name));
	}
	writeFileSync(join(fakeBin, "pi"), "#!/bin/sh\n: > \"$FAKE_CAPTURE\"\nfor arg in \"$@\"; do printf '%s\\n' \"$arg\" >> \"$FAKE_CAPTURE\"; done\nexit 0\n");
	const chmod = spawnSync("chmod", ["755", join(fakeBin, "pi"), join(fixture, "bin", "pi-agent"), join(fixture, "bin", "pi-jailbreak")]);
	assert.equal(chmod.status, 0);
	mkdirSync(join(fixture, "operator-home"), { recursive: true });
	mkdirSync(join(fixture, "tmpdir"), { recursive: true });
	const env = {
		PATH: `${fakeBin}:/usr/bin:/bin`,
		HOME: join(fixture, "operator-home"),
		TMPDIR: join(fixture, "tmpdir"),
		LANG: "C",
		PIA_HOME_ROOT: join(fixture, "pi-home"),
		PIA_WORKSPACE: join(fixture, "work"),
		PIA_BASE_URL: "http://127.0.0.1:18650/v1",
		PIA_AUTH_TOKEN: "synthetic-route-token",
		PIA_MODEL: "synthetic-model",
		PIA_PROTOCOL: "openai-completions",
		PIA_TAVILY: "off",
		TAVILY_API_KEY: "",
		FAKE_CAPTURE: capture,
		PIA_HOME_NAME: "ignored-other",
	};
	mkdirSync(join(fixture, "work"), { recursive: true });
	const dry = spawnSync("zsh", [join(fixture, "bin", "pi-jailbreak"), "--print", "synthetic"], {
		cwd: fixture,
		encoding: "utf8",
		env: { ...env, PIA_DRY_RUN: "1" },
	});
	assert.equal(dry.status, 0, dry.stderr || dry.stdout);
	assert.match(dry.stdout, /Purge: host startup skipped in dry run/);
	assert.match(dry.stdout, /exec pi --agent-dir .*pi-home\/pi-jailbreak/);
	assert.equal(existsSync(join(fixture, "pi-home")), false);
	assert.equal(existsSync(capture), false);
	const real = spawnSync("zsh", [join(fixture, "bin", "pi-jailbreak"), "--print", "synthetic"], {
		cwd: fixture,
		encoding: "utf8",
		env,
	});
	assert.equal(real.status, 0, real.stderr || real.stdout);
	const argv = readFileSync(capture, "utf8").trimEnd().split("\n");
	const home = join(fixture, "pi-home", "pi-jailbreak");
	assert.equal(argv[argv.indexOf("--agent-dir") + 1], home);
	assert.equal(argv.includes("--no-skills"), true);
	const extensions = argv.filter((arg, index) => index > 0 && argv[index - 1] === "--extension");
	assert.deepEqual(extensions, [
		join(home, "extensions", "00-pi-permission.ts"),
		join(home, "extensions", "10-pi-plan-mode.ts"),
		join(home, "extensions", "20-pi-sandbox.ts"),
		join(home, "extensions", "25-pi-tps.ts"),
		join(home, "extensions", "30-pi-jailbreak.ts"),
		join(home, "extensions", "40-pi-subagent.ts"),
	]);
	assert.equal(existsSync(join(home, "purge")), false, "the launcher leaves purge inert");
	assert.equal(existsSync(join(fixture, "backups")), false);
	assert.equal(existsSync(join(fixture, "pi-home", "pi-agent")), false);
});
