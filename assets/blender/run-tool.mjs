export const RUN_TOOL_NAME = "blender_run";
export const RUN_ACTIONS = ["submit", "status", "wait", "collect", "cancel", "list", "perf", "tune", "help"];
export const RUN_RENDER_KEYS = ["file", "output", "outdir", "frames", "resolution", "samples", "engine", "format", "camera", "timeout_ms", "timeoutMs"];
export const RUN_HEADLESS_KEYS = ["script", "script_file", "file", "outdir", "timeout_ms", "engine", "preload", "factory_startup", "bootstrap", "workdir", "include_noise", "out_json", "args", "env", "hard_exit", "gpu", "run_id", "scriptFile", "outDir", "includeNoise", "factoryStartup", "outJson", "hardExit", "runId", "timeoutMs"];
export const RUN_TOOL_DESCRIPTION =
	"【作业 / 渲染】唯一作业入口：submit 立即返回 jobId（无同步模式），之后 status/wait/collect/cancel/list/perf。kind=render 是声明式最终渲染（file、相机、帧区间、分辨率、采样、引擎、输出文件；不接受 script）；kind=headless 用独立后台 Blender 进程跑脚本（script/script_file/args/env/timeout_ms/outdir 等，不依赖 addon）。队列有界：pending 64、GPU 1、CPU 2；wait 默认 120s、上限 600s，超时不取消作业。collect 取有界日志与产物；cancel 幂等并清理进程树。action=tune 保留 Cycles 渲染分析（status/analyze/apply/revert/help）。";
export const RUN_TOOL_PROMPT_SNIPPET = "Submit and manage declarative GUI render or independent headless Blender jobs, with logs and artifact collection";
export const RUN_TOOL_PROMPT_GUIDELINES = [
	"blender_run action=submit is the only job entry and returns a job id immediately; poll with action=status, action=wait, then action=collect for bounded logs and rendered artifacts.",
	"kind=render is declarative and runs through an attached Gateway GUI session; it never accepts script/script_file and never falls back to headless. Attach a GUI session first.",
	"kind=headless starts a fresh background Blender without the addon; provide script, script_file or a .py file. Its stdout/stderr logs and frames are collected on the job even after failure, timeout or cancellation.",
	"wait timeout does not cancel. Use action=cancel explicitly for idempotent cancellation. Use action=list/perf for queue state and action=tune for Cycles analysis.",
];

export const RUN_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		action: { type: "string", enum: RUN_ACTIONS, description: "submit | status | wait | collect | cancel | list | perf | tune | help" },
		kind: { type: "string", enum: ["render", "headless"], description: "submit only: render is declarative GUI final rendering; headless runs a script in a fresh background Blender" },
		id: { type: "string", description: "job id for status/wait/collect/cancel" },
		priority: { type: "number", description: "queue priority; higher values are admitted first" },
		file: { type: "string", description: "render: optional .blend file to open; headless: .blend input or .py script alias" },
		output: { type: "string", description: "render output directory or frame template, resolved against outdir/cwd" },
		outdir: { type: "string", description: "render/headless output directory" },
		frames: { oneOf: [{ type: "integer" }, { type: "string" }, { type: "array", items: { type: "integer" }, minItems: 2, maxItems: 2 }], description: "render frame or inclusive range: N, A-B, or [A,B]" },
		resolution: { oneOf: [{ type: "string" }, { type: "array", items: { type: "integer" }, minItems: 2, maxItems: 2 }], description: "render resolution WIDTHxHEIGHT or [width,height]" },
		samples: { type: "integer", description: "render sample count" },
		engine: { type: "string", description: "eevee | cycles | workbench" },
		format: { type: "string", description: "render image format such as PNG or JPEG" },
		camera: { oneOf: [{ type: "boolean" }, { type: "string" }], description: "render: camera object name, or true to keep the scene camera" },
		script: { type: "string", description: "headless inline Python script" },
		script_file: { type: "string", description: "headless local Python script path" },
		timeout_ms: { type: "integer", description: "render GUI request timeout defaults to 300000ms; headless worker defaults to 180000ms; for action=wait this is the wait budget, default 120000ms and clamped to 1000..600000ms" },
		factory_startup: { type: "boolean", description: "headless start with --factory-startup (default true)" },
		hard_exit: { type: "boolean", description: "headless force process exit after flushing output (default true)" },
		bootstrap: { type: "boolean", description: "headless initialize the bundled runtime bootstrap (default true)" },
		workdir: { type: "string", description: "headless working directory" },
		include_noise: { type: "boolean", description: "headless include temporary/cache files in artifact collection" },
		out_json: { type: "string", description: "headless write the final HEADLESS JSON result to this path" },
		run_id: { type: "string", description: "headless logical run id" },
		gpu: { type: "boolean", description: "headless request the GPU slot" },
		args: { oneOf: [{ type: "string" }, { type: "object" }], description: "headless: command-line argument string (quotes group words); tune: operation arguments as a JSON object or object string" },
		env: { oneOf: [{ type: "string" }, { type: "object" }], description: "headless environment object or JSON object string" },
		state: { type: "string", description: "list filter: job state" },
		owner: { type: "string", description: "list filter: owner session/agent key" },
		tail: { type: "integer", description: "collect: maximum trailing stdout/stderr characters, default 4000" },
		op: { type: "string", enum: ["status", "analyze", "apply", "revert", "help"], description: "tune operation, default status" },
	},
	additionalProperties: false,
};

function record(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function present(value) {
	return value !== undefined && value !== null && String(value).trim() !== "";
}

function text(value) {
	return value === undefined || value === null ? "" : String(value);
}

function toolResult(textValue, details, isError = false) {
	return { content: [{ type: "text", text: textValue }], details, isError };
}

function failedDetails(code, message, extra = {}) {
	return { ok: false, code, error: message, message, ...extra };
}

export function submitPayload(args = {}) {
	const input = record(args) ? args : {};
	const kind = text(input.kind).trim();
	if (kind !== "render" && kind !== "headless") return "submit requires kind=render|headless (render=declarative final render; headless=run a script)";
	const payload = { op: "start", kind };
	if (present(input.priority)) {
		if (!Number.isFinite(Number(input.priority))) return "priority must be a finite number";
		payload.priority = Number(input.priority);
	}
	if (kind === "render") {
		if ((input.script !== undefined && input.script !== null) || (input.script_file !== undefined && input.script_file !== null)) return "render does not accept script or script_file; use kind=headless to run a script";
		if (present(input.passes)) return "render passes are not available in this runtime; omit passes for a standard render";
		for (const key of RUN_RENDER_KEYS) if (present(input[key])) payload[key] = input[key];
		return payload;
	}
	if (input.passes !== undefined && input.passes !== null) return "passes only applies to kind=render; save headless artifacts from the script";
	if (present(input.shots) || present(input.expect)) return "shots/expect are not available in this headless runtime; collect PNG frames directly from outdir";
	if (present(input.preload)) return "preload is not available in this headless runtime; import modules directly in the script";
	if (!present(input.script) && !present(input.script_file) && !present(input.file)) return "headless requires one of script, script_file or file";
	for (const key of RUN_HEADLESS_KEYS) {
		if (key === "args" || !present(input[key])) continue;
		payload[key] = input[key];
	}
	if (present(input.env)) {
		let env = input.env;
		if (typeof env === "string") {
			try {
				env = JSON.parse(env);
			} catch {
				return "headless env JSON string is not valid JSON";
			}
		}
		if (!record(env)) return "headless env must be an object or a JSON object string";
		payload.env = env;
	}
	if (input.args !== undefined && input.args !== null) {
		if (typeof input.args !== "string") return "headless args must be a command-line string with quotes grouping words";
		if (input.args !== "") payload.args = input.args;
	}
	return payload;
}

export function tuneArgs(raw) {
	if (raw === undefined || raw === null || raw === "") return { ok: true };
	let value = raw;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return { ok: false, message: "tune args is not a valid JSON object string" };
		}
	}
	if (!record(value)) return { ok: false, message: "tune args must be a JSON object or object string, not an array or scalar" };
	return Object.keys(value).length ? { ok: true, value: { ...value } } : { ok: true };
}

export function runHelp() {
	return [
		"blender_run actions (single job entry: submit → jobId → status/wait/collect/cancel; no synchronous mode):",
		"  action=submit kind=render|headless + parameters",
		"    render (declarative, no script): file/output/outdir/frames/resolution/samples/engine/format/camera/priority",
		"     renders through the attached Gateway GUI session; artifacts are collected from the host output directory",
		"    headless (fresh background Blender, addon-independent): script/script_file/file/outdir/timeout_ms/engine/factory_startup/bootstrap/workdir/include_noise/out_json/args/env/hard_exit/gpu/run_id/priority",
		"  action=status|wait|collect|cancel id=<jobId>; wait defaults to 120s, max 600s, and never cancels on timeout",
		"  action=list [state=kind=owner=] | action=perf (queue capacities and slots)",
		"  action=tune op=status|analyze|apply|revert|help args=<JSON object> (Cycles render analysis)",
	].join("\n");
}

function iso(ms) {
	const value = Number(ms);
	return value > 0 ? new Date(value).toISOString() : "-";
}

function ago(ms) {
	const value = Number(ms);
	if (!(value > 0)) return "-";
	const seconds = Math.max(0, Math.round((Date.now() - value) / 1000));
	return seconds < 60 ? `${String(seconds)}s ago` : `${String(Math.round(seconds / 60))}m ago`;
}

function clip(value, limit = 3000) {
	return value.length > limit ? `${value.slice(0, limit)} …` : value;
}

function asRecord(value) {
	return record(value) ? value : {};
}

export function formatJob(jobInput) {
	const job = asRecord(jobInput);
	const result = asRecord(job.result);
	const decision = asRecord(job.decision);
	const error = asRecord(job.error);
	const lines = [
		`RUN ${text(job.id)} · ${text(job.kind)} · ${text(job.state)} · slot=${text(job.slot || "-")} · priority=${text(job.priority)}`,
		`timing  created=${iso(job.createdAt)} started=${iso(job.startedAt)} finished=${iso(job.finishedAt)}${job.result ? ` · result=${text(result.ms)}ms` : ""}`,
		`pid     ${text(job.pid || "-")} · updated ${ago(job.updatedAt)}`,
	];
	if (job.decision) lines.push(`decision ${text(decision.outcome)} · ${text(decision.reason)}${decision.detail ? ` · ${text(decision.detail)}` : ""}`);
	if (job.result) {
		lines.push(`result  exit=${result.exitCode === null || result.exitCode === undefined ? "signal" : text(result.exitCode)}${result.signal ? ` · signal=${text(result.signal)}` : ""}${result.parsed !== undefined ? ` · parsed=${clip(JSON.stringify(result.parsed), 1200)}` : ""}${result.resultFile ? ` · file=${text(result.resultFile)}` : ""}${result.canceled ? " · canceled" : ""}${result.timedOut ? " · timedOut" : ""}`);
	}
	const logFiles = job.logFiles ?? result.logFiles;
	if (Array.isArray(logFiles)) {
		for (const [label, file] of [["stdout", logFiles[0]], ["stderr", logFiles[1]]]) if (file) lines.push(`${label} log ${text(file)}`);
	} else if (record(logFiles)) {
		for (const label of ["stdout", "stderr"]) if (logFiles[label]) lines.push(`${label} log ${text(logFiles[label])}`);
	}
	const artifacts = Array.isArray(job.artifacts) ? job.artifacts : [];
	if (artifacts.length) {
		lines.push(`artifacts ${String(artifacts.length)} 个`);
		for (const artifact of artifacts.slice(0, 8)) lines.push(`  · ${text(artifact)}`);
		if (artifacts.length > 8) lines.push(`  · …另有 ${String(artifacts.length - 8)} 个`);
	}
	if (job.error) lines.push(`error   ${text(error.code)} · stage=${text(error.stage)} · ${text(error.root_cause)}`, `fix     ${text(error.fix || "-")}`);
	return lines;
}

export function formatSubmit(job) {
	const lines = formatJob(job);
	lines.push(`next  blender_run action=wait id=${text(job?.id)} (default 120s, max 600s, timeout does not cancel); action=collect gets logs/artifacts; action=cancel cancels`);
	return lines.join("\n");
}

export function formatWait(job, waitedMs, timedOut) {
	const lines = formatJob(job);
	lines.push(`wait ${String(waitedMs)}ms · ${timedOut === true ? `still ${text(job?.state)} (wait timeout does not cancel; use action=status or action=wait again)` : `reached terminal state ${text(job?.state)}`}`);
	return lines.join("\n");
}

export function formatCollect(jobInput) {
	const job = asRecord(jobInput);
	const logs = asRecord(job.logs);
	const lines = formatJob(job);
	if (logs.stdout && String(logs.stdout).trim()) lines.push(`--- stdout ---\n${clip(String(logs.stdout))}`);
	if (logs.stderr && String(logs.stderr).trim()) lines.push(`--- stderr ---\n${clip(String(logs.stderr))}`);
	if (!logs.stdout && !logs.stderr) lines.push("logs empty (the job has not produced output yet)");
	return lines.join("\n");
}

export function formatCancel(bodyInput) {
	const body = asRecord(bodyInput);
	const job = asRecord(body.job);
	if (body.alreadyFinished === true) return `RUN cancel · job already terminal ${text(job.state)} (idempotent; not terminated again)`;
	return `RUN cancel ok · ${text(job.id)} → ${text(job.state)} (process tree cleaned up)`;
}

export function formatList(jobsInput) {
	const jobs = Array.isArray(jobsInput) ? jobsInput : [];
	if (!jobs.length) return "RUN list · 0 jobs (queue empty)";
	const lines = [`RUN list · ${String(jobs.length)} jobs`];
	for (const job of jobs) lines.push(`· ${text(job.id)} · ${text(job.kind)} · ${text(job.state)} · slot=${text(job.slot || "-")} · priority=${text(job.priority)} · created=${iso(job.createdAt)}`);
	return lines.join("\n");
}

export function formatPerf(perfInput) {
	const perf = asRecord(perfInput);
	const byState = asRecord(perf.byState);
	const slots = asRecord(perf.slots);
	const gpu = asRecord(slots.gpu);
	const cpu = asRecord(slots.cpu);
	return [
		`RUN perf · pending=${text(perf.pending)}`,
		`byState  ${["queued", "assigned", "running", "completed", "failed", "canceled"].map((state) => `${state}=${text(byState[state] ?? 0)}`).join(" ")}`,
		`slots    gpu ${text(gpu.used)}/${text(gpu.total)} (reserved=${text(gpu.reserved || 0)}) · cpu ${text(cpu.used)}/${text(cpu.total)}`,
		`oldestQueuedAt ${iso(perf.oldestQueuedAt)}`,
	].join("\n");
}

export function formatRunFailure(action, body) {
	const result = asRecord(body);
	const failure = asRecord(result.failure);
	const code = text(result.code || failure.code || "backend_error");
	const root = text(failure.root_cause || result.root_cause || result.error || result.message || result.raw || "unknown");
	const lines = [`RUN ${action} failed · ${code} · ${root}`];
	const fix = text(failure.fix || result.fix);
	if (fix) lines.push(`fix: ${fix}`);
	if (result.code && result.error && text(result.error) !== root) lines.push(`detail: ${text(result.error)}`);
	return lines.join("\n");
}

export function createBlenderRunTool(deps = {}) {
	const ensureHost = deps.ensureHost;
	const callerFor = deps.callerFor;
	return {
		name: RUN_TOOL_NAME,
		label: "Blender jobs",
		description: RUN_TOOL_DESCRIPTION,
		promptSnippet: RUN_TOOL_PROMPT_SNIPPET,
		promptGuidelines: RUN_TOOL_PROMPT_GUIDELINES,
		parameters: RUN_TOOL_PARAMETERS,
		async execute(_toolCallId, rawArgs, _signal, _onUpdate, ctx) {
			const args = record(rawArgs) ? rawArgs : {};
			const action = text(args.action).trim() || (present(args.kind) ? "submit" : "list");
			if (!RUN_ACTIONS.includes(action)) return toolResult(`RUN ${action || "?"} failed · invalid_params · unknown run action: ${action}\nfix: use action=help`, failedDetails("invalid_params", `unknown run action: ${action}`), true);
			if (action === "help") return toolResult(runHelp(), { ok: true, action: "help" });
			let payload;
			let tune;
			if (action === "submit") {
				payload = submitPayload(args);
				if (typeof payload === "string") return toolResult(`RUN submit failed · invalid_params · ${payload}\nfix: action=help lists render and headless parameters`, failedDetails("invalid_params", payload), true);
			} else if (action === "tune") {
				const normalized = tuneArgs(args.args ?? args.args_json);
				if (!normalized.ok) return toolResult(`RUN tune failed · invalid_params · ${normalized.message}\nfix: pass a JSON object, for example {"samples":64}`, failedDetails("invalid_params", normalized.message), true);
				tune = { op: text(args.op).trim() || "status", args: normalized.value || {} };
			} else if (["status", "wait", "collect", "cancel"].includes(action) && !present(args.id)) {
				const message = `${action} requires id (jobId)`;
				return toolResult(`RUN ${action} failed · invalid_params · ${message}\nfix: use action=submit or action=list to get a job id`, failedDetails("invalid_params", message), true);
			} else {
				payload = { op: action };
				if (action === "list") {
					for (const key of ["state", "kind", "owner"]) if (present(args[key])) payload[key] = args[key];
				} else if (action === "perf") {
				} else {
					payload.id = text(args.id);
					if (action === "wait") payload.timeout_ms = Number(args.timeout_ms) || 120000;
					if (action === "collect") payload.tail = Number(args.tail) || 4000;
				}
			}
			let gateway;
			try {
				gateway = await ensureHost(ctx);
			} catch (error) {
				return toolResult(`RUN ${action} failed · gateway_unreachable · ${error.message}`, failedDetails("gateway_unreachable", error.message), true);
			}
			const caller = typeof callerFor === "function" ? callerFor(ctx, gateway) : gateway?.paths?.hostId ? { hostId: gateway.paths.hostId, sessionId: String(ctx?.sessionManager?.getSessionId?.() ?? ctx?.sessionId ?? "ephemeral"), agentId: "main", role: "main" } : null;
			if (!caller) return toolResult(`RUN ${action} failed · caller_identity_required · no caller identity is available for this tool call`, failedDetails("caller_identity_required", "no caller identity is available"), true);
			try {
				if (action === "tune") {
					if (typeof gateway.perfAction !== "function") return toolResult(`RUN tune ${tune.op} failed · backend_error · Gateway tune support is unavailable`, failedDetails("backend_error", "Gateway tune support is unavailable"), true);
					const result = await gateway.perfAction(caller, tune);
					if (!result || result.ok !== true) return toolResult(formatRunFailure("tune", result), result || failedDetails("backend_error", "tune failed"), true);
					return toolResult(`RUN tune ${tune.op} ${JSON.stringify(result.result ?? result)}`, result);
				}
				if (typeof gateway.jobAction !== "function") return toolResult(`RUN ${action} failed · backend_error · Gateway job queue is unavailable`, failedDetails("backend_error", "Gateway job queue is unavailable"), true);
				const result = await gateway.jobAction(caller, payload);
				if (!result || result.ok !== true) return toolResult(formatRunFailure(action, result), result || failedDetails("backend_error", "job action failed"), true);
				if (action === "submit") return toolResult(formatSubmit(result.job), result);
				if (action === "list") return toolResult(formatList(result.jobs), result);
				if (action === "perf") return toolResult(formatPerf(result.perf), result);
				if (action === "status") return toolResult(formatJob(result.job).join("\n"), result);
				if (action === "wait") return toolResult(formatWait(result.job, result.waitedMs, result.waitTimedOut), result);
				if (action === "collect") return toolResult(formatCollect(result.job), result);
				return toolResult(formatCancel(result), result);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return toolResult(`RUN ${action} failed · backend_error · ${message}`, failedDetails("backend_error", message), true);
			}
		},
	};
}
