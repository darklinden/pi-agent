

export function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isArray(v) {
  return Array.isArray(v);
}

export function isString(v) {
  return typeof v === "string";
}

export function isNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

export function isBoolean(v) {
  return typeof v === "boolean";
}

export function readString(v) {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" ? v : String(v);
}

export function readPositiveNumber(v, fallback) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function readNumber(v, fallback) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function errorMessage(e) {
  if (isRecord(e)) {
    const msg = e.message;
    if (msg !== undefined && msg !== null && msg !== "") return String(msg);
  }
  return String(e);
}

export function errorCode(e) {
  return isRecord(e) && typeof e.code === "string" ? e.code : undefined;
}

export function errorField(e, key) {
  return isRecord(e) ? e[key] : undefined;
}

export function errorDetail(e) {
  if (isRecord(e) && typeof e.stack === "string" && e.stack) return e.stack;
  return errorMessage(e);
}

export function readRecord(v) {
  return isRecord(v) ? v : {};
}
