#!/usr/bin/env node
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { collectInstallation } from "../assets/check-installation.mjs";

const args = process.argv.slice(2);
if (args.includes("--help")) {
		console.log("Usage: node bin/pi-agent-check.mjs [--json]\nRead-only presence checks. No downloads, updates, configuration writes or .env reads.");
		console.log("PowerShell session entry: bin/pi-agent.ps1");
		console.log("DeepSeek speech tools: assets/deepseek-speech.ts");
} else if (args.some((arg) => arg !== "--json")) {
	console.error("Usage: node bin/pi-agent-check.mjs [--json]");
	process.exitCode = 2;
} else {
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	const report = collectInstallation(root);
	if (args.includes("--json")) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		console.log(`Platform: ${report.platform}`);
		for (const check of report.checks) {
			console.log(`${check.state}: ${check.id}${check.required ? "" : " (optional)"}`);
		}
		for (const limitation of report.limitations) console.log(`Note: ${limitation}`);
	}
	process.exitCode = report.ok ? 0 : 1;
}
