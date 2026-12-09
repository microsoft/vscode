/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../common/agentHostCustomizationUri.js';
import { CompletionItem, CompletionItemKind } from '../../common/state/protocol/commands.js';
import { Customization, CustomizationEnablementKind, CustomizationLoadStatus, CustomizationType, McpServerStatus, MessageAttachmentKind, type McpServerCustomization, type PluginCustomization, type SkillCustomization } from '../../common/state/protocol/state.js';
import { buildDefaultChatUri } from '../../common/state/sessionState.js';
import { CopilotSlashCommandCompletionProvider, ICopilotRuntimeSlashCommandInfo, parseLeadingSlashCommand } from '../../node/copilot/copilotSlashCommandCompletionProvider.js';
import { CopilotSlashCommandProvider } from '../../node/copilot/copilotSlashCommandProvider.js';

/**
 * The provider now also injects workbench-defined config-action items
 * (permission/mode toggles like `/yolo`, `/autopilot`) into every leading-slash
 * completion result; these carry an `action` bag on their attachment `_meta`.
 * The runtime-focused assertions below filter them out with this helper so they
 * keep asserting on the runtime SDK command set. Runtime commands whose name
 * collides with a config-action command (e.g. `plan`) are intentionally dropped
 * by the provider, so they no longer appear even after filtering.
 */
function runtimeOnly(items: readonly CompletionItem[]): CompletionItem[] {
	return items.filter(i => i.attachment?._meta?.action === undefined);
}

suite('CopilotSlashCommandCompletionProvider', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('parseLeadingSlashCommand', () => {
		test('matches lone /plan', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/plan'), { command: 'plan', rest: '', rawRest: '' });
		});

		test('matches lone /compact', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/compact'), { command: 'compact', rest: '', rawRest: '' });
		});

		test('matches lone /research', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/research'), { command: 'research', rest: '', rawRest: '' });
		});

		test('captures trailing text after a space for /research', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/research How does React work?'), { command: 'research', rest: 'How does React work?', rawRest: 'How does React work?' });
		});

		test('matches lone /rubber-duck', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/rubber-duck'), { command: 'rubber-duck', rest: '', rawRest: '' });
		});

		test('matches lone /env', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/env'), { command: 'env', rest: '', rawRest: '' });
		});

		test('matches lone /review', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/review'), { command: 'review', rest: '', rawRest: '' });
		});

		test('matches lone /security-review', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/security-review'), { command: 'security-review', rest: '', rawRest: '' });
		});

		test('captures trailing text after a space for /rubber-duck', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/rubber-duck review my approach'), { command: 'rubber-duck', rest: 'review my approach', rawRest: 'review my approach' });
		});

		test('captures trailing text after a space for /env', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/env ignored input'), { command: 'env', rest: 'ignored input', rawRest: 'ignored input' });
		});

		test('captures trailing text after a space for /review', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/review focus on tests'), { command: 'review', rest: 'focus on tests', rawRest: 'focus on tests' });
		});

		test('captures trailing text after a space for /security-review', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/security-review focus on auth'), { command: 'security-review', rest: 'focus on auth', rawRest: 'focus on auth' });
		});

		test('parses arbitrary slash command tokens', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/rubber-duck-extra'), { command: 'rubber-duck-extra', rest: '', rawRest: '' });
		});

		test('preserves multiline command input as rawRest', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/foo first line\nsecond line'), { command: 'foo', rest: 'first line\nsecond line', rawRest: 'first line\nsecond line' });
		});

		test('trims rest while retaining rawRest', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/foo   padded  '), { command: 'foo', rest: 'padded', rawRest: 'padded  ' });
		});

		test('captures trailing text after a space', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/plan build a hello world'), { command: 'plan', rest: 'build a hello world', rawRest: 'build a hello world' });
		});

		test('captures trailing text after a space for /compact', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/compact some text'), { command: 'compact', rest: 'some text', rawRest: 'some text' });
		});

		test('rejects leading whitespace', () => {
			assert.strictEqual(parseLeadingSlashCommand(' /compact'), undefined);
		});

		test('accepts uppercase command tokens', () => {
			assert.deepStrictEqual(parseLeadingSlashCommand('/PLAN'), { command: 'PLAN', rest: '', rawRest: '' });
		});
	});

	suite('provideCompletionItems', () => {
		const runtimeCommands = [
			{ name: 'plan', description: 'Runtime plan', kind: 'builtin' as const, allowDuringAgentExecution: true, input: { hint: 'task' } },
			{ name: 'compact', description: 'Runtime compact', kind: 'builtin' as const, allowDuringAgentExecution: true },
			{ name: 'research', description: 'Runtime research', kind: 'builtin' as const, allowDuringAgentExecution: true, input: { hint: 'query' } },
			{ name: 'rubber-duck', description: 'Runtime rubber-duck', kind: 'builtin' as const, allowDuringAgentExecution: true, input: { hint: 'review prompt' } },
			{ name: 'env', description: 'Runtime env', kind: 'builtin' as const, allowDuringAgentExecution: true },
			{ name: 'review', description: 'Runtime review', kind: 'builtin' as const, allowDuringAgentExecution: true, input: { hint: 'scope' } },
			{ name: 'security-review', description: 'Runtime security review', kind: 'builtin' as const, allowDuringAgentExecution: true, input: { hint: 'scope' } },
		];
		const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
			isRubberDuckEnabled: () => true,
			getRuntimeSlashCommands: async () => runtimeCommands,
			getSessionCustomizations: async () => [],
		});
		const session = 'copilotcli:/abc';
		const sandboxCommand: ICopilotRuntimeSlashCommandInfo = {
			name: 'sandbox',
			description: 'Configure sandbox',
			kind: 'builtin',
			allowDuringAgentExecution: true,
			input: {
				hint: '[policy|on|off]',
				choices: [
					{ name: '', description: 'Show sandbox status' },
					{ name: 'policy', description: 'Show sandbox policy' },
					{ name: 'on', description: 'Enable sandbox' },
					{ name: 'off', description: 'Disable sandbox' },
				],
			},
		};

		async function run(text: string, offset = text.length) {
			return provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: session, text, offset }, { session, chat: undefined }, CancellationToken.None);
		}

		test('filters config toggles by the completing chat\'s state', async () => {
			const asked: [string, string | undefined][] = [];
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [],
				getSessionCustomizations: async () => [],
				getSessionConfigState: (sessionId, chat) => {
					asked.push([sessionId, chat]);
					return undefined;
				},
			});
			const chat = 'ahp-chat:/copilotcli/abc/peer';
			await provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: session, text: '/', offset: 1 }, { session, chat }, CancellationToken.None);
			assert.deepStrictEqual(asked, [['abc', chat]]);
		});

		test('completes commands when the channel is a chat URI using context.session', async () => {
			const chat = buildDefaultChatUri(session);
			const [fromSession, fromChat, withoutSession] = await Promise.all([
				provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: session, text: '/c', offset: 2 }, { session, chat }, CancellationToken.None),
				provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: chat, text: '/c', offset: 2 }, { session, chat }, CancellationToken.None),
				provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: chat, text: '/c', offset: 2 }, { session: undefined, chat: undefined }, CancellationToken.None),
			]);
			assert.deepStrictEqual({
				fromChat,
				insertTexts: fromChat.map(item => item.insertText),
				withoutSession,
			}, {
				fromChat: fromSession,
				insertTexts: ['/compact '],
				withoutSession: [],
			});
		});

		test('offers SDK Chronicle commands and filters subcommands after a space', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'chronicle',
					description: 'Session history tools and insights',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: {
						hint: '[standup|search|tips|cost-tips|improve|reindex]',
						choices: ['standup', 'search', 'tips', 'cost-tips', 'improve', 'reindex'].map(name => ({ name, description: name })),
					},
				}],
				getSessionCustomizations: async () => [],
			});
			const complete = async (text: string) => runtimeOnly(await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text,
				offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
				insertText: item.insertText,
				command: item.attachment._meta?.command,
				rangeStart: item.rangeStart,
				rangeEnd: item.rangeEnd,
			}));

			assert.deepStrictEqual({
				root: await complete('/chron'),
				subcommands: await complete('/chronicle s'),
				freeText: await complete('/chronicle search CLI'),
			}, {
				root: ['', 'cost-tips', 'improve', 'reindex', 'search', 'standup', 'tips'].map(name => ({
					insertText: `/chronicle${name ? ' ' + name : ''} `,
					command: 'chronicle',
					rangeStart: 0,
					rangeEnd: 6,
				})),
				subcommands: ['search', 'standup'].map(name => ({
					insertText: `/chronicle ${name} `,
					command: 'chronicle',
					rangeStart: 0,
					rangeEnd: 12,
				})),
				freeText: [],
			});
		});

		test('accepts full Chronicle command references while preserving aliases and following arguments', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'chronicle',
					aliases: ['history'],
					description: 'Session history tools and insights',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: { hint: '[tips]', choices: [{ name: 'tips', description: 'Session tips' }] },
				}],
				getSessionCustomizations: async () => [],
			});

			const complete = async (text: string, offset = text.length) => runtimeOnly(await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text, offset,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
				insertText: item.insertText,
				range: [item.rangeStart, item.rangeEnd],
				label: item.attachment.label,
				command: item.attachment._meta?.command,
				acceptedText: text.slice(0, item.rangeStart) + item.insertText + text.slice(item.rangeEnd),
			}));

			assert.deepStrictEqual(await Promise.all([
				complete('/chron'),
				complete('/chronicle ti'),
				complete('/chronicle '),
				complete('/HiStOrY ti'),
				complete('/chronicle ti  keep these\narguments', 13),
				complete('/history tiZZ keep these arguments', 11),
			]), [
				[
					{ insertText: '/chronicle ', range: [0, 6], label: 'chronicle', command: 'chronicle', acceptedText: '/chronicle ' },
					{ insertText: '/chronicle tips ', range: [0, 6], label: 'chronicle tips', command: 'chronicle', acceptedText: '/chronicle tips ' },
					{ insertText: '/history ', range: [0, 6], label: 'history', command: 'chronicle', acceptedText: '/history ' },
					{ insertText: '/history tips ', range: [0, 6], label: 'history tips', command: 'chronicle', acceptedText: '/history tips ' },
				],
				[{ insertText: '/chronicle tips ', range: [0, 13], label: 'chronicle tips', command: 'chronicle', acceptedText: '/chronicle tips ' }],
				[{ insertText: '/chronicle tips ', range: [0, 11], label: 'chronicle tips', command: 'chronicle', acceptedText: '/chronicle tips ' }],
				[{ insertText: '/HiStOrY tips ', range: [0, 11], label: 'HiStOrY tips', command: 'chronicle', acceptedText: '/HiStOrY tips ' }],
				[{ insertText: '/chronicle tips ', range: [0, 13], label: 'chronicle tips', command: 'chronicle', acceptedText: '/chronicle tips   keep these\narguments' }],
				[{ insertText: '/history tips ', range: [0, 13], label: 'history tips', command: 'chronicle', acceptedText: '/history tips  keep these arguments' }],
			]);
		});

		test('hides Chronicle suggestions while local indexing is disabled and restores them when enabled', async () => {
			let localIndexEnabled = false;
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isLocalIndexEnabled: () => localIndexEnabled,
				getRuntimeSlashCommands: async () => [
					{
						name: 'chronicle',
						description: 'Session history tools and insights',
						kind: 'builtin',
						allowDuringAgentExecution: false,
						input: { hint: '[standup|search]', choices: [{ name: 'standup', description: 'Daily report' }, { name: 'search', description: 'Search history' }] },
					},
					{ name: 'review', description: 'Review changes', kind: 'builtin', allowDuringAgentExecution: false },
				],
				getSessionCustomizations: async () => [],
			});
			const complete = async (text: string) => runtimeOnly(await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text, offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => item.insertText);

			const disabled = { root: await complete('/'), subcommands: await complete('/chronicle s') };
			localIndexEnabled = true;

			assert.deepStrictEqual({
				disabled,
				enabled: await complete('/chronicle s'),
			}, {
				disabled: { root: ['/review '], subcommands: [] },
				enabled: ['/chronicle search ', '/chronicle standup '],
			});
		});

		test('returns nothing for non-copilotcli scheme', async () => {
			const items = await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: 'claude:/abc',
				text: '/',
				offset: 1,
			}, { session: 'claude:/abc', chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(items, []);
		});

		test('offers /sandbox policy while keeping other SDK sandbox subcommands hidden', async () => {
			const commands = new CopilotSlashCommandProvider(async () => [sandboxCommand], undefined, new NullLogService());
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: (_sessionId, options) => commands.getSlashCommands(options),
				getSessionCustomizations: async () => [],
			});

			const items = await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/sand', offset: 5,
			}, { session, chat: undefined }, CancellationToken.None);

			assert.deepStrictEqual(runtimeOnly(items), [{
				insertText: '/sandbox policy ',
				rangeStart: 0,
				rangeEnd: 5,
				attachment: {
					type: MessageAttachmentKind.Simple,
					label: 'sandbox policy',
					_meta: {
						command: 'sandbox',
						description: 'Open the latest effective sandbox policy for this session in the editor',
					},
				},
			}]);
		});

		test('does not offer /sandbox policy for another provider or as an inline skill', async () => {
			const commands = new CopilotSlashCommandProvider(async () => [sandboxCommand], undefined, new NullLogService());
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: (_sessionId, options) => commands.getSlashCommands(options),
				getSessionCustomizations: async () => [],
			});

			for (const { channel, text } of [
				{ channel: 'claude:/abc', text: '/sandbox' },
				{ channel: session, text: 'Explain /sandbox' },
			]) {
				assert.deepStrictEqual(await provider.provideCompletionItems({
					kind: CompletionItemKind.UserMessage, channel, text, offset: text.length,
				}, { session: channel, chat: undefined }, CancellationToken.None), []);
			}
		});

		test('keeps /sandbox policy available when runtime command discovery fails', async () => {
			const commands = new CopilotSlashCommandProvider(async () => {
				throw new Error('Command discovery unavailable');
			}, undefined, new NullLogService());

			assert.deepStrictEqual({
				names: (await commands.getSlashCommands()).map(command => command.name),
				resolved: (await commands.resolveSlashCommand('sandbox'))?.name,
			}, {
				names: ['sandbox'],
				resolved: 'sandbox',
			});
		});

		test('does not duplicate a runtime command with the same name', async () => {
			const commands = new CopilotSlashCommandProvider(async () => [sandboxCommand], undefined, new NullLogService());
			assert.deepStrictEqual((await commands.getSlashCommands()).map(command => ({
				name: command.name, input: command.input,
			})), [{ name: 'sandbox', input: { hint: '', choices: [{ name: 'policy', description: 'Open the latest effective sandbox policy for this session in the editor' }] } }]);
		});

		test('offers only policy even when the SDK only advertises configuration choices', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					...sandboxCommand,
					input: { hint: '[on|off]', choices: [{ name: 'off', description: 'Disable sandbox' }] },
				}],
				getSessionCustomizations: async () => [],
			});
			assert.deepStrictEqual((await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/sand', offset: 5,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => item.insertText), ['/sandbox policy ']);
		});

		test('completes the policy argument and removes the old command', async () => {
			const commands = new CopilotSlashCommandProvider(async () => [sandboxCommand], undefined, new NullLogService());
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: (_sessionId, options) => commands.getSlashCommands(options),
				getSessionCustomizations: async () => [],
			});
			const complete = async (text: string) => (await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text, offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
				insertText: item.insertText, rangeStart: item.rangeStart, rangeEnd: item.rangeEnd,
			}));
			assert.deepStrictEqual({
				arguments: await complete('/sandbox '),
				partial: await complete('/sandbox p'),
				hidden: await complete('/sandbox off'),
				old: await complete('/sandbox-policy'),
				resolvedOld: await commands.resolveSlashCommand('sandbox-policy'),
			}, {
				arguments: [{ insertText: '/sandbox policy ', rangeStart: 0, rangeEnd: 9 }],
				partial: [{ insertText: '/sandbox policy ', rangeStart: 0, rangeEnd: 10 }],
				hidden: [],
				old: [],
				resolvedOld: undefined,
			});
		});

		test('offers runtime customization commands with their supported subcommands', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [
					{
						name: 'skills',
						description: 'Manage skills',
						kind: 'builtin',
						allowDuringAgentExecution: false,
						input: {
							hint: '[list|reload]',
							choices: [
								{ name: 'list', description: 'List skills' },
								{ name: 'reload', description: 'Reload skills' },
							],
						},
					},
					{
						name: 'plugin',
						description: 'Manage plugins',
						kind: 'builtin',
						allowDuringAgentExecution: false,
						input: { hint: '[list]', choices: [{ name: 'list', description: 'List plugins' }] },
					},
					{
						name: 'mcp',
						description: 'Manage MCP servers',
						kind: 'builtin',
						allowDuringAgentExecution: false,
						input: {
							hint: '[list|reload]',
							choices: [
								{ name: 'list', description: 'List MCP servers' },
								{ name: 'reload', description: 'Reload MCP servers' },
							],
						},
					},
				],
				getSessionCustomizations: async () => [],
			});

			assert.deepStrictEqual(runtimeOnly(await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text: '/',
				offset: 1,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => item.insertText), [
				'/mcp ',
				'/mcp list ',
				'/mcp reload ',
				'/plugin ',
				'/plugin disable ',
				'/plugin enable ',
				'/plugin install ',
				'/plugin list ',
				'/plugin marketplace ',
				'/plugin uninstall ',
				'/plugin update ',
				'/skills ',
				'/skills list ',
				'/skills reload ',
			]);
		});

		test('offers plugin marketplace subcommands', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'plugin',
					description: 'Manage plugins',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: { hint: '[list]', choices: [{ name: 'list', description: 'List plugins' }] },
				}],
				getSessionCustomizations: async () => [],
			});

			assert.deepStrictEqual(runtimeOnly(await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text: '/plugin marketplace ',
				offset: 20,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
				insertText: item.insertText,
				range: [item.rangeStart, item.rangeEnd],
			})), [
				{ insertText: 'add ', range: [20, 20] },
				{ insertText: 'browse ', range: [20, 20] },
				{ insertText: 'list ', range: [20, 20] },
				{ insertText: 'remove ', range: [20, 20] },
				{ insertText: 'update ', range: [20, 20] },
			]);
		});

		test('offers marketplace names for commands that target a marketplace', async () => {
			const requestedSessionIds: string[] = [];
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [],
				getSessionCustomizations: async () => [],
				getPluginMarketplaces: async sessionId => {
					requestedSessionIds.push(sessionId);
					return [
						{ name: 'copilot-plugins', isDefault: true },
						{ name: 'awesome-copilot' },
						{ name: 'managed-marketplace', managed: true },
					];
				},
			});

			const complete = async (text: string) => (await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text,
				offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => item.insertText);

			assert.deepStrictEqual({
				browse: await complete('/plugin marketplace browse '),
				updateFiltered: await complete('/plugin marketplace update awe'),
				remove: await complete('/plugin marketplace remove '),
				requestedSessionIds,
			}, {
				browse: ['awesome-copilot', 'copilot-plugins', 'managed-marketplace'],
				updateFiltered: ['awesome-copilot'],
				remove: ['awesome-copilot'],
				requestedSessionIds: ['abc', 'abc', 'abc'],
			});
		});

		test('offers qualified marketplace plugins for install', async () => {
			const requestedSessionIds: string[] = [];
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [],
				getSessionCustomizations: async () => [],
				getPluginMarketplacePlugins: async sessionId => {
					requestedSessionIds.push(sessionId);
					return [
						{ name: 'dotnet', marketplace: 'awesome-copilot' },
						{ name: 'accessibility-kanban', marketplace: 'awesome-copilot' },
						{ name: 'dotnet', marketplace: 'enterprise-plugins' },
						{ name: 'dotnet', marketplace: 'awesome-copilot' },
					];
				},
			});

			const complete = async (text: string) => (await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text,
				offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
				insertText: item.insertText,
				label: item.attachment.label,
			}));

			assert.deepStrictEqual({
				all: await complete('/plugin install '),
				filtered: await complete('/plugin install dotnet@enterprise'),
				requestedSessionIds,
			}, {
				all: [
					{ insertText: 'accessibility-kanban@awesome-copilot', label: 'accessibility-kanban@awesome-copilot' },
					{ insertText: 'dotnet@awesome-copilot', label: 'dotnet@awesome-copilot' },
					{ insertText: 'dotnet@enterprise-plugins', label: 'dotnet@enterprise-plugins' },
				],
				filtered: [
					{ insertText: 'dotnet@enterprise-plugins', label: 'dotnet@enterprise-plugins' },
				],
				requestedSessionIds: ['abc'],
			});
		});

		test('retriggers suggestions after accepting plugin install', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'plugin',
					description: 'Manage plugins',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: { hint: '[list]', choices: [{ name: 'list', description: 'List plugins' }] },
				}],
				getSessionCustomizations: async () => [],
			});

			const items = runtimeOnly(await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text: '/plugin ins',
				offset: 11,
			}, { session, chat: undefined }, CancellationToken.None));

			assert.deepStrictEqual(items.filter(item => item.insertText === '/plugin install ').map(item => ({
				insertText: item.insertText,
				retriggerSuggestions: item.attachment._meta?.retriggerSuggestions,
			})), [{
				insertText: '/plugin install ',
				retriggerSuggestions: true,
			}]);
		});

		test('offers SDK plugin specs for mutation commands', async () => {
			const requestedSessionIds: string[] = [];
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [],
				getSessionCustomizations: async () => [{
					type: CustomizationType.Plugin,
					id: 'file:///plugins/elastic-elasticsearch',
					uri: 'file:///plugins/elastic-elasticsearch',
					name: 'elastic-elasticsearch',
					load: { kind: CustomizationLoadStatus.Loaded },
				}, {
					type: CustomizationType.Plugin,
					id: `${SYNCED_CUSTOMIZATION_SCHEME}:/plugins/vscode-synced`,
					uri: `${SYNCED_CUSTOMIZATION_SCHEME}:/plugins/vscode-synced`,
					name: 'VS Code Synced Data',
					load: { kind: CustomizationLoadStatus.Loaded },
				}],
				getInstalledPlugins: async sessionId => {
					requestedSessionIds.push(sessionId);
					return [
						{ name: 'elasticsearch', marketplace: 'awesome-copilot', enabled: true },
						{ name: 'azure', marketplace: 'awesome-copilot', enabled: false },
						{ name: 'builtin-plugin', marketplace: '', enabled: true, source: 'builtin' },
						{ name: 'VS Code Synced Data', marketplace: '', enabled: true, source: 'builtin' },
						{ name: 'VS Code Synced Data', marketplace: '', enabled: true },
						{ name: 'managed-plugin', marketplace: 'enterprise', enabled: true, managed: true },
						{ name: 'missing-plugin', marketplace: 'enterprise', enabled: false, installed: false },
						{ name: 'direct-plugin', marketplace: '', enabled: true, directSourceId: 'direct-plugin-source' },
						{ name: 'ambiguous-direct', marketplace: '', enabled: true, directSourceId: 'ambiguous-direct-source-1' },
						{ name: 'ambiguous-direct', marketplace: '', enabled: true, directSourceId: 'ambiguous-direct-source-2' },
						{ name: 'duplicate', marketplace: 'marketplace-one', enabled: true },
						{ name: 'duplicate', marketplace: 'marketplace-two', enabled: false },
					];
				},
			});

			const complete = async (text: string) => (await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text,
				offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => item.insertText);

			assert.deepStrictEqual({
				uninstall: await complete('/plugin uninstall '),
				update: await complete('/plugin update elastic'),
				enable: await complete('/plugin enable '),
				disable: await complete('/plugin disable '),
				requestedSessionIds,
			}, {
				uninstall: ['azure@awesome-copilot', 'direct-plugin', 'duplicate@marketplace-one', 'duplicate@marketplace-two', 'elasticsearch@awesome-copilot'],
				update: ['elasticsearch@awesome-copilot'],
				enable: ['azure@awesome-copilot', 'duplicate@marketplace-two'],
				disable: ['ambiguous-direct-source-1', 'ambiguous-direct-source-2', 'builtin-plugin', 'direct-plugin', 'duplicate@marketplace-one', 'elasticsearch@awesome-copilot'],
				requestedSessionIds: ['abc', 'abc', 'abc', 'abc'],
			});
		});

		test('keeps distinct installations qualified and omits ambiguous direct mutations', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getSessionCustomizations: async () => [],
				getInstalledPlugins: async () => [
					{ name: 'box', marketplace: 'claude-plugins-official', enabled: true },
					{ name: 'box', marketplace: 'another-marketplace', enabled: false },
					{ name: 'box', marketplace: '', directSourceId: 'local-box', enabled: true },
					{ name: 'session-timeline', marketplace: '', directSourceId: 'local-timeline', enabled: true },
					{ name: 'duplicate', marketplace: '', directSourceId: 'first-source', enabled: true },
					{ name: 'duplicate', marketplace: '', directSourceId: 'second-source', enabled: true },
				],
			});
			const complete = async (command: string) => {
				const text = `/plugin ${command} `;
				return (await provider.provideCompletionItems({
					kind: CompletionItemKind.UserMessage, channel: session, text, offset: text.length,
				}, { session, chat: undefined }, CancellationToken.None)).map(item => ({ text: item.insertText, label: item.attachment?.label }));
			};

			assert.deepStrictEqual({
				update: await complete('update'),
				uninstall: await complete('uninstall'),
				enable: await complete('enable'),
				disable: await complete('disable'),
			}, {
				update: [
					{ text: 'box', label: 'box' },
					{ text: 'box@another-marketplace', label: 'box@another-marketplace' },
					{ text: 'box@claude-plugins-official', label: 'box@claude-plugins-official' },
					{ text: 'session-timeline', label: 'session-timeline' },
				],
				uninstall: [
					{ text: 'box', label: 'box' },
					{ text: 'box@another-marketplace', label: 'box@another-marketplace' },
					{ text: 'box@claude-plugins-official', label: 'box@claude-plugins-official' },
					{ text: 'session-timeline', label: 'session-timeline' },
				],
				enable: [{ text: 'box@another-marketplace', label: 'box@another-marketplace' }],
				disable: [
					{ text: 'box@claude-plugins-official', label: 'box@claude-plugins-official' },
					{ text: 'first-source', label: 'first-source' },
					{ text: 'local-box', label: 'local-box' },
					{ text: 'second-source', label: 'second-source' },
					{ text: 'session-timeline', label: 'session-timeline' },
				],
			});
		});

		test('offers matching MCP server and skill names for customization commands', async () => {
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [],
				getSessionCustomizations: async () => [
					{ type: CustomizationType.McpServer, id: 'mcp:top-level', uri: 'file:///mcp.json', name: 'top-level', state: { kind: McpServerStatus.Ready } },
					{
						type: CustomizationType.Plugin,
						id: 'file:///plugin',
						uri: 'file:///plugin',
						name: 'plugin',
						load: { kind: CustomizationLoadStatus.Loaded },
						children: [
							{ type: CustomizationType.McpServer, id: 'mcp:plugin-server', uri: 'file:///plugin/.mcp.json', name: 'plugin-server', state: { kind: McpServerStatus.Ready } },
							{ type: CustomizationType.Skill, id: 'file:///plugin/skills/my-skill/SKILL.md', uri: 'file:///plugin/skills/my-skill/SKILL.md', name: 'my-skill', description: 'My skill' },
						],
					},
				],
			});

			assert.deepStrictEqual(provider.triggerCharacters, ['/', ' ']);
			assert.deepStrictEqual(await Promise.all([
				'/mcp disable ',
				'/mcp enable p',
				'/mcp show ',
				'/skills info ',
			].map(async text => (await provider.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text, offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
				insertText: item.insertText,
				rangeStart: item.rangeStart,
				rangeEnd: item.rangeEnd,
				label: item.attachment.label,
			})))), [
				[
					{ insertText: 'plugin-server', rangeStart: 13, rangeEnd: 13, label: 'plugin-server' },
					{ insertText: 'top-level', rangeStart: 13, rangeEnd: 13, label: 'top-level' },
				],
				[
					{ insertText: 'plugin-server', rangeStart: 12, rangeEnd: 13, label: 'plugin-server' },
				],
				[
					{ insertText: 'plugin-server', rangeStart: 10, rangeEnd: 10, label: 'plugin-server' },
					{ insertText: 'top-level', rangeStart: 10, rangeEnd: 10, label: 'top-level' },
				],
				[
					{ insertText: 'my-skill', rangeStart: 13, rangeEnd: 13, label: 'my-skill' },
				],
			]);
		});

		test('returns all runtime items for lone "/" (config-action items filtered)', async () => {
			const items = await run('/');
			// `plan` collides with a config-action command and is dropped from the runtime set.
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/compact ', '/research ', '/rubber-duck ', '/env ', '/review ', '/security-review '].sort());
		});

		test('injects config-action items (permission/mode toggles) for a leading slash', async () => {
			const items = await run('/');
			const byLabel = new Map(items.filter(i => i.attachment?._meta?.action !== undefined).map(i => [i.attachment?.label, i]));
			assert.ok(byLabel.has('/yolo on'));
			assert.ok(byLabel.has('/autopilot on'));
			assert.strictEqual(byLabel.get('/autopilot')?.insertText, '/autopilot ');
		});

		test('filters to /plan when "/p" typed', async () => {
			const items = await run('/p');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/plan ']);
		});

		test('filters to /compact when "/c" typed', async () => {
			const items = await run('/c');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/compact ']);
		});

		test('fuzzy matches /compact when "/cc" typed', async () => {
			const items = await run('/cc');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/compact ']);
		});

		test('filters to /env when "/e" typed and runtime command exists', async () => {
			const items = await run('/e');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/env ']);
		});

		test('filters to /research and /rubber-duck when "/r" typed', async () => {
			const items = await run('/r');
			assert.deepStrictEqual(items.map(i => i.insertText), [
				'/research ',
				'/review ',
				'/rubber-duck '
			].sort());
		});

		test('filters to /security-review when "/s" typed', async () => {
			const items = await run('/s');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/security-review ']);
		});

		test('returns nothing when /word does not match any command prefix', async () => {
			const items = await run('/zz');
			assert.deepStrictEqual(items, []);
		});

		test('returns nothing when input does not start with /', async () => {
			const items = await run('hello /pl', 9);
			assert.deepStrictEqual(items, []);
		});

		test('returns nothing when cursor is past the leading word', async () => {
			// Cursor sits after the trailing space, no longer in the slash token.
			const items = await run('/plan ', 6);
			assert.deepStrictEqual(items, []);
		});

		test('range covers only the leading slash word', async () => {
			const items = await run('/p extra text', 2);
			assert.strictEqual(items.length, 1);
			assert.strictEqual(items[0].rangeStart, 0);
			assert.strictEqual(items[0].rangeEnd, 2);
		});

		test('attachment is Simple with command + description meta', async () => {
			const items = await run('/');
			assert.deepStrictEqual(runtimeOnly(items).map(item => ({ insertText: item.insertText, type: item.attachment?.type, meta: item.attachment?._meta })), [
				{
					insertText: '/compact ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'compact',
						description: 'Runtime compact',
					},
				},
				{
					insertText: '/env ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'env',
						description: 'Runtime env',
					},
				},
				{
					insertText: '/research ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'research',
						description: 'Runtime research',
						argumentHint: 'query',
					},
				},
				{
					insertText: '/review ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'review',
						description: 'Runtime review',
						argumentHint: 'scope',
					},
				},
				{
					insertText: '/rubber-duck ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'rubber-duck',
						description: 'Runtime rubber-duck',
						argumentHint: 'review prompt',
					},
				},
				{
					insertText: '/security-review ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'security-review',
						description: 'Runtime security review',
						argumentHint: 'scope',
					},
				},
			]);
		});

		test('omits /rubber-duck when not enabled', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => false,
				getRuntimeSlashCommands: async () => runtimeCommands,
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/', offset: 1,
			}, { session, chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), [
				'/compact ',
				'/env ',
				'/research ',
				'/review ',
				'/security-review '
			].sort());
		});

		test('returns no completion items when runtime command list is empty', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [],
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/', offset: 1,
			}, { session, chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('filters out runtime commands omitted from the catalog', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => runtimeCommands.filter(command => command.name !== 'env'),
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/', offset: 1,
			}, { session, chat: undefined }, CancellationToken.None);
			// `plan` collides with a config-action command and is dropped from the runtime set.
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), [
				'/compact ',
				'/research ',
				'/review ',
				'/rubber-duck ',
				'/security-review ',
			].sort());
		});

		test('includes runtime SDK commands in completion results', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [{
					name: 'focus',
					description: 'Focus on specific files',
					kind: 'builtin',
					allowDuringAgentExecution: true,
					input: { hint: 'scope' },
				}],
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/f', offset: 2,
			}, { session, chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(items.map(i => i.insertText), ['/focus ']);
		});

		test('config-action commands shadow runtime commands of the same name', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [
					{ name: 'plan', description: 'runtime plan', kind: 'builtin', allowDuringAgentExecution: true, input: { hint: 'task' } },
					{ name: 'compact', description: 'runtime compact', kind: 'builtin', allowDuringAgentExecution: true },
					{ name: 'runtime-only', description: 'runtime only', kind: 'client', allowDuringAgentExecution: true },
				],
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/', offset: 1,
			}, { session, chat: undefined }, CancellationToken.None);
			// `plan` collides with a config-action command, so the runtime `plan` is
			// dropped; non-colliding runtime commands are kept.
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/compact ', '/runtime-only '].sort());
			// The config-action `/plan ` item is still surfaced (carrying an action bag).
			const planItem = items.find(i => i.insertText === '/plan ');
			assert.ok(planItem?.attachment?._meta?.action !== undefined);
		});

		test('uses runtime input metadata to determine trailing space insertion', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [
					{ name: 'no-input', description: 'No input', kind: 'builtin', allowDuringAgentExecution: true },
					{ name: 'needs-input', description: 'Needs input', kind: 'builtin', allowDuringAgentExecution: true, input: { hint: 'value' } },
				],
				getSessionCustomizations: async () => [],
			});
			const withInput = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/n', offset: 2,
			}, { session, chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(withInput.map(i => i.insertText), ['/no-input ', '/needs-input '].sort());
		});

		test('expands input choices into one item per choice', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [
					{ name: 'toggle', description: 'Toggle a feature on or off', kind: 'builtin', allowDuringAgentExecution: true, input: { hint: '', choices: [{ name: 'on', description: 'Turn the feature on' }, { name: 'off', description: 'Turn the feature off' }] } },
				],
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/t', offset: 2,
			}, { session, chat: undefined }, CancellationToken.None);
			// Structured choices expand into one item per choice, each carrying its own description.
			assert.deepStrictEqual(items.map(item => ({ insertText: item.insertText, meta: item.attachment?._meta })), [
				{ insertText: '/toggle off ', meta: { command: 'toggle', description: 'Turn the feature off' } },
				{ insertText: '/toggle on ', meta: { command: 'toggle', description: 'Turn the feature on' } },
			]);
		});

		test('offers structured choices at the command and argument positions', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'mcp',
					description: 'Manage MCP servers',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: {
						hint: '[enable|disable|show]',
						choices: [
							{ name: 'enable', description: 'Enable an MCP server' },
							{ name: 'disable', description: 'Disable an MCP server' },
							{ name: 'show', description: 'Show an MCP server' },
						],
					},
				}],
				getSessionCustomizations: async () => [],
			});

			assert.deepStrictEqual(await Promise.all(['/mcp', '/mcp ', '/mcp en'].map(async text =>
				(await gated.provideCompletionItems({
					kind: CompletionItemKind.UserMessage,
					channel: session,
					text,
					offset: text.length,
				}, { session, chat: undefined }, CancellationToken.None)).map(item => ({
					insertText: item.insertText,
					label: item.attachment.label,
					rangeStart: item.rangeStart,
					rangeEnd: item.rangeEnd,
				})))), [
				[
					{ insertText: '/mcp ', label: 'mcp', rangeStart: 0, rangeEnd: 4 },
					{ insertText: '/mcp disable ', label: 'mcp disable', rangeStart: 0, rangeEnd: 4 },
					{ insertText: '/mcp enable ', label: 'mcp enable', rangeStart: 0, rangeEnd: 4 },
					{ insertText: '/mcp show ', label: 'mcp show', rangeStart: 0, rangeEnd: 4 },
				],
				[
					{ insertText: '/mcp disable ', label: 'mcp disable', rangeStart: 0, rangeEnd: 5 },
					{ insertText: '/mcp enable ', label: 'mcp enable', rangeStart: 0, rangeEnd: 5 },
					{ insertText: '/mcp show ', label: 'mcp show', rangeStart: 0, rangeEnd: 5 },
				],
				[
					{ insertText: '/mcp enable ', label: 'mcp enable', rangeStart: 0, rangeEnd: 7 },
				],
			]);

			const retriggeringItems = await Promise.all(['/mcp', '/mcp ', '/mcp en'].map(async text =>
				(await gated.provideCompletionItems({
					kind: CompletionItemKind.UserMessage,
					channel: session,
					text,
					offset: text.length,
				}, { session, chat: undefined }, CancellationToken.None))
					.filter(item => item.attachment._meta?.retriggerSuggestions === true)
					.map(item => item.insertText)));
			assert.deepStrictEqual(retriggeringItems, [
				['/mcp ', '/mcp disable ', '/mcp enable ', '/mcp show '],
				['/mcp disable ', '/mcp enable ', '/mcp show '],
				['/mcp enable '],
			]);
		});

		test('retriggers suggestions after accepting skills info', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'skills',
					description: 'Manage skills',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: {
						hint: '[info|list]',
						choices: [
							{ name: 'info', description: 'Show skill information' },
							{ name: 'list', description: 'List skills' },
							{ name: 'reload', description: 'Reload skills' },
						],
					},
				}],
				getSessionCustomizations: async () => [],
			});

			const text = '/skills ';
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text,
				offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None);

			assert.deepStrictEqual(items.map(item => ({
				insertText: item.insertText,
				retriggerSuggestions: item.attachment._meta?.retriggerSuggestions === true,
				submitOnAccept: item.attachment._meta?.submitOnAccept === true,
			})), [
				{ insertText: '/skills info ', retriggerSuggestions: true, submitOnAccept: false },
				{ insertText: '/skills list ', retriggerSuggestions: false, submitOnAccept: true },
				{ insertText: '/skills reload ', retriggerSuggestions: false, submitOnAccept: true },
			]);

			const commandItems = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text: '/skills',
				offset: '/skills'.length,
			}, { session, chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(
				commandItems.filter(item => item.attachment._meta?.submitOnAccept === true).map(item => item.insertText),
				['/skills list ', '/skills reload '],
			);
			assert.strictEqual(
				commandItems.find(item => item.insertText === '/skills ')?.attachment._meta?.retriggerSuggestions,
				true,
			);
		});

		test('submits terminal MCP choices on accept', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'mcp',
					description: 'Manage MCP servers',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: {
						hint: '[list|reload]',
						choices: [
							{ name: 'list', description: 'List MCP servers' },
							{ name: 'reload', description: 'Reload MCP servers' },
						],
					},
				}],
				getSessionCustomizations: async () => [],
			});

			const text = '/mcp ';
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text,
				offset: text.length,
			}, { session, chat: undefined }, CancellationToken.None);

			assert.deepStrictEqual(items.map(item => ({
				insertText: item.insertText,
				submitOnAccept: item.attachment._meta?.submitOnAccept === true,
			})), [
				{ insertText: '/mcp list ', submitOnAccept: true },
				{ insertText: '/mcp reload ', submitOnAccept: true },
			]);

			const commandItems = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text: '/mcp',
				offset: '/mcp'.length,
			}, { session, chat: undefined }, CancellationToken.None);
			assert.deepStrictEqual(
				commandItems.filter(item => item.attachment._meta?.submitOnAccept === true).map(item => item.insertText),
				['/mcp list ', '/mcp reload '],
			);
		});

		test('inserts terminal MCP choices without submitting when draft text follows the cursor', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				getRuntimeSlashCommands: async () => [{
					name: 'mcp',
					description: 'Manage MCP servers',
					kind: 'builtin',
					allowDuringAgentExecution: false,
					input: { hint: '[list]', choices: [{ name: 'list', description: 'List MCP servers' }] },
				}],
				getSessionCustomizations: async () => [],
			});

			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage,
				channel: session,
				text: `/mLet's go`,
				offset: '/m'.length,
			}, { session, chat: undefined }, CancellationToken.None);

			assert.deepStrictEqual(items.map(item => ({
				insertText: item.insertText,
				rangeStart: item.rangeStart,
				rangeEnd: item.rangeEnd,
				submitOnAccept: item.attachment._meta?.submitOnAccept === true,
			})), [
				{ insertText: '/mcp ', rangeStart: 0, rangeEnd: 2, submitOnAccept: false },
				{ insertText: '/mcp list ', rangeStart: 0, rangeEnd: 2, submitOnAccept: false },
			]);
		});

		test('includes a bare command item when a choice has an empty name', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [
					{ name: 'toggle', description: 'Toggle a feature on or off', kind: 'builtin', allowDuringAgentExecution: true, input: { hint: '', choices: [{ name: '', description: 'Show the current state' }, { name: 'on', description: 'Turn on' }, { name: 'off', description: 'Turn off' }] } },
				],
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/t', offset: 2,
			}, { session, chat: undefined }, CancellationToken.None);
			// A choice with an empty name produces the bare command alongside the other options.
			assert.deepStrictEqual(items.map(i => i.insertText), ['/toggle ', '/toggle off ', '/toggle on ']);
		});

		test('surfaces the free-text hint as an argument hint when there are no choices', async () => {
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [
					{ name: 'toggle', description: 'Toggle a feature on or off', kind: 'builtin', allowDuringAgentExecution: true, input: { hint: '[on|off]' } },
				],
				getSessionCustomizations: async () => [],
			});
			const items = await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: session, text: '/t', offset: 2,
			}, { session, chat: undefined }, CancellationToken.None);
			// Without structured choices, the free-text hint is not expanded into options; it is surfaced as an argument hint on a single item.
			assert.deepStrictEqual(items.map(item => ({ insertText: item.insertText, meta: item.attachment?._meta })), [
				{ insertText: '/toggle ', meta: { command: 'toggle', description: 'Toggle a feature on or off', argumentHint: '[on|off]' } },
			]);
		});

		test('passes raw session id to runtime command listing', async () => {
			let seen: string | undefined;
			const gated = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async (id: string) => {
					seen = id;
					return [{ name: 'focus', kind: 'builtin', description: 'Focus', allowDuringAgentExecution: true }];
				},
				getSessionCustomizations: async () => [],
			});
			await gated.provideCompletionItems({
				kind: CompletionItemKind.UserMessage, channel: 'copilotcli:/abc', text: '/f', offset: 2,
			}, { session: 'copilotcli:/abc', chat: undefined }, CancellationToken.None);
			assert.strictEqual(seen, 'abc');
		});
	});

	suite('runtime skill completions', () => {
		const session = 'copilotcli:/abc';

		type SkillOptions = Pick<SkillCustomization, 'disableUserInvocation' | 'enabled'>;

		function skill(name: string, description?: string, options?: SkillOptions): SkillCustomization {
			return {
				type: CustomizationType.Skill,
				id: `file:///skills/${name}/SKILL.md`,
				uri: `file:///skills/${name}/SKILL.md`,
				name,
				...(description !== undefined ? { description } : {}),
				...options,
			};
		}

		function plugin(name: string, children?: readonly SkillCustomization[], enabled = true): PluginCustomization {
			return {
				type: CustomizationType.Plugin,
				id: `file:///plugins/${name}`,
				uri: `file:///plugins/${name}`,
				name,
				...(enabled ? {} : {
					// TODO: Step 2 selects the persisted enablement scope.
					enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
				}),
				load: { kind: CustomizationLoadStatus.Loaded },
				...(children ? { children: [...children] } : {}),
			};
		}

		function syncedPlugin(name: string, children?: readonly SkillCustomization[], enabled = true): PluginCustomization {
			return {
				...plugin(name, children, enabled),
				id: `${SYNCED_CUSTOMIZATION_SCHEME}:/plugins/${name}`,
				uri: `${SYNCED_CUSTOMIZATION_SCHEME}:/plugins/${name}`,
			};
		}

		function createProvider(runtimeCommands: readonly ICopilotRuntimeSlashCommandInfo[], customizations: readonly Customization[] = [], mcpSkillCommandNames: readonly string[] = []): CopilotSlashCommandCompletionProvider {
			return new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => runtimeCommands,
				getMcpSkillCommandNames: () => new Set(mcpSkillCommandNames),
				getSessionCustomizations: async () => customizations,
			});
		}

		async function run(provider: CopilotSlashCommandCompletionProvider, text: string, offset = text.length) {
			return provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: session, text, offset }, { session, chat: undefined }, CancellationToken.None);
		}

		test('includes runtime skills that are not known local skills', async () => {
			const provider = createProvider([
				{ name: 'my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true },
			]);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(i => ({
				insertText: i.insertText,
				isSkill: i.attachment?._meta?.isSkill,
			})), [{ insertText: '/my-skill ', isSkill: true }]);
		});

		test('excludes runtime skills that match a known plugin skill (with plugin prefix)', async () => {
			const provider = createProvider(
				[{ name: 'my-plugin:my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[plugin('my-plugin', [skill('my-skill')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('excludes runtime skills that match a published plugin skill without waiting for the session to resolve them', async () => {
			const resolving = new DeferredPromise<readonly Customization[]>();
			const provider = new CopilotSlashCommandCompletionProvider('copilotcli', {
				isRubberDuckEnabled: () => true,
				getRuntimeSlashCommands: async () => [{ name: 'my-plugin:my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				getSessionCustomizations: () => resolving.p,
			});

			const items = await raceTimeout(provider.provideCompletionItems({ kind: CompletionItemKind.UserMessage, channel: session, text: '/', offset: 1 }, { session, chat: undefined, customizations: [plugin('my-plugin', [skill('my-skill')])] }, CancellationToken.None), 1000);
			resolving.complete([]);

			assert.deepStrictEqual(items && runtimeOnly(items), []);
		});

		test('excludes runtime skills that match a known plugin skill with the same name (no prefix)', async () => {
			const provider = createProvider(
				[{ name: 'monitor-pr', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[plugin('monitor-pr', [skill('monitor-pr')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('excludes runtime skills that match a known synced plugin skill (no prefix)', async () => {
			const provider = createProvider(
				[{ name: 'monitor-pr', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[syncedPlugin('skills-bundle', [skill('monitor-pr')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('excludes prefixed synced-bundle runtime skills (real runtime shape)', async () => {
			// The CLI namespaces a bundled skill as `<bundleName>:<skill>`, while the
			// generic provider lists it bare — so the prefixed runtime item is a
			// duplicate and must be dropped.
			const provider = createProvider(
				[{ name: 'VS Code Synced Data:update-pr', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[syncedPlugin('VS Code Synced Data', [skill('update-pr')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('keeps a prefixed synced-bundle skill whose bare name is a config action', async () => {
			// Bare `/plan` is a config action, so it would not reach the bundled
			// `plan` skill; the prefixed item is kept so the skill stays reachable.
			const provider = createProvider(
				[{ name: 'VS Code Synced Data:plan', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[syncedPlugin('VS Code Synced Data', [skill('plan')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/VS Code Synced Data:plan ']);
		});

		test('keeps a prefixed synced-bundle skill whose bare name collides with a non-skill runtime command', async () => {
			// Bare `/triage` would hit the built-in command, so the bundled skill is
			// only reachable via the qualified name — keep it.
			const provider = createProvider(
				[
					{ name: 'triage', description: 'Built-in', kind: 'builtin', allowDuringAgentExecution: true },
					{ name: 'VS Code Synced Data:triage', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true },
				],
				[syncedPlugin('VS Code Synced Data', [skill('triage')])],
			);
			const items = await run(provider, '/');
			assert.ok(runtimeOnly(items).some(i => i.insertText === '/VS Code Synced Data:triage '), 'bundled triage skill should remain reachable');
		});

		test('does not strip real (non-synced) plugin prefixes when a synced bundle is present', async () => {
			// A real plugin skill is known as `my-plugin:my-skill`; the synced-prefix
			// strip must not apply to it. It is dropped only via the exact match.
			const provider = createProvider(
				[{ name: 'my-plugin:my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[syncedPlugin('VS Code Synced Data', [skill('update-pr')]), plugin('my-plugin', [skill('my-skill')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('includes runtime skills whose name differs from the prefixed known skill candidate', async () => {
			// A non-synced plugin skill is known as `my-plugin:my-skill`, so a bare `my-skill` runtime skill is still surfaced.
			const provider = createProvider(
				[{ name: 'my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[plugin('my-plugin', [skill('my-skill')])],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/my-skill ']);
		});

		test('does not reintroduce skills inside disabled containers', async () => {
			const provider = createProvider(
				[{ name: 'my-plugin:my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[plugin('my-plugin', [skill('my-skill')], false)],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items), []);
		});

		test('does not reintroduce user-disabled and disabled skill children', async () => {
			const provider = createProvider(
				[
					{ name: 'MY-PLUGIN:USER-DISABLED', aliases: ['hidden-alias'], description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'my-plugin:disabled', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'runtime-only', description: 'Runtime-only skill', kind: 'skill', allowDuringAgentExecution: true },
				],
				[plugin('my-plugin', [
					skill('user-disabled', undefined, { disableUserInvocation: true }),
					skill('disabled', undefined, { enabled: false }),
				])],
			);

			const names = async (text: string) => runtimeOnly(await run(provider, text)).map(item => item.insertText);
			assert.deepStrictEqual({
				leading: await names('/'),
				inline: await names('use /'),
				hiddenAlias: await names('/hidden-alias'),
			}, {
				leading: ['/runtime-only '],
				inline: ['/runtime-only '],
				hiddenAlias: [],
			});
		});

		test('does not reintroduce hidden synced skills when their bare names are reserved', async () => {
			const provider = createProvider(
				[
					{ name: 'VS Code Synced Data:plan', description: 'Hidden skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'VS Code Synced Data:triage', description: 'Hidden skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'VS Code Synced Data:disabled', description: 'Disabled skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'Disabled Bundle:skill', description: 'Disabled plugin skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'triage', description: 'Built-in command', kind: 'builtin', allowDuringAgentExecution: true },
					{ name: 'VS Code Synced Data:runtime-only', description: 'Runtime-only skill', kind: 'skill', allowDuringAgentExecution: true },
				],
				[
					syncedPlugin('VS Code Synced Data', [
						skill('plan', undefined, { disableUserInvocation: true }),
						skill('triage', undefined, { disableUserInvocation: true }),
						skill('disabled', undefined, { enabled: false }),
					]),
					syncedPlugin('Disabled Bundle', [skill('skill')], false),
				],
			);
			assert.deepStrictEqual(runtimeOnly(await run(provider, '/')).map(item => item.insertText), [
				'/triage ',
				'/VS Code Synced Data:runtime-only ',
			]);
		});

		test('does not reintroduce a disambiguated hidden plugin-root skill', async () => {
			const provider = createProvider(
				[
					{ name: 'review', description: 'Hidden skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'review:review', description: 'Hidden skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'other:review', description: 'Another skill', kind: 'skill', allowDuringAgentExecution: true },
				],
				[plugin('review', [skill('review', undefined, { disableUserInvocation: true })])],
			);
			assert.deepStrictEqual(runtimeOnly(await run(provider, '/')).map(item => item.insertText), ['/other:review ']);
		});

		test('keeps non-skill commands whose names match hidden skills', async () => {
			const provider = createProvider(
				[{ name: 'review', description: 'Built-in command', kind: 'builtin', allowDuringAgentExecution: true }],
				[plugin('review', [skill('review', undefined, { disableUserInvocation: true })])],
			);
			assert.deepStrictEqual(runtimeOnly(await run(provider, '/')).map(item => item.insertText), ['/review ']);
		});

		test('hides internal MCP skill commands and excludes MCP skills from management arguments', async () => {
			const server = (name: string, children: SkillCustomization[], enabled = true): McpServerCustomization => ({
				type: CustomizationType.McpServer, id: `mcp:${name}`, uri: `mcp-config:/${name}`, name, children,
				state: { kind: McpServerStatus.Ready }, enablement: [{ kind: CustomizationEnablementKind.Session, enabled }],
			});
			const customizations: Customization[] = [
				server('top', [
					skill('top:friendly'),
					skill('top:disabled', undefined, { enabled: false }),
					skill('top:hidden', undefined, { disableUserInvocation: true }),
					skill('top:fallback'),
				]),
				{ ...plugin('plugin'), children: [server('nested', [skill('nested:skill')])] },
				server('disabled', [skill('disabled:skill')], false),
				{ ...plugin('disabled-plugin', undefined, false), children: [server('disabled-parent', [skill('disabled-parent:skill')])] },
			];
			const internalNames = ['mcp1:server:friendly', 'mcp1:server:disabled', 'mcp1:server:hidden', 'opaque-runtime-command', 'mcp1:nested:skill', 'mcp1:disabled:skill', 'mcp1:disabled-parent:skill'];
			const provider = createProvider([...internalNames, 'runtime-only'].map(name => ({ name, kind: 'skill' as const, description: '', allowDuringAgentExecution: true })), customizations, internalNames);

			assert.deepStrictEqual({
				commands: runtimeOnly(await run(provider, '/')).map(item => item.insertText),
				info: (await run(provider, '/skills info ')).map(item => item.insertText),
				toggle: runtimeOnly(await run(provider, '/skills disable ')).map(item => item.insertText),
			}, {
				commands: ['/runtime-only '],
				info: [],
				toggle: [],
			});
		});

		test('hides known internal MCP commands and aliases even before customization publication', async () => {
			const provider = createProvider([
				{ name: 'mcp1:server:skill', description: '', kind: 'skill', allowDuringAgentExecution: true },
				{ name: 'runtime-alias', aliases: ['OPAQUE-RUNTIME-COMMAND'], description: '', kind: 'skill', allowDuringAgentExecution: true },
				{ name: 'runtime-only', description: '', kind: 'skill', allowDuringAgentExecution: true },
			], [], ['mcp1:server:skill', 'opaque-runtime-command']);
			assert.deepStrictEqual({
				leading: runtimeOnly(await run(provider, '/')).map(item => item.insertText),
				inline: (await run(provider, 'Use /')).map(item => item.insertText),
				explicit: runtimeOnly(await run(provider, '/mcp1:')).map(item => item.insertText),
			}, { leading: ['/runtime-only '], inline: ['/runtime-only '], explicit: [] });
		});

		test('keeps runtime skills when MCP servers publish no skill children', async () => {
			const mcpServer: Customization = {
				type: CustomizationType.McpServer,
				id: 'file:///mcp/my-skill',
				uri: 'file:///mcp/my-skill',
				name: 'my-skill',
				state: { kind: McpServerStatus.Ready },
			};
			const provider = createProvider(
				[{ name: 'my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true }],
				[mcpServer],
			);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/my-skill ']);
		});

		test('surfaces the skill prompt hint as an argument hint', async () => {
			const provider = createProvider([
				{ name: 'my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true, input: { hint: 'do stuff' } },
			]);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(item => ({ insertText: item.insertText, type: item.attachment?.type, meta: item.attachment?._meta })), [
				{
					insertText: '/my-skill ',
					type: MessageAttachmentKind.Simple,
					meta: {
						command: 'my-skill',
						isSkill: true,
						description: 'Runtime skill',
						argumentHint: 'do stuff',
					},
				},
			]);
		});

		test('does not expand a skill hint into option items', async () => {
			const provider = createProvider([
				{ name: 'toggle-skill', description: 'Toggle skill', kind: 'skill', allowDuringAgentExecution: true, input: { hint: '[on|off]' } },
			]);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/toggle-skill ']);
		});

		test('surfaces runtime skills alongside builtins for a leading slash', async () => {
			const provider = createProvider([
				{ name: 'compact', description: 'Runtime compact', kind: 'builtin', allowDuringAgentExecution: true },
				{ name: 'alpha-skill', description: 'Alpha skill', kind: 'skill', allowDuringAgentExecution: true },
			]);
			const items = await run(provider, '/');
			assert.deepStrictEqual(runtimeOnly(items).map(i => i.insertText), ['/compact ', '/alpha-skill '].sort());
		});

		test('returns only runtime skills for an in-message slash token', async () => {
			const provider = createProvider([
				{ name: 'plan', description: 'Runtime plan', kind: 'builtin', allowDuringAgentExecution: true, input: { hint: 'task' } },
				{ name: 'runtime-only', description: 'Client command', kind: 'client', allowDuringAgentExecution: true },
				{ name: 'my-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true },
			]);
			const items = await run(provider, 'use /');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/my-skill ']);
		});

		test('excludes known skills even for an in-message slash token', async () => {
			const provider = createProvider(
				[
					{ name: 'my-plugin:my-skill', description: 'Known skill', kind: 'skill', allowDuringAgentExecution: true },
					{ name: 'other-skill', description: 'Runtime skill', kind: 'skill', allowDuringAgentExecution: true },
				],
				[plugin('my-plugin', [skill('my-skill')])],
			);
			const items = await run(provider, 'use /');
			assert.deepStrictEqual(items.map(i => i.insertText), ['/other-skill ']);
		});
	});
});
