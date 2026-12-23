import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PhotocraftAdapter, PhotocraftError } from "./photocraft.mjs";

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function success(text: string, details: unknown) {
	return { content: [{ type: "text" as const, text }], details };
}

function failure(error: unknown) {
	const code = error instanceof PhotocraftError ? error.code : "photocraft_error";
	return { content: [{ type: "text" as const, text: `PhotoCraft error (${code}): ${errorMessage(error)}` }], details: { code }, isError: true };
}

function workspaceFrom(context: { cwd?: string } | undefined) {
	return typeof context?.cwd === "string" && context.cwd.trim() !== "" ? context.cwd : process.cwd();
}

async function withAdapter<T>(context: { cwd?: string } | undefined, action: (adapter: PhotocraftAdapter) => Promise<T>) {
	const adapter = new PhotocraftAdapter({ workspaceRoot: workspaceFrom(context), env: process.env });
	try {
		return await action(adapter);
	} finally {
		await adapter.close();
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "photocraft_status",
		label: "PhotoCraft Status",
		description: "Check whether the separately prepared official photocraft-cli 0.24.6 is available for this workspace. Reports the resolved executable and supported flattened inspect/export operations. Never downloads or installs anything.",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, context) {
			try {
				const adapter = new PhotocraftAdapter({ workspaceRoot: workspaceFrom(context), env: process.env });
				const status = adapter.status();
				return success(`PhotoCraft ${status.version} is available at ${status.executable}. Operations: inspect, export (new png/jpg/jpeg/webp only).`, status);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "photocraft_inspect",
		label: "PhotoCraft Inspect",
		description: "Open one existing regular image/document inside the workspace through official photocraft-cli headless stdio MCP, read its document metadata/layers, and close it without saving. Read-only for workspace files; accepts no symlink inputs or arbitrary engine commands.",
		parameters: Type.Object({ input_path: Type.String({ minLength: 1, description: "Existing regular file inside the workspace, relative to the session cwd." }) }),
		async execute(_toolCallId, params, signal, _onUpdate, context) {
			try {
				const result = await withAdapter(context, (adapter) => adapter.inspect({ inputPath: params.input_path, signal }));
				return success(`Inspected ${result.input} with PhotoCraft headless MCP; document was closed without saving.`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "photocraft_export",
		label: "PhotoCraft Export",
		description: "Export an existing workspace image/document as a NEW flattened file using official photocraft-cli headless stdio MCP. Input is read-only, output must be a non-existing png/jpg/jpeg/webp path inside the workspace. Refuses symlinks, traversal and overwrites; never exposes arbitrary command_run or downloads clients.",
		parameters: Type.Object({
			input_path: Type.String({ minLength: 1, description: "Existing regular source file inside the workspace." }),
			output_path: Type.String({ minLength: 1, description: "New flattened export path inside the workspace with png/jpg/jpeg/webp extension." }),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, context) {
			try {
				const result = await withAdapter(context, (adapter) => adapter.exportImage({ inputPath: params.input_path, outputPath: params.output_path, signal }));
				return success(`PhotoCraft exported ${result.input} to new file ${result.output}. Warnings: ${result.saved?.warnings?.length ?? 0}.`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});
}
