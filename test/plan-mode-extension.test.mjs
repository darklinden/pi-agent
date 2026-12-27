import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	allStepsComplete,
	extractDoneSteps,
	extractTodoItems,
	isSafeCommand,
	markCompletedSteps,
} from "../assets/plan-mode/utils.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const UPSTREAM_FILES = {
	"index.ts": ["89d73196ee20a71c1e43fd4a75f1e2fc4c3e1a5942e3cd2853977d411545e190", 13203],
	"utils.ts": ["142458bf1fce6848b248987a183d2311096291bc0a8ea6141e31ff3ca050e48e", 5549],
	"README.md": ["1ff8d611b8fbafef4ca1e3dbc72136fbcc166461b69f859b5e961b15147bff39", 2009],
	"LICENSE": ["4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7", 1069],
};

test("vendored plan-mode example keeps the upstream Pi 1.12.0 bytes", () => {
	for (const [name, [expected, bytes]] of Object.entries(UPSTREAM_FILES)) {
		const content = readFileSync(join(ROOT, "assets/plan-mode", name));
		assert.equal(content.length, bytes, `${name} byte count`);
		assert.equal(createHash("sha256").update(content).digest("hex"), expected, `${name} SHA-256`);
	}
});

test("official plan-mode helper classifies read-only shell commands and mutations", () => {
	for (const command of ["ls -la", "git status", "git diff --stat", "rg TODO src", "npm ls", "cat README.md"]) {
		assert.equal(isSafeCommand(command), true, command);
	}
	for (const command of ["rm -rf build", "git commit -m x", "npm install left-pad", "printf x > out.txt", "sudo ls", "unknown-command"]) {
		assert.equal(isSafeCommand(command), false, command);
	}
});

test("official plan-mode helper extracts and tracks Plan steps and DONE markers", () => {
	const message = "Investigation notes\n\nPlan:\n1. Inspect the launcher mounts\n2. Replace the plan-mode source\n3. Verify the offline smoke checks\n\n[DONE:1]";
	const items = extractTodoItems(message);
	assert.deepEqual(
		items.map((item) => [item.step, item.text]),
		[
			[1, "Inspect the launcher mounts"],
			[2, "Replace the plan-mode source"],
			[3, "Offline smoke checks"],
		],
	);
	assert.deepEqual(extractDoneSteps("[DONE:1] Step 2 is complete"), [1, 2]);
	assert.equal(markCompletedSteps("[DONE:1] [DONE:3]", items), 2);
	assert.deepEqual(
		items.map((item) => item.completed),
		[true, false, true],
	);
	assert.equal(allStepsComplete("All steps complete."), true);
	assert.equal(allStepsComplete("Every step is finished."), true);
	assert.equal(allStepsComplete("The plan is done."), true);
	assert.equal(allStepsComplete("Step 2 is not done."), false);
});
