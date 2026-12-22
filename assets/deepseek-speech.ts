import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { synthesizeSpeech, transcribeAudio } from "./deepseek-speech.mjs";

function configuredBaseUrl() {
	return process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
}

function configuredKey() {
	return process.env.DEEPSEEK_API_KEY || "";
}

function failure(error: unknown) {
	return [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }];
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "deepseek_tts",
		label: "DeepSeek TTS",
		description: "Convert text to speech audio using the configured DeepSeek TTS API.",
		parameters: Type.Object({
			text: Type.String({ minLength: 1, description: "Text to synthesize, up to 10,000 characters." }),
			output_path: Type.Optional(Type.String({ description: "New local output file path; existing files are never overwritten." })),
			voice_id: Type.Optional(Type.Union([Type.Literal("stella"), Type.Literal("tide")])),
			format: Type.Optional(Type.Union([Type.Literal("wav"), Type.Literal("pcm")])),
			filter_markdown: Type.Optional(Type.Boolean()),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await synthesizeSpeech({
					text: params.text,
					outputPath: params.output_path,
					voiceId: params.voice_id,
					format: params.format,
					filterMarkdown: params.filter_markdown,
					apiKey: configuredKey(),
					baseUrl: configuredBaseUrl(),
					signal,
				});
				return { content: [{ type: "text", text: `Audio saved to ${result.path} (${result.bytes} bytes, ${result.contentType}).` }] };
			} catch (error) {
				return { content: failure(error), isError: true };
			}
		},
	});

	pi.registerTool({
		name: "deepseek_asr",
		label: "DeepSeek ASR",
		description: "Transcribe a local 16-bit PCM WAV or Ogg Opus file with DeepSeek ASR; maximum 8 MiB and 120 seconds.",
		parameters: Type.Object({
			file_path: Type.String({ minLength: 1, description: "Local WAV or Ogg Opus audio file." }),
		}),
		async execute(_toolCallId, params, _signal) {
			try {
				const result = await transcribeAudio({ filePath: params.file_path, apiKey: configuredKey(), baseUrl: configuredBaseUrl() });
				return { content: [{ type: "text", text: result.text }], details: { requestId: result.requestId, durationMs: result.durationMs } };
			} catch (error) {
				return { content: failure(error), isError: true };
			}
		},
	});
}
