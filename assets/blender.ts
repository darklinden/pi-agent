import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BlenderAdapter, BlenderError } from "./blender.mjs";

function success(text: string, details: unknown) {
	return { content: [{ type: "text" as const, text }], details };
}

function failure(error: unknown) {
	const code = error instanceof BlenderError ? error.code : "blender_error";
	const message = error instanceof Error ? error.message : String(error);
	return { content: [{ type: "text" as const, text: `Blender error (${code}): ${message}` }], details: { code }, isError: true };
}

export default function (pi: ExtensionAPI) {
	const adapter = new BlenderAdapter({ workspaceRoot: process.cwd() });

	pi.on("session_shutdown", async () => {
		await adapter.close();
	});

	pi.registerTool({
		name: "blender_status",
		label: "Blender Status",
		description: "Report whether the installed Blender application and its isolated background bridge are ready.",
		parameters: Type.Object({}),
		async execute() {
			try {
				const result = await adapter.status();
				return success(`Blender ready: ${result.version} (${result.executable}).`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "blender_scene_info",
		label: "Blender Scene Info",
		description: "Inspect objects in this integration's disposable background Blender scene. Does not attach to or modify a user's open Blender window.",
		parameters: Type.Object({}),
		async execute() {
			try {
				const result = await adapter.sceneInfo();
				const lines = result.objects.map((object: { name: string; type: string }) => `${object.name} (${object.type})`);
				return success(`Blender scene ${result.scene || "(unnamed)"} has ${result.objects.length} objects${lines.length ? `: ${lines.join(", ")}` : "."}`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "blender_create_primitive",
		label: "Blender Create Primitive",
		description: "Create one named primitive mesh in the isolated disposable Blender scene. Use blender_save_scene to publish a new .blend artifact in the workspace.",
		parameters: Type.Object({
			primitive: Type.Union([Type.Literal("CUBE"), Type.Literal("SPHERE"), Type.Literal("CYLINDER"), Type.Literal("CONE"), Type.Literal("PLANE")], { description: "Primitive mesh type." }),
			name: Type.String({ minLength: 1, maxLength: 64, description: "Unique object name using letters, digits, spaces, dots, underscores or hyphens." }),
			location: Type.Optional(Type.Array(Type.Number(), { minItems: 3, maxItems: 3, description: "XYZ location in Blender units." })),
			scale: Type.Optional(Type.Array(Type.Number(), { minItems: 3, maxItems: 3, description: "Positive XYZ scale factors." })),
		}),
		async execute(_toolCallId, params) {
			try {
				const result = await adapter.createPrimitive({
					primitive: params.primitive,
					name: params.name,
					location: params.location,
					scale: params.scale,
				});
				return success(`Created ${result.object.primitive.toLowerCase()} '${result.object.name}' in the disposable Blender scene.`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "blender_save_scene",
		label: "Blender Save Scene",
		description: "Save the isolated disposable Blender scene as a new workspace-relative .blend artifact. Existing files are never overwritten.",
		parameters: Type.Object({
			output_path: Type.String({ minLength: 1, description: "New workspace-relative .blend path with existing parent directories." }),
		}),
		async execute(_toolCallId, params) {
			try {
				const result = await adapter.saveScene({ outputPath: params.output_path });
				return success(`Saved Blender scene to ${result.path} (${result.bytes} bytes).`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});
}
