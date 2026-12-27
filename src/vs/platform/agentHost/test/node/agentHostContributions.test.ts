/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ArtifactIntegrationRegistry, IArtifactIntegrationRegistry } from '../../../artifactIntegrations/common/artifactIntegrationRegistry.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { NullLogService, ILogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AgentHostTelemetryReporter, IAgentHostTelemetryReporter } from '../../node/agentHostTelemetryReporter.js';
import { AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, IAgentHostChangesetOperationService, IChangesetOperationContext, IChangesetOperationContribution } from '../../common/agentHostChangesetOperationService.js';
import { IAgentHostChangesetService } from '../../common/agentHostChangesetService.js';
import { buildBranchChangesetUri, ChangesetKind } from '../../common/changesetUri.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { IAgentHostPullRequestStatusService } from '../../node/agentHostPullRequestStatusService.js';
import { activateAgentHostContributions, registerChangesetOperationContributions } from '../../node/agentHostContributions.js';
import { AgentHostPullRequestOperationHandler } from '../../node/agentHostPullRequestOperationHandler.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { IAgentHostGitHubEndpointService } from '../../node/agentHostGitHubEndpointService.js';
import { IAgentHostGitHubService } from '../../node/agentHostGitHubService.js';
import { AgentHostArtifactEventService, IAgentHostArtifactEventService } from '../../node/artifactIntegrations/agentHostArtifactRuntime.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { AgentHostDatabase } from '../../node/agentHostDatabase.js';
import { createTestSessionStateStore } from './chatMetadataTestHelpers.js';
import { createNullSessionDataService } from '../common/sessionTestHelpers.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

class TestChangesetOperationService extends Disposable implements IAgentHostChangesetOperationService {
	declare readonly _serviceBrand: undefined;

	readonly contributions: IChangesetOperationContribution[] = [];
	disposedRegistrationCount = 0;

	constructor(private readonly _failingRegistration?: number) {
		super();
	}

	registerContribution(contribution: IChangesetOperationContribution) {
		this.contributions.push(contribution);
		if (this.contributions.length === this._failingRegistration) {
			contribution.dispose();
			throw new Error('Contribution registration failed');
		}
		return toDisposable(() => {
			this.disposedRegistrationCount++;
			contribution.dispose();
		});
	}
	updateOperations(): void { }
	scheduleRelatedOperationsUpdate(): void { }
	scheduleOwnerOperationsUpdate(): void { }
	getOperations() { return []; }
	async invokeChangesetOperation(): Promise<never> { throw new Error('Not implemented'); }
}

const nullGitStateService: IAgentHostGitStateService = {
	_serviceBrand: undefined,
	onDidRefreshSessionGitState: Event.None,
	onDidChangeSessionGitHubState: Event.None,
	async refreshSessionGitState() { },
	getMaterializedWorktreeMeta() { return undefined; },
	async setFolderGitState() { },
	async resolveSessionBaseBranchRef() { return undefined; },
	async setSessionGitHubState() { },
	async recordSessionMerge() { },
	async attachSessionGitHubPullRequest() { },
};

const nullPullRequestStatusService: IAgentHostPullRequestStatusService = {
	_serviceBrand: undefined,
	onDidChangePullRequestStatus: Event.None,
	getPullRequestStatus() { return undefined; },
	markPullRequestMerged() { },
	async refresh() { },
	async resolveForLifecycle() { return undefined; },
	dispose() { },
};

suite('AgentHostContributions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createServices(changesetOperationService: IAgentHostChangesetOperationService) {
		const logService = new NullLogService();
		const sessionDataService = createNullSessionDataService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const artifacts = disposables.add(new ArtifactIntegrationRegistry());
		const github = new class extends mock<IAgentHostGitHubService>() {
			override readonly onDidChangeRepositoryClient = Event.None;
		}();
		const services = new ServiceCollection(
			[IAgentHostStateManager, stateManager],
			[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
			[IAgentHostChangesetOperationService, changesetOperationService],
			[IAgentHostChangesetService, new class extends mock<IAgentHostChangesetService>() { }()],
			[IAgentHostGitStateService, nullGitStateService],
			[IAgentHostPullRequestStatusService, nullPullRequestStatusService],
			[IAgentConfigurationService, disposables.add(new AgentConfigurationService(stateManager, logService))],
			[IArtifactIntegrationRegistry, artifacts],
			[IAgentHostGitHubService, github],
			[IAgentHostGitHubEndpointService, new class extends mock<IAgentHostGitHubEndpointService>() { }()],
			[IAgentHostGitService, new TestAgentHostGitService()],
			[IAgentHostArtifactEventService, disposables.add(new AgentHostArtifactEventService())],
			[ISessionDataService, sessionDataService],
			[IAgentHostSessionStateStore, createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), sessionDataService)],
			[IAgentHostTelemetryReporter, new AgentHostTelemetryReporter(NullTelemetryService)],
			[ILogService, logService],
		);
		return { stateManager, artifacts, instantiationService: disposables.add(new InstantiationService(services, /*strict*/ true)) };
	}

	test('disposes earlier registrations when activation fails', () => {
		const changesetOperationService = disposables.add(new TestChangesetOperationService(2));
		const { artifacts, instantiationService } = createServices(changesetOperationService);

		assert.throws(
			() => instantiationService.invokeFunction(accessor => activateAgentHostContributions(accessor, instantiationService)),
			/Contribution registration failed/,
		);
		assert.deepStrictEqual({ disposedChangesets: changesetOperationService.disposedRegistrationCount, remainingArtifactIntegrations: artifacts.integrations.get().length },
			{ disposedChangesets: 1, remainingArtifactIntegrations: 0 });
	});

	test('offers Create PR ahead of Merge Changes, so that clients show Create PR as the primary action', () => {
		const changesetOperationService = disposables.add(new TestChangesetOperationService());
		const { stateManager, instantiationService } = createServices(changesetOperationService);
		const sessionKey = 'agent:/session';
		stateManager.createSession({
			resource: sessionKey,
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			workingDirectories: ['file:///repo.worktrees/session'],
			project: { uri: 'file:///repo', displayName: 'repo' },
			defaultChat: buildDefaultChatUri(sessionKey),
		});
		stateManager.setSessionConfig(sessionKey, {
			schema: { type: 'object', properties: {} },
			values: { [SessionConfigKey.Isolation]: 'worktree', [SessionConfigKey.Branch]: 'main' },
		});
		stateManager.dispatchServerAction(sessionKey, { type: ActionType.SessionReady });
		disposables.add(registerChangesetOperationContributions(changesetOperationService, instantiationService));

		// A worktree on a github.com repository with changes and no pull request, which both Create PR and Merge Changes apply to
		const context: IChangesetOperationContext = {
			sessionKey,
			changesetUri: buildBranchChangesetUri(sessionKey),
			changesetKind: ChangesetKind.Branch,
			gitState: { branchName: 'agents/session', baseBranchName: 'main', hasGitHubRemote: true, uncommittedChanges: 1, outgoingChanges: 0 },
		};
		const operations = changesetOperationService.contributions.flatMap(contribution => contribution.getOperations(context) ?? []);
		const landing = new Set<string>([AgentHostPullRequestOperationHandler.OPERATION_CREATE_PR, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID]);

		assert.deepStrictEqual(
			operations.map(operation => operation.id).filter(id => landing.has(id)),
			[AgentHostPullRequestOperationHandler.OPERATION_CREATE_PR, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID],
		);
	});
});
