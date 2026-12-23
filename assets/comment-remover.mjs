import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRASH = join(ROOT, "bin", "trash");
const DEFAULT_EXCLUDED = new Set([
	".git",
	".hg",
	".svn",
	".cache",
	".mypy_cache",
	".next",
	".nuxt",
	".pytest_cache",
	".ruff_cache",
	".tox",
	".venv",
	"__pycache__",
	"backups",
	"build",
	"coverage",
	"deps",
	"dist",
	"external",
	"node_modules",
	"out",
	"target",
	"third-party",
	"third_party",
	"tmp",
	"var",
	"vendor",
	"venv",
]);
const EXTENSION_LANGUAGE = new Map([
	[".js", "javascript"],
	[".mjs", "javascript"],
	[".cjs", "javascript"],
	[".ts", "typescript"],
	[".mts", "typescript"],
	[".cts", "typescript"],
	[".py", "python"],
	[".pyi", "python"],
	[".sh", "shell"],
	[".bash", "shell"],
	[".zsh", "shell"],
	[".rb", "ruby"],
	[".pl", "perl"],
	[".pm", "perl"],
	[".php", "php"],
	[".go", "go"],
	[".rs", "rust"],
	[".c", "c"],
	[".h", "c"],
	[".cc", "cpp"],
	[".cpp", "cpp"],
	[".cxx", "cpp"],
	[".hpp", "cpp"],
	[".hh", "cpp"],
	[".hxx", "cpp"],
	[".java", "java"],
	[".cs", "csharp"],
	[".kt", "kotlin"],
	[".kts", "kotlin"],
	[".swift", "swift"],
	[".scala", "scala"],
	[".dart", "dart"],
	[".css", "css"],
	[".scss", "scss"],
	[".sql", "sql"],
	[".lua", "lua"],
	[".yml", "yaml"],
	[".yaml", "yaml"],
	[".toml", "toml"],
	[".ini", "ini"],
	[".cfg", "ini"],
	[".conf", "ini"],
]);
const LICENSE_PATTERN = /(?:SPDX-License-Identifier|SPDX-FileCopyrightText|\bCopyright\b|©|\bLicensed under\b|\bMIT License\b|\bApache License\b|\bGNU (?:General Public|Lesser General Public|Affero General Public) License\b|\bBSD \d-Clause\b|\bThis file is part of\b|\bThis program is free software\b|\bRedistribution and use\b|\bAll rights reserved\b|@(?:license|preserve|copyright)\b)/i;
const LICENSE_CONTINUATION_PATTERN = /\b(?:License|Licensed|warranties|warranty|liability|merchantability|noninfringement|Permission is hereby granted|free of charge|without restriction|above copyright notice|SOFTWARE IS PROVIDED|authors? or copyright|implied warranties|fitness for a particular purpose|obtain a copy|applicable law|compliance with the License|See the License|GNU (?:General Public|Lesser General|Affero)|Free Software Foundation|either version|any later version|governing permissions|limitations under the License|copy of the License|distributed under the License|except as expressly|corresponding source|object code|source code)\b/i;
const LICENSE_BLOCK_OPENER = /(?:\bMIT License\b|\bApache License\b|\bGNU (?:General Public|Lesser General|Affero General Public) License\b|\bBSD \d-Clause\b|\bThis file is part of\b|\bThis program is free software\b|\bRedistribution and use\b|\bLicensed under\b|\bPermission is hereby granted\b)/i;
const DIRECTIVE_PATTERNS = [
	/^eslint-(?:disable|enable)(?:-(?:next-line|line))?\b/,
	/^@ts-(?:expect-error|ignore|nocheck|check)\b/,
	/^type:\s*ignore\b/,
	/^\/\s*<(?:reference|amd-module|amd-dependency)\b/,
	/^go:[A-Za-z0-9_]+\b/,
	/^\+build\b/,
	/^#?__(?:PURE|INLINE|NO_SIDE_EFFECTS?)__\b/,
	/^@__PURE__\b/,
	/sourceMappingURL=/,
	/^(?:prettier-ignore|biome-ignore|lint-ignore|rustfmt::skip)\b/,
	/^(?:istanbul|c8|v8|node:coverage)\s+ignore\b/,
	/^(?:@cc_on|@sourceURL|@jsx\w*|@vite-ignore|webpack\w*|@babel\w*)\b/,
	/^(?:noqa\b|ruff:|flake8:|pyright:|mypy:|pylint:|pylama:|bandit:|nosec\b|pragma:|fmt:\s*(?:off|on|skip)|isort:\s*(?:skip|off|on)|coding[:=]|-\*-\s*coding\b)/,
	/^(?:shellcheck\s+(?:disable|shell|source)=|shfmt:|SBATCH\b|PBS\b|BASH_SOURCE\b)/,
	/^(?:frozen_string_literal:|encoding:|typed:|warn_indent:|shareable_constant_value:|rubocop:(?:disable|enable|todo)|nocov\b|simplecov:)/,
	/^yaml-language-server:/,
	/^(?:phpcs:|phpstan|psalm\b|noinspection\b)/,
	/^#(?:region|endregion)\b/,
];
const HELP = [
	"Usage: pi-agent-comment-remover [options] <path>...",
	"",
	"Remove explanatory comments with a syntax-aware scanner. Directories are walked",
	"recursively and skipped in place when they match the default exclusion list.",
	"Preview is the default and writes nothing. --write applies changes in place",
	"through an atomic same-directory replace; there is no automatic backup.",
	"",
	"Options:",
	"  -n, --dry-run       report what would change; write nothing (default)",
	"  -w, --write         rewrite changed files in place",
	"      --check         exit 1 when a removable comment exists; write nothing",
	"      --no-verify     skip the available pre-write syntax checker",
	"      --exclude LIST  comma-separated names added to the default exclusions",
	"      --verbose       list skipped paths, kept directives and kept licenses",
	"  -h, --help          show this help",
	"",
	"Preserved: shebangs and machine directives (eslint, @ts-expect-error,",
	"type: ignore, //go:build, @ts-ignore, sourceMappingURL, noqa, shellcheck,",
	"rubocop, SPDX/copyright/license headers), quoted strings and vendor trees.",
	"Default exclusions include .git, node_modules, third-party, third_party,",
	"vendor, deps, external, dist, build, out, target, backups, tmp, var,",
	"virtual environments and caches. Unknown extensions are skipped.",
	"",
	"Supported extensions: .js .mjs .cjs .ts .mts .cts .py .pyi .sh .bash .zsh",
	".rb .pl .pm .php .go .rs .c .h .cc .cpp .cxx .hpp .hh .hxx .java .cs .kt",
	".kts .swift .scala .dart .css .scss .sql .lua .yml .yaml .toml .ini .cfg .conf",
	"",
	"Exit codes: 0 clean or processed, 1 comments found under --check or any file",
	"failed, 2 usage error. Paths after -- are treated literally.",
	"",
].join("\n");

function isIdentStart(ch) {
	const code = ch.charCodeAt(0);
	return ch === "_" || ch === "$" || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code > 127;
}

function isIdentPart(ch) {
	const code = ch.charCodeAt(0);
	return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function pushToken(tokens, source, start, end, style) {
	tokens.push({ start, end, raw: source.slice(start, end), style });
}

function lineCommentEnd(source, start) {
	let end = start;
	while (end < source.length && source[end] !== "\n" && source[end] !== "\r") end += 1;
	return end;
}

function scanJavaScript(source) {
	const tokens = [];
	let offset = 0;
	if (source.startsWith("#!")) {
		offset = lineCommentEnd(source, 0);
		pushToken(tokens, source, 0, offset, "line");
	}
	const expressionKeywords = new Set([
		"return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of",
		"new", "yield", "await", "else", "do", "export", "default",
	]);
	function skipQuoted(index, quote) {
		let cursor = index + 1;
		while (cursor < source.length) {
			if (source[cursor] === "\\") {
				cursor += 2;
				continue;
			}
			if (source[cursor] === quote) return cursor + 1;
			cursor += 1;
		}
		return cursor;
	}
	function skipTemplate(index) {
		let cursor = index + 1;
		while (cursor < source.length) {
			const ch = source[cursor];
			if (ch === "\\") {
				cursor += 2;
				continue;
			}
			if (ch === "`") return cursor + 1;
			if (ch === "$" && source[cursor + 1] === "{") {
				cursor = scanCode(cursor + 2, true).index;
				continue;
			}
			cursor += 1;
		}
		return cursor;
	}
	function tryRegex(index) {
		let cursor = index + 1;
		let inClass = false;
		while (cursor < source.length) {
			const ch = source[cursor];
			if (ch === "\\") {
				cursor += 2;
				continue;
			}
			if (ch === "\n" || ch === "\r") return -1;
			if (ch === "[") inClass = true;
			else if (ch === "]") inClass = false;
			else if (ch === "/" && !inClass) {
				cursor += 1;
				while (cursor < source.length && /[A-Za-z]/.test(source[cursor])) cursor += 1;
				return cursor;
			}
			cursor += 1;
		}
		return -1;
	}
	function scanCode(start, stopOnBrace) {
		let cursor = start;
		let depth = 0;
		let canStartRegex = true;
		while (cursor < source.length) {
			const ch = source[cursor];
			const next = source[cursor + 1];
			if (ch === "/" && next === "/") {
				const end = lineCommentEnd(source, cursor + 2);
				pushToken(tokens, source, cursor, end, "line");
				cursor = end;
				continue;
			}
			if (ch === "/" && next === "*") {
				const close = source.indexOf("*/", cursor + 2);
				const end = close < 0 ? source.length : close + 2;
				pushToken(tokens, source, cursor, end, "block");
				cursor = end;
				continue;
			}
			if (ch === "/") {
				if (canStartRegex) {
					const end = tryRegex(cursor);
					if (end !== -1) {
						cursor = end;
						canStartRegex = false;
						continue;
					}
				}
				cursor += 1;
				canStartRegex = true;
				continue;
			}
			if (ch === "'" || ch === '"') {
				cursor = skipQuoted(cursor, ch);
				canStartRegex = false;
				continue;
			}
			if (ch === "`") {
				cursor = skipTemplate(cursor);
				canStartRegex = false;
				continue;
			}
			if (ch === "{") {
				depth += 1;
				cursor += 1;
				canStartRegex = true;
				continue;
			}
			if (ch === "}") {
				if (stopOnBrace && depth === 0) return { index: cursor + 1 };
				depth = Math.max(0, depth - 1);
				cursor += 1;
				canStartRegex = false;
				continue;
			}
			if (isIdentStart(ch)) {
				let end = cursor + 1;
				while (end < source.length && isIdentPart(source[end])) end += 1;
				canStartRegex = expressionKeywords.has(source.slice(cursor, end));
				cursor = end;
				continue;
			}
			if (ch >= "0" && ch <= "9") {
				let end = cursor + 1;
				while (end < source.length && /[0-9A-Za-z_.]/.test(source[end])) end += 1;
				cursor = end;
				canStartRegex = false;
				continue;
			}
			if (/\s/.test(ch)) {
				cursor += 1;
				continue;
			}
			if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
				cursor += 2;
				canStartRegex = false;
				continue;
			}
			if (ch === ")" || ch === "]") {
				cursor += 1;
				canStartRegex = false;
				continue;
			}
			if ("([,;:?=!&|+-*%^~<>".includes(ch)) {
				cursor += 1;
				canStartRegex = true;
				continue;
			}
			cursor += 1;
			canStartRegex = true;
		}
		return { index: cursor };
	}
	scanCode(offset, false);
	return tokens;
}

function skipQuotedLike(source, index, quote, options = {}) {
	const multiline = options.multiline !== false;
	const escapes = options.escapes !== false;
	const doubled = options.doubled === true;
	let cursor = index + 1;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (escapes && ch === "\\") {
			cursor += 2;
			continue;
		}
		if (ch === quote) {
			if (doubled && source[cursor + 1] === quote) {
				cursor += 2;
				continue;
			}
			return cursor + 1;
		}
		if (!multiline && (ch === "\n" || ch === "\r")) return cursor;
		cursor += 1;
	}
	return cursor;
}

function skipYamlBlockScalar(source, index, lineStart) {
	const header = /^[|>](?:(?:[1-9][+-]?)|(?:[+-][1-9]?))?[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/.exec(source.slice(index));
	if (!header) return -1;
	const prefix = source.slice(lineStart, index);
	const properties = /(?:^|[ \t])(?:(?:&|!)[^\s]+(?:[ \t]+|$))+$/.exec(prefix);
	const plainPrefix = properties ? prefix.slice(0, properties.index) : prefix;
	if (!/^[ \t]*$/.test(plainPrefix) && !/(?:^|[ \t])-[ \t]*$/.test(plainPrefix) && !/:[ \t]*$/.test(plainPrefix)) return -1;
	const parentIndent = (prefix.match(/^ */) || [""])[0].length;
	let cursor = index + header[0].length;
	while (cursor < source.length) {
		let lineEnd = source.indexOf("\n", cursor);
		if (lineEnd < 0) lineEnd = source.length;
		const line = source.slice(cursor, lineEnd).replace(/\r$/, "");
		if (line.trim() !== "") {
			const indent = (line.match(/^ */) || [""])[0].length;
			if (indent <= parentIndent) break;
		}
		cursor = lineEnd < source.length ? lineEnd + 1 : lineEnd;
	}
	return cursor;
}

function skipRubyInterpolation(source, index) {
	let cursor = index + 1;
	let depth = 1;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (ch === "\\") {
			cursor += 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === "`") {
			cursor = skipQuotedLike(source, cursor, ch, { multiline: true });
			continue;
		}
		if (ch === "{") {
			depth += 1;
			cursor += 1;
			continue;
		}
		if (ch === "}") {
			depth -= 1;
			cursor += 1;
			if (depth === 0) return cursor;
			continue;
		}
		cursor += 1;
	}
	return source.length;
}

function rubyPercentEnd(source, index) {
	let cursor = index + 1;
	let type = "";
	if ("qQwWiIrxs".includes(source[cursor] || "")) {
		type = source[cursor];
		cursor += 1;
	}
	const opening = source[cursor];
	if (!opening || opening === "=" || /[A-Za-z0-9_\s]/.test(opening)) return -1;
	const pairs = { "(": ")", "[": "]", "{": "}", "<": ">" };
	const closing = pairs[opening] || opening;
	const nested = closing !== opening;
	const interpolating = type === "" || "QWIrx".includes(type);
	let depth = 1;
	cursor += 1;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (ch === "\\") {
			cursor += 2;
			continue;
		}
		if (interpolating && ch === "#" && source[cursor + 1] === "{") {
			cursor = skipRubyInterpolation(source, cursor + 1);
			continue;
		}
		if (nested && ch === opening) depth += 1;
		else if (ch === closing) {
			depth -= 1;
			if (depth === 0) return cursor + 1;
		}
		cursor += 1;
	}
	return source.length;
}

function rubyRegexCanStart(source, index, rubyLocals) {
	let previous = index - 1;
	const spaced = source[previous] === " " || source[previous] === "\t";
	while (previous >= 0 && (source[previous] === " " || source[previous] === "\t")) previous -= 1;
	if (previous < 0 || source[previous] === "\n") return true;
	if ("=(,[{;:!&|?+-*%^~<>".includes(source[previous])) return true;
	if (!/[a-z_]/.test(source[previous])) return false;
	let start = previous;
	while (start > 0 && /[a-z_]/.test(source[start - 1])) start -= 1;
	const prefix = source[start - 1] || "";
	if (/[@$!~+\-]/.test(prefix) || (prefix === ":" && source[start - 2] !== ":")) return false;
	const word = source.slice(start, previous + 1);
	if (["self", "true", "false", "nil", "__dir__"].includes(word)) return false;
	return ["return", "when", "if", "unless", "while", "until", "and", "or", "not", "then", "do", "else", "elsif", "case", "yield", "break", "next", "in"].includes(word) || (spaced && !rubyLocals.has(word) && !/\s/.test(source[index + 1] || ""));
}

function rubyRegexEnd(source, index) {
	let cursor = index + 1;
	let inClass = false;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (ch === "\\") {
			cursor += 2;
			continue;
		}
		if (ch === "[") inClass = true;
		else if (ch === "]") inClass = false;
		else if (!inClass && ch === "#" && source[cursor + 1] === "{") {
			cursor = skipRubyInterpolation(source, cursor + 1);
			continue;
		} else if (!inClass && ch === "/") {
			cursor += 1;
			while (cursor < source.length && /[a-z]/i.test(source[cursor])) cursor += 1;
			return cursor;
		}
		cursor += 1;
	}
	return -1;
}

function addRubyBindingNames(text, rubyLocals) {
	let start = 0;
	let depth = 0;
	let quote = "";
	const addSegment = (segment) => {
		let cleaned = segment.trim().replace(/^[*&]+\s*/, "");
		if (cleaned.startsWith("(") && cleaned.endsWith(")")) {
			addRubyBindingNames(cleaned.slice(1, -1), rubyLocals);
			return;
		}
		const match = /^([a-z_][A-Za-z0-9_]*)/.exec(cleaned);
		if (match) rubyLocals.add(match[1]);
	};
	for (let cursor = 0; cursor < text.length; cursor += 1) {
		const ch = text[cursor];
		if (quote) {
			if (ch === "\\") cursor += 1;
			else if (ch === quote) quote = "";
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "(" || ch === "[" || ch === "{") depth += 1;
		else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
		else if ((ch === "," || ch === ";") && depth === 0) {
			addSegment(text.slice(start, cursor));
			start = cursor + 1;
		}
	}
	addSegment(text.slice(start));
}

function rubyPlainHeredocTerminates(source, start, delimiter) {
	const first = source.indexOf("\n", start);
	if (first < 0) return false;
	let cursor = first + 1;
	while (cursor <= source.length) {
		let lineEnd = source.indexOf("\n", cursor);
		if (lineEnd < 0) lineEnd = source.length;
		if (source.slice(cursor, lineEnd).replace(/\r$/, "") === delimiter) return true;
		if (lineEnd === source.length) break;
		cursor = lineEnd + 1;
	}
	return false;
}

function parseRubyHeredoc(source, index, rubyLocals) {
	let cursor = index + 2;
	let indented = false;
	let modified = false;
	if (source[cursor] === "~" || source[cursor] === "-") {
		indented = true;
		modified = true;
		cursor += 1;
	}
	let quote = "";
	if (source[cursor] === "'" || source[cursor] === '"' || source[cursor] === "`") {
		quote = source[cursor];
		cursor += 1;
	}
	const start = cursor;
	while (cursor < source.length && /[A-Za-z0-9_]/.test(source[cursor])) cursor += 1;
	if (cursor === start) return null;
	const delimiter = source.slice(start, cursor);
	if (quote) {
		if (source[cursor] !== quote) return null;
		cursor += 1;
	}
	if (!quote && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(delimiter)) return null;
	if (!quote && !modified) {
		let previous = index - 1;
		while (previous >= 0 && (source[previous] === " " || source[previous] === "\t")) previous -= 1;
		if (previous >= 0 && !/[\s=(,\[{;:?!&|+\-*\/%<>^~]/.test(source[previous])) {
			if (!/[A-Za-z_]/.test(source[previous])) return null;
			let start = previous;
			while (start >= 0 && /[A-Za-z0-9_]/.test(source[start])) start -= 1;
			const word = source.slice(start + 1, previous + 1);
			if (!/^[a-z_]/.test(word) || /[@$]/.test(source[start] || "") || rubyLocals.has(word) || !rubyPlainHeredocTerminates(source, cursor, delimiter)) return null;
		}
	}
	return { next: cursor, heredoc: { delimiter, indented } };
}

function skipRubyHeredocBody(source, start, heredoc) {
	let cursor = start;
	while (cursor < source.length) {
		let lineEnd = source.indexOf("\n", cursor);
		if (lineEnd < 0) lineEnd = source.length;
		let line = source.slice(cursor, lineEnd).replace(/\r$/, "");
		if (heredoc.indented) line = line.replace(/^[ \t]+/, "");
		if (line === heredoc.delimiter) return lineEnd < source.length ? lineEnd + 1 : lineEnd;
		cursor = lineEnd < source.length ? lineEnd + 1 : source.length;
	}
	return source.length;
}

function scanHashLike(source, options = {}) {
	const tokens = [];
	const pendingHeredocs = [];
	const rubyLocals = new Set();
	let cursor = 0;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (options.ruby && ch === "\n") {
			cursor += 1;
			while (pendingHeredocs.length > 0) cursor = skipRubyHeredocBody(source, cursor, pendingHeredocs.shift());
			continue;
		}
		if (options.yamlBlocks && (ch === "|" || ch === ">")) {
			const lineStart = source.lastIndexOf("\n", cursor - 1) + 1;
			const end = skipYamlBlockScalar(source, cursor, lineStart);
			if (end !== -1) {
				cursor = end;
				continue;
			}
		}
		if (options.ruby && ch === "%") {
			const end = rubyPercentEnd(source, cursor);
			if (end !== -1) {
				cursor = end;
				continue;
			}
		}
		if (options.ruby && ch === "/" && rubyRegexCanStart(source, cursor, rubyLocals)) {
			const end = rubyRegexEnd(source, cursor);
			if (end !== -1) {
				cursor = end;
				continue;
			}
		}
		if (options.ruby && ch === "<" && source[cursor + 1] === "<") {
			const parsed = parseRubyHeredoc(source, cursor, rubyLocals);
			if (parsed) {
				pendingHeredocs.push(parsed.heredoc);
				cursor = parsed.next;
				continue;
			}
		}
		if (options.ruby && /[A-Za-z_]/.test(ch) && (cursor === 0 || !/[A-Za-z0-9_]/.test(source[cursor - 1]))) {
			let end = cursor + 1;
			while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end += 1;
			const word = source.slice(cursor, end);
			let probe = end;
			while (probe < source.length && (source[probe] === " " || source[probe] === "\t")) probe += 1;
			const assignment = /^(?:=(?![=~>])|\|\|=|&&=|\*\*=|<<=|>>=|[-+*\/%&|^]=)/.test(source.slice(probe, probe + 4));
			const parallelAssignment = /^,\s*(?:[*&]{0,2}\s*[a-z_][A-Za-z0-9_]*\s*,\s*)*[*&]{0,2}\s*[a-z_][A-Za-z0-9_]*\s*=(?![=~>])/.test(source.slice(probe));
			if (/^[a-z_]/.test(word) && !/[@$]/.test(source[cursor - 1] || "") && (assignment || parallelAssignment)) rubyLocals.add(word);
			if (word === "def" && !/[:@$.]/.test(source[cursor - 1] || "")) {
				let header = end;
				while (header < source.length && (source[header] === " " || source[header] === "\t")) header += 1;
				while (header < source.length && !/[\s(;]/.test(source[header])) header += 1;
				while (header < source.length && (source[header] === " " || source[header] === "\t")) header += 1;
				if (source[header] === "(") {
					const close = source.indexOf(")", header + 1);
					if (close !== -1) addRubyBindingNames(source.slice(header + 1, close), rubyLocals);
				} else {
					let lineEnd = source.indexOf("\n", header);
					if (lineEnd < 0) lineEnd = source.length;
					const semicolon = source.indexOf(";", header);
					if (semicolon !== -1 && semicolon < lineEnd) lineEnd = semicolon;
					addRubyBindingNames(source.slice(header, lineEnd), rubyLocals);
				}
			}
			cursor = end;
			continue;
		}
		if (options.ruby && ch === "|" && source[cursor + 1] !== "|") {
			let previous = cursor - 1;
			while (previous >= 0 && (source[previous] === " " || source[previous] === "\t")) previous -= 1;
			const afterBrace = source[previous] === "{";
			const afterDo = previous >= 1 && source.slice(previous - 1, previous + 1) === "do" && !/[A-Za-z0-9_]/.test(source[previous - 2] || "");
			if (afterBrace || afterDo) {
				const close = source.indexOf("|", cursor + 1);
				if (close !== -1 && close - cursor < 256 && !source.slice(cursor + 1, close).includes("\n")) addRubyBindingNames(source.slice(cursor + 1, close), rubyLocals);
			}
		}
		if (options.ruby && ch === "-" && source[cursor + 1] === ">" && source[cursor + 2] === "(") {
			const close = source.indexOf(")", cursor + 3);
			if (close !== -1) addRubyBindingNames(source.slice(cursor + 3, close), rubyLocals);
		}
		if (options.tripleQuotes && (ch === "'" || ch === '"') && source.startsWith(ch.repeat(3), cursor)) {
			const close = source.indexOf(ch.repeat(3), cursor + 3);
			cursor = close < 0 ? source.length : close + 3;
			continue;
		}
		if ((ch === "'" || ch === '"') || (options.backtick && ch === "`")) {
			cursor = skipQuotedLike(source, cursor, ch, {
				multiline: options.multilineQuotes === true || ch === "`",
				escapes: ch !== "'" || options.backslashSingle !== false,
			});
			continue;
		}
		if (options.rubyBlocks && (cursor === 0 || source[cursor - 1] === "\n") && /^=begin(?:\s|$)/.test(source.slice(cursor, cursor + 16))) {
			let end = cursor;
			let pos = cursor;
			let found = false;
			while (pos < source.length) {
				let nextLine = source.indexOf("\n", pos);
				if (nextLine < 0) nextLine = source.length;
				const line = source.slice(pos, nextLine).replace(/\r$/, "");
				if (pos !== cursor && /^=end(?:\s|$)/.test(line)) {
					end = nextLine;
					found = true;
					break;
				}
				pos = nextLine < source.length ? nextLine + 1 : source.length;
			}
			if (!found) end = source.length;
			pushToken(tokens, source, cursor, end, "block");
			cursor = end;
			continue;
		}
		if (options.semicolon && ch === ";" && (cursor === 0 || /\s/.test(source[cursor - 1]))) {
			const end = lineCommentEnd(source, cursor + 1);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		if (ch === "#") {
			if (options.hashBoundary && cursor > 0 && !/\s/.test(source[cursor - 1])) {
				cursor += 1;
				continue;
			}
			if (options.skipDollarHash && cursor > 0 && source[cursor - 1] === "$") {
				cursor += 1;
				continue;
			}
			const end = lineCommentEnd(source, cursor + 1);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		cursor += 1;
	}
	return tokens;
}

function skipShellQuoted(source, index, quote, escaped) {
	let cursor = index + 1;
	while (cursor < source.length) {
		if (escaped && source[cursor] === "\\") {
			cursor += 2;
			continue;
		}
		if (source[cursor] === quote) return cursor + 1;
		cursor += 1;
	}
	return cursor;
}

function parseHeredoc(source, start) {
	let cursor = start + 2;
	let stripTabs = false;
	if (source[cursor] === "-") {
		stripTabs = true;
		cursor += 1;
	}
	while (source[cursor] === " " || source[cursor] === "\t") cursor += 1;
	const first = source[cursor];
	if (!first || !/[A-Za-z_'"\\]/.test(first)) return null;
	let delimiter = "";
	while (cursor < source.length && !/[\s;|&()<>]/.test(source[cursor])) {
		const ch = source[cursor];
		if (ch === "\\" && cursor + 1 < source.length) {
			delimiter += source[cursor + 1];
			cursor += 2;
			continue;
		}
		if (ch === "'" || ch === '"') {
			const quote = ch;
			cursor += 1;
			while (cursor < source.length && source[cursor] !== quote) {
				delimiter += source[cursor];
				cursor += 1;
			}
			if (source[cursor] === quote) cursor += 1;
			continue;
		}
		delimiter += ch;
		cursor += 1;
	}
	if (!delimiter) return null;
	return { next: cursor, heredoc: { delimiter, stripTabs } };
}

function skipHeredocBody(source, start, heredoc) {
	let cursor = start;
	while (cursor < source.length) {
		let lineEnd = source.indexOf("\n", cursor);
		if (lineEnd < 0) lineEnd = source.length;
		let line = source.slice(cursor, lineEnd).replace(/\r$/, "");
		if (heredoc.stripTabs) line = line.replace(/^\t+/, "");
		if (line === heredoc.delimiter) return lineEnd < source.length ? lineEnd + 1 : lineEnd;
		cursor = lineEnd < source.length ? lineEnd + 1 : source.length;
	}
	return source.length;
}

function scanShell(source) {
	const tokens = [];
	const pendingHeredocs = [];
	let cursor = 0;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (ch === "\\") {
			cursor += 2;
			continue;
		}
		if (ch === "$" && source[cursor + 1] === "'") {
			cursor = skipShellQuoted(source, cursor + 1, "'", true);
			continue;
		}
		if (ch === "'") {
			cursor = skipShellQuoted(source, cursor, "'", false);
			continue;
		}
		if (ch === '"') {
			cursor = skipShellQuoted(source, cursor, '"', true);
			continue;
		}
		if (ch === "`") {
			cursor = skipShellQuoted(source, cursor, "`", true);
			continue;
		}
		if (ch === "<" && source[cursor + 1] === "<" && source[cursor + 2] !== "<") {
			const parsed = parseHeredoc(source, cursor);
			if (parsed) {
				pendingHeredocs.push(parsed.heredoc);
				cursor = parsed.next;
				continue;
			}
		}
		if (ch === "#" && (cursor === 0 || /[\s;|&()<>]/.test(source[cursor - 1]))) {
			const end = lineCommentEnd(source, cursor + 1);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		if (ch === "\n") {
			cursor += 1;
			while (pendingHeredocs.length > 0) {
				cursor = skipHeredocBody(source, cursor, pendingHeredocs.shift());
			}
			continue;
		}
		cursor += 1;
	}
	return tokens;
}

function rustRawEnd(source, index) {
	if (source[index] !== "r") return -1;
	let cursor = index + 1;
	let hashes = 0;
	while (source[cursor] === "#") {
		hashes += 1;
		cursor += 1;
	}
	if (source[cursor] !== '"') return -1;
	const closing = `"${"#".repeat(hashes)}`;
	const end = source.indexOf(closing, cursor + 1);
	return end < 0 ? source.length : end + closing.length;
}

function scanCLike(source, options = {}) {
	const tokens = [];
	let cursor = 0;
	while (cursor < source.length) {
		const ch = source[cursor];
		const next = source[cursor + 1];
		if (options.php && ch === "<" && source.startsWith("<<<", cursor)) {
			const opening = /^<<<[ \t]*(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))[ \t]*\r?\n/.exec(source.slice(cursor));
			if (opening) {
				const delimiter = opening[1] || opening[2] || opening[3];
				let scan = cursor + opening[0].length;
				let end = source.length;
				while (scan < source.length) {
					let lineEnd = source.indexOf("\n", scan);
					if (lineEnd < 0) lineEnd = source.length;
					const line = source.slice(scan, lineEnd).replace(/\r$/, "");
					const trimmed = line.replace(/^[ \t]+/, "");
					if (trimmed.startsWith(delimiter) && !/[A-Za-z0-9_]/.test(trimmed[delimiter.length] || "")) {
						end = scan + (line.length - trimmed.length) + delimiter.length;
						break;
					}
					scan = lineEnd < source.length ? lineEnd + 1 : source.length;
				}
				cursor = end;
				continue;
			}
		}
		if (options.scss && (ch === "u" || ch === "U") && source.slice(cursor, cursor + 4).toLowerCase() === "url(" && (cursor === 0 || !isIdentPart(source[cursor - 1]))) {
			let end = cursor + 4;
			while (end < source.length) {
				const inner = source[end];
				if (inner === '"' || inner === "'" || inner === "`") {
					end = skipQuotedLike(source, end, inner, { multiline: true });
					continue;
				}
				if (inner === "\\") {
					end = Math.min(source.length, end + 2);
					continue;
				}
				end += 1;
				if (inner === ")") break;
			}
			cursor = end;
			continue;
		}
		if (options.hash && ch === "#" && !(options.php && next === "[")) {
			const end = lineCommentEnd(source, cursor + 1);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		if (options.lineSlash !== false && ch === "/" && next === "/") {
			const end = lineCommentEnd(source, cursor + 2);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		if (ch === "/" && next === "*") {
			let depth = 1;
			let end = cursor + 2;
			while (end < source.length && depth > 0) {
				if (options.nestedBlocks && source.startsWith("/*", end)) {
					depth += 1;
					end += 2;
				} else if (source.startsWith("*/", end)) {
					depth -= 1;
					end += 2;
				} else {
					end += 1;
				}
			}
			if (depth > 0) end = source.length;
			pushToken(tokens, source, cursor, end, "block");
			cursor = end;
			continue;
		}
		if (ch === '"') {
			if (options.tripleDouble && source.startsWith('"""', cursor)) {
				const close = source.indexOf('"""', cursor + 3);
				cursor = close < 0 ? source.length : close + 3;
				continue;
			}
			if (options.verbatim && (source[cursor - 1] === "@" || (source[cursor - 1] === "$" && source[cursor - 2] === "@"))) {
				cursor = skipQuotedLike(source, cursor, '"', { multiline: true, doubled: true, escapes: false });
				continue;
			}
			cursor = skipQuotedLike(source, cursor, '"', { multiline: options.multilineDouble === true });
			continue;
		}
		if (ch === "'") {
			if (options.rust) {
				if (source[cursor + 1] === "\\") {
					cursor = skipQuotedLike(source, cursor, "'", { multiline: false });
				} else if (cursor + 2 < source.length && source[cursor + 2] === "'") {
					cursor += 3;
				} else {
					cursor += 1;
				}
				continue;
			}
			cursor = skipQuotedLike(source, cursor, "'", { multiline: false });
			continue;
		}
		if (ch === "`" && options.backtick === "raw") {
			const close = source.indexOf("`", cursor + 1);
			cursor = close < 0 ? source.length : close + 1;
			continue;
		}
		if (ch === "`" && options.backtick === "escaped") {
			cursor = skipQuotedLike(source, cursor, "`", { multiline: true });
			continue;
		}
		if (options.rust && ch === "r") {
			const end = rustRawEnd(source, cursor);
			if (end !== -1) {
				cursor = end;
				continue;
			}
		}
		if (options.cppRaw && ch === "R" && next === '"' && (cursor === 0 || !isIdentPart(source[cursor - 1]))) {
			const open = source.indexOf("(", cursor + 2);
			const delimiter = open < 0 ? "" : source.slice(cursor + 2, open);
			if (open >= 0 && delimiter.length <= 16 && !/[\s()\\]/.test(delimiter)) {
				const closing = `)${delimiter}"`;
				const end = source.indexOf(closing, open + 1);
				cursor = end < 0 ? source.length : end + closing.length;
				continue;
			}
		}
		cursor += 1;
	}
	return tokens;
}

function scanSql(source) {
	const tokens = [];
	let cursor = 0;
	while (cursor < source.length) {
		const ch = source[cursor];
		const next = source[cursor + 1];
		if (ch === "'" || ch === '"' || ch === "`") {
			cursor = skipQuotedLike(source, cursor, ch, { multiline: true, doubled: true });
			continue;
		}
		if (ch === "[") {
			cursor += 1;
			while (cursor < source.length) {
				if (source[cursor] === "]") {
					if (source[cursor + 1] === "]") {
						cursor += 2;
						continue;
					}
					cursor += 1;
					break;
				}
				cursor += 1;
			}
			continue;
		}
		if (ch === "$") {
			const match = /^\$[A-Za-z_0-9]*\$/.exec(source.slice(cursor));
			if (match) {
				const closing = source.indexOf(match[0], cursor + match[0].length);
				cursor = closing < 0 ? source.length : closing + match[0].length;
				continue;
			}
		}
		if (ch === "-" && next === "-") {
			const end = lineCommentEnd(source, cursor + 2);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		if (ch === "/" && next === "*") {
			let depth = 1;
			let end = cursor + 2;
			while (end < source.length && depth > 0) {
				if (source.startsWith("/*", end)) {
					depth += 1;
					end += 2;
				} else if (source.startsWith("*/", end)) {
					depth -= 1;
					end += 2;
				} else {
					end += 1;
				}
			}
			if (depth > 0) end = source.length;
			pushToken(tokens, source, cursor, end, "block");
			cursor = end;
			continue;
		}
		cursor += 1;
	}
	return tokens;
}

function luaLongBracket(source, index) {
	if (source[index] !== "[") return null;
	let cursor = index + 1;
	let level = 0;
	while (source[cursor] === "=") {
		level += 1;
		cursor += 1;
	}
	if (source[cursor] !== "[") return null;
	return { level, contentStart: cursor + 1, closing: `]${"=".repeat(level)}]` };
}

function scanLua(source) {
	const tokens = [];
	let cursor = 0;
	while (cursor < source.length) {
		const ch = source[cursor];
		if (ch === "'" || ch === '"') {
			cursor = skipQuotedLike(source, cursor, ch, { multiline: false });
			continue;
		}
		if (ch === "[") {
			const bracket = luaLongBracket(source, cursor);
			if (bracket) {
				const close = source.indexOf(bracket.closing, bracket.contentStart);
				cursor = close < 0 ? source.length : close + bracket.closing.length;
				continue;
			}
		}
		if (ch === "-" && source[cursor + 1] === "-") {
			if (source[cursor + 2] === "[") {
				const bracket = luaLongBracket(source, cursor + 2);
				if (bracket) {
					const close = source.indexOf(bracket.closing, bracket.contentStart);
					const end = close < 0 ? source.length : close + bracket.closing.length;
					pushToken(tokens, source, cursor, end, "block");
					cursor = end;
					continue;
				}
			}
			const end = lineCommentEnd(source, cursor + 2);
			pushToken(tokens, source, cursor, end, "line");
			cursor = end;
			continue;
		}
		cursor += 1;
	}
	return tokens;
}

function commentBody(raw) {
	if (raw.startsWith("/*")) return raw.slice(2, raw.endsWith("*/") ? -2 : undefined).trim();
	if (raw.startsWith("//")) return raw.slice(2).trim();
	if (raw.startsWith("#")) return raw.slice(1).trim();
	if (raw.startsWith("--[")) {
		const match = /^--\[(=*)\[/.exec(raw);
		if (match) return raw.slice(match[0].length, raw.length - `]${match[1]}]`.length).trim();
	}
	if (raw.startsWith("--")) return raw.slice(2).trim();
	if (raw.startsWith("=begin")) return raw.trim();
	return raw.trim();
}

function directiveReason(raw) {
	if (raw.startsWith("#!")) return "shebang";
	if (raw.startsWith("/*!")) return "license";
	if (raw.startsWith("/*+")) return "directive";
	if (raw.startsWith("/**")) {
		const lines = raw.slice(3, raw.endsWith("*/") ? -2 : undefined).split(/\r?\n/).map((line) => line.replace(/^\s*\*+ ?/, ""));
		const normalized = lines.join("\n").trim();
		if (LICENSE_PATTERN.test(normalized)) return "license";
		if (/@[A-Za-z][A-Za-z0-9_-]*/.test(normalized)) return "directive";
	}
	const body = commentBody(raw);
	if (!body) return null;
	if (LICENSE_PATTERN.test(body)) return "license";
	for (const pattern of DIRECTIVE_PATTERNS) {
		if (pattern.test(body)) return "directive";
	}
	return null;
}

function classify(tokens, source) {
	const kept = new Map();
	tokens.forEach((token, index) => {
		const reason = directiveReason(token.raw);
		if (reason) kept.set(index, reason);
	});
	const adjacent = (previous, candidate) => candidate.style === "line" && !candidate.raw.startsWith("#!") && /^[ \t]*\r?\n[ \t]*$/.test(source.slice(previous.end, candidate.start));
	const pureSpdx = (body) => /^SPDX-(?:License-Identifier|FileCopyrightText):/i.test(body);
	for (let index = 0; index < tokens.length;) {
		const token = tokens[index];
		if (token.style !== "line" || token.raw.startsWith("#!")) {
			index += 1;
			continue;
		}
		const body = commentBody(token.raw);
		const spdxOnly = pureSpdx(body);
		const strong = !spdxOnly && LICENSE_PATTERN.test(body);
		const continuation = !spdxOnly && !strong && LICENSE_CONTINUATION_PATTERN.test(body);
		if (!spdxOnly && !strong && !continuation) {
			index += 1;
			continue;
		}
		let end = index + 1;
		let fullBlock = !spdxOnly && LICENSE_BLOCK_OPENER.test(body);
		if (!fullBlock) {
			for (let probe = index + 1; probe < tokens.length && adjacent(tokens[probe - 1], tokens[probe]); probe += 1) {
				const candidate = commentBody(tokens[probe].raw);
				if (LICENSE_BLOCK_OPENER.test(candidate)) {
					fullBlock = true;
					break;
				}
			}
		}
		if (fullBlock) {
			while (end < tokens.length && adjacent(tokens[end - 1], tokens[end])) end += 1;
		} else {
			while (end < tokens.length && adjacent(tokens[end - 1], tokens[end])) {
				const candidate = commentBody(tokens[end].raw);
				if (candidate !== "" && !pureSpdx(candidate) && !LICENSE_PATTERN.test(candidate) && !LICENSE_CONTINUATION_PATTERN.test(candidate)) break;
				end += 1;
			}
		}
		for (let mark = index; mark < end; mark += 1) {
			if (!kept.has(mark)) kept.set(mark, "license");
		}
		index = end;
	}
	return kept;
}

function lineNumberAt(source, index) {
	let line = 1;
	for (let cursor = 0; cursor < index; cursor += 1) if (source[cursor] === "\n") line += 1;
	return line;
}

function buildEdits(source, tokens, kept) {
	const edits = [];
	tokens.forEach((token, index) => {
		if (kept.has(index)) return;
		const { start, end } = token;
		const lineStart = source.lastIndexOf("\n", start - 1) + 1;
		const contentStart = lineStart === 0 && source.startsWith("\uFEFF") ? 1 : lineStart;
		const before = source.slice(contentStart, start);
		const nextBreak = source.indexOf("\n", end);
		const lineEnd = nextBreak < 0 ? source.length : nextBreak;
		const afterOnLine = source.slice(end, lineEnd);
		if (/^[ \t]*$/.test(before) && /^[ \t\r]*$/.test(afterOnLine)) {
			edits.push({ start: contentStart, end: nextBreak < 0 ? source.length : nextBreak + 1, text: "" });
			return;
		}
		if (token.style === "line") {
			let removalStart = start;
			while (removalStart > contentStart && (source[removalStart - 1] === " " || source[removalStart - 1] === "\t")) removalStart -= 1;
			edits.push({ start: removalStart, end, text: "" });
			return;
		}
		const beforeChar = start > 0 ? source[start - 1] : "";
		const afterChar = end < source.length ? source[end] : "";
		const horizontal = (ch) => ch === " " || ch === "\t" || ch === "\r";
		if (horizontal(beforeChar)) {
			if (horizontal(afterChar) || afterChar === "\n" || afterChar === "") {
				let removalStart = start;
				while (removalStart > contentStart && (source[removalStart - 1] === " " || source[removalStart - 1] === "\t")) removalStart -= 1;
				edits.push({ start: removalStart, end, text: "" });
			} else {
				edits.push({ start, end, text: "" });
			}
		} else if (beforeChar === "" || beforeChar === "\n" || beforeChar === "\uFEFF") {
			edits.push({ start, end, text: "" });
		} else if (afterChar === "" || afterChar === "\n" || horizontal(afterChar)) {
			edits.push({ start, end, text: "" });
		} else {
			edits.push({ start, end, text: " " });
		}
	});
	edits.sort((left, right) => right.start - left.start);
	let output = source;
	for (const edit of edits) output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
	return output;
}

export function detectLanguage(filePath) {
	return EXTENSION_LANGUAGE.get(extname(filePath).toLowerCase()) || null;
}

export function removeComments(source, language) {
	let tokens;
	switch (language) {
		case "javascript":
		case "typescript":
			tokens = scanJavaScript(source);
			break;
		case "python":
			tokens = scanHashLike(source, { tripleQuotes: true });
			break;
		case "yaml":
			tokens = scanHashLike(source, { hashBoundary: true, yamlBlocks: true });
			break;
		case "toml":
			tokens = scanHashLike(source, { tripleQuotes: true, backslashSingle: false });
			break;
		case "ini":
			tokens = scanHashLike(source, { hashBoundary: true, semicolon: true });
			break;
		case "ruby":
			tokens = scanHashLike(source, { multilineQuotes: true, backtick: true, rubyBlocks: true, ruby: true });
			break;
		case "perl":
			tokens = scanHashLike(source, { multilineQuotes: true, backtick: true, skipDollarHash: true });
			break;
		case "shell":
			tokens = scanShell(source);
			break;
		case "go":
			tokens = scanCLike(source, { backtick: "raw" });
			break;
		case "rust":
			tokens = scanCLike(source, { rust: true, nestedBlocks: true });
			break;
		case "c":
		case "cpp":
			tokens = scanCLike(source, { cppRaw: language === "cpp" });
			break;
		case "java":
		case "csharp":
		case "dart":
			tokens = scanCLike(source, { tripleDouble: language !== "dart", verbatim: language === "csharp" });
			break;
		case "kotlin":
		case "swift":
		case "scala":
			tokens = scanCLike(source, { nestedBlocks: true, tripleDouble: true });
			break;
		case "php":
			tokens = scanCLike(source, { hash: true, php: true, backtick: "escaped" });
			break;
		case "css":
			tokens = scanCLike(source, { lineSlash: false });
			break;
		case "scss":
			tokens = scanCLike(source, { scss: true });
			break;
		case "sql":
			tokens = scanSql(source);
			break;
		case "lua":
			tokens = scanLua(source);
			break;
		default:
			throw new Error(`unsupported language: ${language}`);
	}
	const kept = classify(tokens, source);
	const keptDetails = tokens
		.filter((_, index) => kept.has(index))
		.map((token, position) => {
			const original = tokens.indexOf(token);
			return {
				reason: kept.get(original),
				line: lineNumberAt(source, token.start),
				text: token.raw.split(/\r?\n/)[0].trim().slice(0, 160),
			};
		});
	return {
		code: buildEdits(source, tokens, kept),
		total: tokens.length,
		removed: tokens.length - kept.size,
		kept: keptDetails,
	};
}

function parseArgs(argv) {
	const options = {
		help: false,
		write: false,
		check: false,
		dryRun: false,
		noVerify: false,
		verbose: false,
		exclude: new Set(),
		paths: [],
	};
	let literal = false;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (literal) {
			options.paths.push(arg);
			continue;
		}
		if (arg === "--") {
			literal = true;
			continue;
		}
		if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "-w" || arg === "--write") options.write = true;
		else if (arg === "-n" || arg === "--dry-run") options.dryRun = true;
		else if (arg === "--check") options.check = true;
		else if (arg === "--no-verify") options.noVerify = true;
		else if (arg === "--verbose") options.verbose = true;
		else if (arg === "--exclude") {
			if (index + 1 >= argv.length) throw new Error("--exclude requires a comma-separated list");
			index += 1;
			for (const name of argv[index].split(",").map((entry) => entry.trim()).filter(Boolean)) options.exclude.add(name);
		} else if (arg.startsWith("--exclude=")) {
			for (const name of arg.slice("--exclude=".length).split(",").map((entry) => entry.trim()).filter(Boolean)) options.exclude.add(name);
		} else if (arg.startsWith("-") && arg !== "-") {
			throw new Error(`unknown option: ${arg}`);
		} else options.paths.push(arg);
	}
	const modes = [options.write, options.check, options.dryRun].filter(Boolean).length;
	if (modes > 1) throw new Error("--write, --check and --dry-run are mutually exclusive");
	if (options.help) return options;
	if (options.paths.length === 0) throw new Error("at least one path is required");
	return options;
}

function displayPath(cwd, absolutePath) {
	const shown = relative(cwd, absolutePath);
	return shown === "" ? "." : shown;
}

function collectFiles(options, cwd, stdout) {
	const discovered = [];
	const skipped = [];
	const failures = [];
	const seen = new Set();
	function visit(absolutePath, explicit) {
		let stats;
		try {
			stats = lstatSync(absolutePath);
		} catch (error) {
			if (explicit) failures.push({ path: displayPath(cwd, absolutePath), message: error.message });
			return;
		}
		if (stats.isSymbolicLink()) {
			skipped.push({ path: displayPath(cwd, absolutePath), reason: "symlink" });
			if (explicit) failures.push({ path: displayPath(cwd, absolutePath), message: "symbolic links are not followed" });
			return;
		}
		const name = basename(absolutePath);
		if (options.exclude.has(name)) {
			skipped.push({ path: displayPath(cwd, absolutePath), reason: "exclude option" });
			return;
		}
		if (DEFAULT_EXCLUDED.has(name) && (stats.isDirectory() || explicit)) {
			skipped.push({ path: displayPath(cwd, absolutePath), reason: "default exclusion" });
			return;
		}
		if (stats.isDirectory()) {
			let entries;
			try {
				entries = readdirSync(absolutePath, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
			} catch (error) {
				failures.push({ path: displayPath(cwd, absolutePath), message: error.message });
				return;
			}
			for (const entry of entries) visit(join(absolutePath, entry.name), false);
			return;
		}
		if (!stats.isFile()) {
			skipped.push({ path: displayPath(cwd, absolutePath), reason: "not a regular file" });
			return;
		}
		if (!detectLanguage(absolutePath)) {
			skipped.push({ path: displayPath(cwd, absolutePath), reason: "unsupported extension" });
			return;
		}
		if (seen.has(absolutePath)) return;
		seen.add(absolutePath);
		discovered.push(absolutePath);
	}
	for (const input of options.paths) visit(resolve(cwd, input), true);
	discovered.sort((left, right) => displayPath(cwd, left).localeCompare(displayPath(cwd, right)));
	if (options.verbose) {
		for (const entry of skipped) stdout.write(`skipped ${entry.path}: ${entry.reason}\n`);
	}
	return { files: discovered, skipped, failures };
}

function verifySyntax(language, extension, candidate) {
	let command;
	let args;
	if (language === "javascript") {
		command = process.execPath;
		args = ["--check", "--input-type=module", "-"];
	} else if (language === "python") {
		command = "python3";
		args = ["-c", "import ast, sys; ast.parse(sys.stdin.read())"];
	} else if (language === "shell") {
		command = extension === ".zsh" ? "zsh" : "bash";
		args = ["-n"];
	} else if (language === "ruby") {
		command = "ruby";
		args = ["-c"];
	} else if (language === "perl") {
		command = "perl";
		args = ["-c"];
	} else if (language === "php") {
		command = "php";
		args = ["-l"];
	} else if (language === "go") {
		command = "gofmt";
		args = ["-e"];
	} else {
		return { state: "skipped", reason: "no checker configured" };
	}
	const result = spawnSync(command, args, {
		input: candidate,
		encoding: "utf8",
		maxBuffer: 4 * 1024 * 1024,
		timeout: 15000,
	});
	if (result.error && result.error.code === "ENOENT") return { state: "skipped", reason: `${command} unavailable` };
	if (result.error) return { state: "failed", message: result.error.message };
	if (result.status !== 0) {
		const detail = (result.stderr || result.stdout || `${command} rejected the result`).trim().replace(/\s+/g, " ").slice(0, 400);
		return { state: "failed", message: detail };
	}
	return { state: "passed" };
}

function writeAtomic(target, content) {
	const stats = statSync(target);
	const temporary = join(dirname(target), `.${basename(target)}.comment-remover-${process.pid}-${randomUUID()}.tmp`);
	let ownsTemporary = true;
	try {
		try {
			writeFileSync(temporary, content, { mode: stats.mode & 0o7777, flag: "wx" });
		} catch (error) {
			if (error.code === "EEXIST") ownsTemporary = false;
			throw error;
		}
		chmodSync(temporary, stats.mode & 0o7777);
		renameSync(temporary, target);
		ownsTemporary = false;
	} catch (error) {
		if (ownsTemporary && existsSync(temporary)) {
			const cleaned = existsSync(TRASH) ? spawnSync(TRASH, [temporary], { stdio: "ignore" }) : { error: new Error("repository bin/trash is unavailable") };
			if (cleaned.error || cleaned.status !== 0) error.message += `; temporary file remains at ${temporary}`;
		}
		throw error;
	}
}

export function runCommentRemover(argv = [], io = {}) {
	const stdout = io.stdout || process.stdout;
	const stderr = io.stderr || process.stderr;
	const cwd = io.cwd || process.cwd();
	let options;
	try {
		options = parseArgs(argv);
	} catch (error) {
		stderr.write(`comment-remover: ${error.message}\n`);
		return 2;
	}
	if (options.help) {
		stdout.write(HELP);
		return 0;
	}
	const collected = collectFiles(options, cwd, stdout);
	let failures = collected.failures.length;
	for (const failure of collected.failures) stderr.write(`comment-remover: ${failure.path}: ${failure.message}\n`);
	let filesWithComments = 0;
	let commentsRemoved = 0;
	let directivesKept = 0;
	let rewritten = 0;
	let unchanged = 0;
	for (const absolutePath of collected.files) {
		const shown = displayPath(cwd, absolutePath);
		const extension = extname(absolutePath).toLowerCase();
		const language = detectLanguage(absolutePath);
		let source;
		try {
			const bytes = readFileSync(absolutePath);
			if (bytes.includes(0)) {
				if (options.verbose) stdout.write(`skipped ${shown}: binary content\n`);
				unchanged += 1;
				continue;
			}
			source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
		} catch (error) {
			failures += 1;
			stderr.write(`comment-remover: ${shown}: ${error.message}\n`);
			continue;
		}
		let result;
		try {
			result = removeComments(source, language);
		} catch (error) {
			failures += 1;
			stderr.write(`comment-remover: ${shown}: ${error.message}\n`);
			continue;
		}
		directivesKept += result.kept.length;
		if (options.verbose) {
			for (const entry of result.kept) stdout.write(`kept ${shown}:${entry.line} ${entry.reason}: ${entry.text}\n`);
		}
		if (result.removed === 0 || result.code === source) {
			unchanged += 1;
			if (options.check || options.verbose) stdout.write(`clean ${shown}: ${result.kept.length} kept, 0 removable\n`);
			continue;
		}
		filesWithComments += 1;
		commentsRemoved += result.removed;
		if (options.check) {
			stdout.write(`needs cleanup ${shown}: ${result.removed} removable comment(s), ${result.kept.length} kept\n`);
			continue;
		}
		if (!options.write) {
			stdout.write(`would rewrite ${shown}: ${result.removed} removable comment(s), ${result.kept.length} kept\n`);
			continue;
		}
		if (!options.noVerify) {
			const verification = verifySyntax(language, extension, result.code);
			if (verification.state === "failed") {
				failures += 1;
				stderr.write(`comment-remover: ${shown}: syntax verification failed; original preserved: ${verification.message}\n`);
				continue;
			}
			if (options.verbose && verification.state === "skipped") stdout.write(`unverified ${shown}: ${verification.reason}\n`);
		}
		try {
			writeAtomic(absolutePath, result.code);
			rewritten += 1;
			stdout.write(`rewrote ${shown}: ${result.removed} removable comment(s), ${result.kept.length} kept\n`);
		} catch (error) {
			failures += 1;
			stderr.write(`comment-remover: ${shown}: write failed; original preserved: ${error.message}\n`);
		}
	}
	const mode = options.check ? "check" : options.write ? "write" : "dry-run";
	stdout.write(
		`summary: ${mode}; scanned ${collected.files.length}; files changed ${rewritten}; files would change ${filesWithComments}; comments removed ${commentsRemoved}; directives kept ${directivesKept}; files unchanged ${unchanged}; failures ${failures}\n`,
	);
	if (failures > 0) return 1;
	if (options.check && filesWithComments > 0) return 1;
	return 0;
}
