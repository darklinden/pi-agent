import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "bin/pi-agent-comment-remover");
const SCRATCH = join(ROOT, "tmp");
mkdirSync(SCRATCH, { recursive: true });
const FIXTURE_ROOT = mkdtempSync(join(SCRATCH, "comment-remover-test-"));
const ENV = {
	PATH: process.env.PATH || "/usr/bin:/bin",
	HOME: FIXTURE_ROOT,
	TMPDIR: FIXTURE_ROOT,
	LANG: "C",
};

after(() => {
	const trash = join(ROOT, "bin/trash");
	if (!existsSync(trash)) throw new Error("repository bin/trash is unavailable; fixture was not cleaned");
	const result = spawnSync(trash, [FIXTURE_ROOT], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(`could not move fixture to OS trash: ${result.stderr || result.error?.message}`);
});

function runCli(args, cwd = FIXTURE_ROOT) {
	return spawnSync(process.execPath, [CLI, ...args], { cwd, env: ENV, encoding: "utf8", timeout: 30000 });
}

function makeTree(name, files) {
	const root = join(FIXTURE_ROOT, name);
	mkdirSync(root, { recursive: true });
	for (const [relative, content] of Object.entries(files)) {
		const path = join(root, relative);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	return root;
}

test("JavaScript preview, explicit write and check preserve strings, license and directives and are idempotent", () => {
	const original = [
		"#!/usr/bin/env node",
		"// SPDX-License-Identifier: MIT",
		"// Copyright (c) 2026 Synthetic Authors",
		"",
		"// Explain the greeting.",
		'const url = "https://example.invalid/#not-a-comment"; // trailing explanation',
		"const regex = /\\/\\/not-a-comment/g;",
		"const template = `/* ${url} is text */`;",
		"/* block explanation */",
		'export function greet() { return "/* kept */ # kept"; }',
		"",
	].join("\n");
	const expected = [
		"#!/usr/bin/env node",
		"// SPDX-License-Identifier: MIT",
		"// Copyright (c) 2026 Synthetic Authors",
		"",
		'const url = "https://example.invalid/#not-a-comment";',
		"const regex = /\\/\\/not-a-comment/g;",
		"const template = `/* ${url} is text */`;",
		'export function greet() { return "/* kept */ # kept"; }',
		"",
	].join("\n");
	const root = makeTree("javascript", { "src/example.js": original });
	const target = join(root, "src/example.js");
	const preview = runCli(["src/example.js"], root);
	assert.equal(preview.status, 0, preview.stderr || preview.error?.message);
	assert.match(preview.stdout, /dry-run/i);
	assert.match(preview.stdout, /would rewrite/i);
	assert.equal(readFileSync(target, "utf8"), original);
	const checkDirty = runCli(["--check", "src/example.js"], root);
	assert.equal(checkDirty.status, 1, checkDirty.stderr);
	assert.equal(readFileSync(target, "utf8"), original);
	const write = runCli(["--write", "--verbose", "src/example.js"], root);
	assert.equal(write.status, 0, write.stderr || write.error?.message);
	assert.match(write.stdout, /rewrote/i);
	assert.match(write.stdout, /kept .*license/i);
	assert.equal(readFileSync(target, "utf8"), expected);
	const clean = runCli(["--check", "--verbose", "src/example.js"], root);
	assert.equal(clean.status, 0, clean.stderr);
	assert.match(clean.stdout, /clean/i);
	const stable = statSync(target, { bigint: true }).mtimeNs;
	const second = runCli(["--write", "src/example.js"], root);
	assert.equal(second.status, 0, second.stderr);
	assert.equal(readFileSync(target, "utf8"), expected);
	assert.equal(statSync(target, { bigint: true }).mtimeNs, stable);
});

test("Python keeps shebang, encoding, license and type directives while preserving triple and raw strings", () => {
	const original = [
		"#!/usr/bin/env python3",
		"# -*- coding: utf-8 -*-",
		"# SPDX-License-Identifier: Apache-2.0",
		"# Copyright (c) 2026 Synthetic Authors",
		"",
		"# Explain the helper.",
		'"""Module string # not a comment."""',
		"def label(value):",
		'    text = "# still a string"',
		'    raw = r"\\# still raw"',
		'    multi = """line one',
		"    # still inside triple",
		'    """',
		"    total = value + 1  # type: ignore[operator]",
		"    other = 2  # noqa: E501",
		"    total = total + other + 3  # remove trailing",
		"    return text + raw + str(total) + multi",
		"",
	].join("\n");
	const expected = [
		"#!/usr/bin/env python3",
		"# -*- coding: utf-8 -*-",
		"# SPDX-License-Identifier: Apache-2.0",
		"# Copyright (c) 2026 Synthetic Authors",
		"",
		'"""Module string # not a comment."""',
		"def label(value):",
		'    text = "# still a string"',
		'    raw = r"\\# still raw"',
		'    multi = """line one',
		"    # still inside triple",
		'    """',
		"    total = value + 1  # type: ignore[operator]",
		"    other = 2  # noqa: E501",
		"    total = total + other + 3",
		"    return text + raw + str(total) + multi",
		"",
	].join("\n");
	const root = makeTree("python", { "tool.py": original });
	const target = join(root, "tool.py");
	const preview = runCli(["--verbose", "tool.py"], root);
	assert.equal(preview.status, 0, preview.stderr);
	assert.match(preview.stdout, /kept tool\.py:\d+ directive: # type: ignore/);
	assert.match(preview.stdout, /kept tool\.py:\d+ directive: # noqa/);
	assert.equal(readFileSync(target, "utf8"), original);
	const write = runCli(["--write", "tool.py"], root);
	assert.equal(write.status, 0, write.stderr);
	assert.equal(readFileSync(target, "utf8"), expected);
	assert.equal(runCli(["--check", "tool.py"], root).status, 0);
	const again = runCli(["--write", "--verbose", "tool.py"], root);
	assert.equal(again.status, 0, again.stderr);
	assert.equal(readFileSync(target, "utf8"), expected);
	assert.match(again.stdout, /clean tool\.py/);
});

test("shell scanner removes explanations outside quotes, parameters and heredocs", () => {
	const original = [
		"#!/usr/bin/env bash",
		"# shellcheck disable=SC2086",
		"# SPDX-License-Identifier: MIT",
		"",
		"# say hello",
		"set -eu",
		'name="world"',
		'echo "# kept in double quotes" # remove trailing',
		"echo '# kept in single quotes'",
		"echo plain#not-a-comment",
		'printf \'%s\\n\' "${name#w}" >/dev/null',
		"cat <<'EOF'",
		"# kept heredoc content",
		'echo "not code"',
		"EOF",
		"# remove final line",
		"",
	].join("\n");
	const expected = [
		"#!/usr/bin/env bash",
		"# shellcheck disable=SC2086",
		"# SPDX-License-Identifier: MIT",
		"",
		"set -eu",
		'name="world"',
		'echo "# kept in double quotes"',
		"echo '# kept in single quotes'",
		"echo plain#not-a-comment",
		'printf \'%s\\n\' "${name#w}" >/dev/null',
		"cat <<'EOF'",
		"# kept heredoc content",
		'echo "not code"',
		"EOF",
		"",
	].join("\n");
	const root = makeTree("shell", { "run.sh": original });
	const target = join(root, "run.sh");
	const write = runCli(["--write", "--verbose", "run.sh"], root);
	assert.equal(write.status, 0, write.stderr || write.stdout);
	assert.match(write.stdout, /kept run\.sh:\d+ shebang: #!\/usr\/bin\/env bash/);
	assert.match(write.stdout, /kept run\.sh:\d+ directive: # shellcheck disable=SC2086/);
	assert.equal(readFileSync(target, "utf8"), expected);
	const check = runCli(["--check", "run.sh"], root);
	assert.equal(check.status, 0, check.stdout);
});

function rewriteAndCheck(name, cases) {
	const originals = {};
	for (const [relative, fixture] of Object.entries(cases)) originals[relative] = fixture.original;
	const root = makeTree(name, originals);
	const write = runCli(["--write", "."], root);
	assert.equal(write.status, 0, `${name}\n${write.stdout}\n${write.stderr}`);
	for (const [relative, fixture] of Object.entries(cases)) {
		assert.equal(readFileSync(join(root, relative), "utf8"), fixture.expected, `${name}: ${relative}\n${write.stdout}`);
	}
	const check = runCli(["--check", "."], root);
	assert.equal(check.status, 0, `${name} second pass\n${check.stdout}\n${check.stderr}`);
	return root;
}

test("slash-delimited families preserve literals and directives and remove explanatory comments", () => {
	const cases = {
		"types.ts": {
			original: [
				"// SPDX-License-Identifier: MIT",
				"// remove this explanation",
				"/** explain this JSDoc comment */",
				"interface User { name: string }",
				"/** @type {number} */",
				"const typed = 1;",
				"// @ts-expect-error synthetic mismatch",
				'const count: number = "not a number";',
				"const pattern: RegExp = /\\/\\/ kept in regex/g;",
				"const value: string = `template // kept ${count as unknown as string}`;",
				"const user = { name: \"kept\" } satisfies User;",
				"export { value, pattern, user };",
				"",
			].join("\n"),
			expected: [
				"// SPDX-License-Identifier: MIT",
				"interface User { name: string }",
				"/** @type {number} */",
				"const typed = 1;",
				"// @ts-expect-error synthetic mismatch",
				'const count: number = "not a number";',
				"const pattern: RegExp = /\\/\\/ kept in regex/g;",
				"const value: string = `template // kept ${count as unknown as string}`;",
				"const user = { name: \"kept\" } satisfies User;",
				"export { value, pattern, user };",
				"",
			].join("\n"),
		},
		"main.go": {
			original: [
				"//go:build linux",
				"",
				"package main",
				"",
				'import "fmt"',
				"",
				"// Package explanation to remove.",
				"const raw = `// raw string",
				"/* raw block */",
				"# still raw`",
				'const quoted = "https://example.invalid/path // not a comment"',
				"",
				"/* block explanation */",
				"func main() {",
				"fmt.Println(raw, quoted) // trailing explanation",
				"}",
				"",
			].join("\n"),
			expected: [
				"//go:build linux",
				"",
				"package main",
				"",
				'import "fmt"',
				"",
				"const raw = `// raw string",
				"/* raw block */",
				"# still raw`",
				'const quoted = "https://example.invalid/path // not a comment"',
				"",
				"func main() {",
				"fmt.Println(raw, quoted)",
				"}",
				"",
			].join("\n"),
		},
		"lib.rs": {
			original: [
				"// SPDX-License-Identifier: MIT",
				"// Copyright (c) 2026 Synthetic Authors",
				"",
				"// Normal explanation.",
				"/* outer /* nested explanation */ still outer */",
				"pub fn demo<'a>(value: &'a str) -> &'a str {",
				'    let raw = r#"// raw string /* raw */"#;',
				'    let pattern = "/* quoted */ // quoted";',
				"    let ch = '/';",
				'    println!("{}{}{}", value, raw, pattern);',
				"    let _ = ch;",
				"    value // trailing",
				"}",
				"",
			].join("\n"),
			expected: [
				"// SPDX-License-Identifier: MIT",
				"// Copyright (c) 2026 Synthetic Authors",
				"",
				"pub fn demo<'a>(value: &'a str) -> &'a str {",
				'    let raw = r#"// raw string /* raw */"#;',
				'    let pattern = "/* quoted */ // quoted";',
				"    let ch = '/';",
				'    println!("{}{}{}", value, raw, pattern);',
				"    let _ = ch;",
				"    value",
				"}",
				"",
			].join("\n"),
		},
		"example.cpp": {
			original: [
				"// explain the fixture",
				"#include <string>",
				"/* block explanation */",
				'const char* raw = R"tag(// kept raw /* kept raw */)tag";',
				'const char* quoted = "// kept quoted /* kept quoted */";',
				"const char slash = '/';",
				"int main() { return slash == '/' ? 0 : 1; } // trailing",
				"",
			].join("\n"),
			expected: [
				"#include <string>",
				'const char* raw = R"tag(// kept raw /* kept raw */)tag";',
				'const char* quoted = "// kept quoted /* kept quoted */";',
				"const char slash = '/';",
				"int main() { return slash == '/' ? 0 : 1; }",
				"",
			].join("\n"),
		},
		"Demo.java": {
			original: [
				"// explain the demo",
				"public class Demo {",
				"    public static void main(String[] args) {",
				'        String block = """',
				"            // inside text block",
				'            """;',
				'        String quoted = "// kept";',
				"        System.out.println(block + quoted); // trailing",
				"    }",
				"}",
				"",
			].join("\n"),
			expected: [
				"public class Demo {",
				"    public static void main(String[] args) {",
				'        String block = """',
				"            // inside text block",
				'            """;',
				'        String quoted = "// kept";',
				"        System.out.println(block + quoted);",
				"    }",
				"}",
				"",
			].join("\n"),
		},
		"App.cs": {
			original: [
				"// explain the app",
				"namespace Demo {",
				"    class App {",
				"        static void Main() {",
				'            var text = @"// kept verbatim";',
				'            var lines = @"first // kept verbatim',
				'second /* kept verbatim */ ""quoted"" // kept',
				'third # kept";',
				"            System.Console.WriteLine(text); // trailing",
				"        }",
				"    }",
				"}",
				"",
			].join("\n"),
			expected: [
				"namespace Demo {",
				"    class App {",
				"        static void Main() {",
				'            var text = @"// kept verbatim";',
				'            var lines = @"first // kept verbatim',
				'second /* kept verbatim */ ""quoted"" // kept',
				'third # kept";',
				"            System.Console.WriteLine(text);",
				"        }",
				"    }",
				"}",
				"",
			].join("\n"),
		},
		"app.kt": {
			original: [
				"// explain the program",
				"fun main() {",
				'    val raw = """// kept /* raw */"""',
				'    val text = "// kept"',
				"    println(raw + text) // trailing",
				"}",
				"",
			].join("\n"),
			expected: [
				"fun main() {",
				'    val raw = """// kept /* raw */"""',
				'    val text = "// kept"',
				"    println(raw + text)",
				"}",
				"",
			].join("\n"),
		},
		"theme.css": {
			original: [
				"/* SPDX-License-Identifier: MIT */",
				"/* explain the theme */",
				".keep {",
				'  content: "/* string */";',
				"  color: red; /* trailing */",
				"}",
				"",
			].join("\n"),
			expected: [
				"/* SPDX-License-Identifier: MIT */",
				".keep {",
				'  content: "/* string */";',
				"  color: red;",
				"}",
				"",
			].join("\n"),
		},
		"theme.scss": {
			original: [
				"// explain the variables",
				"$color: red; // trailing line comment",
				'.box { content: "// kept"; color: $color; /* remove inline */ }',
				".hero { background: url(https://example.invalid/image.png); } // trailing url explanation",
				".escape { background: url(foo\\)//bar); } // trailing escaped url explanation",
				"",
			].join("\n"),
			expected: [
				"$color: red;",
				'.box { content: "// kept"; color: $color; }',
				".hero { background: url(https://example.invalid/image.png); }",
				".escape { background: url(foo\\)//bar); }",
				"",
			].join("\n"),
		},
	};
	rewriteAndCheck("slash-families", cases);
});

test("hash and semicolon families keep configuration syntax and quoted hashes intact", () => {
	const cases = {
		"app.rb": {
			original: [
				"#!/usr/bin/env ruby",
				"# frozen_string_literal: true",
				"# SPDX-License-Identifier: MIT",
				"# Copyright (c) 2026 Synthetic Authors",
				"",
				"# Explain the labels.",
				"names = %w[one two]",
				"percent = %q{# kept in percent literal}",
				'counter = 10',
				"counter %= 2 # remove modulo assignment explanation",
				'interpolated = %Q{a #{x["}"]} # still literal}',
				"heredoc = <<~TEXT",
				"  # kept in heredoc",
				"  literal // kept",
				"TEXT",
				"lower = <<text",
				"  # kept in lowercase heredoc",
				"  literal // kept",
				"text",
				"letters = []",
				"foo = 'kept'",
				"letters <<foo # remove append explanation",
				"x = 1; y = 2; x<<y # remove shift explanation",
				"first, second = 1, 2",
				"first<<second # remove multiple-assignment shift explanation",
				"puts first # remove subsequent explanation",
				"second",
				"items = [1, 2]",
				"items.each { |left, right| left<<right } # remove block shift explanation",
				"puts items # remove after-block explanation",
				"items.each do |left, right|",
				"  left<<right # remove multiline block shift explanation",
				"  puts left # remove multiline block body explanation",
				"right",
				"end",
				"def merge_values(left, right)",
				"  left<<right # remove method-parameter shift explanation",
				"  puts left # remove method-body explanation",
				"right",
				"end",
				"pattern = /puts = 1/",
				"escaped_pattern = /a\\/puts = 1/",
				'quoted_pattern = /#{value["/"]} puts = 1/',
				"pattern.split /puts = 1/",
				"Formatter::scan /puts = 1/",
				"@count = 8",
				'value = @count /2 + format("%s", <<TEXT).length / 3',
				"# payload literal",
				"hello",
				"TEXT",
				"puts <<TEXT",
				"  # kept in command heredoc",
				"  literal // kept",
				"TEXT",
				"puts <<'QUOTED_TEXT'",
				"# kept in single-quoted command heredoc",
				"QUOTED_TEXT",
				'puts <<"DOUBLE_TEXT"',
				"# kept in double-quoted command heredoc",
				"DOUBLE_TEXT",
				"render <<'RENDERED'",
				"# kept in rendered heredoc",
				"RENDERED",
				"def greeting",
				"  return <<RETURNED",
				"  # kept in returned heredoc",
				"  literal // kept",
				"RETURNED",
				"end",
				"names.each do |word|",
				'  puts "#{word}/#not-a-comment" # trailing',
				"end",
				"=begin",
				"block explanation",
				"=end",
				'puts names.join(", ") # last',
				"",
			].join("\n"),
			expected: [
				"#!/usr/bin/env ruby",
				"# frozen_string_literal: true",
				"# SPDX-License-Identifier: MIT",
				"# Copyright (c) 2026 Synthetic Authors",
				"",
				"names = %w[one two]",
				"percent = %q{# kept in percent literal}",
				'counter = 10',
				"counter %= 2",
				'interpolated = %Q{a #{x["}"]} # still literal}',
				"heredoc = <<~TEXT",
				"  # kept in heredoc",
				"  literal // kept",
				"TEXT",
				"lower = <<text",
				"  # kept in lowercase heredoc",
				"  literal // kept",
				"text",
				"letters = []",
				"foo = 'kept'",
				"letters <<foo",
				"x = 1; y = 2; x<<y",
				"first, second = 1, 2",
				"first<<second",
				"puts first",
				"second",
				"items = [1, 2]",
				"items.each { |left, right| left<<right }",
				"puts items",
				"items.each do |left, right|",
				"  left<<right",
				"  puts left",
				"right",
				"end",
				"def merge_values(left, right)",
				"  left<<right",
				"  puts left",
				"right",
				"end",
				"pattern = /puts = 1/",
				"escaped_pattern = /a\\/puts = 1/",
				'quoted_pattern = /#{value["/"]} puts = 1/',
				"pattern.split /puts = 1/",
				"Formatter::scan /puts = 1/",
				"@count = 8",
				'value = @count /2 + format("%s", <<TEXT).length / 3',
				"# payload literal",
				"hello",
				"TEXT",
				"puts <<TEXT",
				"  # kept in command heredoc",
				"  literal // kept",
				"TEXT",
				"puts <<'QUOTED_TEXT'",
				"# kept in single-quoted command heredoc",
				"QUOTED_TEXT",
				'puts <<"DOUBLE_TEXT"',
				"# kept in double-quoted command heredoc",
				"DOUBLE_TEXT",
				"render <<'RENDERED'",
				"# kept in rendered heredoc",
				"RENDERED",
				"def greeting",
				"  return <<RETURNED",
				"  # kept in returned heredoc",
				"  literal // kept",
				"RETURNED",
				"end",
				"names.each do |word|",
				'  puts "#{word}/#not-a-comment"',
				"end",
				'puts names.join(", ")',
				"",
			].join("\n"),
		},
		"app.pl": {
			original: [
				"#!/usr/bin/env perl",
				"use strict;",
				"use warnings;",
				"",
				"# Explain the greeting.",
				'my $text = "# kept in string";',
				"my $literal = '# kept single';",
				"my $count = length($text); # trailing",
				'print "$text $literal $count\\n";',
				"",
			].join("\n"),
			expected: [
				"#!/usr/bin/env perl",
				"use strict;",
				"use warnings;",
				"",
				'my $text = "# kept in string";',
				"my $literal = '# kept single';",
				"my $count = length($text);",
				'print "$text $literal $count\\n";',
				"",
			].join("\n"),
		},
		"demo.php": {
			original: [
				"<?php",
				"// SPDX-License-Identifier: MIT",
				"// explain the demo",
				"#[SyntheticAttribute]",
				"function demo($value) {",
				'    $a = "# kept in string"; // trailing line comment',
				"    $b = 'https://example.invalid/#kept';",
				"    $doc = <<<TEXT",
				"    // kept in heredoc",
				"    # kept in heredoc",
				"    TEXT;",
				"    return $a . $b . $value; # trailing hash comment",
				"}",
				"",
			].join("\n"),
			expected: [
				"<?php",
				"// SPDX-License-Identifier: MIT",
				"#[SyntheticAttribute]",
				"function demo($value) {",
				'    $a = "# kept in string";',
				"    $b = 'https://example.invalid/#kept';",
				"    $doc = <<<TEXT",
				"    // kept in heredoc",
				"    # kept in heredoc",
				"    TEXT;",
				"    return $a . $b . $value;",
				"}",
				"",
			].join("\n"),
		},
		"config.yaml": {
			original: [
				"# SPDX-License-Identifier: MIT",
				"# explain the configuration",
				"url: https://example.invalid/path#fragment",
				'quoted: "# kept"',
				"literal: 'it''s # kept'",
				"# standalone trailing explanation",
				"name: value",
				"other: kept # inline explanation",
				"script: |",
				"  # payload comment stays literal",
				'  echo "literal" # stays too',
				"notes: >-",
				"  # folded hash stays literal",
				"anchored: &cmd |",
				"  # anchored payload stays literal",
				"tagged: !!str >",
				"  # tagged payload stays literal",
				"",
			].join("\n"),
			expected: [
				"# SPDX-License-Identifier: MIT",
				"url: https://example.invalid/path#fragment",
				'quoted: "# kept"',
				"literal: 'it''s # kept'",
				"name: value",
				"other: kept",
				"script: |",
				"  # payload comment stays literal",
				'  echo "literal" # stays too',
				"notes: >-",
				"  # folded hash stays literal",
				"anchored: &cmd |",
				"  # anchored payload stays literal",
				"tagged: !!str >",
				"  # tagged payload stays literal",
				"",
			].join("\n"),
		},
		"config.toml": {
			original: [
				"# SPDX-License-Identifier: MIT",
				"# explain the configuration",
				'url = "https://example.invalid/#kept"',
				"literal = 'hash # kept'",
				'triple = """',
				"# inside triple",
				'"""',
				"key = 1 # trailing",
				"",
			].join("\n"),
			expected: [
				"# SPDX-License-Identifier: MIT",
				'url = "https://example.invalid/#kept"',
				"literal = 'hash # kept'",
				'triple = """',
				"# inside triple",
				'"""',
				"key = 1",
				"",
			].join("\n"),
		},
		"settings.ini": {
			original: [
				"# SPDX-License-Identifier: MIT",
				"; explain with a semicolon",
				"# explain with a hash",
				"url=https://example.invalid/#kept",
				"key = value ; trailing semicolon explanation",
				"other = value#fragment",
				"",
			].join("\n"),
			expected: [
				"# SPDX-License-Identifier: MIT",
				"url=https://example.invalid/#kept",
				"key = value",
				"other = value#fragment",
				"",
			].join("\n"),
		},
	};
	rewriteAndCheck("hash-families", cases);
});

test("SQL and Lua keep quoted, dollar-quoted and long-bracket literals and preserve optimizer hints", () => {
	const cases = {
		"query.sql": {
			original: [
				"-- SPDX-License-Identifier: MIT",
				"-- remove leading explanation",
				"SELECT '-- kept in string' AS a, '/* kept */' AS b, 5 # 3 AS c; /* remove inline */",
				"SELECT $$-- kept dollar quote$$ AS d;",
				"/*+ INDEX(synthetic_idx) */ SELECT 1;",
				"SELECT 'it''s -- kept' AS e; -- trailing",
				"",
			].join("\n"),
			expected: [
				"-- SPDX-License-Identifier: MIT",
				"SELECT '-- kept in string' AS a, '/* kept */' AS b, 5 # 3 AS c;",
				"SELECT $$-- kept dollar quote$$ AS d;",
				"/*+ INDEX(synthetic_idx) */ SELECT 1;",
				"SELECT 'it''s -- kept' AS e;",
				"",
			].join("\n"),
		},
		"module.lua": {
			original: [
				"-- SPDX-License-Identifier: MIT",
				"-- explain the module",
				'local s = "-- kept in string"',
				"local long = [[-- kept in long string]]",
				"--[[ block",
				"   explanation ]]",
				"--[=[ long block ]=]",
				"local n = 1 -- trailing",
				"return s, long, n",
				"",
			].join("\n"),
			expected: [
				"-- SPDX-License-Identifier: MIT",
				'local s = "-- kept in string"',
				"local long = [[-- kept in long string]]",
				"local n = 1",
				"return s, long, n",
				"",
			].join("\n"),
		},
	};
	rewriteAndCheck("sql-lua", cases);
});

test("multi-line line-comment license notices and bang notices are preserved as a block", () => {
	const header = [
		"// MIT License",
		"//",
		"// Copyright (c) 2026 Synthetic Authors",
		"//",
		"// Permission is hereby granted, free of charge, to any person obtaining a copy",
		'// of this software and associated documentation files (the "Software"), to deal',
		"// in the Software without restriction, including without limitation the rights",
		"// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
		"// copies of the Software, and to permit persons to whom the Software is",
		"// furnished to do so, subject to the following conditions:",
		"//",
		"// The above copyright notice and this permission notice shall be included in all",
		"// copies or substantial portions of the Software.",
		"//",
		'// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
		"// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,",
		"// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE",
		"// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER",
		"// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,",
		"// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE",
		"// SOFTWARE.",
	];
	const notice = [...header, "", "// Explain the exported flag.", "export const kept = true;", ""].join("\n");
	const expectedNotice = [...header, "", "export const kept = true;", ""].join("\n");
	const bundle = ["/*! Synthetic bundle notice */", "const bundled = true;", ""].join("\n");
	const copyrightOnly = ["// Copyright (c) 2026 Synthetic Authors", "// explain trailing implementation", "export const small = true;", ""].join("\n");
	const expectedCopyrightOnly = ["// Copyright (c) 2026 Synthetic Authors", "export const small = true;", ""].join("\n");
	const copyrightFirst = [...header.slice(2), "", "// Explain the attributed export.", "export const attributed = true;", ""].join("\n");
	const expectedCopyrightFirst = [...header.slice(2), "", "export const attributed = true;", ""].join("\n");
	const root = rewriteAndCheck("license-block", {
		"notice.js": { original: notice, expected: expectedNotice },
		"bundle.js": { original: bundle, expected: bundle },
		"copyright.js": { original: copyrightOnly, expected: expectedCopyrightOnly },
		"attributed.js": { original: copyrightFirst, expected: expectedCopyrightFirst },
	});
	const preview = runCli(["--dry-run", "--verbose", "."], root);
	assert.equal(preview.status, 0, preview.stderr);
	assert.match(preview.stdout, /kept notice\.js:1 license: \/\/ MIT License/);
	assert.match(preview.stdout, /kept bundle\.js:1 license: \/\*! Synthetic bundle notice/);
});

test("directory walks keep vendor, cache and build trees untouched and honor additional exclusions", () => {
	const exclusions = [
		".git", ".hg", ".svn", ".cache", ".mypy_cache", ".next", ".nuxt", ".pytest_cache",
		".ruff_cache", ".tox", ".venv", "__pycache__", "backups", "build", "coverage", "deps",
		"dist", "external", "node_modules", "out", "target", "third-party", "third_party", "tmp",
		"var", "vendor", "venv",
	];
	const unchanged = {};
	for (const name of exclusions) {
		const relative = `${name}/nested/keep.js`;
		unchanged[relative] = `// must remain in ${name}\nconst kept = 1;\n`;
	}
	unchanged["generated/output.js"] = "// generated explanation remains\nconst generated = 1;\n";
	unchanged["fixtures/input.ts"] = "// fixture explanation remains\nconst fixture: number = 1;\n";
	unchanged["notes.txt"] = "# unsupported extension remains\n";
	unchanged["vendor/link-source.js"] = "// symlink target remains\nconst target = 1;\n";
	const binary = Buffer.from("// binary\u0000comment\nconst bytes = 1;\n", "utf8");
	const files = { ...unchanged, "src/keep.js": "// remove this explanation\nconst kept = 1;\n", "src/blob.js": binary };
	const root = makeTree("walk", files);
	symlinkSync("../vendor/link-source.js", join(root, "src/link.js"));
	const write = runCli(["--write", "--verbose", "--exclude", "generated,fixtures", "."], root);
	assert.equal(write.status, 0, write.stderr || write.stdout);
	assert.equal(readFileSync(join(root, "src/keep.js"), "utf8"), "const kept = 1;\n");
	for (const [relative, content] of Object.entries(unchanged)) {
		assert.equal(readFileSync(join(root, relative), "utf8"), content, relative);
	}
	assert.equal(Buffer.compare(readFileSync(join(root, "src/blob.js")), binary), 0);
	assert.equal(lstatSync(join(root, "src/link.js")).isSymbolicLink(), true);
	assert.match(write.stdout, /skipped vendor: default exclusion/);
	assert.match(write.stdout, /skipped src\/link\.js: symlink/);
	assert.match(write.stdout, /skipped notes\.txt: unsupported extension/);
	assert.match(write.stdout, /skipped src\/blob\.js: binary content/);
	assert.match(write.stdout, /skipped generated: exclude option/);
	assert.match(write.stdout, /skipped fixtures: exclude option/);
	const check = runCli(["--check", "--exclude", "generated,fixtures", "."], root);
	assert.equal(check.status, 0, check.stdout || check.stderr);
});

test("invalid syntax and invalid UTF-8 fail closed, preserve bytes and permissions, and leave no temporary files", () => {
	const brokenJavaScript = "// remove this explanatory line\nconst = ;\n";
	const brokenPython = "# remove this explanatory line\ndef broken(:\n    pass\n";
	const bypass = "// remove this explanatory line\nconst = ;\n";
	const invalidUtf8 = Buffer.from([0x2f, 0x2f, 0xff, 0xfe, 0x0a]);
	const root = makeTree("safety", {
		"broken.mjs": brokenJavaScript,
		"broken.py": brokenPython,
		"bypass.mjs": bypass,
		"permissions.js": "// remove this explanatory line\nconst mode = 0o640;\n",
		"invalid-utf8.js": invalidUtf8,
		"crlf.js": '// remove first\r\nconst platform = "windows"; // remove trailing\r\n',
		"bom.js": "\uFEFF// remove first\nconst encoded = true; // remove trailing\n",
	});
	const expectedNames = readdirSync(root).sort();
	const refused = runCli(["--write", "broken.mjs", "broken.py"], root);
	assert.equal(refused.status, 1, refused.stdout);
	assert.equal((refused.stderr.match(/syntax verification failed; original preserved/g) || []).length, 2, refused.stderr);
	assert.match(refused.stdout, /files changed 0.*failures 2/);
	assert.equal(readFileSync(join(root, "broken.mjs"), "utf8"), brokenJavaScript);
	assert.equal(readFileSync(join(root, "broken.py"), "utf8"), brokenPython);
	const bypassed = runCli(["--write", "--no-verify", "bypass.mjs"], root);
	assert.equal(bypassed.status, 0, bypassed.stderr);
	assert.equal(readFileSync(join(root, "bypass.mjs"), "utf8"), "const = ;\n");
	chmodSync(join(root, "permissions.js"), 0o640);
	const mixed = runCli(["--write", "permissions.js", "invalid-utf8.js", "crlf.js", "bom.js"], root);
	assert.equal(mixed.status, 1, mixed.stdout);
	assert.match(mixed.stderr, /invalid-utf8\.js:.*(?:encoded data|UTF-8)/i);
	assert.equal(Buffer.compare(readFileSync(join(root, "invalid-utf8.js")), invalidUtf8), 0);
	assert.equal(readFileSync(join(root, "permissions.js"), "utf8"), "const mode = 0o640;\n");
	assert.equal(statSync(join(root, "permissions.js")).mode & 0o777, 0o640);
	assert.equal(readFileSync(join(root, "crlf.js"), "utf8"), 'const platform = "windows";\r\n');
	assert.equal(readFileSync(join(root, "bom.js"), "utf8"), "\uFEFFconst encoded = true;\n");
	assert.deepEqual(readdirSync(root).sort(), expectedNames);
});

test("help and usage errors expose the contract and missing paths fail without side effects", () => {
	const help = runCli(["--help"]);
	assert.equal(help.status, 0, help.stderr);
	for (const term of ["--dry-run", "--write", "--check", "--no-verify", "--exclude", "--verbose", "--help"]) {
		assert.ok(help.stdout.includes(term), `help is missing ${term}`);
	}
	const missingArgs = runCli([]);
	assert.equal(missingArgs.status, 2, missingArgs.stdout);
	assert.match(missingArgs.stderr, /Usage|requires|path/i);
	const unknown = runCli(["--unknown", "file.js"]);
	assert.equal(unknown.status, 2);
	assert.match(unknown.stderr, /unknown option/);
	const conflict = runCli(["--write", "--check", "file.js"]);
	assert.equal(conflict.status, 2);
	assert.match(conflict.stderr, /mutually exclusive/);
	const missingExclude = runCli(["--exclude"]);
	assert.equal(missingExclude.status, 2);
	assert.match(missingExclude.stderr, /--exclude requires/);
	const absent = runCli(["does-not-exist.js"]);
	assert.equal(absent.status, 1);
	assert.match(absent.stderr, /does-not-exist\.js:.*ENOENT/);
});
