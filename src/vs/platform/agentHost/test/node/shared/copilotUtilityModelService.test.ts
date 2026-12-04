/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import type { ITelemetryData } from '../../../../telemetry/common/telemetry.js';
import { NullTelemetryServiceShape, TelemetryTrustedValue } from '../../../../telemetry/common/telemetryUtils.js';
import { AgentCompletionRequestError, AgentUtilityModelUnavailableError, type IAgent, type IAgentCompletionRequest, type IAgentUtilityModelCompletionResult } from '../../../common/agent.js';
import type { IAgentHostGitHubTelemetryContext, TelemetryMeasurements, TelemetryProps } from '../../../node/agentHostRestrictedTelemetry.js';
import { IAgentHostProviderService } from '../../../node/agentHostProviderService.js';
import type { ICopilotApiService } from '../../../node/shared/copilotApiService.js';
import { CopilotUtilityModelService } from '../../../node/shared/copilotUtilityModelService.js';

class RecordingTelemetryService extends NullTelemetryServiceShape {
	readonly events: { stream: 'microsoft' | 'github'; context?: IAgentHostGitHubTelemetryContext; data?: ITelemetryData | TelemetryProps; measurements?: TelemetryMeasurements }[] = [];

	override publicLog2(_name?: string, data?: ITelemetryData): void {
		this.events.push({ stream: 'microsoft', data });
	}

	sendGHTelemetryEventForContext(context: IAgentHostGitHubTelemetryContext, _name: string, properties?: TelemetryProps, measurements?: TelemetryMeasurements): void {
		this.events.push({ stream: 'github', context, data: properties, measurements });
	}
}

suite('CopilotUtilityModelService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function setup(complete: ((request: IAgentCompletionRequest, githubToken: string) => Promise<IAgentUtilityModelCompletionResult>) | undefined) {
		const agents = [
			upcastPartial<IAgent>({ id: 'claude' }),
			upcastPartial<IAgent>({ id: 'copilot', completeWithUtilityModel: complete && ((request, githubToken) => complete(request, githubToken)) }),
		];
		const providerService = new class extends mock<IAgentHostProviderService>() {
			override getProviders() { return agents; }
		}();
		const copilotApiService = upcastPartial<ICopilotApiService>({
			resolveRestrictedTelemetryContext: async token => ({ restrictedTelemetryEnabled: false, trackingId: `tracking-${token}`, telemetryEndpoint: undefined }),
		});
		const telemetryService = new RecordingTelemetryService();
		const service = new CopilotUtilityModelService(providerService, copilotApiService, telemetryService, new NullLogService());
		return { service, telemetryService };
	}

	const request = { messages: [{ role: 'system', content: 'rules' }, { role: 'system', content: 'more rules' }, { role: 'user', content: 'request' }], maxTokens: 32, telemetry: { source: 'title', agentSessionId: 'session-1' } } as const;

	test('runs a request on the agent that runs Copilot utility models, and reports it on both streams without content', async () => {
		const requests: unknown[] = [];
		const { service, telemetryService } = setup(async (completion, githubToken) => {
			requests.push({ completion, githubToken });
			return { text: 'Generated title', model: 'gpt-4o-mini', modelInvoked: 'gpt-4o-mini-2024-07-18', finishReason: 'stop', serviceRequestId: 'service-1', gitHubRequestId: 'github-1', usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: 4 } };
		});
		const text = await service.chatCompletion('gh-token', request, CancellationToken.None);
		await timeout(0);
		const [microsoft, github] = telemetryService.events;
		assert.deepStrictEqual({ text, requests, microsoft: { ...microsoft.data, timeToComplete: typeof microsoft.data?.timeToComplete }, github: { ...github, measurements: { ...github.measurements, timeToComplete: typeof github.measurements?.timeToComplete } } }, {
			text: 'Generated title',
			requests: [{ completion: { system: 'rules\n\nmore rules', prompt: 'request', maxOutputTokens: 32 }, githubToken: 'gh-token' }],
			microsoft: { source: 'title', initiatorType: 'agent', requestKind: 'conversation-background', outcome: 'success', reason: 'stop', gitHubRequestId: 'github-1', copilotServiceRequestId: 'service-1', agentSessionId: 'session-1', model: new TelemetryTrustedValue('gpt-4o-mini'), modelInvoked: new TelemetryTrustedValue('gpt-4o-mini-2024-07-18'), isBYOK: -1, promptTokenCount: 20, promptCacheTokenCount: 4, completionTokens: 5, tokenCount: 25, timeToComplete: 'number' },
			github: {
				stream: 'github',
				context: { trackingId: 'tracking-gh-token', telemetryEndpoint: undefined },
				data: { source: 'title', initiatorType: 'agent', requestKind: 'conversation-background', outcome: 'success', reason: 'stop', gitHubRequestId: 'github-1', copilotServiceRequestId: 'service-1', conversationId: 'session-1', model: 'gpt-4o-mini', modelInvoked: 'gpt-4o-mini-2024-07-18' },
				measurements: { isBYOK: -1, promptTokenCount: 20, promptCacheTokenCount: 4, completionTokens: 5, tokenCount: 25, timeToComplete: 'number' },
			},
		});
	});

	test('reports a failed request with its status, and no call that fails before reaching a utility model', async () => {
		const outcomes: Record<string, unknown> = {};
		const cases: Record<string, (() => Promise<IAgentUtilityModelCompletionResult>) | undefined> = {
			requestFailed: () => Promise.reject(new AgentCompletionRequestError('Forbidden', 'gpt-4o-mini', 403, 'service-1', 'github-1')),
			emptyResponse: async () => ({ text: '', model: 'gpt-4o-mini' }),
			noUtilityModel: () => Promise.reject(new AgentUtilityModelUnavailableError('none')),
			noAgent: undefined,
		};
		for (const [name, complete] of Object.entries(cases)) {
			const { service, telemetryService } = setup(complete);
			const error = await service.chatCompletion('gh-token', request, CancellationToken.None).then(() => undefined, err => err.constructor.name);
			await timeout(0);
			outcomes[name] = { error, reported: telemetryService.events.filter(event => event.stream === 'microsoft').map(event => ({ outcome: event.data?.outcome, httpStatus: event.data?.httpStatus })) };
		}
		assert.deepStrictEqual(outcomes, {
			requestFailed: { error: 'AgentCompletionRequestError', reported: [{ outcome: 'error', httpStatus: 403 }] },
			emptyResponse: { error: 'AgentCompletionRequestError', reported: [{ outcome: 'error', httpStatus: undefined }] },
			noUtilityModel: { error: 'AgentUtilityModelUnavailableError', reported: [] },
			noAgent: { error: 'AgentUtilityModelUnavailableError', reported: [] },
		});
	});
});
