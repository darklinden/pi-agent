import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	PurgeError,
	applyCommunityPrune,
	createCommunityPrunePlan,
	inspectCommunityBackups,
} from "./purge.mjs";

const KEEP_LATEST = Type.Optional(Type.Number({ minimum: 0, maximum: 100, description: "Number of newest owned snapshots to retain; defaults to 5." }));

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function success(text: string, details: unknown) {
	return { content: [{ type: "text" as const, text }], details };
}

function failure(error: unknown, extra: Record<string, unknown> = {}) {
	const code = error instanceof PurgeError ? error.code : "purge_error";
	return { content: [{ type: "text" as const, text: `Community backup error (${code}): ${errorMessage(error)}` }], details: { code, ...extra }, isError: true };
}

function backupRoot() {
	const root = process.env.PIA_COMMUNITY_BACKUP_DIR?.trim();
	if (!root) {
		throw new PurgeError("unconfigured", "Community backup maintenance is unconfigured. Set PIA_COMMUNITY_BACKUP_DIR to the directory holding owned snapshots.");
	}
	return root;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "community_backups_usage",
		label: "Community Backups Usage",
		description: "Report only repository-owned marked community snapshots under PIA_COMMUNITY_BACKUP_DIR and their total bytes. Read-only; ignores unrelated directories, files and links.",
		parameters: Type.Object({}),
		async execute() {
			try {
				const result = inspectCommunityBackups({ backupRoot: backupRoot() });
				return success(`Community backups: ${result.backups.length} owned snapshot(s), ${result.totalBytes} bytes total.`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "community_backups_plan_prune",
		label: "Community Backups Plan Prune",
		description: "Preview which old owned community snapshots would move to OS trash while retaining the newest N. Read-only; returns a plan-bound confirmation token. Present the plan to the user and wait for explicit approval before applying it.",
		parameters: Type.Object({ keep_latest: KEEP_LATEST }),
		async execute(_toolCallId, params) {
			try {
				const result = createCommunityPrunePlan({ backupRoot: backupRoot(), keepLatest: params.keep_latest });
				return success(`Prune plan: retain ${result.retained.length}, move ${result.remove.length} old owned snapshot(s) to OS trash. Confirmation required: ${result.confirmation}`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "community_backups_prune_apply",
		label: "Community Backups Prune Apply",
		description: "Move only the exact old owned snapshots from a previously shown prune plan to OS trash. Call only after the user explicitly confirms that plan. Refuses stale or mismatched confirmation tokens; cancellation stops before the next move and unrelated state is never touched.",
		parameters: Type.Object({
			confirmation: Type.String({ minLength: 1, description: "Exact confirmation token returned by community_backups_plan_prune." }),
			keep_latest: KEEP_LATEST,
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await applyCommunityPrune({
					backupRoot: backupRoot(),
					keepLatest: params.keep_latest,
					confirmation: params.confirmation,
					signal,
				});
				if (result.failed) {
					return failure(new PurgeError(result.failed.code, result.failed.message), result);
				}
				const text =
					result.status === "cancelled"
						? `Community backup prune cancelled: ${result.removed.length} moved to OS trash, ${result.remaining.length} left in place.`
						: `Community backup prune completed: ${result.removed.length} owned snapshot(s) moved to OS trash.`;
				return success(text, result);
			} catch (error) {
				return failure(error);
			}
		},
	});
}
