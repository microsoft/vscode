/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseCopilotMcpSkillConsentRequest } from '../../node/copilot/copilotMcpSkillConsent.js';

suite('parseCopilotMcpSkillConsentRequest', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const origin = (name: string, id = name) => `Server: ${name} (${id})\nSkill: mcp-skill://${id}/example\nManifest: abc123`;
	const question = (action: string, origins = origin('test-server'), operation = JSON.stringify({ action, tool: 'example' })) => `Allow this MCP skill ${action} operation?\n\n${origins}\n\nOperation:\n${operation}`;
	const choices = ['Allow once', 'Decline'];

	for (const action of ['load', 'execute'] as const) {
		test(`recognizes ${action} and keeps unique server names in origin order`, () => {
			assert.deepStrictEqual(parseCopilotMcpSkillConsentRequest({
				question: question(action, [origin('server (one)', 'first'), origin('server-two'), origin('server (one)', 'another')].join('\n\n'), 'Operation details'),
				choices,
				allowFreeform: false,
			}), { action, servers: ['server (one)', 'server-two'] });
		});
	}

	test('distinguishes unrelated questions from malformed consent requests', () => {
		const unrelated = [
			{ question: 'What should I do?', choices },
			{ question: `Please confirm: ${question('load')}`, choices },
		];
		const invalid = [
			{ question: question('delete'), choices },
			{ question: question('load', 'Server: test-server\nSkill: example\nManifest: abc'), choices },
			{ question: question('load', 'Server: test-server (id)\nSkill: example'), choices },
			{ question: question('load', `${origin('test-server')}\n\nUnrecognized origin`), choices },
			{ question: question('load').replace('Operation:\n', 'Parameters:\n'), choices },
			{ question: question('load'), choices: ['Allow Once', 'Decline'] },
			{ question: question('load'), choices: ['Allow once'] },
			{ question: question('load') },
		];
		assert.deepStrictEqual([...unrelated, ...invalid].map(parseCopilotMcpSkillConsentRequest), [...unrelated.map(() => undefined), ...invalid.map(() => 'invalid')]);
	});

	test('does not interpret server lines embedded in operation parameters as origins', () => {
		assert.deepStrictEqual(parseCopilotMcpSkillConsentRequest({
			question: question('execute', undefined, JSON.stringify({ tool: 'example\nServer: not-an-origin (id)' })), choices,
		}), { action: 'execute', servers: ['test-server'] });
	});

	test('reads the target and exact resource URI from the operation', () => {
		const action = 'cross-origin-read';
		const uri = 'docs://library/guide%2Fpart?version=2#install';
		const operation = { action, sourceServerNames: ['test-server', 'another-source'], targetServerName: 'library', uri };
		assert.deepStrictEqual(parseCopilotMcpSkillConsentRequest({
			question: question(action, [origin('another-source'), origin('test-server')].join('\n\n'), JSON.stringify(operation)), choices,
		}), { action, servers: ['another-source', 'test-server'], targetServerName: 'library', uri });
	});

	test('rejects missing or inconsistent read details', () => {
		const action = 'cross-origin-read';
		const operation = { action, sourceServerNames: ['test-server'], targetServerName: 'library', uri: 'docs://library/guide' };
		const invalidOperations = [
			'{"action":',
			JSON.stringify({ ...operation, action: undefined }),
			JSON.stringify({ ...operation, action: 'execute' }),
			JSON.stringify({ ...operation, sourceServerNames: ['other-server'] }),
			JSON.stringify({ ...operation, targetServerName: undefined }),
			JSON.stringify({ ...operation, targetServerName: ' ' }),
			JSON.stringify({ ...operation, uri: '/guide' }),
			JSON.stringify({ ...operation, uri: 'docs://library/guide\n' }),
		];
		assert.deepStrictEqual(invalidOperations.map(operation =>
			parseCopilotMcpSkillConsentRequest({ question: question(action, undefined, operation), choices }),
		), invalidOperations.map(() => 'invalid'));
	});
});
