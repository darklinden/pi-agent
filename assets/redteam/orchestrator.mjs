import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { assertNoLinkedDescendants } from "./path-boundary.mjs";
import { runRedteamPreflight } from "./preflight.mjs";
import { ROLE_TITLES } from "./store-core.mjs";
import { defaultRolePrompt, isExecutionRole, ROLE_PROMPT_ROLES } from "./roles.mjs";
import { createRpcChildDriver } from "./rpc-child-driver.mjs";
import { probeRedteamSessions } from "./session-probe.mjs";
import { movePathToTrashSync } from "./trash.mjs";
import { RedteamCoordination } from "./coordination.mjs";

const MAX_ROLE_PROMPT_BYTES = 1024 * 1024;
const HISTORY_LIMIT = 100;

function publicError(message, code) {
	const error = new Error(message);
	if (code) error.code = code;
	return error;
}

function abortError(message = "redteam child aborted") {
	const error = new Error(message);
	error.name = "AbortError";
	error.code = "REDTEAM_CHILD_ABORTED";
	return error;
}

function seedKey(seed) {
	const hex = createHash("sha256").update(String(seed)).digest("hex");
	return "rs_" + hex.slice(0, 24);
}

function nowIso() {
	return new Date().toISOString();
}

function normalizeValue(value) {
	if (value === undefined || value === null || value === "") return undefined;
	return String(value);
}

function normalizeSession(exec) {
	if (!exec || typeof exec !== "object") return null;
	const manager = exec.sessionManager;
	const raw = exec.agent?.session ?? exec.session ?? exec;
	let id = normalizeValue(raw?.id ?? raw?.sessionId ?? manager?.getSessionId?.() ?? exec.sessionId);
	if (!id) return null;
	let header = raw?.header;
	if (!header && typeof raw?.getHeader === "function") header = raw.getHeader();
	let parentSession = normalizeValue(header?.parentSession ?? raw?.parentSession);
	let sessionFile = normalizeValue(raw?.sessionFile ?? raw?.file ?? manager?.getSessionFile?.());
	let cwd = normalizeValue(raw?.cwd ?? header?.cwd ?? exec.cwd);
	let model = normalizeValue(exec.modelRef);
	if (!model && exec.model && typeof exec.model === "object") {
		const provider = normalizeValue(exec.model.provider);
		const modelId = normalizeValue(exec.model.id ?? exec.model.model);
		if (provider && modelId) model = provider + "/" + modelId;
	}
	return { id, parentSession, sessionFile, cwd, model };
}

function normalizeResult(result) {
	if (typeof result === "string") return { output: result, raw: result };
	if (!result || typeof result !== "object") return { output: result === undefined || result === null ? "" : String(result), raw: result };
	let output;
	if (typeof result.output === "string") output = result.output;
	else if (typeof result.text === "string") output = result.text;
	else if (typeof result.content === "string") output = result.content;
	else if (Array.isArray(result.content)) {
		output = result.content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
	} else output = JSON.stringify(result, null, 2);
	return { output, raw: result };
}

export class RedteamOrchestrator {
	constructor(options = {}) {
		const { store, driver = null, env = process.env, agentDir = store?.agentDir, fetchImpl, connectImpl, skillRoot, skills, maxAgents } = options;
		if (!store || typeof store.listEngagements !== "function" || typeof store.stats !== "function") throw new TypeError("RedteamOrchestrator requires a RedteamStore");
		this.store = store;
		this.env = env;
		this.agentDir = agentDir || store.agentDir;
		this.driver = driver;
		this.fetchImpl = fetchImpl;
		this.connectImpl = connectImpl;
		this.skillRoot = skillRoot;
		this.skills = skills;
		this.maxAgentsOverride = maxAgents;
		this.bindings = new Map();
		this.sessionParents = new Map();
		this.sessionFiles = new Map();
		this.reservations = new Map();
		this.activeChildren = new Map();
		this.childHistory = [];
		this.sequence = 0;
		this.coordination = new RedteamCoordination(store);
		this.seedFromEnvironment(env);
	}

	seedFromEnvironment(env) {
		if (!env || typeof env !== "object") return;
		const childId = normalizeValue(env.REDTEAM_CHILD_ID);
		const rootId = normalizeValue(env.REDTEAM_ROOT_SESSION);
		const engagement = normalizeValue(env.REDTEAM_ENGAGEMENT_ID);
		if (!childId || !rootId || !engagement) return;
		const exists = this.store.listEngagements({ includeStats: false }).some((item) => item.id === engagement);
		if (!exists) return;
		const parentId = normalizeValue(env.REDTEAM_PARENT_SESSION) || rootId;
		this.sessionParents.set(childId, parentId);
		const now = nowIso();
		this.coordination.setParent(childId, parentId, now);
		for (const key of new Set([rootId, childId, parentId])) {
			this.coordination.seedBinding(key, engagement, now);
			this.bindings.set(key, engagement);
		}
	}

	getDriver() {
		if (this.driver) return this.driver;
		if (!this.agentDir) throw publicError("缺少 pi home，无法启动子会话", "REDTEAM_AGENT_DIR_MISSING");
		this.driver = createRpcChildDriver({ agentDir: this.agentDir, env: this.env });
		return this.driver;
	}

	sessionOf(exec) {
		return normalizeSession(exec);
	}

	requireSession(exec) {
		const session = this.sessionOf(exec);
		if (!session) throw publicError("当前调用缺少 pi 会话上下文（session id 不可用）", "REDTEAM_SESSION_REQUIRED");
		if (session.sessionFile) this.sessionFiles.set(session.sessionFile, session.id);
		return session;
	}

	resolveLineage(session) {
		const chain = [];
		const seen = new Set();
		let current = session?.id;
		let cursorSession = session;
		while (current && !seen.has(current) && chain.length < 64) {
			chain.push(current);
			seen.add(current);
			let parent = this.sessionParents.get(current) ?? this.coordination.getParent(current);
			if (!parent && cursorSession) {
				const parentRef = cursorSession.parentSession;
				if (parentRef) {
					parent = this.sessionFiles.get(parentRef) ?? this.sessionParents.get(parentRef) ?? parentRef;
					this.sessionParents.set(current, String(parent));
					this.coordination.setParent(current, String(parent), nowIso());
				}
			}
			if (!parent) break;
			current = String(parent);
			cursorSession = null;
		}
		const sessionId = session?.id ? String(session.id) : undefined;
		const rootId = chain.length > 0 ? chain[chain.length - 1] : sessionId;
		return { rootId, sessionId, chain: chain.length > 0 ? chain : sessionId ? [sessionId] : [] };
	}

	bindingKeys(session) {
		const { rootId, sessionId, chain } = this.resolveLineage(session);
		return { rootId, sessionId, chain, keys: [...new Set([rootId, sessionId, ...chain].filter(Boolean))] };
	}

	bindSession(session, engagementId) {
		const { rootId, keys } = this.bindingKeys(session);
		if (keys.length === 0) throw publicError("当前调用缺少 pi 会话上下文（session id 不可用）", "REDTEAM_SESSION_REQUIRED");
		this.assertRootSession(session, rootId, "建立或更换靶标绑定");
		const result = this.coordination.bindRootUnlessChildren(rootId, engagementId, nowIso());
		if (!result.bound) {
			throw publicError("该根会话仍有子会话运行，不能更换靶标绑定；等待子会话结束或取消后再切换。", "REDTEAM_CHILDREN_ACTIVE");
		}
		this.bindings.set(rootId, engagementId);
	}

	assertRootSession(session, rootId, action) {
		if (session?.parentSession || (rootId !== undefined && rootId !== session?.id)) {
			throw publicError("仅根会话可以" + action + "；执行子会话只继承根绑定，不能改写根会话或兄弟会话的靶标。", "REDTEAM_LEAF_ONLY");
		}
	}

	lookupBound(session) {
		if (!session) return undefined;
		const { keys, rootId } = this.bindingKeys(session);
		for (const key of keys) {
			const value = this.coordination.getBinding(key);
			if (typeof value === "string" && value !== "") return value;
		}
		return undefined;
	}

	resolveBoundEngagement(exec, options = {}) {
		const session = this.sessionOf(exec);
		if (!session) return undefined;
		const { keys, rootId } = this.bindingKeys(session);
		const bound = this.lookupBound(session);
		if (bound !== undefined) return bound;
		if (options.fallback === false) return undefined;
		let active;
		if (typeof this.store.activeEngagementId === "function") active = this.store.activeEngagementId();
		if (active === undefined || active === null || active === "") {
			const list = this.store.listEngagements({ includeStats: false });
			if (list.length === 1) active = list[0].id;
		}
		if (active === undefined || active === null || active === "") return undefined;
		const claimed = this.coordination.claimActiveBinding(rootId, keys, active, nowIso());
		if (claimed.status === "conflict") {
			throw publicError("本会话尚未绑定靶标，而全局当前靶标 " + active + " 已被另一个会话占用；请显式调用 redteam_engagement_open 或 redteam_session_bind，避免把不同会话的结果串写到同一靶标库。", "REDTEAM_TARGET_CONFLICT");
		}
		if (rootId) this.bindings.set(rootId, claimed.engagement);
		return claimed.engagement;
	}

	bindingView(exec) {
		const session = this.sessionOf(exec);
		if (!session) return { session_id: null, parent_session: null, root_session: null, session_chain: [], is_subagent: false, bound_engagement: null };
		const { rootId, chain } = this.resolveLineage(session);
		return {
			session_id: session.id,
			parent_session: session.parentSession ?? null,
			root_session: rootId ?? null,
			session_chain: chain,
			is_subagent: Boolean(session.parentSession) || this.sessionParents.has(session.id),
			bound_engagement: rootId ? this.coordination.getBinding(rootId) ?? null : null,
		};
	}

	openEngagement(args, exec) {
		const target = typeof args?.target === "string" ? args.target.trim() : "";
		if (target === "") throw new Error("target 不能为空");
		if (args.scope !== undefined && (!Array.isArray(args.scope) || args.scope.some((item) => typeof item !== "string"))) throw new Error("scope 必须是字符串数组");
		const session = this.requireSession(exec);
		const lineage = this.resolveLineage(session);
		this.assertRootSession(session, lineage.rootId, "打开或切换靶标");
		if (this.coordination.hasLiveChildrenForRoot(lineage.rootId)) {
			throw publicError("该根会话仍有子会话运行，不能打开并切换到新靶标；等待子会话结束或取消后再切换。", "REDTEAM_CHILDREN_ACTIVE");
		}
		const opened = this.store.openEngagement(target, args.scope, { bindCurrent: false });
		this.bindSession(session, opened.id);
		return {
			ok: true,
			engagement: { id: opened.id, name: opened.name, scope: opened.scope },
			stats: this.store.stats(opened.id),
			session: this.bindingView(exec),
			note: "当前会话已绑定到「" + opened.name + "」，不会改动其它会话的绑定；子会话会继承这个靶标。",
		};
	}

	bindEngagement(args, exec) {
		const session = this.requireSession(exec);
		const lineage = this.resolveLineage(session);
		this.assertRootSession(session, lineage.rootId, "绑定或更换靶标");
		const list = this.store.listEngagements();
		const wanted = typeof args?.engagement === "string" ? args.engagement.trim() : "";
		if (wanted === "") {
			return {
				ok: false,
				candidates: list.map((item) => ({ id: item.id, name: item.name, created_at: item.created_at, stats: item.stats })),
				note: "当前还没有绑定靶标。把 engagement 填为候选的 id 或单位名称即可绑定到当前会话。",
			};
		}
		let hit = list.find((item) => item.id === wanted) || list.find((item) => String(item.name) === wanted) || list.find((item) => String(item.name).includes(wanted));
		if (!hit) return { ok: false, error: "未找到靶标：" + wanted, candidates: list.map((item) => item.id) };
		this.bindSession(session, hit.id);
		return {
			ok: true,
			engagement: { id: hit.id, name: hit.name },
			session: this.bindingView(exec),
			note: "当前会话已绑定到「" + hit.name + "」，后续写入只作用于这个靶标。",
		};
	}

	sessionInfo(exec) {
		const view = this.bindingView(exec);
		return {
			ok: true,
			session: view,
			stats: view.bound_engagement ? this.store.stats(view.bound_engagement) : null,
			bindings_now: this.coordination.listBindings(),
			note: "根会话绑定持久保存在本机 home 的共享编排账本中，显式 open 或 bind 会更新它；派生子会话沿用根会话的靶标绑定，不能自行改写。",
		};
	}

	roleDirectory(engagementId, create = false) {
		const exists = this.store.listEngagements({ includeStats: false }).some((item) => item.id === engagementId);
		if (!exists) throw new Error("engagement not found: " + String(engagementId));
		const directory = join(this.store.dirOf(engagementId), "agents");
		if (create) {
			mkdirSync(assertNoLinkedDescendants(this.store.root, directory), { recursive: true, mode: 0o700 });
		}
		const checked = assertNoLinkedDescendants(this.store.root, directory);
		let stat = null;
		try {
			stat = lstatSync(checked);
		} catch (error) {
			if (error?.code !== "ENOENT" || create) throw error;
			return { directory: checked, exists: false };
		}
		if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("redteam role prompt directory must be a real directory: " + checked);
		return { directory: checked, exists: true };
	}

	roleFile(engagementId, role, create = false) {
		if (typeof role !== "string" || !Object.hasOwn(ROLE_TITLES, role)) throw new Error("unknown role: " + String(role));
		const folder = this.roleDirectory(engagementId, create);
		return { directory: folder.directory, path: assertNoLinkedDescendants(this.store.root, join(folder.directory, role + ".md")), exists: folder.exists };
	}

	readRoleFile(engagementId, role) {
		const info = this.roleFile(engagementId, role, false);
		if (!info.exists) return null;
		let stat;
		try {
			stat = lstatSync(info.path);
		} catch (error) {
			if (error?.code === "ENOENT") return null;
			throw error;
		}
		if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size > MAX_ROLE_PROMPT_BYTES) throw new Error("redteam role prompt must be a private regular file: " + info.path);
		return { content: readFileSync(info.path, "utf8"), updated_at: stat.mtime.toISOString(), path: info.path };
	}

	writeRoleFile(engagementId, role, content) {
		const info = this.roleFile(engagementId, role, true);
		const existing = lstatSync(info.path, { throwIfNoEntry: false });
		if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) throw new Error("redteam role prompt must be a private regular file: " + info.path);
		const discard = (tmp) => movePathToTrashSync(tmp, {
			...(typeof this.store.trash === "function" ? { trash: this.store.trash } : {}),
			...(typeof this.store.trashExecutable === "string" ? { trashExecutable: this.store.trashExecutable } : {}),
		});
		atomicWriteFileSync(info.path, content, discard);
		return this.readRoleFile(engagementId, role);
	}

	readRolePrompt(engagementId, role) {
		if (typeof role !== "string" || !Object.hasOwn(ROLE_TITLES, role)) throw new Error("unknown role: " + String(role));
		const stored = this.readRoleFile(engagementId, role);
		return {
			role,
			title: ROLE_TITLES[role],
			planner: role === "plan",
			dispatcher: role === "plan",
			content: stored ? stored.content : defaultRolePrompt(role),
			updated_at: stored ? stored.updated_at : null,
			is_default: !stored || stored.content === defaultRolePrompt(role),
		};
	}

	listRolePrompts(engagementId) {
		return ROLE_PROMPT_ROLES.map((role) => this.readRolePrompt(engagementId, role));
	}

	saveRolePrompt(engagementId, role, content) {
		if (typeof role !== "string" || !Object.hasOwn(ROLE_TITLES, role)) throw new Error("unknown role: " + String(role));
		if (typeof content !== "string" || content.trim() === "") throw new Error("角色提示词不能为空");
		if (Buffer.byteLength(content, "utf8") > MAX_ROLE_PROMPT_BYTES) throw new Error("角色提示词超过 1 MiB 上限");
		return this.readRolePromptObject(this.writeRoleFile(engagementId, role, content));
	}

	readRolePromptObject(stored) {
		const role = basename(stored.path).replace(/\.md$/, "");
		return {
			role,
			title: ROLE_TITLES[role],
			planner: role === "plan",
			dispatcher: role === "plan",
			content: stored.content,
			updated_at: stored.updated_at,
			is_default: stored.content === defaultRolePrompt(role),
		};
	}

	resetRolePrompts(engagementId, role = undefined) {
		if (role !== undefined && (typeof role !== "string" || !Object.hasOwn(ROLE_TITLES, role))) throw new Error("unknown role: " + String(role));
		const targets = role === undefined ? [...ROLE_PROMPT_ROLES] : [role];
		for (const target of targets) this.writeRoleFile(engagementId, target, defaultRolePrompt(target));
		return { reset: targets };
	}

	rolePromptForChild(engagementId, role) {
		if (!isExecutionRole(role)) throw new Error("unknown execution role: " + String(role));
		return this.readRolePrompt(engagementId, role).content;
	}

	maxAgents() {
		if (Number.isFinite(this.maxAgentsOverride)) return Math.min(Math.max(Math.trunc(this.maxAgentsOverride), 1), 10);
		const raw = this.env?.REDTEAM_MAX_AGENTS;
		if (raw === undefined || raw === null || String(raw).trim() === "") return 3;
		const parsed = Number(raw);
		if (!Number.isFinite(parsed)) return 3;
		return Math.min(Math.max(Math.trunc(parsed), 1), 10);
	}

	slotState(engagementId) {
		const snapshot = this.coordination.snapshot(engagementId);
		const running = snapshot.active;
		const max = this.maxAgents();
		const used = running.length + snapshot.reservations.length;
		return {
			ok: true,
			engagement: engagementId,
			max,
			used,
			free: Math.max(max - used, 0),
			running_from_registry: running.length,
			running_labels: running.map((record) => record.label),
			reservations: snapshot.reservations.map((item) => ({ key: item.key, label: item.label, at: item.at })),
			registry_available: true,
		};
	}

	slotAction(args, exec) {
		const action = args?.action;
		if (!["status", "acquire", "release"].includes(action)) throw new Error("action 必须是 status、acquire 或 release");
		const engagementId = this.resolveBoundEngagement(exec);
		if (!engagementId) throw new Error("尚未绑定靶标：请先 open 或 bind 后再使用并发槽位");
		const base = this.slotState(engagementId);
		if (action === "status") {
			return {
				...base,
				hint: base.free === 0 ? "名额已满：等待已有子会话结束或释放预留后再派活，不要重试硬塞。" : "还有 " + base.free + " 个名额；默认串行，确实互不依赖才并发。",
			};
		}
		if (action === "acquire") {
			const label = typeof args.label === "string" && args.label.trim() !== "" ? args.label.trim().slice(0, 160) : "slot";
			const item = this.coordination.acquireReservation(engagementId, label, base.max, process.pid);
			if (!item) return { ...this.slotState(engagementId), ok: false, error: "并发已满（最多 " + base.max + " 个）：现在不能派新子会话，等待完成或先释放预留。" };
			const next = this.slotState(engagementId);
			return { ...next, slot: item.key, hint: "已占位 " + item.key + "。派活后若子会话启动失败请手动 release；子会话完成、取消或报错时会自动释放。" };
		}
		const wanted = typeof args.key === "string" && args.key.trim() !== "" ? args.key.trim() : undefined;
		const result = this.coordination.releaseReservation(engagementId, wanted);
		const next = this.slotState(engagementId);
		return { ...next, released: result.released_key !== null, released_key: result.released_key };
	}

	reserveChildSlot(engagementId, label, requestedKey, details) {
		const record = {
			internalId: randomUUID(),
			label,
			engagementId,
			role: details.role,
			title: details.title,
			parentSessionId: details.parentSessionId,
			rootSessionId: details.rootSessionId,
			started_at: nowIso(),
			startedMs: Date.now(),
			status: "starting",
		};
		let reserved;
		try {
			reserved = this.coordination.reserveChild(record, requestedKey, this.maxAgents(), process.pid);
		} catch (error) {
			if (error.code === "REDTEAM_BINDING_CHANGED") throw publicError(error.message + "；请重新读取当前靶标后再委派。", error.code);
			throw error;
		}
		if (!reserved) return null;
		this.activeChildren.set(record.internalId, record);
		return record;
	}

	recordHistory(record) {
		this.childHistory.push(record);
		if (this.childHistory.length > HISTORY_LIMIT) this.childHistory.splice(0, this.childHistory.length - HISTORY_LIMIT);
	}

	async delegate(args, context = {}) {
		const exec = context.exec || {};
		const signal = context.signal;
		const session = this.requireSession(exec);
		const lineage = this.resolveLineage(session);
		if (session.parentSession || this.sessionParents.has(session.id) || lineage.rootId !== session.id) {
			throw publicError("执行角色是叶子节点，禁止继续委派或创建子会话。请直接完成指挥官交给你的任务并回报。", "REDTEAM_LEAF_ONLY");
		}
		const role = typeof args?.role === "string" ? args.role.trim() : "";
		if (!isExecutionRole(role)) throw new Error("role 必须是 recon、assess、vuln-scan、exploit 或 internal");
		const task = typeof args?.task === "string" ? args.task.trim() : "";
		if (task === "") throw new Error("task 不能为空：委派任务必须自包含目标、已知信息与期望产出");
		const engagementId = this.resolveBoundEngagement(exec);
		if (!engagementId) throw new Error("尚未绑定靶标：请先 redteam_engagement_open 或 redteam_session_bind");
		const rolePrompt = this.rolePromptForChild(engagementId, role);
		const label = role + ":" + task.slice(0, 48).replace(/\s+/g, " ");
		const requestedSlot = typeof args?.slot === "string" && args.slot.trim() !== "" ? args.slot.trim() : undefined;
		const record = this.reserveChildSlot(engagementId, label, requestedSlot, {
			role,
			title: ROLE_TITLES[role],
			parentSessionId: session.id,
			rootSessionId: lineage.rootId,
		});
		if (!record) return { ...this.slotState(engagementId), ok: false, error: "并发已满（最多 " + this.maxAgents() + " 个）：本次没有派发子会话。等待已有子会话完成，不要重试硬塞。" };
		const controller = new AbortController();
		const forwardAbort = () => controller.abort(signal?.reason);
		if (signal) {
			if (signal.aborted) controller.abort(signal.reason);
			else signal.addEventListener?.("abort", forwardAbort, { once: true });
		}
		let handle = null;
		let childSettled = null;
		try {
			if (controller.signal.aborted) throw abortError();
			const request = {
				role,
				roleTitle: ROLE_TITLES[role],
				task,
				prompt: "redteamRole: " + role + "\n" + task,
				rolePrompt,
				engagementId,
				rootSessionId: lineage.rootId,
				parentSessionId: session.id,
				parentSessionPath: session.sessionFile ?? null,
				parentSession: session.id,
				rootSession: lineage.rootId,
				agentDir: this.agentDir,
				cwd: context.cwd || session.cwd || process.cwd(),
				model: session.model,
				slotKey: record.key,
				ledgerRecord: { internalId: record.internalId },
				signal: controller.signal,
			};
			handle = await this.getDriver().start(request);
			if (!handle || typeof handle.done?.then !== "function") throw new Error("child driver.start must return a handle with a done promise");
			const childId = String(handle.id ?? handle.sessionId ?? record.internalId);
			const childPid = Number.isSafeInteger(handle.pid) && handle.pid > 0 ? handle.pid : null;
			record.childId = childId;
			record.childPid = childPid;
			record.sessionFile = handle.sessionFile ?? null;
			record.status = "running";
			this.coordination.updateChild(record.internalId, { status: "running", childId, childPid, sessionFile: record.sessionFile });
			this.sessionParents.set(childId, session.id);
			this.coordination.setParent(childId, session.id, nowIso());
			if (handle.sessionFile) {
				this.sessionFiles.set(String(handle.sessionFile), childId);
			}
			const abortPromise = new Promise((_, rejectAbort) => {
				if (controller.signal.aborted) rejectAbort(abortError());
				else controller.signal.addEventListener("abort", () => rejectAbort(abortError()), { once: true });
			});
			childSettled = Promise.resolve(handle.done);
			childSettled.catch(() => {});
			const rawResult = await Promise.race([childSettled, abortPromise]);
			if (rawResult?.ok === false) throw new Error(String(rawResult.error || "child reported failure"));
			const normalized = normalizeResult(rawResult);
			record.status = "completed";
			record.output = normalized.output;
			return {
				ok: true,
				engagement: engagementId,
				role,
				title: ROLE_TITLES[role],
				child_id: String(rawResult?.child_id ?? record.childId),
				session_file: rawResult?.session_file ?? record.sessionFile ?? null,
				parent_session: session.id,
				root_session: lineage.rootId,
				slot: record.key,
				status: "completed",
				output: normalized.output,
				hint: "子会话已结束，槽位已自动释放。把报告中的事实与证据核对入库后再汇总。",
			};
		} catch (error) {
			const aborted = controller.signal.aborted || error?.name === "AbortError" || error?.code === "REDTEAM_CHILD_ABORTED";
			record.status = aborted ? "aborted" : "failed";
			record.error = String(error?.message || error);
			if (!controller.signal.aborted) controller.abort(error);
			try {
				await handle?.abort?.(error);
			} catch {
			}
			if (handle?.done) {
				handle.done.catch(() => {});
				await handle.done.catch(() => {});
			}
			if (aborted) throw abortError("子会话已中止，槽位已释放：" + (error?.message || "aborted"));
			throw error;
		} finally {
			signal?.removeEventListener?.("abort", forwardAbort);
			this.coordination.releaseChild(record.internalId);
			this.activeChildren.delete(record.internalId);
			record.finished_at = nowIso();
			record.duration_ms = Math.max(0, Date.now() - record.startedMs);
			delete record.internalId;
			delete record.startedMs;
			this.recordHistory(record);
		}
	}

	publicChild(record) {
		return {
			child_id: record.childId ?? null,
			parent_session: record.parentSessionId ?? null,
			root_session: record.rootSessionId ?? null,
			engagement: record.engagementId,
			role: record.role,
			title: record.title,
			status: record.status,
			label: record.label,
			slot: record.key,
			started_at: record.started_at,
			finished_at: record.finished_at ?? null,
			duration_ms: record.duration_ms ?? Math.max(0, Date.now() - record.startedMs),
			session_file: record.sessionFile ?? null,
			...(record.output !== undefined ? { output: record.output } : {}),
			...(record.error !== undefined ? { error: record.error } : {}),
		};
	}

	publicSharedChild(row) {
		return {
			child_id: row.child_id ?? null,
			parent_session: row.parent_session ?? null,
			root_session: row.root_session ?? null,
			engagement: row.engagement,
			role: row.role,
			title: row.title,
			status: row.status,
			label: row.label,
			slot: row.key,
			started_at: row.started_at,
			finished_at: null,
			duration_ms: Math.max(0, Date.now() - Number(row.started_ms)),
			session_file: row.session_file ?? null,
		};
	}

	childrenStatus(args = {}, exec = {}) {
		const engagementId = this.resolveBoundEngagement(exec);
		const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
		const wanted = typeof args.status === "string" ? args.status : "";
		const snapshot = engagementId ? this.coordination.snapshot(engagementId) : null;
		const running = snapshot ? snapshot.active.map((row) => this.publicSharedChild(row)) : [];
		let history = this.childHistory.map((record) => this.publicChild(record));
		if (engagementId) history = history.filter((record) => record.engagement === engagementId);
		if (wanted) history = history.filter((record) => record.status === wanted);
		history = history.slice(-limit).reverse();
		return {
			ok: true,
			engagement: engagementId ?? null,
			running,
			history,
			slots: engagementId ? this.slotState(engagementId) : null,
		};
	}

	preflight(args = {}) {
		return runRedteamPreflight({
			store: this.store,
			include: args.include,
			env: this.env,
			skillRoot: this.skillRoot,
			skills: this.skills,
			fetchImpl: this.fetchImpl,
		});
	}

	async probeSessions(engagementId, options = {}) {
		if (!this.store.listEngagements({ includeStats: false }).some((item) => item.id === engagementId)) throw new Error("engagement not found: " + String(engagementId));
		return probeRedteamSessions(this.store, engagementId, {
			timeoutMs: options.timeoutMs,
			fetchImpl: options.fetchImpl || this.fetchImpl,
			connectImpl: options.connectImpl || this.connectImpl,
		});
	}
}

export function createRedteamOrchestrator(options = {}) {
	return new RedteamOrchestrator(options);
}
