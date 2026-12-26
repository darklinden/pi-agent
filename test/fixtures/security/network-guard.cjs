"use strict";

const fs = require("node:fs");
const dgram = require("node:dgram");
const dns = require("node:dns");
const dnsPromises = require("node:dns/promises");
const http = require("node:http");
const http2 = require("node:http2");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");

const GUARD = Symbol.for("pi-agent.security.network-guard");

function originOf(value) {
	try {
		return new URL(String(value)).origin;
	} catch {
		return "unparsed";
	}
}

function destinationOfConnect(args) {
	let first = args[0];
	if (Array.isArray(first)) first = first[0];
	if (first !== null && typeof first === "object") {
		if (typeof first.path === "string") return "local-ipc";
		return `${first.host ?? first.hostname ?? "localhost"}:${first.port ?? "unknown"}`;
	}
	if (typeof first === "number") return `localhost:${first}`;
	if (typeof first === "string") {
		if (/^\d+$/.test(first)) return `localhost:${first}`;
		return `${first}:${typeof args[1] === "number" ? args[1] : "unknown"}`;
	}
	return "unparsed";
}

function installNetworkGuard(options = {}) {
	const existing = globalThis[GUARD];
	if (existing) return existing;
	const logPath = options.logPath ?? process.env.PIA_SECURITY_NETWORK_TRAP_LOG;
	const calls = [];
	const block = (kind, destination) => {
		const entry = { pid: process.pid, kind, destination };
		calls.push(entry);
		if (logPath) fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
		const error = new Error(`synthetic network blocked: ${kind} ${destination}`);
		error.code = "PIA_SECURITY_FAKE_NETWORK";
		throw error;
	};
	const original = {
		fetch: globalThis.fetch,
		WebSocket: globalThis.WebSocket,
		EventSource: globalThis.EventSource,
		netConnect: net.connect,
		createConnection: net.createConnection,
		socketConnect: net.Socket.prototype.connect,
		tlsConnect: tls.connect,
		dgramSend: dgram.Socket.prototype.send,
		dgramConnect: dgram.Socket.prototype.connect,
		httpRequest: http.request,
		httpGet: http.get,
		httpsRequest: https.request,
		httpsGet: https.get,
		http2Connect: http2.connect,
		dnsLookup: dns.lookup,
		dnsLookupService: dns.lookupService,
		dnsResolve: dns.resolve,
		dnsResolve4: dns.resolve4,
		dnsResolve6: dns.resolve6,
		dnsResolveTxt: dns.resolveTxt,
		dnsResolveSrv: dns.resolveSrv,
		dnsPromisesLookup: dnsPromises.lookup,
		dnsPromisesResolve: dnsPromises.resolve,
	};
	const rejectFetch = async (input) => block("fetch", originOf(input?.url ?? input));
	const rejectWebSocket = class {
		constructor(url) {
			block("websocket", originOf(url));
		}
	};
	const rejectHttp = (input) => {
		const url = typeof input === "string" || input instanceof URL ? input : input?.href ?? `http://${input?.hostname ?? input?.host ?? "unparsed"}:${input?.port ?? "unknown"}`;
		block("http", originOf(url));
	};
	const rejectHttps = (input) => {
		const url = typeof input === "string" || input instanceof URL ? input : input?.href ?? `https://${input?.hostname ?? input?.host ?? "unparsed"}:${input?.port ?? "unknown"}`;
		block("https", originOf(url));
	};
	globalThis.fetch = rejectFetch;
	globalThis.WebSocket = rejectWebSocket;
	globalThis.EventSource = rejectWebSocket;
	net.Socket.prototype.connect = function deniedSocketConnect(...args) {
		block("tcp", destinationOfConnect(args));
	};
	net.connect = (...args) => block("tcp", destinationOfConnect(args));
	net.createConnection = (...args) => block("tcp", destinationOfConnect(args));
	tls.connect = (...args) => block("tls", destinationOfConnect(args));
	dgram.Socket.prototype.send = (...args) => block("udp", typeof args[4] === "function" || typeof args[1] === "number" ? "datagram" : "datagram");
	dgram.Socket.prototype.connect = function deniedDgramConnect(...args) {
		block("udp", `port:${args[1] ?? "unknown"}`);
	};
	http.request = rejectHttp;
	http.get = rejectHttp;
	https.request = rejectHttps;
	https.get = rejectHttps;
	http2.connect = (authority) => block("http2", originOf(authority));
	dns.lookup = (hostname, options, callback) => {
		const reply = typeof options === "function" ? options : callback;
		block("dns", String(hostname));
		reply?.(new Error("synthetic network blocked: dns"));
	};
	dns.lookupService = (address, port, callback) => {
		block("dns", String(address));
		callback?.(new Error("synthetic network blocked: dns"));
	};
	for (const name of ["dnsResolve", "dnsResolve4", "dnsResolve6", "dnsResolveTxt", "dnsResolveSrv"]) {
		dns[name.replace("dns", "").replace(/^./, (letter) => letter.toLowerCase())] = () => block("dns", "resolve");
	}
	dnsPromises.lookup = async (hostname) => block("dns", String(hostname));
	dnsPromises.resolve = async () => block("dns", "resolve");
	const guard = {
		calls,
		logPath: logPath ?? null,
		restore() {
			globalThis.fetch = original.fetch;
			globalThis.WebSocket = original.WebSocket;
			globalThis.EventSource = original.EventSource;
			net.connect = original.netConnect;
			net.createConnection = original.createConnection;
			net.Socket.prototype.connect = original.socketConnect;
			tls.connect = original.tlsConnect;
			dgram.Socket.prototype.send = original.dgramSend;
			dgram.Socket.prototype.connect = original.dgramConnect;
			http.request = original.httpRequest;
			http.get = original.httpGet;
			https.request = original.httpsRequest;
			https.get = original.httpsGet;
			http2.connect = original.http2Connect;
			dns.lookup = original.dnsLookup;
			dns.lookupService = original.dnsLookupService;
			dns.resolve = original.dnsResolve;
			dns.resolve4 = original.dnsResolve4;
			dns.resolve6 = original.dnsResolve6;
			dns.resolveTxt = original.dnsResolveTxt;
			dns.resolveSrv = original.dnsResolveSrv;
			dnsPromises.lookup = original.dnsPromisesLookup;
			dnsPromises.resolve = original.dnsPromisesResolve;
			delete globalThis[GUARD];
		},
	};
	globalThis[GUARD] = guard;
	return guard;
}

if (process.env.PIA_SECURITY_NETWORK_TRAP_LOG) installNetworkGuard();

module.exports = { installNetworkGuard };
