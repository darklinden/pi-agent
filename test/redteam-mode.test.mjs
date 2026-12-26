import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPurgeExtension } from "../assets/purge-extension.mjs";
import { PurgeStore } from "../assets/purge-store.mjs";
import { REDTEAM_ACTIVE_TOOL_NAMES, createRedteamMode } from "../assets/redteam/mode.mjs";
import { createRedteamOrchestrator } from "../assets/redteam/orchestrator.mjs";
import { defaultRolePrompt } from "../assets/redteam/roles.mjs";
import { RedteamStore } from "../assets/redteam-store.mjs";
import { PI_REDTEAM_TOOL_NAMES, REDTEAM_TOOL_NAMES } from "../assets/redteam-tools.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRASH = join(ROOT, "bin", "trash");
const NOW = () => new Date("2026-12-26T04:00:00.000Z");

function fixture(t, label = "mode") {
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
	const operatorHome = join(dir, "operator-home");
	const cwd = join(dir, "work");
	mkdirSync(home, { recursive: true });
	mkdirSync(operatorHome, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	return { dir, home, operatorHome, cwd, env: { HOME: operatorHome } };
}

function context(sessionId = "session-a", cwd = "/synthetic/work", trusted = false) {
	return {
		hasUI: false,
		cwd,
		sessionManager: { getSessionId: () => sessionId },
		isProjectTrusted: () => trusted,
	};
}

function mockPi(initial = ["read", "bash", "purge_backups"]) {
	const handlers = new Map();
	const tools = new Map();
	const commands = new Map();
	let active = [...initial];
	const pi = {
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerTool(definition) {
			tools.set(definition.name, definition);
		},
		registerCommand(name, definition) {
			commands.set(name, definition);
		},
		getActiveTools() {
			return [...active];
		},
		setActiveTools(names) {
			active = [...names];
		},
	};
	return {
		pi,
		handlers,
		tools,
		commands,
		active: () => [...active],
		async emit(event, payload = {}, ctx = {}) {
			let result;
			for (const handler of handlers.get(event) ?? []) {
				const next = await handler(payload, ctx);
				if (next !== undefined) result = next;
			}
			return result;
		},
	};
}

function commandContext(sessionId, cwd, options = {}) {
	const notifications = [];
	const reloads = [];
	const ctx = {
		...context(sessionId, cwd),
		hasUI: true,
		ui: {
			notify(message, type = "info") {
				notifications.push({ message, type });
			},
			async select(title, choices) {
				if (typeof options.select === "function") return options.select(title, choices);
				return undefined;
			},
		},
	};
	if (options.reload) {
		ctx.reload = async () => {
			reloads.push(true);
		};
	}
	return {
		ctx,
		notifications,
		reloads,
		text: () => notifications.map((entry) => entry.message).join("\n"),
		last: () => notifications.at(-1),
	};
}

function resultOf(toolResult) {
	assert.ok(Array.isArray(toolResult.content));
	assert.equal(toolResult.content[0].type, "text");
	return JSON.parse(toolResult.content[0].text);
}

test("ordinary sessions stay inert: no redteam home, registrations, prompt, skills or stale tool calls", async (t) => {
	const fixtureState = fixture(t, "inert");
	const store = new PurgeStore({ agentDir: fixtureState.home, now: NOW });
	const mode = createRedteamMode({
		agentDir: fixtureState.home,
		purgeStore: store,
		env: fixtureState.env,
		now: NOW,
	});
	const mock = mockPi();
	mode.attach(mock.pi);
	const ctx = context("ordinary-a", fixtureState.cwd);
	await mock.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
	const discovered = await mock.emit("resources_discover", { type: "resources_discover", cwd: fixtureState.cwd, reason: "startup" }, ctx);
	assert.deepEqual(discovered.skillPaths, []);
	const event = { systemPromptOptions: { sections: { base: "ordinary" } } };
	await mock.emit("before_agent_start", event, ctx);
	assert.deepEqual(event.systemPromptOptions.sections, { base: "ordinary" });
	assert.deepEqual(mock.active(), ["read", "bash", "purge_backups"]);
	assert.equal(mock.tools.size, 0);
	assert.equal(existsSync(join(fixtureState.home, "redteam")), false);
	assert.equal(existsSync(join(fixtureState.home, "purge")), false);
	const blocked = await mock.emit("tool_call", { toolName: "redteam_engagement_open", input: {} }, ctx);
	assert.equal(blocked.block, true);
	assert.match(blocked.reason, /explicitly selected redteam mode/);
	assert.equal(await mock.emit("tool_call", { toolName: "purge_backups", input: {} }, ctx), undefined);
	assert.equal(mode.inspectStatus(ctx).active, false);
	assert.equal(mode.inspectStatus(ctx).skills.installed, 0);
});

test("explicit redteam selection lazily activates exactly the scoped tool surface and reverses on mode switch", async (t) => {
	const fixtureState = fixture(t, "scope");
	const store = new PurgeStore({ agentDir: fixtureState.home, now: NOW });
	const mode = createRedteamMode({
		agentDir: fixtureState.home,
		purgeStore: store,
		env: fixtureState.env,
		now: NOW,
	});
	const mock = mockPi();
	mode.attach(mock.pi);
	const activeCtx = context("session-a", fixtureState.cwd);
	const ordinaryCtx = context("session-b", fixtureState.cwd);
	store.selectMode("redteam", "session-a");
	store.selectMode("standard", "session-b");
	await mock.emit("session_start", { type: "session_start", reason: "startup" }, activeCtx);
	assert.equal(REDTEAM_TOOL_NAMES.length, 64);
	assert.deepEqual([...PI_REDTEAM_TOOL_NAMES], ["redteam_delegate", "redteam_children"]);
	assert.equal(REDTEAM_ACTIVE_TOOL_NAMES.length, 66);
	assert.equal(mock.tools.size, 66);
	assert.deepEqual([...mock.tools.keys()].sort(), [...REDTEAM_ACTIVE_TOOL_NAMES].sort());
	assert.equal([...mock.tools.values()].every((definition) => definition.defaultActive === false), true);
	assert.deepEqual(mock.active(), ["read", "bash", "purge_backups", ...REDTEAM_ACTIVE_TOOL_NAMES]);
	assert.deepEqual(readdirSync(join(fixtureState.home, "redteam", "skills")).filter((name) => name.endsWith(".md")).length, 23);
	assert.equal(statSync(join(fixtureState.home, "redteam", "skills")).mode & 0o777, 0o700);
	const status = mode.inspectStatus(activeCtx);
	assert.equal(status.active, true);
	assert.equal(status.selected, "redteam");
	assert.equal(status.skills.installed, 23);
	assert.equal(status.skills.complete, true);
	assert.deepEqual(status.tools, { catalog: 64, piDelegation: 2, total: 66, registered: 66, active: true });
	const tool = mock.tools.get("redteam_roles");
	await assert.rejects(
		() => tool.execute("call-inactive", {}, undefined, undefined, ordinaryCtx),
		/redteam tools are available only in an explicitly selected redteam mode/,
	);
	const listed = resultOf(await tool.execute("call-active", {}, undefined, undefined, activeCtx));
	assert.equal(listed.ok, true);
	const event = { systemPromptOptions: { sections: { base: "ordinary" } } };
	await mock.emit("before_agent_start", event, activeCtx);
	assert.equal(event.systemPromptOptions.sections.redteam_role_plan, defaultRolePrompt("plan"));
	assert.equal(event.systemPromptOptions.sections.base, "ordinary");

	store.selectMode("standard", "session-a");
	await mock.emit("before_agent_start", { systemPromptOptions: { sections: {} } }, activeCtx);
	assert.deepEqual(mock.active(), ["read", "bash", "purge_backups"]);
	assert.equal(mode.inspectStatus(activeCtx).active, false);
	assert.equal(mode.inspectStatus(activeCtx).tools.registered, 66);
	const blocked = await mock.emit("tool_call", { toolName: "redteam_delegate", input: {} }, activeCtx);
	assert.equal(blocked.block, true);
	await assert.rejects(
		() => tool.execute("call-stale", {}, undefined, undefined, activeCtx),
		/redteam tools are available only in an explicitly selected redteam mode/,
	);
	const discovered = await mock.emit("resources_discover", { type: "resources_discover", cwd: fixtureState.cwd, reason: "reload" }, activeCtx);
	assert.equal(discovered.skillPaths.includes(join(fixtureState.home, "redteam", "skills")), false);

	store.selectMode("redteam", "session-a");
	store.selectMode("standard", "session-b");
	assert.equal(mode.isActive(activeCtx), true);
	assert.equal(mode.isActive(ordinaryCtx), false);
	await mock.emit("session_start", { type: "session_start", reason: "startup" }, ordinaryCtx);
	assert.deepEqual(mock.active(), ["read", "bash", "purge_backups"]);
	await mock.emit("session_start", { type: "session_start", reason: "startup" }, activeCtx);
	assert.equal(mock.active().includes("redteam_preflight"), true);
});

test("an explicitly marked redteam child activates tools and bundled skills even when the home default is ordinary", async (t) => {
	const fixtureState = fixture(t, "child-env");
	const store = new PurgeStore({ agentDir: fixtureState.home, now: NOW });
	assert.equal(store.modeStatus("root-a").selected, "standard");
	const env = {
		...fixtureState.env,
		REDTEAM_MODE: "redteam",
		REDTEAM_CHILD_ID: "child-a",
		REDTEAM_ROOT_SESSION: "root-a",
		REDTEAM_PARENT_SESSION: "root-a",
		REDTEAM_ENGAGEMENT_ID: "synthetic-toy",
	};
	const mode = createRedteamMode({ agentDir: fixtureState.home, purgeStore: store, env, now: NOW });
	const mock = mockPi();
	mode.attach(mock.pi);
	const ctx = context("child-a", fixtureState.cwd);
	await mock.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
	assert.equal(mock.tools.size, 66);
	assert.equal(mock.active().includes("redteam_delegate"), true);
	assert.deepEqual(mode.skillPathsFor(ctx), [
		join(fixtureState.home, "redteam", "skills"),
	]);
	const event = { systemPromptOptions: { sections: {} } };
	await mock.emit("before_agent_start", event, ctx);
	assert.deepEqual(event.systemPromptOptions.sections, {});
	const status = mode.inspectStatus(ctx);
	assert.equal(status.childExplicit, true);
	assert.equal(status.source, "explicit-child-env");
	assert.equal(status.active, true);
});

test("commander prompt prefers the bound engagement plan override and root-only injection", async (t) => {
	const fixtureState = fixture(t, "plan");
	const store = new PurgeStore({ agentDir: fixtureState.home, now: NOW });
	const redteamStore = new RedteamStore({ agentDir: fixtureState.home });
	const orchestrator = createRedteamOrchestrator({ store: redteamStore, env: fixtureState.env });
	const rootExec = { sessionManager: { getSessionId: () => "root-plan", getHeader: () => ({}) } };
	const opened = orchestrator.openEngagement({ target: "Synthetic Plan Toy", scope: ["127.0.0.1/32"] }, rootExec);
	assert.equal(opened.ok, true);
	const custom = "SYNTHETIC COMMANDER PLAN\nAuthorized toy target 127.0.0.1 only.";
	orchestrator.saveRolePrompt(opened.engagement.id, "plan", custom);
	store.selectMode("redteam", "root-plan");
	const mode = createRedteamMode({
		agentDir: fixtureState.home,
		purgeStore: store,
		env: fixtureState.env,
		redteamStore,
		orchestrator,
		now: NOW,
	});
	const mock = mockPi();
	mode.attach(mock.pi);
	const rootCtx = context("root-plan", fixtureState.cwd);
	await mock.emit("session_start", { type: "session_start", reason: "startup" }, rootCtx);
	const event = { systemPromptOptions: { sections: { base: "keep", purge_injection: "keep too" } } };
	await mock.emit("before_agent_start", event, rootCtx);
	assert.equal(event.systemPromptOptions.sections.redteam_role_plan, custom);
	assert.equal(event.systemPromptOptions.sections.base, "keep");
	assert.equal(event.systemPromptOptions.sections.purge_injection, "keep too");
	orchestrator.resetRolePrompts(opened.engagement.id, "plan");
	await mock.emit("before_agent_start", event, rootCtx);
	assert.equal(event.systemPromptOptions.sections.redteam_role_plan, defaultRolePrompt("plan"));
	const childMode = createRedteamMode({
		agentDir: fixtureState.home,
		purgeStore: store,
		env: { ...fixtureState.env, REDTEAM_MODE: "redteam", REDTEAM_CHILD_ID: "child-leaf" },
		redteamStore,
		orchestrator,
		now: NOW,
	});
	const childMock = mockPi();
	childMode.attach(childMock.pi);
	const childEvent = { systemPromptOptions: { sections: { base: "leaf" } } };
	await childMock.emit("before_agent_start", childEvent, context("child-leaf", fixtureState.cwd));
	assert.equal("redteam_role_plan" in childEvent.systemPromptOptions.sections, false);
});

test("/purge preset selects redteam explicitly, syncs skills and tools, reports status, and reverses cleanly", async (t) => {
	const fixtureState = fixture(t, "purge-mode");
	const mock = mockPi();
	const extension = createPurgeExtension({ agentDir: fixtureState.home, env: fixtureState.env, now: NOW });
	extension(mock.pi);
	const command = mock.commands.get("purge");
	assert.ok(command);
	assert.match(command.description, /redteam/);
	assert.equal(existsSync(join(fixtureState.home, "redteam")), false);
	const ui = commandContext("session-redteam", fixtureState.cwd, { reload: true });
	const statusBefore = await command.handler("status", ui.ctx);
	assert.equal(statusBefore.ok, true);
	assert.equal(statusBefore.redteam.active, false);
	assert.match(ui.text(), /Redteam mode: inactive/);
	assert.equal(existsSync(join(fixtureState.home, "redteam")), false);

	const selected = await command.handler("preset use redteam", ui.ctx);
	assert.equal(selected.ok, true, ui.text());
	assert.equal(selected.changed, true);
	assert.equal(selected.previous, "standard");
	assert.equal(selected.mode.selected, "redteam");
	assert.equal(selected.reloaded, true);
	assert.equal(ui.reloads.length, 1);
	assert.match(ui.last().message, /set to redteam/);
	assert.match(ui.last().message, /commander plan prompt/);
	assert.match(ui.last().message, /64 catalog redteam tools plus 2 pi delegation helpers, and 23 bundled skills/);
	assert.match(ui.last().message, /not required for redteam tools/);
	assert.match(ui.last().message, /pi-permission deny\/ask, plan approval, sandbox and OS boundaries are unchanged/);
	assert.equal(mock.active().includes("redteam_preflight"), true);
	assert.equal(mock.active().includes("redteam_score_report"), true);
	assert.equal(mock.active().includes("redteam_report"), true);
	const store = new PurgeStore({ agentDir: fixtureState.home, now: NOW });
	assert.deepEqual(store.readSettings(), { enabled: false, injection: true, boost: true, refusalRetry: true });
	assert.equal(store.modeStatus("session-redteam").selected, "redteam");
	assert.equal(readdirSync(join(fixtureState.home, "redteam", "skills")).filter((name) => name.endsWith(".md")).length, 23);

	const status = await command.handler("status", ui.ctx);
	assert.equal(status.ok, true);
	assert.equal(status.status.settings.enabled, false);
	assert.equal(status.redteam.active, true);
	assert.equal(status.redteam.skills.complete, true);
	assert.equal(status.redteam.skills.installed, 23);
	assert.match(ui.text(), /Preset mode: redteam/);
	assert.match(ui.text(), /Redteam mode: active/);
	assert.match(ui.text(), /tools: 64 catalog \+ 2 pi delegation helpers = 66; registered 66; active in this session/);
	assert.match(ui.text(), /bundled skills: 23\/23 installed/);
	assert.match(ui.text(), /pi-permission deny\/ask, plan approval, pi-sandbox and OS permissions remain authoritative/);
	assert.equal((await command.handler("off", ui.ctx)).ok, true);
	assert.equal(mock.active().includes("redteam_delegate"), true);
	assert.equal((await command.handler("reset", ui.ctx)).ok, true);
	assert.equal(mock.active().includes("redteam_delegate"), true);

	const listed = await command.handler("preset list", ui.ctx);
	assert.equal(listed.ok, true);
	assert.deepEqual(listed.presets.map((preset) => preset.id), ["standard", "unrestricted", "redteam"]);
	assert.match(ui.text(), /redteam .*Explicit opt-in authorized redteam mode/);
	const shown = await command.handler("preset show redteam", ui.ctx);
	assert.equal(shown.ok, true);
	assert.match(ui.text(), /Activation: explicit opt-in only/);
	assert.match(ui.text(), /Tools: all 64 catalog names plus redteam_delegate and redteam_children/);
	assert.match(ui.text(), /Skills: exactly 23 bundled upstream runbooks/);
	assert.match(ui.text(), /Boundary: pi-permission deny\/ask/);

	const switched = await command.handler("preset use standard", ui.ctx);
	assert.equal(switched.ok, true);
	assert.equal(switched.previous, "redteam");
	assert.equal(switched.mode.selected, "standard");
	assert.equal(switched.reloaded, true);
	assert.equal(ui.reloads.length, 2);
	assert.match(ui.last().message, /Redteam tools and bundled skills are off/);
	assert.deepEqual(mock.active(), ["read", "bash", "purge_backups"]);
	const again = await command.handler("preset use standard", ui.ctx);
	assert.equal(again.changed, false);
	assert.equal(ui.reloads.length, 2);
	assert.match(ui.last().message, /already standard/);
	assert.equal((await command.handler("preset use redteam", ui.ctx)).changed, true);
	assert.equal(ui.reloads.length, 3);
	assert.equal((await command.handler("preset reset", ui.ctx)).previous, "redteam");
	assert.equal(mock.active().includes("redteam_delegate"), false);
	assert.equal(ui.reloads.length, 4);
});

test("synthetic toy engagement runs through the activated mode tools with fake child output, verifiable evidence and a scored report", async (t) => {
	const fixtureState = fixture(t, "toy-e2e");
	const fofaCanary = "SYNTHETIC_FOFA_SECRET_CANARY_TICKET_24";
	const vpsCanary = "SYNTHETIC_VPS_SECRET_CANARY_TICKET_24";
	const starts = [];
	let networkCalls = 0;
	const childId = "synthetic-toy-child-24";
	const childReport = "合成子会话报告（未联网）：玩具工单 #24 只核对本地静态事实，没有执行扫描、连接或命令。";
	const driver = {
		async start(request) {
			starts.push(request);
			return {
				id: childId,
				sessionFile: join(fixtureState.home, "redteam", "sessions", childId + ".jsonl"),
				done: Promise.resolve({ ok: true, child_id: childId, role: request.role, output: childReport }),
			};
		},
	};
	const mock = mockPi();
	const extension = createPurgeExtension({
		agentDir: fixtureState.home,
		env: {
			...fixtureState.env,
			FOFA_KEY: fofaCanary,
			REDTEAM_VPS_HOST: "vps.synthetic.invalid",
			REDTEAM_VPS_KEY: vpsCanary,
		},
		now: NOW,
		redteam: {
			driver,
			fetchImpl: async () => {
				networkCalls += 1;
				throw new Error("synthetic toy flow must not fetch");
			},
			connectImpl: async () => {
				networkCalls += 1;
				throw new Error("synthetic toy flow must not connect");
			},
		},
	});
	extension(mock.pi);
	const command = mock.commands.get("purge");
	const ui = commandContext("session-toy-root", fixtureState.cwd);
	const selected = await command.handler("preset use redteam", ui.ctx);
	assert.equal(selected.ok, true, ui.text());
	assert.equal(mock.active().includes("redteam_delegate"), true);

	async function invoke(name, args = {}, options = {}) {
		const tool = mock.tools.get(name);
		assert.ok(tool, `missing activated tool ${name}`);
		const result = await tool.execute("synthetic-toy-" + name, args, undefined, undefined, ui.ctx);
		if (options.expectOk === false) assert.equal(result.isError, true, result.content[0].text);
		else {
			assert.equal(result.isError, undefined, result.content[0].text);
			assert.equal(result.details.ok, true, result.content[0].text);
		}
		return result;
	}

	const preflightResult = await invoke("redteam_preflight", {}, { expectOk: false });
	const preflight = preflightResult.details;
	assert.equal(preflight.ok, false, "missing local offensive tooling must not be reported as a healthy preflight");
	assert.equal(preflight.all_checked.registry_total, 23);
	assert.equal(preflight.all_checked.checked, 23);
	assert.equal(preflight.summary.total, 23);
	assert.equal(preflight.unknown.length, 0);
	assert.equal(preflight.available.length + preflight.broken.length, 23);
	assert.equal(preflight.skills_root, join(fixtureState.home, "redteam", "skills"));
	assert.equal(preflight.onboarding.configured.fofa_key, "configured");
	assert.equal(preflight.onboarding.configured.vps_host, "configured");
	assert.equal(preflight.onboarding.configured.vps_key, "configured");
	assert.match(preflightResult.content[0].text, /"registry_total": 23/);
	assert.equal(JSON.stringify(preflight).includes(fofaCanary), false);
	assert.equal(JSON.stringify(preflight).includes(vpsCanary), false);
	assert.equal(preflightResult.content[0].text.includes(fofaCanary), false);
	assert.equal(preflightResult.content[0].text.includes(vpsCanary), false);
	assert.equal(networkCalls, 0);

	const opened = await invoke("redteam_engagement_open", {
		target: "Synthetic Toy Lab #24",
		scope: ["127.0.0.1/32"],
	});
	const engagementId = opened.details.engagement.id;
	assert.equal(opened.details.engagement.scope.includes("127.0.0.1/32"), true);
	assert.equal(opened.details.session.bound_engagement, engagementId);

	const task = "只核对合成工单 #24 的玩具靶标 127.0.0.1/32；不要联网、扫描或执行命令，仅输出静态合成事实。";
	const delegated = await invoke("redteam_delegate", { role: "recon", task });
	assert.equal(delegated.details.ok, true);
	assert.equal(delegated.details.role, "recon");
	assert.equal(delegated.details.child_id, childId);
	assert.equal(delegated.details.output, childReport);
	assert.equal(delegated.details.parent_session, "session-toy-root");
	assert.equal(starts.length, 1);
	assert.equal(starts[0].role, "recon");
	assert.equal(starts[0].task, task);
	assert.equal(starts[0].engagementId, engagementId);
	assert.equal(starts[0].rootSessionId, "session-toy-root");
	assert.equal(starts[0].parentSessionId, "session-toy-root");
	assert.equal(starts[0].prompt, "redteamRole: recon\n" + task);
	assert.equal(starts[0].rolePrompt, defaultRolePrompt("recon"));
	const children = await invoke("redteam_children", {});
	assert.equal(children.details.running.length, 0);
	assert.equal(children.details.slots.used, 0);
	assert.equal(children.details.slots.free, 3);
	assert.equal(children.details.history.length, 1);
	assert.equal(children.details.history[0].child_id, childId);
	assert.equal(children.details.history[0].status, "completed");
	assert.equal(children.details.history[0].output, childReport);

	const claimed = await invoke("redteam_evidence_record", {
		operation: "synthetic_toy_recon",
		parameters: { role: "recon", task },
		result: { report: childReport },
		confidence: "claimed",
		authority: "subagent-report",
		source_agent: "recon",
		limitations: ["synthetic in-memory child driver; no network or runtime probing"],
		raw_ref: "synthetic://redteam-toy/" + childId,
	});
	assert.equal(claimed.details.duplicate, false);
	assert.match(claimed.details.ev_id, /^ev_[a-f0-9]+$/);
	const verified = await invoke("redteam_evidence_verify", {
		operation: "synthetic_toy_recon",
		parameters: { role: "recon", task },
		result: { report: childReport },
		confidence: "claimed",
		authority: "subagent-report",
		limitations: ["synthetic in-memory child driver; no network or runtime probing"],
		supporting_ev_ids: [],
	});
	assert.equal(verified.details.matched, true);
	assert.equal(verified.details.ev_id, claimed.details.ev_id);
	const observed = await invoke("redteam_evidence_upgrade", {
		claimed_ev_id: claimed.details.ev_id,
		verified_result: { toy_fixture_fact: "static synthetic record only" },
		verified_by: "synthetic-operator",
	});
	assert.equal(observed.details.ok, true);
	assert.notEqual(observed.details.ev_id, claimed.details.ev_id);
	const evidenceList = await invoke("redteam_evidence_list", { limit: 10 });
	assert.equal(evidenceList.details.items.some((item) => item.ev_id === claimed.details.ev_id && item.confidence === "claimed"), true);
	assert.equal(evidenceList.details.items.some((item) => item.ev_id === observed.details.ev_id && item.confidence === "observed" && item.supporting_ev_ids.includes(claimed.details.ev_id)), true);

	const added = await invoke("redteam_asset_add", {
		ip: "127.0.0.1",
		state: "live",
		primary_name: "toy-24.synthetic.invalid",
		provenance: "passive",
		tool: "synthetic-fixture-only",
		ports: [{ port: 8080, proto: "tcp", service: "http", product: "synthetic-toy", version: "0.0", provenance: "passive" }],
	});
	const assetId = added.details.asset.id;
	assert.equal(added.details.asset.ip, "127.0.0.1");
	assert.equal(Array.isArray(added.details.asset.ports), true);

	const vulnerabilityTitle = "Synthetic Toy Fixture Observation #24";
	const vulnerabilityEvidence = "Synthetic fixture text only; no service or endpoint was contacted.";
	const vulnerability = await invoke("redteam_vuln_add", {
		asset_id: assetId,
		title: vulnerabilityTitle,
		severity: "high",
		status: "exploited",
		target: "127.0.0.1:8080",
		source: "synthetic-fixture-only",
		confidence: 0.5,
		evidence: vulnerabilityEvidence,
		found_by_agent: "assess",
		gained: "synthetic read-only fixture label",
	});
	const vulnId = vulnerability.details.id;
	const request = "GET /synthetic-toy-24 HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n";
	const response = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\ninert synthetic fixture response";
	const replay = await invoke("redteam_http_evidence_add", {
		vuln_id: vulnId,
		asset_id: assetId,
		label: "Synthetic inert replay fixture #24",
		method: "GET",
		url: "http://127.0.0.1:8080/synthetic-toy-24",
		status: 200,
		request,
		response,
		captured_by: "assess",
	});
	assert.equal(replay.details.ok, true);
	const scoreEvidence = "synthetic ticket-24 read-only fixture evidence";
	const hit = await invoke("redteam_score_hit", {
		code: "server-host",
		target: "127.0.0.1:8080",
		asset_id: assetId,
		port: 8080,
		vuln_id: vulnId,
		evidence: scoreEvidence,
	});
	assert.equal(hit.details.counted, true);
	assert.equal(hit.details.points, 50);

	const stats = await invoke("redteam_asset_stats", {});
	assert.equal(stats.details.stats.assets, 1);
	assert.equal(stats.details.stats.openPorts, 1);
	const scoreSummary = await invoke("redteam_score_report", { markdown: false });
	assert.equal(scoreSummary.details.summary.count, 1);
	assert.equal(scoreSummary.details.summary.points, 50);
	assert.equal(scoreSummary.details.items[0].point, "服务器主机权限（含 webshell 权限）");
	assert.equal(scoreSummary.details.items[0].gained, "synthetic read-only fixture label");
	assert.equal(scoreSummary.details.items[0].requests, 1);
	const scoreReport = await invoke("redteam_score_report", {});
	assert.equal(scoreReport.details.summary.withRequests, 1);
	assert.match(scoreReport.details.markdown, new RegExp(vulnerabilityTitle));
	assert.ok(scoreReport.details.markdown.includes("GET /synthetic-toy-24 HTTP/1.1"));
	assert.ok(scoreReport.details.markdown.includes("Host: 127.0.0.1:8080"));
	assert.ok(scoreReport.details.markdown.includes(scoreEvidence));
	assert.equal(networkCalls, 0);
	assert.equal(starts.length, 1);
	assert.equal(existsSync(join(fixtureState.home, "redteam", "engagements", engagementId, "assets.db")), true);
});

test("/purge TUI preset menu exposes redteam and selecting it activates the same scoped surface", async (t) => {
	const fixtureState = fixture(t, "purge-tui");
	const mock = mockPi();
	createPurgeExtension({ agentDir: fixtureState.home, env: fixtureState.env, now: NOW })(mock.pi);
	const command = mock.commands.get("purge");
	const decisions = [
		"Choose a preset",
		"Back",
	];
	let chooseChecked = false;
	let staleAfterReload = false;
	let staleSelectCalls = 0;
	const ui = commandContext("session-tui", fixtureState.cwd, {
		reload: true,
		select(title, choices) {
			if (staleAfterReload) staleSelectCalls += 1;
			if (title === "Purge preset") return decisions.shift();
			if (title === "Choose a purge preset") {
				const redteam = choices.find((choice) => choice.startsWith("redteam "));
				assert.ok(redteam);
				assert.match(redteam, /64 catalog tools \+ 2 pi helpers \+ 23 bundled skills/);
				chooseChecked = true;
				return redteam;
			}
			return undefined;
		},
	});
	const firstReload = ui.ctx.reload;
	ui.ctx.reload = async () => {
		await firstReload();
		staleAfterReload = true;
	};
	const result = await command.handler("preset menu", ui.ctx);
	assert.equal(result.ok, true);
	assert.equal(result.changed, true);
	assert.equal(result.mode.selected, "redteam");
	assert.equal(result.reloaded, true);
	assert.equal(ui.reloads.length, 1);
	assert.equal(staleSelectCalls, 0, "the menu must not reuse its invalidated ui context after reload");
	assert.deepEqual(decisions, ["Back"], "reload must return the menu before another selection prompt");
	assert.equal(chooseChecked, true);
	assert.match(ui.text(), /set to redteam/);
	assert.equal(mock.active().includes("redteam_score_report"), true);
	assert.equal(mock.active().includes("redteam_report"), true);
	const status = await command.handler("preset status", ui.ctx);
	assert.equal(status.ok, true);
	assert.equal(status.mode.selected, "redteam");
	assert.match(ui.text(), /redteam tools: active/);
	delete ui.ctx.reload;
	staleAfterReload = false;
	const resetUi = commandContext("session-tui", fixtureState.cwd, {
		reload: true,
		select(title) {
			if (staleAfterReload) staleSelectCalls += 1;
			return title === "Purge preset" ? "Reset to standard" : undefined;
		},
	});
	const resetReload = resetUi.ctx.reload;
	resetUi.ctx.reload = async () => {
		await resetReload();
		staleAfterReload = true;
	};
	const reset = await command.handler("preset menu", resetUi.ctx);
	assert.equal(reset.ok, true);
	assert.equal(reset.previous, "redteam");
	assert.equal(reset.mode.selected, "standard");
	assert.equal(reset.reloaded, true);
	assert.equal(resetUi.reloads.length, 1);
	assert.equal(staleSelectCalls, 0);
	assert.match(resetUi.last().message, /reset to standard/);
	assert.equal(mock.active().includes("redteam_delegate"), false);
});

test("repeating explicit redteam repairs drifted bundled files, reports the repair and requests reload", async (t) => {
	const fixtureState = fixture(t, "purge-skill-repair");
	const mock = mockPi();
	createPurgeExtension({ agentDir: fixtureState.home, env: fixtureState.env, now: NOW })(mock.pi);
	const command = mock.commands.get("purge");
	const first = commandContext("session-repair", fixtureState.cwd, { reload: true });
	const selected = await command.handler("preset use redteam", first.ctx);
	assert.equal(selected.changed, true);
	assert.deepEqual(selected.skillsRepaired.length, 23);
	const skillFile = join(fixtureState.home, "redteam", "skills", "active-scan.md");
	const noticeFile = join(fixtureState.home, "redteam", "NOTICE.md");
	const expectedSkill = readFileSync(skillFile);
	const expectedNotice = readFileSync(noticeFile);
	chmodSync(skillFile, 0o644);
	writeFileSync(skillFile, "drifted synthetic skill\n");
	writeFileSync(noticeFile, "drifted synthetic attribution\n");
	const again = commandContext("session-repair", fixtureState.cwd, { reload: true });
	const repaired = await command.handler("preset use redteam", again.ctx);
	assert.equal(repaired.ok, true);
	assert.equal(repaired.changed, false);
	assert.deepEqual(repaired.skillsRepaired, ["active-scan"]);
	assert.deepEqual(repaired.attributionRepaired, ["NOTICE.md"]);
	assert.equal(repaired.reloaded, true);
	assert.equal(again.reloads.length, 1);
	assert.match(again.last().message, /already redteam/);
	assert.match(again.last().message, /restored 2 drifted bundled files \(1 skill, 1 attribution\)/);
	assert.equal(again.last().message.includes("no files changed"), false);
	assert.deepEqual(readFileSync(skillFile), expectedSkill);
	assert.deepEqual(readFileSync(noticeFile), expectedNotice);
	assert.equal(statSync(skillFile).mode & 0o777, 0o600);
	const third = commandContext("session-repair", fixtureState.cwd, { reload: true });
	const clean = await command.handler("preset use redteam", third.ctx);
	assert.equal(clean.changed, false);
	assert.deepEqual(clean.skillsRepaired, []);
	assert.deepEqual(clean.attributionRepaired, []);
	assert.equal(clean.reloaded, false);
	assert.equal(third.reloads.length, 0);
	assert.match(third.last().message, /no files changed/);
});
