import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	readSync,
	constants as fsConstants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";
import { crc32, gunzipSync, inflateRawSync } from "node:zlib";
import { PurgeStore } from "./purge-store.mjs";

const HOME_NAME = "pi-jailbreak";
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const MANIFEST_VERSION = 1;
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const INVALID_SEGMENT_CHARS = /[\u0000-\u001f\u007f<>:"|?*]/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export const SKILL_LIMITS = Object.freeze({
	maxArchiveBytes: 12 * 1024 * 1024,
	maxUnpackedBytes: 50 * 1024 * 1024,
	maxEntries: 200,
});

export class PurgeSkillError extends Error {
	constructor(code, message, options) {
		super(message, options);
		this.name = "PurgeSkillError";
		this.code = code;
	}
}

function fail(code, message, options) {
	throw new PurgeSkillError(code, message, options);
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function emptySkillMap() {
	return Object.create(null);
}

function copySkillMap(source) {
	return Object.assign(emptySkillMap(), source);
}

export function isValidSkillName(value) {
	return typeof value === "string" && value.length <= 64 && SKILL_NAME_PATTERN.test(value);
}

function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	}
}

function isInside(parent, child) {
	const rel = relative(parent, child);
	return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function removeInternal(path) {
	const stat = lstatOrNull(path);
	if (stat === null) return;
	if (stat.isDirectory() && !stat.isSymbolicLink()) {
		for (const name of readdirSync(path)) removeInternal(join(path, name));
		rmdirSync(path);
		return;
	}
	unlinkSync(path);
}

function normalizeLimits(options) {
	const limits = { ...SKILL_LIMITS };
	for (const key of Object.keys(SKILL_LIMITS)) {
		if (options?.[key] === undefined) continue;
		if (!Number.isSafeInteger(options[key]) || options[key] <= 0) {
			fail("SKILL_INVALID_LIMIT", `Skill limit ${key} must be a positive integer.`);
		}
		limits[key] = options[key];
	}
	return Object.freeze(limits);
}

function normalizeArchivePath(raw, options = {}) {
	if (typeof raw !== "string" || raw.length === 0) fail("SKILL_ARCHIVE_PATH", "Archive entry path is empty or invalid.");
	let name = raw.replace(/\\/g, "/");
	const directory = options.directory === true || name.endsWith("/");
	if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
		fail("SKILL_ARCHIVE_PATH", `Archive entry uses an absolute or drive path: ${raw}`);
	}
	while (name.startsWith("./")) name = name.slice(2);
	name = name.replace(/\/+$/, "");
	if (name === "" || name === ".") {
		if (directory) return null;
		fail("SKILL_ARCHIVE_PATH", `Archive entry path is invalid: ${raw}`);
	}
	const parts = name.split("/");
	for (const part of parts) {
		if (part === "" || part === "." || part === "..") {
			fail("SKILL_ARCHIVE_PATH", `Archive entry contains traversal or an empty path segment: ${raw}`);
		}
		if (INVALID_SEGMENT_CHARS.test(part) || /[. ]$/.test(part) || WINDOWS_RESERVED.test(part)) {
			fail("SKILL_ARCHIVE_PATH", `Archive entry contains an unsafe path segment: ${raw}`);
		}
	}
	const normalized = parts.join("/");
	if (Buffer.byteLength(normalized, "utf8") > 1024 || parts.some((part) => Buffer.byteLength(part, "utf8") > 255)) {
		fail("SKILL_ARCHIVE_PATH", `Archive entry path is too long or contains an overlong segment: ${raw.slice(0, 255)}`);
	}
	return { path: normalized, directory };
}

function decodeUtf8(bytes, label) {
	try {
		return utf8Decoder.decode(bytes);
	} catch (error) {
		fail("SKILL_INVALID_TEXT", `${label} is not valid UTF-8.`, { cause: error });
	}
}

function parseOctalField(field, label) {
	const text = field.toString("ascii").replace(/\0.*$/s, "").trim();
	if (text === "") return 0;
	if (!/^[0-7]+$/.test(text)) fail("SKILL_INVALID_ARCHIVE", `${label} is not a valid octal field.`);
	const value = Number.parseInt(text, 8);
	if (!Number.isSafeInteger(value)) fail("SKILL_INVALID_ARCHIVE", `${label} exceeds the supported size range.`);
	return value;
}

function parseTarSize(field) {
	const first = field[0];
	if (first & 0x80) {
		if (first === 0xff) fail("SKILL_INVALID_ARCHIVE", "TAR size field is negative.");
		let value = BigInt(first & 0x7f);
		for (let index = 1; index < field.length; index += 1) value = (value << 8n) | BigInt(field[index]);
		if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail("SKILL_ARCHIVE_TOO_LARGE", "TAR entry size exceeds the supported range.");
		return Number(value);
	}
	return parseOctalField(field, "TAR size");
}

function tarHeaderChecksumOk(header) {
	const stored = parseOctalField(header.subarray(148, 156), "TAR checksum");
	let sum = 0;
	for (let index = 0; index < header.length; index += 1) {
		sum += index >= 148 && index < 156 ? 0x20 : header[index];
	}
	return sum === stored;
}

function parsePaxRecords(data) {
	let cursor = 0;
	let pathOverride;
	let sizeOverride;
	let sawLinkpath = false;
	while (cursor < data.length) {
		if (data[cursor] === 0) {
			if (data.subarray(cursor).some((byte) => byte !== 0)) {
				fail("SKILL_INVALID_ARCHIVE", "TAR PAX record has invalid trailing data.");
			}
			break;
		}
		let space = -1;
		for (let index = cursor; index < data.length; index += 1) {
			const byte = data[index];
			if (byte === 0x20) {
				space = index;
				break;
			}
			if (byte < 0x30 || byte > 0x39) fail("SKILL_INVALID_ARCHIVE", "TAR PAX record length is invalid.");
		}
		if (space < 0) fail("SKILL_INVALID_ARCHIVE", "TAR PAX record length is missing.");
		const lengthText = data.toString("ascii", cursor, space);
		const length = Number(lengthText);
		if (!/^\d+$/.test(lengthText) || !Number.isSafeInteger(length) || length <= 0 || cursor + length > data.length) {
			fail("SKILL_INVALID_ARCHIVE", "TAR PAX record length is out of bounds.");
		}
		if (data[cursor + length - 1] !== 0x0a) fail("SKILL_INVALID_ARCHIVE", "TAR PAX record does not end with a newline.");
		const body = data.subarray(space + 1, cursor + length - 1);
		const equals = body.indexOf(0x3d);
		if (equals <= 0) fail("SKILL_INVALID_ARCHIVE", "TAR PAX record is missing a key/value separator.");
		const key = decodeUtf8(body.subarray(0, equals), "TAR PAX key");
		const value = decodeUtf8(body.subarray(equals + 1), "TAR PAX value");
		if (key.includes("\0")) fail("SKILL_INVALID_ARCHIVE", "TAR PAX key contains a null byte.");
		if (key === "path") {
			pathOverride = value;
		} else if (key === "linkpath") {
			sawLinkpath = true;
		} else if (key === "size") {
			if (!/^\d+$/.test(value)) fail("SKILL_INVALID_ARCHIVE", "TAR PAX size is invalid.");
			const parsed = Number(value);
			if (!Number.isSafeInteger(parsed)) fail("SKILL_ARCHIVE_TOO_LARGE", "TAR PAX size exceeds the supported range.");
			sizeOverride = parsed;
		}
		cursor += length;
	}
	return { pathOverride, sizeOverride, sawLinkpath };
}

function parseTar(buffer, limits) {
	const map = new Map();
	const seen = new Set();
	let offset = 0;
	let total = 0;
	let entries = 0;
	let metadataHeaders = 0;
	let pending = null;
	let ended = false;
	while (offset < buffer.length) {
		if (ended) {
			if (buffer.subarray(offset).some((byte) => byte !== 0)) {
				fail("SKILL_INVALID_ARCHIVE", "TAR archive has non-zero trailing data.");
			}
			break;
		}
		if (offset + 512 > buffer.length) {
			if (buffer.subarray(offset).every((byte) => byte === 0)) break;
			fail("SKILL_INVALID_ARCHIVE", "TAR archive is truncated.");
		}
		const header = buffer.subarray(offset, offset + 512);
		if (header.every((byte) => byte === 0)) {
			ended = true;
			offset += 512;
			continue;
		}
		if (!tarHeaderChecksumOk(header)) fail("SKILL_INVALID_ARCHIVE", "TAR header checksum mismatch.");
		const typeByte = header[156];
		const type = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
		const headerSize = parseTarSize(header.subarray(124, 136));
		const dataStart = offset + 512;
		if (headerSize > buffer.length - dataStart) fail("SKILL_INVALID_ARCHIVE", "TAR entry data is truncated.");
		const paddedHeaderSize = Math.ceil(headerSize / 512) * 512;
		if (paddedHeaderSize > buffer.length - dataStart) fail("SKILL_INVALID_ARCHIVE", "TAR entry padding is truncated.");
		if (type === "x" || type === "g" || type === "L") {
			metadataHeaders += 1;
			if (metadataHeaders > limits.maxEntries * 4 + 16) {
				fail("SKILL_ARCHIVE_TOO_MANY", "TAR archive has too many metadata headers.");
			}
			const metadata = buffer.subarray(dataStart, dataStart + headerSize);
			if (type === "x") {
				if (pending !== null && (pending.kind === "pax" || pending.kind === "long")) {
					fail("SKILL_INVALID_ARCHIVE", "Nested TAR extension headers are not supported.");
				}
				const parsed = parsePaxRecords(metadata);
				if (parsed.sawLinkpath) fail("SKILL_ARCHIVE_LINK", "TAR archive contains a link entry.");
				pending = { kind: "pax", pathOverride: parsed.pathOverride, sizeOverride: parsed.sizeOverride };
			} else if (type === "g") {
				const parsed = parsePaxRecords(metadata);
				if (parsed.sawLinkpath || parsed.pathOverride !== undefined || parsed.sizeOverride !== undefined) {
					fail("SKILL_INVALID_ARCHIVE", "Global TAR metadata cannot override paths, sizes or links.");
				}
			} else {
				if (pending !== null && (pending.kind === "pax" || pending.kind === "long")) {
					fail("SKILL_INVALID_ARCHIVE", "Nested TAR extension headers are not supported.");
				}
				let longName = decodeUtf8(metadata, "TAR long name");
				longName = longName.replace(/\0+$/, "");
				if (longName.includes("\0")) fail("SKILL_INVALID_ARCHIVE", "TAR long name contains a null byte.");
				pending = { kind: "long", pathOverride: longName };
			}
			offset = dataStart + paddedHeaderSize;
			continue;
		}
		if (type === "1" || type === "2" || type === "K") {
			fail("SKILL_ARCHIVE_LINK", "TAR archive contains a link entry; links are not allowed.");
		}
		if (type !== "0" && type !== "5" && type !== "7") {
			fail("SKILL_ARCHIVE_NONREGULAR", "TAR archive supports only regular files and directories.");
		}
		const effectiveSize = pending?.sizeOverride ?? headerSize;
		if (effectiveSize > buffer.length - dataStart) fail("SKILL_INVALID_ARCHIVE", "TAR entry data is truncated.");
		const paddedSize = Math.ceil(effectiveSize / 512) * 512;
		if (paddedSize > buffer.length - dataStart) fail("SKILL_INVALID_ARCHIVE", "TAR entry padding is truncated.");
		total += effectiveSize;
		if (total > limits.maxUnpackedBytes) {
			fail("SKILL_ARCHIVE_TOO_LARGE", "TAR unpacked size exceeds the configured limit.");
		}
		entries += 1;
		if (entries > limits.maxEntries) {
			fail("SKILL_ARCHIVE_TOO_MANY", "TAR archive contains too many entries.");
		}
		const nameField = decodeUtf8(header.subarray(0, 100), "TAR entry name").replace(/\0.*$/s, "");
		const prefixField = header.toString("ascii", 257, 263) === "ustar\0"
			? decodeUtf8(header.subarray(345, 500), "TAR entry prefix").replace(/\0.*$/s, "")
			: "";
		const rawName = pending?.pathOverride ?? (prefixField ? `${prefixField}/${nameField}` : nameField);
		const directory = type === "5";
		const normalized = normalizeArchivePath(rawName, { directory });
		pending = null;
		offset = dataStart + paddedSize;
		if (normalized === null) continue;
		if (normalized.directory !== directory) {
			fail("SKILL_INVALID_ARCHIVE", "TAR entry type does not match its directory path.");
		}
		if (directory && effectiveSize !== 0) {
			fail("SKILL_INVALID_ARCHIVE", "TAR directory entries cannot contain data.");
		}
		if (seen.has(normalized.path)) fail("SKILL_INVALID_ARCHIVE", `TAR archive contains a duplicate path: ${normalized.path}`);
		seen.add(normalized.path);
		if (directory) {
			map.set(normalized.path, { type: "dir" });
		} else {
			map.set(normalized.path, { type: "file", data: Buffer.from(buffer.subarray(dataStart, dataStart + effectiveSize)) });
		}
	}
	if (pending !== null) fail("SKILL_INVALID_ARCHIVE", "TAR archive ends with incomplete metadata.");
	return map;
}

function findZipEocd(buffer) {
	if (buffer.length < 22) fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: end of central directory is missing.");
	const minimum = Math.max(0, buffer.length - 22 - 65535);
	const candidates = [];
	for (let index = buffer.length - 22; index >= minimum; index -= 1) {
		if (buffer.readUInt32LE(index) !== 0x06054b50) continue;
		if (buffer.readUInt16LE(index + 20) === buffer.length - index - 22) candidates.push(index);
	}
	if (candidates.length === 0) fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: end of central directory is missing.");
	if (candidates.length > 1) fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: ambiguous central directory candidates.");
	return candidates[0];
}

function parseZip(buffer, limits) {
	const eocd = findZipEocd(buffer);
	const disk = buffer.readUInt16LE(eocd + 4);
	const centralDisk = buffer.readUInt16LE(eocd + 6);
	const diskEntries = buffer.readUInt16LE(eocd + 8);
	const totalEntries = buffer.readUInt16LE(eocd + 10);
	const centralSize = buffer.readUInt32LE(eocd + 12);
	const centralOffset = buffer.readUInt32LE(eocd + 16);
	if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) {
		fail("SKILL_INVALID_ARCHIVE", "Multi-disk ZIP archives are not supported.");
	}
	if (totalEntries === 0xffff || diskEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
		fail("SKILL_INVALID_ARCHIVE", "ZIP64 archives are not supported.");
	}
	if (totalEntries > limits.maxEntries) fail("SKILL_ARCHIVE_TOO_MANY", "ZIP archive contains too many entries.");
	if (centralOffset > buffer.length || centralSize > buffer.length - centralOffset || centralOffset + centralSize !== eocd) {
		fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: central directory geometry is inconsistent.");
	}
	const map = new Map();
	const seen = new Set();
	const files = [];
	let cursor = centralOffset;
	let declaredTotal = 0;
	for (let index = 0; index < totalEntries; index += 1) {
		if (cursor + 46 > eocd || buffer.readUInt32LE(cursor) !== 0x02014b50) {
			fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: central directory entry is damaged.");
		}
		const flags = buffer.readUInt16LE(cursor + 8);
		const method = buffer.readUInt16LE(cursor + 10);
		const checksum = buffer.readUInt32LE(cursor + 16);
		const compressedSize = buffer.readUInt32LE(cursor + 20);
		const uncompressedSize = buffer.readUInt32LE(cursor + 24);
		const nameLength = buffer.readUInt16LE(cursor + 28);
		const extraLength = buffer.readUInt16LE(cursor + 30);
		const commentLength = buffer.readUInt16LE(cursor + 32);
		const entryDisk = buffer.readUInt16LE(cursor + 34);
		const externalAttrs = buffer.readUInt32LE(cursor + 38);
		const localOffset = buffer.readUInt32LE(cursor + 42);
		if (nameLength === 0 || cursor + 46 + nameLength + extraLength + commentLength > eocd) {
			fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: central directory entry is truncated.");
		}
		if (flags & 0x41) fail("SKILL_ARCHIVE_ENCRYPTED", "Encrypted ZIP entries are not supported.");
		if (method !== 0 && method !== 8) fail("SKILL_ARCHIVE_METHOD", `Unsupported ZIP compression method: ${method}.`);
		if (entryDisk !== 0 || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP64 or multi-disk entries are not supported.");
		}
		const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
		const name = decodeUtf8(nameBytes, "ZIP entry name");
		cursor += 46 + nameLength + extraLength + commentLength;
		const mode = (externalAttrs >>> 16) & 0xffff;
		const fileType = mode & 0o170000;
		if (fileType === 0o120000) fail("SKILL_ARCHIVE_LINK", "ZIP archive contains a symbolic link entry.");
		if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
			fail("SKILL_ARCHIVE_NONREGULAR", "ZIP archive contains a non-regular entry; only regular files and directories are allowed.");
		}
		const directory = name.endsWith("/") || name.endsWith("\\") || fileType === 0o040000;
		if (directory && (compressedSize !== 0 || uncompressedSize !== 0)) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP directory entries cannot contain data.");
		}
		const normalized = normalizeArchivePath(name, { directory });
		if (normalized === null) continue;
		if (normalized.directory !== directory) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP entry mode does not match its directory path.");
		}
		if (seen.has(normalized.path)) fail("SKILL_INVALID_ARCHIVE", `ZIP archive contains a duplicate path: ${normalized.path}`);
		seen.add(normalized.path);
		if (directory) {
			map.set(normalized.path, { type: "dir" });
			continue;
		}
		declaredTotal += uncompressedSize;
		if (declaredTotal > limits.maxUnpackedBytes) {
			fail("SKILL_ARCHIVE_TOO_LARGE", "ZIP unpacked size exceeds the configured limit.");
		}
		files.push({
			name,
			nameBytes,
			path: normalized.path,
			flags,
			method,
			checksum,
			compressedSize,
			uncompressedSize,
			localOffset,
		});
	}
	if (cursor !== eocd) fail("SKILL_INVALID_ARCHIVE", "Invalid ZIP archive: central directory size is inconsistent.");
	let actualTotal = 0;
	for (const entry of files) {
		if (entry.localOffset + 30 > buffer.length) fail("SKILL_INVALID_ARCHIVE", "ZIP local header is truncated.");
		if (buffer.readUInt32LE(entry.localOffset) !== 0x04034b50) fail("SKILL_INVALID_ARCHIVE", "ZIP local header is damaged.");
		const localFlags = buffer.readUInt16LE(entry.localOffset + 6);
		const localMethod = buffer.readUInt16LE(entry.localOffset + 8);
		const localChecksum = buffer.readUInt32LE(entry.localOffset + 14);
		const localCompressed = buffer.readUInt32LE(entry.localOffset + 18);
		const localUncompressed = buffer.readUInt32LE(entry.localOffset + 22);
		const localNameLength = buffer.readUInt16LE(entry.localOffset + 26);
		const localExtraLength = buffer.readUInt16LE(entry.localOffset + 28);
		if (localFlags & 0x41) fail("SKILL_ARCHIVE_ENCRYPTED", "Encrypted ZIP entries are not supported.");
		if (localMethod !== entry.method) fail("SKILL_INVALID_ARCHIVE", "ZIP local header method does not match the central directory.");
		const nameStart = entry.localOffset + 30;
		if (localNameLength !== entry.nameBytes.length || nameStart + localNameLength > buffer.length) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP local header name is invalid.");
		}
		if (!buffer.subarray(nameStart, nameStart + localNameLength).equals(entry.nameBytes)) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP local header name does not match the central directory.");
		}
		if (!(entry.flags & 0x08) && (localChecksum !== entry.checksum || localCompressed !== entry.compressedSize || localUncompressed !== entry.uncompressedSize)) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP local header sizes or checksum do not match the central directory.");
		}
		const dataStart = nameStart + localNameLength + localExtraLength;
		if (dataStart > buffer.length || entry.compressedSize > buffer.length - dataStart || dataStart + entry.compressedSize > centralOffset) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP entry data is truncated or overlaps the central directory.");
		}
		const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
		let body;
		if (entry.method === 0) {
			if (entry.compressedSize !== entry.uncompressedSize) {
				fail("SKILL_INVALID_ARCHIVE", "Stored ZIP entry size does not match its directory metadata.");
			}
			body = Buffer.from(compressed);
		} else {
			const remaining = limits.maxUnpackedBytes - actualTotal;
			if (entry.uncompressedSize > remaining) fail("SKILL_ARCHIVE_TOO_LARGE", "ZIP unpacked size exceeds the configured limit.");
			try {
				body = inflateRawSync(compressed, { maxOutputLength: Math.max(1, remaining + 1) });
			} catch (error) {
				fail("SKILL_INVALID_ARCHIVE", "ZIP Deflate data exceeds the safe size or is invalid.", { cause: error });
			}
		}
		if (body.length !== entry.uncompressedSize) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP entry size does not match its directory metadata.");
		}
		if ((crc32(body) >>> 0) !== (entry.checksum >>> 0)) {
			fail("SKILL_INVALID_ARCHIVE", "ZIP entry CRC checksum mismatch.");
		}
		actualTotal += body.length;
		if (actualTotal > limits.maxUnpackedBytes) fail("SKILL_ARCHIVE_TOO_LARGE", "ZIP unpacked size exceeds the configured limit.");
		map.set(entry.path, { type: "file", data: body });
	}
	return map;
}

function parseYamlScalar(lines, key) {
	for (let index = 0; index < lines.length; index += 1) {
		const match = lines[index].match(new RegExp(`^${key}\\s*:\\s*(.*)$`));
		if (!match) continue;
		let value = match[1].trim();
		if (/^[|>][+-]?\d*\s*(?:#.*)?$/.test(value)) {
			const block = [];
			for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
				if (lines[cursor].trim() === "") {
					block.push("");
					continue;
				}
				const indent = lines[cursor].match(/^(\s*)/)[1].length;
				if (indent === 0) break;
				block.push(lines[cursor].trim());
			}
			return block.join(" ").replace(/\s+/g, " ").trim();
		}
		if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
			if (value.startsWith("\"")) {
				try {
					return JSON.parse(value);
				} catch {
					return value.slice(1, -1);
				}
			}
			return value.slice(1, -1).replace(/''/g, "'");
		}
		const comment = value.search(/\s+#/);
		if (comment >= 0) value = value.slice(0, comment).trim();
		return value;
	}
	return "";
}

function parseSkillDocument(raw) {
	const text = String(raw ?? "").replace(/^\uFEFF/, "");
	const lines = text.split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return { ok: false, error: "SKILL.md requires YAML frontmatter delimited by ---." };
	const closing = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
	if (closing < 0) return { ok: false, error: "SKILL.md YAML frontmatter is not closed." };
	const head = lines.slice(1, closing);
	const name = parseYamlScalar(head, "name");
	const description = parseYamlScalar(head, "description");
	if (!isValidSkillName(name)) {
		return { ok: false, error: "SKILL.md frontmatter name must be kebab-case (lowercase letters, digits and single dashes)." };
	}
	if (!description || description.length > 1024) {
		return { ok: false, error: "SKILL.md frontmatter description is required and must be at most 1024 characters." };
	}
	return { ok: true, name, description };
}

function readFolderSource(root, limits) {
	const map = new Map();
	let count = 0;
	let total = 0;
	const walk = (directory, relativeDirectory, depth) => {
		if (depth > 32) fail("SKILL_INVALID_SOURCE", "Skill source folder is nested too deeply.");
		let entries;
		try {
			entries = readdirSync(directory, { withFileTypes: true });
		} catch (error) {
			fail("SKILL_INVALID_SOURCE", `Cannot read skill source folder ${directory}: ${error.message}`, { cause: error });
		}
		entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
		for (const entry of entries) {
			const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
			const full = join(directory, entry.name);
			let stat;
			try {
				stat = lstatSync(full);
			} catch (error) {
				fail("SKILL_INVALID_SOURCE", `Cannot inspect skill source entry ${full}: ${error.message}`, { cause: error });
			}
			if (stat.isSymbolicLink()) fail("SKILL_ARCHIVE_LINK", "Skill source folders cannot contain links or symbolic links.");
			const normalized = normalizeArchivePath(relativePath, { directory: stat.isDirectory() });
			if (normalized === null) continue;
			count += 1;
			if (count > limits.maxEntries) fail("SKILL_ARCHIVE_TOO_MANY", "Skill source folder contains too many entries.");
			if (stat.isDirectory()) {
				map.set(normalized.path, { type: "dir" });
				walk(full, normalized.path, depth + 1);
				continue;
			}
			if (!stat.isFile()) {
				fail("SKILL_ARCHIVE_NONREGULAR", "Skill source folders support only regular files and directories.");
			}
			if (stat.nlink !== 1) fail("SKILL_ARCHIVE_LINK", "Skill source folders cannot contain hard links.");
			if (stat.size > limits.maxUnpackedBytes - total) {
				fail("SKILL_ARCHIVE_TOO_LARGE", "Skill source folder unpacked size exceeds the configured limit.");
			}
			let fd;
			let received = 0;
			try {
				fd = openSync(full, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
				const opened = fstatSync(fd);
				if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== stat.ino || opened.dev !== stat.dev) {
					fail("SKILL_ARCHIVE_LINK", "Skill source folders cannot contain hard links or changed files.");
				}
				if (opened.size > limits.maxUnpackedBytes - total) {
					fail("SKILL_ARCHIVE_TOO_LARGE", "Skill source folder unpacked size exceeds the configured limit.");
				}
				const chunks = [];
				const buffer = Buffer.allocUnsafe(Math.min(65536, Math.max(1, opened.size)));
				for (;;) {
					const read = readSync(fd, buffer, 0, buffer.length, null);
					if (read === 0) break;
					received += read;
					if (received > limits.maxUnpackedBytes - total) {
						fail("SKILL_ARCHIVE_TOO_LARGE", "Skill source folder unpacked size exceeds the configured limit.");
					}
					chunks.push(Buffer.from(buffer.subarray(0, read)));
				}
				if (received !== opened.size) fail("SKILL_INVALID_SOURCE", "Skill source file changed while it was read.", { cause: new Error("source size changed") });
				map.set(normalized.path, { type: "file", data: Buffer.concat(chunks, received) });
			} catch (error) {
				if (error?.code?.startsWith("SKILL_")) throw error;
				fail("SKILL_INVALID_SOURCE", `Cannot read skill source file ${full}: ${error.message}`, { cause: error });
			} finally {
				if (fd !== undefined) closeSync(fd);
			}
			total += received;
		}
	};
	walk(root, "", 0);
	return map;
}

export class PurgeSkillLibrary {
	#store;
	#trashExecutable;
	#now;
	#limits;

	constructor(options = {}) {
		const value = options.agentDir;
		if (typeof value !== "string" || value.trim() === "") {
			fail("SKILL_INVALID_HOME", "The skill library requires a pi home directory.");
		}
		const agentDir = resolve(value);
		if (basename(agentDir) !== HOME_NAME) {
			fail("SKILL_INVALID_HOME", `Skill library belongs only to the ${HOME_NAME} home (got ${agentDir}).`);
		}
		this.agentDir = agentDir;
		const purgeRoot = join(agentDir, "purge");
		this.skillsRoot = join(agentDir, "skills");
		this.paths = Object.freeze({
			purgeRoot,
			manifest: join(purgeRoot, "skills.json"),
			skillsRoot: this.skillsRoot,
		});
		this.#store = options.store ?? new PurgeStore({
			agentDir,
			...(options.now ? { now: options.now } : {}),
			...(Number.isInteger(options.pid) ? { pid: options.pid } : {}),
		});
		this.#trashExecutable = resolve(options.trashExecutable ?? join(PROJECT_ROOT, "bin", "trash"));
		this.#now = typeof options.now === "function" ? options.now : () => new Date();
		this.#limits = normalizeLimits(options.limits);
	}

	#timestamp() {
		const value = this.#now();
		const date = value instanceof Date ? value : new Date(value ?? Date.now());
		if (Number.isNaN(date.getTime())) fail("SKILL_CLOCK_INVALID", "The skill library clock returned an invalid date.");
		return date.toISOString();
	}

	#audit(event, data) {
		try {
			this.#store?.logAudit?.(event, data);
		} catch {}
	}

	#existingPurgeRoot() {
		const stat = lstatOrNull(this.paths.purgeRoot);
		if (stat !== null && (stat.isSymbolicLink() || !stat.isDirectory())) {
			fail("SKILL_STATE_UNREADABLE", `Purge state root must be a real directory: ${this.paths.purgeRoot}`);
		}
		return stat;
	}

	#existingSkillsRoot() {
		const stat = lstatOrNull(this.skillsRoot);
		if (stat !== null && (stat.isSymbolicLink() || !stat.isDirectory())) {
			fail("SKILL_STATE_UNREADABLE", `Home skills root must be a real directory: ${this.skillsRoot}`);
		}
		return stat;
	}

	#ensureSkillsRoot() {
		let stat = this.#existingSkillsRoot();
		if (stat === null) {
			try {
				mkdirSync(this.skillsRoot, { mode: DIR_MODE });
			} catch (error) {
				if (error.code !== "EEXIST") {
					fail("SKILL_STATE_UNREADABLE", `Cannot prepare home skills root ${this.skillsRoot}: ${error.message}`, { cause: error });
				}
			}
			stat = this.#existingSkillsRoot();
			if (stat === null) fail("SKILL_STATE_UNREADABLE", `Home skills root was not created: ${this.skillsRoot}`);
		}
		chmodSync(this.skillsRoot, DIR_MODE);
	}

	#loadManifest() {
		const purge = this.#existingPurgeRoot();
		if (purge === null) return { exists: false, rawText: null, data: { version: MANIFEST_VERSION, skills: emptySkillMap() } };
		let stat;
		try {
			stat = lstatSync(this.paths.manifest);
		} catch (error) {
			if (error.code === "ENOENT") return { exists: false, rawText: null, data: { version: MANIFEST_VERSION, skills: emptySkillMap() } };
			throw error;
		}
		if (stat.isSymbolicLink() || !stat.isFile()) {
			fail("SKILL_STATE_UNREADABLE", `Skill manifest must be a regular file owned by this home: ${this.paths.manifest}`);
		}
		let rawText;
		let parsed;
		try {
			rawText = readFileSync(this.paths.manifest, "utf8");
			parsed = JSON.parse(rawText.replace(/^\uFEFF/, ""));
		} catch (error) {
			fail("SKILL_STATE_UNREADABLE", `Skill manifest ${this.paths.manifest} is not valid JSON: ${error.message}`, { cause: error });
		}
		if (!isPlainObject(parsed) || parsed.version !== MANIFEST_VERSION || !isPlainObject(parsed.skills)) {
			fail("SKILL_STATE_UNREADABLE", `Skill manifest ${this.paths.manifest} has an unsupported structure.`);
		}
		const skills = emptySkillMap();
		for (const [id, entry] of Object.entries(parsed.skills)) {
			if (!isValidSkillName(id) || !isPlainObject(entry) || entry.kind !== "bundle") {
				fail("SKILL_STATE_UNREADABLE", `Skill manifest ${this.paths.manifest} contains an invalid managed entry.`);
			}
			skills[id] = entry;
		}
		return {
			exists: true,
			rawText,
			data: { ...parsed, version: MANIFEST_VERSION, skills },
		};
	}

	#writeManifestText(text) {
		const purge = this.#existingPurgeRoot();
		if (purge === null) {
			try {
				mkdirSync(this.paths.purgeRoot, { recursive: true, mode: DIR_MODE });
			} catch (error) {
				fail("SKILL_STATE_UNREADABLE", `Cannot prepare purge state directory ${this.paths.purgeRoot}: ${error.message}`, { cause: error });
			}
			this.#existingPurgeRoot();
		}
		chmodSync(this.paths.purgeRoot, DIR_MODE);
		const existing = lstatOrNull(this.paths.manifest);
		if (existing !== null && (existing.isSymbolicLink() || !existing.isFile())) {
			fail("SKILL_STATE_UNREADABLE", `Skill manifest must be a regular file owned by this home: ${this.paths.manifest}`);
		}
		const temporary = `${this.paths.manifest}.tmp-${process.pid}-${randomUUID()}`;
		let fd = null;
		let created = false;
		try {
			fd = openSync(temporary, "wx", FILE_MODE);
			created = true;
			writeFileSync(fd, text, "utf8");
			fsyncSync(fd);
			closeSync(fd);
			fd = null;
			renameSync(temporary, this.paths.manifest);
		} catch (error) {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {}
			}
			if (created) {
				try {
					unlinkSync(temporary);
				} catch {}
			}
			if (error instanceof PurgeSkillError) throw error;
			fail("SKILL_WRITE_FAILED", `Cannot write skill manifest ${this.paths.manifest}: ${error.message}`, { cause: error });
		}
	}

	#writeManifest(data) {
		this.#writeManifestText(`${JSON.stringify(data, null, 2)}\n`);
	}

	#trashPath(target) {
		let result;
		try {
			result = spawnSync(this.#trashExecutable, [target], {
				encoding: "utf8",
				timeout: 30000,
				maxBuffer: 1024 * 1024,
			});
		} catch (error) {
			fail("SKILL_TRASH_FAILED", `The OS trash helper could not move the skill to the real trash: ${error.message}`, { cause: error });
		}
		if (result.error || result.status !== 0) {
			const detail = result.error?.message || String(result.stderr || "").trim() || `exit ${result.status}`;
			fail("SKILL_TRASH_FAILED", `The OS trash helper could not move the skill to the real trash: ${detail}`);
		}
		if (lstatOrNull(target) !== null) {
			fail("SKILL_TRASH_FAILED", `The OS trash helper reported success but ${basename(target)} is still present.`);
		}
	}

	#candidatesFromTree(map) {
		const files = new Map();
		for (const [path, entry] of map) {
			if (entry.type === "file") files.set(path, entry.data);
		}
		for (const path of map.keys()) {
			let index = path.lastIndexOf("/");
			while (index > 0) {
				const parent = path.slice(0, index);
				if (files.has(parent)) fail("SKILL_INVALID_ARCHIVE", `Archive path ${parent} is both a file and a directory.`);
				index = parent.lastIndexOf("/");
			}
		}
		const skillEntryPaths = [...files.keys()]
			.filter((path) => path === "SKILL.md" || path.endsWith("/SKILL.md"))
			.sort((left, right) => {
				const leftDepth = left.split("/").length;
				const rightDepth = right.split("/").length;
				return leftDepth - rightDepth || (left < right ? -1 : left > right ? 1 : 0);
			});
		const roots = [];
		for (const skillPath of skillEntryPaths) {
			const root = skillPath === "SKILL.md" ? "" : skillPath.slice(0, -"SKILL.md".length);
			if (roots.some((existing) => existing === "" || root === existing || root.startsWith(existing))) continue;
			roots.push(root);
		}
		if (roots.length === 0) fail("SKILL_ARCHIVE_NO_SKILL", "Skill source contains no SKILL.md bundle.");
		const candidates = [];
		const ids = new Set();
		for (const root of roots) {
			const documentBytes = files.get(`${root}SKILL.md`);
			const documentText = decodeUtf8(documentBytes, `${root || "root"}SKILL.md`);
			const parsed = parseSkillDocument(documentText);
			if (!parsed.ok) fail("SKILL_INVALID_DOCUMENT", parsed.error);
			if (ids.has(parsed.name)) fail("SKILL_DUPLICATE_ID", `Skill source contains a duplicate skill id: ${parsed.name}`);
			ids.add(parsed.name);
			const skillFiles = [];
			let bytes = 0;
			for (const [path, data] of files) {
				if (root !== "" && !path.startsWith(root)) continue;
				const relativePath = root === "" ? path : path.slice(root.length);
				if (!relativePath) continue;
				skillFiles.push({ path: relativePath, data });
				bytes += data.length;
			}
			candidates.push({
				id: parsed.name,
				description: parsed.description,
				files: skillFiles,
				bytes,
			});
		}
		candidates.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
		return candidates;
	}

	#installEntries(map) {
		const candidates = this.#candidatesFromTree(map);
		const manifest = this.#loadManifest();
		this.#existingSkillsRoot();
		for (const candidate of candidates) {
			const dest = join(this.skillsRoot, candidate.id);
			if (lstatOrNull(dest) !== null || lstatOrNull(join(this.skillsRoot, `${candidate.id}.md`)) !== null) {
				fail("SKILL_ALREADY_EXISTS", `Home skill "${candidate.id}" already exists or is managed; delete it before importing again.`);
			}
		}
		const timestamp = this.#timestamp();
		this.#ensureSkillsRoot();
		const token = `${process.pid}-${randomUUID()}`;
		const staged = [];
		try {
			for (const [index, candidate] of candidates.entries()) {
				const stage = join(this.skillsRoot, `.purge-stage-${token}-${index}`);
				mkdirSync(stage, { mode: DIR_MODE });
				staged.push({ candidate, stage, dest: join(this.skillsRoot, candidate.id) });
				for (const file of candidate.files) {
					const target = join(stage, ...file.path.split("/"));
					mkdirSync(dirname(target), { recursive: true, mode: DIR_MODE });
					writeFileSync(target, file.data, { flag: "wx", mode: FILE_MODE });
				}
			}
			const installed = [];
			try {
				for (const item of staged) {
					renameSync(item.stage, item.dest);
					installed.push(item);
				}
				const next = {
					...manifest.data,
					version: MANIFEST_VERSION,
					skills: copySkillMap(manifest.data.skills),
				};
				for (const item of staged) {
					next.skills[item.candidate.id] = { kind: "bundle", installedAt: timestamp };
				}
				this.#writeManifest(next);
				for (const item of installed) {
					this.#audit("skill_import", { id: item.candidate.id, files: item.candidate.files.length, bytes: item.candidate.bytes });
				}
				return {
					imported: staged.map(({ candidate, dest }) => ({
						id: candidate.id,
						description: candidate.description,
						kind: "bundle",
						managed: true,
						valid: true,
						path: join(dest, "SKILL.md"),
					})),
				};
			} catch (error) {
				const rollbackErrors = [];
				for (const item of installed.reverse()) {
					try {
						renameSync(item.dest, item.stage);
					} catch (rollbackError) {
						rollbackErrors.push(`${item.dest}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
					}
				}
				if (rollbackErrors.length > 0) {
					const original = error instanceof Error ? error.message : String(error);
					throw new PurgeSkillError(
						"SKILL_ROLLBACK_FAILED",
						`Skill installation failed (${original}) and rollback could not restore these unpublished bundles to staging: ${rollbackErrors.join("; ")}. They were not recorded in the manifest.`,
						{ cause: error },
					);
				}
				throw error;
			}
		} finally {
			for (const item of staged) removeInternal(item.stage);
		}
	}

	importArchive(input, filename = "skill.zip") {
		let bytes;
		if (Buffer.isBuffer(input)) bytes = input;
		else if (input instanceof Uint8Array) bytes = Buffer.from(input);
		else fail("SKILL_INVALID_ARCHIVE", "Skill archive input must be a Buffer or Uint8Array.");
		if (bytes.length === 0) fail("SKILL_ARCHIVE_EMPTY", "The skill archive is empty.");
		if (bytes.length > this.#limits.maxArchiveBytes) {
			fail("SKILL_ARCHIVE_TOO_LARGE", `Skill archive is too large (maximum ${this.#limits.maxArchiveBytes} bytes).`);
		}
		const lower = String(filename ?? "").toLowerCase();
		const zipMagic = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
		const gzipMagic = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
		const namedZip = lower.endsWith(".zip");
		const namedGzip = lower.endsWith(".tgz") || lower.endsWith(".tar.gz");
		const namedTar = lower.endsWith(".tar");
		let map;
		if (namedZip) {
			if (!zipMagic) fail("SKILL_INVALID_ARCHIVE", "File is not a valid ZIP archive.");
			map = parseZip(bytes, this.#limits);
		} else if (namedGzip || (!namedTar && gzipMagic)) {
			if (!gzipMagic) fail("SKILL_INVALID_ARCHIVE", "File is not valid gzip data.");
			let unpacked;
			try {
				unpacked = gunzipSync(bytes, { maxOutputLength: this.#limits.maxUnpackedBytes });
			} catch (error) {
				if (error.code === "ERR_BUFFER_TOO_LARGE") {
					fail("SKILL_ARCHIVE_TOO_LARGE", "Gzip stream exceeds the configured unpacked size limit.");
				}
				fail("SKILL_INVALID_ARCHIVE", "File is not valid gzip data.", { cause: error });
			}
			map = parseTar(unpacked, this.#limits);
		} else if (namedTar || zipMagic === false && gzipMagic === false && bytes.length >= 512) {
			if (namedTar && gzipMagic) {
				let unpacked;
				try {
					unpacked = gunzipSync(bytes, { maxOutputLength: this.#limits.maxUnpackedBytes });
				} catch (error) {
					fail("SKILL_INVALID_ARCHIVE", "File is not valid gzip data.", { cause: error });
				}
				map = parseTar(unpacked, this.#limits);
			} else {
				map = parseTar(bytes, this.#limits);
			}
		} else if (zipMagic) {
			map = parseZip(bytes, this.#limits);
		} else {
			fail("SKILL_UNSUPPORTED_ARCHIVE", "Skill import supports folders and ZIP, TAR, TGZ or tar.gz archives.");
		}
		return this.#installEntries(map);
	}

	importPath(sourcePath) {
		if (typeof sourcePath !== "string" || sourcePath.trim() === "") {
			fail("SKILL_INVALID_SOURCE", "A skill folder or archive path is required.");
		}
		const source = resolve(sourcePath);
		let stat;
		try {
			stat = lstatSync(source);
		} catch (error) {
			fail("SKILL_INVALID_SOURCE", `Skill source does not exist or is unreadable: ${source}`, { cause: error });
		}
		if (stat.isSymbolicLink()) fail("SKILL_ARCHIVE_LINK", "Skill import source cannot be a symbolic link.");
		this.#existingSkillsRoot();
		let agentReal;
		try {
			agentReal = realpathSync(this.agentDir);
		} catch {
			agentReal = this.agentDir;
		}
		const skillsReal = lstatOrNull(this.skillsRoot) === null ? join(agentReal, "skills") : realpathSync(this.skillsRoot);
		const sourceReal = realpathSync(source);
		if (isInside(skillsReal, sourceReal)) {
			fail("SKILL_INVALID_SOURCE", "Cannot import from inside the home skills directory.");
		}
		if (stat.isDirectory()) {
			if (isInside(sourceReal, skillsReal)) {
				fail("SKILL_INVALID_SOURCE", "Cannot import a folder that contains the home skills directory.");
			}
			const map = readFolderSource(source, this.#limits);
			return this.#installEntries(map);
		}
		if (stat.isFile()) {
			const name = basename(source);
			if (!/\.(?:zip|tgz|tar\.gz|tar)$/i.test(name)) {
				fail("SKILL_UNSUPPORTED_ARCHIVE", "Skill import supports folders and ZIP, TAR, TGZ or tar.gz archives.");
			}
			if (stat.size > this.#limits.maxArchiveBytes) {
				fail("SKILL_ARCHIVE_TOO_LARGE", `Skill archive is too large (maximum ${this.#limits.maxArchiveBytes} bytes).`);
			}
			let bytes;
			try {
				bytes = readFileSync(source);
			} catch (error) {
				fail("SKILL_INVALID_SOURCE", `Cannot read skill archive ${source}: ${error.message}`, { cause: error });
			}
			return this.importArchive(bytes, name);
		}
		fail("SKILL_ARCHIVE_NONREGULAR", "Skill import source supports only regular files and directories.");
	}

	listSkills() {
		const manifest = this.#loadManifest();
		const rootStat = this.#existingSkillsRoot();
		if (rootStat === null) return [];
		let entries;
		try {
			entries = readdirSync(this.skillsRoot, { withFileTypes: true });
		} catch (error) {
			fail("SKILL_STATE_UNREADABLE", `Cannot list home skills at ${this.skillsRoot}: ${error.message}`, { cause: error });
		}
		entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
		const out = [];
		const seen = new Set();
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			const full = join(this.skillsRoot, entry.name);
			let stat;
			try {
				stat = lstatSync(full);
			} catch {
				continue;
			}
			if (stat.isSymbolicLink()) continue;
			if (stat.isDirectory()) {
				const skillFile = join(full, "SKILL.md");
				const skillStat = lstatOrNull(skillFile);
				if (skillStat === null || skillStat.isSymbolicLink() || !skillStat.isFile()) continue;
				if (skillStat.size > this.#limits.maxUnpackedBytes) continue;
				let raw;
				try {
					raw = readFileSync(skillFile, "utf8");
				} catch {
					continue;
				}
				const parsed = parseSkillDocument(raw);
				const id = parsed.ok ? parsed.name : (isValidSkillName(entry.name) ? entry.name : "");
				if (!id || seen.has(id)) continue;
				seen.add(id);
				const managed = entry.name === id && manifest.data.skills[id] !== undefined;
				out.push({
					id,
					description: parsed.ok ? parsed.description : "",
					kind: "bundle",
					path: skillFile,
					managed,
					valid: parsed.ok,
					...(parsed.ok ? {} : { error: parsed.error }),
				});
				continue;
			}
			if (!stat.isFile() || entry.name === "SKILL.md" || !entry.name.endsWith(".md")) continue;
			if (stat.size > this.#limits.maxUnpackedBytes) continue;
			let raw;
			try {
				raw = readFileSync(full, "utf8");
			} catch {
				continue;
			}
			const parsed = parseSkillDocument(raw);
			const fallback = entry.name.slice(0, -3);
			const id = parsed.ok ? parsed.name : (isValidSkillName(fallback) ? fallback : "");
			if (!id || seen.has(id)) continue;
			seen.add(id);
			out.push({
				id,
				description: parsed.ok ? parsed.description : "",
				kind: "flat",
				path: full,
				managed: false,
				valid: parsed.ok,
				...(parsed.ok ? {} : { error: parsed.error }),
			});
		}
		out.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
		return out;
	}

	deleteSkill(id) {
		if (!isValidSkillName(id)) fail("SKILL_INVALID_ID", "Skill id must be kebab-case and at most 64 characters.");
		const manifest = this.#loadManifest();
		const rootStat = this.#existingSkillsRoot();
		const dest = join(this.skillsRoot, id);
		const stat = rootStat === null ? null : lstatOrNull(dest);
		if (manifest.data.skills[id] === undefined) {
			if (stat !== null) fail("SKILL_NOT_MANAGED", `Home skill "${id}" exists but is not managed by purge and will not be deleted.`);
			fail("SKILL_NOT_FOUND", `Skill not found: ${id}`);
		}
		if (stat === null) fail("SKILL_NOT_FOUND", `Managed skill directory is missing: ${id}`);
		if (stat.isSymbolicLink() || !stat.isDirectory()) {
			fail("SKILL_STATE_UNREADABLE", `Managed skill ${id} must be a real directory owned by this home; refusing deletion.`);
		}
		const next = {
			...manifest.data,
			version: MANIFEST_VERSION,
			skills: copySkillMap(manifest.data.skills),
		};
		delete next.skills[id];
		this.#writeManifest(next);
		try {
			this.#trashPath(dest);
		} catch (error) {
			if (lstatOrNull(dest) !== null) {
				try {
					this.#writeManifestText(manifest.rawText);
				} catch (restoreError) {
					throw new PurgeSkillError(
						"SKILL_ROLLBACK_FAILED",
						`${error.message} Restoring the previous skill manifest also failed: ${restoreError.message}. The still-present bundle "${id}" is no longer recorded as managed.`,
						{ cause: error },
					);
				}
			}
			throw error;
		}
		this.#audit("skill_delete", { id });
		return { id, kind: "bundle", path: dest };
	}
}
