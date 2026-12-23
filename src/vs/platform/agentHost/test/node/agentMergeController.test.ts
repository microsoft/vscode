/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { GitHubCredential, IGitHubCredentials } from '../../../github/common/githubCredentialService.js';
import { PullRequestMutationApi, PullRequestReplyAndResolveResult } from '../../../github/common/githubPullRequestMutationService.js';
import { PullRequestSnapshot, PullRequestSubscription, firstCredentialFailure } from '../../../github/common/githubPullRequestService.js';
import { IGitHubClient } from '../../../github/common/githubService.js';
import { isSamlEnforcementError } from '../../../github/common/githubTransport.js';
import { IPullRequestResources } from '../../../github/common/pullRequestResourceService.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import type { IAgent } from '../../common/agent.js';
import { IAgentHostChatContributionContext } from '../../common/agentHostChatContributionsService.js';
import { captureCredentialSource, type IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostAutoApprovePolicyRestrictedConfigKey, platformRootSchema, platformSessionSchema } from '../../common/agentHostSchema.js';
import { getWorkingDirectoryKey, getWorkingDirectoryScopeId } from '../../common/agentHostWorkingDirectories.js';
import { buildFolderChangesetOwnerUri } from '../../common/changesetUri.js';
import { AgentMergeConfigKey, agentMergeDisableReasons, agentMergeEnabledNotice, agentMergeGateFragments, agentMergeMissingPullRequestNotice, agentMergeRootConfigSchema, agentMergeSingleSignOnNotice, defaultAgentMergeConfiguration, readAgentMergeChatInjectedConfigurations, readAgentMergeFolderState, readAgentMergeSessionState } from '../../common/agentMerge.js';
import { createPullRequestOperationMeta } from '../../common/meta/agentPullRequestOperationMeta.js';
import { AgentSystemNotificationKind } from '../../common/meta/agentSystemNotificationMeta.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { ActionType } from '../../common/state/protocol/common/actions.js';
import { AhpErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { ChatOriginKind, MessageKind, SessionStatus, buildChatUri, buildDefaultChatUri, createErrorResponsePart, withFolderGitHubState, withSessionGitHubState, withSessionGitState, type SessionSummary, type SessionSummaryMeta, withFolderScopeGitState } from '../../common/state/sessionState.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { AgentHostGitHubEndpointService } from '../../node/agentHostGitHubEndpointService.js';
import { AgentHostGitHubService, type IAgentHostGitHubService } from '../../node/agentHostGitHubService.js';
import type { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentMergeController } from '../../node/agentMergeController.js';
import { AgentMergeTools } from '../../node/agentMergeTools.js';
import { PullRequestChatContribution } from '../../node/chatContributions/pullRequest/pullRequestChatContribution.js';
import { IAgentHostPullRequestAutopilotService } from '../../node/agentHostPullRequestAutopilot.js';
import { AgentHostArtifactEventService } from '../../node/artifactIntegrations/agentHostArtifactRuntime.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { createTestGitHubEndpointService } from './testGitHubEndpointService.js';
import { createTestGitHubService } from './testGitHubService.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

let sessionCounter = 0;

function createProviderService(getAutonomousSessionConfig: NonNullable<IAgent['getAutonomousSessionConfig']>): IAgentHostProviderService {
	const provider = new class extends mock<IAgent>() {
		override getAutonomousSessionConfig(config: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
			return getAutonomousSessionConfig(config);
		}
	}();
	return new class extends mock<IAgentHostProviderService>() {
		override getProviderForSession(): IAgent {
			return provider;
		}
	}();
}

const noopGitService = new class extends TestAgentHostGitService {
	override async getCurrentBranchName(directory: URI): Promise<string | undefined> { return directory.toString() === OTHER_REPOSITORY ? 'feature-tools' : 'feature'; }
	override async getRepositoryRoot(): Promise<URI | undefined> { return undefined; }
}();

/** The default chat's effective mode and approvals, and the elevation Agent Merge recorded for it. */
function defaultChatConfig(configurationService: AgentConfigurationService, session: string) {
	const chat = buildDefaultChatUri(session);
	const values = configurationService.getChatConfigValues({ session, chat });
	return {
		mode: values?.[SessionConfigKey.Mode],
		autoApprove: values?.[SessionConfigKey.AutoApprove],
		injected: readAgentMergeChatInjectedConfigurations(configurationService.getSessionConfigValues(session)).get(chat),
	};
}

/** Gives `session` the platform schema with no property a chat may set, so Agent Merge elevates session-wide. */
function setSchemaWithoutChatProperties(stateManager: AgentHostStateManager, session: string): void {
	const protocol = platformSessionSchema.toProtocol();
	stateManager.setSessionConfig(session, {
		schema: { ...protocol, properties: Object.fromEntries(Object.entries(protocol.properties).map(([key, property]) => [key, { ...property, chatMutable: undefined }])) },
		values: {},
	});
}

suite('AgentMergeController', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('injects autonomous configuration and conditionally restores user values', () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({
			[AgentMergeConfigKey.Enabled]: true,
		});
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
		}();
		const endpointService = disposables.add(new AgentHostGitHubEndpointService(configurationService, logService));
		disposables.add(new AgentMergeController(
			{
				startTurn: () => false,
				cancelTurn: () => { },
				postNotice: () => { },
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			noopGitService,
			createTestGitHubService(),
			endpointService,
			createProviderService(() => ({
				[SessionConfigKey.Mode]: 'autopilot',
				[SessionConfigKey.AutoApprove]: 'assisted',
			})),
			logService,
		));
		const session = 'copilot:/agent-merge-controller';
		stateManager.createSession(summary(session));
		stateManager.setSessionConfig(session, {
			schema: platformSessionSchema.toProtocol(),
			values: {},
		});
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		const injected = { ...defaultChatConfig(configurationService, session), agentMerge: readAgentMergeSessionState(configurationService.getSessionConfigValues(session)) };
		// The user changes the chat's mode while Agent Merge runs, then turns it off.
		configurationService.updateChatConfig({ session, chat: buildDefaultChatUri(session) }, { [SessionConfigKey.Mode]: 'plan' });
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: false } });
		const restored = { ...defaultChatConfig(configurationService, session), agentMerge: readAgentMergeSessionState(configurationService.getSessionConfigValues(session)) };

		assert.deepStrictEqual({
			injected,
			restored,
			rootEnabled: configurationService.getRootValue(agentMergeRootConfigSchema, AgentMergeConfigKey.Enabled),
		}, {
			injected: {
				mode: 'autopilot',
				autoApprove: 'assisted',
				// The chat had no values of its own, so restoring falls back to the session's.
				injected: {
					previous: {},
					applied: {
						[SessionConfigKey.Mode]: 'autopilot',
						[SessionConfigKey.AutoApprove]: 'assisted',
					},
				},
				agentMerge: { enabled: true },
			},
			restored: {
				mode: 'plan',
				autoApprove: 'default',
				injected: undefined,
				agentMerge: { enabled: false },
			},
			rootEnabled: true,
		});
	});

	test('elevates properties no chat may set session-wide', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		setSchemaWithoutChatProperties(stateManager, session);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const values = configurationService.getSessionConfigValues(session);
		const injected = { mode: values?.[SessionConfigKey.Mode], autoApprove: values?.[SessionConfigKey.AutoApprove], session: readAgentMergeSessionState(values)?.injectedConfiguration, chat: defaultChatConfig(configurationService, session).injected };
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: false } });
		const restoredValues = configurationService.getSessionConfigValues(session);

		assert.deepStrictEqual({ injected, restored: [restoredValues?.[SessionConfigKey.Mode], restoredValues?.[SessionConfigKey.AutoApprove]] }, {
			injected: {
				mode: 'autopilot',
				autoApprove: 'assisted',
				session: {
					previous: { [SessionConfigKey.Mode]: 'interactive', [SessionConfigKey.AutoApprove]: 'default' },
					applied: { [SessionConfigKey.Mode]: 'autopilot', [SessionConfigKey.AutoApprove]: 'assisted' },
				},
				chat: undefined,
			},
			restored: ['interactive', 'default'],
		});
	});

	test('artifact integrations do not inherit Agent Merge elevated permissions', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		setSchemaWithoutChatProperties(stateManager, session);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive', [SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const values = () => {
			const config = configurationService.getSessionConfigValues(session);
			return [config?.[SessionConfigKey.Mode], config?.[SessionConfigKey.AutoApprove], readAgentMergeSessionState(config)?.enabled];
		};
		const before = values();
		configurationService.updateRootConfig({ [AgentHostArtifactIntegrationsConfigKey]: true });
		const integrations = values();
		configurationService.updateRootConfig({ [AgentHostArtifactIntegrationsConfigKey]: false });
		assert.deepStrictEqual({ before, integrations, restored: values() }, {
			before: ['autopilot', 'assisted', true],
			integrations: ['interactive', 'default', true],
			restored: ['autopilot', 'assisted', true],
		});
	});

	test('tool enablement preserves autonomous configuration injection and restoration', async () => {
		const { stateManager, configurationService, controller, session } = createControllerHarness(disposables);
		const tools = disposables.add(new AgentMergeTools(
			() => controller.isEnabled(),
			session => controller.getTurnContext(session),
			(session, enabled, overrides) => controller.setEnabled(session, enabled, overrides),
			new NullLogService(),
			stateManager,
			configurationService,
		));
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: false, overrides: { fixCI: false } },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		await tools.setEnabled(session, true);
		const enabledState = readAgentMergeSessionState(configurationService.getSessionConfigValues(session));
		const enabled = { ...defaultChatConfig(configurationService, session), agentMerge: enabledState };
		await tools.setEnabled(session, false);
		const disabled = { ...defaultChatConfig(configurationService, session), agentMerge: readAgentMergeSessionState(configurationService.getSessionConfigValues(session)) };

		assert.deepStrictEqual({ enabled, disabled }, {
			enabled: {
				mode: 'autopilot',
				autoApprove: 'assisted',
				injected: {
					previous: {},
					applied: {
						[SessionConfigKey.Mode]: 'autopilot',
						[SessionConfigKey.AutoApprove]: 'assisted',
					},
				},
				agentMerge: {
					enabled: true,
					overrides: { fixCI: false },
					target: enabledState?.target,
				},
			},
			disabled: {
				mode: 'interactive',
				autoApprove: 'default',
				injected: undefined,
				agentMerge: { enabled: false, overrides: { fixCI: false } },
			},
		});
	});

	test('tools enable Agent Merge for the invoking chat folder', async () => {
		const { stateManager, configurationService, controller, gitService, session } = createControllerHarness(disposables);
		const peerChat = buildChatUri(session, 'peer');
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, buildDefaultChatUri(session)), { workingDirectories: [OTHER_REPOSITORY] });
		const branchReads: string[] = [];
		gitService.getCurrentBranchName = async directory => {
			branchReads.push(directory.toString());
			return 'feature-tools';
		};
		const tools = disposables.add(new AgentMergeTools(
			() => controller.isEnabled(),
			chat => controller.getTurnContext(chat),
			(chat, enabled, overrides) => controller.setEnabled(chat, enabled, overrides),
			new NullLogService(),
			stateManager,
			configurationService,
		));

		const result = JSON.parse(await tools.setEnabled(peerChat, true));
		const folderKey = getWorkingDirectoryKey(OTHER_REPOSITORY);
		const folder = readAgentMergeFolderState(configurationService.getSessionConfigValues(session), folderKey, getWorkingDirectoryKey(REPOSITORY));

		assert.deepStrictEqual({
			result,
			branchReads,
			folder: { enabled: folder?.enabled, chat: folder?.chat, branch: folder?.target?.branchName },
			primary: readAgentMergeFolderState(configurationService.getSessionConfigValues(session), getWorkingDirectoryKey(REPOSITORY), getWorkingDirectoryKey(REPOSITORY)),
		}, {
			result: { enabled: true, configuration: defaultAgentMergeConfiguration, monitoring: 'waitingForPullRequest', target: { branchName: 'feature-tools' } },
			branchReads: [OTHER_REPOSITORY],
			folder: { enabled: true, chat: peerChat, branch: 'feature-tools' },
			primary: undefined,
		});
	});

	test('keeps session-wide elevation until the last enabled folder stops', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		setSchemaWithoutChatProperties(stateManager, session);
		const repoKey = getWorkingDirectoryKey(REPOSITORY);
		const otherKey = getWorkingDirectoryKey(OTHER_REPOSITORY);
		const values = {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMergeFolders]: {
				[repoKey]: { enabled: true },
				[otherKey]: { enabled: true },
			},
		};
		configurationService.updateSessionConfig(session, values);
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		const pick = () => {
			const values = configurationService.getSessionConfigValues(session);
			return { mode: values?.[SessionConfigKey.Mode], autoApprove: values?.[SessionConfigKey.AutoApprove] };
		};
		const injected = pick();
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: {
				[repoKey]: { enabled: false },
				[otherKey]: { enabled: true },
			},
		});
		const oneRemaining = pick();
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: {
				[repoKey]: { enabled: false },
				[otherKey]: { enabled: false },
			},
		});
		const restored = pick();

		assert.deepStrictEqual({ injected, oneRemaining, restored }, {
			injected: { mode: 'autopilot', autoApprove: 'assisted' },
			oneRemaining: { mode: 'autopilot', autoApprove: 'assisted' },
			restored: { mode: 'interactive', autoApprove: 'default' },
		});
	});

	test('same-chat native re-enablement refreshes the monitor sponsor only after the active turn settles', () => {
		const principal = { apiOrigin: 'https://api.github.com', userId: '1' };
		const first: IAgentHostCredentialSource = { principal, getCredential: request => ({ resource: request.resource, token: 'first', revision: 1, expiresAt: undefined }) };
		const second: IAgentHostCredentialSource = { principal, getCredential: request => ({ resource: request.resource, token: 'second', revision: 1, expiresAt: undefined }) };
		let selected = first;
		const captures: string[] = [];
		const gitHubService = createTestGitHubService();
		gitHubService.getAgentMergeCredentialSource = () => selected;
		gitHubService.captureSessionCredentialSource = (_chat, source) => {
			const captured = source ?? selected;
			captures.push(captured.getCredential({ resource: principal.apiOrigin })!.token);
			return captured;
		};
		const { stateManager, configurationService, session } = createControllerHarness(disposables, undefined, Event.None, gitHubService);
		const chat = buildDefaultChatUri(session);
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		stateManager.dispatchServerAction(chat, chatTurnStarted('running', 'Already admitted'));
		selected = second;
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true, overrides: { fixCI: false } },
		});
		const busyCaptures = [...captures];
		stateManager.dispatchServerAction(chat, chatTurnComplete('running', 1));
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true, overrides: { fixCI: true } },
		});
		assert.deepStrictEqual({ busyCaptures, captures }, { busyCaptures: ['first'], captures: ['first', 'second'] });
	});

	test('failed configuration sponsorship leaves configuration and the previous binding unchanged', () => {
		const principal = { apiOrigin: 'https://api.github.com', userId: '1' };
		const first: IAgentHostCredentialSource = { principal, getCredential: request => ({ resource: request.resource, token: 'first', revision: 1, expiresAt: undefined }) };
		let selected: IAgentHostCredentialSource | undefined = first;
		const gitHubService = createTestGitHubService();
		gitHubService.getAgentMergeCredentialSource = () => selected;
		gitHubService.getAgentMergeCredentialBinding = () => selected;
		gitHubService.bindAgentMergeCredentialSource = (_session, _chat, source) => { selected = source; };
		gitHubService.captureSessionCredentialSource = (_chat, source) => source
			? captureCredentialSource(source, [{ resource: principal.apiOrigin }])
			: undefined;
		const { stateManager, configurationService, controller, session } = createControllerHarness(disposables, undefined, Event.None, gitHubService);
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const missing: IAgentHostCredentialSource = { principal, getCredential: () => { throw new Error('Connection ended'); } };
		let dispatched = false;
		assert.throws(() => controller.dispatchConfigurationWithCredentials(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
		}, missing, () => { dispatched = true; }), /Connection ended/);
		assert.deepStrictEqual({
			dispatched,
			unchanged: selected === first,
			enabled: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.enabled,
		}, { dispatched: false, unchanged: true, enabled: undefined });
	});

	test('failed configuration sponsorship restores an absent explicit binding rather than pinning the execution default', () => {
		const authentication = disposables.add(new AgentHostAuthenticationService(new NullLogService()));
		const principal = { apiOrigin: 'https://api.github.com', userId: '1' };
		const source = (token: string): IAgentHostCredentialSource => ({
			principal, getCredential: request => ({ resource: request.resource, token, revision: 1, expiresAt: undefined }),
		});
		const first = source('first');
		const second = source('second');
		const gitHubService = createTestGitHubService();
		gitHubService.getAgentMergeCredentialBinding = chat => authentication.getSessionCredentialSource(chat, 'agentMerge');
		gitHubService.getAgentMergeCredentialSource = chat => gitHubService.getAgentMergeCredentialBinding(chat) ?? authentication.getSessionCredentialSource(chat);
		gitHubService.bindAgentMergeCredentialSource = (session, chat, source) => authentication.bindSessionCredentials(session, source, chat, 'agentMerge');
		gitHubService.captureSessionCredentialSource = (_chat, source) => source ? captureCredentialSource(source, [{ resource: principal.apiOrigin }]) : undefined;
		const { stateManager, controller, session } = createControllerHarness(disposables, undefined, Event.None, gitHubService);
		const chat = buildDefaultChatUri(session);
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		authentication.bindSessionCredentials(session, first, chat);
		assert.throws(() => controller.dispatchConfigurationWithCredentials(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
		}, second, () => { throw new Error('Configuration rejected'); }), /Configuration rejected/);
		authentication.bindSessionCredentials(session, second, chat);
		assert.deepStrictEqual({
			explicit: gitHubService.getAgentMergeCredentialBinding(chat),
			effectiveToken: gitHubService.getAgentMergeCredentialSource(chat)?.getCredential({ resource: principal.apiOrigin })?.token,
		}, { explicit: undefined, effectiveToken: 'second' });
	});

	test('configuration rollback restores the original binding before local credentials are disabled', () => {
		const changed = disposables.add(new Emitter<void>());
		let local = true;
		const endpoint = createTestGitHubEndpointService();
		const authentication = disposables.add(new AgentHostAuthenticationService(new NullLogService(), async () => assert.fail('Unexpected identity validation'), {
			isEnabled: () => local,
			getResources: () => [endpoint.getRepoResource(), endpoint.getCopilotResource()],
			onDidChange: changed.event,
		}));
		const github = disposables.add(new AgentHostGitHubService({}, authentication, endpoint, new NullLogService(), NullTelemetryService));
		const { stateManager, controller, session } = createControllerHarness(disposables, undefined, Event.None, github);
		const chat = buildDefaultChatUri(session);
		const principal = { apiOrigin: endpoint.getApiBaseUri(), userId: '1' };
		const first: IAgentHostCredentialSource = {
			principal, getCredential: request => ({ resource: request.resource, token: 'original-token', revision: 1, expiresAt: undefined }),
		};
		const second: IAgentHostCredentialSource = {
			principal, getCredential: request => ({ resource: request.resource, token: 'replacement-token', revision: 2, expiresAt: undefined }),
		};
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		github.bindAgentMergeCredentialSource(session, chat, first);
		assert.throws(() => controller.dispatchConfigurationWithCredentials(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
		}, second, () => { throw new Error('Configuration rejected'); }), /Configuration rejected/);
		local = false;
		changed.fire();
		assert.deepStrictEqual({
			sameBinding: github.getAgentMergeCredentialBinding(chat) === first,
			token: github.getAgentMergeCredentialSource(chat)?.getCredential({ resource: endpoint.getRepoResource().resource })?.token,
		}, { sameBinding: true, token: 'original-token' });
	});

	test('elevates a multi-root chat for any of its folders, and session-wide for a folder no chat has', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, { [SessionConfigKey.Mode]: 'interactive', [SessionConfigKey.AutoApprove]: 'default' });
		const defaultChat = buildDefaultChatUri(session);
		// The peer's first folder is elsewhere; the enabled folder is its second.
		const peerChat = buildChatUri(session, 'multi-root');
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, defaultChat), { workingDirectories: ['file:///first', OTHER_REPOSITORY] });
		// A later chat with the same folder loses the tie to the earlier one in the catalog.
		const laterChat = buildChatUri(session, 'later');
		stateManager.addChat(session, laterChat, creationTimeChatStorageResource(session, laterChat, defaultChat), { workingDirectories: ['file:///second', OTHER_REPOSITORY] });
		const orphanKey = getWorkingDirectoryKey('file:///no-chat');
		const read = () => ({
			session: [SessionConfigKey.Mode, SessionConfigKey.AutoApprove].map(key => configurationService.getSessionConfigValues(session)?.[key]),
			peer: configurationService.getChatOwnConfigValues({ session, chat: peerChat }),
			later: configurationService.getChatOwnConfigValues({ session, chat: laterChat }),
			defaultChat: configurationService.getChatOwnConfigValues({ session, chat: defaultChat }),
		});
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [getWorkingDirectoryKey(OTHER_REPOSITORY)]: { enabled: true } } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const secondFolder = read();
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [getWorkingDirectoryKey(OTHER_REPOSITORY)]: { enabled: false }, [orphanKey]: { enabled: true } } });
		const noChat = read();
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [getWorkingDirectoryKey(OTHER_REPOSITORY)]: { enabled: false }, [orphanKey]: { enabled: false } } });

		assert.deepStrictEqual({ secondFolder, noChat, none: read() }, {
			secondFolder: { session: ['interactive', 'default'], peer: { [SessionConfigKey.Mode]: 'autopilot', [SessionConfigKey.AutoApprove]: 'assisted' }, later: {}, defaultChat: {} },
			noChat: { session: ['autopilot', 'assisted'], peer: {}, later: {}, defaultChat: {} },
			none: { session: ['interactive', 'default'], peer: {}, later: {}, defaultChat: {} },
		});
	});

	test('never elevates a subagent that owns the folder\'s repairs, but a normal chat working in it', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, { [SessionConfigKey.Mode]: 'interactive', [SessionConfigKey.AutoApprove]: 'default' });
		const defaultChat = buildDefaultChatUri(session);
		// A subagent of the default chat works in the folder and comes first in the catalog, so it owns the folder's repairs.
		const subagent = buildChatUri(session, 'subagent');
		stateManager.addChat(session, subagent, creationTimeChatStorageResource(session, subagent, defaultChat), { workingDirectories: [OTHER_REPOSITORY], origin: { kind: ChatOriginKind.Tool, chat: defaultChat, toolCallId: 'spawn' } });
		const peerChat = buildChatUri(session, 'peer');
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, defaultChat), { workingDirectories: [OTHER_REPOSITORY] });
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [getWorkingDirectoryKey(OTHER_REPOSITORY)]: { enabled: true } } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		assert.deepStrictEqual({
			peer: configurationService.getChatOwnConfigValues({ session, chat: peerChat }),
			defaultChat: configurationService.getChatOwnConfigValues({ session, chat: defaultChat }),
		}, {
			peer: { [SessionConfigKey.Mode]: 'autopilot', [SessionConfigKey.AutoApprove]: 'assisted' },
			defaultChat: {},
		});
	});

	test('elevates the own values of the chat that owns each enabled folder, and restores them when it owns none', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		const protocol = platformSessionSchema.toProtocol();
		stateManager.setSessionConfig(session, {
			schema: {
				...protocol, properties: {
					...protocol.properties,
					[SessionConfigKey.Mode]: { ...protocol.properties[SessionConfigKey.Mode], chatMutable: true },
					[SessionConfigKey.AutoApprove]: { ...protocol.properties[SessionConfigKey.AutoApprove], chatMutable: true },
				}
			},
			values: { [SessionConfigKey.Mode]: 'interactive', [SessionConfigKey.AutoApprove]: 'default' },
		});
		const defaultChat = buildDefaultChatUri(session);
		const peerChat = buildChatUri(session, 'peer');
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, defaultChat), { workingDirectories: [OTHER_REPOSITORY], config: { values: { [SessionConfigKey.AutoApprove]: 'default' } } });
		const repoKey = getWorkingDirectoryKey(REPOSITORY);
		const otherKey = getWorkingDirectoryKey(OTHER_REPOSITORY);
		const snapshot = () => ({
			session: [SessionConfigKey.Mode, SessionConfigKey.AutoApprove].map(key => configurationService.getSessionConfigValues(session)?.[key]),
			defaultChat: [SessionConfigKey.Mode, SessionConfigKey.AutoApprove].map(key => configurationService.getChatConfigValues({ session, chat: defaultChat })?.[key]),
			peer: configurationService.getChatOwnConfigValues({ session, chat: peerChat }),
			elevation: Object.fromEntries([...readAgentMergeChatInjectedConfigurations(configurationService.getSessionConfigValues(session))].map(([chat, injected]) => [chat === defaultChat ? 'default' : 'peer', injected.previous])),
		});
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [repoKey]: { enabled: true }, [otherKey]: { enabled: true } } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const both = snapshot();
		// Narrowing does not wait for the peer's turn to end.
		stateManager.dispatchServerAction(peerChat, chatTurnStarted('peer-turn', 'go'));
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [repoKey]: { enabled: false }, [otherKey]: { enabled: true } } });
		const peerOnly = snapshot();
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [repoKey]: { enabled: false }, [otherKey]: { enabled: false } } });

		assert.deepStrictEqual({ both, peerOnly, none: snapshot() }, {
			both: {
				session: ['interactive', 'default'],
				defaultChat: ['autopilot', 'assisted'],
				peer: { [SessionConfigKey.AutoApprove]: 'assisted', [SessionConfigKey.Mode]: 'autopilot' },
				elevation: { default: {}, peer: { [SessionConfigKey.AutoApprove]: 'default' } },
			},
			peerOnly: {
				session: ['interactive', 'default'],
				defaultChat: ['interactive', 'default'],
				peer: { [SessionConfigKey.AutoApprove]: 'assisted', [SessionConfigKey.Mode]: 'autopilot' },
				elevation: { peer: { [SessionConfigKey.AutoApprove]: 'default' } },
			},
			none: {
				session: ['interactive', 'default'],
				defaultChat: ['interactive', 'default'],
				peer: { [SessionConfigKey.AutoApprove]: 'default' },
				elevation: {},
			},
		});
	});

	test('host-initiated disable restores injected configuration', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionIsArchivedChanged, isArchived: true });

		const values = configurationService.getSessionConfigValues(session);
		assert.deepStrictEqual({
			mode: values?.[SessionConfigKey.Mode],
			autoApprove: values?.[SessionConfigKey.AutoApprove],
			agentMerge: readAgentMergeSessionState(values),
		}, {
			mode: 'interactive',
			autoApprove: 'default',
			agentMerge: { enabled: false },
		});
	});

	test('runs a second folder in its owning chat while the default chat is busy', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		const peerChat = buildChatUri(session, 'peer');
		const otherKey = getWorkingDirectoryKey(OTHER_REPOSITORY);
		const started = new DeferredPromise<void>();
		const startTurns: { readonly chat: string; readonly prompt: string }[] = [];
		const source: IAgentHostCredentialSource = {
			principal: { apiOrigin: 'https://api.github.com', userId: '1' },
			getCredential: request => ({ resource: request.resource, token: 'captured-repair-token', revision: 1, expiresAt: undefined }),
		};
		const turnSources: (IAgentHostCredentialSource | undefined)[] = [];
		const notices: { readonly chat: string; readonly kind: AgentSystemNotificationKind }[] = [];
		const snapshot = repairSnapshot();
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override readonly getSessionGitState = (sessionKey: string) => {
				return sessionKey === peerChat ? { branchName: 'feature-tools', baseBranchName: 'main' } : undefined;
			};
			override async refreshSessionGitState(): Promise<void> { }
			override async attachSessionGitHubPullRequest(): Promise<void> { }
		}();
		disposables.add(new AgentMergeController(
			{
				startTurn: (chat, _turnId, prompt, credentials) => {
					startTurns.push({ chat, prompt });
					turnSources.push(credentials);
					started.complete();
					return true;
				},
				cancelTurn: () => { },
				postNotice: (chat, kind) => notices.push({ chat, kind }),
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			noopGitService,
			createTestGitHubService(new class extends mock<IGitHubClient>() {
				override readonly credentials = new class extends mock<IGitHubCredentials>() {
					override async getCredential(cancellationToken: CancellationToken): Promise<GitHubCredential> {
						return { account: snapshot.ref, token: 'test-token', generation: 1, cancellationToken };
					}
				}();
				override readonly pullRequests = new class extends mock<IPullRequestResources>() {
					override subscribePullRequest(): PullRequestSubscription {
						return {
							resource: { ref: snapshot.ref, snapshot: constObservable(snapshot) },
							refresh: async () => { },
							update: () => { },
							dispose: () => { },
						};
					}
				}();
			}(), Event.None, {}, source),
			disposables.add(new AgentHostGitHubEndpointService(configurationService, logService)),
			createProviderService(() => ({})),
			logService,
		));
		stateManager.createSession(summary(session));
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, buildDefaultChatUri(session)), { workingDirectories: [OTHER_REPOSITORY] });
		stateManager.setSessionConfig(session, { schema: platformSessionSchema.toProtocol(), values: {} });
		stateManager.setSessionMeta(session, withFolderGitHubState(undefined, otherKey, { pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature-tools' }));
		stateManager.dispatchServerAction(buildDefaultChatUri(session), chatTurnStarted('default-busy', 'busy'));

		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: {
				[otherKey]: { enabled: true, chat: peerChat },
			},
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await started.p;

		assert.deepStrictEqual({
			startTurns: startTurns.map(turn => ({ chat: turn.chat, hasPrompt: turn.prompt.includes('Build') })),
			notices,
			turnSources: turnSources.map(source => source?.getCredential({ resource: 'https://api.github.com' })?.token),
		}, {
			startTurns: [{ chat: peerChat, hasPrompt: true }],
			notices: [{ chat: peerChat, kind: AgentSystemNotificationKind.AgentMergeEnabled }],
			turnSources: ['captured-repair-token'],
		});
	});

	/**
	 * A session whose first folder is followed by `folderOnly`, repositories no chat works in first, each with its own Git
	 * state and pull request recorded, with the repair turns the controller starts, which run as turns of their chats when
	 * `runTurns` is set.
	 */
	function createFolderOnlyHarness(folderOnly: readonly string[] = [OTHER_REPOSITORY], runTurns = false) {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		const otherKey = getWorkingDirectoryKey(OTHER_REPOSITORY);
		const otherOwner = buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([OTHER_REPOSITORY]));
		const started = new DeferredPromise<void>();
		const startTurns: { readonly chat: string; readonly prompt: string; readonly turnId: string }[] = [];
		const onDidStartTurn = disposables.add(new Emitter<{ readonly chat: string; readonly prompt: string; readonly turnId: string }>());
		const owners = new Set(folderOnly.map(folder => buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([folder]))));
		const gitStateKeys: string[] = [];
		const snapshot = repairSnapshot();
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override readonly getSessionGitState = (sessionKey: string) => {
				return owners.has(sessionKey) ? { branchName: 'feature-tools', baseBranchName: 'main' } : undefined;
			};
			override async refreshSessionGitState(sessionKey: string): Promise<void> { gitStateKeys.push(sessionKey); }
			override async attachSessionGitHubPullRequest(sessionKey: string): Promise<void> { gitStateKeys.push(sessionKey); }
		}();
		disposables.add(new AgentMergeController(
			{
				startTurn: (chat, turnId, prompt) => {
					startTurns.push({ chat, prompt, turnId });
					if (runTurns) {
						stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'repair'));
					}
					started.complete();
					onDidStartTurn.fire({ chat, prompt, turnId });
					return true;
				},
				cancelTurn: () => { },
				postNotice: () => { },
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			noopGitService,
			createTestGitHubService(new class extends mock<IGitHubClient>() {
				override readonly credentials = new class extends mock<IGitHubCredentials>() {
					override async getCredential(cancellationToken: CancellationToken): Promise<GitHubCredential> {
						return { account: snapshot.ref, token: 'test-token', generation: 1, cancellationToken };
					}
				}();
				override readonly pullRequests = new class extends mock<IPullRequestResources>() {
					override subscribePullRequest(): PullRequestSubscription {
						return {
							resource: { ref: snapshot.ref, snapshot: constObservable(snapshot) },
							refresh: async () => { },
							update: () => { },
							dispose: () => { },
						};
					}
				}();
			}(), Event.None, {}),
			disposables.add(new AgentHostGitHubEndpointService(configurationService, logService)),
			createProviderService(() => ({})),
			logService,
		));
		stateManager.createSession({ ...summary(session), workingDirectories: [REPOSITORY, ...folderOnly] });
		stateManager.setSessionConfig(session, { schema: platformSessionSchema.toProtocol(), values: {} });
		// The session's refresh recorded each folder's own Git state
		let meta: SessionSummaryMeta | undefined;
		for (const folder of folderOnly) {
			meta = withFolderScopeGitState(meta, getWorkingDirectoryScopeId([folder]), { branchName: 'feature-tools', baseBranchName: 'main' }, [folder]);
			meta = withFolderGitHubState(meta, getWorkingDirectoryKey(folder), { pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature-tools' });
		}
		stateManager.setSessionMeta(session, meta);
		return { stateManager, configurationService, session, otherKey, otherOwner, started, startTurns, onDidStartTurn: onDidStartTurn.event, gitStateKeys };
	}

	test('runs a folder no chat works in first from its own Git state and pull request, in a chat covering it, naming its repository and changing its shared checkout in place', async () => {
		const { stateManager, configurationService, session, otherKey, otherOwner, started, startTurns, gitStateKeys } = createFolderOnlyHarness();

		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: {
				[otherKey]: { enabled: true },
			},
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await started.p;

		assert.deepStrictEqual({
			startTurns: startTurns.map(turn => ({
				chat: turn.chat,
				namesRepository: turn.prompt.includes(`repository at the path ${JSON.stringify(URI.parse(OTHER_REPOSITORY).fsPath)}`),
				// The user's shared checkout is changed in place, as turning on Agent Merge consents to: never moved first
				changesInPlace: turn.prompt.includes('By turning on Agent Merge, the user consented to changes in this checkout') && turn.prompt.includes('make the fix in place in this checkout'),
				asksToIsolate: /call the `?isolate_session`? tool/.test(turn.prompt),
			})),
			gitStateKeys: [...new Set(gitStateKeys)],
			target: readAgentMergeFolderState(stateManager.getSessionState(session)?.config?.values, otherKey, getWorkingDirectoryKey(REPOSITORY))?.target?.pullRequestUrl,
		}, {
			startTurns: [{ chat: buildDefaultChatUri(session), namesRepository: true, changesInPlace: true, asksToIsolate: false }],
			gitStateKeys: [otherOwner],
			target: 'https://github.com/octo/repo/pull/1',
		});
	});

	test('runs a folder no chat works in first once its owning chat, busy as Agent Merge was turned on for it, ends its turn', async () => {
		const { stateManager, configurationService, session, otherKey, started, startTurns } = createFolderOnlyHarness();
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.dispatchServerAction(buildDefaultChatUri(session), chatTurnStarted('user-turn', 'busy'));
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [otherKey]: { enabled: true } } });
		await timeout(10);
		const whileBusy = startTurns.length;

		stateManager.dispatchServerAction(buildDefaultChatUri(session), chatTurnComplete('user-turn', 0));
		await started.p;

		assert.deepStrictEqual({ whileBusy, after: startTurns.map(turn => turn.chat) }, { whileBusy: 0, after: [buildDefaultChatUri(session)] });
	});

	test('evaluates a folder no chat works in first once a repair of another such folder, in the chat that owns both, ends', async () => {
		const { stateManager, configurationService, session, otherKey, onDidStartTurn } = createFolderOnlyHarness([OTHER_REPOSITORY, THIRD_REPOSITORY], true);
		const thirdKey = getWorkingDirectoryKey(THIRD_REPOSITORY);
		// Its first evaluation that the chat does not keep busy records its target
		const hasThirdTarget = () => readAgentMergeFolderState(stateManager.getSessionState(session)?.config?.values, thirdKey, getWorkingDirectoryKey(REPOSITORY))?.target !== undefined;
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const firstRepair = Event.toPromise(onDidStartTurn);
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { [otherKey]: { enabled: true } } });
		const { turnId } = await firstRepair;
		// While the chat repairs the first, Agent Merge is turned on for the second
		const folders = configurationService.getSessionConfigValues(session)?.[SessionConfigKey.AgentMergeFolders] as Record<string, unknown> | undefined;
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMergeFolders]: { ...folders, [thirdKey]: { enabled: true } } });
		await timeout(10);
		const whileRepairing = hasThirdTarget();

		stateManager.dispatchServerAction(buildDefaultChatUri(session), chatTurnComplete(turnId, 0));
		await timeout(10);

		assert.deepStrictEqual({ whileRepairing, afterRepair: hasThirdTarget() }, { whileRepairing: false, afterRepair: true });
	});

	test('only the chat running a repair turn may use its authorization, and removing that chat ends the turn', async () => {
		const { stateManager, controller, session, peerChat, refreshes, start } = createPeerRepairHarness(disposables);
		const sameFolderChat = buildChatUri(session, 'same-folder');
		stateManager.addChat(session, sameFolderChat, creationTimeChatStorageResource(session, sameFolderChat, buildDefaultChatUri(session)), { workingDirectories: [OTHER_REPOSITORY] });
		await start();
		const authorized = { owner: controller.getTurnContext(peerChat) !== undefined, sameFolder: controller.getTurnContext(sameFolderChat) !== undefined };

		const refreshesBefore = refreshes.count;
		stateManager.removeChat(session, peerChat);
		await timeout(0);

		assert.deepStrictEqual({ authorized, refreshedAfterRemoval: refreshes.count > refreshesBefore }, {
			authorized: { owner: true, sameFolder: false },
			refreshedAfterRemoval: true,
		});
	});

	test('artifact integration mode stops only Agent Merge work and preserves the saved opt-in', async () => {
		const h = createPeerRepairHarness(disposables);
		const humanChat = buildDefaultChatUri(h.session);
		h.stateManager.dispatchServerAction(humanChat, chatTurnStarted('human-turn', 'Keep working'));
		await h.start();
		h.configurationService.updateRootConfig({ [AgentHostArtifactIntegrationsConfigKey]: true });
		const paused = { enabled: h.controller.isEnabled(), context: h.controller.getTurnContext(h.peerChat) };
		await assert.rejects(h.controller.setEnabled(h.peerChat, true), /disabled/);
		h.configurationService.updateRootConfig({ [AgentHostArtifactIntegrationsConfigKey]: false });
		assert.deepStrictEqual({
			paused, resumed: h.controller.isEnabled(), cancelled: h.cancelledTurns,
			humanTurn: h.stateManager.getChatState(humanChat)?.activeTurn?.id,
			preference: h.configurationService.getRootValue(agentMergeRootConfigSchema, AgentMergeConfigKey.Enabled),
			optIn: readAgentMergeFolderState(h.configurationService.getSessionConfigValues(h.session), h.otherKey, getWorkingDirectoryKey(REPOSITORY))?.enabled,
		}, { paused: { enabled: false, context: undefined }, resumed: true, cancelled: [h.peerChat], humanTurn: 'human-turn', preference: true, optIn: true });
	});

	suite('pending review handoff', () => {
		const pendingNotice = 'Agent Merge was disabled for this folder because a review reply is unpublished in your pending GitHub review. Handle the pending review on GitHub, then enable Agent Merge again to resume.';

		function createReviewReplyHarness() {
			const initial = repairSnapshot();
			const replies: Parameters<PullRequestMutationApi['replyAndResolveThread']>[] = [];
			const mutations = new class extends mock<PullRequestMutationApi>() {
				outcome: 'pending' | 'succeeded' | 'reconciled' | 'indeterminate' = 'pending';
				beforeReply: (() => Promise<void>) | undefined;
				override async replyAndResolveThread(...args: Parameters<PullRequestMutationApi['replyAndResolveThread']>): Promise<PullRequestReplyAndResolveResult> {
					replies.push(args);
					await this.beforeReply?.();
					const published = this.outcome === 'succeeded' || this.outcome === 'reconciled';
					const value = { id: `reply-${replies.length}`, state: published ? 'SUBMITTED' : 'PENDING', body: args[1].body, author: { login: 'viewer', association: 'MEMBER' } };
					const snapshot = h.snapshot.get();
					h.snapshot.set({
						...snapshot,
						reviewThreads: {
							...snapshot.reviewThreads,
							value: snapshot.reviewThreads.value!.map(thread => ({
								...thread,
								isResolved: published && args[1].resolve,
								comments: [...thread.comments, value],
							})),
						},
					}, undefined);
					return { reply: { outcome: this.outcome, value }, resolved: published && args[1].resolve };
				}
			}();
			const h = createPeerRepairHarness(disposables, undefined, {
				...initial,
				checks: { ...initial.checks, value: { ...initial.checks.value!, checks: [] } },
				reviewThreads: {
					status: 'ready', complete: true, headSha: 'head',
					value: [{ id: 'T1', isResolved: false, comments: [{ id: 'C1', body: 'Please fix this', author: { login: 'reviewer', association: 'MEMBER' } }] }],
				},
			}, mutations);
			const tools = disposables.add(new AgentMergeTools(
				() => h.controller.isEnabled(),
				chat => h.controller.getTurnContext(chat),
				(chat, enabled, overrides) => h.controller.setEnabled(chat, enabled, overrides),
				new NullLogService(),
				h.stateManager,
				h.configurationService,
			));
			const folderState = () => readAgentMergeFolderState(h.configurationService.getSessionConfigValues(h.session), h.otherKey, getWorkingDirectoryKey(REPOSITORY));
			const completeTurn = () => {
				const context = h.controller.getTurnContext(h.peerChat);
				assert.ok(context);
				h.stateManager.dispatchServerAction(h.peerChat, chatTurnComplete(context.turnId, 0));
			};
			return { ...h, tools, mutations, replies, folderState, completeTurn };
		}

		function withReviewReply(fn: (h: ReturnType<typeof createReviewReplyHarness>) => Promise<void>, configure?: (h: ReturnType<typeof createReviewReplyHarness>) => void): Promise<void> {
			return runWithFakedTimers({ useFakeTimers: true }, async () => {
				const h = createReviewReplyHarness();
				try {
					configure?.(h);
					await h.start();
					await fn(h);
				} finally {
					h.controller.dispose();
				}
			});
		}

		for (const ending of ['complete', 'cancel', 'error'] as const) {
			test(`waits for a pending reply confirmed after turn ${ending} before scheduling more repairs`, () => withReviewReply(async h => {
				const response = new DeferredPromise<void>();
				h.mutations.beforeReply = () => response.p;
				const context = h.controller.getTurnContext(h.peerChat)!;
				const reply = h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true);
				if (ending === 'complete') {
					h.completeTurn();
				} else if (ending === 'cancel') {
					h.stateManager.dispatchServerAction(h.peerChat, { type: ActionType.ChatTurnCancelled, turnId: context.turnId, duration: 0 });
				} else {
					h.stateManager.dispatchServerAction(h.peerChat, {
						type: ActionType.ChatError, turnId: context.turnId, duration: 0,
						part: createErrorResponsePart({ errorType: 'failed', message: 'Turn ended during reply' }),
					});
				}
				await timeout(11 * 60_000);
				const whileWriting = { enabled: h.folderState()?.enabled, turns: h.startTurns.length };
				await response.complete();
				await reply;
				await timeout(31 * 60_000);

				assert.deepStrictEqual({
					whileWriting,
					enabled: h.folderState()?.enabled,
					turns: h.startTurns.length,
					disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled),
				}, {
					whileWriting: { enabled: true, turns: 1 },
					enabled: false,
					turns: 1,
					disabledNotices: [{ chat: h.peerChat, kind: AgentSystemNotificationKind.AgentMergeDisabled, content: pendingNotice }],
				});
			}));
		}

		test('preserves ifUnchanged demotion across the pending handoff and re-enablement', () => {
			let localCommit = 'before-repair';
			return withReviewReply(async h => {
				localCommit = 'agent-repair-commit';
				await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true);
				h.completeTurn();
				await timeout(1);
				const stopped = h.folderState();
				await h.controller.setEnabled(h.peerChat, true);
				assert.deepStrictEqual({
					stopped: { enabled: stopped?.enabled, merge: stopped?.overrides?.mergePullRequest },
					reenabled: { enabled: h.folderState()?.enabled, merge: h.folderState()?.overrides?.mergePullRequest },
				}, {
					stopped: { enabled: false, merge: 'never' },
					reenabled: { enabled: true, merge: 'never' },
				});
			}, h => {
				h.configurationService.updateRootConfig({ [AgentMergeConfigKey.MergePullRequest]: 'ifUnchanged' });
				h.gitService.getRepositoryRoot = async () => URI.parse(OTHER_REPOSITORY);
				h.gitService.revParse = async () => localCommit;
			});
		});

		test('does not let a late pending reply stop a newly enabled folder runtime', () => withReviewReply(async h => {
			const response = new DeferredPromise<void>();
			h.mutations.beforeReply = () => response.p;
			const context = h.controller.getTurnContext(h.peerChat)!;
			const reply = h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true);
			h.stateManager.dispatchServerAction(h.peerChat, { type: ActionType.ChatTurnCancelled, turnId: context.turnId, duration: 0 });
			await h.controller.setEnabled(h.peerChat, false);
			await h.controller.setEnabled(h.peerChat, true);
			await response.complete();
			await reply;
			await timeout(1);
			assert.deepStrictEqual({
				enabled: h.folderState()?.enabled,
				pendingNotices: h.notices.filter(notice => notice.content === pendingNotice),
			}, { enabled: true, pendingNotices: [] });
		}));

		test('releases turn completion after a rejected reply without a pending handoff', () => withReviewReply(async h => {
			h.mutations.beforeReply = async () => { throw new Error('Reply rejected'); };
			await assert.rejects(h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true), /Reply rejected/);
			h.completeTurn();
			await timeout(11 * 60_000);
			assert.deepStrictEqual({
				enabled: h.folderState()?.enabled,
				turns: h.startTurns.length,
				pendingNotices: h.notices.filter(notice => notice.content === pendingNotice),
			}, { enabled: true, turns: 2, pendingNotices: [] });
		}));

		test('keeps a pending handoff when another reply in the turn is published', () => withReviewReply(async h => {
			await h.tools.replyToReviewThread(h.peerChat, 'T1', 'First reply', false);
			h.mutations.outcome = 'succeeded';
			await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Second reply', false);
			h.completeTurn();
			await timeout(1);
			assert.deepStrictEqual({
				enabled: h.folderState()?.enabled,
				pendingNotices: h.notices.filter(notice => notice.content === pendingNotice).length,
			}, { enabled: false, pendingNotices: 1 });
		}));

		test('does not block future evaluations when a repair turn is rejected synchronously', () => withReviewReply(async h => {
			h.turnStart.reject = false;
			await timeout(11 * 60_000);
			assert.deepStrictEqual({
				enabled: h.folderState()?.enabled,
				turns: h.startTurns.length,
				active: h.controller.getTurnContext(h.peerChat) !== undefined,
			}, { enabled: true, turns: 2, active: true });
		}, h => { h.turnStart.reject = true; }));

		for (const ending of ['complete', 'cancel', 'error'] as const) {
			test(`stops after a pending reply when the turn ends with ${ending}, without backstop repairs`, () => withReviewReply(async h => {
				const context = h.controller.getTurnContext(h.peerChat)!;
				await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true);
				const duringTurn = {
					enabled: h.folderState()?.enabled,
					active: h.controller.getTurnContext(h.peerChat) === context,
					signalAborted: context.cancellationToken.isCancellationRequested,
					disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled).length,
				};

				if (ending === 'complete') {
					h.completeTurn();
				} else if (ending === 'cancel') {
					h.stateManager.dispatchServerAction(h.peerChat, { type: ActionType.ChatTurnCancelled, turnId: context.turnId, duration: 0 });
				} else {
					h.stateManager.dispatchServerAction(h.peerChat, {
						type: ActionType.ChatError, turnId: context.turnId, duration: 0,
						part: createErrorResponsePart({ errorType: 'failed', message: 'Turn failed after replying' }),
					});
				}
				await timeout(31 * 60_000);

				assert.deepStrictEqual({
					duringTurn,
					enabled: h.folderState()?.enabled,
					active: h.controller.getTurnContext(h.peerChat) !== undefined,
					prompts: h.startTurns,
					cancelledTurns: h.cancelledTurns,
					disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled),
					threadResolved: h.snapshot.get().reviewThreads.value![0].isResolved,
					replyStates: h.snapshot.get().reviewThreads.value![0].comments.map(comment => comment.state),
				}, {
					duringTurn: { enabled: true, active: true, signalAborted: false, disabledNotices: 0 },
					enabled: false,
					active: false,
					prompts: [h.peerChat],
					cancelledTurns: [],
					disabledNotices: [{ chat: h.peerChat, kind: AgentSystemNotificationKind.AgentMergeDisabled, content: pendingNotice }],
					threadResolved: false,
					replyStates: [undefined, 'PENDING'],
				});
			}));
		}

		for (const outcome of ['succeeded', 'reconciled', 'indeterminate'] as const) {
			test(`does not stop monitoring for a ${outcome} reply`, () => withReviewReply(async h => {
				h.mutations.outcome = outcome;
				await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true);
				h.completeTurn();
				await timeout(1);
				assert.deepStrictEqual({
					enabled: h.folderState()?.enabled,
					disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled),
				}, { enabled: true, disabledNotices: [] });
			}));
		}

		test('requires explicit re-enablement and does not carry a pending handoff into the new turn', () => withReviewReply(async h => {
			await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', false);
			h.completeTurn();
			await timeout(31 * 60_000);
			const whileStopped = { enabled: h.folderState()?.enabled, prompts: h.startTurns.length };

			h.mutations.outcome = 'succeeded';
			await h.controller.setEnabled(h.peerChat, true);
			await timeout(1);
			await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Published follow-up', true);
			h.completeTurn();
			await timeout(31 * 60_000);

			assert.deepStrictEqual({
				whileStopped,
				enabled: h.folderState()?.enabled,
				prompts: h.startTurns,
				disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled).length,
			}, {
				whileStopped: { enabled: false, prompts: 1 },
				enabled: true,
				prompts: [h.peerChat, h.peerChat],
				disabledNotices: 1,
			});
		}));

		test('leaves monitoring and active work in another folder unchanged', () => withReviewReply(async h => {
			const defaultChat = buildDefaultChatUri(h.session);
			const primaryKey = getWorkingDirectoryKey(REPOSITORY);
			h.stateManager.dispatchServerAction(defaultChat, chatTurnStarted('other-folder-work', 'Other work'));
			await h.controller.setEnabled(defaultChat, true, { fixCI: false });
			const primaryState = readAgentMergeFolderState(h.configurationService.getSessionConfigValues(h.session), primaryKey, primaryKey);

			await h.tools.replyToReviewThread(h.peerChat, 'T1', 'Fixed', true);
			h.completeTurn();
			await timeout(31 * 60_000);

			assert.deepStrictEqual({
				primaryState: readAgentMergeFolderState(h.configurationService.getSessionConfigValues(h.session), primaryKey, primaryKey),
				primaryTurn: h.stateManager.getChatState(defaultChat)?.activeTurn?.id,
				peerEnabled: h.folderState()?.enabled,
				held: h.controller.holdsSession(h.session),
				cancelledTurns: h.cancelledTurns,
				disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled),
			}, {
				primaryState,
				primaryTurn: 'other-folder-work',
				peerEnabled: false,
				held: true,
				cancelledTurns: [],
				disabledNotices: [{ chat: h.peerChat, kind: AgentSystemNotificationKind.AgentMergeDisabled, content: pendingNotice }],
			});
		}));
	});

	test('does not request authentication for an evaluation from a replaced runtime', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const changes = disposables.add(new Emitter<void>());
		const h = createControllerHarness(disposables, repairSnapshot(), changes.event);
		const resolving = new DeferredPromise<void>();
		const resolved = new DeferredPromise<URI | undefined>();
		const authenticationRequests: string[] = [];
		disposables.add(h.stateManager.onDidEmitNotification(notification => {
			if (notification.type === 'auth/required') {
				authenticationRequests.push(notification.type);
			}
		}));
		h.gitService.getRepositoryRoot = async () => {
			resolving.complete();
			return resolved.p;
		};
		try {
			h.stateManager.setSessionMeta(h.session, withSessionGitHubState(withSessionGitState(undefined, { branchName: 'feature' }), REPOSITORY, {
				pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature',
			}));
			h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
			h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
			await resolving.p;
			changes.fire();
			h.gitService.getRepositoryRoot = async () => undefined;
			await resolved.complete(undefined);
			await timeout(1);
			assert.deepStrictEqual({ authenticationRequests, errors: h.errors }, { authenticationRequests: [], errors: [] });
		} finally {
			h.controller.dispose();
		}
	}));

	test('waits without prompting when isolated monitoring has no sponsor', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const gitHubService = createTestGitHubService();
		gitHubService.captureSessionCredentialSource = () => {
			throw new ProtocolError(AhpErrorCodes.AuthRequired, 'The monitor sponsor must authenticate');
		};
		gitHubService.acquireRepositoryClient = (_signal, source) => {
			source?.getCredential({ resource: 'https://api.github.com/repos' });
			throw new Error('An unavailable source cannot acquire a repository client');
		};
		const h = createControllerHarness(disposables, repairSnapshot(), Event.None, gitHubService);
		const authenticationRequests: string[] = [];
		disposables.add(h.stateManager.onDidEmitNotification(notification => {
			if (notification.type === 'auth/required') {
				authenticationRequests.push(notification.type);
			}
		}));
		h.stateManager.setSessionMeta(h.session, withSessionGitHubState(withSessionGitState(undefined, { branchName: 'feature' }), REPOSITORY, {
			pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature',
		}));
		h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
		await timeout(1);
		for (let i = 0; i < 6; i++) {
			h.controller.refresh();
			await timeout(1);
		}
		await timeout(60_001);
		assert.deepStrictEqual({ authenticationRequests, errors: h.errors }, { authenticationRequests: [], errors: [] });
	}));

	test('a restored monitor uses the shared host credential source when local sign-in becomes available', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const endpoint = createTestGitHubEndpointService();
		const resources = [endpoint.getCopilotResource(), endpoint.getRepoResource()];
		const authentication = disposables.add(new AgentHostAuthenticationService(new NullLogService(), async () => assert.fail('Restored monitoring must use shared host credentials directly'), {
			isEnabled: () => true, getResources: () => resources, onDidChange: Event.None,
		}));
		const github = disposables.add(new AgentHostGitHubService({}, authentication, endpoint, new NullLogService(), NullTelemetryService));
		const snapshot = repairSnapshot();
		const subscribed = new DeferredPromise<void>();
		const tokens: (string | undefined)[] = [];
		const service = createTestGitHubService(new class extends mock<IGitHubClient>() {
			override readonly credentials = new class extends mock<IGitHubCredentials>() {
				override async getCredential(cancellationToken: CancellationToken): Promise<GitHubCredential> {
					return { account: snapshot.ref, token: 'host-repo', generation: 1, cancellationToken };
				}
			}();
			override readonly pullRequests = new class extends mock<IPullRequestResources>() {
				override subscribePullRequest(): PullRequestSubscription {
					subscribed.complete();
					return {
						resource: { ref: snapshot.ref, snapshot: constObservable(snapshot) },
						refresh: async () => { }, update: () => { }, dispose: () => { },
					};
				}
			}();
		}(), github.onDidChangeRepositoryClient);
		service.getAgentMergeCredentialSource = chat => github.getAgentMergeCredentialSource(chat);
		service.captureSessionCredentialSource = (...args) => github.captureSessionCredentialSource(...args);
		const acquire = service.acquireRepositoryClient;
		service.acquireRepositoryClient = (cancellationToken, source, session) => {
			disposables.add(github.acquireRepositoryClient(cancellationToken, source, session));
			tokens.push(source?.getCredential({ resource: endpoint.getRepoResource().resource })?.token);
			return acquire(cancellationToken, source, session);
		};
		const h = createControllerHarness(disposables, snapshot, Event.None, service);
		const chat = buildDefaultChatUri(h.session);
		authentication.restoreSessionCredentialPrincipal(h.session, { apiOrigin: 'https://api.github.com', userId: '1' }, chat);
		const prompts: string[] = [];
		disposables.add(h.stateManager.onDidEmitNotification(notification => {
			if (notification.type === 'auth/required') {
				prompts.push(notification.type);
			}
		}));
		h.stateManager.setSessionMeta(h.session, withSessionGitHubState(withSessionGitState(undefined, { branchName: 'feature' }), REPOSITORY, {
			pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature',
		}));
		h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
		await timeout(1);
		const provider = new class extends mock<IAgent>() {
			override getProtectedResources() { return resources; }
			override async authenticate() { return true; }
		}();
		await authentication.authenticate({ resource: endpoint.getRepoResource().resource, token: 'host-repo', scopes: ['repo'] }, [provider]);
		await subscribed.p;
		assert.deepStrictEqual({ tokens, prompts, errors: h.errors, explicitMonitorBinding: authentication.getSessionCredentialSource(chat, 'agentMerge') }, {
			tokens: ['host-repo'], prompts: [], errors: [], explicitMonitorBinding: undefined,
		});
	}));

	test('rechecks peer folder options after attachment without blocking on another chat', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const h = createPeerRepairHarness(disposables);
		try {
			const attaching = new DeferredPromise<void>();
			const finishAttachment = new DeferredPromise<void>();
			h.gitStateService.attachSessionGitHubPullRequest = async () => {
				attaching.complete();
				await finishAttachment.p;
			};
			h.stateManager.dispatchServerAction(buildDefaultChatUri(h.session), chatTurnStarted('default-busy', 'busy'));
			const started = h.start();
			await attaching.p;
			await h.controller.setEnabled(h.peerChat, true, { fixCI: false });
			await finishAttachment.complete();
			await timeout(1);
			const whileDisabled = [...h.startTurns];
			await h.controller.setEnabled(h.peerChat, true, { fixCI: true });
			await started;

			assert.deepStrictEqual({
				whileDisabled,
				startTurns: h.startTurns,
				authorized: h.controller.getTurnContext(h.peerChat)?.configuration.fixCI,
				defaultAuthorized: h.controller.getTurnContext(h.session) !== undefined,
			}, {
				whileDisabled: [],
				startTurns: [h.peerChat],
				authorized: true,
				defaultAuthorized: false,
			});
		} finally {
			h.controller.dispose();
		}
	}));

	test('a chat of another session cannot own a folder\'s repairs', async () => {
		const { startTurns, peerChat, start } = createPeerRepairHarness(disposables, stateManager => {
			const otherSession = `copilot:/agent-merge-controller-${++sessionCounter}`;
			stateManager.createSession(summary(otherSession));
			const foreignChat = buildChatUri(otherSession, 'foreign');
			stateManager.addChat(otherSession, foreignChat, creationTimeChatStorageResource(otherSession, foreignChat, buildDefaultChatUri(otherSession)), { workingDirectories: [OTHER_REPOSITORY] });
			return foreignChat;
		});
		await start();

		assert.deepStrictEqual(startTurns, [peerChat]);
	});

	test('turning a folder off clears its lifecycle state, so turning it on again binds afresh', async () => {
		const { configurationService, session, peerChat, otherKey, start } = createPeerRepairHarness(disposables);
		await start();
		const whileOn = Object.keys(configurationService.getSessionConfigValues(session)?.[SessionConfigKey.AgentMergeControllerFolders] ?? {});

		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: { [otherKey]: { enabled: false, chat: peerChat } },
		});

		assert.deepStrictEqual({ whileOn, afterOff: configurationService.getSessionConfigValues(session)?.[SessionConfigKey.AgentMergeControllerFolders] }, {
			whileOn: [otherKey],
			afterOff: {},
		});
	});

	test('turns Agent Merge off for a folder no chat works in any more', async () => {
		const { stateManager, configurationService, session, peerChat, otherKey, startTurns } = createPeerRepairHarness(disposables);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: { [otherKey]: { enabled: true, chat: peerChat } },
		});
		stateManager.removeChat(session, peerChat);
		const disabled = Event.toPromise(Event.filter(stateManager.onDidChangeSessionConfig, event => readAgentMergeFolderState(event.current?.values, otherKey, undefined)?.enabled === false));
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await disabled;

		assert.deepStrictEqual(startTurns, []);
	});

	test('keeps a setting the user changes while Agent Merge runs', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const injected = defaultChatConfig(configurationService, session).mode;

		configurationService.updateChatConfig({ session, chat: buildDefaultChatUri(session) }, { [SessionConfigKey.Mode]: 'plan' });
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: false } });

		assert.deepStrictEqual({ injected, afterUserChangeAndStop: defaultChatConfig(configurationService, session).mode }, {
			injected: 'autopilot',
			afterUserChangeAndStop: 'plan',
		});
	});

	test('posts notices to the chat that turned Agent Merge on', () => {
		const { stateManager, configurationService, session, noticeChats } = createControllerHarness(disposables);
		const peerChat = buildChatUri(session, 'peer');
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, buildDefaultChatUri(session)), { workingDirectories: [REPOSITORY] });
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: { [getWorkingDirectoryKey(REPOSITORY)]: { enabled: true, chat: peerChat } },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionIsArchivedChanged, isArchived: true });

		assert.deepStrictEqual(noticeChats, [peerChat]);
	});

	test('Create PR with Agent Merge binds the new pull request rather than an earlier one', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		const contribution = disposables.add(new PullRequestChatContribution(new class extends mock<IAgentHostChatContributionContext>() { }(), configurationService, stateManager, new class extends mock<IAgentHostPullRequestAutopilotService>() { }(), disposables.add(new AgentHostArtifactEventService()), new NullLogService()));
		const chat = buildDefaultChatUri(session);
		const repoKey = getWorkingDirectoryKey(REPOSITORY);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeFolders]: { [repoKey]: { enabled: false } },
			[SessionConfigKey.AgentMergeControllerFolders]: {
				[repoKey]: { target: { branchName: 'earlier', enabledAt: new Date(0).toISOString(), commentWatermark: new Date(0).toISOString() }, totalPromptCount: 5 },
			},
		});
		const turn = {
			session, chat, turnId: 'create-pr',
			message: {
				text: 'Create a PR', origin: { kind: MessageKind.User },
				_meta: createPullRequestOperationMeta({ title: 'PR title', description: '', draft: false, agentMerge: true }),
			},
		};
		stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnStarted, turnId: turn.turnId, startedAt: new Date().toISOString(), message: turn.message });
		contribution.onOutgoingTurn(turn);

		const state = readAgentMergeFolderState(configurationService.getSessionConfigValues(session), repoKey, repoKey);
		assert.deepStrictEqual({ enabled: state?.enabled, target: state?.target, totalPromptCount: state?.totalPromptCount }, {
			enabled: true,
			target: undefined,
			totalPromptCount: undefined,
		});
	});

	test('managed policy prevents assisted approval injection', () => {

		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: true });
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		assert.deepStrictEqual(defaultChatConfig(configurationService, session), {
			mode: 'autopilot',
			autoApprove: 'default',
			injected: {
				previous: {},
				applied: { [SessionConfigKey.Mode]: 'autopilot' },
			},
		});
	});

	test('tightened managed policy revokes an already elevated approval', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const elevated = defaultChatConfig(configurationService, session).autoApprove;

		// Policy revokes the elevated level while the session stays enabled.
		configurationService.updateRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: true });

		assert.deepStrictEqual({ elevated, ...defaultChatConfig(configurationService, session) }, {
			elevated: 'assisted',
			mode: 'autopilot',
			autoApprove: 'default',
			injected: {
				previous: {},
				applied: { [SessionConfigKey.Mode]: 'autopilot' },
			},
		});
	});

	test('does not widen approvals while a turn is active', () => {
		const { stateManager, configurationService, session } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.dispatchServerAction(buildDefaultChatUri(session), chatTurnStarted('user-turn', 'hello'));
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});

		const values = configurationService.getSessionConfigValues(session);
		assert.deepStrictEqual({
			mode: values?.[SessionConfigKey.Mode],
			autoApprove: values?.[SessionConfigKey.AutoApprove],
			injected: readAgentMergeSessionState(values)?.injectedConfiguration,
		}, {
			mode: 'interactive',
			autoApprove: 'default',
			injected: undefined,
		});
	});

	test('PR chat preparation cannot capture the base branch or widen foreground permissions', async () => {
		const { stateManager, configurationService, gitService, session } = createControllerHarness(disposables);
		const contribution = disposables.add(new PullRequestChatContribution(new class extends mock<IAgentHostChatContributionContext>() { }(), configurationService, stateManager, new class extends mock<IAgentHostPullRequestAutopilotService>() { }(), disposables.add(new AgentHostArtifactEventService()), new NullLogService()));
		const chat = buildDefaultChatUri(session);
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.Mode]: 'interactive',
			[SessionConfigKey.AutoApprove]: 'default',
		});
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'main', baseBranchName: 'main', uncommittedChanges: 1 }));
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		const prepared = new DeferredPromise<void>();
		const turn = {
			session, chat, turnId: 'create-pr',
			message: {
				text: 'Create a PR', origin: { kind: MessageKind.User },
				_meta: createPullRequestOperationMeta({ title: 'PR title', description: '', draft: false, agentMerge: true }),
			},
		};
		const send = (async () => {
			await prepared.p;
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnStarted, turnId: turn.turnId, startedAt: new Date().toISOString(), message: turn.message });
			contribution.onOutgoingTurn(turn);
		})();
		await timeout(0);
		const beforeDispatch = readAgentMergeSessionState(configurationService.getSessionConfigValues(session));
		await prepared.complete();
		await send;
		await timeout(0);
		const values = configurationService.getSessionConfigValues(session);
		const duringTurn = {
			target: readAgentMergeSessionState(values)?.target,
			mode: values?.[SessionConfigKey.Mode], autoApprove: values?.[SessionConfigKey.AutoApprove],
		};
		gitService.getCurrentBranchName = async () => 'feature/new-pr';
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'feature/new-pr', baseBranchName: 'main' }));
		const captured = new DeferredPromise<void>();
		disposables.add(stateManager.onDidChangeSessionConfig(event => {
			if (event.session.toString() === session && readAgentMergeSessionState(event.current?.values)?.target) {
				void captured.complete();
			}
		}));
		stateManager.dispatchServerAction(chat, chatTurnComplete(turn.turnId, 0));
		await captured.p;
		const after = readAgentMergeSessionState(configurationService.getSessionConfigValues(session));
		assert.deepStrictEqual({
			beforeDispatch, duringTurn, enabled: after?.enabled, capturedBranch: after?.target?.branchName,
		}, {
			beforeDispatch: undefined,
			duringTurn: { target: undefined, mode: 'interactive', autoApprove: 'default' },
			enabled: true, capturedBranch: 'feature/new-pr',
		});
	});

	test('recovers a session whose persisted git state lost its branch', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		let refreshCount = 0;
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override async refreshSessionGitState(sessionKey: string): Promise<void> {
				refreshCount++;
				stateManager.setSessionMeta(sessionKey, withSessionGitState(stateManager.getSessionState(sessionKey)?._meta, { branchName: 'feature', baseBranchName: 'main' }));
			}
			// The follow-up evaluation triggered by capturing the target reaches
			// this; it finds no pull request and idles on the backstop.
			override async attachSessionGitHubPullRequest(): Promise<void> { }
		}();
		const endpointService = disposables.add(new AgentHostGitHubEndpointService(configurationService, logService));
		disposables.add(new AgentMergeController(
			{
				startTurn: () => false,
				cancelTurn: () => { },
				postNotice: () => { },
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			noopGitService,
			createTestGitHubService(),
			endpointService,
			createProviderService(() => ({})),
			logService,
		));
		stateManager.createSession(summary(session));
		stateManager.setSessionConfig(session, {
			schema: platformSessionSchema.toProtocol(),
			values: {},
		});
		// A failed git probe leaves the branch behind but keeps the base branch,
		// which is exactly the state that used to stall Agent Merge forever.
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { baseBranchName: 'main' }));
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});

		const captured = new Promise<void>(resolve => {
			disposables.add(stateManager.onDidChangeSessionConfig(event => {
				if (event.session.toString() === session && readAgentMergeSessionState(event.current?.values)?.target) {
					resolve();
				}
			}));
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await captured;

		assert.deepStrictEqual({
			refreshCount,
			branchName: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.target?.branchName,
		}, {
			refreshCount: 1,
			branchName: 'feature',
		});
	});

	test('returns the current branch during tool enablement and revalidates stale metadata after the turn', async () => {
		const { stateManager, configurationService, gitService, gitStateService, controller, session, notices } = createControllerHarness(disposables);
		const finishBranchRead = new DeferredPromise<string>();
		const refreshStarted = new DeferredPromise<void>();
		const finishRefresh = new DeferredPromise<void>();
		const attached = new DeferredPromise<void>();
		let branchReads = 0;
		let refreshCount = 0;
		gitService.getCurrentBranchName = async () => {
			branchReads++;
			return finishBranchRead.p;
		};
		gitStateService.refreshSessionGitState = async () => {
			refreshCount++;
			await refreshStarted.complete();
			await finishRefresh.p;
			stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'fix/eval-session-safety', baseBranchName: 'main' }));
		};
		gitStateService.attachSessionGitHubPullRequest = () => attached.complete();
		const tools = disposables.add(new AgentMergeTools(
			() => controller.isEnabled(),
			session => controller.getTurnContext(session),
			(session, enabled, overrides) => controller.setEnabled(session, enabled, overrides),
			new NullLogService(),
			stateManager,
			configurationService,
		));
		const chat = buildDefaultChatUri(session);
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'main', baseBranchName: 'main' }));
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		stateManager.dispatchServerAction(chat, chatTurnStarted('create-pr', 'Open PR and merge when green'));
		const enabling = tools.setEnabled(session, true, { mergePullRequest: 'always' });
		const whileReading = { state: readAgentMergeSessionState(configurationService.getSessionConfigValues(session)), notices: [...notices] };
		await finishBranchRead.complete('fix/eval-session-safety');
		const result = JSON.parse(await enabling);
		const duringTurn = {
			result, refreshCount, activeTurn: stateManager.getActiveTurnId(chat),
			mode: configurationService.getSessionConfigValues(session)?.[SessionConfigKey.Mode],
		};
		stateManager.dispatchServerAction(chat, chatTurnComplete('create-pr', 0));
		await refreshStarted.p;
		await finishRefresh.complete();
		await attached.p;
		await timeout(0);
		const current = readAgentMergeSessionState(configurationService.getSessionConfigValues(session));

		assert.deepStrictEqual({
			whileReading, duringTurn, branchReads, refreshCount,
			enabled: current?.enabled, branch: current?.target?.branchName, overrides: current?.overrides, notices,
		}, {
			whileReading: { state: undefined, notices: [] },
			duringTurn: {
				result: {
					enabled: true,
					configuration: { ...defaultAgentMergeConfiguration, mergePullRequest: 'always' },
					monitoring: 'waitingForPullRequest',
					target: { branchName: 'fix/eval-session-safety' },
				},
				refreshCount: 0, activeTurn: 'create-pr', mode: undefined,
			},
			branchReads: 3,
			refreshCount: 1,
			enabled: true,
			branch: 'fix/eval-session-safety',
			overrides: { mergePullRequest: 'always' },
			notices: [{
				kind: AgentSystemNotificationKind.AgentMergeEnabled,
				content: agentMergeEnabledNotice({ branchName: 'fix/eval-session-safety' }, { ...defaultAgentMergeConfiguration, mergePullRequest: 'always' }),
			}],
		});
	});

	for (const cachedState of ['missing', 'detached'] as const) {
		test(`revalidates a tool-captured target when cached Git state is ${cachedState}`, async () => {
			const { stateManager, configurationService, gitStateService, controller, session } = createControllerHarness(disposables);
			const refreshed = new DeferredPromise<void>();
			gitStateService.refreshSessionGitState = async () => {
				stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }));
				await refreshed.complete();
			};
			stateManager.setSessionMeta(session, withSessionGitState(undefined, cachedState === 'detached' ? { isDetachedHead: true, baseBranchName: 'main' } : undefined));
			const chat = buildDefaultChatUri(session);
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
			stateManager.dispatchServerAction(chat, chatTurnStarted('user-turn', 'Enable Agent Merge'));
			await controller.setEnabled(session, true);
			stateManager.dispatchServerAction(chat, chatTurnComplete('user-turn', 0));
			await refreshed.p;
			await timeout(0);

			const state = readAgentMergeSessionState(configurationService.getSessionConfigValues(session));
			assert.deepStrictEqual({ enabled: state?.enabled, branch: state?.target?.branchName }, { enabled: true, branch: 'feature' });
		});
	}

	for (const branchName of ['another-feature', undefined]) {
		test(`stops monitoring if the branch becomes ${branchName ?? 'unavailable'} after tool enablement`, async () => {
			const { stateManager, configurationService, gitService, gitStateService, controller, session, notices } = createControllerHarness(disposables);
			gitStateService.refreshSessionGitState = async () => {
				stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName, baseBranchName: 'main' }));
			};
			const chat = buildDefaultChatUri(session);
			stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'main', baseBranchName: 'main' }));
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
			stateManager.dispatchServerAction(chat, chatTurnStarted('user-turn', 'Enable Agent Merge'));
			await controller.setEnabled(session, true);
			gitService.getCurrentBranchName = async () => branchName;
			const stopped = Event.toPromise(Event.filter(stateManager.onDidChangeSessionConfig, event => readAgentMergeSessionState(event.current?.values)?.enabled === false));
			stateManager.dispatchServerAction(chat, chatTurnComplete('user-turn', 0));
			await stopped;

			assert.deepStrictEqual({
				state: readAgentMergeSessionState(configurationService.getSessionConfigValues(session)),
				notices,
			}, {
				state: { enabled: false },
				notices: [
					{ kind: AgentSystemNotificationKind.AgentMergeEnabled, content: agentMergeEnabledNotice({ branchName: 'feature' }, defaultAgentMergeConfiguration) },
					{ kind: AgentSystemNotificationKind.AgentMergeDisabled, content: branchName ? agentMergeDisableReasons.branchChanged('feature', branchName).notice : agentMergeDisableReasons.branchUnavailable('feature').notice },
				],
			});
		});
	}

	test('does not capture a target if a foreground turn starts during the initial refresh', async () => {
		const { stateManager, configurationService, gitService, gitStateService, session, notices } = createControllerHarness(disposables);
		const refreshStarted = new DeferredPromise<void>();
		const finishRefresh = new DeferredPromise<void>();
		let refreshCount = 0;
		gitService.getCurrentBranchName = async () => refreshCount === 1 ? 'feature' : 'follow-up';
		gitStateService.refreshSessionGitState = async () => {
			refreshCount++;
			if (refreshCount === 1) {
				await refreshStarted.complete();
				await finishRefresh.p;
			}
			stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: refreshCount === 1 ? 'feature' : 'follow-up', baseBranchName: 'main' }));
		};
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'main', baseBranchName: 'main' }));
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await refreshStarted.p;
		const chat = buildDefaultChatUri(session);
		stateManager.dispatchServerAction(chat, chatTurnStarted('follow-up', 'Make another change'));
		await finishRefresh.complete();
		await timeout(0);
		const duringTurn = { target: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.target, notices: [...notices] };
		const captured = Event.toPromise(Event.filter(stateManager.onDidChangeSessionConfig, event => !!readAgentMergeSessionState(event.current?.values)?.target));
		stateManager.dispatchServerAction(chat, chatTurnComplete('follow-up', 0));
		await captured;

		assert.deepStrictEqual({
			duringTurn, refreshCount, branch: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.target?.branchName,
		}, {
			duringTurn: { target: undefined, notices: [] },
			refreshCount: 2,
			branch: 'follow-up',
		});
	});

	for (const branch of ['other', undefined]) {
		test(`stops safely if the target branch becomes ${branch ?? 'unavailable'} during pull request refresh`, async () => {
			const { stateManager, configurationService, gitService, gitStateService, session, notices } = createControllerHarness(disposables);
			gitService.getCurrentBranchName = async () => branch;
			gitStateService.attachSessionGitHubPullRequest = async () => {
				stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: branch, baseBranchName: 'main' }));
			};
			stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }));
			configurationService.updateSessionConfig(session, {
				[SessionConfigKey.AgentMerge]: { enabled: true },
				[SessionConfigKey.AgentMergeController]: {
					target: { branchName: 'feature', enabledAt: new Date(0).toISOString(), commentWatermark: new Date(0).toISOString() },
				},
			});
			const disabled = Event.toPromise(Event.filter(stateManager.onDidChangeSessionConfig, event => readAgentMergeSessionState(event.current?.values)?.enabled === false));
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
			await disabled;

			assert.deepStrictEqual({
				enabled: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.enabled,
				notices,
			}, {
				enabled: false,
				notices: [{
					kind: AgentSystemNotificationKind.AgentMergeDisabled,
					content: (branch ? agentMergeDisableReasons.branchChanged('feature', branch) : agentMergeDisableReasons.branchUnavailable('feature')).notice,
				}],
			});
		});
	}

	test('does not reevaluate when its own git state refresh completes', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		const onDidRefreshSessionGitState = disposables.add(new Emitter<string>());
		const firstAttach = new DeferredPromise<void>();
		let attachCount = 0;
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = onDidRefreshSessionGitState.event;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override async refreshSessionGitState(): Promise<void> { }
			override async attachSessionGitHubPullRequest(sessionKey: string): Promise<void> {
				attachCount++;
				if (attachCount === 1) {
					onDidRefreshSessionGitState.fire(sessionKey);
					firstAttach.complete();
				}
			}
		}();
		const endpointService = disposables.add(new AgentHostGitHubEndpointService(configurationService, logService));
		disposables.add(new AgentMergeController(
			{
				startTurn: () => false,
				cancelTurn: () => { },
				postNotice: () => { },
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			noopGitService,
			createTestGitHubService(),
			endpointService,
			createProviderService(() => ({})),
			logService,
		));
		stateManager.createSession(summary(session));
		stateManager.setSessionConfig(session, {
			schema: platformSessionSchema.toProtocol(),
			values: {},
		});
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }));
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
		});
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		await firstAttach.p;
		await timeout(0);
		await timeout(0);

		assert.strictEqual(attachCount, 1);
	});

	test('recomputes git state at most once per runtime and never for a detached HEAD', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const detached = `copilot:/agent-merge-controller-${++sessionCounter}`;
		const stranded = `copilot:/agent-merge-controller-${++sessionCounter}`;
		const refreshCounts = new Map<string, number>();
		const onDidRefreshSessionGitState = disposables.add(new Emitter<string>());
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = onDidRefreshSessionGitState.event;
			override readonly onDidChangeSessionGitHubState = Event.None;
			// Stands in for a checkout that cannot report a branch however often
			// it is probed, which is what makes an unbounded retry expensive.
			override async refreshSessionGitState(sessionKey: string): Promise<void> {
				refreshCounts.set(sessionKey, (refreshCounts.get(sessionKey) ?? 0) + 1);
			}
			override async attachSessionGitHubPullRequest(): Promise<void> { }
		}();
		const endpointService = disposables.add(new AgentHostGitHubEndpointService(configurationService, logService));
		disposables.add(new AgentMergeController(
			{
				startTurn: () => false,
				cancelTurn: () => { },
				postNotice: () => { },
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			new class extends TestAgentHostGitService {
				override async getCurrentBranchName(): Promise<string | undefined> { return undefined; }
			}(),
			createTestGitHubService(),
			endpointService,
			createProviderService(() => ({})),
			logService,
		));
		for (const [session, gitState] of [
			[detached, { isDetachedHead: true, baseBranchName: 'main' }],
			[stranded, { baseBranchName: 'main' }],
		] as const) {
			stateManager.createSession(summary(session));
			stateManager.setSessionConfig(session, {
				schema: platformSessionSchema.toProtocol(),
				values: {},
			});
			stateManager.setSessionMeta(session, withSessionGitState(undefined, gitState));
			configurationService.updateSessionConfig(session, {
				[SessionConfigKey.AgentMerge]: { enabled: true },
			});
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		}

		// Drive several evaluation cycles; without a guard each one would spawn
		// another git call for both sessions.
		for (let cycle = 0; cycle < 3; cycle++) {
			onDidRefreshSessionGitState.fire(detached);
			onDidRefreshSessionGitState.fire(stranded);
			await timeout(0);
			await timeout(0);
		}

		assert.deepStrictEqual({
			detached: refreshCounts.get(detached) ?? 0,
			stranded: refreshCounts.get(stranded) ?? 0,
		}, {
			detached: 0,
			stranded: 1,
		});
	});

	for (const hasTarget of [false, true]) {
		test(`validates the ${hasTarget ? 'captured' : 'initial'} branch when refresh retains stale metadata`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const h = createControllerHarness(disposables);
			try {
				h.stateManager.setSessionMeta(h.session, withSessionGitState(undefined, { branchName: 'stale' }));
				h.configurationService.updateSessionConfig(h.session, {
					[SessionConfigKey.AgentMerge]: { enabled: true },
					[SessionConfigKey.AgentMergeController]: {
						target: hasTarget ? { branchName: 'feature', enabledAt: new Date(0).toISOString(), commentWatermark: new Date(0).toISOString() } : undefined,
					},
				});
				h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
				await timeout(1);

				const state = readAgentMergeSessionState(h.configurationService.getSessionConfigValues(h.session));
				assert.deepStrictEqual({
					enabled: state?.enabled,
					branch: state?.target?.branchName,
					disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled),
					errors: h.errors,
				}, { enabled: true, branch: 'feature', disabledNotices: [], errors: [] });
			} finally {
				h.controller.dispose();
			}
		}));

		test(`discards a refresh for a replaced working directory ${hasTarget ? 'with' : 'without'} a target`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const h = createControllerHarness(disposables);
			try {
				const refreshStarted = new DeferredPromise<void>();
				const finishRefresh = new DeferredPromise<void>();
				h.gitStateService.refreshSessionGitState = async () => {
					if (!refreshStarted.isSettled) {
						refreshStarted.complete();
						await finishRefresh.p;
					}
				};
				h.gitService.getCurrentBranchName = async directory => directory.path === '/repo' ? 'stale' : 'feature';
				h.stateManager.setSessionMeta(h.session, withSessionGitState(undefined, { branchName: 'stale' }));
				h.configurationService.updateSessionConfig(h.session, {
					[SessionConfigKey.AgentMerge]: { enabled: true },
					[SessionConfigKey.AgentMergeController]: {
						target: hasTarget ? { branchName: 'feature', enabledAt: new Date(0).toISOString(), commentWatermark: new Date(0).toISOString() } : undefined,
					},
				});
				h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
				await refreshStarted.p;
				h.stateManager.dispatchServerAction(h.session, {
					type: ActionType.SessionWorkingDirectoryReplaced, directory: REPOSITORY, replacement: 'file:///replacement',
				});
				await finishRefresh.complete();
				await timeout(1);

				const state = readAgentMergeSessionState(h.configurationService.getSessionConfigValues(h.session));
				assert.deepStrictEqual({
					enabled: state?.enabled,
					branch: state?.target?.branchName,
					disabledNotices: h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeDisabled),
					errors: h.errors,
				}, { enabled: true, branch: 'feature', disabledNotices: [], errors: [] });
			} finally {
				h.controller.dispose();
			}
		}));
	}

	test('retries an initial branch lookup after a configuration change without cached Git state', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const h = createControllerHarness(disposables);
		try {
			const started = new DeferredPromise<void>();
			const finish = new DeferredPromise<string>();
			h.gitService.getCurrentBranchName = async () => {
				if (!started.isSettled) {
					started.complete();
					return finish.p;
				}
				return 'feature';
			};
			h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
			h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
			await started.p;
			h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true, overrides: { fixCI: false } } });
			await finish.complete('feature');
			await timeout(1);

			const state = readAgentMergeSessionState(h.configurationService.getSessionConfigValues(h.session));
			assert.deepStrictEqual({
				branch: state?.target?.branchName, overrides: state?.overrides, errors: h.errors,
			}, { branch: 'feature', overrides: { fixCI: false }, errors: [] });
		} finally {
			h.controller.dispose();
		}
	}));

	test('a failed branch probe does not exhaust missing-branch recovery', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const h = createControllerHarness(disposables);
		try {
			h.gitService.getCurrentBranchName = async () => { throw new Error('Branch lookup failed'); };
			h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
			h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
			await timeout(1);
			const beforeRetry = readAgentMergeSessionState(h.configurationService.getSessionConfigValues(h.session))?.target;
			h.gitService.getCurrentBranchName = async () => 'feature';
			h.controller.refresh();
			await timeout(1);

			assert.deepStrictEqual({
				beforeRetry,
				branch: readAgentMergeSessionState(h.configurationService.getSessionConfigValues(h.session))?.target?.branchName,
				errors: h.errors,
			}, { beforeRetry: undefined, branch: 'feature', errors: ['Error: Branch lookup failed'] });
		} finally {
			h.controller.dispose();
		}
	}));

	for (const phase of ['initial capture', 'branch mismatch', 'pull request attachment'] as const) {
		test(`does not capture or disable a target when Git fails during ${phase}`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const h = createControllerHarness(disposables);
			try {
				const hasTarget = phase !== 'initial capture';
				h.gitService.getCurrentBranchName = async (_directory, options) => {
					assert.strictEqual(options?.throwOnError, true);
					throw new Error('Branch lookup failed');
				};
				h.gitStateService.attachSessionGitHubPullRequest = async () => {
					h.stateManager.setSessionMeta(h.session, withSessionGitState(undefined, { branchName: 'stale' }));
				};
				h.stateManager.setSessionMeta(h.session, withSessionGitState(undefined, { branchName: phase === 'pull request attachment' ? 'feature' : 'stale' }));
				h.configurationService.updateSessionConfig(h.session, {
					[SessionConfigKey.AgentMerge]: { enabled: true },
					[SessionConfigKey.AgentMergeController]: {
						target: hasTarget ? { branchName: 'feature', enabledAt: new Date(0).toISOString(), commentWatermark: new Date(0).toISOString() } : undefined,
					},
				});
				h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
				await timeout(1);

				const state = readAgentMergeSessionState(h.configurationService.getSessionConfigValues(h.session));
				assert.deepStrictEqual({
					enabled: state?.enabled, branch: state?.target?.branchName,
					notices: h.notices, errors: h.errors,
				}, {
					enabled: true, branch: hasTarget ? 'feature' : undefined,
					notices: [], errors: ['Error: Branch lookup failed'],
				});
			} finally {
				h.controller.dispose();
			}
		}));
	}

	function createControllerHarness(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, snapshot?: PullRequestSnapshot, onDidChangeRepositoryClient: Event<void> = Event.None, githubService?: IAgentHostGitHubService): {
		readonly stateManager: AgentHostStateManager;
		readonly configurationService: AgentConfigurationService;
		readonly gitService: IAgentHostGitService;
		readonly gitStateService: IAgentHostGitStateService;
		readonly controller: AgentMergeController;
		readonly session: string;
		readonly notices: { readonly kind: AgentSystemNotificationKind; readonly content: string }[];
		readonly errors: string[];
		readonly noticeChats: string[];
	} {
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void { errors.push(String(message)); }
		}();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const gitService = new class extends TestAgentHostGitService {
			override async getCurrentBranchName(): Promise<string | undefined> { return 'feature'; }
			override async getRepositoryRoot(): Promise<URI | undefined> { return undefined; }
		}();
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override async refreshSessionGitState(): Promise<void> { }
			override async attachSessionGitHubPullRequest(): Promise<void> { }
		}();
		const endpointService = disposables.add(new AgentHostGitHubEndpointService(configurationService, logService));
		const notices: { kind: AgentSystemNotificationKind; content: string }[] = [];
		const noticeChats: string[] = [];
		const controller = disposables.add(new AgentMergeController(
			{
				startTurn: () => false,
				cancelTurn: () => { },
				postNotice: (chat, kind, content) => {
					notices.push({ kind, content });
					noticeChats.push(chat);
				},
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			gitService,
			githubService ?? createTestGitHubService(new class extends mock<IGitHubClient>() {
				override readonly credentials = new class extends mock<IGitHubCredentials>() {
					override async getCredential(cancellationToken: CancellationToken): Promise<GitHubCredential> {
						assert.ok(snapshot);
						return { account: snapshot.ref, token: 'test-token', generation: 1, cancellationToken };
					}
				}();
				override readonly pullRequests = new class extends mock<IPullRequestResources>() {
					override subscribePullRequest(): PullRequestSubscription {
						assert.ok(snapshot);
						return {
							resource: { ref: snapshot.ref, snapshot: constObservable(snapshot) },
							refresh: async () => { },
							update: () => { },
							dispose: () => { },
						};
					}
				}();
			}(), onDidChangeRepositoryClient),
			endpointService,
			createProviderService(() => configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true
				? { [SessionConfigKey.Mode]: 'autopilot' }
				: {
					[SessionConfigKey.Mode]: 'autopilot',
					[SessionConfigKey.AutoApprove]: 'assisted',
				}),
			logService,
		));
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		stateManager.createSession(summary(session));
		stateManager.setSessionConfig(session, {
			schema: platformSessionSchema.toProtocol(),
			values: {},
		});
		return { stateManager, configurationService, gitService, gitStateService, controller, session, notices, errors, noticeChats };
	}

	/**
	 * A session whose peer chat works in another folder, with Agent Merge on
	 * for that folder and owned by `owningChat` (the peer chat by default). The
	 * pull request has a failing check, so the controller starts a repair turn.
	 */
	function createPeerRepairHarness(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, owningChat?: (stateManager: AgentHostStateManager) => string, initialSnapshot = repairSnapshot(), mutations?: PullRequestMutationApi, beforeCredential?: () => Promise<void>) {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		const peerChat = buildChatUri(session, 'peer');
		const otherKey = getWorkingDirectoryKey(OTHER_REPOSITORY);
		const started = new DeferredPromise<void>();
		const startTurns: string[] = [];
		const turnStart = { reject: false };
		const cancelledTurns: string[] = [];
		const notices: { readonly chat: string; readonly kind: AgentSystemNotificationKind; readonly content: string }[] = [];
		const refreshes = { count: 0 };
		const snapshot = observableValue('pullRequestSnapshot', initialSnapshot);
		const gitService = new class extends TestAgentHostGitService {
			override getCurrentBranchName(directory: URI): Promise<string | undefined> { return noopGitService.getCurrentBranchName(directory); }
			override async getRepositoryRoot(): Promise<URI | undefined> { return undefined; }
		}();
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override readonly getSessionGitState = () => ({ branchName: 'feature-tools', baseBranchName: 'main' });
			override async refreshSessionGitState(): Promise<void> { }
			override async attachSessionGitHubPullRequest(): Promise<void> { }
		}();
		const controller = disposables.add(new AgentMergeController(
			{
				startTurn: (chat, turnId) => {
					startTurns.push(chat);
					stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'repair'));
					if (turnStart.reject) {
						stateManager.dispatchServerAction(chat, { type: ActionType.ChatError, turnId, duration: 0, part: createErrorResponsePart({ errorType: 'failed', message: 'Turn rejected synchronously' }) });
					}
					started.complete();
					return true;
				},
				cancelTurn: chat => { cancelledTurns.push(chat); },
				postNotice: (chat, kind, content) => { notices.push({ chat, kind, content }); },
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			gitService,
			createTestGitHubService(new class extends mock<IGitHubClient>() {
				override readonly mutations = mutations ?? new class extends mock<PullRequestMutationApi>() { }();
				override readonly credentials = new class extends mock<IGitHubCredentials>() {
					override async getCredential(cancellationToken: CancellationToken): Promise<GitHubCredential> {
						await beforeCredential?.();
						return { account: snapshot.get().ref, token: 'test-token', generation: 1, cancellationToken };
					}
				}();
				override readonly pullRequests = new class extends mock<IPullRequestResources>() {
					override subscribePullRequest(): PullRequestSubscription {
						return {
							resource: { ref: snapshot.get().ref, snapshot },
							refresh: async () => { refreshes.count++; },
							update: () => { },
							dispose: () => { },
						};
					}
				}();
			}()),
			disposables.add(new AgentHostGitHubEndpointService(configurationService, logService)),
			createProviderService(() => ({})),
			logService,
		));
		stateManager.createSession(summary(session));
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, buildDefaultChatUri(session)), { workingDirectories: [OTHER_REPOSITORY] });
		stateManager.setSessionConfig(session, { schema: platformSessionSchema.toProtocol(), values: {} });
		stateManager.setSessionMeta(session, withFolderGitHubState(undefined, otherKey, { pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature-tools' }));
		const start = () => {
			configurationService.updateSessionConfig(session, {
				[SessionConfigKey.AgentMergeFolders]: { [otherKey]: { enabled: true, chat: owningChat ? owningChat(stateManager) : peerChat } },
			});
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
			return started.p;
		};
		return { stateManager, configurationService, gitService, gitStateService, controller, session, peerChat, otherKey, startTurns, turnStart, cancelledTurns, notices, snapshot, refreshes, start };
	}

	suite('moving the chat that runs Agent Merge', () => {
		/**
		 * Moves the harness's peer chat into a new session as the host publishes a move: its folder's monitoring moves
		 * first, then the chat, then each session's Agent Merge. With `conflict`, the new session already runs Agent
		 * Merge for the pull request, so the peer's stays off.
		 */
		function movePeer(h: ReturnType<typeof createPeerRepairHarness>, conflict = false): string {
			const target = `copilot:/agent-merge-controller-${++sessionCounter}`;
			h.stateManager.createSession(summary(target));
			h.stateManager.setSessionConfig(target, { schema: platformSessionSchema.toProtocol(), values: {} });
			h.stateManager.setSessionMeta(target, withFolderGitHubState(undefined, h.otherKey, { pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature-tools' }));
			h.stateManager.dispatchServerAction(target, { type: ActionType.SessionReady });
			const values = h.configurationService.getSessionConfigValues(h.session) ?? {};
			const transfer = h.controller.transferFolders(h.session, target, conflict ? [] : [h.otherKey], conflict ? [{ folderKey: h.otherKey, chat: h.peerChat }] : []);
			h.stateManager.transferChats(h.session, target, [h.peerChat], undefined);
			if (!conflict) {
				h.configurationService.updateSessionConfig(target, {
					[SessionConfigKey.AgentMergeFolders]: values[SessionConfigKey.AgentMergeFolders],
					[SessionConfigKey.AgentMergeControllerFolders]: values[SessionConfigKey.AgentMergeControllerFolders],
				});
			}
			h.configurationService.updateSessionConfig(h.session, {
				[SessionConfigKey.AgentMergeFolders]: { [h.otherKey]: { enabled: false } },
				[SessionConfigKey.AgentMergeControllerFolders]: {},
			});
			transfer.dispose();
			return target;
		}

		test('a repair turn keeps running in the session its chat moved to and ends there, without another one starting', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const h = createPeerRepairHarness(disposables);
			await h.start();
			const noticesBefore = h.notices.length;
			const target = movePeer(h);
			await timeout(0);
			const moved = { session: h.controller.getTurnContext(h.peerChat)?.session === target, cancelled: [...h.cancelledTurns], notices: h.notices.slice(noticesBefore) };

			const turnId = h.stateManager.getChatState(h.peerChat)!.activeTurn!.id;
			const refreshesBefore = h.refreshes.count;
			h.stateManager.dispatchServerAction(h.peerChat, chatTurnComplete(turnId, 1));
			await timeout(1000);

			assert.deepStrictEqual({
				moved,
				ended: h.controller.getTurnContext(h.peerChat),
				// Its end is handled where it runs now, which looks at the pull request again.
				refreshedAfterTurn: h.refreshes.count > refreshesBefore,
				starts: h.startTurns,
				target: readAgentMergeFolderState(h.configurationService.getSessionConfigValues(target), h.otherKey, getWorkingDirectoryKey(REPOSITORY))?.lastPromptFingerprint !== undefined,
				source: readAgentMergeFolderState(h.configurationService.getSessionConfigValues(h.session), h.otherKey, getWorkingDirectoryKey(REPOSITORY)),
			}, {
				moved: { session: true, cancelled: [], notices: [] },
				ended: undefined,
				refreshedAfterTurn: true,
				starts: [h.peerChat],
				target: true,
				source: { enabled: false },
			});
		}));

		test('a repair turn whose end is being handled when its chat moves is handled in the session the chat moved to', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const h = createPeerRepairHarness(disposables);
			await h.start();
			const turnId = h.stateManager.getChatState(h.peerChat)!.activeTurn!.id;
			const refreshesBefore = h.refreshes.count;
			h.stateManager.dispatchServerAction(h.peerChat, chatTurnComplete(turnId, 1));
			const target = movePeer(h);
			await timeout(1000);
			const refreshedAfterTurn = h.refreshes.count > refreshesBefore;
			// The pull request now conflicts: the next repair runs, in the session the chat moved to.
			const conflicting = repairSnapshot();
			h.snapshot.set({ ...conflicting, mergeability: { ...conflicting.mergeability, value: { ...conflicting.mergeability.value!, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } } }, undefined);
			// Past the debounce of pull request changes.
			await timeout(60_000);

			assert.deepStrictEqual({
				refreshedAfterTurn,
				starts: h.startTurns,
				nextRepairIn: h.controller.getTurnContext(h.peerChat)?.session === target,
				cancelled: h.cancelledTurns,
			}, {
				refreshedAfterTurn: true,
				starts: [h.peerChat, h.peerChat],
				nextRepairIn: true,
				cancelled: [],
			});
		}));

		test('an evaluation running when its chat moves stops, and the next one runs in the session the chat moved to', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const gate = new DeferredPromise<void>();
			const requested = new DeferredPromise<void>();
			const credentialRequests = { count: 0 };
			const h = createPeerRepairHarness(disposables, undefined, undefined, undefined, () => {
				if (++credentialRequests.count > 1) {
					return Promise.resolve();
				}
				requested.complete();
				return gate.p;
			});
			const started = h.start();
			await requested.p;
			const target = movePeer(h);
			await timeout(60_000);
			// The next evaluation waits for the one still running for the source.
			const requestsWhileRunning = credentialRequests.count;
			gate.complete();
			await started;

			assert.deepStrictEqual({
				requestsWhileRunning,
				starts: h.startTurns,
				session: h.controller.getTurnContext(h.peerChat)?.session === target,
				cancelled: h.cancelledTurns,
			}, {
				requestsWhileRunning: 1,
				starts: [h.peerChat],
				session: true,
				cancelled: [],
			});
		}));

		test('a moved chat whose new session already runs Agent Merge for its pull request stops its repair and is told why', async () => {
			const h = createPeerRepairHarness(disposables);
			await h.start();
			const noticesBefore = h.notices.length;
			movePeer(h, true);
			await timeout(0);

			assert.deepStrictEqual({
				cancelled: h.cancelledTurns,
				context: h.controller.getTurnContext(h.peerChat),
				notices: h.notices.slice(noticesBefore),
			}, {
				cancelled: [h.peerChat],
				context: undefined,
				notices: [{ chat: h.peerChat, kind: AgentSystemNotificationKind.AgentMergeDisabled, content: 'Agent Merge was turned off for this chat: another chat in this session already runs it for this pull request.' }],
			});
		});
	});


	for (const state of ['merged', 'closed'] as const) {
		test(`announces a ${state} pull request when monitoring stops`, async () => {
			const pullRequestUrl = 'https://github.com/octo/repo/pull/1';
			const snapshot: PullRequestSnapshot = {
				ref: { owner: 'octo', repo: 'repo', number: 1, host: 'api.github.com', accountId: 'account' },
				generation: 1,
				headGeneration: 1,
				core: {
					status: 'ready',
					complete: true,
					value: {
						repositoryNameWithOwner: 'octo/repo',
						number: 1, title: 'Change', url: pullRequestUrl, state, draft: false,
						headSha: 'head', headRef: 'feature', baseSha: 'base', baseRef: 'main',
					},
				},
				topLevelComments: { status: 'missing', complete: false },
				submittedReviews: { status: 'missing', complete: false },
				reviewThreads: { status: 'missing', complete: false },
				checks: { status: 'missing', complete: false },
				mergeability: { status: 'missing', complete: false },
			};
			const { stateManager, configurationService, session, notices } = createControllerHarness(disposables, snapshot);
			stateManager.setSessionMeta(session, withSessionGitHubState(
				withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }),
				REPOSITORY,
				{ pullRequestUrls: [pullRequestUrl], pullRequestBranchName: 'feature' },
			));
			const disabled = new Promise<void>(resolve => {
				disposables.add(stateManager.onDidChangeSessionConfig(event => {
					if (event.session.toString() === session && readAgentMergeSessionState(event.current?.values)?.enabled === false) {
						resolve();
					}
				}));
			});
			configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
			await disabled;

			assert.deepStrictEqual({
				notices: notices.slice(1),
				enabled: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.enabled,
			}, {
				notices: [state === 'merged' ? {
					kind: AgentSystemNotificationKind.AgentMergePullRequestMerged,
					content: 'Pull request [#1](https://github.com/octo/repo/pull/1) was merged. Agent Merge is now disabled.',
				} : {
					kind: AgentSystemNotificationKind.AgentMergeDisabled,
					content: 'Agent Merge was disabled because its pull request was closed without merging.',
				}],
				enabled: false,
			});
		});
	}

	test('announces enablement once it captures a branch, and again on the branch that turned it off', async () => {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });
		const session = `copilot:/agent-merge-controller-${++sessionCounter}`;
		let branchName = 'feature';
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override readonly onDidRefreshSessionGitState = Event.None;
			override readonly onDidChangeSessionGitHubState = Event.None;
			override async refreshSessionGitState(): Promise<void> { }
			override async attachSessionGitHubPullRequest(): Promise<void> { }
		}();
		const endpointService = disposables.add(new AgentHostGitHubEndpointService(configurationService, logService));
		const notices: { kind: AgentSystemNotificationKind; content: string }[] = [];
		disposables.add(new AgentMergeController(
			{
				startTurn: () => false,
				cancelTurn: () => { },
				postNotice: (_session, kind, content) => notices.push({ kind, content }),
			},
			stateManager,
			createTestChatOwnershipService(stateManager),
			configurationService,
			gitStateService,
			new class extends TestAgentHostGitService {
				override async getCurrentBranchName(): Promise<string | undefined> { return branchName; }
			}(),
			createTestGitHubService(),
			endpointService,
			createProviderService(() => ({})),
			logService,
		));
		stateManager.createSession(summary(session));
		stateManager.setSessionConfig(session, {
			schema: platformSessionSchema.toProtocol(),
			values: {},
		});
		stateManager.setSessionMeta(session, withSessionGitHubState(
			withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }),
			REPOSITORY,
			{
				pullRequestUrls: ['https://github.com/octo/repo/pull/1'],
				pullRequestBranchName: 'other',
			},
		));
		const captured = new Promise<void>(resolve => {
			disposables.add(stateManager.onDidChangeSessionConfig(event => {
				if (event.session.toString() === session && readAgentMergeSessionState(event.current?.values)?.target) {
					resolve();
				}
			}));
		});
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await captured;
		const afterEnable = [...notices];

		// The checkout moves to an unrelated branch, which is what silently
		// stopped Agent Merge before it explained itself.
		branchName = 'main';
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'main', baseBranchName: 'main' }));
		await timeout(0);
		await timeout(0);

		assert.deepStrictEqual({
			afterEnable,
			notices,
			enabled: readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.enabled,
		}, {
			afterEnable: [{
				kind: AgentSystemNotificationKind.AgentMergeEnabled,
				content: agentMergeEnabledNotice({ branchName: 'feature' }, defaultAgentMergeConfiguration),
			}],
			notices: [
				{
					kind: AgentSystemNotificationKind.AgentMergeEnabled,
					content: agentMergeEnabledNotice({ branchName: 'feature' }, defaultAgentMergeConfiguration),
				},
				{ kind: AgentSystemNotificationKind.AgentMergeDisabled, content: 'Agent Merge was disabled because the checked-out branch changed from `feature` to `main`. To resume, check out the branch you want to monitor and enable Agent Merge again.' },
			],
			enabled: false,
		});
	});

	test('announces a known pull request when it captures the Agent Merge target', async () => {
		const { stateManager, configurationService, session, notices } = createControllerHarness(disposables);
		const pullRequestUrl = 'https://github.com/octo/repo/pull/1';
		stateManager.setSessionMeta(session, withSessionGitHubState(
			withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }),
			REPOSITORY,
			{
				pullRequestUrls: [pullRequestUrl],
				pullRequestBranchName: 'feature',
			},
		));
		const captured = new Promise<void>(resolve => {
			disposables.add(stateManager.onDidChangeSessionConfig(event => {
				if (event.session.toString() === session && readAgentMergeSessionState(event.current?.values)?.target) {
					resolve();
				}
			}));
		});

		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		await captured;
		const target = readAgentMergeSessionState(configurationService.getSessionConfigValues(session))?.target;

		assert.deepStrictEqual({
			target: target ? {
				branchName: target.branchName,
				pullRequestUrl: target.pullRequestUrl,
				hasEnabledAt: target.enabledAt.length > 0,
				watermarkMatchesEnablement: target.commentWatermark === target.enabledAt,
			} : undefined,
			notices,
		}, {
			target: {
				branchName: 'feature',
				pullRequestUrl,
				hasEnabledAt: true,
				watermarkMatchesEnablement: true,
			},
			notices: [{
				kind: AgentSystemNotificationKind.AgentMergeEnabled,
				content: agentMergeEnabledNotice({ branchName: 'feature', pullRequestUrl }, defaultAgentMergeConfiguration),
			}],
		});
	});

	test('announces effective session and global configuration changes while monitoring', () => {
		const { stateManager, configurationService, session, notices } = createControllerHarness(disposables);
		const target = {
			branchName: 'feature',
			enabledAt: '2026-09-01T00:00:00.000Z',
			commentWatermark: '2026-09-01T00:00:00.000Z',
		};
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
			[SessionConfigKey.AgentMergeController]: { target },
		});
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }));
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: {
				enabled: true,
				overrides: { fixCI: false, mergePullRequest: 'always' },
			},
		});
		configurationService.updateRootConfig({ [AgentMergeConfigKey.AddressReviews]: false });
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMergeController]: { target, totalPromptCount: 1 },
		});
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: false });
		configurationService.updateRootConfig({ [AgentMergeConfigKey.ResolveConflicts]: false });
		const whilePaused = [...notices];
		configurationService.updateRootConfig({ [AgentMergeConfigKey.Enabled]: true });

		assert.deepStrictEqual({
			whilePaused,
			notices,
		}, {
			whilePaused: [{
				kind: AgentSystemNotificationKind.AgentMergeConfigurationChanged,
				content: [
					'Agent Merge settings changed for this session. Automatic merge is on.',
					'It will no longer fix failing CI checks.',
					'It will now merge the pull request automatically when it is ready.',
					'It will now choose an available merge method automatically.',
				].map((line, index) => index === 0 ? `${line}\n` : `- ${line}`).join('\n'),
			}, {
				kind: AgentSystemNotificationKind.AgentMergeConfigurationChanged,
				content: [
					'Agent Merge default settings changed for all sessions. For this session: Automatic merge is on.',
					'It will no longer address new pull request review comments or wait for them before merging.',
				].map((line, index) => index === 0 ? `${line}\n` : `- ${line}`).join('\n'),
			}],
			notices: [{
				kind: AgentSystemNotificationKind.AgentMergeConfigurationChanged,
				content: [
					'Agent Merge settings changed for this session. Automatic merge is on.',
					'It will no longer fix failing CI checks.',
					'It will now merge the pull request automatically when it is ready.',
					'It will now choose an available merge method automatically.',
				].map((line, index) => index === 0 ? `${line}\n` : `- ${line}`).join('\n'),
			}, {
				kind: AgentSystemNotificationKind.AgentMergeConfigurationChanged,
				content: [
					'Agent Merge default settings changed for all sessions. For this session: Automatic merge is on.',
					'It will no longer address new pull request review comments or wait for them before merging.',
				].map((line, index) => index === 0 ? `${line}\n` : `- ${line}`).join('\n'),
			}, {
				kind: AgentSystemNotificationKind.AgentMergeConfigurationChanged,
				content: 'Agent Merge default settings changed for all sessions. For this session: Automatic merge is on.\n\n- It will no longer resolve merge conflicts or update a behind branch.',
			}],
		});
	});

	test('reports a self-disable once, and reports a user disable separately', () => {
		const { stateManager, configurationService, session, notices } = createControllerHarness(disposables);
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
		// Archiving disables from inside the controller; the re-entrant sync its
		// own config write triggers must not add a second, reasonless notice.
		stateManager.dispatchServerAction(session, { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		const afterSelfDisable = [...notices];

		stateManager.dispatchServerAction(session, { type: ActionType.SessionIsArchivedChanged, isArchived: false });
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: false } });

		assert.deepStrictEqual({ afterSelfDisable, notices }, {
			afterSelfDisable: [{ kind: AgentSystemNotificationKind.AgentMergeDisabled, content: 'Agent Merge was disabled because this session was archived.' }],
			notices: [
				{ kind: AgentSystemNotificationKind.AgentMergeDisabled, content: 'Agent Merge was disabled because this session was archived.' },
				{ kind: AgentSystemNotificationKind.AgentMergeDisabled, content: 'Agent Merge was disabled for this session.' },
			],
		});
	});

	test('re-enabling a session explains what Agent Merge will do again', async () => {
		const { stateManager, configurationService, session, notices } = createControllerHarness(disposables);
		const target = {
			branchName: 'feature',
			enabledAt: '2026-09-01T00:00:00.000Z',
			commentWatermark: '2026-09-01T00:00:00.000Z',
		};
		configurationService.updateSessionConfig(session, {
			[SessionConfigKey.AgentMerge]: { enabled: true },
			[SessionConfigKey.AgentMergeController]: { target },
		});
		stateManager.setSessionMeta(session, withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }));
		stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });

		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: false } });
		const recaptured = new Promise<void>(resolve => {
			disposables.add(stateManager.onDidChangeSessionConfig(event => {
				if (event.session.toString() === session && readAgentMergeSessionState(event.current?.values)?.target) {
					resolve();
				}
			}));
		});
		configurationService.updateSessionConfig(session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
		await recaptured;

		assert.deepStrictEqual(notices, [{
			kind: AgentSystemNotificationKind.AgentMergeDisabled,
			content: 'Agent Merge was disabled for this session.',
		}, {
			kind: AgentSystemNotificationKind.AgentMergeEnabled,
			content: agentMergeEnabledNotice({ branchName: 'feature' }, defaultAgentMergeConfiguration),
		}]);
	});

	suite('notices when it cannot monitor a pull request', () => {
		const saml = 'GitHub API request failed: GET repos/octo/repo/pulls - 403 Forbidden - {"message":"Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization."}';

		function enable(h: ReturnType<typeof createControllerHarness>, gitHubState: Parameters<typeof withSessionGitHubState>[2]): void {
			h.stateManager.setSessionMeta(h.session, withSessionGitHubState(withSessionGitState(undefined, { branchName: 'feature', baseBranchName: 'main' }), REPOSITORY, gitHubState));
			h.configurationService.updateSessionConfig(h.session, { [SessionConfigKey.AgentMerge]: { enabled: true } });
			h.stateManager.dispatchServerAction(h.session, { type: ActionType.SessionReady });
		}

		function blocked(h: ReturnType<typeof createControllerHarness>): string[] {
			return h.notices.filter(notice => notice.kind === AgentSystemNotificationKind.AgentMergeBlocked).map(notice => notice.content);
		}

		test('asks to authorize single sign-on when GitHub refuses finding the pull request, with a fresh page only once the previous one expired', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000 }, async () => {
			const h = createControllerHarness(disposables);
			let page = 'https://github.com/orgs/octo/sso?authorization_request=first';
			h.gitStateService.attachSessionGitHubPullRequest = async () => ({ kind: 'authorization', message: saml, ssoAuthorizationUrl: page });
			enable(h, { owner: 'octo', repo: 'repo' });
			await timeout(30 * 60_000);
			page = 'https://github.com/orgs/octo/sso?authorization_request=second';
			await timeout(29 * 60_000);
			const withinTheHour = blocked(h);
			await timeout(2 * 60_000);

			assert.deepStrictEqual({ withinTheHour, afterItExpired: blocked(h), errors: h.errors }, {
				withinTheHour: [agentMergeSingleSignOnNotice('octo', 'https://github.com/orgs/octo/sso?authorization_request=first')],
				afterItExpired: [
					agentMergeSingleSignOnNotice('octo', 'https://github.com/orgs/octo/sso?authorization_request=first'),
					agentMergeSingleSignOnNotice('octo', 'https://github.com/orgs/octo/sso?authorization_request=second'),
				],
				errors: [],
			});
		}));

		test('asks to authorize single sign-on without challenging repository credentials when GitHub refuses reading the bound pull request', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000 }, async () => {
			const ssoAuthorizationUrl = 'https://github.com/orgs/octo/sso?authorization_request=bound';
			const h = createControllerHarness(disposables, { ...repairSnapshot(), core: { status: 'error', complete: false, error: { kind: 'authorization', statusCode: 403, message: saml, ssoAuthorizationUrl } } });
			const authenticationRequests: string[] = [];
			disposables.add(h.stateManager.onDidEmitNotification(notification => {
				if (notification.type === 'auth/required') {
					authenticationRequests.push(notification.resource.resource);
				}
			}));
			enable(h, { owner: 'octo', repo: 'repo', pullRequestUrls: ['https://github.com/octo/repo/pull/1'], pullRequestBranchName: 'feature' });
			await timeout(5 * 60_000);

			assert.deepStrictEqual({ blocked: blocked(h), authenticationRequests, errors: h.errors }, { blocked: [agentMergeSingleSignOnNotice('octo', ssoAuthorizationUrl)], authenticationRequests: [], errors: [] });
		}));

		test('tells the user once when no pull request turns up for the branch', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000 }, async () => {
			const h = createControllerHarness(disposables);
			enable(h, { owner: 'octo', repo: 'repo' });
			await timeout(4 * 60_000);
			const beforeTheDelay = blocked(h);
			await timeout(20 * 60_000);

			assert.deepStrictEqual({ beforeTheDelay, after: blocked(h), errors: h.errors }, {
				beforeTheDelay: [],
				after: [agentMergeMissingPullRequestNotice('feature')],
				errors: [],
			});
		}));
	});

	test('detects a refused gate fragment so a credential can be requested from the snapshot', () => {
		const saml = 'GitHub GraphQL request failed: Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization.';
		const ready = { status: 'ready', complete: true, value: {} };
		const snapshot = (overrides: object) => ({ core: ready, topLevelComments: ready, submittedReviews: ready, reviewThreads: ready, checks: ready, mergeability: ready, ...overrides }) as unknown as PullRequestSnapshot;

		assert.deepStrictEqual({
			// Only the first refresh of a subscription throws; every later failure is
			// recorded here, which is the state the SAML scenario actually reaches.
			refused: firstCredentialFailure(snapshot({ checks: { status: 'error', complete: false, error: { kind: 'authorization', statusCode: 200, message: saml } } }), agentMergeGateFragments),
			signedOut: firstCredentialFailure(snapshot({ core: { status: 'error', complete: false, error: { kind: 'authentication', message: 'Bad credentials' } } }), agentMergeGateFragments)?.id,
			// A failure the user cannot fix by authorizing must not prompt.
			serverError: firstCredentialFailure(snapshot({ checks: { status: 'error', complete: false, error: { kind: 'server', message: 'boom' } } }), agentMergeGateFragments),
			stillLoading: firstCredentialFailure(snapshot({ mergeability: { status: 'loading', complete: false } }), agentMergeGateFragments),
			healthy: firstCredentialFailure(snapshot({}), agentMergeGateFragments),
			saml: isSamlEnforcementError(saml),
			notSaml: isSamlEnforcementError('Bad credentials'),
		}, {
			refused: { id: 'checks:authorization', kind: 'authorization', message: saml },
			signedOut: 'core:authentication',
			serverError: undefined,
			stillLoading: undefined,
			healthy: undefined,
			saml: true,
			notSaml: false,
		});
	});
});

const REPOSITORY = 'file:///repo';
const OTHER_REPOSITORY = 'file:///other';
const THIRD_REPOSITORY = 'file:///third';

function repairSnapshot(): PullRequestSnapshot {
	return {
		ref: { host: 'api.github.com', accountId: '1', owner: 'octo', repo: 'repo', number: 1 },
		generation: 1,
		headGeneration: 1,
		core: {
			status: 'ready',
			complete: true,
			value: {
				repositoryNameWithOwner: 'octo/repo',
				number: 1,
				title: 'Change',
				url: 'https://github.com/octo/repo/pull/1',
				state: 'open',
				draft: false,
				headSha: 'head',
				headRef: 'feature-tools',
				baseSha: 'base',
				baseRef: 'main',
				headRepositoryNameWithOwner: 'octo/repo',
			},
		},
		topLevelComments: { status: 'ready', complete: true, value: [] },
		submittedReviews: { status: 'ready', complete: true, value: [] },
		reviewThreads: { status: 'ready', complete: true, headSha: 'head', value: [] },
		checks: {
			status: 'ready',
			complete: true,
			headSha: 'head',
			value: {
				headSha: 'head',
				requirednessComplete: true,
				expectedSuites: [],
				expectedSuitesComplete: true,
				checks: [{ id: 'required', type: 'checkRun', name: 'Build', required: true, status: 'COMPLETED', conclusion: 'FAILURE' }],
			},
		},
		mergeability: {
			status: 'ready',
			complete: true,
			headSha: 'head',
			value: {
				headSha: 'head',
				baseSha: 'base',
				mergeable: 'MERGEABLE',
				mergeStateStatus: 'CLEAN',
				viewerCanUpdate: true,
				viewerCanMerge: true,
				viewerCanEnableAutoMerge: true,
				allowedMergeMethods: ['SQUASH'],
				autoMergeEnabled: false,
				mergeQueueRequired: false,
				queueRequirementKnown: true,
			},
		},
	};
}

function summary(resource: string): SessionSummary & { readonly defaultChat: string } {
	const now = new Date().toISOString();
	return {
		resource,
		provider: 'copilot',
		title: 'Agent Merge',
		status: SessionStatus.Idle,
		createdAt: now,
		modifiedAt: now,
		workingDirectories: [REPOSITORY],
		defaultChat: buildDefaultChatUri(resource),
	};
}
