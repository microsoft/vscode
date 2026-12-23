/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MessageParam, TextBlockParam } from '@anthropic-ai/sdk/resources';
import { Raw } from '@vscode/prompt-tsx';
import { expect, suite, test } from 'vitest';
import { LanguageModelChatMessage, LanguageModelDataPart, LanguageModelTextPart, LanguageModelThinkingPart, LanguageModelToolResultPart } from '../../../../vscodeTypes';
import { anthropicMessagesToRawMessages, anthropicMessagesToRawMessagesForLogging, apiMessageToAnthropicMessage } from '../anthropicMessageConverter';

suite('apiMessageToAnthropicMessage', function () {
	test('converts PDF data parts to document blocks', function () {
		const pdfData = Buffer.from('%PDF-1.4');
		const imageData = Buffer.from('image');
		const result = apiMessageToAnthropicMessage([
			LanguageModelChatMessage.User([
				new LanguageModelDataPart(pdfData, 'application/pdf'),
				new LanguageModelDataPart(imageData, 'image/png'),
				new LanguageModelToolResultPart('call_1', [
					new LanguageModelDataPart(pdfData, 'application/pdf')
				])
			])
		]);

		expect(result.messages).toEqual([{
			role: 'user',
			content: [{
				type: 'document',
				source: {
					type: 'base64',
					media_type: 'application/pdf',
					data: pdfData.toString('base64'),
				}
			}, {
				type: 'image',
				source: {
					type: 'base64',
					media_type: 'image/png',
					data: imageData.toString('base64'),
				}
			}, {
				type: 'tool_result',
				tool_use_id: 'call_1',
				content: [{
					type: 'document',
					source: {
						type: 'base64',
						media_type: 'application/pdf',
						data: pdfData.toString('base64'),
					}
				}]
			}]
		}]);
	});

	test('ignores reasoning source field metadata on thinking parts', function () {
		const result = apiMessageToAnthropicMessage([
			LanguageModelChatMessage.Assistant([
				new LanguageModelThinkingPart('thought', 'rs_1', { _completeThinking: 'thought', signature: 'sig', reasoningSourceField: 'reasoning_content' }),
				new LanguageModelTextPart('answer'),
			])
		]);

		expect(result.messages).toEqual([{
			role: 'assistant',
			content: [
				{ type: 'thinking', thinking: 'thought', signature: 'sig' },
				{ type: 'text', text: 'answer' },
			]
		}]);
	});
});

suite('anthropicMessagesToRawMessages', function () {
	test('converts base64 PDF document blocks', function () {
		const messages: MessageParam[] = [{
			role: 'user',
			content: [{
				type: 'document',
				source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-data' }
			}]
		}];

		const result = anthropicMessagesToRawMessages(messages, { type: 'text', text: '' });

		expect(result).toEqual([{
			role: Raw.ChatRole.User,
			content: [{
				type: Raw.ChatCompletionContentPartKind.Document,
				documentData: { data: 'pdf-data', mediaType: 'application/pdf' }
			}]
		}]);
	});

	test('converts base64 PDF document blocks in tool results', function () {
		const messages: MessageParam[] = [{
			role: 'user',
			content: [{
				type: 'tool_result',
				tool_use_id: 'call_1',
				content: [{
					type: 'document',
					source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-data' }
				}]
			}]
		}];

		const result = anthropicMessagesToRawMessages(messages, { type: 'text', text: '' });

		expect(result).toEqual([{
			role: Raw.ChatRole.Tool,
			toolCallId: 'call_1',
			content: [{
				type: Raw.ChatCompletionContentPartKind.Document,
				documentData: { data: 'pdf-data', mediaType: 'application/pdf' }
			}]
		}]);
	});

	test('redacts base64 PDF data from logging messages', function () {
		const messages: MessageParam[] = [{
			role: 'user',
			content: [{
				type: 'document',
				source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-data' }
			}]
		}];

		const result = anthropicMessagesToRawMessagesForLogging(messages, { type: 'text', text: '' });

		expect(result).toEqual([{
			role: Raw.ChatRole.User,
			content: [{
				type: Raw.ChatCompletionContentPartKind.Document,
				documentData: { data: '(document)', mediaType: 'application/pdf' }
			}]
		}]);
	});

	test('converts simple text messages', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: 'Hello world'
			},
			{
				role: 'assistant',
				content: 'Hi there!'
			}
		];
		const system: TextBlockParam = { type: 'text', text: 'You are a helpful assistant' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('handles empty system message', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: 'Hello'
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('converts messages with content blocks', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'Look at this image:' },
					{
						type: 'image',
						source: {
							type: 'base64',
							media_type: 'image/jpeg',
							data: 'fake-base64-data'
						}
					}
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: 'System prompt' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('converts tool use messages', function () {
		const messages: MessageParam[] = [
			{
				role: 'assistant',
				content: [
					{ type: 'text', text: 'I will use a tool:' },
					{
						type: 'tool_use',
						id: 'call_123',
						name: 'get_weather',
						input: { location: 'London' }
					}
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('converts tool result messages', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: [
					{
						type: 'tool_result',
						tool_use_id: 'call_123',
						content: 'The weather in London is sunny'
					}
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('converts tool result with content blocks', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: [
					{
						type: 'tool_result',
						tool_use_id: 'call_456',
						content: [
							{ type: 'text', text: 'Here is the chart:' },
							{
								type: 'image',
								source: {
									type: 'base64',
									media_type: 'image/png',
									data: 'chart-data'
								}
							}
						]
					}
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('handles cache control blocks', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: [
					{
						type: 'text',
						text: 'Cached content',
						cache_control: { type: 'ephemeral' }
					}
				]
			}
		];
		const system: TextBlockParam = {
			type: 'text',
			text: 'System with cache',
			cache_control: { type: 'ephemeral' }
		};

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('includes thinking blocks in conversion to raw messages', function () {
		const messages: MessageParam[] = [
			{
				role: 'assistant',
				content: [
					{ type: 'thinking', thinking: 'Let me think...', signature: '' },
					{ type: 'text', text: 'Here is my response' }
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('handles url-based images', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: [
					{
						type: 'image',
						source: {
							type: 'url',
							url: 'https://example.com/image.jpg'
						}
					}
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});

	test('handles empty tool result content', function () {
		const messages: MessageParam[] = [
			{
				role: 'user',
				content: [
					{
						type: 'tool_result',
						tool_use_id: 'call_empty',
						content: []
					}
				]
			}
		];
		const system: TextBlockParam = { type: 'text', text: '' };

		const result = anthropicMessagesToRawMessages(messages, system);

		expect(result).toMatchSnapshot();
	});
});
