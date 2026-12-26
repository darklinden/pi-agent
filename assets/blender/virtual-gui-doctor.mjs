function indentLines(text, prefix) {
	return String(text || "").trimEnd().split(/\r?\n/).filter(Boolean).map((line) => `${prefix}${line}`);
}

function planOutcome(result) {
	if (!result || typeof result !== "object") return { detail: "installer returned no result", ok: false };
	const parts = [];
	if (result.ok === true) parts.push(`ok${result.code !== null && result.code !== undefined ? ` (exit ${result.code})` : ""}`);
	else {
		parts.push("failed");
		if (result.code !== null && result.code !== undefined) parts.push(`(exit ${result.code})`);
		if (result.error) parts.push(`· ${result.error}`);
	}
	return { detail: parts.join(" "), ok: result.ok === true };
}

export async function runVirtualGuiDoctorFix({ report, refresh, runPlan }) {
	const virtualGui = report?.virtualGui;
	const plans = Array.isArray(virtualGui?.installPlans) ? virtualGui.installPlans : [];
	if (plans.length === 0) {
		return {
			ok: false,
			kind: "error",
			text: "pi-blender doctor --fix: no virtual-gui install plan is available. Run /blender doctor to inspect the platform prerequisites; no changes were made.",
			installResults: [],
		};
	}
	const missing = plans.filter((plan) => !plan.ok);
	if (missing.length === 0) {
		if (virtualGui?.ready !== true) {
			const stillMissing = Array.isArray(virtualGui?.missing) && virtualGui.missing.length ? `; missing: ${virtualGui.missing.join(", ")}` : "";
			return {
				ok: false,
				kind: "error",
				text: `pi-blender doctor --fix: virtual-gui prerequisites are already installed, but virtual-gui is not ready (reason: ${String(virtualGui?.reason || "unknown")}${stillMissing}). No supported install plan ran and no changes were made. Run /blender doctor for the fix; on Linux enable features.virtualGui=on or PIA_BLENDER_VIRTUAL_GUI=on after prerequisites are ready.`,
				installResults: [],
			};
		}
		return {
			ok: true,
			kind: "success",
			text: "pi-blender doctor --fix: virtual-gui prerequisites are already installed; nothing to install and no changes were made.",
			installResults: [],
		};
	}
	const lines = [`pi-blender doctor --fix · virtual-gui prerequisites for ${String(virtualGui.platform || "unknown")}`];
	const installResults = [];
	let ran = false;
	for (const plan of missing) {
		lines.push(`- ${String(plan.label || plan.id)} (${String(plan.id)})${plan.needsRoot ? " · needs root/admin" : ""}`);
		if (plan.supported === true && Array.isArray(plan.oneClick) && plan.oneClick.length > 0) {
			lines.push(`  one-click: ${plan.oneClick.map(String).join(" ")}`);
			ran = true;
			let result;
			try {
				result = await runPlan(plan);
			} catch (error) {
				result = { ok: false, code: null, stdout: "", stderr: "", error: String(error?.message || error) };
			}
			installResults.push({ id: plan.id, plan, result });
			const outcome = planOutcome(result);
			lines.push(`  result: ${outcome.detail}`);
			if (result?.stderr) lines.push(...indentLines(result.stderr, "  stderr: "));
			if (!outcome.ok && !result?.stderr && result?.stdout) lines.push(...indentLines(result.stdout, "  stdout: "));
		} else {
			lines.push(`  manual${plan.needsRoot ? " (needs root/admin)" : ""}: ${String(plan.reason || "install this prerequisite manually")}`);
			if (plan.command) lines.push(`  command: ${String(plan.command)}`);
			for (const step of Array.isArray(plan.steps) ? plan.steps : []) {
				if (step?.description) lines.push(`  step: ${String(step.description)}`);
				if (step?.command && step.command !== plan.command) lines.push(`    ${String(step.command)}`);
			}
		}
	}
	if (!ran) {
		lines.push("No supported one-click prerequisite ran; no changes were made. Run the manual commands above, then /blender doctor --fix again.");
		return { ok: false, kind: "error", text: lines.join("\n"), installResults };
	}
	let after;
	try {
		after = await refresh();
	} catch (error) {
		lines.push(`Re-check failed after the installer ran: ${String(error?.message || error)}. Installation is not confirmed; inspect the output above.`);
		return { ok: false, kind: "error", text: lines.join("\n"), installResults, report: null };
	}
	const current = after?.virtualGui || {};
	const stillMissing = Array.isArray(current.missing) ? current.missing : [];
	if (current.ready === true) {
		lines.push("recheck: virtual-gui is ready; all required prerequisites are present.");
		return { ok: true, kind: "success", text: lines.join("\n"), installResults, report: after };
	}
	lines.push(`recheck: virtual-gui is NOT ready (reason: ${String(current.reason || "unknown")}${stillMissing.length ? `; missing: ${stillMissing.join(", ")}` : ""}).`);
	lines.push("Installation is not confirmed; the raw installer output above is preserved. Install any manual prerequisites shown and run /blender doctor --fix again.");
	return { ok: false, kind: "error", text: lines.join("\n"), installResults, report: after };
}
