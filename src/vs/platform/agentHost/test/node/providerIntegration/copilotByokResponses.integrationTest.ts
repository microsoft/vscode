/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { RuntimeConnection, CopilotClient, defineTool } from '@microsoft/copilot-sdk';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import type { IByokLmBridgeConnection, IByokLmChatRequest, IByokLmModelInfo, IByokLmStreamDelta, IByokLmStreamDeltaBody } from '../../../common/agentHostByokLm.js';
import { ByokLmBridgeRegistry } from '../../../node/byokLmBridgeRegistry.js';
import { ByokLmProxyService } from '../../../node/copilot/byokLmProxyService.js';
import { createCopilotCliEnvironment } from '../../../node/copilot/copilotCliEnvironment.js';
import { createIsolatedProviderEnvironment } from '../providerTestEnvironment.js';

suite('Agent Host Provider Integration - Copilot BYOK Responses', function () {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type SdkSession = Awaited<ReturnType<CopilotClient['createSession']>>;
	type SdkSessionOptions = Parameters<CopilotClient['createSession']>[0];

	/**
	 * Runs the bundled SDK against the BYOK proxy, with {@link chat} playing the
	 * renderer bridge for model `acme/test-model`. `streamDeltas` plays the
	 * renderer's incremental half: when it returns deltas, the proxy sees them
	 * before `chat` resolves and relays them as the response is produced.
	 */
	async function withSdkSession(
		sessionId: string,
		chat: IByokLmBridgeConnection['chat'],
		run: (session: SdkSession) => Promise<void>,
		sessionOptions: Pick<SdkSessionOptions, 'tools'> = {},
		streamDeltas?: () => readonly IByokLmStreamDeltaBody[],
	): Promise<void> {
		const baseDirectory = await mkdtemp(`${tmpdir()}/byok-responses-sdk-`);
		const models = store.add(new Emitter<IByokLmModelInfo[]>());
		const deltas = store.add(new Emitter<IByokLmStreamDelta>());
		const registry = new ByokLmBridgeRegistry();
		const registration = registry.register('client', {
			chat: async request => {
				if (request.requestId !== undefined) {
					for (const delta of streamDeltas?.() ?? []) {
						deltas.fire({ ...delta, requestId: request.requestId });
						await new Promise(resolve => setTimeout(resolve, 1));
					}
				}
				return chat(request);
			},
			onDidChangeModels: models.event,
			onDidDelta: deltas.event,
		});
		models.fire([{ vendor: 'acme', id: 'test-model' }]);

		const proxy = new ByokLmProxyService(new NullLogService(), registry);
		const handle = await proxy.start();
		const client = new CopilotClient({
			mode: 'empty',
			runtime: RuntimeConnection.forSpawnedStdio({
				baseDirectory: baseDirectory,
				env: createCopilotCliEnvironment(createIsolatedProviderEnvironment(baseDirectory)),
			}),
			github: {
				useLoggedInUser: false,
			},
			observability: {
				logLevel: 'error',
			},
		});
		let session: SdkSession | undefined;
		let clientStarted = false;

		try {
			await client.start();
			clientStarted = true;
			session = await client.createSession({
				sessionId,
				model: 'acme/test-model',
				inference: {
					reasoningEffort: 'medium',
					providers: [{
						name: 'acme',
						type: 'openai',
						wireApi: 'responses',
						baseUrl: handle.providerBaseUrl('acme'),
						bearerToken: `${handle.nonce}.${sessionId}`,
					}],
					models: [{ provider: 'acme', id: 'test-model' }],
				},
				github: { capi: { enabled: false } },
				events: {
					// Without this, the SDK never requests a streamed response (`stream:
					// true` never reaches the proxy, so `streamDeltas` above never fires);
					// the final `assistant.message`/`assistant.reasoning` events still
					// arrive from the non-streaming JSON fallback, so tests can pass
					// without ever exercising the SSE path they intend to cover.
					streaming: true,
				},
				tools: {
					definitions: sessionOptions.tools?.definitions,
					availableTools: sessionOptions.tools?.availableTools ?? [],
				},
			});
			await run(session);
		} finally {
			try {
				await session?.disconnect();
			} finally {
				try {
					if (clientStarted) {
						await client.stop();
					}
				} finally {
					handle.dispose();
					registration.dispose();
					proxy.dispose();
					await rm(baseDirectory, { recursive: true, force: true });
				}
			}
		}
	}

	test('bundled SDK consumes structured reasoning and text from the proxy', async function () {
		this.timeout(120_000);

		const captured: IByokLmChatRequest[] = [];
		await withSdkSession('byok-responses-integration', async request => {
			captured.push(request);
			if (captured.length > 1) {
				return {
					responseId: 'resp_provider_2',
					output: [{ type: 'message', content: [{ type: 'text', text: 'second' }] }],
				};
			}
			return {
				responseId: 'resp_provider',
				output: [
					{ type: 'reasoning', id: 'rs_provider', summary: ['considered options'], encryptedContent: 'opaque' },
					{ type: 'message', content: [{ type: 'text', text: 'hello' }] },
				],
				usage: { inputTokens: 1, outputTokens: 2, reasoningTokens: 1 },
			};
		}, async session => {
			const reasoning: string[] = [];
			const usage: Array<{ inputTokens?: number; outputTokens?: number; reasoningTokens?: number }> = [];
			session.on('assistant.reasoning', event => reasoning.push(event.data.content));
			session.on('assistant.usage', event => usage.push({
				inputTokens: event.data.inputTokens,
				outputTokens: event.data.outputTokens,
				reasoningTokens: event.data.reasoningTokens,
			}));

			const result = await session.sendAndWait({ prompt: 'Reply exactly hello.' }, 30_000);
			const secondResult = await session.sendAndWait({ prompt: 'Reply exactly second.' }, 30_000);
			const replayedReasoning = captured[1]?.input.find(item => item.type === 'reasoning');

			assert.deepStrictEqual({
				result: result?.type === 'assistant.message' ? result.data.content : undefined,
				secondResult: secondResult?.type === 'assistant.message' ? secondResult.data.content : undefined,
				reasoning,
				usage,
				firstRequest: {
					vendor: captured[0]?.vendor,
					modelId: captured[0]?.modelId,
					inputTypes: captured[0]?.input.map(item => item.type),
					reasoningEffort: captured[0]?.reasoningEffort,
				},
				replayedReasoning,
			}, {
				result: 'hello',
				secondResult: 'second',
				reasoning: ['considered options'],
				usage: [
					{ inputTokens: 1, outputTokens: 2, reasoningTokens: 1 },
					{ inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
				],
				firstRequest: {
					vendor: 'acme',
					modelId: 'test-model',
					inputTypes: ['message', 'message'],
					reasoningEffort: 'medium',
				},
				replayedReasoning: {
					type: 'reasoning',
					id: 'rs_provider',
					// The runtime replays the encrypted state but drops the reasoning summary text.
					summary: [],
					encryptedContent: 'opaque',
				},
			});
		}, {}, () => captured.length === 0
			? [
				{ kind: 'reasoning', id: 'rs_provider', delta: 'considered options', newSummaryPart: true, encryptedContent: 'opaque' },
				{ kind: 'text', delta: 'hello' },
			]
			: [{ kind: 'text', delta: 'second' }]);
	});

	test('bundled SDK preserves provider state through a tool continuation', async function () {
		this.timeout(120_000);

		const captured: IByokLmChatRequest[] = [];
		await withSdkSession('byok-responses-tool-continuation', async request => {
			captured.push(request);
			if (captured.length === 1) {
				return {
					responseId: 'resp_provider_1',
					output: [
						{ type: 'reasoning', id: 'rs_provider', summary: ['Calling echo'], encryptedContent: 'opaque' },
						{ type: 'function_call', callId: 'call_1', name: 'echo', argumentsJson: '{}' },
					],
				};
			}
			return {
				responseId: 'resp_provider_2',
				output: [{ type: 'message', content: [{ type: 'text', text: 'final response' }] }],
			};
		}, async session => {
			const result = await session.sendAndWait({ prompt: 'Call echo once, then reply exactly final response.' }, 30_000);

			assert.deepStrictEqual({
				result: result?.type === 'assistant.message' ? result.data.content : undefined,
				requestCount: captured.length,
				firstRequest: {
					vendor: captured[0]?.vendor,
					modelId: captured[0]?.modelId,
					inputTypes: captured[0]?.input.map(item => item.type),
					reasoningEffort: captured[0]?.reasoningEffort,
				},
				secondRequest: {
					previousResponseId: captured[1]?.previousResponseId,
					input: captured[1]?.input.map(item => item.type === 'function_call_output'
						? { type: item.type, callId: item.callId, output: item.output }
						: { type: item.type }),
				},
			}, {
				result: 'final response',
				requestCount: 2,
				firstRequest: {
					vendor: 'acme',
					modelId: 'test-model',
					inputTypes: ['message', 'message'],
					reasoningEffort: 'medium',
				},
				secondRequest: {
					previousResponseId: 'resp_provider_1',
					input: [{ type: 'function_call_output', callId: 'call_1', output: 'echo result' }],
				},
			});
		}, {
			tools: {
				definitions: [
					defineTool('echo', {
						description: 'Returns a fixed echo result.',
						parameters: { type: 'object', properties: {}, additionalProperties: false },
						handler: async () => 'echo result',
						skipPermission: true,
						defer: 'never',
					}),
				],
				availableTools: ['custom:echo'],
			},
		}, () => captured.length === 0
			? [
				{ kind: 'reasoning', id: 'rs_provider', delta: 'Calling echo', newSummaryPart: true, encryptedContent: 'opaque' },
				{ kind: 'toolCall', callId: 'call_1', name: 'echo', isCustom: false, value: '{}' },
			]
			: [{ kind: 'text', delta: 'final response' }]);
	});

	test('bundled SDK surfaces an empty BYOK response as a descriptive error without retrying', async function () {
		this.timeout(120_000);

		let calls = 0;
		await withSdkSession('byok-responses-empty', async () => {
			calls++;
			return { output: [{ type: 'reasoning', id: 'rs_provider', summary: [], encryptedContent: 'opaque' }] };
		}, async session => {
			const errors: string[] = [];
			session.on('session.error', event => errors.push(event.data.message));
			await assert.rejects(session.sendAndWait({ prompt: 'Reply exactly hello.' }, 30_000));
			assert.deepStrictEqual({ calls, errors }, {
				calls: 1,
				errors: ['422 The model \'test-model\' returned an empty response with no text or tool calls. This can happen when the conversation exceeds the model\'s context window or output token limit. Try again, start a new session, or choose a different model.'],
			});
		});
	});

	test('bundled SDK does not duplicate partial output when the provider fails after streaming', async function () {
		this.timeout(120_000);

		// A provider failure discovered once visible output already reached the
		// client closes the stream as a completion of that partial output instead
		// of an in-stream failure (see byokResponsesTranslation.ts's `fail()`): a
		// runtime that retried an in-stream failure would resend the already-shown
		// text alongside the retry's own output, duplicating it. The message ends
		// with a fixed note so the user can tell the answer was cut short.
		const interruptionNote = '\n\n_Response interrupted: the model stopped before finishing. Try again._';
		let calls = 0;
		await withSdkSession('byok-responses-partial-failure', async () => {
			calls++;
			return { output: [], error: 'upstream exploded' };
		}, async session => {
			const deltas: string[] = [];
			const errors: string[] = [];
			session.on('assistant.message_delta', event => deltas.push(event.data.deltaContent));
			session.on('session.error', event => errors.push(event.data.message));
			const result = await session.sendAndWait({ prompt: 'Reply with a long answer.' }, 30_000);
			assert.deepStrictEqual({
				calls,
				joined: deltas.join(''),
				errors,
				resultType: result?.type,
				resultContent: result?.type === 'assistant.message' ? result.data.content : undefined,
			}, {
				calls: 1,
				joined: `Partial answer${interruptionNote}`,
				errors: [],
				resultType: 'assistant.message',
				resultContent: `Partial answer${interruptionNote}`,
			});
		}, {}, () => [{ kind: 'text', delta: 'Partial answer' }]);
	});
});
