/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationError } from '../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AcpClient } from '../../../node/acp/acpClient.js';
import { ACP_PROTOCOL_VERSION } from '../../../node/acp/acpProtocol.js';
import { JsonRpcError, JsonRpcErrorCode, JsonRpcResponseError } from '../../../node/shared/stdioJsonRpc.js';
import { FakeAcpAgentProcess } from './acpTestUtils.js';

suite('AcpClient', () => {

	let agent: FakeAcpAgentProcess;
	let client: AcpClient;
	const params = { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} };

	setup(() => {
		agent = new FakeAcpAgentProcess();
		client = new AcpClient(agent.transport);
		// Requests stay pending until a test settles them.
		agent.handlers.set('initialize', () => new Promise(() => { }));
	});

	// Registered before the leak check so the client is disposed when the check runs.
	teardown(() => {
		client.dispose();
		agent.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('rejects all outstanding writes on an asynchronous stdin error and tolerates disposal', async () => {
		const first = assert.rejects(client.request('initialize', params), JsonRpcError);
		const second = assert.rejects(client.request('initialize', params), JsonRpcError);
		await Promise.resolve();
		agent.transport.stdin.emit('error', Object.assign(new Error('pipe closed'), { code: 'EPIPE' }));
		await Promise.all([first, second]);
		await assert.rejects(client.request('initialize', params), JsonRpcError);
		client.dispose();
		agent.transport.stdin.emit('error', new Error('late stream error'));
		agent.exit(1);
	});

	test('rejects pending and future requests when stdin closes before the child exits', async () => {
		const exits: (number | null)[] = [];
		const listener = client.onExit(e => exits.push(e.code));
		const pending = assert.rejects(client.request('initialize', params), JsonRpcError);
		agent.transport.stdin.destroy();
		await pending;
		await assert.rejects(client.request('initialize', params), JsonRpcError);
		assert.deepStrictEqual(exits, []);
		agent.exit(1);
		assert.deepStrictEqual(exits, [1]);
		listener.dispose();
	});

	test('speaks JSON-RPC 2.0: typed results, error envelopes, notifications without an id', async () => {
		const wire: unknown[] = [];
		agent.transport.stdin.on('data', (chunk: string) => wire.push(...chunk.split('\n').filter(Boolean).map(line => JSON.parse(line))));
		agent.handlers.set('session/new', () => { throw Object.assign(new Error('Authentication required'), { code: -32000 }); });
		agent.handlers.set('initialize', () => ({ protocolVersion: 1, agentCapabilities: {} }));
		const result = await client.request('initialize', { ...params, clientCapabilities: { fs: { readTextFile: true } } });
		const rejected = await client.request('session/new', { cwd: '/w', mcpServers: [] }).catch((err: unknown) => err);
		client.notify('session/cancel', { sessionId: 's' });
		await agent.nextMessage('session/cancel');
		assert.deepStrictEqual({
			wire,
			result: result.protocolVersion,
			rejected: rejected instanceof JsonRpcResponseError && rejected.code,
		}, {
			wire: [
				{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true } } } },
				{ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/w', mcpServers: [] } },
				{ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's' } },
			],
			result: 1,
			rejected: -32000,
		});
	});

	test('reassembles messages split across chunks and skips non-JSON lines', async () => {
		const updates: unknown[] = [];
		const listener = client.onNotification('session/update', update => updates.push(update));
		const line = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'plan', entries: [] } } });
		agent.writeRaw('debug output from agent\n');
		agent.writeRaw('null\n42\n"text"\n[1]\n');
		agent.writeRaw(line.slice(0, 10));
		agent.writeRaw(line.slice(10) + '\n');
		agent.handlers.set('session/list', () => ({ sessions: [] }));
		await client.request('session/list', {});
		assert.deepStrictEqual(updates, [{ sessionId: 's', update: { sessionUpdate: 'plan', entries: [] } }]);
		listener.dispose();
	});

	test('answers agent requests with the handler result, MethodNotFound, or InternalError', async () => {
		const permission = { sessionId: 's', toolCall: { toolCallId: 'c' }, options: [] };
		const cancelled = { outcome: { outcome: 'cancelled' } } as const;
		const answer = client.onRequest('session/request_permission', () => ({ result: cancelled }));
		const first = await agent.request('session/request_permission', permission);
		answer.dispose();
		const failing = client.onRequest('session/request_permission', () => { throw new Error('outside workspace'); });
		assert.deepStrictEqual([
			first,
			await agent.request('terminal/create', {}),
			await agent.request('session/request_permission', permission),
		], [
			cancelled,
			{ error: { code: JsonRpcErrorCode.MethodNotFound, message: 'Method not found: terminal/create' } },
			{ error: { code: JsonRpcErrorCode.InternalError, message: 'outside workspace' } },
		]);
		failing.dispose();
	});

	test('rejects pending requests when the agent exits or the client is disposed', async () => {
		agent.handlers.set('session/prompt', () => new Promise(() => { }));
		const prompt = client.request('session/prompt', { sessionId: 's', prompt: [{ type: 'text', text: 'hi' }] });
		await agent.nextMessage('session/prompt');
		agent.exit(1);
		await assert.rejects(prompt, (err: unknown) => err instanceof JsonRpcError && !(err instanceof JsonRpcResponseError));
		await assert.rejects(client.request('session/list', {}), JsonRpcError);

		const second = new FakeAcpAgentProcess();
		const other = new AcpClient(second.transport);
		second.handlers.set('session/list', () => new Promise(() => { }));
		const pending = other.request('session/list', {});
		await second.nextMessage('session/list');
		other.dispose();
		await assert.rejects(pending, CancellationError);
		second.dispose();
	});
});
