import { randomUUID } from "node:crypto";
import { DisplayProviderError } from "./display/errors.mjs";

export const VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS = 30000;
export const ORPHAN_GRACE_MS = 60000;

function fail(code, stage, message, fix, evidence = {}) {
	return { ok: false, code, stage, message, fix, evidence };
}

function capabilityEvidence(capability) {
	const source = capability && typeof capability === "object" ? capability : {};
	return {
		provider: source.provider ?? null,
		provider_implemented: source.provider_implemented === true,
		feature: source.feature ?? "off",
		feature_source: source.feature_source ?? null,
		enabled: source.enabled === true,
		preview: source.preview === true,
		hardware_gl: source.hardware_gl === true,
		ready: source.ready === true,
		missing: Array.isArray(source.missing) ? [...source.missing] : [],
		reason: source.reason ?? null,
		platform: source.platform ?? null,
	};
}

export function startVirtualGuiGate({ caller, kind, capability, existing } = {}) {
	if (kind !== undefined && kind !== "virtual-gui") {
		return fail("invalid_params", "session", "virtual-gui start only supports kind=virtual-gui", "call blender_session action=start kind=virtual-gui", { kind: String(kind) });
	}
	if (existing && existing.kind === "user-gui" && existing.status === "ready") {
		return fail("session_already_available", "session", "a ready user-gui session already exists for this caller", "reuse the existing user-gui session or stop it explicitly before starting virtual-gui", { sessionId: existing.id, kind: existing.kind });
	}
	const cap = capability || {};
	const evidence = { ...capabilityEvidence(cap), caller: caller?.agentId ?? null };
	if (!cap.enabled) {
		return fail(
			"feature_disabled",
			"config",
			`virtual-gui is not enabled on this host (feature=${String(cap.feature || "off")}, provider=${String(cap.provider ?? "none")})`,
			String(cap.fix || "set features.virtualGui=on in dsh-blender.config.json or PIA_BLENDER_VIRTUAL_GUI=on after installing the platform prerequisites"),
			evidence,
		);
	}
	if (!cap.ready) {
		const reason = String(cap.reason || "");
		const code = reason.startsWith("prerequisites") ? "prerequisites_missing" : "provider_unavailable";
		const missing = Array.isArray(cap.missing) && cap.missing.length ? ` (missing: ${cap.missing.join(", ")})` : "";
		return fail(
			code,
			"config",
			`virtual-gui is not ready: ${reason || "provider_unavailable"}${missing}`,
			String(cap.fix || "run /blender doctor to inspect the virtual-gui prerequisites"),
			evidence,
		);
	}
	return null;
}

export function providerFailure(error) {
	if (error instanceof DisplayProviderError || (error && typeof error.view === "function")) {
		const view = error.view();
		return fail(view.code || "display_provider_failed", view.stage || "session", view.root_cause || error.message || "display provider failed", view.fix || "", view.evidence || {});
	}
	return fail(
		"provider_start_failed",
		"spawn",
		String(error?.message || error || "display provider failed"),
		"run /blender doctor and inspect the provider output",
		{},
	);
}

export class VirtualGuiLifecycle {
	constructor(host, selectProvider) {
		this.host = host;
		this.selectProvider = selectProvider;
		this.pending = new Set();
		this.starts = new Set();
		this.disposals = new Set();
		this.closeWaiters = new Set();
		this.shutdownFailures = [];
		this.failedDisposals = new Map();
		this.closed = false;
	}

	permissionView() {
		return this.host.permissionView();
	}

	beginShutdown() {
		this.closed = true;
		for (const wake of [...this.closeWaiters]) wake();
		this.closeWaiters.clear();
	}

	closedFailure(instanceId = null, provider = null, display = null, cleanup = null) {
		return fail(
			"gateway_stopping",
			"session",
			"Gateway is stopping; virtual-gui start was cancelled before the session became ready",
			"wait for the next Gateway start and ask the human to allow virtual-gui again in that session",
			{
				instanceId,
				provider: provider?.kind ?? null,
				display: display?.display ?? null,
				cleanup,
			},
		);
	}

	start(caller, opts = {}) {
		if (this.closed) return Promise.resolve(this.closedFailure());
		let task;
		task = this.runStart(caller, opts).finally(() => {
			this.starts.delete(task);
		});
		this.starts.add(task);
		return task;
	}

	waitForHandshake(instanceId, timeoutMs) {
		if (this.closed) return Promise.resolve({ closed: true, arrived: false });
		return new Promise((resolve) => {
			let done = false;
			const finish = (outcome) => {
				if (done) return;
				done = true;
				this.closeWaiters.delete(onClose);
				resolve(outcome);
			};
			const onClose = () => finish({ closed: true, arrived: false });
			this.closeWaiters.add(onClose);
			let waiting;
			try {
				waiting = this.host.waitForInstance(instanceId, timeoutMs);
			} catch {
				finish({ closed: false, arrived: false });
				return;
			}
			Promise.resolve(waiting).then((value) => finish({ closed: false, arrived: Boolean(value) }), () => finish({ closed: false, arrived: false }));
		});
	}

	async cancelStart(instanceId, provider, display) {
		const cleanup = await this.disposeEntry({ provider, handle: display });
		if (cleanup && this.closed) this.shutdownFailures.push({ sessionId: null, instanceId, ...cleanup });
		return this.closedFailure(instanceId, provider, display, cleanup);
	}

	async runStart(caller, opts = {}) {
		const kind = opts.kind === undefined ? "virtual-gui" : String(opts.kind);
		if (kind !== "virtual-gui") {
			return fail("invalid_params", "session", "virtual-gui start only supports kind=virtual-gui", "call blender_session action=start kind=virtual-gui", { kind });
		}
		if (!this.host.allowed()) {
			return fail(
				"virtual_gui_not_allowed",
				"session",
				"virtual-gui is denied by default; only the human can grant runtime permission",
				"ask the human to run /blender virtual-gui allow in this session; permission is runtime-only and resets to denied when the host stops or reloads",
				{ permission: this.permissionView() },
			);
		}
		const capability = this.host.display();
		const gate = startVirtualGuiGate({ caller, kind, capability, existing: this.host.existingForCaller(caller) });
		if (gate) return gate;
		const limits = this.host.limits();
		const used = this.host.virtualGuiCount() + this.pending.size;
		if (used >= limits.limit) {
			return fail(
				"capacity",
				"session",
				`virtual-gui capacity reached (${used}/${limits.limit} running or starting)`,
				"stop an owned virtual-gui session, or raise PIA_BLENDER_VIRTUAL_GUI_MAX (up to 16; low-memory hosts admit at most 2)",
				{
					used,
					limit: limits.limit,
					configured: limits.configured,
					low_resource: limits.low_resource,
					reason: limits.reason,
				},
			);
		}
		const selected = this.selectProvider(capability);
		const provider = selected && typeof selected.start === "function" ? selected : selected?.provider ?? null;
		if (!provider) {
			return fail(
				"provider_unavailable",
				"config",
				`no virtual-gui display provider is available: ${String(selected?.reason || capability?.reason || "provider_unavailable")}`,
				String(capability?.fix || "run /blender doctor to inspect platform support"),
				{ ...capabilityEvidence(capability), selection_reason: selected?.reason ?? null },
			);
		}
		const instanceId = `vgui-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
		this.pending.add(instanceId);
		let display = null;
		try {
			display = await provider.start({ sessionId: instanceId, instanceId, args: opts.args });
			if (this.closed) return await this.cancelStart(instanceId, provider, display);
			const timeoutMs = this.host.handshakeTimeoutMs ?? VIRTUAL_GUI_HANDSHAKE_TIMEOUT_MS;
			const outcome = await this.waitForHandshake(instanceId, timeoutMs);
			if (this.closed || outcome.closed) return await this.cancelStart(instanceId, provider, display);
			const arrived = outcome.arrived;
			if (!arrived) {
				const cleanup = await this.disposeEntry({ provider, handle: display });
				if (this.closed) {
					if (cleanup) this.shutdownFailures.push({ sessionId: null, instanceId, ...cleanup });
					return this.closedFailure(instanceId, provider, display, cleanup);
				}
				if (cleanup) this.retainFailedDisposal(instanceId, provider, display, cleanup);
				return fail(
					"addon_handshake_timeout",
					"handshake",
					`Blender was started for ${instanceId} but the bundled addon did not connect within ${timeoutMs}ms`,
					"inspect the provider output in /blender doctor; confirm the bundled pi-blender addon is enabled in Blender",
					{ instanceId, timeoutMs, provider: provider.kind || null, display: display?.display ?? null, cleanup },
				);
			}
			const now = this.host.now();
			const entry = {
				id: display.id,
				provider: provider.kind || selected?.kind || "display",
				display: display.display,
				pid: display.pid ?? null,
				handle: display,
				adapter: provider,
			};
			const session = this.host.createVirtualSession(caller, instanceId, entry, provider.kind || entry.provider, now);
			return { ok: true, session: this.host.sessionView(session, now) };
		} catch (error) {
			if (display) {
				const cleanup = await this.disposeEntry({ provider, handle: display });
				if (cleanup) {
					if (this.closed) this.shutdownFailures.push({ sessionId: null, instanceId, ...cleanup });
					else this.retainFailedDisposal(instanceId, provider, display, cleanup);
				}
			}
			return providerFailure(error);
		} finally {
			this.pending.delete(instanceId);
		}
	}

	retainFailedDisposal(instanceId, provider, display, failure) {
		const sessionId = `virtual-gui:${instanceId}`;
		const retained = {
			id: sessionId,
			kind: "virtual-gui",
			instanceId,
			status: "disposing",
			display: {
				id: display?.id ?? null,
				provider: provider?.kind || "display",
				display: display?.display ?? null,
				pid: display?.pid ?? null,
				handle: display,
				adapter: provider,
			},
		};
		this.failedDisposals.set(sessionId, retained);
		this.host.onDisposeFailure?.(retained, failure);
	}

	async disposeEntry(entry) {
		if (!entry || !entry.handle) return null;
		const adapter = typeof entry.adapter?.stop === "function" ? entry.adapter : typeof entry.provider?.stop === "function" ? entry.provider : null;
		if (!adapter) return null;
		try {
			await adapter.stop(entry.handle);
			return null;
		} catch (error) {
			return providerFailure(error);
		}
	}

	async disposeSession(session) {
		if (!session || !session.display) return null;
		const entry = session.display;
		const failure = await this.disposeEntry(entry);
		if (failure) return failure;
		session.display = null;
		session.provider = null;
		session.status = "stopped";
		this.failedDisposals.delete(session.id);
		return null;
	}

	disposeInBackground(session) {
		let task;
		task = this.disposeSession(session).then((failure) => {
			if (failure) {
				this.failedDisposals.set(session.id, session);
				this.host.onDisposeFailure?.(session, failure);
			}
		}).catch((error) => {
			const failure = providerFailure(error);
			this.failedDisposals.set(session.id, session);
			this.host.onDisposeFailure?.(session, failure);
		}).finally(() => {
			this.disposals.delete(task);
		});
		this.disposals.add(task);
	}

	retireSession(session) {
		if (!session) return;
		this.host.removeSession(session.id);
		this.disposeInBackground(session);
	}

	async stop(caller, sessionId) {
		const session = sessionId ? this.host.getSession(String(sessionId)) : this.host.existingForCaller(caller);
		if (!session) return { ok: true, stopped: false };
		if (session.kind !== "virtual-gui") {
			return fail("invalid_params", "session", "stop only controls Gateway-owned virtual-gui sessions", "for a human-started user-gui Blender, close Blender yourself", { sessionId: session.id, kind: session.kind });
		}
		const owns = this.host.ownerMatches(session.owner, caller);
		const attached = session.agents.has(this.host.callerKey(caller));
		if (!owns && !attached) {
			return fail("session_in_use", "session", "another session owns this virtual-gui session", "ask its owner or an attached agent to stop it", { sessionId: session.id });
		}
		const failure = await this.disposeSession(session);
		if (failure) return failure;
		this.host.removeSession(session.id);
		return { ok: true, stopped: true };
	}

	async stopAll() {
		this.beginShutdown();
		const failures = [];
		let drained = false;
		while (!drained) {
			while (this.starts.size > 0) await Promise.allSettled([...this.starts]);
			while (this.disposals.size > 0) await Promise.allSettled([...this.disposals]);
			failures.push(...this.shutdownFailures);
			this.shutdownFailures = [];
			for (const session of this.host.virtualSessions()) {
				if (session.kind !== "virtual-gui" || !this.host.getSession(session.id)) continue;
				this.host.removeSession(session.id);
				const failure = await this.disposeSession(session);
				if (failure) failures.push({ sessionId: session.id, ...failure });
			}
			drained = this.starts.size === 0
				&& this.disposals.size === 0
				&& !this.host.virtualSessions().some((session) => session.kind === "virtual-gui");
		}
		for (const session of [...this.failedDisposals.values()]) {
			const failure = await this.disposeSession(session);
			if (failure) failures.push({ sessionId: session.id, ...failure });
		}
		return failures;
	}

	reapOrphaned(now = this.host.now()) {
		for (const session of this.host.virtualSessions()) {
			if (session.kind !== "virtual-gui" || session.owner) continue;
			if (session.orphanedAt === null || session.orphanedAt === undefined) continue;
			if (now - session.orphanedAt <= ORPHAN_GRACE_MS) continue;
			this.retireSession(session);
		}
	}
}
