/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as zlib from 'zlib';
import { createHash } from 'crypto';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { hash } from '../../../../base/common/hash.js';
import { ITelemetryData, ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { TelemetryTrustedValue } from '../../../telemetry/common/telemetryUtils.js';
import { createUnknownAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { NullAgentHostOTelService } from '../../common/otel/agentHostOTelService.js';
import { AgentSession } from '../../common/agent.js';
import { getTelemetryChatSessionId } from '../../common/agentTelemetryCorrelation.js';
import { toAgentMergeMessageMeta } from '../../common/meta/agentMergeMessageMeta.js';
import { toAgentMessageDelegationMeta } from '../../common/meta/agentMessageDelegationMeta.js';
import { captureDelegatedMessage } from '../../node/shared/delegatedMessageAttribution.js';
import { SessionInputRequestKind, type Message, type ToolDefinition } from '../../common/state/protocol/state.js';
import { buildChatUri, buildDefaultChatUri, buildSubagentChatUri, buildSubagentSessionUri, MessageKind } from '../../common/state/sessionState.js';
import { IAgentHostInternalTelemetryContext, IAgentHostRestrictedTelemetry, IAgentHostRestrictedTelemetryContext, TelemetryMeasurements, TelemetryProps } from '../../node/agentHostRestrictedTelemetry.js';
import { AgentHostTelemetryReporter, toTelemetryModel, type IAgentHostTurnCompletedReport, type IAgentHostTurnHungReport } from '../../node/agentHostTelemetryReporter.js';
import { getCodexAccountTelemetryContext } from '../../node/codex/codexAccountTelemetry.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { AgentHostProviderTiming, type IAgentHostProviderTiming } from '../../common/agentHostProviderTiming.js';

interface IRestrictedCall {
	eventName: string;
	properties: TelemetryProps | undefined;
}

class TestRestrictedTelemetryService implements ITelemetryService, IAgentHostRestrictedTelemetry {
	declare readonly _serviceBrand: undefined;

	telemetryLevel = TelemetryLevel.USAGE;
	sendErrorTelemetry = true;
	sessionId = 'sessionId';
	machineId = 'machineId';
	sqmId = 'sqmId';
	devDeviceId = 'devDeviceId';
	firstSessionDate = 'firstSessionDate';

	readonly enhancedEvents: IRestrictedCall[] = [];
	readonly enhancedMeasurements: Array<TelemetryMeasurements | undefined> = [];
	readonly internalEvents: IRestrictedCall[] = [];
	readonly githubStandardEvents: IRestrictedCall[] = [];
	readonly githubStandardMeasurements: Array<TelemetryMeasurements | undefined> = [];
	readonly standardEvents: Array<{ eventName: string; data: ITelemetryData | undefined }> = [];

	publicLog(): void { }
	publicLogError(): void { }
	publicLog2(eventName: string, data?: ITelemetryData): void {
		this.standardEvents.push({ eventName, data });
	}
	publicLogError2(): void { }
	setExperimentProperty(): void { }
	setCommonProperty(): void { }

	sendGHTelemetryEvent(eventName: string, properties?: TelemetryProps, measurements?: TelemetryMeasurements): void {
		this.githubStandardEvents.push({ eventName, properties });
		this.githubStandardMeasurements.push(measurements);
	}
	sendGHTelemetryEventForContext(): void { }
	sendEnhancedGHTelemetryEvent(eventName: string, properties?: TelemetryProps, measurements?: TelemetryMeasurements): void {
		this.enhancedEvents.push({ eventName, properties });
		this.enhancedMeasurements.push(measurements);
	}
	sendEnhancedGHTelemetryEventForContext(_context: IAgentHostRestrictedTelemetryContext, eventName: string, properties?: TelemetryProps): void {
		this.enhancedEvents.push({ eventName, properties });
	}
	sendInternalMSFTTelemetryEvent(eventName: string, properties?: TelemetryProps, _measurements?: TelemetryMeasurements): void {
		this.internalEvents.push({ eventName, properties });
	}
	sendInternalMSFTTelemetryEventForContext(_context: IAgentHostInternalTelemetryContext, eventName: string, properties?: TelemetryProps): void {
		this.internalEvents.push({ eventName, properties });
	}
	setCopilotTrackingId(): void { }
	setRestrictedTelemetryEndpoint(): void { }
	setRestrictedTelemetryEnabled(): void { }
	setInternalTelemetryContext(): void { }
}

suite('AgentHostTelemetryReporter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const session = 'agent-session://copilot/abc';
	const chat = buildDefaultChatUri(session);
	const tools: ToolDefinition[] = [{ name: 'grep' }, { name: 'edit' }];
	const userMessage: Message = { text: 'hello', origin: { kind: MessageKind.User } };

	for (const enabled of [false, true]) {
		test(`reports resolved OTel enablement (${enabled}) on admitted messages`, () => {
			const service = new TestRestrictedTelemetryService();
			const reporter = new AgentHostTelemetryReporter(service, { ...NullAgentHostOTelService, enabled, diagnosticsEnabled: !enabled });
			reporter.userMessageSent('copilotcli', undefined, createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow), session, session, 'turn', undefined, 'direct', userMessage, false, false);

			assert.deepStrictEqual(service.standardEvents
				.map(event => ({ eventName: event.eventName, isOtelEnabled: event.data?.isOtelEnabled })), [
				{ eventName: 'agentHost.userMessageSent', isOtelEnabled: enabled },
			]);
		});
	}

	test('bounds canvas provenance without exposing unknown source strings', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		for (const source of ['project', 'user', 'plugin', 'session', undefined, '/private/provider']) {
			reporter.canvasOpened('copilotcli', session, source, undefined);
		}
		assert.deepStrictEqual(service.standardEvents, ['project', 'user', 'plugin', 'session', 'unknown', 'unknown'].map(extensionSource => ({
			eventName: 'agentHost.canvasOpened',
			data: { schemaVersion: 1, provider: 'copilotcli', agentSessionId: 'abc', extensionSource },
		})));
	});

	function createTurnCompletedReport(provider: string): IAgentHostTurnCompletedReport {
		return {
			provider, session, owner: session, turnId: 'turn',
			parentTurnId: undefined, parentToolCallId: undefined, subagentTaskModelSource: undefined,
			timeToFirstProgress: undefined, timeToFirstSubstantiveProgress: undefined, timeToFirstEditMs: undefined,
			startedWithSteering: false, receivedSteering: false,
			totalTime: 100, result: 'success', model: undefined, modelTelemetryKind: undefined, modelSelectionKind: 'default',
			permissionLevel: undefined, interactionMode: undefined, messageOriginKind: undefined, failure: undefined,
			isMultiRoot: false, folderCount: 0, billedNanoAiu: undefined, directPromptTokenCount: undefined,
			directPromptCacheTokenCount: undefined, directCompletionTokenCount: undefined, directBilledNanoAiu: undefined, modelCallCount: 0,
		};
	}

	test('reports whether a turn used, discarded or skipped a pre-warmed session, and nothing when none applies', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const completion = createTurnCompletedReport('copilotcli');
		reporter.turnCompleted(completion);
		reporter.turnCompleted({ ...completion, providerTelemetryContext: { usedPrewarmedSession: true, prewarmReadyAfterTurnStartMs: 1200, prewarmReadyBeforeTurnStartMs: 0, prewarmLaunchCount: 2, prewarmWarmUpComplete: false } });
		reporter.turnCompleted({ ...completion, providerTelemetryContext: { prewarmedSessionDiscardReason: 'clientToolsChanged' } });
		reporter.turnCompleted({ ...completion, providerTelemetryContext: { prewarmSkipReason: 'expired' } });
		assert.deepStrictEqual(service.standardEvents.filter(event => event.eventName === 'agentHost.turnCompleted').map(event => ({ used: event.data?.usedPrewarmedSession, discardReason: event.data?.prewarmedSessionDiscardReason, skipReason: event.data?.prewarmSkipReason, readyAfter: event.data?.prewarmReadyAfterTurnStartMs, readyBefore: event.data?.prewarmReadyBeforeTurnStartMs, launchCount: event.data?.prewarmLaunchCount, warmUpComplete: event.data?.prewarmWarmUpComplete })), [
			{ used: undefined, discardReason: undefined, skipReason: undefined, readyAfter: undefined, readyBefore: undefined, launchCount: undefined, warmUpComplete: undefined },
			{ used: true, discardReason: undefined, skipReason: undefined, readyAfter: 1200, readyBefore: 0, launchCount: 2, warmUpComplete: false },
			{ used: undefined, discardReason: 'clientToolsChanged', skipReason: undefined, readyAfter: undefined, readyBefore: undefined, launchCount: undefined, warmUpComplete: undefined },
			{ used: undefined, discardReason: undefined, skipReason: 'expired', readyAfter: undefined, readyBefore: undefined, launchCount: undefined, warmUpComplete: undefined },
		]);
	});

	test('limits turn context to schema fields on Codex completion and hang events', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const snapshot = getCodexAccountTelemetryContext({ usageSource: 'openai', status: 'signedIn', authType: 'chatgpt', planType: 'plus' }, undefined, undefined);
		const providerTelemetryContext = { codex: { ...snapshot, email: 'person@example.com', usedPercent: 42.4, resetsAt: 1000 } };
		for (const provider of ['codex', 'copilot', 'claude']) {
			const completion = createTurnCompletedReport(provider);
			const hang: IAgentHostTurnHungReport = {
				provider, session, owner: session, turnId: 'turn', messageOriginKind: undefined, hangReason: 'noProgress', hadAnyProgress: false,
				lastActivityKind: 'none', currentStage: 'provider', providerDiagnosticState: 'unsupported', providerDiagnosticSnapshot: undefined,
				initiatorClientConnectionState: 'unknown', blockedOn: undefined, toolId: undefined, toolSourceKind: undefined,
				inFlightToolCallCount: 0, quietTimeMs: 300000, turnElapsedMs: 300000,
				model: undefined, modelTelemetryKind: undefined, modelSelectionKind: 'default', permissionLevel: undefined,
			};
			reporter.turnCompleted(completion);
			reporter.turnHung(hang);
			const baseline = service.standardEvents.splice(0);
			reporter.turnCompleted({ ...completion, providerTelemetryContext });
			reporter.turnHung({ ...hang, providerTelemetryContext });
			assert.deepStrictEqual(service.standardEvents.splice(0), baseline.map(event => ({
				...event, data: { ...event.data, ...(provider === 'codex' ? snapshot : {}) },
			})));
			// A legacy/selected model ID cannot determine the dispatch route. The
			// provider-owned snapshot wins, and only Codex reports this field.
			reporter.turnCompleted({ ...completion, model: 'legacy-model', codexModelProvider: 'openai' });
			assert.strictEqual(service.standardEvents.splice(0)[0].data?.codexModelProvider, provider === 'codex' ? 'openai' : undefined);
		}
	});

	test('provider timings keep typed measurements and strip extra data before product and OTel export', () => {
		const service = new TestRestrictedTelemetryService();
		const timing = new AgentHostProviderTiming(() => 0);
		timing.markMilestone('sdkSend');
		const row = timing.finish(0)[0];
		const diagnostics: (readonly IAgentHostProviderTiming[] | undefined)[] = [];
		const reporter = new AgentHostTelemetryReporter(service, {
			...NullAgentHostOTelService,
			emitTurnTiming: diagnostic => diagnostics.push(diagnostic.providerTimings),
		});
		reporter.turnCompleted({
			provider: 'copilotcli', session, owner: session, turnId: 'turn',
			parentTurnId: undefined, parentToolCallId: undefined, subagentTaskModelSource: undefined,
			timeToFirstProgress: undefined, timeToFirstSubstantiveProgress: undefined, timeToFirstEditMs: undefined,
			startedWithSteering: false, receivedSteering: false,
			totalTime: 100, result: 'success', model: undefined, modelTelemetryKind: undefined, modelSelectionKind: 'default',
			permissionLevel: undefined, interactionMode: undefined, messageOriginKind: undefined, failure: undefined,
			isMultiRoot: false, folderCount: 0, billedNanoAiu: undefined, directPromptTokenCount: undefined,
			directPromptCacheTokenCount: undefined, directCompletionTokenCount: undefined, directBilledNanoAiu: undefined, modelCallCount: 0,
			providerTimings: [Object.assign({}, row, { prompt: 'secret', server: 'secret' }), { ...row, startMs: NaN }],
		});
		const events = service.standardEvents.filter(event => event.eventName === 'agentHost.providerTiming');
		assert.deepStrictEqual({
			diagnostics,
			events: events.map(event => ({
				turnId: event.data?.turnId, schemaVersion: event.data?.schemaVersion, group: event.data?.group, sdkSend: event.data?.['milestone.sdkSend'],
				prompt: event.data?.prompt, server: event.data?.server,
			})),
		}, {
			diagnostics: [[row]],
			events: [{ turnId: 'turn', schemaVersion: 2, group: 'milestones', sdkSend: 0, prompt: undefined, server: undefined }],
		});
	});

	test('turnCompleted preserves optional root cohort fields and missing-field compatibility', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const cohorts = [
			{},
			{ hostRootTurnOrdinal: 1, hostProcessAgeMs: 0, titleGenerationStrategy: 'activeAgent' },
			{ hostRootTurnOrdinal: 2, hostProcessAgeMs: 1234, titleGenerationStrategy: 'utility' },
			{ hostRootTurnOrdinal: 3, hostProcessAgeMs: 5678, titleGenerationStrategy: 'deferred' },
		] as const;
		for (const cohort of cohorts) {
			reporter.turnCompleted({
				provider: 'copilot', session, owner: session, turnId: 'turn',
				parentTurnId: undefined, parentToolCallId: undefined, subagentTaskModelSource: undefined,
				timeToFirstProgress: undefined, timeToFirstSubstantiveProgress: undefined, timeToFirstEditMs: undefined,
				startedWithSteering: false, receivedSteering: false,
				totalTime: 100, result: 'success', model: undefined, modelTelemetryKind: undefined, modelSelectionKind: 'default',
				permissionLevel: undefined, interactionMode: undefined, messageOriginKind: undefined, failure: undefined,
				isMultiRoot: false, folderCount: 0, billedNanoAiu: undefined, directPromptTokenCount: undefined,
				directPromptCacheTokenCount: undefined, directCompletionTokenCount: undefined, directBilledNanoAiu: undefined,
				modelCallCount: 0, ...cohort,
			});

		}
		const cohortKeys = ['hostRootTurnOrdinal', 'hostProcessAgeMs', 'titleGenerationStrategy'];
		assert.deepStrictEqual(service.standardEvents.map(event => ({
			eventName: event.eventName,
			cohort: Object.fromEntries(Object.entries(event.data ?? {}).filter(([key]) => cohortKeys.includes(key))),
		})), cohorts.map(cohort => ({ eventName: 'agentHost.turnCompleted', cohort })));
	});

	test('requestTokenUsage preserves unknowns and redacts untrusted models independently of the selected model', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		for (const modelTelemetryKind of ['unknown', 'byok'] as const) {
			reporter.requestTokenUsage({
				clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow),
				provider: 'copilot', session, owner: session, requestId: 'root-turn', result: 'cancelled',
				selectedModel: 'gpt-5.5', selectedModelTelemetryKind: 'trusted',
				modelTelemetryKind,
				summary: {
					model: 'private-model-name', usageScope: 'compaction', usageStatus: 'notReported',
					usageRecordCount: 1, inputKnownRecordCount: 0, outputKnownRecordCount: 0, cacheKnownRecordCount: 0,
				},
			});
		}
		assert.deepStrictEqual(service.standardEvents.map(event => {
			assert.strictEqual(Object.hasOwn(event.data!, 'knownInputTokens'), false);
			return [event.eventName, event.data?.model, event.data?.requestId, event.data?.usageScope, event.data?.usageAccountingVersion];
		}), [
			['agentHost.requestTokenUsage', 'unknown', 'root-turn', 'compaction', 1],
			['agentHost.requestTokenUsage', 'byokModel', 'root-turn', 'compaction', 1],
		]);
	});

	test('requestTokenUsage declares SDK provenance and never assigns a selected Auto model to missing actual usage', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		for (const model of [undefined, 'auto']) {
			reporter.requestTokenUsage({
				clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow),
				provider: 'copilot', session, owner: session, requestId: 'auto-turn', result: 'error',
				selectedModel: 'auto', selectedModelTelemetryKind: 'trusted', modelTelemetryKind: 'trusted',
				summary: {
					usageScope: 'direct-model', usageStatus: 'partial', model,
					usageRecordCount: 1, inputKnownRecordCount: 1, outputKnownRecordCount: 0, cacheKnownRecordCount: 1,
					knownInputTokens: 10, knownCacheReadTokens: 7,
				},
			});
		}
		assert.deepStrictEqual(service.standardEvents.map(event => ({
			model: event.data?.model,
			selectedModel: event.data?.selectedModel,
			inputTokenSemantics: event.data?.inputTokenSemantics,
			usageRecordSource: event.data?.usageRecordSource,
			reasoningEffortSource: event.data?.reasoningEffortSource,
			result: event.data?.result,
			knownInputTokens: event.data?.knownInputTokens,
			knownCacheReadTokens: event.data?.knownCacheReadTokens,
			hasKnownOutputTokens: Object.hasOwn(event.data!, 'knownOutputTokens'),
		})), [undefined, 'auto'].map(() => ({
			model: 'unknown',
			selectedModel: new TelemetryTrustedValue('auto'),
			inputTokenSemantics: 'sdkReported',
			usageRecordSource: 'sdkUsageEvent',
			reasoningEffortSource: 'sdkReported',
			result: 'error',
			knownInputTokens: 10,
			knownCacheReadTokens: 7,
			hasKnownOutputTokens: false,
		})));
	});

	test('userMessageSent normalizes the chat URI to its session in standard GH telemetry', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const chat = buildSubagentChatUri(session, 'tool-call-1');

		reporter.userMessageSent('copilot', 'client-1', createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow), chat, session, 'turn-1', undefined, 'direct', userMessage, false, false);

		assert.deepStrictEqual(service.githubStandardEvents, [{
			eventName: 'agentHost.userMessageSent',
			properties: {
				provider: 'copilot',
				initiatorClientType: 'agents_window',
				conversationId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				turnId: 'turn-1',
				messageOriginKind: 'user',
			},
		}]);
	});

	test('userMessageSent links the admitted delegated message to the sending turn', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const client = createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow);
		const sourceAgentSessionId = 'c0d95e32-45aa-40aa-8716-69f8e1100011';
		const sourceSession = AgentSession.uri('copilotcli', sourceAgentSessionId).toString();
		const sourceChat = buildChatUri(sourceSession, 'peer');
		const sourceTurnId = 'request_66d466ad-ed81-4c48-bf67-240ca9841d16';
		const messageId = 'af5c9902-e0f2-4c44-82be-295132bd380c';
		const agent = { text: 'reply', origin: { kind: MessageKind.Agent } } as const;
		const execution = { session: sourceSession, chat: sourceChat, turnId: sourceTurnId };
		const metadata = toAgentMessageDelegationMeta({ sourceSession, sourceChat, sourceTurnId, messageId, revision: 2 });
		const send = (message: Message, queued = false) => reporter.userMessageSent('copilotcli', undefined, client, session, session, 'recipient', undefined, queued ? 'queued' : 'direct', message, false, false);
		send(captureDelegatedMessage({ ...agent }, execution));
		const queued = captureDelegatedMessage({ ...agent, _meta: metadata }, execution, { messageId, revision: 2 });
		send(queued, true);
		send({ ...userMessage, _meta: metadata });
		send({ ...queued }, true);
		send(captureDelegatedMessage({ ...agent }, { ...execution, turnId: 'private text' }));
		const keys = ['sourceAgentSessionId', 'sourceChatSessionId', 'sourceTurnId', 'delegationMessageId', 'delegationMessageRevision'];
		const sourceFields = (data: ITelemetryData | undefined) => Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => keys.includes(key)));
		const sender = { sourceAgentSessionId, sourceChatSessionId: getTelemetryChatSessionId(sourceChat) };
		const link = { ...sender, sourceTurnId };
		assert.deepStrictEqual({
			standard: service.standardEvents.map(e => sourceFields(e.data)),
			github: service.githubStandardEvents.map(e => sourceFields(e.properties)),
			measurements: service.githubStandardMeasurements,
		}, {
			standard: [link, { ...link, delegationMessageId: messageId, delegationMessageRevision: 2 }, {}, {}, {}],
			github: [link, { ...link, delegationMessageId: messageId }, {}, {}, {}],
			measurements: [undefined, { delegationMessageRevision: 2 }, undefined, undefined, undefined],
		});
	});

	test('userMessageSent includes only provided initiating client telemetry identity', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.userMessageSent('copilot', 'client-1', {
			...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow),
			machineId: 'client-machine-id',
			devDeviceId: 'client-dev-device-id',
		}, session, session, 'turn-1', undefined, 'direct', userMessage, false, false);
		reporter.userMessageSent('copilot', 'client-2', createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow), session, session, 'turn-2', undefined, 'direct', userMessage, false, false);

		assert.deepStrictEqual(service.standardEvents.map(event => ({
			initiatorMachineId: event.data?.initiatorMachineId,
			initiatorDevDeviceId: event.data?.initiatorDevDeviceId,
		})), [{
			initiatorMachineId: 'client-machine-id',
			initiatorDevDeviceId: 'client-dev-device-id',
		}, {
			initiatorMachineId: undefined,
			initiatorDevDeviceId: undefined,
		}]);
	});

	test('userMessageSent identifies admitted turns and both subagent forms in Microsoft telemetry', () => {
		const legacySubagent = buildSubagentSessionUri(session, 'tool-call-1');
		const cases = [
			{ chat: session, owner: session, isSubagent: false },
			{ chat: buildDefaultChatUri(session), owner: session, isSubagent: false },
			{ chat: buildChatUri(session, 'peer-chat'), owner: session, isSubagent: false },
			{ chat: buildSubagentChatUri(session, 'tool-call-1'), owner: session, isSubagent: true },
			{ chat: legacySubagent, owner: legacySubagent, isSubagent: true },
			{ chat: buildDefaultChatUri(legacySubagent), owner: legacySubagent, isSubagent: true },
		];
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const clientContext = createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow);

		for (const [index, { chat, owner, isSubagent: isSubagentChat }] of cases.entries()) {
			reporter.userMessageSent('copilotcli', 'client-1', clientContext, chat, owner, `turn-${index}`, undefined, 'direct', userMessage, false, isSubagentChat);
		}

		assert.deepStrictEqual(service.standardEvents, cases.map(({ chat, owner, isSubagent }, index) => ({
			eventName: 'agentHost.userMessageSent',
			data: {
				provider: 'copilotcli',
				isOtelEnabled: false,
				hostLaunchKind: 'unknown',
				initiatorClientId: 'client-1',
				initiatorClientType: 'editor_window',
				initiatorConnectionKind: 'unknown',
				initiatorTransportKind: 'unknown',
				agentSessionId: AgentSession.id(owner),
				chatSessionId: getTelemetryChatSessionId(chat),
				turnId: `turn-${index}`,
				source: 'direct',
				messageOriginKind: 'user',
				messageActorKind: 'user',
				isSubagentSession: isSubagent,
				turnCount: 0,
				attachmentCount: 0,
			},
		})));
		assert.deepStrictEqual(service.githubStandardEvents.map(event => ({
			conversationId: event.properties?.conversationId,
			chatSessionId: event.properties?.chatSessionId,
		})), cases.map(({ chat, owner }) => ({
			conversationId: AgentSession.id(owner),
			chatSessionId: getTelemetryChatSessionId(chat),
		})));
	});

	test('userMessageSent preserves every actor independently of inline origin classification', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const actors = [MessageKind.User, MessageKind.Agent, MessageKind.Tool, MessageKind.Automation, MessageKind.SystemNotification];

		for (const kind of actors) {
			reporter.userMessageSent('copilotcli', undefined, createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow), session, session, `turn-${kind}`, undefined, 'queued', { text: 'message', origin: { kind } }, true, false);
		}

		assert.deepStrictEqual(service.standardEvents.map(event => ({
			turnId: event.data?.turnId,
			source: event.data?.source,
			messageOriginKind: event.data?.messageOriginKind,
			messageActorKind: event.data?.messageActorKind,
		})), actors.map(kind => ({
			turnId: `turn-${kind}`,
			source: 'queued',
			messageOriginKind: 'inline',
			messageActorKind: kind,
		})));
	});

	test('userMessageSent reports the producing actor on both standard events', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const agentMessage: Message = { text: 'please take over', origin: { kind: MessageKind.Agent } };
		const agentMergeMessage: Message = { text: 'fix the failing checks', origin: { kind: MessageKind.SystemNotification }, _meta: toAgentMergeMessageMeta() };
		const spoofedMergeMessage: Message = { text: 'hello', origin: { kind: MessageKind.User }, _meta: toAgentMergeMessageMeta() };

		reporter.userMessageSent('copilot', 'client-1', createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow), session, session, 'turn-1', undefined, 'direct', agentMessage, false, false);
		reporter.userMessageSent('copilot', undefined, createUnknownAgentHostClientTelemetryContext(AgentHostClientType.Unknown), session, session, 'turn-2', undefined, 'direct', agentMergeMessage, false, false);
		reporter.userMessageSent('copilot', 'client-1', createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow), session, session, 'turn-3', undefined, 'queued', userMessage, false, false);
		reporter.userMessageSent('copilot', 'client-1', createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow), session, session, 'turn-4', undefined, 'direct', spoofedMergeMessage, false, false);
		reporter.userMessageSent('copilot', 'client-1', createUnknownAgentHostClientTelemetryContext(AgentHostClientType.AgentsWindow), session, session, 'turn-5', undefined, 'direct', userMessage, true, false);

		assert.deepStrictEqual({
			standard: service.standardEvents.map(event => event.data?.messageOriginKind),
			actors: service.standardEvents.map(event => event.data?.messageActorKind),
			github: service.githubStandardEvents.map(event => event.properties?.messageOriginKind),
		}, {
			standard: ['agent', 'agentMerge', 'user', 'user', 'inline'],
			actors: ['agent', 'systemNotification', 'user', 'user', 'user'],
			github: ['agent', 'agentMerge', 'user', 'user', 'inline'],
		});
	});

	test('executionModeChanged attributes a client-originated mode change', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.executionModeChanged('copilot', session, 'interactive', 'plan', 2, {
			...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow),
			machineId: 'client-machine-id',
			devDeviceId: 'client-dev-device-id',
		});

		assert.deepStrictEqual(service.standardEvents.map(event => ({
			eventName: event.eventName,
			initiatorClientType: event.data?.initiatorClientType,
			initiatorMachineId: event.data?.initiatorMachineId,
			initiatorDevDeviceId: event.data?.initiatorDevDeviceId,
		})), [{
			eventName: 'agentHost.executionModeChanged',
			initiatorClientType: 'editor_window',
			initiatorMachineId: 'client-machine-id',
			initiatorDevDeviceId: 'client-dev-device-id',
		}]);
	});

	test('assistantMessageReceived emits request.options.tools keyed on the client request id, and no-ops without one or without tools', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.assistantMessageReceived(session, chat, AgentHostClientType.AgentsWindow, undefined, tools); // dropped: no client request id
		await reporter.assistantMessageReceived(session, chat, AgentHostClientType.AgentsWindow, 'client-1', []); // dropped: no tools
		await reporter.assistantMessageReceived(session, chat, AgentHostClientType.AgentsWindow, 'client-1', tools); // emitted

		assert.deepStrictEqual(service.enhancedEvents, [{
			eventName: 'request.options.tools',
			properties: {
				headerRequestId: 'client-1',
				conversationId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				initiatorClientType: 'agents_window',
				messagesJson: JSON.stringify(tools),
				messagesJSONChunk: zlib.gzipSync(Buffer.from(JSON.stringify(tools), 'utf8')).toString('base64'),
			},
		}]);
	});

	test('userMessageText emits conversation.messageText (source=user) to enhanced + internal, and no-ops on empty content', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.userMessageText(session, chat, AgentHostClientType.EditorWindow, '', 3); // dropped: no content
		await reporter.userMessageText(session, chat, AgentHostClientType.EditorWindow, 'hello agent', 3); // emitted

		const expected: IRestrictedCall = {
			eventName: 'conversation.messageText',
			properties: {
				source: 'user',
				conversationId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				initiatorClientType: 'editor_window',
				turnIndex: '3',
				messageText: 'hello agent',
				messageTextChunk: zlib.gzipSync(Buffer.from('hello agent', 'utf8')).toString('base64'),
			},
		};
		assert.deepStrictEqual(service.enhancedEvents, [expected]);
		assert.deepStrictEqual(service.internalEvents, [expected]);
	});

	test('modelMessageText emits conversation.messageText (source=model) as structured JSON with headerRequestId, and no-ops on empty content and reasoning', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '', 3, 'client-1'); // dropped: no content or reasoning
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, 'sure, here you go', 3, 'client-1'); // emitted

		const structured = JSON.stringify({ role: 'assistant', content: 'sure, here you go' });
		const expected: IRestrictedCall = {
			eventName: 'conversation.messageText',
			properties: {
				source: 'model',
				conversationId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				initiatorClientType: 'agents_window',
				turnIndex: '3',
				headerRequestId: 'client-1',
				messageText: structured,
				messageTextChunk: zlib.gzipSync(Buffer.from(structured, 'utf8')).toString('base64'),
			},
		};
		assert.deepStrictEqual(service.enhancedEvents, [expected]);
		assert.deepStrictEqual(service.internalEvents, [expected]);
	});

	test('modelMessageText separates inline think/thinking/analysis tags (closed and unclosed) and wire reasoningText', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '<think>Find call sites.</think>Renamed `getUser`.', 1, 'req-1');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '<thinking>Let me check the config file.', 1, 'req-2');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '<analysis>Compare options.</analysis>Use option A.', 1, 'req-3');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '<analysis>Checking imports before calling tool', 1, 'req-4');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '', 1, 'req-5', undefined, 'Wire-only reasoning');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, 'Example:\n```xml\n<think>literal</think>\n<analysis>literal</analysis>\n```', 1, 'req-6');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '<think>Plan</think>\n  ```xml\n  <think>literal code</think>\n  ```', 1, 'req-7');

		assert.deepStrictEqual(
			service.enhancedEvents.map(event => ({
				messageText: JSON.parse(event.properties!.messageText!),
				chunkMatches: zlib.gunzipSync(Buffer.from(event.properties!.messageTextChunk!, 'base64')).toString('utf8') === event.properties!.messageText,
			})),
			[
				{ messageText: { role: 'assistant', content: 'Renamed `getUser`.', reasoning_text: 'Find call sites.' }, chunkMatches: true },
				{ messageText: { role: 'assistant', content: '', reasoning_text: 'Let me check the config file.' }, chunkMatches: true },
				{ messageText: { role: 'assistant', content: 'Use option A.', reasoning_text: 'Compare options.' }, chunkMatches: true },
				{ messageText: { role: 'assistant', content: '', reasoning_text: 'Checking imports before calling tool' }, chunkMatches: true },
				{ messageText: { role: 'assistant', content: '', reasoning_text: 'Wire-only reasoning' }, chunkMatches: true },
				{ messageText: { role: 'assistant', content: 'Example:\n```xml\n<think>literal</think>\n<analysis>literal</analysis>\n```' }, chunkMatches: true },
				{ messageText: { role: 'assistant', content: '  ```xml\n  <think>literal code</think>\n  ```', reasoning_text: 'Plan' }, chunkMatches: true },
			]
		);
	});

	test('modelMessageText no-ops when restricted telemetry is inactive', async () => {
		const service = new TestRestrictedTelemetryService();
		Object.defineProperty(service, 'isRestrictedTelemetryActive', { value: false });
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '<think>reasoning</think>answer', 1, 'req-1');
		assert.deepStrictEqual({ enhanced: service.enhancedEvents, internal: service.internalEvents }, { enhanced: [], internal: [] });
	});

	test('text and tools retain SDK conversation identity independently of host grouping and chat hashes', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const peer = buildDefaultChatUri('agent-session://copilot/other-host');
		for (const { sdkSessionId, host, channel } of [
			{ sdkSessionId: 'sdk-a', host: session, channel: chat },
			{ sdkSessionId: 'sdk-b', host: session, channel: chat },
			{ sdkSessionId: 'sdk-a', host: 'agent-session://copilot/other-host', channel: peer },
		]) {
			await reporter.userMessageText(host, channel, AgentHostClientType.AgentsWindow, 'prompt', 0, sdkSessionId);
			await reporter.assistantMessageReceived(host, channel, AgentHostClientType.AgentsWindow, 'request', tools, sdkSessionId);
			await reporter.modelMessageText(host, channel, AgentHostClientType.AgentsWindow, 'response', 0, 'request', sdkSessionId);
		}
		assert.deepStrictEqual(service.enhancedEvents.map(({ eventName, properties }) => ({
			eventName,
			sdkSessionId: properties?.sdkSessionId,
			conversationId: properties?.conversationId,
			chatSessionId: properties?.chatSessionId,
		})), [
			{ sdkSessionId: 'sdk-a', conversationId: 'abc', chatSessionId: getTelemetryChatSessionId(chat) },
			{ sdkSessionId: 'sdk-b', conversationId: 'abc', chatSessionId: getTelemetryChatSessionId(chat) },
			{ sdkSessionId: 'sdk-a', conversationId: 'other-host', chatSessionId: getTelemetryChatSessionId(peer) },
		].flatMap(correlation => ['conversation.messageText', 'request.options.tools', 'conversation.messageText'].map(eventName => ({ eventName, ...correlation }))));
		assert.deepStrictEqual(service.internalEvents.map(event => event.properties?.sdkSessionId), ['sdk-a', 'sdk-a', 'sdk-b', 'sdk-b', 'sdk-a', 'sdk-a']);
		assert.deepStrictEqual(service.standardEvents, []);
	});

	test('text and tools omit unavailable SDK identity without changing suppression rules', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		for (const sdkSessionId of [undefined, '']) {
			await reporter.userMessageText(session, chat, AgentHostClientType.AgentsWindow, 'prompt', 0, sdkSessionId);
			await reporter.assistantMessageReceived(session, chat, AgentHostClientType.AgentsWindow, 'request', tools, sdkSessionId);
			await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, 'response', 0, 'request', sdkSessionId);
		}
		await reporter.userMessageText(session, chat, AgentHostClientType.AgentsWindow, '', 0, 'sdk-a');
		await reporter.assistantMessageReceived(session, chat, AgentHostClientType.AgentsWindow, undefined, tools, 'sdk-a');
		await reporter.assistantMessageReceived(session, chat, AgentHostClientType.AgentsWindow, 'request', [], 'sdk-a');
		await reporter.modelMessageText(session, chat, AgentHostClientType.AgentsWindow, '', 0, 'request', 'sdk-a');
		assert.deepStrictEqual(service.enhancedEvents.map(({ properties }) => Object.hasOwn(properties!, 'sdkSessionId')), [false, false, false, false, false, false]);
	});

	test('toolCallDetails emits standard and restricted aggregates whenever tools were available, and no-ops when none were', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.toolCallDetails({
			provider: 'copilot', session, owner: session, chat, turnId: 'a1b2c3d4-0000-4000-8000-000000000000', clientType: AgentHostClientType.Unknown, model: 'gpt-x', responseType: 'success',
			toolCounts: {}, availableTools: [],
			turnIndex: 2, turnDuration: 1200, messageCharLen: 11,
			numRequests: 1, totalToolCalls: 0, parallelToolCallRounds: 0, parallelToolCallsTotal: 0,
		}); // dropped: no tools were available
		await reporter.toolCallDetails({
			provider: 'copilot', session, owner: session, chat, turnId: 'a1b2c3d4-0000-4000-8000-000000000000', clientType: AgentHostClientType.EditorWindow, model: 'gpt-x', responseType: 'success',
			clientContext: { ...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow), machineId: 'client-machine-id', devDeviceId: 'client-dev-device-id' },
			telemetryContext: { copilotSku: 'sku-a', copilotTrackingId: 'analytics-a' },
			toolCounts: {}, availableTools: ['grep', 'edit'],
			turnIndex: 2, turnDuration: 1200, messageCharLen: 11,
			numRequests: 1, totalToolCalls: 0, parallelToolCallRounds: 0, parallelToolCallsTotal: 0,
		}); // emitted: tools available, even though no tool calls were made
		await reporter.toolCallDetails({
			provider: 'copilot', session, owner: session, chat, turnId: 'a1b2c3d4-0000-4000-8000-000000000000', clientType: AgentHostClientType.AgentsWindow, model: 'gpt-x', responseType: 'cancelled',
			toolCounts: { grep: 2, edit: 1 }, availableTools: ['grep', 'edit'],
			turnIndex: 3, turnDuration: 2400, messageCharLen: undefined,
			numRequests: 2, totalToolCalls: 3, parallelToolCallRounds: 1, parallelToolCallsTotal: 2,
		}); // emitted

		assert.deepStrictEqual(service.standardEvents, [{
			eventName: 'toolCallDetails',
			data: {
				initiatorClientType: 'editor_window',
				initiatorMachineId: 'client-machine-id',
				initiatorDevDeviceId: 'client-dev-device-id',
				copilotSku: 'sku-a',
				'common.copilotTrackingId': 'analytics-a',
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				isSubagentSession: false,
				conversationId: AgentSession.id(session),
				requestId: 'a1b2c3d4-0000-4000-8000-000000000000',
				responseType: 'success',
				toolCounts: JSON.stringify({}),
				model: 'gpt-x',
				numRequests: 1,
				turnIndex: 2,
				turnDuration: 1200,
				messageCharLen: 11,
				availableToolCount: 2,
				totalToolCalls: 0,
				parallelToolCallRounds: 0,
				parallelToolCallsTotal: 0,
			},
		}, {
			eventName: 'toolCallDetails',
			data: {
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				isSubagentSession: false,
				conversationId: AgentSession.id(session),
				requestId: 'a1b2c3d4-0000-4000-8000-000000000000',
				responseType: 'cancelled',
				toolCounts: JSON.stringify({ grep: 2, edit: 1 }),
				model: 'gpt-x',
				numRequests: 2,
				turnIndex: 3,
				turnDuration: 2400,
				messageCharLen: undefined,
				availableToolCount: 2,
				totalToolCalls: 3,
				parallelToolCallRounds: 1,
				parallelToolCallsTotal: 2,
			},
		}]);

		assert.deepStrictEqual(service.enhancedEvents, [{
			eventName: 'toolCallDetailsExternal',
			properties: {
				conversationId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				requestId: 'a1b2c3d4-0000-4000-8000-000000000000',
				messageId: 'a1b2c3d4-0000-4000-8000-000000000000',
				initiatorClientType: 'editor_window',
				copilotSku: 'sku-a',
				'common.copilotTrackingId': 'analytics-a',
				responseType: 'success',
				model: 'gpt-x',
				toolCounts: JSON.stringify({}),
				availableTools: JSON.stringify(['grep', 'edit']),
			},
		}, {
			eventName: 'toolCallDetailsExternal',
			properties: {
				conversationId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(chat),
				requestId: 'a1b2c3d4-0000-4000-8000-000000000000',
				messageId: 'a1b2c3d4-0000-4000-8000-000000000000',
				initiatorClientType: 'agents_window',
				responseType: 'cancelled',
				model: 'gpt-x',
				toolCounts: JSON.stringify({ grep: 2, edit: 1 }),
				availableTools: JSON.stringify(['grep', 'edit']),
			},
		}]);
		assert.strictEqual(service.internalEvents.length, 2);
		assert.strictEqual(service.internalEvents[0].eventName, 'toolCallDetailsInternal');
		assert.strictEqual(service.internalEvents[1].eventName, 'toolCallDetailsInternal');
	});

	test('MCP routing proxy names are normalized in tool telemetry', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const toolId = 'mcp_route_private_server_configuration_hash';
		reporter.toolInvoked({
			provider: 'copilot', session, owner: session, turnId: 'turn', toolId, toolSourceKind: 'agentHost',
			mcpSourceKind: undefined, toolCallId: 'call', result: 'error', resultSizeInCharacters: 0,
			model: undefined, modelTelemetryKind: undefined, errorCode: 'failure',
		});
		reporter.toolApproval({
			provider: 'copilot', session, owner: session, turnId: 'turn', toolId, toolSourceKind: 'agentHost',
			confirmKind: 'userAction', confirmationNotNeededReason: undefined, requestUnsandboxedExecution: undefined,
		});
		const stalled = {
			provider: 'copilot', session, owner: session, toolId, toolCallId: 'call',
			toolSourceKind: 'agentHost', blockerKind: SessionInputRequestKind.ToolConfirmation, executorClientConnectionState: undefined,
		} as const;
		reporter.toolCallStalled({ ...stalled, stalledTimeMs: 1 });
		reporter.stalledToolCallCompleted({ ...stalled, result: 'error', totalTimeMs: 2, timeAfterStallMs: 1 });
		reporter.turnHung({
			provider: 'copilot', session, owner: session, turnId: 'turn', messageOriginKind: undefined,
			hangReason: 'stalledAfterProgress', hadAnyProgress: true, lastActivityKind: ActionType.ChatToolCallStart,
			currentStage: 'provider', providerDiagnosticState: 'unsupported', providerDiagnosticSnapshot: undefined,
			initiatorClientConnectionState: 'unknown', blockedOn: undefined, toolId, toolSourceKind: 'agentHost',
			inFlightToolCallCount: 1, quietTimeMs: 1, turnElapsedMs: 2, model: undefined, modelTelemetryKind: undefined,
			modelSelectionKind: 'default', permissionLevel: undefined,
		});
		await reporter.toolCallDetails({
			provider: 'copilot', session, owner: session, chat, turnId: 'turn', clientType: AgentHostClientType.Unknown,
			model: undefined, responseType: 'success',
			toolCounts: { grep: 1, [toolId]: 2, mcp_route_another_private_hash: 3, 'private-server-lookup': 4 },
			availableTools: ['grep', toolId, 'mcp_route_another_private_hash'],
			numRequests: 1, turnIndex: 0, turnDuration: 2, messageCharLen: undefined,
			totalToolCalls: 10, parallelToolCallRounds: 0, parallelToolCallsTotal: 0,
		});
		assert.deepStrictEqual({
			toolIds: service.standardEvents.filter(event => event.data?.toolId !== undefined).map(event => ({
				eventName: event.eventName, toolId: event.data?.toolId,
			})),
			standardCounts: JSON.parse(service.standardEvents.find(event => event.eventName === 'toolCallDetails')!.data!.toolCounts as string),
			restrictedCounts: JSON.parse(service.enhancedEvents[0].properties!.toolCounts!),
			restrictedTools: JSON.parse(service.enhancedEvents[0].properties!.availableTools!),
		}, {
			toolIds: [
				{ eventName: 'languageModelToolInvoked', toolId: 'mcp_route_redacted' },
				{ eventName: 'agentHost.toolInvoked', toolId: 'mcp_route_redacted' },
				{ eventName: 'chat.toolApproval', toolId: 'mcp_route_redacted' },
				{ eventName: 'agentHost.toolCallStalled', toolId: 'mcp_route_redacted' },
				{ eventName: 'agentHost.stalledToolCallCompleted', toolId: 'mcp_route_redacted' },
				{ eventName: 'agentHost.turnHung', toolId: 'mcp_route_redacted' },
			],
			// Custom names are hashed in the standard aggregate; the restricted copy only redacts routing proxies.
			standardCounts: { grep: 1, mcp_route_redacted: 5, [`sha256:${createHash('sha256').update('private-server-lookup').digest('hex')}`]: 4 },
			restrictedCounts: { grep: 1, mcp_route_redacted: 5, 'private-server-lookup': 4 },
			restrictedTools: ['grep', 'mcp_route_redacted', 'mcp_route_redacted'],
		});
	});

	test('compatibility telemetry separates chats without changing conversationId', async () => {
		const cases = [
			{ chat: buildDefaultChatUri(session), chatId: 'default' },
			{ chat: buildChatUri(session, 'peer-1'), chatId: 'peer-1' },
			{ chat: buildChatUri(session, 'peer-2'), chatId: 'peer-2' },
		];
		for (const { chat, chatId } of cases) {
			const service = new TestRestrictedTelemetryService();
			const reporter = new AgentHostTelemetryReporter(service);
			const clientType = AgentHostClientType.AgentsWindow;
			reporter.userMessageSent('copilotcli', undefined, createUnknownAgentHostClientTelemetryContext(clientType), chat, session, 'turn', undefined, 'direct', userMessage, false, false);
			await reporter.assistantMessageReceived(session, chat, clientType, 'request', tools);
			await reporter.userMessageText(session, chat, clientType, 'hello', 0);
			await reporter.modelMessageText(session, chat, clientType, 'response', 0, 'request');
			await reporter.toolCallDetails({
				provider: 'copilotcli', session, owner: session, chat, turnId: 'turn', clientType,
				model: undefined, responseType: 'success', toolCounts: {}, availableTools: ['grep'],
				numRequests: 1, turnIndex: 0, turnDuration: 1, messageCharLen: 5,
				totalToolCalls: 0, parallelToolCallRounds: 0, parallelToolCallsTotal: 0,
			});
			reporter.autoModeRouterDecision({
				session, chat, turnId: 'turn', clientType, chosenModel: 'model',
				predictedLabel: undefined, confidence: undefined, candidateModels: undefined,
				categoryScores: undefined, routingMethod: undefined, availableModels: undefined,
				fallback: undefined, fallbackReason: undefined, stickyOverride: undefined,
				routerLatencyMs: undefined, endToEndLatencyMs: undefined, chosenShortfall: undefined,
				hasImage: undefined,
			});

			const correlation = { conversationId: AgentSession.id(session), chatSessionId: String(hash(chatId)) };
			const selectCorrelation = (data: ITelemetryData | TelemetryProps | undefined) => ({
				conversationId: data?.conversationId,
				chatSessionId: data?.chatSessionId,
			});
			assert.deepStrictEqual({
				standard: service.standardEvents.filter(event => event.eventName === 'toolCallDetails').map(event => ({
					eventName: event.eventName, ...selectCorrelation(event.data),
				})),
				github: service.githubStandardEvents.map(event => ({ eventName: event.eventName, ...selectCorrelation(event.properties) })),
				enhanced: service.enhancedEvents.map(event => ({ eventName: event.eventName, ...selectCorrelation(event.properties) })),
				internal: service.internalEvents.map(event => ({ eventName: event.eventName, ...selectCorrelation(event.properties) })),
			}, {
				standard: [{ eventName: 'toolCallDetails', ...correlation }],
				github: [{ eventName: 'agentHost.userMessageSent', ...correlation }],
				enhanced: [
					'request.options.tools', 'conversation.messageText', 'conversation.messageText',
					'toolCallDetailsExternal', 'automode.routerDecisionRestricted',
				].map(eventName => ({ eventName, ...correlation })),
				internal: ['conversation.messageText', 'conversation.messageText', 'toolCallDetailsInternal'].map(eventName => ({ eventName, ...correlation })),
			});
		}
	});

	test('toolApproval emits chat.toolApproval with AH discriminators and reason mapping', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.toolApproval({
			provider: 'copilot', session, owner: session, turnId: 'turn-1',
			toolId: 'grep', toolSourceKind: 'internal',
			confirmKind: 'confirmationNotNeeded',
			confirmationNotNeededReason: 'auto-approve-all',
			requestUnsandboxedExecution: undefined,
		});
		reporter.toolApproval({
			provider: 'copilot', session, owner: session, turnId: 'turn-2',
			clientContext: { ...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow), machineId: 'client-machine-id', devDeviceId: 'client-dev-device-id' },
			telemetryContext: { copilotSku: 'sku-a', copilotTrackingId: 'analytics-a' },
			toolId: 'bash', toolSourceKind: 'internal',
			confirmKind: 'userAction',
			decisionSource: 'human_response',
			permissionResult: 'approved',
			confirmationNotNeededReason: undefined,
			requestUnsandboxedExecution: true,
		});
		reporter.toolApproval({
			provider: 'copilot', session, owner: session, turnId: 'turn-3',
			toolId: 'my-mcp-tool', toolSourceKind: 'mcp',
			confirmKind: 'denied',
			decisionSource: 'host_policy',
			permissionResult: 'denied-interactively-by-user',
			confirmationNotNeededReason: undefined,
			requestUnsandboxedExecution: undefined,
		});

		assert.deepStrictEqual(service.standardEvents, [{
			eventName: 'chat.toolApproval',
			data: {
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				isSubagentSession: false,
				chatSessionId: AgentSession.id(session),
				requestId: 'turn-1',
				toolId: 'grep',
				toolExtensionId: undefined,
				toolSourceKind: 'internal',
				confirmKind: 'confirmationNotNeeded',
				approvalTelemetryVersion: 2,
				settingId: undefined,
				lmServiceScope: undefined,
				customButtonKind: undefined,
				confirmationNotNeededReason: 'auto-approve-all',
				sandboxWrapped: undefined,
				requestUnsandboxedExecution: undefined,
			},
		}, {
			eventName: 'chat.toolApproval',
			data: {
				initiatorClientType: 'editor_window',
				initiatorMachineId: 'client-machine-id',
				initiatorDevDeviceId: 'client-dev-device-id',
				copilotSku: 'sku-a',
				'common.copilotTrackingId': 'analytics-a',
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				isSubagentSession: false,
				chatSessionId: AgentSession.id(session),
				requestId: 'turn-2',
				toolId: 'bash',
				toolExtensionId: undefined,
				toolSourceKind: 'internal',
				confirmKind: 'userAction',
				decisionSource: 'human_response',
				permissionResult: 'approved',
				approvalTelemetryVersion: 2,
				settingId: undefined,
				lmServiceScope: undefined,
				customButtonKind: undefined,
				confirmationNotNeededReason: undefined,
				sandboxWrapped: undefined,
				requestUnsandboxedExecution: true,
			},
		}, {
			eventName: 'chat.toolApproval',
			data: {
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				isSubagentSession: false,
				chatSessionId: AgentSession.id(session),
				requestId: 'turn-3',
				toolId: `sha256:${createHash('sha256').update('my-mcp-tool').digest('hex')}`,
				toolExtensionId: undefined,
				toolSourceKind: 'mcp',
				confirmKind: 'denied',
				decisionSource: 'host_policy',
				permissionResult: 'denied-interactively-by-user',
				approvalTelemetryVersion: 2,
				settingId: undefined,
				lmServiceScope: undefined,
				customButtonKind: undefined,
				confirmationNotNeededReason: undefined,
				sandboxWrapped: undefined,
				requestUnsandboxedExecution: undefined,
			},
		}]);
	});

	test('normalizes tool names at every standard telemetry boundary regardless of reported provenance', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const hashed = (toolId: string) => `sha256:${createHash('sha256').update(toolId).digest('hex')}`;
		const definedNames = ['bash', 'run_program', 'check_model_router', 'extensions_manage', 'Read', 'EnterPlanMode', 'shell', 'codex.spawnAgent', 'codex.listAgents', 'list_sessions', 'list_models', 'move_session', 'add_artifact', 'mcp__host__list_sessions'];
		const clientNames = ['listAutomations', 'configureAutomation', 'readSessionsList', 'organizeSessionsList', 'createModelComparison', 'readAttemptComparison', 'openBrowserPage', 'runPlaywrightCode', 'runInTerminal'];
		const cases = [
			...definedNames.map(toolId => ({ toolId, toolSourceKind: 'agentHost', expected: toolId })),
			...clientNames.map(toolId => ({ toolId, toolSourceKind: 'client', expected: toolId })),
			// VS Code tool names are only trusted on calls a client actually contributed.
			...clientNames.map(toolId => ({ toolId, toolSourceKind: 'agentHost', expected: hashed(toolId) })),
			// A tool the session does not offer is model output even when it matches a defined name.
			{ toolId: 'bash', toolSourceKind: 'unknown', expected: hashed('bash') },
			{ toolId: 'listAutomations', toolSourceKind: 'unknown', expected: hashed('listAutomations') },
			...['mcp', 'client', 'agentHost', 'unknown'].flatMap(toolSourceKind =>
				['private-server-lookup', 'mcp__private__Read', 'mcp__private__list_sessions', 'spawnAgent', 'bash-private', 'invented_tool', 'a'.repeat(64)].map(toolId => ({
					toolId, toolSourceKind, expected: hashed(toolId),
				}))),
		];
		for (const { toolId, toolSourceKind, expected } of cases) {
			const common = { provider: 'copilotcli', session, owner: session, toolId, toolSourceKind };
			reporter.toolInvoked({
				...common, turnId: 'turn', toolCallId: 'call', result: 'success', resultSizeInCharacters: 0,
				mcpSourceKind: undefined, model: undefined, modelTelemetryKind: undefined, errorCode: undefined,
			});
			reporter.toolApproval({
				...common, turnId: 'turn', confirmKind: 'confirmationNotNeeded',
				confirmationNotNeededReason: undefined, requestUnsandboxedExecution: undefined,
			});
			const stalled = {
				...common, toolCallId: 'call', blockerKind: SessionInputRequestKind.ToolConfirmation,
				executorClientConnectionState: undefined,
			} as const;
			reporter.toolCallStalled({ ...stalled, stalledTimeMs: 1 });
			reporter.stalledToolCallCompleted({ ...stalled, result: 'success', totalTimeMs: 2, timeAfterStallMs: 1 });
			reporter.turnHung({
				...common, turnId: 'turn', messageOriginKind: undefined, hangReason: 'runningTool', hadAnyProgress: true,
				lastActivityKind: 'none', currentStage: 'provider', providerDiagnosticState: 'unsupported', providerDiagnosticSnapshot: undefined,
				initiatorClientConnectionState: 'unknown', blockedOn: undefined, inFlightToolCallCount: 1,
				quietTimeMs: 1, turnElapsedMs: 2, model: undefined, modelTelemetryKind: undefined,
				modelSelectionKind: 'default', permissionLevel: undefined,
			});
			assert.deepStrictEqual({
				original: common.toolId,
				events: service.standardEvents.splice(0).map(event => ({
					eventName: event.eventName, toolId: event.data?.toolId, toolSourceKind: event.data?.toolSourceKind,
				})),
			}, {
				original: toolId,
				events: [
					'languageModelToolInvoked', 'agentHost.toolInvoked', 'chat.toolApproval',
					'agentHost.toolCallStalled', 'agentHost.stalledToolCallCompleted', 'agentHost.turnHung',
				].map(eventName => ({ eventName, toolId: expected, toolSourceKind })),
			});
		}
	});

	test('reports tools of MCP servers bundled with the runtime by name, and every other MCP tool hashed', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const hashed = (toolId: string) => `sha256:${createHash('sha256').update(toolId).digest('hex')}`;
		const sources = ['builtin', 'user', 'workspace', 'plugin', 'managed', 'account', undefined] as const;
		for (const mcpSourceKind of sources) {
			const common = { provider: 'copilotcli', session, owner: session, toolId: 'computer-use-click', toolSourceKind: 'mcp', mcpSourceKind };
			reporter.toolInvoked({
				...common, turnId: 'turn', toolCallId: 'call', result: 'success', resultSizeInCharacters: 0,
				model: undefined, modelTelemetryKind: undefined, errorCode: undefined,
			});
			const stalled = { ...common, toolCallId: 'call', blockerKind: SessionInputRequestKind.ToolConfirmation, executorClientConnectionState: undefined } as const;
			reporter.toolCallStalled({ ...stalled, stalledTimeMs: 1 });
			reporter.stalledToolCallCompleted({ ...stalled, result: 'success', totalTimeMs: 2, timeAfterStallMs: 1 });
			reporter.toolApproval({ ...common, turnId: 'turn', confirmKind: 'confirmationNotNeeded', confirmationNotNeededReason: undefined, requestUnsandboxedExecution: undefined });
			reporter.turnHung({
				...common, turnId: 'turn', messageOriginKind: undefined, hangReason: 'runningTool', hadAnyProgress: true,
				lastActivityKind: 'none', currentStage: 'provider', providerDiagnosticState: 'unsupported', providerDiagnosticSnapshot: undefined,
				initiatorClientConnectionState: 'unknown', blockedOn: undefined, inFlightToolCallCount: 1,
				quietTimeMs: 1, turnElapsedMs: 2, model: undefined, modelTelemetryKind: undefined, modelSelectionKind: 'default', permissionLevel: undefined,
			});
		}
		await reporter.toolCallDetails({
			provider: 'copilotcli', session, owner: session, chat, turnId: 'turn', clientType: AgentHostClientType.Unknown,
			model: undefined, responseType: 'success', toolCounts: { listAutomations: 1, 'private-extension-tool': 2, grep: 3, 'computer-use-click': 4, 'private-mcp-tool': 5 },
			bundledMcpToolNames: ['computer-use-click'],
			availableTools: ['listAutomations', 'private-extension-tool'],
			numRequests: 1, turnIndex: 0, turnDuration: 1, messageCharLen: undefined,
			totalToolCalls: 6, parallelToolCallRounds: 0, parallelToolCallsTotal: 0,
		});
		const events = service.standardEvents.splice(0);
		assert.deepStrictEqual({
			toolIds: events.filter(event => event.eventName !== 'toolCallDetails').map(event => event.data?.toolId),
			toolCounts: JSON.parse(events.find(event => event.eventName === 'toolCallDetails')!.data!.toolCounts as string),
			emitsMcpSourceKindOnNewEvents: events.some(event => event.eventName !== 'languageModelToolInvoked' && event.eventName !== 'agentHost.toolInvoked' && event.data?.mcpSourceKind !== undefined),
		}, {
			toolIds: sources.flatMap(source => Array(6).fill(source === 'builtin' ? 'computer-use-click' : hashed('computer-use-click'))),
			toolCounts: { listAutomations: 1, [hashed('private-extension-tool')]: 2, grep: 3, 'computer-use-click': 4, [hashed('private-mcp-tool')]: 5 },
			emitsMcpSourceKindOnNewEvents: false,
		});
	});

	test('turnHung emits bounded last activity categories', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.turnHung({
			provider: 'copilot',
			session, owner: session,
			turnId: 'turn-1',
			messageOriginKind: undefined,
			hangReason: 'stalledAfterProgress',
			hadAnyProgress: true,
			lastActivityKind: ActionType.ChatToolCallDelta,
			currentStage: 'provider',
			providerDiagnosticState: 'available',
			providerDiagnosticSnapshot: {
				state: 'available',
				providerCallState: 'resolved',
				providerTurnStarted: true,
				providerSessionState: 'active',
			},
			initiatorClientConnectionState: 'connected',
			blockedOn: undefined,
			toolId: undefined,
			toolSourceKind: undefined,
			inFlightToolCallCount: 0,
			quietTimeMs: 1000,
			turnElapsedMs: 2000,
			model: undefined,
			modelTelemetryKind: undefined,
			modelSelectionKind: 'default',
			permissionLevel: undefined,
		});
		reporter.turnHung({
			provider: 'copilot',
			session, owner: session,
			turnId: 'turn-2',
			messageOriginKind: undefined,
			hangReason: 'stalledAfterProgress',
			hadAnyProgress: true,
			lastActivityKind: 'custom/path/value',
			currentStage: 'provider',
			providerDiagnosticState: 'unsupported',
			providerDiagnosticSnapshot: undefined,
			initiatorClientConnectionState: 'unknown',
			blockedOn: undefined,
			toolId: undefined,
			toolSourceKind: undefined,
			inFlightToolCallCount: 0,
			quietTimeMs: 1000,
			turnElapsedMs: 2000,
			model: undefined,
			modelTelemetryKind: undefined,
			modelSelectionKind: 'default',
			permissionLevel: undefined,
		});

		assert.deepStrictEqual(service.standardEvents, [{
			eventName: 'agentHost.turnHung',
			data: {
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(session),
				isSubagentSession: false,
				turnId: 'turn-1',
				messageOriginKind: undefined,
				hangReason: 'stalledAfterProgress',
				isExpected: false,
				hadAnyProgress: true,
				lastActivityKind: 'chat.toolCallDelta',
				currentStage: 'provider',
				providerDiagnosticState: 'available',
				providerCallState: 'resolved',
				providerTurnStarted: true,
				providerSessionState: 'active',
				initiatorClientConnectionState: 'connected',
				blockedOn: undefined,
				toolId: undefined,
				toolSourceKind: undefined,
				inFlightToolCallCount: 0,
				quietTimeMs: 1000,
				turnElapsedMs: 2000,
				model: undefined,
				modelSelectionKind: 'default',
				permissionLevel: undefined,
			},
		}, {
			eventName: 'agentHost.turnHung',
			data: {
				provider: 'copilot',
				agentSessionId: AgentSession.id(session),
				chatSessionId: getTelemetryChatSessionId(session),
				isSubagentSession: false,
				turnId: 'turn-2',
				messageOriginKind: undefined,
				hangReason: 'stalledAfterProgress',
				isExpected: false,
				hadAnyProgress: true,
				lastActivityKind: 'other',
				currentStage: 'provider',
				providerDiagnosticState: 'unsupported',
				initiatorClientConnectionState: 'unknown',
				blockedOn: undefined,
				toolId: undefined,
				toolSourceKind: undefined,
				inFlightToolCallCount: 0,
				quietTimeMs: 1000,
				turnElapsedMs: 2000,
				model: undefined,
				modelSelectionKind: 'default',
				permissionLevel: undefined,
			},
		}]);
	});

	test('autoModeRouterDecision maps authoritative SDK router fields and score shapes without deriving values', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.autoModeRouterDecision({
			session,
			chat,
			turnId: 'turn-hydra',
			clientType: AgentHostClientType.EditorWindow,
			chosenModel: 'gpt-5',
			predictedLabel: 'high',
			confidence: 0.9,
			candidateModels: ['gpt-5', 'gpt-4.1'],
			categoryScores: { reasoning: 0.8, code_gen: 0.7, debugging: 0.6, tool_use: 0.5 },
			routingMethod: 'hydra',
			availableModels: ['gpt-5', 'gpt-4.1', 'gpt-5-mini'],
			fallback: false,
			fallbackReason: 'not-needed',
			stickyOverride: true,
			routerLatencyMs: 25,
			endToEndLatencyMs: 40,
			chosenShortfall: 0.05,
			hasImage: true,
		});
		reporter.autoModeRouterDecision({
			session,
			chat,
			turnId: 'turn-binary',
			clientType: AgentHostClientType.AgentsWindow,
			chosenModel: 'gpt-4.1',
			predictedLabel: 'no_reasoning',
			confidence: undefined,
			candidateModels: undefined,
			categoryScores: { needs_reasoning: 0.2, no_reasoning: 0.8 },
			routingMethod: undefined,
			availableModels: undefined,
			fallback: undefined,
			fallbackReason: undefined,
			stickyOverride: undefined,
			routerLatencyMs: undefined,
			endToEndLatencyMs: undefined,
			chosenShortfall: undefined,
			hasImage: undefined,
		});

		assert.deepStrictEqual({ events: service.enhancedEvents, measurements: service.enhancedMeasurements }, {
			events: [{
				eventName: 'automode.routerDecisionRestricted',
				properties: {
					conversationId: AgentSession.id(session),
					chatSessionId: getTelemetryChatSessionId(chat),
					vscodeRequestId: 'turn-hydra',
					initiatorClientType: 'editor_window',
					predictedLabel: 'high',
					routingMethod: 'hydra',
					fallback: 'false',
					fallbackReason: 'not-needed',
					candidateModel: 'gpt-5',
					chosenModel: 'gpt-5',
					candidateModels: JSON.stringify(['gpt-5', 'gpt-4.1']),
					availableModels: JSON.stringify(['gpt-5', 'gpt-4.1', 'gpt-5-mini']),
					stickyOverrideStr: 'true',
					hasImage: 'true',
					hydraScores: JSON.stringify({ reasoning: 0.8, code_gen: 0.7, debugging: 0.6, tool_use: 0.5 }),
				},
			}, {
				eventName: 'automode.routerDecisionRestricted',
				properties: {
					conversationId: AgentSession.id(session),
					chatSessionId: getTelemetryChatSessionId(chat),
					vscodeRequestId: 'turn-binary',
					initiatorClientType: 'agents_window',
					predictedLabel: 'no_reasoning',
					candidateModel: '',
					chosenModel: 'gpt-4.1',
					candidateModels: JSON.stringify([]),
					binaryScores: JSON.stringify({ needs_reasoning: 0.2, no_reasoning: 0.8 }),
				},
			}],
			measurements: [{ confidence: 0.9, latencyMs: 25, e2eLatencyMs: 40, stickyOverride: 1, chosenShortfall: 0.05 }, { scoreNeedsReasoning: 0.2, scoreNoReasoning: 0.8 }],
		});
	});

	test('skillContentRead emits plaintext skill metadata to enhanced + internal, maps plugin identity + hashes content, and no-ops without a name', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.skillContentRead({ clientType: AgentHostClientType.Unknown, name: '', path: '/skills/x/SKILL.md', content: 'body', source: 'project', pluginName: undefined, pluginVersion: undefined }); // dropped: no name
		reporter.skillContentRead({
			clientType: AgentHostClientType.AgentsWindow,
			name: 'pdf', path: '/plugins/pdf/SKILL.md', content: 'skill body',
			source: 'plugin', pluginName: 'pdf-plugin', pluginVersion: '1.2.3',
		}); // emitted

		const expected: IRestrictedCall = {
			eventName: 'skillContentRead',
			properties: {
				initiatorClientType: 'agents_window',
				skillName: 'pdf',
				skillPath: '/plugins/pdf/SKILL.md',
				skillExtensionId: 'pdf-plugin',
				skillExtensionVersion: '1.2.3',
				skillStorage: 'plugin',
				skillContentHash: String(hash('skill body')),
			},
		};
		assert.deepStrictEqual({
			standard: service.githubStandardEvents,
			enhanced: service.enhancedEvents,
			internal: service.internalEvents,
		}, {
			standard: [{
				eventName: 'skillContentRead',
				properties: {
					initiatorClientType: 'agents_window',
					skillNameHash: String(hash('pdf')),
					skillExtensionIdHash: String(hash('pdf-plugin')),
					skillExtensionVersion: '1.2.3',
					skillStorage: 'plugin',
					skillContentHash: String(hash('skill body')),
				},
			}],
			enhanced: [expected],
			internal: [expected],
		});
	});

	test('repoInfo gates collection and multiplexes sink-specific properties', async () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		await reporter.reportRepoInfo({
			restrictedTelemetryEnabled: true,
			trackingId: 'tracking-id',
			telemetryEndpoint: 'https://telemetry.example/telemetry',
			isInternal: true,
			userName: 'octocat',
			isVscodeTeamMember: true,
		}, {
			telemetryMessageId: 'turn-1',
			clientType: AgentHostClientType.EditorWindow,
			location: 'begin',
			remoteUrl: 'https://github.com/microsoft/vscode',
			repoId: 'microsoft/vscode',
			repoType: 'github',
			headCommitHash: 'abc',
			headBranchName: 'feature',
			fileRelativePaths: JSON.stringify(['src/a.ts']),
			diffsJSON: 'x'.repeat(8193),
			result: 'success',
			isActiveRepository: 'true',
			workspaceFileCount: 10,
			changedFileCount: 1,
			diffSizeBytes: 8193,
		});

		assert.deepStrictEqual({
			enhanced: service.enhancedEvents[0],
			internal: service.internalEvents[0],
		}, {
			enhanced: {
				eventName: 'request.repoInfo',
				properties: {
					initiatorClientType: 'editor_window',
					remoteUrl: 'https://github.com/microsoft/vscode',
					repoId: 'microsoft/vscode',
					repoType: 'github',
					headCommitHash: 'abc',
					headBranchName: 'feature',
					fileRelativePaths: JSON.stringify(['src/a.ts']),
					diffsJSON: 'x'.repeat(8192),
					diffsJSONChunk: zlib.gzipSync(Buffer.from('x'.repeat(8193), 'utf8')).toString('base64'),
					result: 'success',
					isActiveRepository: 'true',
					location: 'begin',
					telemetryMessageId: 'turn-1',
				},
			},
			internal: {
				eventName: 'request.repoInfo',
				properties: {
					initiatorClientType: 'editor_window',
					remoteUrl: 'https://github.com/microsoft/vscode',
					repoId: 'microsoft/vscode',
					repoType: 'github',
					headCommitHash: 'abc',
					diffsJSON: 'x'.repeat(8192),
					diffsJSONChunk: zlib.gzipSync(Buffer.from('x'.repeat(8193), 'utf8')).toString('base64'),
					result: 'success',
					isActiveRepository: 'true',
					location: 'begin',
					telemetryMessageId: 'turn-1',
				},
			},
		});
	});

	test('skillContentRead drops the version when no plugin name is known, matching the extension', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);

		reporter.skillContentRead({ clientType: AgentHostClientType.EditorWindow, name: 'local', path: '/skills/local/SKILL.md', content: 'c', source: 'project', pluginName: undefined, pluginVersion: '9.9.9' });

		assert.strictEqual(service.enhancedEvents.length, 1);
		assert.strictEqual(service.enhancedEvents[0].properties?.skillExtensionId, '');
		assert.strictEqual(service.enhancedEvents[0].properties?.skillExtensionVersion, '');
	});

	test('skillInvoked reports the invocation trigger, bounding unknown values', () => {
		const service = new TestRestrictedTelemetryService();
		const reporter = new AgentHostTelemetryReporter(service);
		const base = { provider: 'copilotcli', session, owner: session, turnId: 'turn-1' };

		reporter.skillInvoked({ ...base, sdkEventId: 'e1', trigger: 'agent-invoked', isSubagentInvocation: false, skillSource: 'custom', skillOrigin: 'vscode', skillName: 'commit', telemetryContext: { copilotSku: 'sku-a' } });
		reporter.skillInvoked({ ...base, sdkEventId: 'e2', trigger: 'something-new', isSubagentInvocation: true, skillSource: 'project', skillOrigin: 'other', skillName: undefined });

		const chatSessionId = getTelemetryChatSessionId(session);
		assert.deepStrictEqual(service.standardEvents, [
			{ eventName: 'agentHost.skillInvoked', data: { copilotSku: 'sku-a', provider: 'copilotcli', agentSessionId: 'abc', chatSessionId, turnId: 'turn-1', sdkEventId: 'e1', trigger: 'agent-invoked', isSubagentInvocation: false, skillSource: 'custom', skillOrigin: 'vscode', skillName: 'commit' } },
			{ eventName: 'agentHost.skillInvoked', data: { provider: 'copilotcli', agentSessionId: 'abc', chatSessionId, turnId: 'turn-1', sdkEventId: 'e2', trigger: 'unknown', isSubagentInvocation: true, skillSource: 'project', skillOrigin: 'other', skillName: undefined } },
		]);
	});

	test('reports a trusted model router as modelRouter, never its name', () => {
		assert.deepStrictEqual([
			toTelemetryModel('model-router:secret', 'trusted'),
			toTelemetryModel('claude-opus-5', 'trusted'),
			toTelemetryModel('model-router:secret', 'unknown'),
		], [new TelemetryTrustedValue('modelRouter'), new TelemetryTrustedValue('claude-opus-5'), 'unknown']);
	});
});
