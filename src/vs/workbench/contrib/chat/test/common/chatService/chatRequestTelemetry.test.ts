/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { mock } from '../../../../../test/common/workbenchTestServices.js';
import { ChatRequestTelemetry, ChatProviderInvokedEvent } from '../../../common/chatService/chatServiceTelemetry.js';
import { ChatAgentLocation } from '../../../common/constants.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../common/languageModels.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { ChatRequestModel } from '../../../common/model/chatModel.js';
import { IChatAgentData } from '../../../common/participants/chatAgents.js';
import { NullLanguageModelsService } from '../languageModels.js';

suite('ChatRequestTelemetry request context', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setupContext(metadata?: ILanguageModelChatMetadata, selectedModelId: string | undefined = 'selected', entitlement: { sku?: string } = { sku: 'free_limited_copilot' }, sessionType = 'vscode-chat-session', agentId = 'test') {
		const events: Record<string, unknown>[] = [];
		let currentMetadata = metadata;
		let sku = entitlement.sku;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IChatSessionsService, new class extends mock<IChatSessionsService>() {
			override getChatSessionContribution(sessionType: string) {
				const provider = sessionType === 'agent-host-copilotcli' ? 'copilotcli'
					: sessionType === 'remote-cloudsandbox_environment-one-copilot' ? 'copilot'
						: sessionType === 'agent-host-claude' ? 'claude'
							: sessionType === 'agent-host-acp-CANARY' ? 'acp-CANARY'
								: sessionType === 'remote-cloudsandbox_environment-one-acp-CANARY' ? 'acp-CANARY'
								: sessionType === 'agent-host-unresolved' ? 'unknown' : undefined;
				return provider ? {
					type: sessionType, name: 'Test', displayName: 'Test', description: 'Test',
					agentHostProviderId: provider,
					icon: undefined,
				} : undefined;
			}
		}());
		instantiationService.stub(ILanguageModelsService, new class extends NullLanguageModelsService {
			override lookupLanguageModel(): ILanguageModelChatMetadata | undefined { return currentMetadata; }
		}());
		instantiationService.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
			override get sku(): string | undefined { return sku; }
		}());
		instantiationService.stub(ITelemetryService, {
			...NullTelemetryService,
			publicLog2(eventName: string, data?: Record<string, unknown>) {
				events.push({ eventName, ...data });
			},
		});
		const telemetry = instantiationService.createInstance(ChatRequestTelemetry, {
			agent: new class extends mock<IChatAgentData>() {
				override id = agentId;
				override extensionId = new ExtensionIdentifier('test.extension');
			}(),
			agentSlashCommandPart: undefined,
			commandPart: undefined,
			requestIndex: 0,
			sessionTypeSelectionReason: undefined,
			sessionResource: URI.from({ scheme: sessionType, path: '/test' }),
			location: ChatAgentLocation.Chat,
			options: { userSelectedModelId: selectedModelId },
			enableCommandDetection: false,
			isVirtualWorkspace: false,
			settingDefaultToCopilotHarness: false,
			settingPreferCopilotHarness: false,
			settingLocalAgentEnabled: true,
			settingCopilotHarnessIntroductionMode: 'off',
		});
		return {
			events,
			changeContext() { sku = 'monthly_subscriber_quota'; currentMetadata = undefined; },
			complete(result: ChatProviderInvokedEvent['result']) {
				telemetry.complete({
					result, requestType: 'string', detectedAgent: undefined, timeToFirstProgress: undefined, totalTime: undefined,
					request: new class extends mock<ChatRequestModel>() {
						override readonly id = 'request';
						override get variableData() { return { variables: [] }; }
					}(),
				});
			},
		};
	}

	const model: ILanguageModelChatMetadata = {
		id: 'test-model', name: 'Test', vendor: 'copilot', extension: new ExtensionIdentifier('GitHub.copilot-chat'),
		version: '1', family: 'test', maxInputTokens: 100, maxOutputTokens: 100, isDefaultForLocation: {},
	};

	for (const result of ['success', 'error', 'errorWithOutput', 'cancelled', 'filtered'] as const) {
		test(`snapshots context and preserves once-only ${result} emission`, () => {
			const context = setupContext(model);
			context.changeContext();
			context.complete(result);
			context.complete(result);
			assert.deepStrictEqual(context.events.map(event => ({
				eventName: event.eventName, result: event.result, requestId: event.requestId,
				requestStartCopilotSku: event.requestStartCopilotSku,
				selectedModelSource: event.selectedModelSource, model: event.model,
			})), [{
				eventName: 'interactiveSessionProviderInvoked', result, requestId: 'request',
				requestStartCopilotSku: 'free_limited_copilot', selectedModelSource: 'copilot',
				model: undefined,
			}]);
		});
	}

	for (const { name, metadata, expected } of [
		{ name: 'unresolved model', metadata: undefined, expected: 'unknown' },
		{ name: 'local Copilot', metadata: model, expected: 'copilot' },
		{ name: 'local BYOK', metadata: { ...model, isBYOK: true }, expected: 'byok' },
		{ name: 'host Copilot', metadata: { ...model, vendor: 'host', targetChatSessionType: 'agent-host-copilotcli' }, expected: 'copilot' },
		{ name: 'sandbox Copilot', metadata: { ...model, vendor: 'host', targetChatSessionType: 'remote-cloudsandbox_environment-one-copilot' }, expected: 'copilot' },
		{ name: 'sandbox BYOK bridge', metadata: { ...model, vendor: 'host', targetChatSessionType: 'remote-cloudsandbox_environment-one-copilot', byokModelIdentifier: 'private/model' }, expected: 'byok' },
		{ name: 'known non-Copilot host provider', metadata: { ...model, vendor: 'host', targetChatSessionType: 'agent-host-claude' }, expected: 'other' },
		{ name: 'explicitly unknown host provider', metadata: { ...model, vendor: 'host', targetChatSessionType: 'agent-host-unresolved' }, expected: 'unknown' },
		{ name: 'host BYOK bridge', metadata: { ...model, vendor: 'host', targetChatSessionType: 'agent-host-copilotcli', byokModelIdentifier: 'private/model' }, expected: 'byok' },
		{ name: 'empty BYOK bridge takes precedence over Copilot', metadata: { ...model, vendor: 'host', targetChatSessionType: 'agent-host-copilotcli', byokModelIdentifier: '' }, expected: 'byok' },
		{ name: 'empty BYOK bridge takes precedence over unknown host', metadata: { ...model, vendor: 'host', targetChatSessionType: 'private-host', byokModelIdentifier: '' }, expected: 'byok' },
		{ name: 'unresolved host provider', metadata: { ...model, vendor: 'host', targetChatSessionType: 'private-host' }, expected: 'unknown' },
		{ name: 'other catalog', metadata: { ...model, vendor: 'private-vendor' }, expected: 'other' },
	]) {
		test(name, () => {
			const context = setupContext(metadata);
			context.complete('error');
			assert.deepStrictEqual(context.events.map(event => event.selectedModelSource), [expected]);
		});
	}

	for (const { sessionType, agentId } of [
		{ sessionType: 'agent-host-acp-CANARY', agentId: 'agent-host-acp-CANARY' },
		{ sessionType: 'remote-cloudsandbox_environment-one-acp-CANARY', agentId: 'remote-cloudsandbox_environment-one-acp-CANARY' },
		// A peer chat keeps its parent session's type, but the model and the participant are the peer agent's.
		{ sessionType: 'agent-host-copilotcli', agentId: 'agent-host-acp-CANARY', modelTarget: 'agent-host-acp-CANARY' },
	] as { sessionType: string; agentId: string; modelTarget?: string }[]) {
		test(`does not report a configured ACP agent id or its model ids on ${sessionType} as ${agentId}`, () => {
			const modelTarget = (sessionType === 'agent-host-copilotcli' ? 'agent-host-acp-CANARY' : sessionType);
			const context = setupContext({ ...model, vendor: 'host', targetChatSessionType: modelTarget }, 'CANARY-model', undefined, sessionType, agentId);
			context.complete('success');
			assert.deepStrictEqual(context.events.map(event => ({ agent: event.agent, model: event.model })), [{ agent: agentId.startsWith('remote-') ? 'remote-agent-host' : 'agent-host-acp', model: undefined }]);
			assert.strictEqual(JSON.stringify(context.events).includes('CANARY'), false);
		});
	}

	test('absent selection remains unknown', () => {
		const context = setupContext(model, '');
		context.complete('error');
		assert.deepStrictEqual(context.events.map(event => event.selectedModelSource), ['unknown']);
	});

	test('missing SKU is not filled from later entitlement state', () => {
		const context = setupContext(undefined, 'unresolved', {});
		context.changeContext();
		context.complete('error');
		assert.deepStrictEqual(context.events.map(event => ({
			requestStartCopilotSku: event.requestStartCopilotSku, selectedModelSource: event.selectedModelSource,
		})), [{ requestStartCopilotSku: undefined, selectedModelSource: 'unknown' }]);
	});
});
