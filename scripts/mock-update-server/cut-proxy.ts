/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A local HTTP proxy that can cut connections to one host on demand, so a test can make an
 * update download fail partway through without touching the rest of the network. Used by the
 * overwrite-failure test scripts in this folder; see README.md.
 *
 * It tunnels HTTPS (`CONNECT`) and forwards plain HTTP for any host. Requests to the proxy
 * itself (a path rather than an absolute URL) control it:
 *
 *   GET /cut       Close every open tunnel to the host, mid-transfer, and refuse new ones (502).
 *   GET /restore   Let connections to the host through again.
 *   GET /status    JSON: whether the host is cut, and the open tunnels with bytes received.
 *   GET /exit      Stop the proxy (Git Bash cannot reliably signal a native Node process).
 *
 * Usage:
 *   node --experimental-strip-types scripts/mock-update-server/cut-proxy.ts [--port 8903] [--host cdn.posit.co]
 *
 * It is not part of the shipped product.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

// `scripts/package.json` declares commonjs, so require rather than import, as server.ts does.
const http = require('node:http') as typeof import('node:http');
const net = require('node:net') as typeof import('node:net');

interface ITunnel {
	readonly host: string;
	readonly port: number;
	readonly client: Socket;
	readonly upstream: Socket;
	readonly opened: number;
	bytes: number;
}

function parseArgs(argv: string[]): { port: number; host: string } {
	const args = { port: 8903, host: 'cdn.posit.co' };
	for (let i = 0; i < argv.length; i++) {
		const value = argv[i + 1];
		switch (argv[i]) {
			case '--port': args.port = Number(value); i++; break;
			case '--host': args.host = value; i++; break;
			case '--help':
				console.log('Usage: node --experimental-strip-types scripts/mock-update-server/cut-proxy.ts [--port 8903] [--host cdn.posit.co]');
				process.exit(0);
		}
	}
	return args;
}

const { port, host: targetHost } = parseArgs(process.argv.slice(2));
const tunnels = new Set<ITunnel>();
let cut = false;

function log(message: string): void {
	console.log(`${new Date().toISOString()} ${message}`);
}

function isTarget(host: string): boolean {
	const h = host.toLowerCase();
	return h === targetHost || h.endsWith(`.${targetHost}`);
}

/** Splits a `CONNECT` authority (`host:port` or `[v6]:port`). */
function parseAuthority(authority: string): { host: string; port: number } {
	const match = /^\[?(?<host>[^\]]+?)\]?:(?<port>\d+)$/.exec(authority);
	return match?.groups ? { host: match.groups.host, port: Number(match.groups.port) } : { host: authority, port: 443 };
}

function cutTunnels(): number {
	let closed = 0;
	for (const tunnel of tunnels) {
		if (isTarget(tunnel.host)) {
			log(`cut tunnel to ${tunnel.host}:${tunnel.port} after ${tunnel.bytes} bytes`);
			tunnel.client.destroy();
			tunnel.upstream.destroy();
			tunnels.delete(tunnel);
			closed++;
		}
	}
	return closed;
}

function control(req: IncomingMessage, res: ServerResponse): void {
	const path = (req.url ?? '/').split('?')[0];
	const reply = (status: number, body: unknown) => {
		res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
		res.end(JSON.stringify(body) + '\n');
	};

	switch (path) {
		case '/cut': {
			cut = true;
			const closed = cutTunnels();
			log(`cut: ${targetHost} is now refused (${closed} open tunnels closed)`);
			reply(200, { cut, closed });
			return;
		}
		case '/restore':
			cut = false;
			log(`restore: ${targetHost} is allowed again`);
			reply(200, { cut });
			return;
		case '/status':
			reply(200, {
				host: targetHost,
				cut,
				tunnels: [...tunnels].map(t => ({ host: t.host, port: t.port, bytes: t.bytes, ageMs: Date.now() - t.opened })),
			});
			return;
		case '/exit':
			log('exit');
			res.on('finish', () => process.exit(0));
			reply(200, { exiting: true });
			return;
		default:
			reply(404, { error: `unknown control path ${path}; use /cut, /restore, /status or /exit` });
	}
}

/** Forwards a plain-HTTP proxy request (absolute URL in the request line). */
function forward(req: IncomingMessage, res: ServerResponse): void {
	let url: URL;
	try {
		url = new URL(req.url ?? '');
	} catch {
		res.writeHead(400).end();
		return;
	}

	if (cut && isTarget(url.hostname)) {
		log(`refused HTTP ${req.method} ${url.href}`);
		res.writeHead(502).end();
		return;
	}

	const upstream = http.request(url, { method: req.method, headers: req.headers }, upstreamRes => {
		res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
		upstreamRes.pipe(res);
	});
	upstream.on('error', () => res.destroy());
	req.pipe(upstream);
}

const server = http.createServer((req, res) => {
	if ((req.url ?? '').startsWith('/')) {
		control(req, res);
	} else {
		forward(req, res);
	}
});

server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
	const { host, port: upstreamPort } = parseAuthority(req.url ?? '');

	if (cut && isTarget(host)) {
		log(`refused CONNECT ${host}:${upstreamPort}`);
		client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
		return;
	}

	const upstream = net.connect(upstreamPort, host);
	const tunnel: ITunnel = { host, port: upstreamPort, client, upstream, opened: Date.now(), bytes: 0 };

	upstream.once('connect', () => {
		client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
		if (head.length) {
			upstream.write(head);
		}
		upstream.pipe(client);
		client.pipe(upstream);
		tunnels.add(tunnel);
		if (isTarget(host)) {
			log(`tunnel to ${host}:${upstreamPort} opened`);
		}
	});
	upstream.on('data', (chunk: Buffer) => { tunnel.bytes += chunk.length; });

	const close = () => {
		if (tunnels.delete(tunnel) && isTarget(host)) {
			log(`tunnel to ${host}:${upstreamPort} closed after ${tunnel.bytes} bytes`);
		}
		client.destroy();
		upstream.destroy();
	};
	upstream.on('error', close);
	upstream.on('close', close);
	client.on('error', close);
	client.on('close', close);
});

server.listen(port, '127.0.0.1', () => {
	log(`cut-proxy listening on 127.0.0.1:${port}, cutting ${targetHost} on /cut`);
});
