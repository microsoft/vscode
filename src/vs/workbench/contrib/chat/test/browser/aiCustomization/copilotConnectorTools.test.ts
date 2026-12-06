/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationOverrides, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { McpServerStatus } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IAgentHostCustomizationService } from '../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { CopilotConnectorConnectionStatus, ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { CopilotConnectorSuggestionService, ICopilotConnectorSuggestionService } from '../../../browser/aiCustomization/copilotConnectorSuggestionService.js';
import { CopilotConnectorToolsContribution, ListConnectorsTool, SuggestConnectorTool } from '../../../browser/aiCustomization/copilotConnectorTools.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { AuthenticationSession } from '../../../../../services/authentication/common/authentication.js';
import { ChatRequestQueueKind, ChatSendResult, IChatSendRequestOptions, IChatService } from '../../../common/chatService/chatService.js';
import { ChatPermissionLevel } from '../../../common/constants.js';
import { IChatModel, IChatRequestModel, IChatResponseModel } from '../../../common/model/chatModel.js';
import { CopilotConnectorToolId } from '../../../common/tools/copilotConnectorToolIds.js';
import { ILanguageModelToolsService, IPreparedToolInvocation, IToolData, IToolImpl, IToolResult } from '../../../common/tools/languageModelToolsService.js';

type IAgentHostMcpServer = ReturnType<IAgentHostCustomizationService['getMcpServers']>[number];

function connector(name: string, displayName: string, connectionStatus: CopilotConnectorConnectionStatus, description = `${displayName} for Copilot`): ICopilotConnector {
	return { name, displayName, description, connectionStatus, tags: [], keywords: [], capabilities: [], representativeQueries: [], scopes: [], mcpServers: [] };
}

class TestConnectorsService extends mock<ICopilotConnectorsService>() {
	readonly connectCalls: string[] = [];
	connectError: Error | undefined;
	override readonly connectionStateKnown = true;
	override readonly authorizationRequired = false;
	override readonly account = { providerId: 'github', accountName: 'octocat', enterprise: false };
	override readonly connectors: readonly ICopilotConnector[];

	constructor(private readonly catalog: readonly ICopilotConnector[]) {
		super();
		this.connectors = catalog;
	}

	override async getConnectors(): Promise<readonly ICopilotConnector[]> {
		return this.catalog;
	}

	override async authorize(): Promise<AuthenticationSession> {
		return { id: 'session', accessToken: 'token', account: { id: 'octocat', label: 'octocat' }, scopes: [] };
	}

	override async connect(name: string): Promise<void> {
		this.connectCalls.push(name);
		if (this.connectError) {
			throw this.connectError;
		}
	}
}

/** Records the connector suggestion events the tools log. */
class RecordingTelemetryService extends mock<ITelemetryService>() {
	readonly events: unknown[] = [];
	override publicLog2(eventName: string, data?: unknown): void {
		if (eventName === 'copilotConnectors.suggestion') {
			this.events.push(data);
		}
	}
}

/** Reports the MCP servers the agent host publishes for each session. */
class TestCustomizationService extends mock<IAgentHostCustomizationService>() {
	readonly servers = new Map<string, readonly IAgentHostMcpServer[]>();

	override getMcpServers(sessionResource: URI): readonly IAgentHostMcpServer[] {
		return this.servers.get(sessionResource.toString()) ?? [];
	}
}

function connectorMcpServer(connectorName: string, status: McpServerStatus, authenticating = false): IAgentHostMcpServer {
	return new class extends mock<IAgentHostMcpServer>() {
		override readonly connectorName = connectorName;
		override readonly enabled = true;
		override readonly status = status;
		override readonly authenticating = authenticating;
	};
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

/**
 * A chat widget for the session whose picker is at `permissionLevel`, which the user can change during a request.
 * With `otherChat`, only another chat's widget exists, as the last focused one.
 */
function chatWidgetServiceWithLivePermissionLevel(permissionLevel: ChatPermissionLevel | undefined, otherChat = false): IChatWidgetService {
	const widget = upcastPartial<IChatWidget>({
		input: upcastPartial<IChatWidget['input']>({ currentModeInfo: upcastPartial<IChatWidget['input']['currentModeInfo']>({ permissionLevel }) }),
	});
	return new class extends mock<IChatWidgetService>() {
		override readonly lastFocusedWidget = widget;
		override getWidgetBySessionResource(): IChatWidget | undefined {
			return otherChat ? undefined : widget;
		}
	};
}

/** A chat whose last request stays in progress until `endTurn`, recording the requests sent to it. */
function chatServiceWithActiveTurn(options: { readonly canceled: boolean }) {
	const isIncomplete = observableValue('isIncomplete', true);
	const sent: { readonly message: string; readonly isSystemInitiated?: boolean; readonly label?: string; readonly modelId?: string; readonly queue?: ChatRequestQueueKind }[] = [];
	const request = new class extends mock<IChatRequestModel>() {
		override readonly modelId = 'claude-sonnet';
		override readonly response = new class extends mock<IChatResponseModel>() {
			override readonly isIncomplete = isIncomplete;
			override readonly isCanceled = options.canceled;
		};
	};
	const model = new class extends mock<IChatModel>() {
		override readonly lastRequest = request;
		override readonly onDidDispose = Event.None;
		override getRequests(): IChatRequestModel[] {
			return [request];
		}
		override getPendingRequests() {
			return [];
		}
	};
	const chatService = new class extends mock<IChatService>() {
		override getSession(): IChatModel {
			return model;
		}
		override async sendRequest(_resource: URI, message: string, sendOptions?: IChatSendRequestOptions): Promise<ChatSendResult> {
			sent.push({ message, isSystemInitiated: sendOptions?.isSystemInitiated, label: sendOptions?.systemInitiatedLabel, modelId: sendOptions?.userSelectedModelId, queue: sendOptions?.queue });
			return { kind: 'rejected', reason: 'test' };
		}
	};
	return { chatService, sent, endTurn: () => isIncomplete.set(false, undefined) };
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
		connector('githubcopilotmicrosoftlearnmcp', 'Microsoft Learn Docs', 'not_connected'),
		connector('githubcopilotmicrosoftlearnsamplesmcp', 'Microsoft Learn Samples', 'not_connected'),
	];

	function createFixture(options: { readonly catalog?: readonly ICopilotConnector[]; readonly policyValue?: boolean; readonly permissionLevel?: ChatPermissionLevel; readonly livePermissionLevel?: ChatPermissionLevel; readonly otherChatPermissionLevel?: ChatPermissionLevel; readonly chatService?: IChatService } = {}) {
		const connectors = new TestConnectorsService(options.catalog ?? catalog);
		const configuration = new PolicyConfigurationService(options.policyValue);
		const suggestions = disposables.add(new CopilotConnectorSuggestionService(disposables.add(new InMemoryStorageService())));
		const customization = new TestCustomizationService();
		const list = new ListConnectorsTool(connectors, suggestions, configuration, customization);
		const chatWidgetService = options.otherChatPermissionLevel !== undefined
			? chatWidgetServiceWithLivePermissionLevel(options.otherChatPermissionLevel, true)
			: chatWidgetServiceWithLivePermissionLevel(options.livePermissionLevel);
		const telemetry = new RecordingTelemetryService();
		const suggest = disposables.add(new SuggestConnectorTool(connectors, suggestions, configuration, options.chatService ?? chatServiceWithPermissionLevel(options.permissionLevel), chatWidgetService, telemetry, customization));
		let callId = 0;

		const listConnectors = async (parameters: Record<string, unknown> = {}, inChat = chat) => {
			const result = await list.invoke({ callId: 'list', toolId: CopilotConnectorToolId.List, parameters, context: { sessionResource: inChat }, originatingChatResource: inChat }, async () => 0, { report() { } }, CancellationToken.None);
			return JSON.parse(textOf(result));
		};

		const prepare = (parameters: Record<string, unknown>, toolCallId: string, inChat = chat, token = CancellationToken.None) =>
			suggest.prepareToolInvocation({ parameters, toolCallId, chatSessionResource: inChat, originatingChatResource: inChat }, token);

		/** Invokes a prepared call with the user's `button` on its card, forwarding the card's data like the tools service. */
		const invoke = async (parameters: Record<string, unknown>, toolCallId: string, prepared: IPreparedToolInvocation, button?: string, inChat = chat) => {
			const result = await suggest.invoke({
				callId: toolCallId,
				toolId: CopilotConnectorToolId.Suggest,
				parameters,
				context: { sessionResource: inChat },
				originatingChatResource: inChat,
				toolSpecificData: prepared.toolSpecificData,
				selectedCustomButton: prepared.confirmationMessages ? button : undefined,
			}, async () => 0, { report() { } }, CancellationToken.None);
			return JSON.parse(textOf(result));
		};

		/** Prepares a suggestion, picks `button` when a card is shown, and returns what the user and the agent see. */
		const suggestConnector = async (parameters: Record<string, unknown>, button?: string, inChat = chat) => {
			const toolCallId = `suggest-${++callId}`;
			const prepared = await prepare(parameters, toolCallId, inChat);
			const confirmation = prepared.confirmationMessages;
			const { outcome, reason } = await invoke(parameters, toolCallId, prepared, button, inChat);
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

		return { connectors, customization, telemetry, listConnectors, prepare, invoke, suggestConnector };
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
				['githubcopilotmicrosoftlearnmcp', 'not_connected', true, undefined],
				['githubcopilotmicrosoftlearnsamplesmcp', 'not_connected', true, undefined],
			],
			subagentChat: [
				['githubcopilotslackmcp', true],
				['workiqmcp', false],
				['githubcopilotnotionmcp', false],
				['githubcopilotlinearmcp', false],
				['githubcopilotfigmamcp', false],
				['githubcopilotmicrosoftlearnmcp', true],
				['githubcopilotmicrosoftlearnsamplesmcp', true],
			],
			otherSession: [
				['githubcopilotslackmcp', true],
				['workiqmcp', false],
				['githubcopilotnotionmcp', false],
				['githubcopilotlinearmcp', false],
				['githubcopilotfigmamcp', true],
				['githubcopilotmicrosoftlearnmcp', true],
				['githubcopilotmicrosoftlearnsamplesmcp', true],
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
					connector: { kind: 'connectorSuggestion', name: 'githubcopilotslackmcp', displayName: 'Slack', description: 'Search and send Slack messages.', icon: slackIcon, reason },
				},
				outcome: 'connected',
			},
			notNow: {
				card: {
					title: 'Connect Notion?',
					message: 'I can save the notes\\.',
					options: ['connect:approve', 'notNow:deny', 'dontSuggestAgain:deny'],
					connector: { kind: 'connectorSuggestion', name: 'githubcopilotnotionmcp', displayName: 'Notion', description: 'Notion for Copilot', icon: undefined, reason: 'I can save the notes.' },
				},
				outcome: 'notNow',
			},
			reconnect: 'Reconnect Figma?',
			connectCalls: ['githubcopilotslackmcp'],
		});
	});

	test('shows one card when sibling agents suggest the same connector at once', async () => {
		const fixture = createFixture();
		const parameters = { connector: 'Slack', reason: 'I can post it.' };

		const prepared = await Promise.all([fixture.prepare(parameters, 'agent'), fixture.prepare(parameters, 'subagent', subagentChat)]);

		assert.deepStrictEqual(prepared.map(p => p.confirmationMessages?.title), ['Connect Slack?', undefined]);
	});

	test('applies the user\'s choice to the connector a card offered after its cached decision was evicted', async () => {
		const fixture = createFixture();
		const parameters = { connector: 'Slack', reason: 'I can post it.' };
		const prepared = await fixture.prepare(parameters, 'card');
		for (let i = 0; i < 60; i++) {
			await fixture.prepare({ connector: 'Gmail', reason: 'I can read your email.' }, `other-${i}`);
		}

		const { outcome } = await fixture.invoke(parameters, 'card', prepared, 'connect');

		assert.deepStrictEqual({ outcome, connectCalls: fixture.connectors.connectCalls }, { outcome: 'connected', connectCalls: ['githubcopilotslackmcp'] });
	});

	test('reports a failed connection to the agent', async () => {
		const fixture = createFixture();
		fixture.connectors.connectError = new Error('Authorization for Slack was declined.');

		assert.deepStrictEqual(
			(await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, 'connect')).outcome,
			'connectFailed',
		);
	});

	test('matches shortened or differently written connector names', async () => {
		const fixture = createFixture();
		const match = async (connector: string) => {
			const { card, outcome, reason } = await fixture.suggestConnector({ connector, reason: 'I can look this up.' });
			return card?.title ?? (outcome === 'notShown' ? reason : outcome);
		};

		assert.deepStrictEqual({
			differentlyWritten: await match('microsoft-learn docs'),
			uniquePrefix: await match('Line'),
			withoutSpaces: await match('workiq'),
			ambiguousPrefix: await match('Microsoft Learn'),
			shortPrefix: await match('Not'),
		}, {
			differentlyWritten: 'Connect Microsoft Learn Docs?',
			uniquePrefix: 'connectionPending',
			withoutSpaces: 'connected',
			ambiguousPrefix: 'ambiguousConnector',
			shortPrefix: 'unknownConnector',
		});
	});

	test('matches a display name regardless of case only when it names one connector', async () => {
		const fixture = createFixture({ catalog: [...catalog, connector('partnerslackmcp', 'Slack', 'not_connected')] });
		const suggest = async (name: string, toolCallId: string) => {
			const parameters = { connector: name, reason: 'I can post it.' };
			const prepared = await fixture.prepare(parameters, toolCallId);
			const { outcome, reason, message } = await fixture.invoke(parameters, toolCallId, prepared);
			return prepared.toolSpecificData?.kind === 'connectorSuggestion' ? prepared.toolSpecificData.name : { outcome, reason, message };
		};

		assert.deepStrictEqual({
			uniqueDisplayName: await suggest('NOTION', 'notion'),
			sharedDisplayName: await suggest('slack', 'slack'),
			catalogName: await suggest('partnerslackmcp', 'partner'),
		}, {
			uniqueDisplayName: 'githubcopilotnotionmcp',
			sharedDisplayName: {
				outcome: 'notShown',
				reason: 'ambiguousConnector',
				message: '"slack" matches several connectors: githubcopilotslackmcp (Slack), partnerslackmcp (Slack). Call suggestConnector again with the name of the one that helps.',
			},
			catalogName: 'partnerslackmcp',
		});
	});

	test('records each shown suggestion once: the user\'s choice and how long it took, or dismissed when the card got no choice', async () => {
		const chatWithTurn = chatServiceWithActiveTurn({ canceled: false });
		const fixture = createFixture({ chatService: chatWithTurn.chatService });
		const parameters = (connector: string) => ({ connector, reason: 'I can help with this.' });
		await fixture.suggestConnector(parameters('Slack'), 'notNow');
		await fixture.suggestConnector(parameters('Work IQ'));
		const stopped = disposables.add(new CancellationTokenSource());
		await fixture.prepare(parameters('Notion'), 'stopped', chat, stopped.token);
		stopped.cancel();
		await fixture.prepare(parameters('Figma'), 'turnEnded');
		chatWithTurn.endTurn();
		await timeout(0);

		assert.deepStrictEqual(fixture.telemetry.events.map(event => {
			const { choiceMs, durationMs, ...rest } = event as { choiceMs: number; durationMs: number };
			return { ...rest, hasDuration: durationMs >= 0, choiceMs: choiceMs >= 0 ? 'measured' : choiceMs };
		}), [
			{ outcome: 'notNow', notShownReason: undefined, connector: 'githubcopilotslackmcp', connectionStatus: 'not_connected', hasDuration: true, choiceMs: 'measured' },
			{ outcome: 'notShown', notShownReason: 'connected', connector: 'workiqmcp', connectionStatus: 'connected', hasDuration: true, choiceMs: -1 },
			{ outcome: 'dismissed', notShownReason: undefined, connector: 'githubcopilotnotionmcp', connectionStatus: 'not_connected', hasDuration: true, choiceMs: -1 },
			{ outcome: 'dismissed', notShownReason: undefined, connector: 'githubcopilotfigmamcp', connectionStatus: 'error', hasDuration: true, choiceMs: -1 },
		]);
	});

	test('continues the conversation with a notice once the turn that connected a connector ends', async () => {
		const connect = async (canceled: boolean) => {
			const chat = chatServiceWithActiveTurn({ canceled });
			const fixture = createFixture({ chatService: chat.chatService });
			const { outcome } = await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, 'connect');
			const sentDuringTurn = chat.sent.length;
			chat.endTurn();
			await timeout(0);
			return { outcome, sentDuringTurn, sentAfterTurn: chat.sent };
		};

		assert.deepStrictEqual({
			completed: await connect(false),
			stoppedByUser: await connect(true),
		}, {
			completed: {
				outcome: 'connected',
				sentDuringTurn: 0,
				sentAfterTurn: [{
					message: '<system_notification>\nSlack is now connected. If you have its tools now, continue with the previous request. Otherwise tell the user that its tools aren\'t available yet.\n</system_notification>',
					isSystemInitiated: true,
					label: 'Slack is now connected',
					modelId: 'claude-sonnet',
					queue: ChatRequestQueueKind.Queued,
				}],
			},
			stoppedByUser: { outcome: 'connected', sentDuringTurn: 0, sentAfterTurn: [] },
		});
	});

	test('shows a card only when the connector can be suggested', async () => {
		const fixture = createFixture();
		await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, 'notNow');

		assert.deepStrictEqual({
			connected: await fixture.suggestConnector({ connector: 'Work IQ', reason: 'I can read your email.' }),
			pending: await fixture.suggestConnector({ connector: 'Linear', reason: 'I can file the issue.' }),
			alreadySuggested: await fixture.suggestConnector({ connector: 'Slack', reason: 'I can post it.' }, undefined, subagentChat),
			unknown: await fixture.suggestConnector({ connector: 'Gmail', reason: 'I can read your email.' }),
			missingReason: await fixture.suggestConnector({ connector: 'Notion', reason: ' ' }),
			autopilot: await createFixture({ permissionLevel: ChatPermissionLevel.Autopilot }).suggestConnector({ connector: 'Notion', reason: 'I can save the notes.' }),
			switchedToAutopilot: await createFixture({ livePermissionLevel: ChatPermissionLevel.Autopilot }).suggestConnector({ connector: 'Notion', reason: 'I can save the notes.' }),
			otherChatInAutopilot: (await createFixture({ otherChatPermissionLevel: ChatPermissionLevel.Autopilot }).suggestConnector({ connector: 'Notion', reason: 'I can save the notes.' }, 'notNow')).outcome,
			policy: await createFixture({ policyValue: false }).suggestConnector({ connector: 'Notion', reason: 'I can save the notes.' }),
		}, {
			connected: { card: undefined, outcome: 'notShown', reason: 'connected' },
			pending: { card: undefined, outcome: 'notShown', reason: 'connectionPending' },
			alreadySuggested: { card: undefined, outcome: 'notShown', reason: 'alreadySuggested' },
			unknown: { card: undefined, outcome: 'notShown', reason: 'unknownConnector' },
			missingReason: { card: undefined, outcome: 'notShown', reason: 'missingReason' },
			autopilot: { card: undefined, outcome: 'notShown', reason: 'autopilot' },
			switchedToAutopilot: { card: undefined, outcome: 'notShown', reason: 'autopilot' },
			otherChatInAutopilot: 'notNow',
			policy: { card: undefined, outcome: 'notShown', reason: 'disabledByPolicy' },
		});
	});

	test('tells the agent which connected connectors wait for the user to authenticate them in the session', async () => {
		const fixture = createFixture();
		fixture.customization.servers.set(chat.toString(), [connectorMcpServer('workiqmcp', McpServerStatus.AuthRequired), connectorMcpServer('githubcopilotslackmcp', McpServerStatus.AuthRequired)]);
		fixture.customization.servers.set(otherSession.toString(), [connectorMcpServer('workiqmcp', McpServerStatus.AuthRequired, true)]);
		const listWorkIq = async (inChat: URI) => {
			const { message, connectors } = await fixture.listConnectors({ query: 'workiqmcp' }, inChat);
			return { message, workIq: connectors[0] };
		};
		const workIq = { name: 'workiqmcp', displayName: 'Work IQ', description: 'Read and draft Microsoft 365 email and calendar.', connection: 'connected', canSuggest: false };

		assert.deepStrictEqual({
			chat: await listWorkIq(chat),
			subagentChat: (await listWorkIq(subagentChat)).workIq.cannotSuggestReason,
			alreadyAuthenticating: await listWorkIq(otherSession),
			notConnected: (await fixture.listConnectors({ query: 'slack' })).connectors[0].authenticationRequired,
			suggest: await fixture.suggestConnector({ connector: 'Work IQ', reason: 'I can read your email.' }),
		}, {
			chat: {
				message: 'Connectors with authenticationRequired are connected, but their tools are unavailable until the user authenticates them with the Authenticate button that chat shows for them.',
				workIq: { ...workIq, authenticationRequired: true, cannotSuggestReason: 'authenticationRequired' },
			},
			subagentChat: 'authenticationRequired',
			alreadyAuthenticating: { message: undefined, workIq: { ...workIq, cannotSuggestReason: 'connected' } },
			notConnected: undefined,
			suggest: { card: undefined, outcome: 'notShown', reason: 'authenticationRequired' },
		});
	});

	/** Creates the contribution, with a way to turn suggestions on or off, and the tools it registers. */
	function createContribution(options: { readonly connectors: boolean; readonly policyValue?: boolean }) {
		const configuration = new PolicyConfigurationService(options.policyValue, options.connectors);
		disposables.add(toDisposable(() => configuration.onDidChangeConfigurationEmitter.dispose()));
		const tools = new Map<string, IToolImpl>();
		const toolsService = new class extends mock<ILanguageModelToolsService>() {
			override registerTool(data: IToolData, impl: IToolImpl) {
				tools.set(data.id, impl);
				return toDisposable(() => tools.delete(data.id));
			}
		};
		const telemetry = new RecordingTelemetryService();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(ICopilotConnectorsService, new TestConnectorsService(catalog));
		instantiationService.stub(ICopilotConnectorSuggestionService, disposables.add(new CopilotConnectorSuggestionService(disposables.add(new InMemoryStorageService()))));
		instantiationService.stub(IChatService, chatServiceWithPermissionLevel(undefined));
		instantiationService.stub(IChatWidgetService, chatWidgetServiceWithLivePermissionLevel(undefined));
		instantiationService.stub(ITelemetryService, telemetry);
		instantiationService.stub(IAgentHostCustomizationService, new TestCustomizationService());
		disposables.add(new CopilotConnectorToolsContribution(configuration, toolsService, instantiationService));

		const setSuggestions = (enabled: boolean) => {
			const key = CustomizationMarketplaceConfiguration.CopilotConnectorSuggestionsEnabled;
			configuration.setUserConfiguration(key, enabled);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] },
				affectsConfiguration: section => section === key,
			});
		};
		return { tools, telemetry, setSuggestions };
	}

	test('registers the tools only while suggestions are enabled and connectors are enabled or disabled by policy', () => {
		const registered = (options: { readonly suggestions: boolean; readonly connectors: boolean; readonly policyValue?: boolean }) => {
			const contribution = createContribution(options);
			const before = [...contribution.tools.keys()];
			contribution.setSuggestions(options.suggestions);
			return { before, after: [...contribution.tools.keys()] };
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

	test('records a waiting suggestion as dismissed when suggestions are turned off', async () => {
		const contribution = createContribution({ connectors: true });
		contribution.setSuggestions(true);
		const prepared = await contribution.tools.get(CopilotConnectorToolId.Suggest)?.prepareToolInvocation?.({
			parameters: { connector: 'Slack', reason: 'I can post it.' },
			toolCallId: 'waiting',
			chatSessionResource: chat,
			originatingChatResource: chat,
		}, CancellationToken.None);
		const shownTitle = prepared?.confirmationMessages?.title;
		contribution.setSuggestions(false);

		assert.deepStrictEqual({
			shownTitle,
			events: contribution.telemetry.events.map(event => {
				const { outcome, connector, choiceMs } = event as { outcome: string; connector: string; choiceMs: number };
				return { outcome, connector, choiceMs };
			}),
		}, {
			shownTitle: 'Connect Slack?',
			events: [{ outcome: 'dismissed', connector: 'githubcopilotslackmcp', choiceMs: -1 }],
		});
	});
});
