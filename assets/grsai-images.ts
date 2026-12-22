import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_GRSAI_BASE_URL, DEFAULT_GRSAI_MODEL, editImage, generateImage } from "./grsai-images.mjs";

function configuredBaseUrl() {
	return process.env.GRSAI_BASE_URL || DEFAULT_GRSAI_BASE_URL;
}

function configuredKey() {
	return process.env.GRSAI_API_KEY || "";
}

function failure(error: unknown) {
	return [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }];
}

function savedText(result: { artifacts: Array<{ path: string; bytes: number; mimeType: string }> }) {
	return result.artifacts.map((artifact) => `Image saved to ${artifact.path} (${artifact.bytes} bytes, ${artifact.mimeType}).`).join("\n");
}

const sharedParameters = {
	prompt: Type.String({ minLength: 1, description: "Text instruction for generating or editing the image." }),
	model: Type.Optional(
		Type.Union(
			[
				Type.Literal("nano-banana"),
				Type.Literal("nano-banana-fast"),
				Type.Literal("nano-banana-2"),
				Type.Literal("nano-banana-2-cl"),
				Type.Literal("nano-banana-2-2k-cl"),
				Type.Literal("nano-banana-2-4k-cl"),
				Type.Literal("nano-banana-2.1"),
				Type.Literal("nano-banana-pro"),
				Type.Literal("nano-banana-pro-vt"),
				Type.Literal("nano-banana-pro-cl"),
				Type.Literal("nano-banana-pro-vip"),
				Type.Literal("nano-banana-pro-4k-vip"),
				Type.Literal("nano-banana-3"),
				Type.Literal("gpt-image-2"),
				Type.Literal("gpt-image-2-vip"),
				Type.Literal("gpt-image-2.5"),
				Type.Literal("gpt-image-2.5-flare"),
				Type.Literal("gpt-image-2.5-sunburst"),
				Type.Literal("gpt-image-2.6"),
				Type.Literal("gpt-image-2.6-flare"),
				Type.Literal("gpt-image-2.6-sunburst"),
			],
			{ description: `GrsAI image model; defaults to ${DEFAULT_GRSAI_MODEL}.` },
		),
	),
	aspect_ratio: Type.Optional(Type.String({ description: "Model-specific ratio: a documented colon ratio, auto where supported, or a pixel size such as 1024x1024 for eligible GPT Image models." })),
	image_size: Type.Optional(Type.Union([Type.Literal("1K"), Type.Literal("2K"), Type.Literal("4K")], { description: "Nano Banana output size only." })),
	quality: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("low"), Type.Literal("medium"), Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max")], { description: "GPT Image quality when supported by the selected model." })),
	background: Type.Optional(Type.Literal("transparent", { description: "GPT Image transparent background." })),
	output_format: Type.Optional(Type.Union([Type.Literal("png"), Type.Literal("gif"), Type.Literal("svg")], { description: "GPT Image output format when supported by the selected model." })),
	output_path: Type.Optional(Type.String({ description: "New workspace-relative output path with a matching image extension; existing files are never overwritten." })),
};

export default function (pi: ExtensionAPI) {
	if (!configuredKey().trim()) return;

	pi.registerTool({
		name: "grsai_image_generate",
		label: "GrsAI Image Generate",
		description: "Generate one or more images with GrsAI Nano Banana or GPT Image models using an asynchronous task. Saves validated new artifacts inside the current workspace without overwriting existing files.",
		parameters: Type.Object(sharedParameters),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await generateImage({
					prompt: params.prompt,
					model: params.model ?? DEFAULT_GRSAI_MODEL,
					aspectRatio: params.aspect_ratio,
					imageSize: params.image_size,
					quality: params.quality,
					background: params.background,
					outputFormat: params.output_format,
					outputPath: params.output_path,
					workspaceRoot: process.cwd(),
					apiKey: configuredKey(),
					baseUrl: configuredBaseUrl(),
					signal,
				});
				return { content: [{ type: "text", text: savedText(result) }], details: { taskId: result.taskId, model: result.model, paths: result.paths, artifacts: result.artifacts } };
			} catch (error) {
				return { content: failure(error), details: undefined, isError: true };
			}
		},
	});

	pi.registerTool({
		name: "grsai_image_edit",
		label: "GrsAI Image Edit",
		description: "Edit images from ordered local workspace references or HTTPS image URLs with a prompt using GrsAI Nano Banana or GPT Image models. Source files stay unchanged and validated outputs are saved as new workspace artifacts.",
		parameters: Type.Object({
			...sharedParameters,
			source_images: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 16, description: "Ordered references: workspace-relative or absolute files inside the current workspace (PNG, JPEG, WebP or GIF), or HTTPS/loopback HTTP URLs." }),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await editImage({
					prompt: params.prompt,
					model: params.model ?? DEFAULT_GRSAI_MODEL,
					aspectRatio: params.aspect_ratio,
					imageSize: params.image_size,
					quality: params.quality,
					background: params.background,
					outputFormat: params.output_format,
					sourceImages: params.source_images,
					outputPath: params.output_path,
					workspaceRoot: process.cwd(),
					apiKey: configuredKey(),
					baseUrl: configuredBaseUrl(),
					signal,
				});
				return { content: [{ type: "text", text: savedText(result) }], details: { taskId: result.taskId, model: result.model, paths: result.paths, artifacts: result.artifacts } };
			} catch (error) {
				return { content: failure(error), details: undefined, isError: true };
			}
		},
	});
}
