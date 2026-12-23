/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { AxiosError, AxiosResponse } from 'axios';
import { once } from 'events';
import { AddressInfo } from 'net';
import * as positron from 'positron';
import { WebSocketServer } from 'ws';
import { PromiseHandles } from '../async';
import { Receiver } from '../Channel';
import { CommImpl } from '../Comm';
import { CommBackendMessage } from '../positron-supervisor';
import { JupyterCommand } from '../jupyter/JupyterCommand';
import { JupyterRequest } from '../jupyter/JupyterRequest';
import { createSession, markConnected, markExited } from './kallichoreSessionFixture';

/**
 * A kernel exit must reject sends waiting for a connection. Otherwise
 * `startPositronLsp()` can block an R session's services queue and prevent
 * LSP activation for later R sessions.
 *
 * See https://github.com/posit-dev/positron/issues/15781.
 */
suite('Sends after kernel exit', () => {

	/** Fails fast instead of letting a hung send run into the mocha timeout. */
	async function settled<T>(promise: Promise<T>): Promise<T> {
		let timer: NodeJS.Timeout | undefined;
		const timedOut = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error('Send did not settle')), 1000);
		});
		try {
			return await Promise.race([promise, timedOut]);
		} finally {
			clearTimeout(timer);
		}
	}

	function newCommand(): JupyterCommand<unknown> {
		// Never reaches a socket; only the connection gating matters.
		return { sendCommand: async () => { } } as unknown as JupyterCommand<unknown>;
	}

	test('rejects the LSP start on an exited kernel', async () => {
		const session = createSession();
		markConnected(session);
		markExited(session);
		try {
			await assert.rejects(
				settled(session.startPositronLsp('positron-lsp-r-test', '127.0.0.1')),
				/the kernel has exited/);
		} finally {
			session.dispose();
		}
	});

	test('rejects the LSP start on a suspended kernel', async () => {
		const session = createSession();
		markConnected(session);
		session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Suspended, reason: 'test' } });
		try {
			await assert.rejects(
				settled(session.startPositronLsp('positron-lsp-r-test', '127.0.0.1')),
				/the session is suspended/);
		} finally {
			session.dispose();
		}
	});

	test('accepts sends again once a suspended session resumes on the same websocket', async () => {
		const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;

		const session = createSession({ basePath: `http://127.0.0.1:${port}` });
		try {
			await settled(session.connect());
			session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Suspended, reason: 'test' } });
			session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Starting, reason: 'test' } });
			await settled(session.sendCommand(newCommand()));
		} finally {
			session.dispose();
			server.close();
		}
	});

	test('resumes on a new websocket after disconnecting while suspended', async () => {
		const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;
		let connections = 0;
		server.on('connection', () => connections++);

		const session = createSession({
			basePath: `http://127.0.0.1:${port}`,
			getSession: async () => ({ data: {} }),
			resumeSession: async () => ({ data: { kernel_info: { language_info: {} } } }),
		});
		try {
			await settled(session.connect());
			session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Suspended, reason: 'test' } });
			const disconnected = new Promise<void>(resolve => session.onDidDisconnect(resolve));
			session.disconnect();
			await settled(disconnected);

			await settled(session.resumeKernel({ argv: ['kernel'], display_name: 'R', language: 'R', kernel_protocol_version: '5.5' }));
			await settled(session.sendCommand(newCommand()));
			assert.strictEqual(connections, 2);
		} finally {
			session.dispose();
			server.close();
		}
	});

	test('reports why a resume failed and puts the stored metadata back', async () => {
		const client_metadata = { sessionName: 'stored' };
		const updates: unknown[] = [];
		const session = createSession({
			getSession: async () => ({ data: { client_metadata } }),
			resumeSession: async () => {
				throw new AxiosError('Request failed with status code 400', undefined, undefined, undefined,
					{ status: 400, data: { code: 'failed', message: 'The kernel exited' } } as AxiosResponse);
			},
			updateClientMetadata: async (_sessionId: string, update: unknown) => { updates.push(update); },
		});
		session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Suspended, reason: 'test' } });
		try {
			await assert.rejects(
				settled(session.resumeKernel({ argv: ['kernel'], display_name: 'R', language: 'R', kernel_protocol_version: '5.5' })),
				{ message: 'The kernel exited' });
			assert.deepStrictEqual({ updates, state: session.runtimeState },
				{ updates: [{ client_metadata }], state: positron.RuntimeState.Suspended });
		} finally {
			session.dispose();
		}
	});

	test('rejects a send that was waiting for the connection when the kernel exited', async () => {
		const session = createSession();
		markConnected(session);
		try {

			session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Offline, reason: 'test' } });
			const sent = session.sendCommand(newCommand());

			markExited(session);

			await assert.rejects(settled(sent), /the kernel has exited/);
		} finally {
			session.dispose();
		}
	});

	test('rejects a waiting send when the barrier closed again before the kernel exited', async () => {
		const session = createSession();
		markConnected(session);
		try {
			const offline = { kind: 'kernel', status: { status: positron.RuntimeState.Offline, reason: 'test' } };
			session.handleMessage(offline);
			const sent = session.sendCommand(newCommand());

			// Replacing the closed barrier here would leave `sent` pending after exit.
			session.handleMessage(offline);
			markExited(session);

			await assert.rejects(settled(sent), /the kernel has exited/);
		} finally {
			session.dispose();
		}
	});

	// `removeClient()` and `closeAndNotify()` discard the send's promise, so the
	// exit's cancellation must not surface as an unhandled rejection.
	test('handles a comm close queued before the kernel exited', async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);

		const session = createSession();
		markConnected(session);
		try {
			session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Offline, reason: 'test' } });
			session.removeClient('client-1');
			new CommImpl('comm-1', session, undefined as unknown as Receiver<CommBackendMessage>).closeAndNotify();

			markExited(session);

			// `unhandledRejection` fires once the microtask queue drains.
			await new Promise(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(unhandled, []);
		} finally {
			process.off('unhandledRejection', onUnhandled);
			session.dispose();
		}
	});

	test('rejects sends once the session is transferred to another client', async () => {
		const session = createSession();
		markConnected(session);
		session.handleMessage({ kind: 'kernel', clientDisconnected: 'another client connected' });
		try {
			await assert.rejects(settled(session.sendCommand(newCommand())), /transferred to another client/);
		} finally {
			session.dispose();
		}
	});

	test('waits for the new connection when an exited kernel is restarted', async () => {
		const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;

		const restarted = new PromiseHandles<object>();
		const session = createSession({
			basePath: `http://127.0.0.1:${port}`,
			restartSession: () => restarted.promise,
		});
		markConnected(session);
		markExited(session);
		try {
			const restart = session.restart();

			// Restart must replace the cancelled barrier before the new kernel
			// connects, so this send waits instead of inheriting the old exit.
			const sent = session.sendCommand(newCommand()).then(() => 'sent', () => 'rejected');
			const waiting = new Promise<string>(resolve => setTimeout(() => resolve('waiting'), 100));
			assert.strictEqual(await Promise.race([sent, waiting]), 'waiting');

			restarted.resolve({});
			await settled(restart);
			assert.strictEqual(await settled(sent), 'sent');
		} finally {
			session.dispose();
			server.close();
		}
	});

	// `doRestartRuntime()` force-quits a kernel whose exit handlers, such as R's
	// `.Last`, outlast the shutdown grace period. The replacement's `starting`
	// status can arrive before the old kernel's exit event.
	test('keeps the replacement connection when a restarting kernel is forced to quit', async () => {
		const session = createSession({
			restartSession: () => new Promise(() => { }),
			killSession: async () => ({}),
		});
		markConnected(session);
		try {
			let exitReason: positron.RuntimeExitReason | undefined;
			session.onDidEndSession(exit => exitReason = exit.reason);

			void session.restart();
			await session.forceQuit();
			session.handleMessage({ kind: 'kernel', status: { status: 'exited', reason: 'child process exited' } });
			session.handleMessage({ kind: 'kernel', status: { status: 'starting', reason: 'start API called' } });
			session.handleMessage({ kind: 'kernel', exited: 137 });

			// Classifying the old kernel's exit as terminal cancels the connection
			// barrier and rejects commands sent to the replacement.
			await settled(session.sendCommand(newCommand()));
			assert.strictEqual(exitReason, positron.RuntimeExitReason.Restart);
		} finally {
			session.dispose();
		}
	});

	test('deletes a suspended session that is forced to quit', async () => {
		const calls: string[] = [];
		const session = createSession({
			deleteSession: async () => { calls.push('delete'); },
			killSession: async () => { calls.push('kill'); },
		});
		session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Suspended, reason: 'test' } });
		try {
			let exitReason: positron.RuntimeExitReason | undefined;
			session.onDidEndSession(exit => exitReason = exit.reason);

			await session.forceQuit();

			assert.deepStrictEqual({ calls, exitReason, state: session.runtimeState },
				{ calls: ['delete'], exitReason: positron.RuntimeExitReason.ForcedQuit, state: positron.RuntimeState.Exited });
		} finally {
			session.dispose();
		}
	});

	test('accepts sends again once an exited session reconnects', async () => {
		// `start()` revives an exited session through `connect()`, without
		// calling `restart()`.
		const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;

		const session = createSession({ basePath: `http://127.0.0.1:${port}` });
		markConnected(session);
		markExited(session);
		try {
			await settled(session.connect());
			await settled(session.sendCommand(newCommand()));
		} finally {
			session.dispose();
			server.close();
		}
	});

	test('rejects a request whose reply was pending when the kernel exited', async () => {
		const session = createSession();
		markConnected(session);
		try {
			const reply = new PromiseHandles<unknown>();
			const request = {
				msgId: 'request-1',
				sendRpc: () => reply.promise,
				reject: (reason: unknown) => reply.reject(reason),
			} as unknown as JupyterRequest<unknown, unknown>;
			const replied = session.sendRequest(request);

			// Let `sendRequest()` register the request before triggering the exit.
			await new Promise(resolve => setImmediate(resolve));
			markExited(session);

			await assert.rejects(settled(replied), /Kernel exited/);
		} finally {
			session.dispose();
		}
	});

	// `deleteSession()` disposes a session whose runtime won't quit, so no exit
	// event may ever arrive to release its consumers.
	test('rejects an LSP start awaiting its port when the session is disposed', async () => {
		const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;

		const session = createSession({ basePath: `http://127.0.0.1:${port}` });
		try {
			await settled(session.connect());
			const starting = session.startPositronLsp('positron-lsp-r-test', '127.0.0.1');

			// Wait until `startPositronLsp()` awaits the kernel's reply, not the
			// connection, so disposal exercises pending-comm cleanup.
			await new Promise(resolve => setImmediate(resolve));
			session.dispose();

			await assert.rejects(settled(starting), /Session disposed/);
		} finally {
			session.dispose();
			server.close();
		}
	});

	test('rejects a send waiting for the connection when the session is disposed', async () => {
		const session = createSession();
		markConnected(session);
		session.handleMessage({ kind: 'kernel', status: { status: positron.RuntimeState.Offline, reason: 'test' } });
		const sent = session.sendCommand(newCommand());

		session.dispose();

		await assert.rejects(settled(sent), /the session was disposed/);
	});
});
