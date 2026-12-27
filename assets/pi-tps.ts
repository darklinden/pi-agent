/**
 * Token speed status line.
 *
 * Shows output throughput in the footer's extension status row. While a
 * response streams the value is a rough estimate from streamed delta
 * characters; at message end it is replaced by usage.output / generation time.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "tps";
const CHARS_PER_TOKEN = 4;

export default function (pi: ExtensionAPI) {
	let startedAt = 0;
	let firstTokenAt = 0;
	let streamedChars = 0;
	let timer: ReturnType<typeof setInterval> | undefined;

	function clearTimer() {
		if (timer) clearInterval(timer);
		timer = undefined;
	}

	function show(ctx: any, text?: string) {
		ctx.ui.setStatus(STATUS_KEY, text ? ctx.ui.theme.fg("dim", text) : undefined);
	}

	pi.on("session_start", async (_event, ctx) => {
		clearTimer();
		show(ctx);
	});

	pi.on("message_start", async (event, ctx) => {
		if (event.message.role !== "assistant") return;
		clearTimer();
		startedAt = Date.now();
		firstTokenAt = 0;
		streamedChars = 0;
		show(ctx);
		timer = setInterval(() => {
			const from = firstTokenAt || startedAt;
			const secs = (Date.now() - from) / 1000;
			const tokens = streamedChars / CHARS_PER_TOKEN;
			if (secs > 0.5 && tokens > 0) show(ctx, `${(tokens / secs).toFixed(1)} tk/s`);
		}, 200);
	});

	pi.on("message_update", async (event) => {
		const streamEvent = event.assistantMessageEvent;
		if (
			streamEvent.type === "text_delta" ||
			streamEvent.type === "thinking_delta" ||
			streamEvent.type === "toolcall_delta"
		) {
			if (!firstTokenAt) firstTokenAt = Date.now();
			streamedChars += streamEvent.delta.length;
		}
	});

	pi.on("message_end", async (event, ctx) => {
		if (event.message.role !== "assistant") return;
		clearTimer();
		const end = Date.now();
		const from = firstTokenAt || startedAt;
		const secs = (end - from) / 1000;
		const output = event.message.usage?.output ?? 0;
		if (output > 0 && secs > 0.05) show(ctx, `${(output / secs).toFixed(1)} tk/s`);
		else show(ctx);
		startedAt = 0;
		firstTokenAt = 0;
		streamedChars = 0;
	});
}
