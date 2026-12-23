import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { UnityError, createUnityPrimitive, inspectUnityScene, unityProjectStatus } from "./unity.mjs";

function success(text: string, details: unknown) {
	return { content: [{ type: "text" as const, text }], details };
}

function failure(error: unknown) {
	const code = error instanceof UnityError ? error.code : "unity_error";
	const message = error instanceof Error ? error.message : String(error);
	return { content: [{ type: "text" as const, text: `Unity error (${code}): ${message}` }], details: { code }, isError: true };
}

const projectParameter = Type.Optional(Type.String({ description: "Unity project directory relative to the workspace, or an absolute path contained by the workspace. Defaults to the workspace root." }));

export default function (pi: ExtensionAPI) {
	const workspaceRoot = process.cwd();

	pi.registerTool({
		name: "unity_project_status",
		label: "Unity Project Status",
		description: "Check that the installed Unity Editor version, a valid workspace-contained Unity project and the PiAgent editor bridge are ready. Does not launch the Editor.",
		parameters: Type.Object({ project_path: projectParameter }),
		async execute(_toolCallId, params) {
			try {
				const result = unityProjectStatus({ workspaceRoot, projectPath: params.project_path ?? "." });
				return success(`Unity ready: Editor ${result.editorVersion}, project ${result.projectVersion}, bridge installed.`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "unity_scene_info",
		label: "Unity Scene Info",
		description: "Inspect the object hierarchy of an existing Assets/.../*.unity scene using a real isolated Unity Editor batch process. Read-only.",
		parameters: Type.Object({
			project_path: projectParameter,
			scene_path: Type.String({ minLength: 1, description: "Existing normalized project-relative Assets/.../*.unity path." }),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const options = { workspaceRoot, projectPath: params.project_path ?? ".", scenePath: params.scene_path, signal };
				const result = await inspectUnityScene(options);
				const lines = (result.objects ?? []).map((object: { name: string; type: string }) => `${object.name} (${object.type})`);
				return success(`Unity scene ${result.scene} has ${lines.length} objects${lines.length ? `: ${lines.join(", ")}` : "."}`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});

	pi.registerTool({
		name: "unity_create_primitive",
		label: "Unity Create Primitive",
		description: "Using a real isolated Unity Editor batch process, create one uniquely named built-in primitive in an existing or new Assets/.../*.unity scene and save it. Rejects duplicate names and version mismatches; never executes arbitrary C# or shell input.",
		parameters: Type.Object({
			project_path: projectParameter,
			scene_path: Type.String({ minLength: 1, description: "Normalized project-relative Assets/.../*.unity path. A missing scene file is created on save." }),
			primitive: Type.Union([Type.Literal("CUBE"), Type.Literal("SPHERE"), Type.Literal("CAPSULE"), Type.Literal("CYLINDER"), Type.Literal("PLANE"), Type.Literal("QUAD")], { description: "Built-in Unity primitive type." }),
			name: Type.String({ minLength: 1, maxLength: 64, description: "Unique object name using letters, digits, spaces, dots, underscores or hyphens." }),
			position: Type.Optional(Type.Array(Type.Number(), { minItems: 3, maxItems: 3, description: "World XYZ position in Unity units." })),
			scale: Type.Optional(Type.Array(Type.Number(), { minItems: 3, maxItems: 3, description: "Positive local XYZ scale factors." })),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const options = {
					workspaceRoot,
					projectPath: params.project_path ?? ".",
					scenePath: params.scene_path,
					primitive: params.primitive,
					name: params.name,
					position: params.position,
					scale: params.scale,
					signal,
				};
				const result = await createUnityPrimitive(options);
				return success(`Created Unity primitive '${result.objectName}' (${result.objectType}) in ${result.scene} and saved the scene.`, result);
			} catch (error) {
				return failure(error);
			}
		},
	});
}
