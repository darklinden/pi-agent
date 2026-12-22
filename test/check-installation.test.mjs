import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildReport, collectInstallation } from "../assets/check-installation.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const command = join(root, "bin/pi-agent-check.mjs");
const input = {
	platform: "linux",
	commands: { node: true, pi: true, git: true, zsh: true },
	files: { "assets/pi-permission.ts": true, "third-party/pi-permission-rules/lib/rules.js": true },
};

test("required missing components fail the report", () => {
	assert.equal(buildReport(input).ok, true);
	assert.equal(buildReport({ ...input, commands: { ...input.commands, pi: false } }).ok, false);
	assert.equal(buildReport({ ...input, files: { ...input.files, "third-party/pi-permission-rules/lib/rules.js": false } }).ok, false);
});

test("optional modes do not imply core installation failure", () => {
	const report = buildReport({ ...input, files: { ...input.files, "third-party/picc-permission-modes/index.ts": false } });
	assert.equal(report.ok, true);
	assert.equal(report.checks.at(-1).required, false);
});

test("Windows presence checks mark runtime acceptance pending", () => {
	const windowsFiles = { ...input.files, "bin/pi-agent.ps1": true };
	const report = buildReport({ ...input, platform: "win32", commands: { ...input.commands, zsh: false }, files: windowsFiles });
	assert.equal(report.ok, true);
	assert.ok(report.limitations.some((text) => text.includes("runtime acceptance is pending")));
	assert.equal(buildReport({ ...input, platform: "win32", commands: { ...input.commands, zsh: false }, files: { ...windowsFiles, "bin/pi-agent.ps1": false } }).ok, false);
});

test("collection does not need configuration or a populated PATH", () => {
	const report = collectInstallation(root, { PATH: "", PIA_AUTH_TOKEN: "synthetic-secret" });
	assert.equal(report.ok, false);
	assert.ok(report.checks.filter((check) => check.id.startsWith("command:")).every((check) => check.state === "missing"));
	assert.ok(!JSON.stringify(report).includes("synthetic-secret"));
});

test("CLI help and argument errors are explicit", () => {
	assert.match(execFileSync(process.execPath, [command, "--help"], { encoding: "utf8" }), /Read-only presence checks/);
	assert.equal(spawnSync(process.execPath, [command, "--unknown"]).status, 2);
});

test("CLI JSON has a machine-readable report and consistent exit status", () => {
	const result = spawnSync(process.execPath, [command, "--json"], { encoding: "utf8" });
	const report = JSON.parse(result.stdout);
	assert.equal(result.status, report.ok ? 0 : 1);
	assert.ok(Array.isArray(report.checks));
});
