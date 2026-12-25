import { createHash, randomBytes } from "node:crypto";

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const OP_CONTINUATION = 0;
export const OP_TEXT = 1;
export const OP_BINARY = 2;
export const OP_CLOSE = 8;
export const OP_PING = 9;
export const OP_PONG = 10;
export const MAX_CONTROL_PAYLOAD = 125;

export function acceptKey(key) {
	return createHash("sha1").update(`${key}${WS_GUID}`, "utf8").digest("base64");
}

export function encodeFrame(opcode, payload = Buffer.alloc(0), options = {}) {
	const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
	if (opcode >= 8 && body.length > MAX_CONTROL_PAYLOAD) throw new RangeError("WebSocket control frame payload exceeds 125 bytes");
	const fin = options.fin !== false;
	const mask = options.mask === true;
	let header;
	if (body.length < 126) {
		header = Buffer.alloc(2);
		header[1] = body.length | (mask ? 0x80 : 0);
	} else if (body.length <= 65535) {
		header = Buffer.alloc(4);
		header[1] = 126 | (mask ? 0x80 : 0);
		header.writeUInt16BE(body.length, 2);
	} else {
		header = Buffer.alloc(10);
		header[1] = 127 | (mask ? 0x80 : 0);
		header.writeBigUInt64BE(BigInt(body.length), 2);
	}
	header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
	if (!mask) return Buffer.concat([header, body]);
	const key = options.maskKey ?? randomBytes(4);
	const masked = Buffer.alloc(body.length);
	for (let index = 0; index < body.length; index += 1) masked[index] = body[index] ^ key[index % 4];
	return Buffer.concat([header, key, masked]);
}

function parseError(frames, message) {
	return { frames, rest: Buffer.alloc(0), error: message };
}

export function parseFrames(input, options = {}) {
	const requireMask = options.requireMask !== false;
	const maxMessageBytes = options.maxMessageBytes ?? 16 * 1024 * 1024;
	const frames = [];
	let offset = 0;
	while (input.length - offset >= 2) {
		const first = input[offset];
		const second = input[offset + 1];
		const fin = (first & 0x80) !== 0;
		const opcode = first & 0x0f;
		const masked = (second & 0x80) !== 0;
		let length = second & 0x7f;
		if ((first & 0x70) !== 0) return parseError(frames, "reserved bits set without a negotiated extension");
		if (![0, 1, 2, 8, 9, 10].includes(opcode)) return parseError(frames, "unknown WebSocket opcode");
		const control = opcode >= 8;
		if (control && (!fin || length > MAX_CONTROL_PAYLOAD)) return parseError(frames, "invalid control frame");
		if (requireMask && !masked) return parseError(frames, "client WebSocket frames must be masked");
		let header = 2;
		if (length === 126) {
			if (input.length - offset < 4) break;
			length = input.readUInt16BE(offset + 2);
			header = 4;
			if (length < 126) return parseError(frames, "non-minimal WebSocket length encoding");
		} else if (length === 127) {
			if (input.length - offset < 10) break;
			const large = input.readBigUInt64BE(offset + 2);
			if (large > BigInt(Number.MAX_SAFE_INTEGER)) return parseError(frames, "WebSocket payload too large");
			length = Number(large);
			header = 10;
			if (length <= 65535) return parseError(frames, "non-minimal WebSocket length encoding");
		}
		if (control && length > MAX_CONTROL_PAYLOAD) return parseError(frames, "invalid control frame");
		if (length > maxMessageBytes) return parseError(frames, "message too large");
		const maskOffset = offset + header;
		const dataOffset = maskOffset + (masked ? 4 : 0);
		if (input.length < dataOffset + length) break;
		const payload = Buffer.from(input.subarray(dataOffset, dataOffset + length));
		if (masked) {
			const key = input.subarray(maskOffset, maskOffset + 4);
			for (let index = 0; index < payload.length; index += 1) payload[index] ^= key[index % 4];
		}
		frames.push({ fin, opcode, payload });
		offset = dataOffset + length;
	}
	return { frames, rest: offset === 0 ? input : Buffer.from(input.subarray(offset)), error: null };
}

export function closePayload(payload) {
	if (!payload || payload.length < 2) return { code: null, reason: "" };
	return { code: payload.readUInt16BE(0), reason: payload.subarray(2).toString("utf8") };
}

export function encodeClose(code = 1000, reason = "") {
	const text = Buffer.from(String(reason), "utf8").subarray(0, MAX_CONTROL_PAYLOAD - 2);
	const payload = Buffer.alloc(2 + text.length);
	payload.writeUInt16BE(code, 0);
	text.copy(payload, 2);
	return encodeFrame(OP_CLOSE, payload);
}
