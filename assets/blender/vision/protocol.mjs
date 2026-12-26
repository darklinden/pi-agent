import { errorMessage, isRecord } from "./json.mjs";

import {
  ALL_OPS,
  BUILTIN_OPS,
  IDLE_REAP_MS,
  MAX_FRAME_BYTES,
  MAX_RESTARTS_PER_WINDOW,
  PROTOCOL_VERSION,
  REQUEST_TIMEOUT_MS,
  RESTART_WINDOW_MS,
  SHUTDOWN_GRACE_MS,
  STAGES,
  VISION_ERROR_CODES,
  VISION_OPS,
} from "./protocol.generated.mjs";

export {
  ALL_OPS,
  BUILTIN_OPS,
  IDLE_REAP_MS,
  MAX_FRAME_BYTES,
  MAX_RESTARTS_PER_WINDOW,
  PROTOCOL_VERSION,
  REQUEST_TIMEOUT_MS,
  RESTART_WINDOW_MS,
  SHUTDOWN_GRACE_MS,
  STAGES,
  VISION_ERROR_CODES,
  VISION_OPS,
};

function isStage(value) {
  return typeof value === "string" && STAGES.includes(value);
}

export class VisionError extends Error {
  code;
  stage;
  fix;
  retryable;
  details;

  constructor(payload) {
    if (!isStage(payload?.stage)) {
      throw new Error("VisionError.stage must be one of " + STAGES.join(" | "));
    }
    if (typeof payload.code !== "string" || !payload.code) {
      throw new Error("VisionError.code must be a non-empty string");
    }
    super(String(payload.message || payload.code));
    this.name = "VisionError";
    this.code = payload.code;
    this.stage = payload.stage;
    this.fix = payload.fix;
    this.retryable = payload.retryable === true;
    this.details = payload.details;
  }

  static from(e) {
    if (e instanceof VisionError) return e;
    return new VisionError({
      code: "vision_worker_failed",
      stage: "vision",
      message: errorMessage(e),
      retryable: true,
    });
  }

  toPayload() {
    const payload = {
      code: this.code,
      stage: this.stage,
      message: this.message,
      retryable: this.retryable,
    };
    if (this.fix !== undefined) payload.fix = this.fix;
    if (this.details !== undefined) payload.details = this.details;
    return payload;
  }
}

export function toVisionErrorPayload(raw) {
  if (!isRecord(raw)) {
    throw new VisionError({
      code: "vision_protocol_error",
      stage: "vision",
      message: "worker error payload must be a JSON object",
      retryable: true,
    });
  }
  const stage = raw.stage;
  const code = raw.code;
  if (!isStage(stage)) {
    throw new VisionError({
      code: "vision_protocol_error",
      stage: "vision",
      message: "worker error payload has an invalid stage: " + String(stage),
      retryable: true,
    });
  }
  if (typeof code !== "string" || !code) {
    throw new VisionError({
      code: "vision_protocol_error",
      stage: "vision",
      message: "worker error payload has no code",
      retryable: true,
    });
  }
  const payload = {
    code,
    stage,
    message:
      typeof raw.message === "string" && raw.message ? raw.message : code,
    retryable: raw.retryable === true,
  };
  if (typeof raw.fix === "string" && raw.fix) payload.fix = raw.fix;
  if (isRecord(raw.details)) payload.details = raw.details;
  return payload;
}

export function encodeFrame(value) {
  const text = JSON.stringify(value);
  if (typeof text !== "string") {
    throw new VisionError({
      code: "vision_protocol_error",
      stage: "vision",
      message: "frame is not JSON serializable",
      retryable: false,
    });
  }
  const bytes = Buffer.byteLength(text, "utf8") + 1;
  if (bytes > MAX_FRAME_BYTES) {
    throw new VisionError({
      code: "vision_protocol_error",
      stage: "vision",
      message: "frame exceeds " + String(MAX_FRAME_BYTES) + " bytes",
      retryable: true,
      details: { bytes, limit: MAX_FRAME_BYTES },
    });
  }
  return Buffer.from(text + "\n", "utf8");
}

export class JsonLinesDecoder {
  maxFrameBytes;
  chunks = [];
  size = 0;

  constructor(opts = {}) {
    this.maxFrameBytes = opts.maxFrameBytes ?? MAX_FRAME_BYTES;
  }

  get pendingBytes() {
    return this.size;
  }

  reset() {
    this.chunks = [];
    this.size = 0;
  }

  push(chunk) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    const frames = [];
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] !== 0x0a) continue;
      const head = buf.subarray(start, i);
      const line = this.size > 0 ? Buffer.concat([...this.chunks, head]) : head;
      const lineBytes =
        line.length -
        (line.length > 0 && line[line.length - 1] === 0x0d ? 1 : 0);
      const text = line.toString("utf8").replace(/\r$/, "");
      start = i + 1;
      this.chunks = [];
      this.size = 0;
      if (text.trim() && lineBytes > this.maxFrameBytes) {
        throw new VisionError({
          code: "vision_protocol_error",
          stage: "vision",
          message: "frame exceeds " + String(this.maxFrameBytes) + " bytes",
          retryable: true,
          details: { bytes: lineBytes, limit: this.maxFrameBytes },
        });
      }
      if (!text.trim()) continue;
      frames.push(this.parseLine(text));
    }
    if (start < buf.length) {
      const rest = buf.subarray(start);
      this.size += rest.length;
      if (this.size > this.maxFrameBytes) {
        const bytes = this.size;
        this.reset();
        throw new VisionError({
          code: "vision_protocol_error",
          stage: "vision",
          message:
            "frame exceeds " +
            String(this.maxFrameBytes) +
            " bytes before newline",
          retryable: true,
          details: { bytes, limit: this.maxFrameBytes },
        });
      }
      this.chunks.push(Buffer.from(rest));
    }
    return frames;
  }

  parseLine(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      this.reset();
      throw new VisionError({
        code: "vision_protocol_error",
        stage: "vision",
        message:
          "worker frame is not valid JSON: " + errorMessage(e).slice(0, 160),
        retryable: true,
      });
    }
    if (!isRecord(parsed)) {
      this.reset();
      throw new VisionError({
        code: "vision_protocol_error",
        stage: "vision",
        message:
          "worker frame must be a JSON object, got " +
          (Array.isArray(parsed) ? "array" : typeof parsed),
        retryable: true,
      });
    }
    return parsed;
  }
}
