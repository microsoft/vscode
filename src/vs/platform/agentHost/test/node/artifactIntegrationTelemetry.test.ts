/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { observableValue } from '../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { ArtifactAutomationConfiguration, ArtifactRun } from '../../../artifactIntegrations/common/artifactIntegration.js';
import type { ArtifactIntegrationState, ArtifactStoredBinding } from '../../../artifactIntegrations/common/artifactIntegrationStore.js';
import { NullLogService } from '../../../log/common/log.js';
import { gitHubPullRequestArtifactIntegrationId, gitHubPullRequestArtifactOptions } from '../../common/githubPullRequestArtifact.js';
import type { IAgentHostArtifactAutomationChangedReport, IAgentHostArtifactRunSettledReport } from '../../node/agentHostTelemetryReporter.js';
import { ArtifactIntegrationTelemetry } from '../../node/artifactIntegrations/artifactIntegrationTelemetry.js';

suite('ArtifactIntegrationTelemetry', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const session = 'copilot:/session';

	function configuration(values: Record<string, boolean | string>, changes: Partial<ArtifactAutomationConfiguration> = {}): ArtifactAutomationConfiguration {
		return { revision: 0, values, generations: {}, disablements: {}, ...changes };
	}

	function binding(id: string, integrationId: string, config: ArtifactAutomationConfiguration): ArtifactStoredBinding {
		return {
			id, session, integrationId, runtimeId: 'host', credentialScope: 'scope', resourceKey: id,
			artifact: { id, resource: `https://github.com/octo/repo/pull/${id}`, label: id },
			options: gitHubPullRequestArtifactOptions, consent: {}, configuration: config, checkpoint: { revision: 0 },
		};
	}

	function run(id: string, changes: Partial<ArtifactRun>): ArtifactRun {
		return {
			id, bindingId: 'pr', integrationId: gitHubPullRequestArtifactIntegrationId, actionId: 'merge', actionKind: 'code', actionConsent: '', source: 'manual',
			requestId: id, state: 'running', createdAt: 1000, updatedAt: 1000, reason: '', dispatched: true, ...changes,
		};
	}

	test('reports each run once, when it first finishes after the ledger loaded, and Autopilot rules that change, with only built-in IDs', async () => {
		const loaded: ArtifactIntegrationState = {
			version: 1, authority: 'host', revision: 1,
			bindings: [binding('pr', gitHubPullRequestArtifactIntegrationId, configuration({ fixCI: true }))],
			runs: [run('earlier', { state: 'interrupted', indeterminate: true }), run('merge', {})],
		};
		const state = observableValue<ArtifactIntegrationState>('state', loaded);
		const runs: IAgentHostArtifactRunSettledReport[] = [];
		const automation: IAgentHostArtifactAutomationChangedReport[] = [];
		disposables.add(new ArtifactIntegrationTelemetry(
			{ state, initialize: async () => { } },
			{ artifactRunSettled: report => runs.push(report), artifactAutomationChanged: report => automation.push(report) },
			() => 'copilot',
			new NullLogService(),
		));
		await timeout(0);
		// Reconciling reopens interrupted runs: one that had finished before the ledger loaded, and one that finishes now.
		state.set({ ...loaded, revision: 2, runs: [run('earlier', {}), run('merge', { state: 'interrupted', indeterminate: true, updatedAt: 1500 })] }, undefined);
		state.set({ ...loaded, revision: 3, runs: [run('earlier', {}), run('merge', {})] }, undefined);

		state.set({
			...loaded, revision: 4,
			bindings: [
				binding('pr', gitHubPullRequestArtifactIntegrationId, configuration({ fixCI: false, merge: 'ifUnchanged' }, {
					grants: { merge: { kind: 'user' } },
					disablements: { fixCI: { reason: 'Turned off after one unsuccessful attempt.', attempts: 1 } },
				})),
				binding('extension', 'publisher.integration', configuration({ addressReviews: true }, { grants: { addressReviews: { kind: 'agent', chat: 'chat' } } })),
			],
			runs: [
				run('earlier', { state: 'completed' }),
				run('merge', { state: 'completed', updatedAt: 3500 }),
				run('fix', { actionId: 'fixCI', actionKind: 'prompt', source: 'automation', optionId: 'fixCI', state: 'failed', retryOf: 'earlier', updatedAt: 1200 }),
				run('custom', { bindingId: 'extension', integrationId: 'publisher.integration', actionId: 'customAction', state: 'cancelled', dispatched: false, requestedBy: { kind: 'agent', chat: 'chat' } }),
			],
		}, undefined);

		assert.deepStrictEqual({ runs, automation }, {
			runs: [
				{ provider: 'copilot', session, integration: 'github.pullRequest', action: 'merge', option: 'none', source: 'manual', requestedBy: 'user', outcome: 'interrupted', dispatched: true, indeterminate: true, isRetry: false, durationMs: 500 },
				{ provider: 'copilot', session, integration: 'github.pullRequest', action: 'fixCI', option: 'fixCI', source: 'automation', requestedBy: 'none', outcome: 'failed', dispatched: true, indeterminate: false, isRetry: true, durationMs: 200 },
				{ provider: 'copilot', session, integration: 'other', action: 'other', option: 'none', source: 'manual', requestedBy: 'agent', outcome: 'cancelled', dispatched: false, indeterminate: false, isRetry: false, durationMs: 0 },
			],
			automation: [
				{ provider: 'copilot', session, integration: 'github.pullRequest', option: 'fixCI', value: 'off', enabled: false, cause: 'attemptLimit' },
				{ provider: 'copilot', session, integration: 'github.pullRequest', option: 'merge', value: 'ifUnchanged', enabled: true, cause: 'user' },
				{ provider: 'copilot', session, integration: 'other', option: 'other', value: 'on', enabled: true, cause: 'agent' },
			],
		});
	});
});
