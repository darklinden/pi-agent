import os from "node:os";

export const VIRTUAL_GUI_DEFAULT_MAX = 4;
export const VIRTUAL_GUI_LOW_RESOURCE_MAX = 2;
export const VIRTUAL_GUI_MAX_CEILING = 16;
export const LOW_RESOURCE_TOTAL_MEM_BYTES = 16 * 1024 ** 3;
export const LOW_RESOURCE_FREE_MEM_BYTES = 4 * 1024 ** 3;

export function clampVirtualGuiLimit(value, fallback) {
	const n = Number(value);
	if (!Number.isFinite(n) || n < 1) return fallback;
	return Math.min(VIRTUAL_GUI_MAX_CEILING, Math.max(1, Math.floor(n)));
}

export function resolveVirtualGuiLimits(input = {}) {
	const configured = clampVirtualGuiLimit(
		input.env?.PIA_BLENDER_VIRTUAL_GUI_MAX,
		clampVirtualGuiLimit(input.configured, VIRTUAL_GUI_DEFAULT_MAX),
	);
	const total = Number(input.totalMemBytes ?? 0) || 0;
	const free = Number(input.freeMemBytes ?? 0) || 0;
	const lowMemory = (total > 0 && total < LOW_RESOURCE_TOTAL_MEM_BYTES) || (free > 0 && free < LOW_RESOURCE_FREE_MEM_BYTES);
	return {
		limit: lowMemory ? Math.min(configured, VIRTUAL_GUI_LOW_RESOURCE_MAX) : configured,
		configured,
		low_resource: lowMemory,
		reason: lowMemory ? "low_memory" : "configured",
		total_mem_bytes: total,
		free_mem_bytes: free,
	};
}

export function systemVirtualGuiLimits(configured, env = process.env) {
	return resolveVirtualGuiLimits({
		configured,
		env,
		totalMemBytes: os.totalmem(),
		freeMemBytes: os.freemem(),
	});
}
