/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { CopilotConnectorConnectionStatus, ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { CopilotConnectorSuggestionService, ICopilotConnectorSuggestionService } from '../../../browser/aiCustomization/copilotConnectorSuggestionService.js';
import { CopilotConnectorToolsContribution, ListConnectorsTool, SuggestConnectorTool } from '../../../browser/aiCustomization/copilotConnectorTools.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { ChatPermissionLevel } from '../../../common/constants.js';
import { IChatModel, IChatRequestModel } from '../../../common/model/chatModel.js';
import { CopilotConnectorToolId } from '../../../common/tools/copilotConnectorToolIds.js';
import { ILanguageModelToolsService, IToolData, IToolResult } from '../../../common/tools/languageModelToolsService.js';

function connector(name: string, displayName: string, connectionStatus: CopilotConnectorConnectionStatus, description = `${displayName} for Copilot`): ICopilotConnector {
	return { name, displayName, description, connectionStatus, tags: [], keywords: [], capabilities: [], representativeQueries: [], scopes: [], mcpServers: [] };
}

class TestConnectorsService extends mock<ICopilotConnectorsService>() {
	readonly connectCalls: string[] = [];
	connectError: Error | undefined;
	override readonly connectionStateKnown = true;
	override readonly authorizationRequired = false;
	override readonly account = { providerId: 'github', accountName: 'octocat', enterprise: false };

	constructor(private readonly catalog: readonly ICopilotConnector[]) {
		super();
	}

	override async getConnectors(): Promise<readonly ICopilotConnector[]> {
		return this.catalog;
	}

	override async connect(name: string): Promise<void> {
		this.connectCalls.push(name);
		if (this.connectError) {
			throw this.connectError;
		}
	}
}

/** Reports the connectors setting as managed by policy when `policyValue` is set. */
class PolicyConfigurationService extends TestConfigurationService {
	constructor(private readonly policyValue: boolean | undefined, connectorsEnabled = policyValue ?? true) {
		super({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: connectorsEnabled });
	}

	override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
		const inspected = super.inspect<T>(key, overrides);
		return key === CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled && this.policyValue !== undefined
			? { ...inspected, policyValue: this.policyValue as T }
			: inspected;
	}
}

function chatServiceWithPermissionLevel(permissionLevel: ChatPermissionLevel | undefined): IChatService {
	const request = new class extends mock<IChatRequestModel>() {
		override readonly modeInfo = { kind: undefined, isBuiltin: true, modeInstructions: undefined, telemetryModeId: undefined, applyCodeBlockSuggestionId: undefined, permissionLevel };
	};
	const model = new class extends mock<IChatModel>() {
		override getRequests(): IChatRequestModel[] {
			return [request];
		}
	};
	return new class extends mock<IChatService>() {
		override getSession(): IChatModel {
			return model;
		}
	};
}

suite('CopilotConnectorTools', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const chat = URI.parse('agent-host-copilotcli:/session-1');
	const subagentChat = URI.parse('agent-host-copilotcli:/session-1#subagent-1');
	const otherSession = URI.parse('agent-host-copilotcli:/session-2');
	const slackIcon = URI.parse('https://example.com/slack.png');
	const catalog = [
		{ ...connector('githubcopilotslackmcp', 'Slack', 'not_connected', 'Search and send Slack messages.'), icon: slackIcon },
		connector('workiqmcp', 'Work IQ', 'connected', 'Read and draft Microsoft 365 email and calendar.'),
		connector('githubcopilotnotionmcp', 'Notion', 'not_connected'),
		connector('githubcopilotlinearmcp', 'Linear', 'pending'),
		connector('githubcopilotfigmamcp', 'Figma', 'error'),
	];

	function createFixture(options: { readonly policyValue?: boolean; readonly permissionLevel?: ChatPermissionLevel } = {}) {
		const connectors = new TestConnectorsService(catalog);
		const configuration = new PolicyConfigurationService(options.policyValue);
		const suggestions = disposables.add(new CopilotConnectorSuggestionService(disposables.add(new InMemoryStorageService())));
		const list = new ListConnectorsTool(connectors, suggestions, configuration);
		const suggest = new SuggestConnectorTool(connectors, suggestions, configuration, chatServiceWithPermissionLevel(options.permissionLevel), NullTelemetryService);
		let callId = 0;

		const listConnectors = async (parameters: Record<string, unknown> = {}, inChat = chat) => {
			const result = await list.invoke({ callId: 'list', toolId: CopilotConnectorToolId.List, parameters, context: { sessionResource: inChat }, originatingChatResource: inChat }, async () => 0, { report() { } }, CancellationToken.None);
			return JSON.parse(textOf(result));
		};

		/** Prepares a suggestion, picks `button` when a card is shown, and returns what the user and the agent see. */
		const suggestConnector = async (parameters: Record<string, unknown>, button?: string, inChat = chat) => {
			const toolCallId = `suggest-${++callId}`;
			const prepared = await suggest.prepareToolInvocation({ parameters, toolCallId, chatSessionResource: inChat, originatingChatResource: inChat }, CancellationToken.None);
			const confirmation = prepared.confirmationMessages;
			const result = await suggest.invoke({
				callId: toolCallId,
				toolId: CopilotConnectorToolId.Suggest,
				parameters,
				context: { sessionResource: inChat },
				originatingChatResource: inChat,
				selectedCustomButton: confirmation ? button : undefined,
			}, async () => 0, { report() { } }, CancellationToken.None);
			const { outcome, reason } = JSON.parse(textOf(result));
			return {
				card: confirmation && {
					title: confirmation.title,
					message: typeof confirmation.message === 'string' ? confirmation.message : confirmation.message?.value,
					options: confirmation.customOptions?.map(option => `${option.id}:${option.kind}`),
					connector: prepared.toolSpecificData,
				},
				outcome,
				...(reason ? { reason } : {}),
			};
		};

		return { connectors, listConnectors, suggestConnector };
	}

	function textOf(result: IToolResult): string {
		const part = result.content[0];
		return part.kind === 'text' ? part.value : '';
	}

	test('lists each connector with its connection state and whether it can be suggested', async () => {
		const fixture = createFixture();
		await fixture.suggestConnector({ connector: 'Notion', reason: 'I can save these notes to Notion.' }, 'dontSuggestAgain');
		await fixture.suggestConnector({ connector: 'Figma', reason: 'I can read the design.' }, 'notNow');

		assert.deepStrictEqual({
			all: (await fixture.listConnectors()).connectors.map((c: { name: string; connection: string; canSuggest: boolean; cannotSuggestReason?: string }) => [c.name, c.connection, c.canSuggest, c.cannotSuggestReason]),
			subagentChat: (await fixture.listConnectors({}, subagentChat)).connectors.map((c: { name: string; canSuggest: boolean }) => [c.name, c.canSuggest]),
			otherSession: (await fixture.listConnectors({}, otherSession)).connectors.map((c: { name: string; canSuggest: boolean }) => [c.name, c.canSuggest]),
			query: (await fixture.listConnectors({ query: 'EMAIL calendar' })).connectors.map((c: { name: string }) => c.name),
		}, {
			all: [
				['githubcopilotslackmcp', 'not_connected', true, undefined],
				['workiqmcp', 'connected', false, 'connected'],
				['githubcopilotnotionmcp', 'not_connected', false, 'declinedByUser'],
				['githubcopilotlinearmcp', 'pending', false, 'connectionPending'],
				['githubcopilotfigmamcp', 'error', false, 'alreadySuggested'],
			],
			subagentChat: [
				['githubcopilotslackmcp', true],
				['workiqmcp', false],
				['githubcopilotnotionmcp', false],
				['githubcopilotlinearmcp', false],
				['githubcopilotfigmamcp', false],
			],
			otherSession: [
				['githubcopilotslackmcp', true],
				['workiqmcp', false],
				['githubcopilotnotionmcp', false],
				['githubcopilotlinearmcp', false],
				['githubcopilotfigmamcp', true],
			],
			query: ['workiqmcp'],
		});
	});

	test('shows a card with the agent\'s reason and reports the user\'s choice', async () => {
		const fixture = createFixture();
		const reason = 'I can send this *summary* to Alex on Slack for you.';

		assert.deepStrictEqual({
			connect: await fixture.suggestConnector({ connector: 'githubcopilotslackmcp', reason }, 'connect'),
			notNow: await fixture.suggestConnector({ connector: 'notion', reason: 'I can save the notes.' }, 'notNow'),
			reconnect: (await fixture.suggestConnector({ connector: 'Figma', reason: 'I can read the design.' }, 'dontSuggestAgain')).card?.title,
			connectCalls: fixture.connectors.connectCalls,
		}, {
			connect: {
				card: {
					title: 'Connect Slack?',
					message: 'I can send this \\*summary\\* to Alex on Slack for you\\.',
					options: ['connect:approve', 'notNow:deny', 'dontSuggestAgain:deny'],
					connector: { kind: 'connectorSuggestion', displayName: 'Slack', description: 'Search and send Slack messages.', icon: slackIcon, reason },
				},
				outcome: 'connected',
			},
			notNow: {
				card: {
					title: 'Connect Notion?',
					message: 'I can save the notes\\.',
					options: ['connect:approve', 'notNow:deny', 'dontSuggestAgain:deny'],
					connector: { kind: 'connectorSuggestion', displayName: 'Notion', description: 'Notion for Copilot', icon: undefined, reason: 'I can save the notes.' },
				},
				outcome: 'notNow',
			},
			reconnect: 'Reconnect Figma?',
			connectCalls: ['githubcopilotslackmcp'],
		});
	});

	test('reports a failed connection to the agent', async () => {
		const fixture = createFixture();
		fixture.connectors.connectError = new Error('Authorization for Slack was declined.');

		assert.deepStrictEqual(
			(await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, 'connect')).outcome,
			'connectFailed',
		);
	});

	test('does not show a card when the connector cannot be suggested', async () => {
		const fixture = createFixture();
		await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, 'notNow');

		assert.deepStrictEqual({
			connected: await fixture.suggestConnector({ connector: 'Work IQ', reason: 'I can read your email.' }),
			pending: await fixture.suggestConnector({ connector: 'Linear', reason: 'I can file the issue.' }),
			alreadySuggested: await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, undefined, subagentChat),
			unknown: await fixture.suggestConnector({ connector: 'Gmail', reason: 'I can read your email.' }),
			missingReason: await fixture.suggestConnector({ connector: 'Notion', reason: ' ' }),
			autopilot: await createFixture({ permissionLevel: ChatPermissionLevel.Autopilot }).suggestConnector({ connector: 'Notion', reason: 'I can save the notes.' }),
			policy: await createFixture({ policyValue: false }).suggestConnector({ connector: 'Notion', reason: 'I can save the notes.' }),
		}, {
			connected: { card: undefined, outcome: 'notShown', reason: 'connected' },
			pending: { card: undefined, outcome: 'notShown', reason: 'connectionPending' },
			alreadySuggested: { card: undefined, outcome: 'notShown', reason: 'alreadySuggested' },
			unknown: { card: undefined, outcome: 'notShown', reason: 'unknownConnector' },
			missingReason: { card: undefined, outcome: 'notShown', reason: 'missingReason' },
			autopilot: { card: undefined, outcome: 'notShown', reason: 'autopilot' },
			policy: { card: undefined, outcome: 'notShown', reason: 'disabledByPolicy' },
		});
	});

	test('registers the tools only while suggestions are enabled and connectors are enabled or disabled by policy', () => {
		const registered = (options: { readonly suggestions: boolean; readonly connectors: boolean; readonly policyValue?: boolean }) => {
			const configuration = new PolicyConfigurationService(options.policyValue, options.connectors);
			disposables.add(toDisposable(() => configuration.onDidChangeConfigurationEmitter.dispose()));
			const tools = new Set<string>();
			const toolsService = new class extends mock<ILanguageModelToolsService>() {
				override registerTool(data: IToolData) {
					tools.add(data.id);
					return toDisposable(() => tools.delete(data.id));
				}
			};
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IConfigurationService, configuration);
			instantiationService.stub(ICopilotConnectorsService, new TestConnectorsService(catalog));
			instantiationService.stub(ICopilotConnectorSuggestionService, disposables.add(new CopilotConnectorSuggestionService(disposables.add(new InMemoryStorageService()))));
			instantiationService.stub(IChatService, chatServiceWithPermissionLevel(undefined));
			instantiationService.stub(ITelemetryService, NullTelemetryService);
			disposables.add(new CopilotConnectorToolsContribution(configuration, toolsService, instantiationService));

			const key = CustomizationMarketplaceConfiguration.CopilotConnectorSuggestionsEnabled;
			const before = [...tools];
			configuration.setUserConfiguration(key, options.suggestions);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: section => section === key,
			});
			return { before, after: [...tools] };
		};

		const both = [CopilotConnectorToolId.List, CopilotConnectorToolId.Suggest];
		assert.deepStrictEqual({
			enabled: registered({ suggestions: true, connectors: true }),
			suggestionsDisabled: registered({ suggestions: false, connectors: true }),
			connectorsDisabled: registered({ suggestions: true, connectors: false }),
			connectorsDisabledByPolicy: registered({ suggestions: true, connectors: false, policyValue: false }),
		}, {
			enabled: { before: [], after: both },
			suggestionsDisabled: { before: [], after: [] },
			connectorsDisabled: { before: [], after: [] },
			connectorsDisabledByPolicy: { before: [], after: both },
		});
	});
});
