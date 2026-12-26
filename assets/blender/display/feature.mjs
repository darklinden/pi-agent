export const VIRTUAL_GUI_V0_RELEASED = true;

export function parseVirtualGuiFeature(value) {
	const text = String(value ?? "").trim().toLowerCase();
	if (["off", "false", "0"].includes(text)) return "off";
	if (text === "auto") return "auto";
	if (["on", "true", "1", "preview"].includes(text)) return "on";
	return null;
}

export function resolveVirtualGuiFeature(input = {}) {
	const platform = String(input.platform || process.platform);
	const configured = String(input.configured ?? "").trim();
	const source = String(input.source || "config");
	if (configured !== "") {
		const parsed = parseVirtualGuiFeature(configured);
		if (!parsed) return { value: "off", source: `${source}:invalid` };
		if (platform !== "win32" && parsed === "auto") return { value: "off", source: `${source}:auto-is-windows-only` };
		return { value: parsed, source };
	}
	if (platform === "win32" && input.v0Released !== false) return { value: "auto", source: "default:v0" };
	return { value: "off", source: "default:non-windows" };
}
