import assert from "node:assert/strict";
import test from "node:test";
import { buildCurlCommand, buildHttpRequest } from "../assets/redteam/report-replay.mjs";

test("synthesized replay commands shell-quote hostile evidence and reject request-smuggling controls", () => {
	const hostile = "synthetic'; touch /tmp/must-not-run; echo '";
	const command = buildCurlCommand({ url: "http://127.0.0.1:8080/a?x='quoted'", cookie: hostile, data: hostile, method: "POST" });
	assert.match(command, /-H 'Cookie: synthetic'\\''; touch \/tmp\/must-not-run; echo '\\'''/);
	assert.match(command, /--data-raw 'synthetic'\\''; touch \/tmp\/must-not-run; echo '\\'''/);
	assert.match(buildCurlCommand({ url: "http://127.0.0.1/a", data: "@/etc/hosts" }), /--data-raw '@\/etc\/hosts'/);
	assert.match(buildCurlCommand({ url: "http://127.0.0.1/a", cookie: "@/etc/hosts" }), /-H 'Cookie: @\/etc\/hosts'/);
	assert.equal(buildCurlCommand({ url: "http://127.0.0.1/a", cookie: "a\r\nX: y" }), null);
	assert.equal(buildCurlCommand({ url: "http://127.0.0.1/a", data: "a\nb" }), null);
	assert.equal(buildHttpRequest({ url: "http://127.0.0.1/a", cookie: "a\r\nX: y" }), null);
	assert.equal(buildHttpRequest({ url: "http://127.0.0.1/a", headers: ["X-Test: ok\r\nInjected: yes"] }), null);
	assert.equal(buildHttpRequest({ url: "http://127.0.0.1/a", path: "/a HTTP/1.1\r\nX: y" }), null);
	assert.equal(buildHttpRequest({ url: "http://127.0.0.1/a", method: "GET\r\nX: y" }), null);
	assert.equal(buildHttpRequest({ url: "http://127.0.0.1/a", data: "hello\nworld" }), null);
	const safe = buildHttpRequest({ url: "http://127.0.0.1/a", path: "/a?x=1", cookie: "session=synthetic" });
	assert.match(safe, /^GET \/a\?x=1 HTTP\/1\.1\r\n/);
	assert.match(safe, /\r\nCookie: session=synthetic/);
});
