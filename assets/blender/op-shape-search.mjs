export const SHAPE_SEARCH_SKELETON = "blender_op(op=\"shape_search\", args={objective:\"silhouette_iou\", ref:\"D:/ref/side.png\", view:{from:[0,-6,1.0], look_at:[0,0,0.5], lens:50}, apply:\"ob.location.y = p['dy_mm']/1000.0\\n    ob.location.z = p['dz_mm']/1000.0\\n    bpy.context.view_layer.update()\", params:{dy_mm:{min:-30,max:30,step:5}, dz_mm:{min:-20,max:20,step:5}}, iterations:200, budget_ms:30000, top_k:10})";

const OBJECTIVES = ["silhouette_iou", "profile_err", "aabb_err"];

function plain(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validationError(error, extra = {}) {
	return { ok: false, op: "shape_search", stage: "validate", error, ...extra, skeleton: SHAPE_SEARCH_SKELETON };
}

function errorText(error) {
	return error instanceof Error ? error.message : String(error);
}

function numberOr(value, fallback) {
	const number = Number(value);
	return Number.isFinite(number) && number !== 0 ? number : fallback;
}

function clamp(value, minimum, maximum) {
	return Math.max(minimum, Math.min(maximum, value));
}

export function pyLiteral(value) {
	if (value === null || value === undefined) return "None";
	if (typeof value === "boolean") return value ? "True" : "False";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
	if (typeof value === "string") return JSON.stringify(value);
	if (Array.isArray(value)) return "[" + value.map(pyLiteral).join(", ") + "]";
	if (plain(value)) return "{" + Object.keys(value).map((key) => JSON.stringify(key) + ": " + pyLiteral(value[key])).join(", ") + "}";
	return JSON.stringify(String(value));
}

export function pyIndent(source, pad) {
	return String(source).split("\n").map((line) => (line.length ? pad + line : line)).join("\n");
}

export function searchAxisValues(spec, cap) {
	if (spec.kind === "enum") return (spec.values ?? []).slice(0, cap);
	const values = [];
	const low = Number(spec.min) || 0;
	const high = Number(spec.max) || 0;
	const requested = Number(spec.step);
	const step = requested > 0 ? requested : (high - low) / 9;
	if (!(step > 0)) return [low];
	for (let value = low; value <= high + 1e-12 && values.length < cap; value += step) {
		values.push(spec.integer ? Math.round(value) : Number(value.toPrecision(12)));
	}
	if (values.length < cap && values.at(-1) !== high) values.push(high);
	return values.length ? values : [low];
}

function validatePayload(payload) {
	const p = plain(payload) ? payload : {};
	const objective = String(p.objective || "silhouette_iou");
	if (!OBJECTIVES.includes(objective)) return validationError("objective 只支持 " + OBJECTIVES.join(" / "), { got: objective });
	const rawParams = p.params;
	if (!plain(rawParams) || Object.keys(rawParams).length === 0) return validationError("params 必填：{参数名: {min,max(,step)} 或 {values:[...]}}", { got: rawParams === undefined ? null : rawParams });
	const norm = {};
	const problems = [];
	for (const key of Object.keys(rawParams)) {
		const value = rawParams[key];
		if (!plain(value)) {
			problems.push(key + ": 要 {min,max} 或 {values:[...]}");
			continue;
		}
		if (Array.isArray(value.values)) {
			if (!value.values.length) {
				problems.push(key + ": values 为空");
				continue;
			}
			norm[key] = { kind: "enum", values: value.values.slice(0, 500) };
			continue;
		}
		const low = Number(value.min);
		const high = Number(value.max);
		if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) {
			problems.push(key + ": min/max 不合法（" + String(value.min) + "," + String(value.max) + "）");
			continue;
		}
		const step = Number(value.step);
		norm[key] = { kind: "range", min: low, max: high, step: Number.isFinite(step) && step > 0 ? step : 0, integer: !!value.integer };
	}
	if (problems.length) return validationError("参数区间有问题", { problems });
	return { ok: true, p, objective, norm };
}

function parseLimits(p) {
	const iterationsReq = clamp(numberOr(p.iterations, 200), 1, 200000);
	const budgetMs = clamp(numberOr(p.budget_ms, 30000), 1000, 600000);
	const topKRaw = p.top_k === undefined ? 10 : Number(p.top_k);
	const topK = clamp(Number.isFinite(topKRaw) ? topKRaw : 10, 0, 200);
	const patience = Math.max(0, Number(p.patience) || 0);
	const minimize = p.minimize === undefined ? true : !!p.minimize;
	const interval = Math.max(0, Number(p.interval) || 0);
	const measureEvery = Math.max(1, Number(p.measure_every) || 1);
	return { iterationsReq, budgetMs, topK, patience, minimize, interval, measureEvery };
}

function parseStrategy(p, norm, limits) {
	const axes = Object.keys(norm).map((key) => ({ k: key, spec: norm[key], vals: searchAxisValues(norm[key], 600) }));
	let combos = 1;
	for (const axis of axes) combos *= axis.vals.length;
	let strategy = String(p.strategy || "auto");
	if (strategy === "auto") strategy = combos <= limits.iterationsReq ? "grid" : "random";
	if (strategy !== "grid" && strategy !== "random") return validationError("strategy 只支持 auto / grid / random", { got: strategy });
	if (strategy === "grid" && combos > 20000) return validationError("grid 组合数 " + combos + " 太大（>20000）→ 用 strategy:\"random\" 或缩小 step", { combos });
	const iterations = strategy === "grid" ? Math.min(limits.iterationsReq, combos) : limits.iterationsReq;
	return { ok: true, axes, combos, strategy, iterations };
}

function parseTargets(p, objective) {
	const renderObjective = objective !== "aabb_err";
	const views = [];
	if (Array.isArray(p.views) && p.views.length) views.push(...p.views);
	else if (plain(p.view)) views.push(p.view);
	const ref = p.ref ? String(p.ref) : "";
	const refBox = p.ref_box === undefined || p.ref_box === null ? null : p.ref_box;
	const bins = Math.max(2, Number(p.bins) || 24);
	const target = p.target ? String(p.target) : "";
	const targetSize = Array.isArray(p.target_size) ? p.target_size.slice(0, 3) : null;
	const warnings = [];
	if (renderObjective) {
		if (!views.length) return validationError(objective + " 需要 view 或 views（机位）");
		if (!ref) return validationError(objective + " 需要 ref（参考图路径）");
	} else {
		if (!target) return validationError("aabb_err 需要 target（对象名）");
		if (!targetSize || targetSize.length !== 3) return validationError("aabb_err 需要 target_size:[x,y,z]");
	}
	const applyBody = p.apply ? String(p.apply) : "";
	if (renderObjective && !applyBody && !p.measure) return validationError("渲染类目标需要 apply：每轮把 ns[\"params\"] 落到场景上的代码（改完记得 view_layer.update()）");
	if (!applyBody && !p.measure) warnings.push("没有给 apply：每轮只改 ns[\"params\"]，场景不动 —— 目标必须是纯几何量（如 aabb_err）");
	return { ok: true, renderObjective, views, ref, refBox, bins, target, targetSize, applyBody, warnings };
}

export function parseShapeSearchPayload(payload) {
	const basic = validatePayload(payload);
	if (!basic.ok) return basic;
	const { p, objective, norm } = basic;
	const limits = parseLimits(p);
	const strategy = parseStrategy(p, norm, limits);
	if (!strategy.ok) return strategy;
	const targets = parseTargets(p, objective);
	if (!targets.ok) return targets;
	return { ok: true, input: { p, objective, norm, limits, strategy, targets } };
}

function normalizeBody(source) {
	const lines = String(source).replace(/\t/g, "    ").split("\n");
	const indent = (line) => /^ */.exec(line)[0].length;
	const first = lines.findIndex((line) => line.trim());
	if (first < 0) return lines.join("\n");
	const content = lines.filter((line) => line.trim());
	const firstIndent = indent(lines[first]);
	const firstText = lines[first].trim();
	const compound = /^(?:(?:async\s+)?(?:if|elif|else|for|while|try|except|finally|with|def|class|match)|case)\b/.test(firstText);
	if (firstIndent > 0) {
		const common = Math.min(...content.map(indent));
		return lines.map((line) => (line.trim() ? line.slice(common) : line)).join("\n");
	}
	if (firstText.endsWith(":") || compound) return lines.join("\n");
	const tail = content.slice(1);
	if (!tail.length) return lines.join("\n");
	const common = Math.min(...tail.map(indent));
	if (!(common > 0)) return lines.join("\n");
	return lines.map((line, index) => (index !== first && line.trim() ? line.slice(common) : line)).join("\n");
}

export function buildSetupSrc(p, applyBody) {
	const parts = ["import bpy", "import math", "import random"];
	if (p.setup) parts.push(normalizeBody(p.setup));
	parts.push(applyBody ? "def apply(p):\n" + pyIndent(normalizeBody(applyBody), "    ") : "def apply(p):\n    pass");
	return parts.join("\n") + "\n";
}

export function buildStepSrc(strategy, axes, combos) {
	if (strategy === "grid") {
		const axisLiteral = "[" + axes.map((axis) => "[" + JSON.stringify(axis.k) + ", " + pyLiteral(axis.vals) + "]").join(", ") + "]";
		return "_axes = " + axisLiteral + "\n_i = ns[\"i\"] % " + String(combos) + "\n_p = {}\nfor _k, _vs in _axes:\n    _p[_k] = _vs[_i % len(_vs)]\n    _i //= len(_vs)\nns[\"params\"] = _p\n";
	}
	const lines = axes.map((axis) => {
		if (axis.spec.kind === "enum") return "    " + JSON.stringify(axis.k) + ": random.choice(" + pyLiteral(axis.vals) + ")";
		const call = axis.spec.integer ? "int(round(random.uniform(" + String(axis.spec.min) + ", " + String(axis.spec.max) + ")))" : "random.uniform(" + String(axis.spec.min) + ", " + String(axis.spec.max) + ")";
		return "    " + JSON.stringify(axis.k) + ": " + call;
	});
	return "ns[\"params\"] = {\n" + lines.join(",\n") + "\n}\n";
}

export function buildMeasureSrc(applyBody, measure, objective, target, targetSize, views, ref, refBox, bins) {
	if (measure) return (applyBody ? "apply(ns[\"params\"])\n" : "") + String(measure) + "\n";
	const lines = [];
	if (applyBody) lines.push("apply(ns[\"params\"])");
	if (objective === "aabb_err") {
		lines.push("ns[\"score\"] = K.api(\"render.qc\")[\"measure\"][\"aabb_err\"](" + JSON.stringify(target) + ", " + pyLiteral(targetSize) + ")");
	} else {
		const fn = objective === "profile_err" ? "profile_err" : "silhouette_iou";
		const extra = fn === "profile_err" ? ", " + String(bins) : "";
		const call = (viewLiteral) => "K.api(\"render.qc\")[\"measure\"][" + JSON.stringify(fn) + "](" + viewLiteral + ", " + JSON.stringify(ref) + ", " + pyLiteral(refBox) + extra + ")";
		if (views.length === 1) lines.push("ns[\"score\"] = " + call(pyLiteral(views[0])));
		else {
			lines.push("_vs = " + pyLiteral(views));
			lines.push("_ss = [" + call("_v") + " for _v in _vs]");
			lines.push("ns[\"score\"] = sum(_ss) / float(len(_ss))");
			lines.push("ns[\"metrics\"] = {\"per_view\": _ss}");
		}
	}
	return lines.join("\n") + "\n";
}

export function buildShapeSearchPlan(input) {
	const { p, objective, norm, limits, strategy, targets } = input;
	const setupSrc = buildSetupSrc(p, targets.applyBody);
	const stepSrc = buildStepSrc(strategy.strategy, strategy.axes, strategy.combos);
	const measureSrc = buildMeasureSrc(targets.applyBody, p.measure, objective, targets.target, targets.targetSize, targets.views, targets.ref, targets.refBox, targets.bins);
	const spec = {
		setup: setupSrc,
		step: stepSrc,
		measure: measureSrc,
		iterations: strategy.iterations,
		budget_ms: limits.budgetMs,
		interval: limits.interval,
		measure_every: limits.measureEvery,
		minimize: limits.minimize,
		top_k: limits.topK,
		patience: limits.patience,
		redraw_every: 0,
	};
	const specEcho = {
		objective,
		strategy: strategy.strategy,
		combos: strategy.combos,
		iterations: strategy.iterations,
		budget_ms: limits.budgetMs,
		minimize: limits.minimize,
		top_k: limits.topK,
		patience: limits.patience,
		param_names: Object.keys(norm),
		views: targets.views.length,
		ref: targets.ref || null,
		target: targets.target || null,
		restore: String(p.restore || "best"),
	};
	return { setupSrc, spec, specEcho };
}

async function startSearchLoop(transport, spec, specEcho) {
	let started;
	try {
		started = await transport.loopStart(spec);
	} catch (error) {
		return {
			ok: false,
			op: "shape_search",
			stage: "start",
			error: errorText(error).slice(0, 300),
			hint: "若提示 loop already running：先 blender_op(op=\"status\") 看上一轮，必要时 op=\"stop\"",
			spec_echo: specEcho,
		};
	}
	if (!started || started.ok === false) {
		return {
			ok: false,
			op: "shape_search",
			stage: "start",
			spec_echo: specEcho,
			error: started?.err || started?.error || "内环启动失败",
			detail: started ?? null,
			hint: "若提示 loop already running：先 blender_op(op=\"status\") 看上一轮，必要时 op=\"stop\"",
		};
	}
	return null;
}

async function pollSearchLoop(transport, waitCap) {
	const started = transport.now();
	let status = null;
	let timedOut = false;
	let pollError = null;
	try {
		status = await transport.loopStatus(8);
		while (status && status.running === true) {
			if (transport.now() - started > waitCap) {
				timedOut = true;
				await transport.loopStop();
				await transport.sleep(300);
				status = await transport.loopStatus(8);
				break;
			}
			await transport.sleep(300);
			status = await transport.loopStatus(8);
		}
	} catch (error) {
		pollError = errorText(error).slice(0, 300);
	}
	return { st: status, timedOut, pollError };
}

async function fetchBoardAndExport(transport, p, topK, objective) {
	let board = null;
	let exported = null;
	try {
		board = await transport.loopBoard(topK > 0 ? topK : 10, false);
	} catch {}
	if (p.export) {
		try {
			exported = await transport.loopExport({ path: String(p.export), top: 1, includeVariants: false, note: "shape_search " + objective });
		} catch (error) {
			exported = { ok: false, error: errorText(error).slice(0, 200) };
		}
	}
	return { board, exported };
}

async function applyBestParams(transport, p, setupSrc, applyBody, poll, board) {
	const best = poll.st?.best || board?.best || null;
	let applied = null;
	if (best && String(p.restore || "best") !== "none" && applyBody) {
		const paramsJson = JSON.stringify(best.params || {});
		const script = [
			"import json as _json",
			"try:",
			pyIndent(setupSrc, "    "),
			"    apply(" + pyLiteral(best.params || {}) + ")",
			"    print(\"SEARCH_APPLIED \" + _json.dumps({\"ok\": True, \"params\": _json.loads(" + JSON.stringify(paramsJson) + ")}))",
			"except Exception as _e:",
			"    print(\"SEARCH_APPLIED \" + _json.dumps({\"ok\": False, \"error\": str(_e)[:200]}))",
		].join("\n") + "\n";
		try {
			const raw = await transport.executeCode(script, 60000);
			const match = /SEARCH_APPLIED (\{[\s\S]*?\})\s*$/m.exec(String(raw || ""));
			applied = match ? JSON.parse(match[1]) : { ok: false, raw_tail: String(raw || "").slice(-200) };
		} catch (error) {
			applied = { ok: false, error: errorText(error).slice(0, 200) };
		}
	} else if (best && String(p.restore || "best") === "none") {
		applied = { ok: false, skipped: true, note: "restore:\"none\" —— 场景仍停在最后一次迭代的参数上，best 在回执里" };
	}
	return { best, applied };
}

function buildNextSteps(p, objective, best, timedOut) {
	const nextSteps = [];
	if (best) nextSteps.push("换另一条通路复核（内环只优化你写的 score）：blender_op(op=\"qc_render_views\", args={views:[…], ref_path:\"…\"}) + op=\"audit_measure\" + blender_see");
	if (!p.export) nextSteps.push("要落可复现脚本：本 op 加 export:\"D:/out/best_fit.py\"（或 blender_op(op=\"export\", path=…)）");
	if (objective === "aabb_err") nextSteps.push("aabb_err 只量包围盒三轴误差：形状/轮廓差异它看不见，必须配 qc_render_views 图上对拍");
	if (objective !== "aabb_err") nextSteps.push("单视轮廓 IoU 是必要不充分（填满轮廓就能刷高）→ 再配间隙/尺寸/特征线证据");
	if (timedOut) nextSteps.push("wait_ms 到点已急停：结果仍在（best/board 有效），需要更多迭代就加大 budget_ms 后重跑");
	return nextSteps;
}

export async function runShapeSearch(payload, transport) {
	const parsed = parseShapeSearchPayload(payload);
	if (!parsed.ok) return parsed;
	const { p, objective, limits, targets } = parsed.input;
	const { setupSrc, spec, specEcho } = buildShapeSearchPlan(parsed.input);
	if (p.dry_run === true) {
		return {
			ok: true,
			op: "shape_search",
			dry_run: true,
			spec_echo: specEcho,
			spec,
			warnings: targets.warnings,
			note: "dry_run：只校验并回 spec，没有启动内环（想手跑就把它喂给 blender_op(op=\"start\", spec=…)）",
		};
	}
	const startError = await startSearchLoop(transport, spec, specEcho);
	if (startError) return startError;
	const waitCap = Math.max(5000, Math.min(600000, numberOr(p.wait_ms, limits.budgetMs + 20000)));
	const poll = await pollSearchLoop(transport, waitCap);
	const { board, exported } = await fetchBoardAndExport(transport, p, limits.topK, objective);
	const { best, applied } = await applyBestParams(transport, p, setupSrc, targets.applyBody, poll, board);
	const nextSteps = buildNextSteps(p, objective, best, poll.timedOut);
	return {
		ok: !!best,
		op: "shape_search",
		spec_echo: specEcho,
		stop_reason: poll.st?.stop_reason || (poll.timedOut ? "wait_timeout" : null),
		timed_out: poll.timedOut,
		iterations_done: poll.st ? poll.st.i : null,
		tps: poll.st ? poll.st.tps : null,
		elapsed_ms: poll.st ? poll.st.elapsed_ms : null,
		best,
		board: board ? board.board : null,
		loop_error: poll.st ? poll.st.error : null,
		poll_error: poll.pollError,
		applied,
		exported,
		warnings: targets.warnings,
		next_steps: nextSteps,
		note: "声明式搜索：本 op 生成 spec 后跑 Blender 侧内环（bpy.app.timers，只在 GUI 会话有效）；内环结束时场景停在最后一次迭代，已按 restore 口径处理",
	};
}
