/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as sinon from 'sinon';
import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { isLinux } from '../../../../base/common/platform.js';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { isEqual } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentWorkingDirectoryChangedError, type IAgent } from '../../common/agent.js';
import type { IAgentHostChatContributionContext } from '../../common/agentHostChatContributionsService.js';
import type { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { META_DIFF_BASE_BRANCH } from '../../common/agentHostGitService.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostGlobalAutoApproveEnabledConfigKey, platformSessionSchema, schemaProperty } from '../../common/agentHostSchema.js';
import { AgentSystemNotificationKind, AgentSystemNotificationWorkspaceKind, readAgentSystemNotificationMeta, serializeAgentWorkspaceTransition } from '../../common/meta/agentSystemNotificationMeta.js';
import { isAgentWorkspaceContinuationMessage } from '../../common/meta/agentWorkspaceContinuationMeta.js';
import type { ISessionDatabase } from '../../common/sessionDataService.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import type { IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { sessionReducer } from '../../common/state/protocol/channels-session/reducer.js';
import { AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY, AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY, AH_META_WORKSPACELESS_DB_KEY, buildChatUri, buildDefaultChatUri, ChatInteractivity, ChatOriginKind, createErrorResponsePart, customizationId, CustomizationLoadStatus, CustomizationType, isHostNoticeTurn, isMessageHiddenFromTranscript, isMessageRequestHiddenFromTranscript, MessageKind, readMessageSystemInitiatedLabel, readSessionGitState, readSessionHasWorkspaceTransitions, readSessionIsolatedChatWorktrees, readSessionWorkspaceless, ResponsePartKind, SessionStatus, TurnState, withSessionGitState, withSessionWorkspaceless, type ErrorInfo, type Message, type SessionState, type Turn } from '../../common/state/sessionState.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import type { IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import type { IAgentHostTurnService, IDeferredAgentHostTurn } from '../../node/agentHostTurnService.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import { SessionDatabase } from '../../node/sessionDatabase.js';
import { SessionWorkspaceConversionContribution } from '../../node/chatContributions/sessionWorkspaceConversion/sessionWorkspaceConversionContribution.js';
import { SessionWorkspaceConversionService, type IChatIsolationHost, type ISessionWorkspaceConversionService } from '../../node/chatContributions/sessionWorkspaceConversion/sessionWorkspaceConversionService.js';
import { AgentServerToolHost, type IAgentHostServerToolService } from '../../node/shared/agentServerToolHost.js';
import { createSessionIsolationToolGroup } from '../../node/shared/sessionIsolationTools.js';
import { SessionServerToolName } from '../../common/serverToolNames.js';
import { NullAgentHostWorktreeIsolation, WORKTREE_META_REPOSITORY_ROOT, type IIsolationConfigContribution, type IResolveIsolationConfigRequest, type IResolveWorkingDirectoryRequest, type ISessionWorktree } from '../../node/shared/worktreeIsolation.js';
import { createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';
import { MockAgent } from './mockAgent.js';
import { createTestAgentHostProviderService } from './testAgentHostProviderService.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { SessionStateMirrorFlush } from '../../common/agentHostSessionStateStore.js';
import { createTestSessionStateStore } from './chatMetadataTestHelpers.js';
import { AgentHostDatabase } from '../../node/agentHostDatabase.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';

class TestWorktreeIsolation extends NullAgentHostWorktreeIsolation {
	override readonly supported = true;
	readonly requests: IResolveWorkingDirectoryRequest[] = [];
	readonly createdWorktrees: URI[] = [];
	readonly removedWorktrees: ISessionWorktree[] = [];
	readonly externalProjectRequests: URI[] = [];
	readonly retainedSessions: string[] = [];

	override async retainSessionWorktree(session: URI): Promise<void> {
		this.retainedSessions.push(session.toString());
	}

	constructor(readonly worktree: URI, readonly repository = URI.file('/workspace/project')) {
		super();
	}

	override async resolveIsolationConfig(_request: IResolveIsolationConfigRequest): Promise<IIsolationConfigContribution> {
		return {
			isolationProperty: schemaProperty<'folder' | 'worktree'>({
				type: 'string',
				title: 'Isolation',
				description: 'Isolation',
				enum: ['folder', 'worktree'],
				default: 'worktree',
			}),
			branchProperty: schemaProperty<string>({
				type: 'string',
				title: 'Branch',
				description: 'Branch',
				default: 'main',
			}),
			worktreeBranchPrefixProperty: undefined,
			worktreeIncludeFilesProperty: undefined,
			worktreeSymlinkFoldersProperty: undefined,
			pullRequestUrlProperty: schemaProperty<string>({
				type: 'string',
				title: 'Pull Request',
				description: 'Pull Request',
				readOnly: true,
				sessionMutable: false,
			}),
			isolationValue: 'worktree',
			branchDefault: 'main',
			branchValue: 'main',
		};
	}

	override async resolveForWorkspaceConversion(request: IResolveWorkingDirectoryRequest): Promise<URI> {
		this.requests.push(request);
		await request.onWillCreate?.({
			repositoryRoot: this.repository,
			worktreePath: this.worktree,
			baseBranch: 'main',
			branchName: 'feature',
		});
		this.createdWorktrees.push(this.worktree);
		return this.worktree;
	}

	override sessionWorktreeInfo(_sessionId: string) {
		return { project: { uri: this.repository, displayName: 'project' }, workingDirectory: this.worktree, branchName: 'feature' };
	}

	override async resolveExternalWorktreeProject(workingDirectory: URI) {
		this.externalProjectRequests.push(workingDirectory);
		return isEqual(workingDirectory, this.worktree)
			? {
				project: { uri: this.repository, displayName: 'project' },
				metadata: {
					[WORKTREE_META_REPOSITORY_ROOT]: this.repository.toString(),
					[META_DIFF_BASE_BRANCH]: 'main',
				},
			}
			: undefined;
	}

	override async prepareSessionDeletion(_sessionUri: URI, _sessionId: string): Promise<ISessionWorktree> {
		return { repositoryRoot: this.repository, worktree: this.worktree };
	}

	override async removeSessionWorktree(_sessionId: string, worktree: ISessionWorktree | undefined): Promise<void> {
		if (worktree) {
			this.removedWorktrees.push(worktree);
		}
	}

	override async discardSessionWorktree(_sessionUri: URI, sessionId: string, worktree: ISessionWorktree | undefined): Promise<void> {
		await this.removeSessionWorktree(sessionId, worktree);
	}
}

class GatedConversionDatabase extends TestSessionDatabase {
	readonly writeStarted = new DeferredPromise<void>();
	readonly releaseWrite = new DeferredPromise<void>();
	readonly conversionMetadata: Readonly<Record<string, string>>[] = [];

	private _mergeIntoLast = false;

	// Session-level keys reach the database through the state store's mirror.
	override async applyMetadataChanges(set: Readonly<Record<string, string>>, remove: readonly string[]): Promise<void> {
		if (set[AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY] === undefined) {
			this.conversionMetadata.push({ ...set });
			this._mergeIntoLast = true;
		}
		await this._waitForRelease();
		await super.applyMetadataChanges(set, remove);
	}

	override async setMetadataValues(values: Readonly<Record<string, string>>): Promise<void> {
		if (this._mergeIntoLast) {
			this._mergeIntoLast = false;
			Object.assign(this.conversionMetadata[this.conversionMetadata.length - 1], values);
		} else {
			this.conversionMetadata.push(values);
		}
		await this._waitForRelease();
		await super.setMetadataValues(values);
	}

	override async setWorkspaceConversion(turnId: string, transition: string, metadata: Readonly<Record<string, string>>): Promise<void> {
		this.conversionMetadata.push(metadata);
		await this._waitForRelease();
		await super.setWorkspaceConversion(turnId, transition, metadata);
	}

	private async _waitForRelease(): Promise<void> {
		this.writeStarted.complete();
		await this.releaseWrite.p;
	}
}

suite('SessionWorkspaceConversionService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(
		worktreeIsolation = new NullAgentHostWorktreeIsolation(),
		requestWorkspaceTrust: IAgentHostClientConnectionService['requestWorkspaceTrust'] = async () => true,
		database: ISessionDatabase = new TestSessionDatabase(),
		providerId = 'copilot',
		chatIsolationHost?: IChatIsolationHost,
	) {
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		const sessionDataService = createSessionDataService(database);
		const stateStore = disposables.add(createTestSessionStateStore(disposables.add(new AgentHostDatabase(':memory:')), sessionDataService));
		const agent = new MockAgent(providerId, { multipleChats: { fork: true }, multipleWorkingDirectories: { immutablePrimary: true } }, { workspaceConversion: true });
		disposables.add({ dispose: () => agent.dispose() });
		const providerService = createTestAgentHostProviderService(() => agent);
		const trustRequests: { clientId: string; workspace: string; trustedParent?: string }[] = [];
		const connectedClientIds = new Set<string>();
		const clientConnections = new class extends mock<IAgentHostClientConnectionService>() {
			override isClientConnected(clientId: string): boolean {
				return connectedClientIds.has(clientId);
			}
			override async requestWorkspaceTrust(clientId: string, request: { readonly workspace: string; readonly trustedParent?: string }): Promise<boolean> {
				trustRequests.push({ clientId, ...request });
				return requestWorkspaceTrust(clientId, request);
			}
		}();
		const continuations: { chat: string; message: Message }[] = [];
		const outcomeKindsAtContinuation: Array<Array<AgentSystemNotificationKind | undefined>> = [];
		const deferredContinuations: { chat: string; message: Message; turnId: string }[] = [];
		const continuationCredentials: (IAgentHostCredentialSource | undefined)[] = [];
		const failedContinuations: { chat: string; error: ErrorInfo; turnId: string }[] = [];
		let deferredTurnCounter = 0;
		const turnService = new class extends mock<IAgentHostTurnService>() {
			override beginDeferredTurnMessage(targetChat: URI, message: Message, credentials?: IAgentHostCredentialSource): IDeferredAgentHostTurn {
				const turnId = `continuation-${++deferredTurnCounter}`;
				stateManager.dispatchServerAction(targetChat.toString(), {
					type: ActionType.ChatTurnStarted,
					turnId,
					startedAt: new Date(2).toISOString(),
					message,
				});
				deferredContinuations.push({ chat: targetChat.toString(), message, turnId });
				continuationCredentials.push(credentials);
				return { turnId, ...(credentials ? { credentials } : {}) };
			}

			override continueDeferredTurnMessage(targetChat: URI, turn: IDeferredAgentHostTurn, message: Message): boolean {
				if (stateManager.getActiveTurnId(targetChat.toString()) !== turn.turnId) {
					return false;
				}
				const activeTurn = stateManager.getChatState(targetChat.toString())?.activeTurn;
				outcomeKindsAtContinuation.push(activeTurn?.responseParts.flatMap(part =>
					part.kind === ResponsePartKind.SystemNotification ? [readAgentSystemNotificationMeta(part).kind] : []
				) ?? []);
				continuations.push({ chat: targetChat.toString(), message });
				return true;
			}

			override failDeferredTurnMessage(targetChat: URI, turn: IDeferredAgentHostTurn, error: ErrorInfo): boolean {
				if (stateManager.getActiveTurnId(targetChat.toString()) !== turn.turnId) {
					return false;
				}
				failedContinuations.push({ chat: targetChat.toString(), error, turnId: turn.turnId });
				stateManager.dispatchServerAction(targetChat.toString(), {
					type: ActionType.ChatError,
					turnId: turn.turnId,
					duration: 1,
					part: createErrorResponsePart(error),
				});
				return true;
			}
		}();
		const refreshedServerTools: string[] = [];
		const serverToolHost = new class extends mock<IAgentHostServerToolService>() {
			override advertise(targetSession: string): void {
				refreshedServerTools.push(targetSession);
			}
		}();
		const gitRefreshes: string[] = [];
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override getMaterializedWorktreeMeta(session: string, branchName: string) {
				return withSessionGitState(stateManager.getSessionState(session)?._meta, { branchName });
			}
			override async refreshSessionGitState(session: string): Promise<void> {
				gitRefreshes.push(session);
			}
		}();
		const pullRequestLinks: string[] = [];
		const service = disposables.add(new SessionWorkspaceConversionService(chatIsolationHost ?? {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => { throw new Error('Single-chat isolation must not require multi-root preparation'); },
			setChatWorkingDirectory: async (session, chat, directory, replaceSessionWorkspace) => {
				assert.strictEqual(replaceSessionWorkspace, true);
				stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionWorkingDirectoryReplaced,
					directory: stateManager.getSessionSummary(session.toString())!.workingDirectories![0],
					replacement: directory.toString(),
				});
				stateManager.dispatchServerAction(chat.toString(), { type: ActionType.ChatWorkingDirectorySet, directory: directory.toString() });
				stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
				});
			},
			linkChatPullRequest: async (_session, _chat, url, _credentials, baseBranch) => { pullRequestLinks.push(`link ${url} against ${baseBranch}`); },
		}, stateManager, providerService, sessionDataService, worktreeIsolation, configurationService, clientConnections, turnService, serverToolHost, logService, gitStateService, createTestChatOwnershipService(stateManager), stateStore, disposables.add(new AgentHostAuthenticationService(logService))));
		const session = URI.from({ scheme: providerId, path: '/workspace-less' });
		const chat = URI.parse(buildDefaultChatUri(session));
		const scratch = URI.file('/tmp/copilot-scratch/workspace-less');
		stateManager.createSession({
			resource: session.toString(),
			provider: providerId,
			title: 'Workspace-less Session',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: [scratch.toString()],
			_meta: withSessionWorkspaceless(undefined, true),
			defaultChat: buildDefaultChatUri(session.toString()),
		});
		return { service, stateStore, stateManager, configurationService, sessionDataService, database, agent, session, chat, scratch, continuations, outcomeKindsAtContinuation, deferredContinuations, continuationCredentials, failedContinuations, trustRequests, connectedClientIds, refreshedServerTools, serverToolHost, gitRefreshes, pullRequestLinks };
	}

	function setSessionConfig(harness: ReturnType<typeof createHarness>, values: Record<string, unknown>): void {
		harness.stateManager.setSessionConfig(harness.session.toString(), {
			schema: platformSessionSchema.toProtocol(),
			values,
		});
	}

	function startTurn(stateManager: AgentHostStateManager, chat: URI, turnId = 'turn-1'): void {
		stateManager.dispatchServerAction(chat.toString(), chatTurnStarted(turnId, 'Implement the feature', new Date(1).toISOString()));
	}

	function completeTurn(stateManager: AgentHostStateManager, chat: URI, turnId = 'turn-1'): void {
		stateManager.dispatchServerAction(chat.toString(), chatTurnComplete(turnId, 1));
	}

	function completePriorTurn(stateManager: AgentHostStateManager, chat: URI): void {
		startTurn(stateManager, chat, 'turn-0');
		completeTurn(stateManager, chat, 'turn-0');
	}

	function updateSessionWorkspace(harness: ReturnType<typeof createHarness>): Promise<void> {
		return harness.service.updateSessionWorkspace(harness.chat.toString(), 'turn-1');
	}

	/**
	 * Drives a workspace change the way the tools do: the chat requests it from
	 * an active turn (`set_workspace`, or `isolate_session` when no folder is
	 * given) and the host applies it, then continues, once that turn ends.
	 * Returns whether the request scheduled a change.
	 */
	async function changeWorkspaceViaTool(harness: ReturnType<typeof createHarness>, chat: URI, workspace: URI | undefined, isolation = false, turnId = 'turn-1'): Promise<boolean> {
		startTurn(harness.stateManager, chat, turnId);
		let scheduled = true;
		if (workspace) {
			scheduled = harness.service.requestSessionWorkspaceUpdate(chat, turnId, workspace, isolation, 'client');
		} else {
			harness.service.requestChatIsolation(chat, turnId, 'client');
		}
		completeTurn(harness.stateManager, chat, turnId);
		await harness.service.updateSessionWorkspace(chat.toString(), turnId);
		return scheduled;
	}

	/** The session works in the folder of `repository` as its project, as the host resolves it with git. */
	function setProject(harness: ReturnType<typeof createHarness>, repository = URI.file('/workspace/project')): void {
		harness.stateManager.setSessionProject(harness.session.toString(), { uri: repository.toString(), displayName: 'project' });
	}

	/** The folder a chat that can move passes to `isolate_session`: the conversion service moves the chat whatever its folder. */
	const chatFolder = URI.file('/workspace/chat-folder');
	const isolateArgs = { folders: [chatFolder.fsPath] };

	function createIsolationTools(service: SessionWorkspaceConversionService) {
		return createSessionIsolationToolGroup({
			supportsChatIsolation: resource => service.supportsChatIsolation(resource),
			requestChatIsolation: (chat, turnId, primary, additionalFolders) => service.requestChatIsolation(chat, turnId, 'client-1', { isolateFolders: additionalFolders }),
			getIsolatableFolders: async (_session, chat) => service.canIsolateChat(chat) ? { folders: [chatFolder], primary: chatFolder } : { folders: [] },
		});
	}

	function makeFolderSession(harness: ReturnType<typeof createHarness>): void {
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionReady });
		harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, false));
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => { };
		setSessionConfig(harness, {
			[SessionConfigKey.Isolation]: 'folder',
			[SessionConfigKey.AutoApprove]: 'default',
			[SessionConfigKey.WorktreeIncludeFiles]: ['.env'],
		});
	}

	for (const isolation of [false, true]) {
		for (const phase of ['provider', 'metadata'] as const) {
			test(`preserves config edits during ${phase} for a workspace change (isolation: ${isolation})`, async () => {
				let edited = false;
				const editConfig = () => {
					if (!edited) {
						edited = true;
						harness.stateManager.dispatchServerAction(harness.session.toString(), {
							type: ActionType.SessionConfigChanged,
							config: { mode: 'autopilot', autoApprove: 'assisted' },
						});
					}
				};
				const database = new class extends TestSessionDatabase {
					override async setMetadataValues(values: Readonly<Record<string, string>>): Promise<void> {
						await super.setMetadataValues(values);
						if (phase === 'metadata' && values.configValues) {
							editConfig();
						}
					}
					override async setWorkspaceConversion(turnId: string, transition: string, metadata: Readonly<Record<string, string>>): Promise<void> {
						await super.setWorkspaceConversion(turnId, transition, metadata);
						if (phase === 'metadata') {
							editConfig();
						}
					}
				};
				const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')), async () => true, database);
				makeFolderSession(harness);
				harness.stateManager.dispatchServerAction(harness.session.toString(), {
					type: ActionType.SessionConfigChanged,
					config: { mode: 'interactive', branch: 'old-branch' },
				});
				const provider: IAgent = harness.agent;
				provider.setChatWorkingDirectory = async () => {
					if (phase === 'provider') {
						editConfig();
					}
				};
				await changeWorkspaceViaTool(harness, harness.chat, URI.file('/workspace/destination'), isolation);
				const expected = {
					isolation: isolation ? 'worktree' : 'folder', mode: 'autopilot', autoApprove: 'assisted',
					worktreeIncludeFiles: ['.env'], ...(isolation ? { branch: 'main' } : {}),
				};
				assert.deepStrictEqual({
					host: harness.stateManager.getSessionState(harness.session.toString())?.config?.values,
					persisted: JSON.parse((await database.getMetadata('configValues'))!),
				}, { host: expected, persisted: expected });
			});
		}
	}

	test('a peer workspace conversion retains its remote sponsor without desktop authentication', async () => {
		const directory = URI.file('/workspace/project.worktrees/remote');
		const token = 'remote-workspace';
		const credentials: IAgentHostCredentialSource = {
			getCredential: request => ({ resource: request.resource, token, revision: 1, expiresAt: undefined }),
		};
		const preparedTokens: (string | undefined)[] = [];
		const providerTokens: (string | undefined)[] = [];
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async (_session, _folder, options) => {
				preparedTokens.push(options.credentialSource?.getCredential({ resource: 'https://api.github.com' })?.token);
				return { directory, release: async () => { } };
			},
			setChatWorkingDirectory: async (session, chat, next) => {
				harness.stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [next.toString()] },
				});
			},
		};
		const harness = createHarness(new TestWorktreeIsolation(directory), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const peer = URI.parse(buildChatUri(harness.session, 'remote-peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), {
			workingDirectories: [harness.scratch.toString()],
		});
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async (_chat, context) => {
			providerTokens.push(context.credentials?.getCredential({ resource: 'https://api.github.com' })?.token);
		};
		startTurn(harness.stateManager, peer);
		harness.service.requestSessionWorkspaceUpdate(peer, 'turn-1', harness.scratch, true, 'client-1', credentials);
		completeTurn(harness.stateManager, peer);
		await harness.service.updateSessionWorkspace(peer.toString(), 'turn-1');
		assert.deepStrictEqual({
			preparedTokens,
			providerTokens,
			continuation: harness.continuationCredentials.map(source => source?.getCredential({ resource: 'https://api.github.com' })?.token),
		}, { preparedTokens: [token], providerTokens: [token], continuation: [token] });
	});

	for (const target of ['main', 'peer'] as const) {
		for (const sharedFolder of [false, true]) {
			test(`isolates only the ${target} chat with ${sharedFolder ? 'shared' : 'different'} folders while another chat is active`, async () => {
				const worktree = URI.file('/workspace/project.worktrees/chat');
				const isolation = new TestWorktreeIsolation(worktree);
				const host: IChatIsolationHost = {
					runWithChatCatalogLock: (_session, operation) => operation(),
					prepareChatWorkingDirectory: async (session, source, options) => {
						assert.deepStrictEqual({ source: source.toString(), forceNew: options.isolation === 'worktree' && options.forceNewWorktree }, {
							source: (target === 'main' || sharedFolder ? harness.scratch : otherFolder).toString(), forceNew: true,
						});
						for (const chat of harness.stateManager.getSessionState(session.toString())!.chats) {
							const roots = chat.workingDirectories ?? [harness.scratch.toString()];
							harness.stateManager.dispatchServerAction(session.toString(), {
								type: ActionType.SessionChatUpdated, chat: chat.resource, changes: { workingDirectories: [...roots] },
							});
						}
						harness.stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: worktree.toString() });
						return { directory: worktree, release: async () => { throw new Error('Successful isolation must retain its worktree'); } };
					},
					setChatWorkingDirectory: async (session, chat, directory) => {
						harness.stateManager.dispatchServerAction(session.toString(), {
							type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
						});
					},
				};
				const harness = createHarness(isolation, async () => true, new TestSessionDatabase(), 'copilot', host);
				makeFolderSession(harness);
				const otherFolder = URI.file('/workspace/other');
				const peer = URI.parse(buildChatUri(harness.session, 'peer'));
				if (!sharedFolder) {
					harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: otherFolder.toString() });
				}
				harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [(sharedFolder ? harness.scratch : otherFolder).toString()] });
				harness.stateManager.dispatchServerAction(harness.session.toString(), {
					type: ActionType.SessionChatUpdated, chat: harness.chat.toString(), changes: { workingDirectories: [harness.scratch.toString()] },
				});
				const callingChat = target === 'main' ? harness.chat : peer;
				const otherChat = target === 'main' ? peer : harness.chat;
				const calls: { chat: string; owner: string; storage: string; directory: string }[] = [];
				const provider: IAgent = harness.agent;
				provider.setChatWorkingDirectory = async (chat, context, directory) => { calls.push({ chat: chat.toString(), owner: context.owner.get().toString(), storage: context.resource.toString(), directory: directory.toString() }); };
				completePriorTurn(harness.stateManager, callingChat);
				startTurn(harness.stateManager, callingChat);
				startTurn(harness.stateManager, otherChat, 'other-turn');
				setProject(harness);
				const previous = harness.stateManager.getSessionState(harness.session.toString())!;
				harness.service.requestChatIsolation(callingChat, 'turn-1', 'client-1');
				assert.deepStrictEqual([harness.service.isPending(callingChat.toString()), harness.service.isPending(otherChat.toString()), harness.service.isPending(callingChat.toString(), true)], [true, false, false]);
				completeTurn(harness.stateManager, callingChat);
				await harness.service.updateSessionWorkspace(callingChat.toString(), 'turn-1');
				await timeout(0);
				assert.match(harness.continuations[0]?.message.text ?? '', /Only this chat now uses the worktree/);
				const state = harness.stateManager.getSessionState(harness.session.toString())!;
				assert.deepStrictEqual({
					calls, sessionRoots: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories, config: state.config,
					roots: state.chats.map(chat => [chat.resource, chat.workingDirectories]),
					otherTurn: harness.stateManager.getActiveTurnId(otherChat.toString()),
					continuations: harness.continuations.map(entry => entry.chat),
					available: harness.service.canIsolateChat(callingChat),
					persisted: await harness.database.getMetadata('agentHost.chatIsolationDirectory'),
					isolatedWorktrees: readSessionIsolatedChatWorktrees(harness.stateManager.getSessionSummary(harness.session.toString())?._meta),
				}, {
					calls: [{ chat: callingChat.toString(), owner: harness.session.toString(), storage: (target === 'main' ? harness.session : peer).toString(), directory: worktree.toString() }],
					sessionRoots: [harness.scratch.toString(), ...sharedFolder ? [] : [otherFolder.toString()], worktree.toString()], config: previous.config,
					roots: previous.chats.map(chat => [chat.resource, chat.resource === callingChat.toString() ? [worktree.toString()] : chat.workingDirectories]),
					otherTurn: 'other-turn', continuations: [callingChat.toString()], available: false, persisted: worktree.toString(),
					isolatedWorktrees: [worktree.toString()],
				});
			});
		}
	}

	for (const withExtraFolder of [false, true]) {
		test(`moves a chat of several folders to a worktree of its main folder, keeping its other folders${withExtraFolder ? ', and moves the extra folder it names before its one continuation' : ''}`, async () => {
			const worktree = URI.file('/workspace/project.worktrees/chat');
			const lib = URI.file('/workspace/lib');
			const docs = URI.file('/workspace/docs');
			const docsWorktree = URI.file('/workspace/docs.worktrees/chat');
			const moves: { directory: string; replaceSessionWorkspace: boolean; additional: string[] | undefined }[] = [];
			const isolatedFolders: { folder: string; sponsor: string | undefined }[] = [];
			const preparedSponsors: (string | undefined)[] = [];
			const sponsorOf = (source: IAgentHostCredentialSource | undefined) => source?.getCredential({ resource: 'https://api.github.com' })?.token;
			const credentials: IAgentHostCredentialSource = {
				getCredential: request => ({ resource: request.resource, token: 'calling-turn', revision: 1, expiresAt: undefined }),
			};
			const chatFolders = () => harness.stateManager.getSessionState(harness.session.toString())!.chats.find(chat => chat.resource === harness.chat.toString())?.workingDirectories;
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async (session, _folder, options) => {
					preparedSponsors.push(sponsorOf(options.credentialSource));
					harness.stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: worktree.toString() });
					return { directory: worktree, release: async () => { throw new Error('Successful isolation must retain its worktree'); } };
				},
				setChatWorkingDirectory: async (session, chat, directory, replaceSessionWorkspace, _expected, additional) => {
					moves.push({ directory: directory.toString(), replaceSessionWorkspace, additional: additional?.map(folder => folder.toString()) });
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory, ...additional ?? []].map(folder => folder.toString()) },
					});
				},
				isolateChatFolder: async (session, chat, folder, sponsor) => {
					isolatedFolders.push({ folder: folder.toString(), sponsor: sponsorOf(sponsor) });
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: chatFolders()!.map(candidate => candidate === folder.toString() ? docsWorktree.toString() : candidate) },
					});
					return docsWorktree;
				},
			};
			const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
			makeFolderSession(harness);
			for (const folder of [lib, docs]) {
				harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: folder.toString() });
			}
			harness.stateManager.dispatchServerAction(harness.session.toString(), {
				type: ActionType.SessionChatUpdated, chat: harness.chat.toString(), changes: { workingDirectories: [harness.scratch, lib, docs].map(folder => folder.toString()) },
			});
			const providerMoves: { directory: string; additional: string[] | undefined }[] = [];
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async (_chat, _context, directory, options) => {
				providerMoves.push({ directory: directory.toString(), additional: options?.additionalDirectories?.map(folder => folder.toString()) });
			};
			setProject(harness);
			const canIsolate = harness.service.canIsolateChat(harness.chat);
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1', { primary: harness.scratch, isolateFolders: withExtraFolder ? [docs] : [], credentials });
			completeTurn(harness.stateManager, harness.chat);
			await updateSessionWorkspace(harness);

			const kept = [lib, docs].map(folder => folder.toString());
			assert.deepStrictEqual({
				canIsolate,
				providerMoves,
				moves,
				isolatedFolders,
				chatFolders: chatFolders(),
				continuations: harness.continuations.length,
				// The calling turn's source sponsors every worktree and the continuation
				preparedSponsors,
				continuationSponsors: harness.continuationCredentials.map(sponsorOf),
			}, {
				canIsolate: true,
				// Its other folders stay; the session's folders are never replaced by the new one
				providerMoves: [{ directory: worktree.toString(), additional: kept }],
				moves: [{ directory: worktree.toString(), replaceSessionWorkspace: false, additional: kept }],
				isolatedFolders: withExtraFolder ? [{ folder: docs.toString(), sponsor: 'calling-turn' }] : [],
				chatFolders: [worktree.toString(), lib.toString(), (withExtraFolder ? docsWorktree : docs).toString()],
				continuations: 1,
				preparedSponsors: ['calling-turn'],
				continuationSponsors: ['calling-turn'],
			});
			assert.match(harness.continuations[0].message.text, /Only this chat now uses the worktree at .* instead of /);
			if (withExtraFolder) {
				assert.ok(harness.continuations[0].message.text.includes(`${JSON.stringify(docs.fsPath)} is now ${JSON.stringify(docsWorktree.fsPath)}`));
			}
		});
	}

	test('does not move the main folder of a chat of several folders that is already the session\'s worktree', () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/chat')));
		makeFolderSession(harness);
		setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'worktree' });
		const lib = URI.file('/workspace/lib');
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: lib.toString() });
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionChatUpdated, chat: harness.chat.toString(), changes: { workingDirectories: [harness.scratch, lib].map(folder => folder.toString()) },
		});
		startTurn(harness.stateManager, harness.chat);
		assert.deepStrictEqual({
			canIsolate: harness.service.canIsolateChat(harness.chat),
			request: (() => {
				try {
					harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
					return 'scheduled';
				} catch (error) {
					return /cannot be changed to a new worktree/.test(String(error)) ? 'rejected' : String(error);
				}
			})(),
		}, { canIsolate: false, request: 'rejected' });
	});

	test('schedules a chat move only for the main folder the user confirmed, and not while its other folders are already moving', () => {
		let foldersPending = false;
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => { throw new Error('Nothing is prepared'); },
			setChatWorkingDirectory: async () => { throw new Error('Nothing moves'); },
			hasPendingFolderIsolation: () => foldersPending,
		};
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/chat')), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const lib = URI.file('/workspace/lib');
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: lib.toString() });
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionChatUpdated, chat: harness.chat.toString(), changes: { workingDirectories: [harness.scratch, lib].map(folder => folder.toString()) },
		});
		startTurn(harness.stateManager, harness.chat);
		const request = (options: Parameters<typeof harness.service.requestChatIsolation>[3]) => {
			try {
				harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1', options);
				return 'scheduled';
			} catch (error) {
				return String(error instanceof Error ? error.message : error);
			}
		};
		const changedPrimary = request({ primary: lib });
		foldersPending = true;
		const whileFoldersMove = request({ primary: harness.scratch });
		const pendingAfterRejections = harness.service.isPending(harness.chat.toString());
		foldersPending = false;
		const confirmed = request({ primary: harness.scratch, isolateFolders: [lib] });
		assert.deepStrictEqual({ changedPrimary, whileFoldersMove, pendingAfterRejections, confirmed, pending: harness.service.isPending(harness.chat.toString()) }, {
			changedPrimary: `This chat's main folder changed to ${harness.scratch.fsPath}; ask again to move it.`,
			whileFoldersMove: 'Other folders of this chat are already moving into worktrees in this turn; name all the folders to move in one request.',
			pendingAfterRejections: false,
			confirmed: 'scheduled',
			pending: true,
		});
	});

	test('pending workspace preparation is cleared with the session that owns the chat, not the session named by its URI', async () => {
		const worktree = URI.file('/workspace/project.worktrees/chat');
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => { throw new Error('No worktree should be prepared'); },
			setChatWorkingDirectory: async () => { throw new Error('No workspace should change'); },
		};
		const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const named = URI.from({ scheme: 'copilot', path: '/named-by-uri' }).toString();
		harness.stateManager.createSession({ resource: named, provider: 'copilot', title: 'Named', status: SessionStatus.Idle, createdAt: new Date(1).toISOString(), modifiedAt: new Date(1).toISOString(), defaultChat: buildDefaultChatUri(named) });
		const chat = URI.parse(buildChatUri(named, 'moved'));
		harness.stateManager.addChat(harness.session.toString(), chat.toString(), creationTimeChatStorageResource(harness.session.toString(), chat.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		startTurn(harness.stateManager, chat);
		harness.service.requestChatIsolation(chat, 'turn-1', 'client-1');
		const requested = harness.service.isPending(chat.toString());
		harness.stateManager.removeSession(named);
		const afterNamedRemoved = harness.service.isPending(chat.toString());
		harness.stateManager.removeSession(harness.session.toString());

		assert.deepStrictEqual({ requested, afterNamedRemoved, afterOwnerRemoved: harness.service.isPending(chat.toString()) }, {
			requested: true, afterNamedRemoved: true, afterOwnerRemoved: false,
		});
	});

	test('isolation state follows a moved main chat when its previous session is removed', async () => {
		const worktree = URI.file('/workspace/project.worktrees/chat');
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => { throw new Error('No worktree should be prepared'); },
			setChatWorkingDirectory: async () => { throw new Error('No workspace should change'); },
		};
		const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const target = URI.from({ scheme: 'copilot', path: '/target' }).toString();
		harness.stateManager.createSession({ resource: target, provider: 'copilot', title: 'Target', status: SessionStatus.Idle, createdAt: new Date(1).toISOString(), modifiedAt: new Date(1).toISOString(), defaultChat: buildDefaultChatUri(target) });
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		harness.stateManager.reassignChatOwner(harness.chat.toString(), target);
		harness.stateManager.removeSession(harness.session.toString());
		const afterSourceRemoved = harness.service.isPending(harness.chat.toString());
		harness.stateManager.removeSession(target);

		assert.deepStrictEqual({ afterSourceRemoved, afterTargetRemoved: harness.service.isPending(harness.chat.toString()) }, {
			afterSourceRemoved: true, afterTargetRemoved: false,
		});
	});

	test('a chat with its own folder in a workspace-less session changes its workspace alone', () => {
		const worktree = URI.file('/workspace/project.worktrees/chat');
		const harness = createHarness(new TestWorktreeIsolation(worktree));
		makeFolderSession(harness);
		harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, true));
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		const own = URI.file('/workspace/own');
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [own.toString()] });
		const chatEntry = (isDefault: boolean, folder: URI) => ({
			isDefault, storage: undefined, title: undefined, titleSource: undefined, isRead: undefined, workingDirectories: undefined, launchWorkingDirectories: [folder.toString()], changes: undefined,
		});
		harness.stateStore.peek = () => ({
			session: harness.session.toString(),
			authority: 2 as const,
			revision: 1,
			values: new Map([[AH_META_WORKSPACELESS_DB_KEY, 'true']]),
			folders: new Map(),
			chats: new Map([[harness.chat.toString(), chatEntry(true, harness.scratch)], [peer.toString(), chatEntry(false, own)]]),
		});
		startTurn(harness.stateManager, peer);

		assert.deepStrictEqual({
			peerCanIsolate: harness.service.canIsolateChat(peer),
			defaultCanIsolate: harness.service.canIsolateChat(harness.chat),
			peerScheduled: harness.service.requestSessionWorkspaceUpdate(peer, 'turn-1', URI.file('/workspace/other'), false, 'client'),
		}, { peerCanIsolate: true, defaultCanIsolate: false, peerScheduled: true });
	});

	test('a peer sharing the default chat\'s scratch folder in a workspace-less session changes its workspace alone', () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/chat')));
		makeFolderSession(harness);
		harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, true));
		harness.stateManager.setScratchFolder(harness.scratch.toString(), true);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		const chatEntry = (isDefault: boolean) => ({
			isDefault, storage: undefined, title: undefined, titleSource: undefined, isRead: undefined, workingDirectories: undefined, launchWorkingDirectories: [harness.scratch.toString()], changes: undefined,
		});
		harness.stateStore.peek = () => ({
			session: harness.session.toString(),
			authority: 2 as const,
			revision: 1,
			values: new Map([[AH_META_WORKSPACELESS_DB_KEY, 'true']]),
			folders: new Map(),
			chats: new Map([[harness.chat.toString(), chatEntry(true)], [peer.toString(), chatEntry(false)]]),
		});
		startTurn(harness.stateManager, peer);

		const scheduled = harness.service.requestSessionWorkspaceUpdate(peer, 'turn-1', URI.file('/workspace/chosen'), false, 'client');

		assert.deepStrictEqual({
			scheduled,
			peerPending: harness.service.isPending(peer.toString()),
			wholeSessionBlocked: harness.service.isPending(peer.toString(), true),
			defaultChatPending: harness.service.isPending(harness.chat.toString()),
		}, { scheduled: true, peerPending: true, wholeSessionBlocked: false, defaultChatPending: false });
	});

	for (const target of ['nested', 'default', 'single'] as const) {
		test(`set_workspace from the ${target} chat of a workspace-less session ${target === 'single' ? 'converts the session' : 'changes only that chat'}`, async () => {
			const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/chat')));
			makeFolderSession(harness);
			harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, true));
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			const peerScratch = URI.file('/tmp/copilot-scratch/peer');
			if (target !== 'single') {
				harness.stateManager.setScratchFolder(peerScratch.toString(), true);
				harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [peerScratch.toString()] });
				// The session's folders aggregate every chat's folder, as the host records them.
				harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: peerScratch.toString() });
			}
			harness.stateManager.setScratchFolder(harness.scratch.toString(), true);
			const chatEntry = (isDefault: boolean, folder: URI) => ({
				isDefault, storage: undefined, title: undefined, titleSource: undefined, isRead: undefined, workingDirectories: undefined, launchWorkingDirectories: [folder.toString()], changes: undefined,
			});
			harness.stateStore.peek = () => ({
				session: harness.session.toString(),
				authority: 2 as const,
				revision: 1,
				values: new Map([[AH_META_WORKSPACELESS_DB_KEY, 'true']]),
				folders: new Map(),
				chats: new Map([[harness.chat.toString(), chatEntry(true, harness.scratch)], ...target === 'single' ? [] : [[peer.toString(), chatEntry(false, peerScratch)] as const]]),
			});
			const folder = URI.file('/workspace/chosen');
			const caller = target === 'nested' ? peer : harness.chat;

			startTurn(harness.stateManager, caller);
			const scheduled = harness.service.requestSessionWorkspaceUpdate(caller, 'turn-1', folder, false, 'client');
			const pending = harness.service.isPending(caller.toString());

			assert.deepStrictEqual({ scheduled, pending, wholeSessionBlocked: harness.service.isPending(caller.toString(), true) }, {
				scheduled: true, pending: true, wholeSessionBlocked: target === 'single',
			});
		});
	}

	test('lists a restored isolated chat\'s worktree in its session\'s summary once the session works in it again, not before, as the session names it', async () => {
		const worktree = URI.file('/workspace/project.worktrees/my chat');
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => { throw new Error('No worktree should be prepared'); },
			setChatWorkingDirectory: async () => { throw new Error('No workspace should change'); },
		};
		const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [worktree.toString()] });
		setProject(harness);
		// Recorded in another form of the folder than the one the session works in
		await harness.database.setMetadata('agentHost.chatIsolationDirectory', worktree.toString(true));
		await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		await timeout(0);
		const isolatedWorktrees = () => readSessionIsolatedChatWorktrees(harness.stateManager.getSessionSummary(harness.session.toString())?._meta);
		const beforeKnown = isolatedWorktrees();
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: worktree.toString() });

		assert.deepStrictEqual({ beforeKnown, afterKnown: isolatedWorktrees() }, { beforeKnown: [], afterKnown: [worktree.toString()] });
	});

	test('lists an isolated chat\'s worktree only while it is of its session\'s project, and as the chat moves to another session, there', async () => {
		const worktree = URI.file('/workspace/project.worktrees/chat');
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => { throw new Error('No worktree should be prepared'); },
			setChatWorkingDirectory: async () => { throw new Error('No workspace should change'); },
		};
		const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [worktree.toString()] });
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: worktree.toString() });
		await harness.database.setMetadata('agentHost.chatIsolationDirectory', worktree.toString());
		// The worktree is of /workspace/project, which is not the project of a session in another repository
		setProject(harness, URI.file('/workspace/other'));
		await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		await timeout(0);
		const listed = (session: string) => readSessionIsolatedChatWorktrees(harness.stateManager.getSessionSummary(session)?._meta);
		const ofAnotherRepository = listed(harness.session.toString());
		setProject(harness);
		// The session's summary tells of its new project once it flushes
		await timeout(120);
		const ofItsProject = listed(harness.session.toString());
		// Moved to another session of the project, which works in the worktree already
		const target = URI.from({ scheme: 'copilot', path: '/target' }).toString();
		harness.stateManager.createSession({ resource: target, provider: 'copilot', title: 'Target', status: SessionStatus.Idle, createdAt: new Date(1).toISOString(), modifiedAt: new Date(1).toISOString(), defaultChat: buildDefaultChatUri(target), project: { uri: URI.file('/workspace/project').toString(), displayName: 'project' }, workingDirectories: [URI.file('/workspace/project').toString(), worktree.toString()] });
		harness.stateManager.reassignChatOwner(peer.toString(), target);

		assert.deepStrictEqual({ ofAnotherRepository, ofItsProject, source: listed(harness.session.toString()), target: listed(target) }, {
			ofAnotherRepository: [], ofItsProject: [worktree.toString()], source: [], target: [worktree.toString()],
		});
	});

	for (const restoredState of ['isolated', 'quarantined', 'cancelled'] as const) {
		test(`restores or cancels ${restoredState} chat isolation without blocking another chat`, async () => {
			const worktree = URI.file('/workspace/project.worktrees/chat');
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async () => { throw new Error('No worktree should be prepared'); },
				setChatWorkingDirectory: async () => { throw new Error('No workspace should change'); },
			};
			const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => { throw new Error('No provider directory should change'); };
			assert.deepStrictEqual([harness.service.canIsolateChat(peer), harness.service.canIsolateChat(harness.chat)], [true, true]);
			setProject(harness);
			// The session still works in the worktree it created for the chat before a restart; the main chat keeps its own folder
			harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: worktree.toString() });
			harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionChatUpdated, chat: harness.chat.toString(), changes: { workingDirectories: [harness.scratch.toString()] } });
			if (restoredState === 'cancelled') {
				startTurn(harness.stateManager, peer);
				harness.service.requestChatIsolation(peer, 'turn-1', 'client-1');
				harness.service.cancel(peer.toString(), 'turn-1');
				completeTurn(harness.stateManager, peer);
				await harness.service.updateSessionWorkspace(peer.toString(), 'turn-1');
			} else {
				await harness.database.setMetadata(
					restoredState === 'isolated' ? 'agentHost.chatIsolationDirectory' : 'agentHost.chatIsolationQuarantined',
					restoredState === 'isolated' ? worktree.toString() : 'true',
				);
				await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
			}
			await timeout(0);
			assert.deepStrictEqual({
				peerAvailable: harness.service.canIsolateChat(peer),
				mainAvailable: harness.service.canIsolateChat(harness.chat),
				blocked: harness.service.isPending(peer.toString()),
				sessionBlocked: harness.service.isPending(peer.toString(), true),
				continuations: harness.continuations,
				isolatedWorktrees: readSessionIsolatedChatWorktrees(harness.stateManager.getSessionSummary(harness.session.toString())?._meta),
			}, {
				peerAvailable: restoredState === 'cancelled', mainAvailable: true,
				blocked: restoredState === 'quarantined', sessionBlocked: false, continuations: [],
				isolatedWorktrees: restoredState === 'isolated' ? [worktree.toString()] : [],
			});
		});
	}

	for (const failure of ['trust', 'destinationTrust', 'provider', 'uncertain', 'commit'] as const) {
		test(`chat isolation ${failure} failure does not block unrelated chats and preserves restart safety`, async () => {
			const worktree = URI.file('/workspace/project.worktrees/chat');
			const isolation = new TestWorktreeIsolation(worktree);
			let releases = 0;
			let providerCalls = 0;
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async () => ({ directory: worktree, release: async () => { releases++; } }),
				setChatWorkingDirectory: async () => { throw new Error('commit failed'); },
			};
			const database = new TestSessionDatabase();
			const harness = createHarness(isolation, async (_client, request) =>
				failure !== 'trust' && (failure !== 'destinationTrust' || request.workspace !== worktree.toString()), database, 'copilot', host);
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => {
				providerCalls++;
				if (failure === 'provider') {
					throw new Error('provider rejected before mutation');
				}
				if (failure === 'uncertain') {
					throw new AgentWorkingDirectoryChangedError(worktree, 'update could not be confirmed');
				}
			};
			startTurn(harness.stateManager, peer);
			harness.service.requestChatIsolation(peer, 'turn-1', 'client-1');
			completeTurn(harness.stateManager, peer);
			await harness.service.updateSessionWorkspace(peer.toString(), 'turn-1');
			const restored = createHarness(isolation, async () => true, database, 'copilot', host);
			await restored.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
			const unsafe = failure === 'uncertain' || failure === 'commit';
			assert.deepStrictEqual({
				releases, providerCalls,
				blocked: harness.service.isPending(peer.toString()),
				otherBlocked: harness.service.isPending(harness.chat.toString()),
				restoredBlocked: restored.service.isPending(peer.toString()),
				sessionQuarantine: await database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
				failedTurns: harness.failedContinuations.length,
			}, {
				releases: failure === 'provider' || failure === 'destinationTrust' ? 1 : 0,
				providerCalls: failure === 'trust' || failure === 'destinationTrust' ? 0 : 1,
				blocked: unsafe, otherBlocked: false, restoredBlocked: unsafe,
				sessionQuarantine: undefined, failedTurns: unsafe ? 1 : 0,
			});
		});
	}

	for (const target of ['single', 'main', 'peer'] as const) {
		test(`tool isolation of an idle ${target} chat persists the transition and continues the chat`, async () => {
			const worktree = URI.file('/worktree');
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async () => ({ directory: worktree, release: async () => assert.fail('must retain worktree') }),
				setChatWorkingDirectory: async (session, chat, directory) => {
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
					});
				},
			};
			const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', target === 'single' ? undefined : host);
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			if (target === 'single') {
				harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
			} else {
				harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
			}
			const chat = target === 'peer' ? peer : harness.chat;
			const other = target === 'main' ? peer : harness.chat;
			completePriorTurn(harness.stateManager, chat);
			if (target !== 'single') {
				startTurn(harness.stateManager, other, 'other-turn');
			}
			const calls: string[] = [];
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async resource => {
				calls.push(resource.toString());
				const running = harness.stateManager.getChatState(chat.toString())!;
				assert.deepStrictEqual({
					activeTurn: running.activeTurn?.id,
					inProgress: (running.status & SessionStatus.InProgress) !== 0,
					hiddenRequest: running.activeTurn && isMessageRequestHiddenFromTranscript(running.activeTurn.message),
					protectedTurn: harness.service.isConversionTurn(chat.toString(), 'continuation-1'),
				}, { activeTurn: 'continuation-1', inProgress: true, hiddenRequest: true, protectedTurn: true });
			};
			await changeWorkspaceViaTool(harness, chat, undefined);
			assert.deepStrictEqual({
				calls, turns: harness.stateManager.getChatState(chat.toString())!.turns.map(turn => turn.id),
				active: harness.stateManager.getActiveTurnId(chat.toString()),
				otherActive: target === 'single' ? undefined : harness.stateManager.getActiveTurnId(other.toString()),
				continue: harness.continuations.map(entry => entry.chat),
				persisted: await harness.database.getMetadata('agentHost.chatIsolationDirectory'),
				transition: (await harness.database.getTurnWorkspaceTransitions()).get('continuation-1'),
				transitions: readSessionHasWorkspaceTransitions(harness.stateManager.getSessionState(harness.session.toString())?._meta),
			}, {
				calls: [chat.toString()], turns: ['turn-0', 'turn-1'],
				active: 'continuation-1', otherActive: target === 'single' ? undefined : 'other-turn',
				continue: [chat.toString()], persisted: worktree.toString(),
				transition: serializeAgentWorkspaceTransition({
					content: 'Workspace changed to a new worktree of workspace-less',
					workspaceKind: AgentSystemNotificationWorkspaceKind.Worktree,
					workspaceName: 'workspace-less',
				}),
				transitions: target !== 'peer',
			});
		});
	}

	for (const source of ['folder', 'worktree'] as const) {
		test(`workspace tool changes a ${source} chat to an existing folder without multi-root support`, async () => {
			const worktrees = new TestWorktreeIsolation(URI.file('/old-worktree'));
			const harness = createHarness(worktrees);
			makeFolderSession(harness);
			harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
			if (source === 'worktree') {
				setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'worktree' });
			}
			completePriorTurn(harness.stateManager, harness.chat);
			const workspace = URI.file('/workspace/destination');
			const calls: string[][] = [];
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async (chat, _context, directory, options) => {
				assert.deepStrictEqual(options, { replaceSessionWorkspace: true });
				calls.push([chat.toString(), directory.toString()]);
				assert.deepStrictEqual({
					blocked: harness.service.isPending(chat.toString()),
				}, { blocked: true });
			};
			await changeWorkspaceViaTool(harness, harness.chat, workspace);
			const state = harness.stateManager.getSessionState(harness.session.toString())!;
			assert.deepStrictEqual({
				calls,
				transition: (await harness.database.getTurnWorkspaceTransitions()).get('continuation-1'),
				sessionDirectory: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories, chatDirectory: state.chats[0].workingDirectories,
				workspaceless: readSessionWorkspaceless(state._meta), project: harness.stateManager.getSessionSummary(harness.session.toString())?.project,
				isolation: state.config?.values[SessionConfigKey.Isolation],
				created: worktrees.createdWorktrees, removed: worktrees.removedWorktrees, retained: worktrees.retainedSessions,
				trust: harness.trustRequests, continued: harness.continuations.map(entry => entry.chat),
				blocked: harness.service.isPending(harness.chat.toString()),
				canIsolate: harness.service.canIsolateChat(harness.chat),
				persisted: await harness.database.getMetadata('agentHost.chatIsolationDirectory'),
			}, {
				calls: [[harness.chat.toString(), workspace.toString()]],
				transition: serializeAgentWorkspaceTransition({
					content: 'Workspace changed to destination',
					workspaceKind: AgentSystemNotificationWorkspaceKind.Folder,
					workspaceName: 'destination',
				}),
				sessionDirectory: [workspace.toString()], chatDirectory: [workspace.toString()],
				workspaceless: false, project: { uri: workspace.toString(), displayName: 'destination' }, isolation: 'folder',
				created: [], removed: [], retained: [harness.session.toString()],
				trust: [{ clientId: 'client', workspace: workspace.toString() }], continued: [harness.chat.toString()], blocked: false, canIsolate: true, persisted: '',
			});
			await harness.service.restoreChatIsolation(harness.session.toString(), harness.chat.toString(), creationTimeChatStorageResource(harness.session.toString(), harness.chat.toString(), buildDefaultChatUri(harness.session.toString())));
			assert.strictEqual(harness.service.canIsolateChat(harness.chat), true);
		});
	}

	test('workspace tool marks the transition to an existing worktree as a worktree', async () => {
		const worktree = URI.file('/repo.worktrees/agent-created');
		const worktrees = new TestWorktreeIsolation(worktree);
		const harness = createHarness(worktrees);
		makeFolderSession(harness);
		harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
		completePriorTurn(harness.stateManager, harness.chat);
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => { };
		await changeWorkspaceViaTool(harness, harness.chat, worktree);
		assert.deepStrictEqual({
			transition: (await harness.database.getTurnWorkspaceTransitions()).get('continuation-1'),
			created: worktrees.createdWorktrees,
		}, {
			transition: serializeAgentWorkspaceTransition({
				content: 'Workspace changed to agent-created',
				workspaceKind: AgentSystemNotificationWorkspaceKind.Worktree,
				workspaceName: 'agent-created',
			}),
			created: [],
		});
	});

	test('synchronizes removed branch configuration with clients during a folder switch', async () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
		makeFolderSession(harness);
		setSessionConfig(harness, {
			[SessionConfigKey.Isolation]: 'worktree',
			[SessionConfigKey.Branch]: 'release-A',
			[SessionConfigKey.AutoApprove]: 'assisted',
			[SessionConfigKey.WorktreeIncludeFiles]: ['.env'],
		});
		let client: SessionState = structuredClone(harness.stateManager.getSessionState(harness.session.toString())!);
		disposables.add(harness.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel === harness.session.toString() && envelope.action.type === ActionType.SessionConfigChanged) {
				client = sessionReducer(client, envelope.action);
			}
		}));
		await changeWorkspaceViaTool(harness, harness.chat, URI.file('/workspace/destination'));
		const expected = {
			[SessionConfigKey.Isolation]: 'folder',
			[SessionConfigKey.AutoApprove]: 'assisted',
			[SessionConfigKey.WorktreeIncludeFiles]: ['.env'],
		};
		assert.deepStrictEqual({
			host: harness.stateManager.getSessionState(harness.session.toString())?.config?.values,
			client: client.config?.values,
			persisted: JSON.parse((await harness.database.getMetadata('configValues'))!),
		}, { host: expected, client: expected, persisted: expected });
	});

	for (const target of ['main', 'peer'] as const) {
		test(`workspace tool changes only the ${target} chat's workspace while its sibling is running`, async () => {
			const workspace = URI.file('/workspace/destination');
			const prepared: string[] = [];
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async (_session, directory, options) => {
					prepared.push(options.isolation);
					return { directory, release: async () => assert.fail('Selected folder must not be deleted') };
				},
				setChatWorkingDirectory: async (session, chat, directory, replace) => {
					assert.strictEqual(replace, false);
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
					});
				},
			};
			const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, new TestSessionDatabase(), 'copilot', host);
			makeFolderSession(harness);
			harness.agent.setWorkingDirectory = async () => assert.fail('Must not reanchor shared configuration');
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async (_chat, _context, _directory, options) => assert.strictEqual(options, undefined);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
			const chat = target === 'main' ? harness.chat : peer;
			const sibling = target === 'main' ? peer : harness.chat;
			startTurn(harness.stateManager, sibling, 'sibling-turn');
			await changeWorkspaceViaTool(harness, chat, workspace);
			assert.deepStrictEqual({
				prepared, session: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
				target: harness.stateManager.getSessionState(harness.session.toString())?.chats.find(candidate => candidate.resource === chat.toString())?.workingDirectories,
				sibling: harness.stateManager.getActiveTurnId(sibling.toString()), continued: harness.continuations.map(entry => entry.chat),
			}, { prepared: ['folder'], session: [harness.scratch.toString()], target: [workspace.toString()], sibling: 'sibling-turn', continued: [chat.toString()] });
		});
	}

	test('workspace tool moves an inheriting peer after attaching the requested folder to the session', async () => {
		const workspace = URI.file('/workspace/destination');
		const events: string[] = [];
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async (session, directory) => {
				const workingDirectories = harness.stateManager.getSessionSummary(session.toString())!.workingDirectories!;
				for (const chat of harness.stateManager.getSessionState(session.toString())!.chats) {
					if (chat.workingDirectories === undefined) {
						for (const workingDirectory of workingDirectories) {
							harness.stateManager.dispatchServerAction(chat.resource, {
								type: ActionType.ChatWorkingDirectorySet,
								directory: workingDirectory,
							});
						}
						harness.stateManager.dispatchServerAction(session.toString(), {
							type: ActionType.SessionChatUpdated,
							chat: chat.resource,
							changes: { workingDirectories: [...workingDirectories] },
						});
					}
				}
				harness.stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionWorkingDirectorySet,
					directory: directory.toString(),
				});
				events.push(`attach:${directory.toString()}`);
				return { directory, release: async () => assert.fail('Selected folder must remain attached') };
			},
			setChatWorkingDirectory: async (session, chat, directory) => {
				events.push(`assign:${chat.toString()}`);
				const summary = harness.stateManager.getSessionState(session.toString())!.chats.find(candidate => candidate.resource === chat.toString())!;
				for (const workingDirectory of summary.workingDirectories ?? []) {
					harness.stateManager.dispatchServerAction(chat.toString(), {
						type: ActionType.ChatWorkingDirectoryRemoved,
						directory: workingDirectory,
					});
				}
				harness.stateManager.dispatchServerAction(chat.toString(), {
					type: ActionType.ChatWorkingDirectorySet,
					directory: directory.toString(),
				});
				harness.stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionChatUpdated,
					chat: chat.toString(),
					changes: { workingDirectories: [directory.toString()] },
				});
			},
		};
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, new TestSessionDatabase(), 'copilot', host);
		const sessionDirectoryChanges: string[][] = [];
		disposables.add(harness.stateManager.onDidChangeSessionWorkingDirectories(({ session }) => {
			if (session === harness.session.toString()) {
				sessionDirectoryChanges.push([...(harness.stateManager.getSessionSummary(session)?.workingDirectories ?? [])]);
			}
		}));
		makeFolderSession(harness);
		const additional = URI.file('/workspace/additional');
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionWorkingDirectorySet,
			directory: additional.toString(),
		});
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		const provider: IAgent = harness.agent;
		let sessionAtProvider: readonly string[] | undefined;
		provider.setChatWorkingDirectory = async chat => {
			events.push(`provider:${chat.toString()}`);
			sessionAtProvider = harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories;
		};

		await changeWorkspaceViaTool(harness, peer, workspace);

		const state = harness.stateManager.getSessionState(harness.session.toString())!;
		assert.deepStrictEqual({
			events,
			sessionDirectoryChanges,
			sessionAtProvider,
			peer: state.chats.find(chat => chat.resource === peer.toString())?.workingDirectories,
			continued: harness.continuations.map(entry => entry.chat),
		}, {
			events: [`attach:${workspace.toString()}`, `provider:${peer.toString()}`, `assign:${peer.toString()}`],
			sessionDirectoryChanges: [
				[harness.scratch.toString(), additional.toString()],
				[harness.scratch.toString(), additional.toString(), workspace.toString()],
			],
			sessionAtProvider: [harness.scratch.toString(), additional.toString(), workspace.toString()],
			peer: [workspace.toString()],
			continued: [peer.toString()],
		});
	});

	for (const siblingRestore of ['restores', 'fails'] as const) {
		test(`workspace tool ${siblingRestore === 'restores' ? 'restores lazily registered siblings before the provider moves' : 'fails cleanly without quarantine when a sibling cannot be restored'}`, async () => {
			const workspace = URI.file('/workspace/selected');
			const events: string[] = [];
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async (_session, directory) => ({ directory, release: async () => { } }),
				setChatWorkingDirectory: async (session, chat, directory) => {
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
					});
				},
			};
			const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, new TestSessionDatabase(), 'copilot', host);
			makeFolderSession(harness);
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async chat => { events.push(`move:${chat.toString()}`); };
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			harness.stateManager.registerRestoredChatSummary(harness.session.toString(), peer.toString(), {
				storageResource: creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())),
				resolver: async () => {
					events.push(`restore:${peer.toString()}`);
					if (siblingRestore === 'fails') {
						throw new Error('peer backing is unavailable');
					}
					return { turns: [] };
				},
			});
			const subagentChat = URI.parse(buildChatUri(harness.session, 'subagent'));
			harness.stateManager.registerRestoredChatSummary(harness.session.toString(), subagentChat.toString(), {
				storageResource: creationTimeChatStorageResource(harness.session.toString(), subagentChat.toString(), buildDefaultChatUri(harness.session.toString())),
				origin: { kind: ChatOriginKind.Tool, chat: harness.chat.toString(), toolCallId: 'tool' },
				resolver: async () => {
					events.push(`restore:${subagentChat.toString()}`);
					throw new Error('subagent transcript is unavailable');
				},
			});
			await changeWorkspaceViaTool(harness, harness.chat, workspace);
			assert.deepStrictEqual({
				events,
				directories: harness.stateManager.getSessionState(harness.session.toString())?.chats.find(candidate => candidate.resource === harness.chat.toString())?.workingDirectories,
				blocked: harness.service.isPending(harness.chat.toString()),
				failureReported: /peer backing is unavailable/.test(harness.continuations[0]?.message.text ?? ''),
				failedTurns: harness.failedContinuations.length,
			}, siblingRestore === 'restores'
				? { events: [`restore:${peer.toString()}`, `move:${harness.chat.toString()}`], directories: [workspace.toString()], blocked: false, failureReported: false, failedTurns: 0 }
				: { events: [`restore:${peer.toString()}`], directories: undefined, blocked: false, failureReported: true, failedTurns: 0 });
		});
	}

	for (const failure of ['trust', 'provider', 'uncertain'] as const) {
		test(`workspace tool preserves the source on ${failure} failure and quarantines only uncertain changes after a restart`, async () => {
			const worktrees = new TestWorktreeIsolation(URI.file('/old-worktree'));
			const harness = createHarness(worktrees, async () => failure !== 'trust');
			makeFolderSession(harness);
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => {
				throw failure === 'uncertain' ? new AgentWorkingDirectoryChangedError(URI.file('/destination'), 'uncertain') : new Error('provider rejected');
			};
			await changeWorkspaceViaTool(harness, harness.chat, URI.file('/destination'));
			await harness.service.restoreChatIsolation(harness.session.toString(), harness.chat.toString(), creationTimeChatStorageResource(harness.session.toString(), harness.chat.toString(), buildDefaultChatUri(harness.session.toString())));
			assert.deepStrictEqual({
				directories: harness.stateManager.getSessionState(harness.session.toString())?.workingDirectories,
				blocked: harness.service.isPending(harness.chat.toString()), retained: worktrees.retainedSessions,
				removed: worktrees.removedWorktrees, continued: harness.continuations.map(entry => entry.chat),
				failed: harness.failedContinuations.map(entry => entry.chat),
			}, {
				directories: [harness.scratch.toString()], blocked: failure === 'uncertain', retained: [], removed: [],
				continued: failure === 'uncertain' ? [] : [harness.chat.toString()],
				failed: failure === 'uncertain' ? [harness.chat.toString()] : [],
			});
		});
	}

	test('a spawned subagent chat does not make a single-chat workspace change preserve the old folder', async () => {
		const harness = createHarness();
		makeFolderSession(harness);
		harness.stateManager.addChat(harness.session.toString(), buildChatUri(harness.session, 'subagent'), creationTimeChatStorageResource(harness.session.toString(), buildChatUri(harness.session, 'subagent'), buildDefaultChatUri(harness.session.toString())), {
			origin: { kind: ChatOriginKind.Tool, chat: harness.chat.toString(), toolCallId: 'tool' },
			interactivity: ChatInteractivity.ReadOnly,
		});
		const destination = URI.file('/workspace/destination');
		const provider: IAgent = harness.agent;
		const replaceFlags: (boolean | undefined)[] = [];
		provider.setChatWorkingDirectory = async (_chat, _context, _directory, options) => { replaceFlags.push(options?.replaceSessionWorkspace); };
		await changeWorkspaceViaTool(harness, harness.chat, destination);
		assert.deepStrictEqual({
			replaceFlags,
			sessionRoots: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
		}, { replaceFlags: [true], sessionRoots: [destination.toString()] });
	});

	for (const restriction of ['readOnly', 'worker', 'archived', 'chatArchived', 'quarantined'] as const) {
		test(`rejects requesting isolation of ${restriction} chat`, async () => {
			const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
			const harness = createHarness(isolation);
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), {
				workingDirectories: [harness.scratch.toString()],
				interactivity: restriction === 'readOnly' ? ChatInteractivity.ReadOnly : undefined,
				origin: restriction === 'worker' ? { kind: ChatOriginKind.Tool, chat: harness.chat.toString(), toolCallId: 'tool' } : undefined,
			});
			if (restriction === 'archived') {
				harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });
			} else if (restriction === 'chatArchived') {
				harness.stateManager.dispatchServerAction(peer.toString(), { type: ActionType.ChatIsArchivedChanged, isArchived: true });
			} else if (restriction === 'quarantined') {
				await harness.database.setMetadata('agentHost.chatIsolationQuarantined', 'true');
				await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
			}
			startTurn(harness.stateManager, peer);
			assert.throws(() => harness.service.requestChatIsolation(peer, 'turn-1', 'client'), /cannot be changed to a new worktree/);
			assert.deepStrictEqual({ created: isolation.createdWorktrees, begin: harness.deferredContinuations, continue: harness.continuations }, {
				created: [], begin: [], continue: [],
			});
		});
	}

	for (const quarantined of [false, true]) {
		test(`restoring chat isolation blocks the chat only for a durable failure (quarantined: ${quarantined})`, async () => {
			const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
			makeFolderSession(harness);
			if (quarantined) {
				await harness.database.setMetadata('agentHost.chatIsolationQuarantined', 'true');
			}
			await harness.service.restoreChatIsolation(harness.session.toString(), harness.chat.toString(), creationTimeChatStorageResource(harness.session.toString(), harness.chat.toString(), buildDefaultChatUri(harness.session.toString())));
			assert.strictEqual(harness.service.isPending(harness.chat.toString()), quarantined);
		});
	}

	test('clears restored isolation and quarantine when a peer is removed and recreated', async () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
		makeFolderSession(harness);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		await harness.database.setMetadata('agentHost.chatIsolationDirectory', URI.file('/worktree').toString());
		await harness.database.setMetadata('agentHost.chatIsolationQuarantined', 'true');
		await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		harness.stateManager.removeChat(harness.session.toString(), peer.toString());
		const pendingAfterRemoval = harness.service.isPending(peer.toString());
		await harness.database.deleteMetadata(['agentHost.chatIsolationDirectory', 'agentHost.chatIsolationQuarantined']);
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		const isolatableBeforeRestore = harness.service.canIsolateChat(peer);
		await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		assert.deepStrictEqual({
			pendingAfterRemoval,
			isolatableBeforeRestore,
			pending: harness.service.isPending(peer.toString()),
			isolatable: harness.service.canIsolateChat(peer),
		}, { pendingAfterRemoval: false, isolatableBeforeRestore: true, pending: false, isolatable: true });
	});

	test('ignores a stale isolation restore after peer deletion and recreation', async () => {
		const readStarted = new DeferredPromise<void>();
		const releaseRead = new DeferredPromise<void>();
		let gate = true;
		const database = new class extends TestSessionDatabase {
			override async getMetadata(key: string): Promise<string | undefined> {
				if (gate && key === 'agentHost.chatIsolationDirectory') {
					gate = false;
					readStarted.complete();
					await releaseRead.p;
					return URI.file('/old-worktree').toString();
				}
				return super.getMetadata(key);
			}
		};
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')), async () => true, database);
		makeFolderSession(harness);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		const restore = harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		await readStarted.p;
		harness.stateManager.removeChat(harness.session.toString(), peer.toString());
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		releaseRead.complete();
		await restore;
		assert.deepStrictEqual({
			pending: harness.service.isPending(peer.toString()),
			isolatable: harness.service.canIsolateChat(peer),
		}, { pending: false, isolatable: true });
	});

	test('does not quarantine a recreated peer when its deleted workspace conversion finishes', async () => {
		const providerStarted = new DeferredPromise<void>();
		const releaseProvider = new DeferredPromise<void>();
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => ({ directory: URI.file('/worktree'), release: async () => { } }),
			setChatWorkingDirectory: async () => assert.fail('Must not update a deleted chat'),
		};
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => {
			providerStarted.complete();
			await releaseProvider.p;
		};
		const conversion = changeWorkspaceViaTool(harness, peer, undefined);
		await providerStarted.p;
		harness.stateManager.removeChat(harness.session.toString(), peer.toString());
		await harness.database.deleteMetadata(['agentHost.chatIsolationQuarantined']);
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
		await harness.service.restoreChatIsolation(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())));
		harness.stateManager.dispatchServerAction(peer.toString(), { type: ActionType.ChatActivityChanged, activity: 'Replacement chat activity' });
		releaseProvider.complete();
		await conversion;
		assert.deepStrictEqual({
			pending: harness.service.isPending(peer.toString()),
			isolatable: harness.service.canIsolateChat(peer),
			activity: harness.stateManager.getChatState(peer.toString())?.activity,
			quarantine: await harness.database.getMetadata('agentHost.chatIsolationQuarantined'),
		}, { pending: false, isolatable: true, activity: 'Replacement chat activity', quarantine: undefined });
	});

	test('isolates a single-chat session without multi-root, preserving its project and history', async () => {
		const worktree = URI.file('/workspace/project.worktrees/feature');
		const isolation = new TestWorktreeIsolation(worktree);
		const harness = createHarness(isolation);
		makeFolderSession(harness);
		completePriorTurn(harness.stateManager, harness.chat);
		harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
		startTurn(harness.stateManager, harness.chat);
		const providerCalls: string[] = [];
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async (_chat, _context, directory) => { providerCalls.push(directory.toString()); };
		assert.strictEqual(harness.service.canIsolateChat(harness.chat), true);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		assert.strictEqual(harness.service.isPending(harness.chat.toString(), true), true);
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		const state = harness.stateManager.getSessionState(harness.session.toString())!;
		assert.deepStrictEqual({
			directories: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
			chatDirectories: state.workingDirectories,
			project: harness.stateManager.getSessionSummary(harness.session.toString())?.project?.uri,
			trustRequests: harness.trustRequests,
			isolation: state.config?.values[SessionConfigKey.Isolation],
			approval: state.config?.values[SessionConfigKey.AutoApprove],
			persistedConfig: JSON.parse((await harness.database.getMetadata('configValues'))!),
			mainTurnIds: harness.stateManager.getChatState(harness.chat.toString())!.turns.map(turn => turn.id),
			continuations: harness.continuations.map(entry => entry.chat),
			transition: harness.stateManager.getChatState(harness.chat.toString())?.activeTurn?.responseParts
				.filter(part => part.kind === ResponsePartKind.SystemNotification).map(part => part.content),
			providerCalls,
			gitRefreshes: harness.gitRefreshes,
			worktreeConfig: isolation.requests[0]?.config,
			pending: harness.service.isPending(harness.chat.toString()),
		}, {
			directories: [worktree.toString()],
			chatDirectories: [worktree.toString()],
			project: isolation.repository.toString(),
			trustRequests: [
				{ clientId: 'client-1', workspace: harness.scratch.toString() },
				{ clientId: 'client-1', workspace: isolation.repository.toString() },
				{ clientId: 'client-1', workspace: worktree.toString(), trustedParent: isolation.repository.toString() },
			],
			isolation: 'worktree',
			approval: 'default',
			persistedConfig: {
				isolation: 'worktree', autoApprove: 'default', worktreeIncludeFiles: ['.env'], branch: 'main',
			},
			mainTurnIds: ['turn-0', 'turn-1'],
			continuations: [harness.chat.toString()],
			transition: ['Workspace changed to a new worktree of workspace-less'],
			providerCalls: [worktree.toString()],
			gitRefreshes: [],
			worktreeConfig: {
				isolation: 'worktree', autoApprove: 'default', worktreeIncludeFiles: ['.env'], branch: 'main',
			},
			pending: false,
		});
	});

	for (const target of ['single', 'main', 'peer'] as const) {
		test(`registers isolation for the ${target} chat before readiness but rejects premature execution`, async () => {
			const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
			const { stateManager, service, session, agent } = harness;
			const peer = URI.parse(buildChatUri(session, 'peer'));
			if (target === 'single') {
				agent.getDescriptor = () => ({ provider: agent.id, displayName: 'Agent', description: '' });
			} else {
				stateManager.addChat(session.toString(), peer.toString(), creationTimeChatStorageResource(session.toString(), peer.toString(), buildDefaultChatUri(session.toString())), { title: 'Peer' });
			}
			stateManager.setSessionMeta(session.toString(), withSessionWorkspaceless(undefined, false));
			const provider: IAgent = agent;
			provider.setChatWorkingDirectory = async () => { };
			setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'folder' });
			const host = new AgentServerToolHost(stateManager, [createIsolationTools(service)]);
			const chat = target === 'peer' ? peer : harness.chat;
			const toolsAtInitialization = host.getDefinitionsForSession(session.toString()).map(tool => tool.name);
			host.advertise(chat.toString());
			startTurn(stateManager, chat);
			await assert.rejects(Promise.resolve(host.executeTool(chat.toString(), SessionServerToolName.IsolateSession, isolateArgs)), /no folder to move into a worktree/);
			const before = {
				canIsolate: service.canIsolateChat(chat),
				pending: service.isPending(chat.toString()),
			};
			stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionReady });
			await host.executeTool(chat.toString(), SessionServerToolName.IsolateSession, isolateArgs);
			assert.deepStrictEqual({
				toolsAtInitialization, before,
				pendingAfterReady: service.isPending(chat.toString()),
			}, {
				toolsAtInitialization: [SessionServerToolName.IsolateSession],
				before: { canIsolate: false, pending: false },
				pendingAfterReady: true,
			});
		});
	}

	for (const target of ['main', 'peer'] as const) {
		test(`refreshes isolation tools when a restored multi-chat session becomes ready for its ${target} chat`, async () => {
			const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
			const { stateManager, session, service } = harness;
			const peer = URI.parse(buildChatUri(session, 'peer'));
			stateManager.addChat(session.toString(), peer.toString(), creationTimeChatStorageResource(session.toString(), peer.toString(), buildDefaultChatUri(session.toString())), { title: 'Peer' });
			stateManager.setSessionMeta(session.toString(), withSessionWorkspaceless(undefined, false));
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => { };
			setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'folder' });
			const host = new AgentServerToolHost(stateManager, [createIsolationTools(service)]);
			harness.serverToolHost.advertise = resource => host.advertise(resource);
			stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionServerToolsChanged, tools: [] });
			const before = stateManager.getSessionState(session.toString())?.serverTools?.map(tool => tool.name);
			stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionReady });
			const after = stateManager.getSessionState(session.toString())?.serverTools?.map(tool => tool.name);
			const chat = target === 'main' ? harness.chat : peer;
			startTurn(stateManager, chat);
			await host.executeTool(chat.toString(), SessionServerToolName.IsolateSession, isolateArgs);
			assert.deepStrictEqual({
				before, after, requested: service.isPending(chat.toString()),
				otherPending: service.isPending((target === 'main' ? peer : harness.chat).toString()),
			}, { before: [], after: [SessionServerToolName.IsolateSession], requested: true, otherPending: false });
		});
	}

	test('peer tool advertisement updates the owning session before isolation execution', async () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
		makeFolderSession(harness);
		const { stateManager, service, session } = harness;
		const peer = URI.parse(buildChatUri(session, 'peer'));
		stateManager.addChat(session.toString(), peer.toString(), creationTimeChatStorageResource(session.toString(), peer.toString(), buildDefaultChatUri(session.toString())), { title: 'Peer' });
		stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionServerToolsChanged, tools: [] });
		const host = new AgentServerToolHost(stateManager, [createIsolationTools(service)]);
		const advertisedChannels: string[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.SessionServerToolsChanged) {
				advertisedChannels.push(envelope.channel);
			}
		}));
		host.advertise(peer.toString());
		startTurn(stateManager, peer);
		await host.executeTool(peer.toString(), SessionServerToolName.IsolateSession, isolateArgs);
		assert.deepStrictEqual({
			advertisedChannels,
			tools: stateManager.getSessionState(session.toString())?.serverTools?.map(tool => tool.name),
			pending: service.isPending(peer.toString()),
		}, { advertisedChannels: [session.toString()], tools: [SessionServerToolName.IsolateSession], pending: true });
	});

	test('Codex isolation tool is available without multi-root and continues the same single chat', async () => {
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation, async () => true, new TestSessionDatabase(), 'codex');
		makeFolderSession(harness);
		const host = new AgentServerToolHost(harness.stateManager, [createIsolationTools(harness.service)]);
		const session = harness.session.toString();
		const main = harness.chat.toString();
		harness.agent.getDescriptor = () => ({ provider: 'codex', displayName: 'Codex', description: '' });
		host.advertise(session);
		assert.deepStrictEqual({
			mainTools: host.getDefinitionsForSession(session).map(tool => tool.name),
		}, { mainTools: [SessionServerToolName.IsolateSession] });
		const calls: string[] = [];
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async resource => { calls.push(resource.toString()); };
		startTurn(harness.stateManager, harness.chat);
		await host.executeTool(main, SessionServerToolName.IsolateSession, isolateArgs);
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			calls,
			directories: harness.stateManager.getSessionState(session)?.workingDirectories,
			continuations: harness.continuations.map(entry => entry.chat),
			toolsAfter: host.getDefinitionsForSession(session).map(tool => tool.name),
		}, { calls: [main], directories: ['file:///worktree'], continuations: [main], toolsAfter: [SessionServerToolName.IsolateSession] });
		await assert.rejects(Promise.resolve(host.executeTool(main, SessionServerToolName.IsolateSession, isolateArgs)), /no folder to move into a worktree/);
	});

	test('tool-driven conversion blocks its chat and protects its continuation turn only while converting', async () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/feature')));
		makeFolderSession(harness);
		const entered = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => {
			entered.complete();
			await release.p;
		};
		const chat = harness.chat.toString();
		const snapshot = () => ({
			pending: harness.service.isPending(chat),
			protectedTurn: harness.service.isConversionTurn(chat, 'continuation-1'),
		});
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		const requested = snapshot();
		completeTurn(harness.stateManager, harness.chat);
		const converting = updateSessionWorkspace(harness);
		await entered.p;
		const during = snapshot();
		release.complete();
		await converting;
		assert.deepStrictEqual({ requested, during, after: snapshot() }, {
			requested: { pending: true, protectedTurn: false },
			during: { pending: true, protectedTurn: true },
			after: { pending: false, protectedTurn: false },
		});
	});

	test('publishes the generated worktree branch before exposing its working directory', async () => {
		const worktree = URI.file('/workspace/project.worktrees/feature');
		const harness = createHarness(new TestWorktreeIsolation(worktree));
		makeFolderSession(harness);
		harness.stateManager.setSessionMeta(harness.session.toString(), withSessionGitState(
			harness.stateManager.getSessionState(harness.session.toString())?._meta,
			{ branchName: 'main', baseBranchName: 'main' },
		));
		const observed: { directory: string | undefined; branch: string | undefined }[] = [];
		disposables.add(harness.stateManager.onDidChangeSessionWorkingDirectories(({ session }) => {
			if (session !== harness.session.toString()) {
				return;
			}
			const state = harness.stateManager.getSessionState(session);
			observed.push({ directory: state?.workingDirectories?.[0], branch: readSessionGitState(state?._meta)?.branchName });
		}));
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			observed,
			baseBranch: harness.stateManager.getSessionState(harness.session.toString())?.config?.values[SessionConfigKey.Branch],
		}, {
			observed: [{ directory: worktree.toString(), branch: 'feature' }],
			baseBranch: 'main',
		});
	});

	test('only a catalogued chat with its active client turn may request isolation', () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		assert.throws(() => harness.service.requestChatIsolation(peer, 'peer-turn', 'client-1'), /active turn/);
		assert.throws(() => harness.service.requestChatIsolation(harness.chat, 'wrong-turn', 'client-1'), /active turn/);
		assert.throws(() => harness.service.requestChatIsolation(harness.chat, 'turn-1', ''), /connected client/);
	});

	test('a peer turn finishing before the requesting turn does not start isolation', async () => {
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation);
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		await harness.service.updateSessionWorkspace(buildChatUri(harness.session, 'peer'), 'peer-turn');
		assert.strictEqual(isolation.createdWorktrees.length, 0);
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual(isolation.createdWorktrees.map(uri => uri.toString()), ['file:///worktree']);
	});

	test('does not create a worktree if the folder session is archived while awaiting trust', async () => {
		const trust = new DeferredPromise<boolean>();
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation, () => trust.p);
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		const conversion = updateSessionWorkspace(harness);
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		trust.complete(true);
		await conversion;
		assert.deepStrictEqual(isolation.createdWorktrees, []);
		assert.match(harness.continuations[0].message.text, /chat changed/);
	});

	for (const target of ['single', 'main', 'peer'] as const) {
		for (const isolation of [false, true]) {
			test(`workspace tool changes existing ${target} chat to ${isolation ? 'new worktree' : 'folder'} after its turn`, async () => {
				const destination = URI.file('/workspace/destination');
				const worktree = URI.file('/workspace/destination.worktrees/task');
				const expectedDirectory = isolation ? worktree : destination;
				const host: IChatIsolationHost = {
					runWithChatCatalogLock: (_session, operation) => operation(),
					prepareChatWorkingDirectory: async (_session, directory, options) => {
						assert.deepStrictEqual([directory.toString(), options.isolation], [destination.toString(), isolation ? 'worktree' : 'folder']);
						return { directory: expectedDirectory, release: async () => assert.fail('Must retain successful destination') };
					},
					setChatWorkingDirectory: async (session, chat, directory) => {
						harness.stateManager.dispatchServerAction(session.toString(), {
							type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
						});
					},
				};
				const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', target === 'single' ? undefined : host);
				makeFolderSession(harness);
				const peer = URI.parse(buildChatUri(harness.session, 'peer'));
				if (target === 'single') {
					harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
				} else {
					harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
				}
				const chat = target === 'peer' ? peer : harness.chat;
				const sibling = target === 'main' ? peer : harness.chat;
				if (target !== 'single') {
					startTurn(harness.stateManager, sibling, 'sibling-turn');
				}
				const calls: { chat: string; directory: string; replaceSessionWorkspace: boolean | undefined }[] = [];
				let customizationRefreshes = 0;
				const provider: IAgent = harness.agent;
				provider.setChatWorkingDirectory = async (resource, _context, directory, options) => {
					calls.push({ chat: resource.toString(), directory: directory.toString(), replaceSessionWorkspace: options?.replaceSessionWorkspace });
				};
				provider.getChatCustomizations = async () => {
					customizationRefreshes++;
					return [];
				};
				startTurn(harness.stateManager, chat);
				harness.service.requestSessionWorkspaceUpdate(chat, 'turn-1', destination, isolation, 'client-1');
				assert.deepStrictEqual({ calls, pending: harness.service.isPending(chat.toString()) }, { calls: [], pending: true });
				completeTurn(harness.stateManager, chat);
				await harness.service.updateSessionWorkspace(chat.toString(), 'turn-1');
				const state = harness.stateManager.getSessionState(harness.session.toString())!;
				assert.deepStrictEqual({
					calls,
					customizationRefreshes,
					directory: state.chats.find(candidate => candidate.resource === chat.toString())?.workingDirectories,
					sessionDirectory: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
					siblingDirectory: target === 'single' ? undefined : state.chats.find(candidate => candidate.resource === sibling.toString())?.workingDirectories ?? harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
					siblingTurn: target === 'single' ? undefined : harness.stateManager.getActiveTurnId(sibling.toString()),
					continuations: harness.continuations.map(entry => entry.chat),
					transition: (await harness.database.getTurnWorkspaceTransitions()).get('continuation-1'),
					pending: harness.service.isPending(chat.toString()),
				}, {
					calls: [{ chat: chat.toString(), directory: expectedDirectory.toString(), replaceSessionWorkspace: target === 'single' ? true : undefined }],
					customizationRefreshes: target === 'single' ? 1 : 0,
					directory: [expectedDirectory.toString()],
					sessionDirectory: [target === 'single' ? expectedDirectory.toString() : harness.scratch.toString()],
					siblingDirectory: target === 'single' ? undefined : [harness.scratch.toString()],
					siblingTurn: target === 'single' ? undefined : 'sibling-turn',
					continuations: [chat.toString()],
					transition: serializeAgentWorkspaceTransition({
						content: isolation ? 'Workspace changed to a new worktree of destination' : 'Workspace changed to destination',
						workspaceKind: isolation ? AgentSystemNotificationWorkspaceKind.Worktree : AgentSystemNotificationWorkspaceKind.Folder,
						workspaceName: 'destination',
					}),
					pending: false,
				});
				assert.match(harness.continuations[0].message.text, isolation ? /Only this chat now uses the worktree/ : /Only this chat now uses the workspace/);
			});
		}
	}

	for (const target of ['single', 'peer'] as const) {
		test(`a workspace change for a pull request checks it out in the ${target} chat's new worktree and links it once the chat moved`, async () => {
			const destination = URI.file('/workspace/destination');
			const worktree = URI.file('/workspace/destination.worktrees/pr-42');
			const pullRequestUrl = 'https://github.com/microsoft/vscode/pull/42';
			const isolation = new TestWorktreeIsolation(worktree);
			const prepared: (string | undefined)[] = [];
			const links: string[] = [];
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async (_session, _directory, options) => {
					prepared.push(options.isolation === 'worktree' ? options.pullRequestUrl : undefined);
					return { directory: worktree, release: async () => assert.fail('Must retain successful destination') };
				},
				setChatWorkingDirectory: async (session, chat, directory, replaceSessionWorkspace) => {
					if (replaceSessionWorkspace) {
						harness.stateManager.dispatchServerAction(session.toString(), {
							type: ActionType.SessionWorkingDirectoryReplaced,
							directory: harness.stateManager.getSessionSummary(session.toString())!.workingDirectories![0],
							replacement: directory.toString(),
						});
						harness.stateManager.dispatchServerAction(chat.toString(), { type: ActionType.ChatWorkingDirectorySet, directory: directory.toString() });
					}
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
					});
				},
				linkChatPullRequest: async (session, chat, url) => { links.push(`${url} to ${chat.toString()} of ${session.toString()}`); },
			};
			const harness = createHarness(isolation, async () => true, new TestSessionDatabase(), 'copilot', host);
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			if (target === 'single') {
				harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
			} else {
				harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [harness.scratch.toString()] });
			}
			const chat = target === 'peer' ? peer : harness.chat;
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => { };
			provider.getChatCustomizations = async () => [];
			startTurn(harness.stateManager, chat);
			harness.service.requestSessionWorkspaceUpdate(chat, 'turn-1', destination, true, 'client-1', undefined, { pullRequestUrl });
			completeTurn(harness.stateManager, chat);
			await harness.service.updateSessionWorkspace(chat.toString(), 'turn-1');
			assert.deepStrictEqual({
				worktreeConfigPullRequest: isolation.requests.map(request => request.config?.[SessionConfigKey.PullRequestUrl]),
				prepared,
				links,
				directory: harness.stateManager.getSessionState(harness.session.toString())?.chats.find(candidate => candidate.resource === chat.toString())?.workingDirectories,
				persistedPullRequest: harness.stateManager.getSessionState(harness.session.toString())?.config?.values[SessionConfigKey.PullRequestUrl],
			}, {
				worktreeConfigPullRequest: target === 'single' ? [pullRequestUrl] : [],
				prepared: target === 'single' ? [] : [pullRequestUrl],
				links: [`${pullRequestUrl} to ${chat.toString()} of ${harness.session.toString()}`],
				directory: [worktree.toString()],
				persistedPullRequest: undefined,
			});
			assert.match(harness.continuations[0].message.text, /Only this chat now uses the worktree at .*\. It has pull request https:\/\/github\.com\/microsoft\/vscode\/pull\/42 checked out\./);
		});
	}

	test('prepares the folder only once the user trusts it, and restores the preparation when the chat then does not move into it', async () => {
		const destination = URI.file('/workspace/destination');
		const pullRequestUrl = 'https://github.com/microsoft/vscode/pull/42';
		const events: Record<string, string[]> = {};
		for (const [outcome, trusted] of [['cancelled', true], ['trustDeclined', false], ['providerFailed', true], ['moved', true]] as const) {
			const log: string[] = events[outcome] = [];
			const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/destination.worktrees/unused')), async (_clientId, { workspace }) => {
				log.push(`trust ${URI.parse(workspace).fsPath}`);
				return trusted;
			});
			makeFolderSession(harness);
			harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
			harness.agent.getChatCustomizations = async () => [];
			if (outcome === 'providerFailed') {
				const provider: IAgent = harness.agent;
				provider.setChatWorkingDirectory = async () => { throw new Error('The provider cannot change its folder.'); };
			}
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false, 'client-1', undefined, {
				pullRequestUrl,
				prepareFolder: async () => {
					log.push('prepare');
					return { baseBranch: 'refs/remotes/origin/release', restore: async () => { log.push('restore'); } };
				},
			});
			if (outcome === 'cancelled') {
				harness.service.cancel(harness.chat.toString(), 'turn-1');
			} else {
				completeTurn(harness.stateManager, harness.chat);
				await harness.service.updateSessionWorkspace(harness.chat.toString(), 'turn-1');
			}
			log.push(...harness.pullRequestLinks);
		}
		const trust = `trust ${destination.fsPath}`;
		assert.deepStrictEqual(events, {
			cancelled: [],
			trustDeclined: [trust],
			providerFailed: [trust, 'prepare', 'restore'],
			moved: [trust, 'prepare', `link ${pullRequestUrl} against refs/remotes/origin/release`],
		});
	});

	test('prepares the folder of a workspace-less session only while it is unchanged after trust, and restores it when the provider works elsewhere', async () => {
		const destination = URI.file('/workspace/requested');
		const authoritative = URI.file('/workspace/authoritative');
		const pullRequestUrl = 'https://github.com/microsoft/vscode/pull/42';
		const events: Record<string, string[]> = {};
		for (const outcome of ['archivedDuringTrust', 'providerFailed', 'redirected', 'moved'] as const) {
			const log: string[] = events[outcome] = [];
			const harness = createHarness(undefined, async (_clientId, { workspace }) => {
				log.push(`trust ${URI.parse(workspace).fsPath}`);
				if (outcome === 'archivedDuringTrust') {
					harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });
				}
				return true;
			});
			// The mock agent's own change of working directory fails, as `providerFailed` expects.
			const provider: IAgent = harness.agent;
			if (outcome === 'redirected') {
				provider.setWorkingDirectory = async () => { throw new AgentWorkingDirectoryChangedError(authoritative, 'SDK returned a different directory'); };
			} else if (outcome === 'moved') {
				provider.setWorkingDirectory = async () => { };
			}
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false, 'client-1', undefined, {
				pullRequestUrl,
				prepareFolder: async () => {
					log.push('prepare');
					return { baseBranch: 'refs/remotes/origin/release', restore: async () => { log.push('restore'); } };
				},
			});
			completeTurn(harness.stateManager, harness.chat);
			await updateSessionWorkspace(harness);
			log.push(...harness.pullRequestLinks);
		}
		const trust = `trust ${destination.fsPath}`;
		assert.deepStrictEqual(events, {
			archivedDuringTrust: [trust],
			providerFailed: [trust, 'prepare', 'restore'],
			redirected: [trust, 'prepare', 'restore', `trust ${authoritative.fsPath}`],
			moved: [trust, 'prepare', `link ${pullRequestUrl} against refs/remotes/origin/release`],
		});
	});

	test('a new worktree checks out only the pull request it is requested for, not the one its session was created from', async () => {
		const pullRequestUrl = 'https://github.com/microsoft/vscode/pull/42';
		const requested: (string | undefined)[] = [];
		for (const requestedPullRequestUrl of [undefined, pullRequestUrl]) {
			const isolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/task'));
			const harness = createHarness(isolation);
			setSessionConfig(harness, { [SessionConfigKey.PullRequestUrl]: 'https://github.com/microsoft/vscode/pull/1' });
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), true, 'client-1', undefined, requestedPullRequestUrl ? { pullRequestUrl: requestedPullRequestUrl } : undefined);
			completeTurn(harness.stateManager, harness.chat);
			await updateSessionWorkspace(harness);
			requested.push(...isolation.requests.map(request => request.config?.[SessionConfigKey.PullRequestUrl] as string | undefined));
		}
		assert.deepStrictEqual(requested, [undefined, pullRequestUrl]);
	});

	for (const peerFolder of ['shared', 'own'] as const) {
		test(`workspace tool moves a peer with a ${peerFolder} scratch folder of a workspace-less session to a new worktree`, async () => {
			const destination = URI.file('/workspace/destination');
			const worktree = URI.file('/workspace/destination.worktrees/task');
			const peerScratch = URI.file('/tmp/copilot-scratch/peer');
			const host: IChatIsolationHost = {
				runWithChatCatalogLock: (_session, operation) => operation(),
				prepareChatWorkingDirectory: async (_session, directory, options) => {
					assert.deepStrictEqual([directory.toString(), options], [destination.toString(), { isolation: 'worktree', forceNewWorktree: true, prompt: 'Implement the feature' }]);
					return { directory: worktree, release: async () => assert.fail('Must retain successful destination') };
				},
				setChatWorkingDirectory: async (session, chat, directory) => {
					harness.stateManager.dispatchServerAction(session.toString(), {
						type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
					});
				},
			};
			const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
			makeFolderSession(harness);
			harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, true));
			harness.stateManager.setScratchFolder(harness.scratch.toString(), true);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			if (peerFolder === 'own') {
				harness.stateManager.setScratchFolder(peerScratch.toString(), true);
			}
			harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), peerFolder === 'own' ? { workingDirectories: [peerScratch.toString()] } : undefined);
			const chatEntry = (isDefault: boolean, folder: URI) => ({
				isDefault, storage: undefined, title: undefined, titleSource: undefined, isRead: undefined, workingDirectories: undefined, launchWorkingDirectories: [folder.toString()], changes: undefined,
			});
			harness.stateStore.peek = () => ({
				session: harness.session.toString(),
				authority: 2 as const,
				revision: 1,
				values: new Map([[AH_META_WORKSPACELESS_DB_KEY, 'true']]),
				folders: new Map(),
				chats: new Map([[harness.chat.toString(), chatEntry(true, harness.scratch)], [peer.toString(), chatEntry(false, peerFolder === 'own' ? peerScratch : harness.scratch)]]),
			});
			const calls: { chat: string; directory: string; replaceSessionWorkspace: boolean | undefined }[] = [];
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async (resource, _context, directory, options) => {
				calls.push({ chat: resource.toString(), directory: directory.toString(), replaceSessionWorkspace: options?.replaceSessionWorkspace });
			};
			startTurn(harness.stateManager, peer);

			const canIsolate = harness.service.canIsolateChat(peer, destination);
			harness.service.requestSessionWorkspaceUpdate(peer, 'turn-1', destination, true, 'client-1');
			completeTurn(harness.stateManager, peer);
			await harness.service.updateSessionWorkspace(peer.toString(), 'turn-1');
			const state = harness.stateManager.getSessionState(harness.session.toString())!;

			assert.deepStrictEqual({
				canIsolate,
				calls,
				peerDirectory: state.chats.find(candidate => candidate.resource === peer.toString())?.workingDirectories,
				defaultChatDirectory: state.chats.find(candidate => candidate.resource === harness.chat.toString())?.workingDirectories ?? harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories?.slice(0, 1),
				sessionWorkspaceless: readSessionWorkspaceless(state._meta),
				continuations: harness.continuations.map(entry => entry.chat),
				pending: harness.service.isPending(peer.toString()),
			}, {
				canIsolate: true,
				calls: [{ chat: peer.toString(), directory: worktree.toString(), replaceSessionWorkspace: undefined }],
				peerDirectory: [worktree.toString()],
				defaultChatDirectory: [harness.scratch.toString()],
				sessionWorkspaceless: true,
				continuations: [peer.toString()],
				pending: false,
			});
			assert.match(harness.continuations[0].message.text, /Only this chat now uses the worktree/);
		});
	}

	test('workspace tool moves an inheriting peer of a workspace-less session with another chat\'s folder to a new worktree', async () => {
		const destination = URI.file('/workspace/destination');
		const worktree = URI.file('/workspace/destination.worktrees/task');
		const otherFolder = URI.file('/workspace/other');
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async (session, _directory, options) => {
				assert.strictEqual(options.isolation, 'worktree');
				// As agentService: attaching a folder first pins every inheriting chat to the folders it inherits.
				harness.stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionChatUpdated, chat: peer.toString(), changes: { workingDirectories: [harness.scratch.toString()] } });
				harness.stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: worktree.toString() });
				return { directory: worktree, release: async () => assert.fail('Must retain successful destination') };
			},
			setChatWorkingDirectory: async (session, chat, directory) => {
				harness.stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
				});
			},
		};
		const harness = createHarness(new TestWorktreeIsolation(worktree), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, true));
		harness.stateManager.setScratchFolder(harness.scratch.toString(), true);
		const peer = URI.parse(buildChatUri(harness.session, 'peer'));
		const other = URI.parse(buildChatUri(harness.session, 'other'));
		const storage = (chat: URI) => creationTimeChatStorageResource(harness.session.toString(), chat.toString(), buildDefaultChatUri(harness.session.toString()));
		harness.stateManager.addChat(harness.session.toString(), peer.toString(), storage(peer));
		harness.stateManager.addChat(harness.session.toString(), other.toString(), storage(other), { workingDirectories: [otherFolder.toString()] });
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionWorkingDirectorySet, directory: otherFolder.toString() });
		const calls: string[] = [];
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async (resource, _context, directory) => {
			calls.push(`${resource.toString()} -> ${directory.toString()}`);
		};
		startTurn(harness.stateManager, peer);

		harness.service.requestSessionWorkspaceUpdate(peer, 'turn-1', destination, true, 'client-1');
		completeTurn(harness.stateManager, peer);
		await harness.service.updateSessionWorkspace(peer.toString(), 'turn-1');
		const state = harness.stateManager.getSessionState(harness.session.toString())!;

		assert.deepStrictEqual({
			calls,
			peerDirectory: state.chats.find(candidate => candidate.resource === peer.toString())?.workingDirectories,
			otherDirectory: state.chats.find(candidate => candidate.resource === other.toString())?.workingDirectories,
			continuations: harness.continuations.map(entry => entry.chat),
			pending: harness.service.isPending(peer.toString()),
		}, {
			calls: [`${peer.toString()} -> ${worktree.toString()}`],
			peerDirectory: [worktree.toString()],
			otherDirectory: [otherFolder.toString()],
			continuations: [peer.toString()],
			pending: false,
		});
		assert.match(harness.continuations[0].message.text, /Only this chat now uses the worktree/);
	});

	test('workspace tool moves a default chat that records its own scratch folder, as one moved out of another session, with the session', async () => {
		const destination = URI.file('/workspace/destination');
		const hostCalls: { chat: string; directory: string; replaceSessionWorkspace: boolean }[] = [];
		const host: IChatIsolationHost = {
			runWithChatCatalogLock: (_session, operation) => operation(),
			prepareChatWorkingDirectory: async () => assert.fail('A session-wide change resolves its workspace itself'),
			setChatWorkingDirectory: async (session, chat, directory, replaceSessionWorkspace) => {
				hostCalls.push({ chat: chat.toString(), directory: directory.toString(), replaceSessionWorkspace });
				harness.stateManager.dispatchServerAction(session.toString(), {
					type: ActionType.SessionChatUpdated, chat: chat.toString(), changes: { workingDirectories: [directory.toString()] },
				});
			},
		};
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/destination.worktrees/task')), async () => true, new TestSessionDatabase(), 'copilot', host);
		makeFolderSession(harness);
		harness.stateManager.setSessionMeta(harness.session.toString(), withSessionWorkspaceless(undefined, true));
		harness.stateManager.setScratchFolder(harness.scratch.toString(), true);
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionChatUpdated, chat: harness.chat.toString(), changes: { workingDirectories: [harness.scratch.toString()] },
		});
		const providerCalls: { directory: string; replaceSessionWorkspace: boolean | undefined }[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => assert.fail('A chat recording its own folders must not take the session-only conversion');
		provider.setChatWorkingDirectory = async (_resource, _context, directory, options) => {
			providerCalls.push({ directory: directory.toString(), replaceSessionWorkspace: options?.replaceSessionWorkspace });
		};
		provider.getChatCustomizations = async () => [];
		startTurn(harness.stateManager, harness.chat);

		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await harness.service.updateSessionWorkspace(harness.chat.toString(), 'turn-1');
		const state = harness.stateManager.getSessionState(harness.session.toString())!;

		assert.deepStrictEqual({
			providerCalls,
			hostCalls,
			chatDirectory: state.chats.find(candidate => candidate.resource === harness.chat.toString())?.workingDirectories,
			sessionWorkspaceless: readSessionWorkspaceless(state._meta),
			pending: harness.service.isPending(harness.chat.toString()),
		}, {
			providerCalls: [{ directory: destination.toString(), replaceSessionWorkspace: true }],
			hostCalls: [{ chat: harness.chat.toString(), directory: destination.toString(), replaceSessionWorkspace: true }],
			chatDirectory: [destination.toString()],
			sessionWorkspaceless: false,
			pending: false,
		});
	});

	for (const target of ['single', 'main', 'peer', 'worktree'] as const) {
		test(`workspace tool uses host path casing for the ${target} chat's no-op detection`, () => {
			const harness = createHarness();
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			const peerFolder = URI.file('/workspace/peer');
			if (target === 'main' || target === 'peer') {
				harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [peerFolder.toString()] });
			}
			if (target === 'worktree') {
				setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'worktree' });
			}
			const chat = target === 'peer' ? peer : harness.chat;
			const directory = target === 'peer' ? peerFolder : harness.scratch;
			startTurn(harness.stateManager, chat);
			const scheduled = harness.service.requestSessionWorkspaceUpdate(chat, 'turn-1', directory.with({ path: directory.path.toUpperCase() }), false, 'client-1');
			assert.deepStrictEqual({
				scheduled,
				pending: harness.service.isPending(chat.toString()),
				trust: harness.trustRequests,
				deferred: harness.deferredContinuations,
			}, { scheduled: isLinux, pending: isLinux, trust: [], deferred: [] });
			harness.service.cancel(chat.toString(), 'turn-1');
		});

		test(`workspace tool skips the current ${target} chat directory without scheduling a transition`, async () => {
			const harness = createHarness();
			makeFolderSession(harness);
			const peer = URI.parse(buildChatUri(harness.session, 'peer'));
			const peerFolder = URI.file('/workspace/peer');
			if (target === 'main' || target === 'peer') {
				harness.stateManager.addChat(harness.session.toString(), peer.toString(), creationTimeChatStorageResource(harness.session.toString(), peer.toString(), buildDefaultChatUri(harness.session.toString())), { workingDirectories: [peerFolder.toString()] });
			}
			if (target === 'worktree') {
				setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'worktree' });
			}
			const chat = target === 'peer' ? peer : harness.chat;
			const directory = target === 'peer' ? peerFolder : harness.scratch;
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => assert.fail('Unchanged workspace must not reach the provider');
			startTurn(harness.stateManager, chat);
			const before = harness.stateManager.getSessionState(harness.session.toString());
			const scheduled = harness.service.requestSessionWorkspaceUpdate(chat, 'turn-1', directory, false, 'client-1');
			const unchanged = harness.stateManager.getSessionState(harness.session.toString());
			completeTurn(harness.stateManager, chat);
			await harness.service.updateSessionWorkspace(chat.toString(), 'turn-1');
			assert.deepStrictEqual({
				scheduled, unchanged,
				pending: harness.service.isPending(chat.toString()),
				trust: harness.trustRequests,
				deferred: harness.deferredContinuations,
				continued: harness.continuations,
				transitions: [...await harness.database.getTurnWorkspaceTransitions()],
				notices: harness.stateManager.getChatState(chat.toString())?.turns.flatMap(turn => turn.responseParts),
			}, {
				scheduled: false, unchanged: before, pending: false,
				trust: [], deferred: [], continued: [], transitions: [], notices: [],
			});
		});
	}

	test('workspace tool still creates a worktree from the current folder', async () => {
		const worktree = URI.file('/workspace/project.worktrees/task');
		const harness = createHarness(new TestWorktreeIsolation(worktree));
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		const scheduled = harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', harness.scratch, true, 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			scheduled,
			directories: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
			continuations: harness.continuations.length,
		}, { scheduled: true, directories: [worktree.toString()], continuations: 1 });
	});

	test('workspace tool still attaches a quick chat when the requested folder matches its scratch directory', () => {
		const harness = createHarness();
		startTurn(harness.stateManager, harness.chat);
		assert.deepStrictEqual({
			scheduled: harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', harness.scratch, false, 'client-1'),
			pending: harness.service.isPending(harness.chat.toString()),
		}, { scheduled: true, pending: true });
	});

	test('workspace tool uses the sole connected active client when the turn initiator is unavailable', async () => {
		const harness = createHarness();
		const destination = URI.file('/workspace/project');
		harness.connectedClientIds.add('client-1');
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionActiveClientSet,
			activeClient: { clientId: 'client-1', tools: [] },
		});
		startTurn(harness.stateManager, harness.chat);
		const scheduled = harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false);
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			scheduled,
			pending: harness.service.isPending(harness.chat.toString()),
			trustRequests: harness.trustRequests,
		}, {
			scheduled: true,
			pending: false,
			trustRequests: [{ clientId: 'client-1', workspace: destination.toString() }],
		});
	});

	test('workspace tool does not choose between multiple connected active clients', () => {
		const harness = createHarness();
		for (const clientId of ['client-1', 'client-2']) {
			harness.connectedClientIds.add(clientId);
			harness.stateManager.dispatchServerAction(harness.session.toString(), {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId, tools: [] },
			});
		}
		startTurn(harness.stateManager, harness.chat);
		assert.throws(
			() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false),
			/turn initiated by a connected VS Code client/
		);
	});

	test('workspace tool can leave an existing worktree and retains its ownership', async () => {
		const worktrees = new TestWorktreeIsolation(URI.file('/old-worktree'));
		const harness = createHarness(worktrees);
		makeFolderSession(harness);
		setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'worktree' });
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => { };
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/destination'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			retained: worktrees.retainedSessions, removed: worktrees.removedWorktrees,
			directory: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
		}, { retained: [harness.session.toString()], removed: [], directory: [URI.file('/destination').toString()] });
	});

	test('workspace tool moves a chat in a session worktree to a new worktree of another folder and retains the old one', async () => {
		const worktrees = new TestWorktreeIsolation(URI.file('/new-worktree'));
		const harness = createHarness(worktrees);
		makeFolderSession(harness);
		setSessionConfig(harness, { [SessionConfigKey.Isolation]: 'worktree' });
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => { };
		startTurn(harness.stateManager, harness.chat);
		const current = URI.parse(harness.stateManager.getSessionSummary(harness.session.toString())!.workingDirectories![0]);
		const rejectedSameFolder = (() => {
			try {
				harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', current, true, 'client-1');
				return undefined;
			} catch (error) {
				return (error as Error).message;
			}
		})();
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/destination'), true, 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			rejectedSameFolder,
			retained: worktrees.retainedSessions, removed: worktrees.removedWorktrees,
			directory: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
		}, {
			rejectedSameFolder: `This chat's workspace cannot be changed to a new worktree of ${current.fsPath}. The chat already uses a worktree of it, or worktrees are not available for it.`,
			retained: [harness.session.toString()], removed: [],
			directory: [URI.file('/new-worktree').toString()],
		});
	});

	test('workspace tool revalidates existing chats and cancels without changing workspace', async () => {
		const harness = createHarness();
		makeFolderSession(harness);
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => assert.fail('Cancelled changes must not reach the provider');
		const destination = URI.file('/destination');
		startTurn(harness.stateManager, harness.chat);
		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'wrong-turn', destination, false, 'client-1'), /active turn/);
		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.parse('https://example.com/project'), false, 'client-1'), /existing folder/);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false, 'client-1');
		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false, 'client-1'), /cannot be changed/);
		harness.service.cancel(harness.chat.toString(), 'turn-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		harness.stateManager.dispatchServerAction(harness.session.toString(), { type: ActionType.SessionIsArchivedChanged, isArchived: true });
		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', destination, false, 'client-1'), /cannot be changed/);
		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			directory: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
			continuations: harness.continuations,
		}, { pending: false, directory: [harness.scratch.toString()], continuations: [] });
	});

	test('checks whether a chat can change its workspace and requires trust in a folder as moving the chat does', async () => {
		const trustRequests: string[] = [];
		const harness = createHarness(undefined, async (clientId, { workspace }) => {
			trustRequests.push(`${clientId} ${URI.parse(workspace).fsPath}`);
			return !workspace.endsWith('untrusted');
		});
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		const outcome = async (operation: () => unknown) => {
			try {
				await operation();
				return 'ok';
			} catch (error) {
				return (error as Error).message;
			}
		};
		const results = {
			active: await outcome(() => harness.service.assertCanUpdateSessionWorkspace(harness.chat, 'turn-1', 'client-1')),
			otherTurn: await outcome(() => harness.service.assertCanUpdateSessionWorkspace(harness.chat, 'other-turn', 'client-1')),
			noClient: await outcome(() => harness.service.assertCanUpdateSessionWorkspace(harness.chat, 'turn-1', undefined)),
			// Worktrees are not available to this harness's host.
			toWorktree: await outcome(() => harness.service.assertCanUpdateSessionWorkspace(harness.chat, 'turn-1', 'client-1', URI.file('/clone'))),
			trusted: await outcome(() => harness.service.requireWorkspaceTrust(harness.chat, URI.file('/trusted'), 'client-1')),
			untrusted: await outcome(() => harness.service.requireWorkspaceTrust(harness.chat, URI.file('/untrusted'), 'client-1')),
		};
		harness.configurationService.updateChatConfig({ session: harness.session.toString(), chat: harness.chat.toString() }, { [SessionConfigKey.AutoApprove]: 'autoApprove' });
		const autoApproved = await outcome(() => harness.service.requireWorkspaceTrust(harness.chat, URI.file('/untrusted'), 'client-1'));
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/destination'), false, 'client-1');
		const pending = await outcome(() => harness.service.assertCanUpdateSessionWorkspace(harness.chat, 'turn-1', 'client-1'));
		assert.deepStrictEqual({ ...results, autoApproved, pending, trustRequests }, {
			active: 'ok',
			otherTurn: 'Session workspace conversion must be requested from the active turn.',
			noClient: 'Session workspace conversion requires a turn initiated by a connected VS Code client.',
			toWorktree: `This chat's workspace cannot be changed to a new worktree of ${URI.file('/clone').fsPath}. The chat already uses a worktree of it, or worktrees are not available for it.`,
			trusted: 'ok',
			untrusted: `Workspace trust was not granted for '${URI.file('/untrusted').fsPath}'`,
			autoApproved: 'ok',
			pending: 'This chat\'s workspace cannot be changed.',
			trustRequests: [`client-1 ${URI.file('/trusted').fsPath}`, `client-1 ${URI.file('/untrusted').fsPath}`],
		});
	});

	for (const failure of ['trust', 'provider', 'uncertain'] as const) {
		test(`workspace tool handles ${failure} failure when changing an existing folder`, async () => {
			const harness = createHarness(undefined, async () => failure !== 'trust');
			makeFolderSession(harness);
			const provider: IAgent = harness.agent;
			provider.setChatWorkingDirectory = async () => {
				throw failure === 'uncertain' ? new AgentWorkingDirectoryChangedError(URI.file('/destination'), 'uncertain') : new Error('provider rejected');
			};
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/destination'), false, 'client-1');
			completeTurn(harness.stateManager, harness.chat);
			await updateSessionWorkspace(harness);
			assert.deepStrictEqual({
				directory: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
				blocked: harness.service.isPending(harness.chat.toString()),
				failedContinuations: harness.failedContinuations.length,
				failureReported: harness.continuations[0]?.message.text.includes('workspace setup did not complete successfully'),
			}, {
				directory: [harness.scratch.toString()], blocked: failure === 'uncertain',
				failedContinuations: failure === 'uncertain' ? 1 : 0, failureReported: failure === 'uncertain' ? undefined : true,
			});
		});
	}

	test('does not offer session isolation for quick chats or already isolated sessions', () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
		assert.strictEqual(harness.service.canIsolateChat(harness.chat), false);
		makeFolderSession(harness);
		setSessionConfig(harness, { isolation: 'worktree' });
		assert.strictEqual(harness.service.canIsolateChat(harness.chat), false);
	});

	test('keeps the folder session unchanged when workspace trust is denied', async () => {
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation, async () => false);
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.match(harness.continuations[0].message.text, /Workspace trust/);
		assert.deepStrictEqual({
			directories: harness.stateManager.getSessionState(harness.session.toString())?.workingDirectories,
			isolation: harness.stateManager.getSessionState(harness.session.toString())?.config?.values.isolation,
			created: isolation.createdWorktrees,
			pending: harness.service.isPending(harness.chat.toString()),
		}, {
			directories: [harness.scratch.toString()], isolation: 'folder', created: [], pending: false,
		});
	});

	test('cleans up a new worktree when folder conversion fails and allows retry', async () => {
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation);
		makeFolderSession(harness);
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => { throw new Error('provider mutation failed'); };
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.match(harness.continuations[0].message.text, /provider mutation failed/);
		assert.deepStrictEqual({
			removed: isolation.removedWorktrees.map(entry => entry.worktree.toString()),
			isolation: harness.stateManager.getSessionState(harness.session.toString())?.config?.values.isolation,
			pending: harness.service.isPending(harness.chat.toString()),
		}, { removed: ['file:///worktree'], isolation: 'folder', pending: false });
	});

	test('canceling single-chat isolation releases the workspace replacement guard without converting', async () => {
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation);
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		assert.throws(() => harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1'), /workspace cannot be changed to a new worktree/);
		harness.service.cancel(harness.chat.toString(), 'turn-1');
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			pending: harness.service.isPending(buildChatUri(harness.session, 'peer')), created: isolation.createdWorktrees,
		}, { pending: false, created: [] });
	});

	test('multi-chat isolation remains gated when the provider does not support multiple directories', () => {
		const harness = createHarness(new TestWorktreeIsolation(URI.file('/worktree')));
		makeFolderSession(harness);
		harness.agent.getDescriptor = () => ({ provider: 'copilot', displayName: 'Copilot', description: '' });
		const peer = buildChatUri(harness.session, 'peer');
		harness.stateManager.addChat(harness.session.toString(), peer, creationTimeChatStorageResource(harness.session.toString(), peer, buildDefaultChatUri(harness.session.toString())));
		startTurn(harness.stateManager, URI.parse(peer), 'peer-turn');
		startTurn(harness.stateManager, harness.chat);
		assert.deepStrictEqual([harness.service.canIsolateChat(harness.chat), harness.service.canIsolateChat(URI.parse(peer))], [false, false]);
		assert.throws(() => harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1'), /workspace cannot be changed to a new worktree/);
		assert.throws(() => harness.service.requestChatIsolation(URI.parse(peer), 'peer-turn', 'client-1'), /workspace cannot be changed to a new worktree/);
	});

	test('an uncertain single-chat conversion quarantines the caller and retains the worktree', async () => {
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation);
		makeFolderSession(harness);
		const provider: IAgent = harness.agent;
		provider.setChatWorkingDirectory = async () => {
			throw new AgentWorkingDirectoryChangedError(URI.file('/worktree'), 'Provider update was not confirmed');
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		await updateSessionWorkspace(harness);
		assert.deepStrictEqual({
			quarantined: await harness.database.getMetadata('agentHost.chatIsolationQuarantined'),
			mainBlocked: harness.service.isPending(harness.chat.toString()),
			peerBlocked: harness.service.isPending(buildChatUri(harness.session, 'peer')),
			removed: isolation.removedWorktrees,
			continued: harness.continuations,
			failed: harness.failedContinuations.length,
		}, { quarantined: 'true', mainBlocked: true, peerBlocked: false, removed: [], continued: [], failed: 1 });
	});

	test('aborts single-chat isolation if an in-flight chat creation changes the catalog during trust', async () => {
		const trust = new DeferredPromise<boolean>();
		const isolation = new TestWorktreeIsolation(URI.file('/worktree'));
		const harness = createHarness(isolation, () => trust.p);
		makeFolderSession(harness);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestChatIsolation(harness.chat, 'turn-1', 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		const conversion = updateSessionWorkspace(harness);
		const newChat = buildChatUri(harness.session, 'new-peer');
		harness.stateManager.addChat(harness.session.toString(), newChat, creationTimeChatStorageResource(harness.session.toString(), newChat, buildDefaultChatUri(harness.session.toString())));
		trust.complete(true);
		await conversion;
		assert.match(harness.continuations[0].message.text, /chat changed/);
		assert.deepStrictEqual({
			created: isolation.createdWorktrees,
			sessionDirectories: harness.stateManager.getSessionSummary(harness.session.toString())?.workingDirectories,
			newPeerDirectories: harness.configurationService.getEffectiveWorkingDirectories(newChat),
			pending: harness.service.isPending(harness.chat.toString()),
		}, { created: [], sessionDirectories: [harness.scratch.toString()], newPeerDirectories: [harness.scratch.toString()], pending: false });
	});

	test('keeps a visible continuation in progress while converting after the invoking turn', async () => {
		const trustDecision = new DeferredPromise<boolean>();
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), () => trustDecision.p);
		const workspaceFolder = URI.file('/workspace/project');
		const providerMutation = new DeferredPromise<void>();
		const providerCalls: { chat: string; owner: string; storage: string; workspaceFolder: string }[] = [];
		const customization = {
			type: CustomizationType.Plugin,
			id: customizationId('file:///workspace/project/plugin'),
			uri: 'file:///workspace/project/plugin',
			name: 'Workspace Plugin',
			load: { kind: CustomizationLoadStatus.Loaded },
		} as const;
		let stateWhenCustomizationsRefreshed: { workingDirectories: readonly string[] | undefined; workspaceless: boolean } | undefined;
		harness.agent.getSessionCustomizations = async () => {
			const state = harness.stateManager.getSessionState(harness.session.toString());
			stateWhenCustomizationsRefreshed = {
				workingDirectories: state?.workingDirectories,
				workspaceless: readSessionWorkspaceless(state?._meta),
			};
			return [customization];
		};
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async (chat, context, workingDirectory) => {
			providerCalls.push({
				chat: chat.toString(),
				// A host-built context: the chat's current owner and recorded storage, never a bare session URI.
				owner: URI.isUri(context) ? 'bare session URI' : context.owner.get().toString(),
				storage: URI.isUri(context) ? 'bare session URI' : context.resource.toString(),
				workspaceFolder: workingDirectory.toString(),
			});
			await providerMutation.p;
		};
		completePriorTurn(harness.stateManager, harness.chat);
		startTurn(harness.stateManager, harness.chat);
		await harness.database.setMetadata(AH_META_WORKSPACELESS_DB_KEY, 'true');
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		const conversion = updateSessionWorkspace(harness);
		await Promise.resolve();
		const stateDuringSetup = harness.stateManager.getSessionState(harness.session.toString());
		const chatDuringSetup = harness.stateManager.getChatState(harness.chat.toString());
		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			providerCalls,
			sessionStatus: stateDuringSetup?.status,
			chatStatus: chatDuringSetup?.status,
			activity: chatDuringSetup?.activity,
			activeTurnId: chatDuringSetup?.activeTurn?.id,
			responseParts: chatDuringSetup?.activeTurn?.responseParts,
			deferredContinuations: harness.deferredContinuations.map(entry => ({
				chat: entry.chat,
				hidden: isMessageHiddenFromTranscript(entry.message),
				requestHidden: isMessageRequestHiddenFromTranscript(entry.message),
				workspaceContinuation: isAgentWorkspaceContinuationMessage(entry.message),
				hostNotice: isHostNoticeTurn({ message: entry.message }),
				label: readMessageSystemInitiatedLabel(entry.message),
				origin: entry.message.origin.kind,
				text: entry.message.text,
				turnId: entry.turnId,
			})),
			continuations: harness.continuations,
		}, {
			pending: true,
			providerCalls: [],
			sessionStatus: SessionStatus.InProgress,
			chatStatus: SessionStatus.InProgress,
			activity: undefined,
			activeTurnId: 'continuation-1',
			responseParts: [],
			deferredContinuations: [{
				chat: harness.chat.toString(),
				hidden: false,
				requestHidden: true,
				workspaceContinuation: true,
				hostNotice: false,
				label: 'Continue in Requested Workspace',
				origin: MessageKind.SystemNotification,
				text: '<!-- vscode-request-hidden-from-transcript -->\nContinue in the requested workspace.',
				turnId: 'continuation-1',
			}],
			continuations: [],
		});
		trustDecision.complete(true);
		await Promise.resolve();
		providerMutation.complete();
		await conversion;
		assert.deepStrictEqual(harness.gitRefreshes, []);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		const activeTurn = harness.stateManager.getChatState(harness.chat.toString())?.activeTurn;
		assert.deepStrictEqual({
			providerCalls,
			trustRequests: harness.trustRequests,
			pending: harness.service.isPending(harness.chat.toString()),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			hasWorkspaceTransitions: readSessionHasWorkspaceTransitions(state?._meta),
			persistedWorkspaceless: await harness.database.getMetadata(AH_META_WORKSPACELESS_DB_KEY),
			persistedHasWorkspaceTransitions: await harness.database.getMetadata(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY),
			refreshedServerTools: harness.refreshedServerTools,
			stateWhenCustomizationsRefreshed,
			customizations: state?.customizations,
			activity: harness.stateManager.getChatState(harness.chat.toString())?.activity,
			activeTurnId: harness.stateManager.getActiveTurnId(harness.chat.toString()),
			outcomeNotifications: activeTurn?.responseParts.flatMap(part => part.kind === ResponsePartKind.SystemNotification ? [{
				content: part.content,
				meta: readAgentSystemNotificationMeta(part),
			}] : []),
			outcomeKindsAtContinuation: harness.outcomeKindsAtContinuation,
			continuations: harness.continuations.map(entry => ({
				chat: entry.chat,
				hidden: isMessageHiddenFromTranscript(entry.message),
				label: readMessageSystemInitiatedLabel(entry.message),
				origin: entry.message.origin.kind,
				text: entry.message.text,
			})),
		}, {
			providerCalls: [{
				chat: harness.chat.toString(),
				owner: harness.session.toString(),
				storage: harness.session.toString(),
				workspaceFolder: 'file:///workspace/project',
			}],
			trustRequests: [{
				clientId: 'client-1',
				workspace: 'file:///workspace/project',
			}],
			pending: false,
			workingDirectories: ['file:///workspace/project'],
			workspaceless: false,
			hasWorkspaceTransitions: true,
			persistedWorkspaceless: 'false',
			persistedHasWorkspaceTransitions: 'true',
			refreshedServerTools: [harness.session.toString()],
			stateWhenCustomizationsRefreshed: {
				workingDirectories: ['file:///workspace/project'],
				workspaceless: false,
			},
			customizations: [customization],
			activity: undefined,
			activeTurnId: 'continuation-1',
			outcomeNotifications: [{
				content: 'Workspace changed to project',
				meta: {
					kind: AgentSystemNotificationKind.WorkspaceTransition,
					severity: undefined,
					workspaceKind: AgentSystemNotificationWorkspaceKind.Folder,
					workspaceName: 'project',
					fusionStatus: undefined,
				},
			}],
			outcomeKindsAtContinuation: [[AgentSystemNotificationKind.WorkspaceTransition]],
			continuations: [{
				chat: harness.chat.toString(),
				hidden: false,
				label: 'Workspace Set',
				origin: MessageKind.SystemNotification,
				text: `The current session is now attached to ${workspaceFolder.fsPath}. Continue the user's original task in this workspace. Do not request another session or workspace conversion.`,
			}],
		});
	});

	test('does not show or persist a workspace transition during the first turn', async () => {
		const harness = createHarness();
		harness.agent.setWorkingDirectory = async () => { };
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		const activeTurn = harness.stateManager.getChatState(harness.chat.toString())?.activeTurn;
		assert.deepStrictEqual({
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			hasWorkspaceTransitions: readSessionHasWorkspaceTransitions(state?._meta),
			persistedWorkspaceless: await harness.database.getMetadata(AH_META_WORKSPACELESS_DB_KEY),
			persistedHasWorkspaceTransitions: await harness.database.getMetadata(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY),
			persistedTransitions: [...(await harness.database.getTurnWorkspaceTransitions()).entries()],
			outcomeNotifications: activeTurn?.responseParts.filter(part => part.kind === ResponsePartKind.SystemNotification),
			outcomeKindsAtContinuation: harness.outcomeKindsAtContinuation,
			continuations: harness.continuations.length,
		}, {
			workingDirectories: ['file:///workspace/project'],
			workspaceless: false,
			hasWorkspaceTransitions: false,
			persistedWorkspaceless: 'false',
			persistedHasWorkspaceTransitions: undefined,
			persistedTransitions: [],
			outcomeNotifications: [],
			outcomeKindsAtContinuation: [[]],
			continuations: 1,
		});
	});

	test('session-level conversion keys go to the session resource through the store and never to the chat database', async () => {
		const harness = createHarness();
		harness.agent.setWorkingDirectory = async () => { };
		const storeWrites = sinon.spy(harness.stateStore, 'writeMetadata');
		const chatWrites = sinon.spy(harness.database, 'setMetadataValues');
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		assert.deepStrictEqual({
			store: storeWrites.getCalls().map(call => ({ session: call.args[0].toString(), resource: call.args[1].toString(), keys: Object.keys(call.args[2]).sort(), flush: call.args[3] })),
			chat: chatWrites.getCalls().flatMap(call => Object.keys(call.args[0])).filter(key => key === AH_META_WORKSPACELESS_DB_KEY || key === 'configValues'),
		}, {
			store: [{ session: harness.session.toString(), resource: harness.session.toString(), keys: [AH_META_WORKSPACELESS_DB_KEY], flush: SessionStateMirrorFlush.Immediate }],
			chat: [],
		});
	});

	test('does not hydrate workspace transitions when none were loaded', () => {
		const session = URI.parse('copilot:/normal-session');
		const contribution = disposables.add(new SessionWorkspaceConversionContribution(
			new class extends mock<IAgentHostChatContributionContext>() { }(),
			new class extends mock<ISessionWorkspaceConversionService>() { }(),
		));
		const turns: Turn[] = [{
			id: 'turn-1',
			message: { text: 'Implement the feature', origin: { kind: MessageKind.User } },
			responseParts: [{ kind: ResponsePartKind.Markdown, id: 'response-1', content: 'Done' }],
			usage: undefined,
			state: TurnState.Complete,
		}];

		const hydrated = contribution.onHydrateTurns({
			session: session.toString(),
			chat: buildDefaultChatUri(session), isDefaultChat: true, storageResource: creationTimeChatStorageResource(session.toString(), buildDefaultChatUri(session), buildDefaultChatUri(session.toString())),
		}, turns);

		assert.strictEqual(hydrated, turns);
	});

	// Uses a SQLite database on disk, so loaded CI file systems can exceed the default timeout.
	test('restores one durable transition before provider output after service restart', async () => {
		const temporaryDirectory = await fs.promises.mkdtemp(join(tmpdir(), `workspace-transition-${generateUuid()}-`));
		const databasePath = join(temporaryDirectory, 'session.db');
		let conversionDatabase: SessionDatabase | undefined;
		let restoredDatabase: SessionDatabase | undefined;
		try {
			conversionDatabase = await SessionDatabase.open(databasePath);
			const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, conversionDatabase);
			const workspaceFolder = URI.file('/workspace/project');
			harness.agent.setWorkingDirectory = async () => { };
			completePriorTurn(harness.stateManager, harness.chat);
			startTurn(harness.stateManager, harness.chat);
			await harness.database.setMetadata(AH_META_WORKSPACELESS_DB_KEY, 'true');
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, false, 'client-1');
			completeTurn(harness.stateManager, harness.chat);

			await updateSessionWorkspace(harness);
			await harness.database.setTurnEventId('continuation-1', 'provider-continuation');
			harness.service.dispose();
			harness.stateManager.dispose();
			await conversionDatabase.close();
			conversionDatabase = undefined;

			restoredDatabase = await SessionDatabase.open(databasePath);
			const restoredContribution = disposables.add(new SessionWorkspaceConversionContribution(
				new class extends mock<IAgentHostChatContributionContext>() { }(),
				new class extends mock<ISessionWorkspaceConversionService>() { }(),
			));
			const providerTurns: Turn[] = [{
				id: 'provider-continuation',
				message: {
					text: 'Continue the original task in the converted workspace.',
					origin: { kind: MessageKind.SystemNotification },
				},
				responseParts: [{
					kind: ResponsePartKind.Markdown,
					id: 'provider-response',
					content: 'Provider continued work',
				}],
				usage: undefined,
				state: TurnState.Complete,
			}];
			const workspaceTransitions = await restoredDatabase.getTurnWorkspaceTransitions();
			const restoredOnce = await restoredContribution.onHydrateTurns({
				session: harness.session.toString(),
				chat: harness.chat.toString(), isDefaultChat: true, storageResource: creationTimeChatStorageResource(harness.session.toString(), harness.chat.toString(), buildDefaultChatUri(harness.session.toString())),
				workspaceTransitions,
			}, providerTurns);
			const restoredTwice = await restoredContribution.onHydrateTurns({
				session: harness.session.toString(),
				chat: harness.chat.toString(), isDefaultChat: true, storageResource: creationTimeChatStorageResource(harness.session.toString(), harness.chat.toString(), buildDefaultChatUri(harness.session.toString())),
				workspaceTransitions,
			}, restoredOnce);
			const restoredTurn = restoredTwice[0];

			assert.deepStrictEqual({
				requestHidden: isMessageRequestHiddenFromTranscript(restoredTurn.message),
				workspaceContinuation: isAgentWorkspaceContinuationMessage(restoredTurn.message),
				responseParts: restoredTurn.responseParts.map(part => part.kind === ResponsePartKind.SystemNotification ? {
					kind: part.kind,
					content: part.content,
					meta: readAgentSystemNotificationMeta(part),
				} : {
					kind: part.kind,
					content: part.kind === ResponsePartKind.Markdown ? part.content : undefined,
				}),
				persistedTransitions: [...workspaceTransitions.keys()],
			}, {
				requestHidden: true,
				workspaceContinuation: true,
				responseParts: [{
					kind: ResponsePartKind.SystemNotification,
					content: 'Workspace changed to project',
					meta: {
						kind: AgentSystemNotificationKind.WorkspaceTransition,
						severity: undefined,
						workspaceKind: AgentSystemNotificationWorkspaceKind.Folder,
						workspaceName: 'project',
						fusionStatus: undefined,
					},
				}, {
					kind: ResponsePartKind.Markdown,
					content: 'Provider continued work',
				}],
				persistedTransitions: ['continuation-1', 'provider-continuation'],
			});
		} finally {
			await Promise.all([conversionDatabase?.close(), restoredDatabase?.close()]);
			await fs.promises.rm(temporaryDirectory, { recursive: true, force: true });
		}
	}).timeout(10_000);

	test('restores every persisted workspace conversion at its own turn boundary', async () => {
		const database = new TestSessionDatabase();
		await database.setTurnWorkspaceTransition('turn-1', serializeAgentWorkspaceTransition({
			content: 'Now working in first',
			workspaceKind: AgentSystemNotificationWorkspaceKind.Folder,
			workspaceName: 'first',
		}));
		await database.setTurnWorkspaceTransition('turn-2', serializeAgentWorkspaceTransition({
			content: 'Now working in second',
			workspaceKind: AgentSystemNotificationWorkspaceKind.Worktree,
			workspaceName: 'second',
		}));
		const contribution = disposables.add(new SessionWorkspaceConversionContribution(
			new class extends mock<IAgentHostChatContributionContext>() { }(),
			new class extends mock<ISessionWorkspaceConversionService>() { }(),
		));
		const turns = ['turn-1', 'turn-2'].map((id): Turn => ({
			id,
			message: { text: 'Continue work', origin: { kind: MessageKind.SystemNotification } },
			responseParts: [{ kind: ResponsePartKind.Markdown, id: `${id}-response`, content: `${id} output` }],
			usage: undefined,
			state: TurnState.Complete,
		}));

		const restored = await contribution.onHydrateTurns({
			session: 'copilot:/workspace-less',
			chat: buildDefaultChatUri('copilot:/workspace-less'), isDefaultChat: true, storageResource: creationTimeChatStorageResource('copilot:/workspace-less', buildDefaultChatUri('copilot:/workspace-less'), buildDefaultChatUri('copilot:/workspace-less')),
			workspaceTransitions: await database.getTurnWorkspaceTransitions(),
		}, turns);

		assert.deepStrictEqual({
			responseParts: restored.map(turn => turn.responseParts.map(part =>
				part.kind === ResponsePartKind.SystemNotification ? part.content : part.kind
			)),
			transitionQueryCalls: database.getTurnWorkspaceTransitionsCalls,
		}, {
			responseParts: [
				['Now working in first', ResponsePartKind.Markdown],
				['Now working in second', ResponsePartKind.Markdown],
			],
			transitionQueryCalls: 1,
		});
	});

	test('hydrates a persisted workspace transition for a non-default chat', async () => {
		const session = URI.parse('copilot:/workspace-less');
		const database = new TestSessionDatabase();
		await database.setTurnWorkspaceTransition('turn-1', serializeAgentWorkspaceTransition({
			content: 'Now working in project',
			workspaceKind: AgentSystemNotificationWorkspaceKind.Folder,
			workspaceName: 'project',
		}));
		const contribution = disposables.add(new SessionWorkspaceConversionContribution(
			new class extends mock<IAgentHostChatContributionContext>() { }(),
			new class extends mock<ISessionWorkspaceConversionService>() { }(),
		));
		const turns: Turn[] = [{
			id: 'turn-1',
			message: { text: 'Continue work', origin: { kind: MessageKind.SystemNotification } },
			responseParts: [{ kind: ResponsePartKind.Markdown, id: 'response-1', content: 'Provider output' }],
			usage: undefined,
			state: TurnState.Complete,
		}];

		const restored = await contribution.onHydrateTurns({
			session: session.toString(),
			chat: buildChatUri(session, 'peer-chat'), isDefaultChat: false, storageResource: creationTimeChatStorageResource(session.toString(), buildChatUri(session, 'peer-chat'), buildDefaultChatUri(session.toString())),
			workspaceTransitions: await database.getTurnWorkspaceTransitions(),
		}, turns);

		assert.deepStrictEqual(restored[0].responseParts.map(part =>
			part.kind === ResponsePartKind.SystemNotification ? part.content : part.kind
		), [
			'Now working in project',
			ResponsePartKind.Markdown,
		]);
	});

	test('creates an isolated worktree and sets it as the workspace', async () => {
		const worktreeIsolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/implement-feature'));
		const harness = createHarness(worktreeIsolation);
		const workspaceFolder = URI.file('/workspace/project');
		const providerCalls: string[] = [];
		const projectNotifications: Array<{ uri: string; displayName: string } | undefined> = [];
		disposables.add(harness.stateManager.onDidChangeSessionSummary(event => {
			// Summary changes are debounced diffs, so a slow conversion can flush other changes before the project is set.
			if (event.session === harness.session.toString() && Object.hasOwn(event.changes, 'project')) {
				projectNotifications.push(event.changes.project);
			}
		}));
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async (_chat, _context, workingDirectory) => {
			providerCalls.push(workingDirectory.toString());
		};
		completePriorTurn(harness.stateManager, harness.chat);
		startTurn(harness.stateManager, harness.chat);
		await harness.database.setMetadata(AH_META_WORKSPACELESS_DB_KEY, 'true');
		const credentials: IAgentHostCredentialSource = {
			getCredential: request => ({ resource: request.resource, token: 'turn-sponsor', revision: 1, expiresAt: undefined }),
		};
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, true, 'client-1', credentials);
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);
		await timeout(120);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		const summary = harness.stateManager.getSessionSummary(harness.session.toString());
		const activeTurn = harness.stateManager.getChatState(harness.chat.toString())?.activeTurn;
		assert.deepStrictEqual({
			worktreeRequests: worktreeIsolation.requests.map(request => ({
				session: request.sessionUri.toString(),
				workspaceFolder: request.workingDirectory?.toString(),
				prompt: request.prompt,
				isolation: request.config?.[SessionConfigKey.Isolation],
				branch: request.config?.[SessionConfigKey.Branch],
				sponsor: request.credentialSource?.getCredential({ resource: 'https://api.github.com' })?.token,
			})),
			trustRequests: harness.trustRequests,
			providerCalls,
			sessionStateProject: state?.project,
			summaryProject: summary?.project,
			workingDirectories: state?.workingDirectories,
			projectNotifications,
			isolation: state?.config?.values[SessionConfigKey.Isolation],
			branch: state?.config?.values[SessionConfigKey.Branch],
			persistedConfig: JSON.parse((await harness.database.getMetadata('configValues')) ?? '{}'),
			outcomeNotifications: activeTurn?.responseParts.flatMap(part => part.kind === ResponsePartKind.SystemNotification ? [{
				content: part.content,
				meta: readAgentSystemNotificationMeta(part),
			}] : []),
			continuationText: harness.continuations[0]?.message.text,
		}, {
			worktreeRequests: [{
				session: harness.session.toString(),
				workspaceFolder: workspaceFolder.toString(),
				prompt: 'Implement the feature',
				isolation: 'worktree',
				branch: 'main',
				sponsor: 'turn-sponsor',
			}],
			trustRequests: [{
				clientId: 'client-1',
				workspace: workspaceFolder.toString(),
			}, {
				clientId: 'client-1',
				workspace: worktreeIsolation.worktree.toString(),
				trustedParent: workspaceFolder.toString(),
			}],
			providerCalls: [worktreeIsolation.worktree.toString()],
			sessionStateProject: {
				uri: workspaceFolder.toString(),
				displayName: 'project',
			},
			summaryProject: {
				uri: workspaceFolder.toString(),
				displayName: 'project',
			},
			workingDirectories: [worktreeIsolation.worktree.toString()],
			projectNotifications: [{
				uri: workspaceFolder.toString(),
				displayName: 'project',
			}],
			isolation: 'worktree',
			branch: 'main',
			persistedConfig: {
				[SessionConfigKey.Isolation]: 'worktree',
				[SessionConfigKey.Branch]: 'main',
			},
			outcomeNotifications: [{
				content: 'Workspace changed to a new worktree of project',
				meta: {
					kind: AgentSystemNotificationKind.WorkspaceTransition,
					severity: undefined,
					workspaceKind: AgentSystemNotificationWorkspaceKind.Worktree,
					workspaceName: 'project',
					fusionStatus: undefined,
				},
			}],
			continuationText: `The current session is now attached to ${worktreeIsolation.worktree.fsPath} in an isolated worktree. Continue the user's original task in this workspace. Do not request another session or workspace conversion.`,
		});
	});

	test('sets the project when the selected workspace is an existing worktree', async () => {
		const repository = URI.file('/workspace/project');
		const worktree = URI.file('/workspace/project.worktrees/existing-feature');
		const worktreeIsolation = new TestWorktreeIsolation(worktree, repository);
		const harness = createHarness(worktreeIsolation);
		harness.agent.setWorkingDirectory = async () => { };
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', worktree, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			externalProjectRequests: worktreeIsolation.externalProjectRequests.map(uri => uri.toString()),
			createdWorktrees: worktreeIsolation.createdWorktrees,
			project: harness.stateManager.getSessionSummary(harness.session.toString())?.project,
			workingDirectories: state?.workingDirectories,
			// The worktree's recorded base branch is session state: what Branch Changes and reviews read.
			baseBranch: await harness.stateStore.readBaseBranchWithoutImport(harness.session, undefined),
		}, {
			externalProjectRequests: [worktree.toString()],
			createdWorktrees: [],
			project: {
				uri: repository.toString(),
				displayName: 'project',
			},
			workingDirectories: [worktree.toString()],
			baseBranch: 'main',
		});
	});

	for (const isolation of [false, true]) {
		test(`quick-chat attachment preserves live and persisted settings with isolation=${isolation}`, async () => {
			const harness = createHarness(new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/task')));
			harness.agent.setWorkingDirectory = async () => { };
			const values = {
				[SessionConfigKey.AutoApprove]: 'assisted',
				[SessionConfigKey.Mode]: 'autopilot',
				[SessionConfigKey.WorktreeIncludeFiles]: ['.env'],
			};
			setSessionConfig(harness, values);
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), isolation, 'client');
			completeTurn(harness.stateManager, harness.chat);
			await updateSessionWorkspace(harness);
			const expected = { ...values, isolation: isolation ? 'worktree' : 'folder', ...(isolation ? { branch: 'main' } : {}) };
			assert.deepStrictEqual({
				live: harness.stateManager.getSessionState(harness.session.toString())?.config?.values,
				persisted: JSON.parse((await harness.database.getMetadata('configValues'))!),
				continuations: harness.continuations.length,
			}, { live: expected, persisted: expected, continuations: 1 });
		});
	}

	test('does not request workspace trust in Allow All mode', async () => {
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => false);
		const workspaceFolder = URI.file('/workspace/project');
		harness.agent.setWorkingDirectory = async () => { };
		setSessionConfig(harness, { [SessionConfigKey.AutoApprove]: 'autoApprove' });
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		assert.deepStrictEqual({
			trustRequests: harness.trustRequests,
			workingDirectories: harness.stateManager.getSessionState(harness.session.toString())?.workingDirectories,
		}, {
			trustRequests: [],
			workingDirectories: [workspaceFolder.toString()],
		});
	});

	test('requests workspace trust by the converting chat\'s own approvals', async () => {
		// A workspace-less session converts as a whole; a folder session changes only the chat's workspace.
		const run = async (folderSession: boolean, session: string, chat: string) => {
			const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true);
			harness.agent.setWorkingDirectory = async () => { };
			if (folderSession) {
				makeFolderSession(harness);
				completePriorTurn(harness.stateManager, harness.chat);
			}
			setSessionConfig(harness, { ...harness.stateManager.getSessionState(harness.session.toString())?.config?.values, [SessionConfigKey.AutoApprove]: session });
			harness.configurationService.updateChatConfig({ session: harness.session.toString(), chat: harness.chat.toString() }, { [SessionConfigKey.AutoApprove]: chat });
			await changeWorkspaceViaTool(harness, harness.chat, URI.file('/workspace/project'));
			return harness.trustRequests.length;
		};

		assert.deepStrictEqual({
			chatAllowsAll: [await run(false, 'default', 'autoApprove'), await run(true, 'default', 'autoApprove')],
			sessionAllowsAll: [await run(false, 'autoApprove', 'default'), await run(true, 'autoApprove', 'default')],
		}, { chatAllowsAll: [0, 0], sessionAllowsAll: [1, 1] });
	});

	test('does not request workspace, repository, or worktree trust when global auto-approve is enabled', async () => {
		const workspaceFolder = URI.file('/workspace/project/packages/app');
		const repository = URI.file('/workspace/project');
		const worktreeIsolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/implement-feature'), repository);
		const harness = createHarness(worktreeIsolation, async () => false);
		harness.agent.setWorkingDirectory = async () => { };
		harness.configurationService.updateRootConfig({ [AgentHostGlobalAutoApproveEnabledConfigKey]: true });
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, true, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		assert.deepStrictEqual({
			trustRequests: harness.trustRequests,
			createdWorktrees: worktreeIsolation.createdWorktrees,
			workingDirectories: harness.stateManager.getSessionState(harness.session.toString())?.workingDirectories,
		}, {
			trustRequests: [],
			createdWorktrees: [worktreeIsolation.worktree],
			workingDirectories: [worktreeIsolation.worktree.toString()],
		});
	});

	for (const globalAutoApprove of [false, true]) {
		test(`requires workspace trust under managed approval restrictions (global auto-approve: ${globalAutoApprove})`, async () => {
			const workspaceFolder = URI.file('/workspace/project');
			const isolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/feature'), workspaceFolder);
			const harness = createHarness(isolation, async () => false);
			setSessionConfig(harness, { [SessionConfigKey.AutoApprove]: 'default' });
			harness.configurationService.updateChatConfig({ session: harness.session.toString(), chat: harness.chat.toString() }, { [SessionConfigKey.AutoApprove]: 'autoApprove' });
			harness.configurationService.updateRootConfig({
				[AgentHostAutoApprovePolicyRestrictedConfigKey]: true,
				[AgentHostGlobalAutoApproveEnabledConfigKey]: globalAutoApprove,
			});
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, true, 'client-1');
			completeTurn(harness.stateManager, harness.chat);

			await updateSessionWorkspace(harness);

			assert.deepStrictEqual({
				trustRequests: harness.trustRequests,
				createdWorktrees: isolation.createdWorktrees,
			}, {
				trustRequests: [{ clientId: 'client-1', workspace: workspaceFolder.toString() }],
				createdWorktrees: [],
			});
		});
	}

	test('uses the host approval report for workspace trust', async () => {
		const workspaceFolder = URI.file('/workspace/project');
		const schema = platformSessionSchema.toProtocol();
		const trustRequests: ReturnType<typeof createHarness>['trustRequests'][] = [];
		for (const [availableApprovalModes, effectiveApprovalMode] of [
			[['default'], 'default'],
			[['default', 'autoApprove'], 'autoApprove'],
		] as const) {
			const harness = createHarness();
			harness.agent.setWorkingDirectory = async () => { };
			harness.configurationService.updateRootConfig({ [AgentHostGlobalAutoApproveEnabledConfigKey]: true });
			harness.stateManager.setSessionConfig(harness.session.toString(), {
				schema: {
					...schema,
					properties: {
						...schema.properties,
						availableApprovalModes: { type: 'array', title: 'Available', readOnly: true },
						effectiveApprovalMode: { type: 'string', title: 'Effective', readOnly: true },
					},
				},
				values: { autoApprove: 'autoApprove', availableApprovalModes, effectiveApprovalMode },
			});

			await changeWorkspaceViaTool(harness, harness.chat, workspaceFolder);
			trustRequests.push(harness.trustRequests);
		}

		assert.deepStrictEqual(trustRequests, [
			[{ clientId: 'client', workspace: workspaceFolder.toString() }],
			[],
		]);
	});

	test('still requests workspace trust outside Allow All mode', async () => {
		const trustRequests: ReturnType<typeof createHarness>['trustRequests'][] = [];
		for (const values of [
			{ [SessionConfigKey.AutoApprove]: 'default' },
			{ [SessionConfigKey.AutoApprove]: 'assisted' },
			{ [SessionConfigKey.AutoApprove]: 'default', [SessionConfigKey.Mode]: 'autopilot' },
		]) {
			const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => false);
			setSessionConfig(harness, values);
			startTurn(harness.stateManager, harness.chat);
			harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
			completeTurn(harness.stateManager, harness.chat);

			await updateSessionWorkspace(harness);
			trustRequests.push(harness.trustRequests);
		}

		assert.deepStrictEqual(trustRequests, [
			[{ clientId: 'client-1', workspace: 'file:///workspace/project' }],
			[{ clientId: 'client-1', workspace: 'file:///workspace/project' }],
			[{ clientId: 'client-1', workspace: 'file:///workspace/project' }],
		]);
	});

	test('keeps the session workspace-less when workspace trust is declined', async () => {
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => false);
		const workspaceFolder = URI.file('/workspace/project');
		const providerCalls: string[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async (_chat, _context, workingDirectory) => {
			providerCalls.push(workingDirectory.toString());
		};
		startTurn(harness.stateManager, harness.chat);
		await harness.database.setMetadata(AH_META_WORKSPACELESS_DB_KEY, 'true');
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			trustRequests: harness.trustRequests,
			providerCalls,
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			persistedWorkspaceless: await harness.database.getMetadata(AH_META_WORKSPACELESS_DB_KEY),
			persistedTransitions: [...(await harness.database.getTurnWorkspaceTransitions()).values()],
			continuation: harness.continuations.map(entry => ({
				label: readMessageSystemInitiatedLabel(entry.message),
				text: entry.message.text,
			})),
		}, {
			trustRequests: [{
				clientId: 'client-1',
				workspace: 'file:///workspace/project',
			}],
			providerCalls: [],
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			persistedWorkspaceless: 'true',
			persistedTransitions: [],
			continuation: [{
				label: 'Workspace Setup Failed',
				text: `The requested workspace setup did not complete successfully: Workspace trust was not granted for '${workspaceFolder.fsPath}'. Do not run the user's task. Tell the user that workspace setup failed and include this error.`,
			}],
		});
	});

	test('does not create a worktree when trust for it is declined', async () => {
		const worktreeIsolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/implement-feature'));
		let trustRequestCount = 0;
		const harness = createHarness(worktreeIsolation, async () => ++trustRequestCount === 1);
		const providerCalls: string[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async (_chat, _context, workingDirectory) => {
			providerCalls.push(workingDirectory.toString());
		};
		startTurn(harness.stateManager, harness.chat);
		await harness.database.setMetadata(AH_META_WORKSPACELESS_DB_KEY, 'true');
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), true, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			trustRequests: harness.trustRequests,
			providerCalls,
			createdWorktrees: worktreeIsolation.createdWorktrees,
			removedWorktrees: worktreeIsolation.removedWorktrees,
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
		}, {
			trustRequests: [{
				clientId: 'client-1',
				workspace: 'file:///workspace/project',
			}, {
				clientId: 'client-1',
				workspace: worktreeIsolation.worktree.toString(),
				trustedParent: 'file:///workspace/project',
			}],
			providerCalls: [],
			createdWorktrees: [],
			removedWorktrees: [],
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
		});
	});

	test('trusts the repository root before creating an isolated worktree', async () => {
		const repository = URI.file('/workspace/project');
		const worktreeIsolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/implement-feature'), repository);
		const harness = createHarness(worktreeIsolation);
		const workspaceFolder = URI.file('/workspace/project/packages/app');
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspaceFolder, true, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		assert.deepStrictEqual({
			trustRequests: harness.trustRequests,
			createdWorktrees: worktreeIsolation.createdWorktrees,
		}, {
			trustRequests: [{
				clientId: 'client-1',
				workspace: workspaceFolder.toString(),
			}, {
				clientId: 'client-1',
				workspace: repository.toString(),
			}, {
				clientId: 'client-1',
				workspace: worktreeIsolation.worktree.toString(),
				trustedParent: repository.toString(),
			}],
			createdWorktrees: [worktreeIsolation.worktree],
		});
	});

	test('removes a newly created worktree when provider mutation fails', async () => {
		const worktreeIsolation = new TestWorktreeIsolation(URI.file('/workspace/project.worktrees/implement-feature'));
		const harness = createHarness(worktreeIsolation);
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => {
			throw new Error('provider failed');
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), true, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			removedWorktrees: worktreeIsolation.removedWorktrees.map(entry => ({
				repositoryRoot: entry.repositoryRoot.toString(),
				worktree: entry.worktree.toString(),
			})),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			continuationText: harness.continuations[0]?.message.text,
		}, {
			removedWorktrees: [{
				repositoryRoot: 'file:///workspace/project',
				worktree: worktreeIsolation.worktree.toString(),
			}],
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			continuationText: 'The requested workspace setup did not complete successfully: provider failed. Do not run the user\'s task. Tell the user that workspace setup failed and include this error.',
		});
	});

	test('keeps the session workspace-less and continues with a visible failure explanation request', async () => {
		const harness = createHarness();
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => {
			throw new Error('provider failed');
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		const activeTurn = harness.stateManager.getChatState(harness.chat.toString())?.activeTurn;
		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			continuationHidden: harness.continuations[0] ? isMessageHiddenFromTranscript(harness.continuations[0].message) : undefined,
			continuationRequestHidden: harness.continuations[0] ? isMessageRequestHiddenFromTranscript(harness.continuations[0].message) : undefined,
			continuationLabel: harness.continuations[0] ? readMessageSystemInitiatedLabel(harness.continuations[0].message) : undefined,
			continuationOrigin: harness.continuations[0]?.message.origin.kind,
			continuationText: harness.continuations[0]?.message.text,
			deferredRequestHidden: activeTurn ? isMessageRequestHiddenFromTranscript(activeTurn.message) : undefined,
			deferredRequestIsWorkspaceContinuation: activeTurn ? isAgentWorkspaceContinuationMessage(activeTurn.message) : undefined,
			resumedTurnIsHostNotice: activeTurn ? isHostNoticeTurn(activeTurn) : undefined,
			outcomeNotifications: activeTurn?.responseParts.flatMap(part => part.kind === ResponsePartKind.SystemNotification ? [{
				content: part.content,
				kind: readAgentSystemNotificationMeta(part).kind,
			}] : []),
		}, {
			pending: false,
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			continuationHidden: false,
			continuationRequestHidden: false,
			continuationLabel: 'Workspace Setup Failed',
			continuationOrigin: MessageKind.SystemNotification,
			continuationText: 'The requested workspace setup did not complete successfully: provider failed. Do not run the user\'s task. Tell the user that workspace setup failed and include this error.',
			deferredRequestHidden: true,
			deferredRequestIsWorkspaceContinuation: true,
			resumedTurnIsHostNotice: false,
			outcomeNotifications: [{
				content: 'Workspace Setup Failed',
				kind: undefined,
			}],
		});
	});

	test('adopts an irreversible provider directory before reporting an alignment failure', async () => {
		const harness = createHarness();
		const authoritative = URI.file('/workspace/authoritative');
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => {
			throw new AgentWorkingDirectoryChangedError(authoritative, 'SDK returned a different directory');
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/requested'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			persistedWorkspaceless: await harness.database.getMetadata(AH_META_WORKSPACELESS_DB_KEY),
			continuationText: harness.continuations[0]?.message.text,
			failedContinuations: harness.failedContinuations,
		}, {
			workingDirectories: ['file:///workspace/authoritative'],
			workspaceless: false,
			persistedWorkspaceless: 'false',
			continuationText: `The requested workspace setup did not complete successfully: The workspace changed to '${authoritative.fsPath}', but conversion did not complete cleanly: SDK returned a different directory. Do not run the user's task. Tell the user that workspace setup failed and include this error.`,
			failedContinuations: [],
		});
	});

	test('disposes the provider without continuing when its authoritative directory is not trusted', async () => {
		let trustRequestCount = 0;
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => ++trustRequestCount === 1);
		const authoritative = URI.file('/workspace/authoritative');
		const disposedChats: { session: string; chat: string }[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => {
			throw new AgentWorkingDirectoryChangedError(authoritative, 'SDK returned a different directory');
		};
		harness.agent.disposeChat = async (session, chat) => {
			disposedChats.push({ session: session.toString(), chat: chat.toString() });
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/requested'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		const endedTurn = harness.stateManager.getChatState(harness.chat.toString())?.turns.at(-1);
		assert.deepStrictEqual({
			trustRequests: harness.trustRequests,
			disposedChats,
			pending: harness.service.isPending(harness.chat.toString()),
			persistedQuarantine: await harness.database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			continuations: harness.continuations,
			failedContinuations: harness.failedContinuations,
			activity: harness.stateManager.getChatState(harness.chat.toString())?.activity,
			activeTurnId: harness.stateManager.getActiveTurnId(harness.chat.toString()),
			outcomeNotifications: endedTurn?.responseParts.flatMap(part => part.kind === ResponsePartKind.SystemNotification ? [part.content] : []),
		}, {
			trustRequests: [{
				clientId: 'client-1',
				workspace: 'file:///workspace/requested',
			}, {
				clientId: 'client-1',
				workspace: authoritative.toString(),
			}],
			disposedChats: [{
				session: harness.session.toString(),
				chat: harness.chat.toString(),
			}],
			pending: true,
			persistedQuarantine: 'true',
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			continuations: [],
			failedContinuations: [{
				chat: harness.chat.toString(),
				error: {
					errorType: 'workspaceConversionFailed',
					message: `The provider changed to an untrusted working directory and was disposed: Workspace trust was not granted for '${authoritative.fsPath}'`,
				},
				turnId: 'continuation-1',
			}],
			activity: undefined,
			activeTurnId: undefined,
			outcomeNotifications: ['Workspace Setup Failed'],
		});
	});

	test('does not continue a setup turn that the user cancelled during conversion', async () => {
		const database = new GatedConversionDatabase();
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, database);
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		completePriorTurn(harness.stateManager, harness.chat);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		const conversion = updateSessionWorkspace(harness);
		await database.writeStarted.p;
		harness.stateManager.dispatchServerAction(harness.chat.toString(), {
			type: ActionType.ChatTurnCancelled,
			turnId: 'continuation-1',
			duration: 1,
		});
		database.releaseWrite.complete();
		await conversion;

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			hasWorkspaceTransitions: readSessionHasWorkspaceTransitions(state?._meta),
			persistedTransitions: [...(await harness.database.getTurnWorkspaceTransitions()).entries()],
			persistedHasWorkspaceTransitions: await harness.database.getMetadata(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY),
			continuations: harness.continuations,
			failedContinuations: harness.failedContinuations,
			activity: harness.stateManager.getChatState(harness.chat.toString())?.activity,
			activeTurnId: harness.stateManager.getActiveTurnId(harness.chat.toString()),
		}, {
			workingDirectories: ['file:///workspace/project'],
			workspaceless: false,
			hasWorkspaceTransitions: false,
			persistedTransitions: [],
			persistedHasWorkspaceTransitions: undefined,
			continuations: [],
			failedContinuations: [],
			activity: undefined,
			activeTurnId: undefined,
		});
	});

	test('durably quarantines the session when an untrusted provider cannot be disposed', async () => {
		let trustRequestCount = 0;
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => ++trustRequestCount === 1);
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => {
			throw new AgentWorkingDirectoryChangedError(URI.file('/workspace/authoritative'), 'SDK returned a different directory');
		};
		harness.agent.disposeChat = async () => {
			throw new Error('dispose failed');
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/requested'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			persistedQuarantine: await harness.database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
			continuations: harness.continuations,
		}, {
			pending: true,
			persistedQuarantine: 'true',
			continuations: [],
		});
	});

	test('persists the quarantine in central state and its mirror', async () => {
		class FailingConversionDatabase extends TestSessionDatabase {
			override async setWorkspaceConversion(): Promise<void> {
				throw new Error('transition write failed');
			}
		}
		const database = new FailingConversionDatabase();
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, database);
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		const sessionUri = harness.session;
		await harness.stateStore.load(sessionUri);
		completePriorTurn(harness.stateManager, harness.chat);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);
		await harness.stateStore.whenIdle(undefined);

		assert.deepStrictEqual({
			central: harness.stateStore.legacyMetadata(sessionUri, [AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY]).values[AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY],
			mirror: await database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
		}, { central: 'true', mirror: 'true' });
	});

	test('atomically persists conversion metadata or quarantines before publishing state', async () => {
		class FailingConversionDatabase extends TestSessionDatabase {
			override async setWorkspaceConversion(): Promise<void> {
				throw new Error('transition write failed');
			}
		}
		const database = new FailingConversionDatabase();
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, database);
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		completePriorTurn(harness.stateManager, harness.chat);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			persistedQuarantine: await database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
			persistedWorkspaceless: await database.getMetadata(AH_META_WORKSPACELESS_DB_KEY),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			persistedTransitions: [...(await database.getTurnWorkspaceTransitions()).entries()],
			persistedHasWorkspaceTransitions: await database.getMetadata(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY),
			continuations: harness.continuations,
		}, {
			pending: true,
			persistedQuarantine: 'true',
			persistedWorkspaceless: undefined,
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			persistedTransitions: [],
			persistedHasWorkspaceTransitions: undefined,
			continuations: [],
		});
	});

	test('keeps the session quarantined in memory when durable quarantine persistence fails', async () => {
		class FailingQuarantineDatabase extends TestSessionDatabase {
			override async setWorkspaceConversion(): Promise<void> {
				throw new Error('atomic commit failed');
			}

			override async applyMetadataChanges(set: Readonly<Record<string, string>>, remove: readonly string[]): Promise<void> {
				if (set[AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY]) {
					throw new Error('quarantine persistence failed');
				}
				await super.applyMetadataChanges(set, remove);
			}
		}
		const database = new FailingQuarantineDatabase();
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, database);
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		completePriorTurn(harness.stateManager, harness.chat);
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			persistedQuarantine: await database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			continuations: harness.continuations,
		}, {
			pending: true,
			persistedQuarantine: undefined,
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			continuations: [],
		});
	});

	test('does not mutate the provider when the session is archived before conversion starts', async () => {
		const harness = createHarness();
		const providerCalls: string[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async (_chat, _session, workingDirectory) => {
			providerCalls.push(workingDirectory.toString());
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionIsArchivedChanged,
			isArchived: true,
		});
		completeTurn(harness.stateManager, harness.chat);

		await updateSessionWorkspace(harness);

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			archived: state ? (state.status & SessionStatus.IsArchived) === SessionStatus.IsArchived : undefined,
			pending: harness.service.isPending(harness.chat.toString()),
			providerCalls,
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			continuationText: harness.continuations[0]?.message.text,
		}, {
			archived: true,
			pending: false,
			providerCalls: [],
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			continuationText: 'The requested workspace setup did not complete successfully: An archived session cannot be converted to a workspace session. Do not run the user\'s task. Tell the user that workspace setup failed and include this error.',
		});
	});

	test('converting a workspace-less session records the new folder as the launch folder of every non-tool chat', async () => {
		const harness = createHarness();
		const defaultChat = buildDefaultChatUri(harness.session.toString());
		const peer = buildChatUri(harness.session, 'peer');
		const tool = buildChatUri(harness.session, 'tool');
		harness.stateManager.addChat(harness.session.toString(), peer, creationTimeChatStorageResource(harness.session.toString(), peer, defaultChat));
		harness.stateManager.addChat(harness.session.toString(), tool, creationTimeChatStorageResource(harness.session.toString(), tool, defaultChat), {
			origin: { kind: ChatOriginKind.Tool, chat: harness.chat.toString(), toolCallId: 'tool' },
			interactivity: ChatInteractivity.ReadOnly,
		});
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		const workspace = URI.file('/workspace/project');
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', workspace, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);
		const dispatched: string[] = [];
		disposables.add(harness.stateManager.onDidEmitEnvelope(envelope => dispatched.push(envelope.action.type)));

		await updateSessionWorkspace(harness);

		const snapshot = await harness.stateStore.load(harness.session);
		assert.deepStrictEqual({
			launch: Object.fromEntries([harness.chat.toString(), peer, tool].map(chat => [chat, snapshot.chats.get(chat)?.launchWorkingDirectories])),
			chatDispatches: dispatched.filter(type => type === ActionType.ChatWorkingDirectorySet || type === ActionType.SessionChatUpdated),
		}, {
			launch: {
				[harness.chat.toString()]: [workspace.toString()],
				[peer]: [workspace.toString()],
				[tool]: undefined,
			},
			chatDispatches: [ActionType.SessionChatUpdated],
		});
	});

	test('quarantines without publishing when session state changes during conversion metadata persistence', async () => {
		const database = new GatedConversionDatabase();
		const repository = URI.file('/workspace/project');
		const worktree = URI.file('/workspace/project.worktrees/existing-feature');
		const worktreeIsolation = new TestWorktreeIsolation(worktree, repository);
		const harness = createHarness(worktreeIsolation, async () => true, database);
		const disposedChats: { session: string; chat: string }[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		harness.agent.disposeChat = async (session, chat) => {
			disposedChats.push({ session: session.toString(), chat: chat.toString() });
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', worktree, false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		const conversion = updateSessionWorkspace(harness);
		await database.writeStarted.p;
		const replacement = URI.file('/workspace/other');
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionWorkingDirectoryReplaced,
			directory: harness.scratch.toString(),
			replacement: replacement.toString(),
		});
		database.releaseWrite.complete();
		await conversion;

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			conversionMetadata: database.conversionMetadata,
			pending: harness.service.isPending(harness.chat.toString()),
			persistedQuarantine: await database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
			project: harness.stateManager.getSessionSummary(harness.session.toString())?.project,
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			disposedChats,
			continuations: harness.continuations,
		}, {
			conversionMetadata: [{
				[AH_META_WORKSPACELESS_DB_KEY]: 'false',
				[WORKTREE_META_REPOSITORY_ROOT]: repository.toString(),
				[META_DIFF_BASE_BRANCH]: 'main',
			}],
			pending: true,
			persistedQuarantine: 'true',
			project: undefined,
			workingDirectories: [replacement.toString()],
			workspaceless: true,
			disposedChats: [{
				session: harness.session.toString(),
				chat: harness.chat.toString(),
			}],
			continuations: [],
		});
	});

	test('quarantines without publishing when the session is archived during conversion metadata persistence', async () => {
		const database = new GatedConversionDatabase();
		const harness = createHarness(new NullAgentHostWorktreeIsolation(), async () => true, database);
		const disposedChats: { session: string; chat: string }[] = [];
		const provider: IAgent = harness.agent;
		provider.setWorkingDirectory = async () => { };
		harness.agent.disposeChat = async (session, chat) => {
			disposedChats.push({ session: session.toString(), chat: chat.toString() });
		};
		startTurn(harness.stateManager, harness.chat);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		completeTurn(harness.stateManager, harness.chat);

		const conversion = updateSessionWorkspace(harness);
		await database.writeStarted.p;
		harness.stateManager.dispatchServerAction(harness.session.toString(), {
			type: ActionType.SessionIsArchivedChanged,
			isArchived: true,
		});
		database.releaseWrite.complete();
		await conversion;

		const state = harness.stateManager.getSessionState(harness.session.toString());
		assert.deepStrictEqual({
			archived: state ? (state.status & SessionStatus.IsArchived) === SessionStatus.IsArchived : undefined,
			pending: harness.service.isPending(harness.chat.toString()),
			persistedQuarantine: await database.getMetadata(AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY),
			workingDirectories: state?.workingDirectories,
			workspaceless: readSessionWorkspaceless(state?._meta),
			disposedChats,
			continuations: harness.continuations,
		}, {
			archived: true,
			pending: true,
			persistedQuarantine: 'true',
			workingDirectories: [harness.scratch.toString()],
			workspaceless: true,
			disposedChats: [{
				session: harness.session.toString(),
				chat: harness.chat.toString(),
			}],
			continuations: [],
		});
	});

	test('rejects invalid requests and clears cancelled conversions', async () => {
		const harness = createHarness();
		startTurn(harness.stateManager, harness.chat);

		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'other-turn', URI.file('/workspace/project'), false, 'client-1'), /active turn/);
		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.parse('vscode-remote://host/workspace/project'), false, 'client-1'), /absolute local path or file URI/);
		harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/project'), false, 'client-1');
		assert.throws(() => harness.service.requestSessionWorkspaceUpdate(harness.chat, 'turn-1', URI.file('/workspace/other'), false, 'client-1'), /already pending/);
		completeTurn(harness.stateManager, harness.chat);

		harness.service.cancel(harness.chat.toString(), 'turn-1');

		assert.deepStrictEqual({
			pending: harness.service.isPending(harness.chat.toString()),
			continuations: harness.continuations,
			deferredContinuations: harness.deferredContinuations,
		}, {
			pending: false,
			continuations: [],
			deferredContinuations: [],
		});
	});
});
