import fs from "node:fs";
import path from "node:path";
import { isModelId } from "./models.mjs";

export const MAX_IMAGE_PIXELS = 64_000_000;
export const MAX_CONTOURS = 32;
export const MAX_LINES = 32;
export const MAX_DETECTIONS = 100;
export const MAX_TRACK_FRAMES = 120;
export const MAX_TRACK_POINTS = 20;

const GLOB_CHARS = /[*?[\]{}]/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function checkImagePath(raw, cwd, label = "path") {
  if (typeof raw !== "string" || !raw.trim()) {
    return {
      ok: false,
      message: label + " 必须是已存在的图片文件路径（字符串）",
      details: { [label]: raw },
    };
  }
  const value = raw.trim();
  if (value.includes("://")) {
    return {
      ok: false,
      message: label + " 不接受 URL，只接受本地文件路径",
      details: { [label]: value },
    };
  }
  if (GLOB_CHARS.test(value)) {
    return {
      ok: false,
      message: label + " 不接受通配符或脚本表达式，只接受一个具体文件",
      details: { [label]: value },
    };
  }
  const absolute = path.resolve(cwd, value);
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch (e) {
    return {
      ok: false,
      message: label + " 文件不存在：" + absolute,
      details: {
        [label]: value,
        absolute,
        reason: e instanceof Error ? e.message : String(e),
      },
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      message: label + " 不是文件：" + absolute,
      details: { [label]: value, absolute },
    };
  }
  return { ok: true, value: { path: value, absolute } };
}

export function checkRoi(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (!isPlainObject(raw))
    return {
      ok: false,
      message: "roi 必须是 {x,y,w,h} 对象",
      details: { roi: raw },
    };
  const { x, y, w, h } = raw;
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !Number.isInteger(w) ||
    !Number.isInteger(h)
  ) {
    return {
      ok: false,
      message: "roi 的 x/y/w/h 必须是整数像素",
      details: { roi: raw },
    };
  }
  if (x < 0 || y < 0 || w <= 0 || h <= 0) {
    return {
      ok: false,
      message: "roi 要求 x/y>=0 且 w/h>0",
      details: { roi: raw },
    };
  }
  return { ok: true, value: { x: x, y: y, w: w, h: h } };
}

export function checkIntInRange(raw, min, max, fallback, label) {
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < min ||
    raw > max
  ) {
    return {
      ok: false,
      message: label + " 必须是 " + String(min) + "–" + String(max) + " 的整数",
      details: { [label]: raw },
    };
  }
  return { ok: true, value: raw };
}

export function checkUnitFloat(raw, fallback, label) {
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    return {
      ok: false,
      message: label + " 必须是 0–1 之间的数字",
      details: { [label]: raw },
    };
  }
  return { ok: true, value: raw };
}

export function checkEnum(raw, allowed, fallback, label) {
  if (raw === undefined || raw === null) return { ok: true, value: fallback };
  if (typeof raw !== "string" || !allowed.includes(raw)) {
    return {
      ok: false,
      message: label + " 只能是 " + allowed.join(" | "),
      details: { [label]: raw, allowed: [...allowed] },
    };
  }
  return { ok: true, value: raw };
}

export function checkOptionalId(raw, label) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || !raw.trim()) {
    return {
      ok: false,
      message: label + " 必须是非空字符串",
      details: { [label]: raw },
    };
  }
  const value = raw.trim();
  if (!isModelId(value)) {
    return {
      ok: false,
      message:
        label +
        " 必须是模型 id（^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$，models.yml 的 key），不接受路径或 URL：" +
        value,
      details: {
        [label]: value,
        reason: "invalid_model_id",
        pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
      },
    };
  }
  return { ok: true, value };
}

export function checkFramePaths(raw, cwd) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      message:
        "frames 必须是 1–" +
        String(MAX_TRACK_FRAMES) +
        " 个已存在文件路径的数组",
      details: { frames: raw },
    };
  }
  if (raw.length > MAX_TRACK_FRAMES) {
    return {
      ok: false,
      message:
        "frames 最多 " +
        String(MAX_TRACK_FRAMES) +
        " 帧，收到 " +
        String(raw.length),
      details: { count: raw.length, limit: MAX_TRACK_FRAMES },
    };
  }
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const checked = checkImagePath(raw[i], cwd, "frames[" + String(i) + "]");
    if (!checked.ok) return checked;
    out.push(checked.value.absolute);
  }
  return { ok: true, value: out };
}
