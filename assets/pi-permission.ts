/**
 * pi-agent permission extension — the deny/ask rule table on pi's tool pipeline.
 *
 * Why this shape: pi has no per-tool approval prompt ("it does not ask for
 * approval before every tool call", pi's docs/security.md). The only runtime
 * seam is the `tool_call` hook, which can mutate `event.input` or return
 * `{ block: true, reason }`. So the policy layer that DSH gets from a plugin is
 * an extension here, and the rules stay a tracked data file.
 *
 * The evaluator is not reimplemented: `third-party/pi-permission-rules` (submodule,
 * MIT) supplies `parseRules`/`evaluate`, the code this suite inherited from
 * dsh-permission-rules. Only the glue below is pi-specific.
 *
 * Contract with bin/pi-agent (all optional; defaults are relative to this file):
 *   PIA_PERMISSION_ENGINE  path to lib/rules.js
 *   PIA_PERMISSION_RULES   path to the JSON rule table
 *
 * Failure direction: a rule table that cannot be loaded or compiled must not
 * silently disarm the policy. Tools in FAIL_CLOSED (below) are blocked with the
 * reason naming the fix; the other tools still run, so the session stays
 * diagnosable. `PIA_PERMISSION=off` (launcher side) is the documented way
 * to boot without this extension at all.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Tools whose effects or whose secret reach the fail-closed path refuses when the
 * table is unusable: the effectful ones, plus the readers that could pull a
 * credential into the transcript (no-secret-read would normally stop them).
 */
const FAIL_CLOSED = new Set(["bash", "write", "edit", "powershell", "read", "grep"]);

/** Directory of this file, used only as a fallback when the launcher sets no env. */
const HERE = (() => {
	try {
		return dirname(fileURLToPath(import.meta.url));
	} catch {
		return process.cwd();
	}
})();

type Verdict = {
	action: "deny" | "ask";
	ruleId: string;
	reason: string;
	code: string;
	oversize?: boolean;
	surfaceBytes?: number;
	limitBytes?: number;
};

type Engine = {
	parseRules: (config: unknown) => { rules: unknown[] };
	evaluate: (
		ruleSet: { rules: unknown[] },
		exec: { name?: string; arguments?: unknown },
		options?: { denyOnly?: boolean },
	) => Verdict | undefined;
};

type Loaded = { evaluate: Engine["evaluate"]; ruleSet: { rules: unknown[] }; rulesPath: string };

/** Render the arguments under review, short enough for a dialog title. */
function preview(input: unknown): string {
	let text: string;
	try {
		text = JSON.stringify(input);
	} catch {
		text = String(input);
	}
	if (text === undefined) text = String(input);
	return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

export default function (pi: ExtensionAPI) {
	let ready: Promise<Loaded> | undefined;
	let failure: string | undefined;
	let notified = false;

	/**
	 * The two paths the policy lives at. Empty means "not set": `'' ?? fallback`
	 * would otherwise hand an empty path to the loader while the launcher's `:-`
	 * had already used its default.
	 */
	const paths = () => {
		const engine = (process.env.PIA_PERMISSION_ENGINE ?? "").trim();
		const rules = (process.env.PIA_PERMISSION_RULES ?? "").trim();
		return {
			enginePath: engine || resolve(HERE, "../third-party/pi-permission-rules/lib/rules.js"),
			rulesPath: rules || resolve(HERE, "permission-rules.json"),
		};
	};

	const load = (): Promise<Loaded> => {
		ready ??= (async () => {
			const { enginePath, rulesPath } = paths();

			// Dynamic, absolute import: it does not depend on how the extension
			// loader resolved this file, and it lets an operator point the engine
			// at another checkout.
			const engine = (await import(pathToFileURL(enginePath).href)) as Engine;
			const config: unknown = JSON.parse(readFileSync(rulesPath, "utf8"));
			const ruleSet = engine.parseRules(config);
			return { evaluate: engine.evaluate, ruleSet, rulesPath };
		})();
		return ready;
	};

	pi.on("tool_call", async (event, ctx) => {
		let loaded: Loaded;
		try {
			loaded = await load();
		} catch (error) {
			failure ??= error instanceof Error ? error.message : String(error);
			if (!notified) {
				notified = true;
				ctx.ui.notify(`pi-agent permission rules unavailable: ${failure}`, "error");
			}
			if (FAIL_CLOSED.has(event.toolName)) {
				const { enginePath, rulesPath } = paths();
				return {
					block: true,
					reason:
						`pi-agent: the permission rule table could not be loaded (${failure}). ` +
						`${event.toolName} is blocked until it is fixed; bash, read, grep, write, edit and powershell are refused, ` +
						"so the session can say what is wrong but cannot touch the machine. " +
						`Rules: ${rulesPath}; engine: ${enginePath}. ` +
						"Restore them, or launch with PIA_PERMISSION=off.",
				};
			}
			return undefined;
		}

		const verdict = loaded.evaluate(loaded.ruleSet, {
			name: event.toolName,
			arguments: event.input,
		});
		if (verdict === undefined) return undefined;

		if (verdict.action === "deny") {
			const size = verdict.oversize
				? ` (surface ${verdict.surfaceBytes} bytes exceeds the ${verdict.limitBytes}-byte cap)`
				: "";
			return {
				block: true,
				reason: `pi-agent: ${verdict.reason} [rule ${verdict.ruleId}${size}]`,
			};
		}

		// ask: a human decides, but only where a human can. Without a UI the
		// safe direction is refusal, not silent approval.
		if (!ctx.hasUI) {
			return {
				block: true,
				reason: `pi-agent: needs approval but no interactive UI is available: ${verdict.reason} [rule ${verdict.ruleId}]`,
			};
		}

		const choice = await ctx.ui.select(
			`⚠ ${verdict.reason}\n\n${preview(event.input)}\n\nAllow this call?`,
			["Deny", "Allow once"],
		);
		if (choice !== "Allow once") {
			return {
				block: true,
				reason: `pi-agent: not approved: ${verdict.reason} [rule ${verdict.ruleId}]`,
			};
		}
		return undefined;
	});
}
