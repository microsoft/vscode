/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import assert from 'assert';
import { mkdtemp, rm } from 'fs/promises';
import type { Server } from 'http';
import { tmpdir } from 'os';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { CopilotCompletionSessions } from '../../../node/copilot/copilotCompletionSessions.js';
import { getAncillaryStub } from '../e2e/harness/capiStubs.js';
import { createIsolatedProviderEnvironment } from '../providerTestEnvironment.js';
import { addRecordingCustomizations } from './copilotHomeCustomizationsTestUtils.js';

/** What the loopback Copilot API saw of a model request. */
interface IModelRequest {
	readonly model: unknown;
	readonly initiator: string | string[] | undefined;
	readonly interactionType: string | string[] | undefined;
	readonly system: unknown;
	readonly prompt: unknown;
}

const GITHUB_TOKEN = 'test-only-no-real-credential';

/**
 * Checks that the bundled runtime runs the host's Copilot utility requests: in a
 * short-lived session on the account's first utility model, which the Copilot
 * API hides from the model picker, as background work with the replaced system
 * prompt, without the MCP servers and hooks the Copilot home configures, and
 * deletes the session afterwards.
 */
suite('Agent Host Provider Integration - Copilot utility model completions', function () {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	this.timeout(60_000);

	let client: CopilotClient;
	let server: Server;
	let home: string;
	let modelRequests: IModelRequest[];
	let unexpectedRequests: string[];

	setup(async () => {
		home = await mkdtemp(join(tmpdir(), 'copilot-utility-model-'));
		modelRequests = [];
		unexpectedRequests = [];
		let baseUrl = '';
		const { createServer } = await import('http');
		server = createServer(async (request, response) => {
			const path = new URL(request.url ?? '/', 'http://localhost').pathname;
			let body = '';
			for await (const chunk of request) {
				body += chunk;
			}
			if (path === '/chat/completions' && request.method === 'POST') {
				const completion: { model?: unknown; messages?: { role: string; content: unknown }[] } = JSON.parse(body);
				const text = (content: unknown) => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part?.text ?? '').join('') : content;
				modelRequests.push({
					model: completion.model,
					initiator: request.headers['x-initiator'],
					interactionType: request.headers['x-interaction-type'],
					system: text(completion.messages?.find(message => message.role === 'system' || message.role === 'developer')?.content),
					prompt: text(completion.messages?.filter(message => message.role === 'user').at(-1)?.content),
				});
				response.writeHead(200, { 'content-type': 'text/event-stream' });
				const chunk = (delta: object, finishReason: string | null) => `data: ${JSON.stringify({ id: 'utility-completion', object: 'chat.completion.chunk', model: completion.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
				response.end(chunk({ role: 'assistant', content: 'Fix the flaky test' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
				return;
			}
			if (path === '/copilot_internal/managed_settings' || path === '/user') {
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(JSON.stringify(path === '/user' ? { login: 'replay-user', id: 1 } : {}));
				return;
			}
			const stub = getAncillaryStub(request.method ?? 'GET', path, body);
			if (!stub) {
				unexpectedRequests.push(`${request.method} ${path}`);
				response.writeHead(500, { 'x-should-retry': 'false' });
				response.end(`Unexpected test endpoint: ${request.method} ${path}`);
				return;
			}
			let content = stub.body.replaceAll('${capi}', baseUrl);
			if (path === '/models' || path === '/meta') {
				// The Copilot API hides utility models from the model picker.
				const document = JSON.parse(content);
				const catalog: { data: { id: string; model_picker_enabled?: boolean }[] } = path === '/meta' ? document.models : document;
				for (const model of catalog.data) {
					if (model.id === 'gpt-4o-mini') {
						model.model_picker_enabled = false;
					}
				}
				content = JSON.stringify(document);
			}
			response.writeHead(stub.status, stub.headers);
			response.end(content);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		assert.ok(address && typeof address !== 'string');
		baseUrl = `http://127.0.0.1:${address.port}`;
		client = new CopilotClient({
			mode: 'coding-agent',
			runtime: RuntimeConnection.forSpawnedStdio({
				workingDirectory: home,
				baseDirectory: join(home, 'copilot'),
				env: createIsolatedProviderEnvironment(home, {
					PATH: process.env.PATH,
					SystemRoot: process.env.SystemRoot,
					COPILOT_API_URL: baseUrl,
					COPILOT_DEBUG_GITHUB_API_URL: baseUrl,
					COPILOT_MANAGED_SETTINGS_CACHE: '0',
					COPILOT_TELEMETRY_ENABLED: 'false',
				}),
			}),
			github: { useLoggedInUser: false },
		});
		await client.start();
	});

	teardown(async () => {
		try {
			// Unlike forceStop, stop waits for the runtime process to exit.
			assert.deepStrictEqual(await client?.stop() ?? [], []);
		} finally {
			server?.closeAllConnections();
			if (server?.listening) {
				await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
			}
			if (home) {
				await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
			}
		}
	});

	test('a utility completion runs on the hidden utility model as background work, without the home\'s MCP servers and hooks, in a session that is deleted afterwards', async () => {
		const ran = await addRecordingCustomizations(client, join(home, 'customizations'), join(home, 'copilot'), home);
		const completions = disposables.add(new CopilotCompletionSessions(async () => client, () => undefined, join(home, 'copilot'), new NullLogService()));
		const settled = Event.toPromise(completions.onDidSettle);
		const result = await completions.completeWithUtilityModel(GITHUB_TOKEN, { system: 'You write short chat titles.', prompt: 'Name this chat: the test fails on Windows' }, CancellationToken.None);
		await settled;
		const sessions = await client.listSessions();
		assert.deepStrictEqual({
			result: { text: result.text, model: result.model },
			modelRequests: modelRequests.map(request => ({ ...request, prompt: typeof request.prompt === 'string' && request.prompt.includes('Name this chat: the test fails on Windows') })),
			sessions: sessions.length,
			ran: await ran(),
			unexpectedRequests,
		}, {
			result: { text: 'Fix the flaky test', model: 'gpt-4o-mini' },
			modelRequests: [{ model: 'gpt-4o-mini', initiator: 'agent', interactionType: 'conversation-background', system: 'You write short chat titles.', prompt: true }],
			sessions: 0,
			ran: [],
			unexpectedRequests: [],
		});
	});
});
