/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { captureCredentialSource, type IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { AhpErrorCodes } from '../../common/state/sessionProtocol.js';
import { AgentHostAuthenticationScope } from '../../node/agentHostAuthenticationScope.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { BrandedService, IConstructorSignature } from '../../../instantiation/common/instantiation.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { CapturingTelemetryService } from '../../../telemetry/test/common/testTelemetryService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../common/agentHostCheckpointService.js';
import { IAgentHostChangesetService } from '../../common/agentHostChangesetService.js';
import { IAgentEditAttributionService, NullAgentEditAttributionService } from '../../common/fileEditAttribution.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IDiffComputeService } from '../../common/diffComputeService.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';
import { AgentHostLaunchKind, createUnknownAgentHostClientTelemetryContext, type IAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { createChatMementoKey, createSessionMementoKey, IAgentHostChatContributions, type IAgentHostChatContribution, type IAgentHostChatContributionContext, type IAgentHostChatContributionHost, type IHydrationContext, type IIncomingRequest, type IAppliedClientAction, type IDispatchedAction, type IOutgoingTurn, type IOutgoingTurnContributionResult, type IRestoredChat, type ITurnEnd, type IncomingRequestDisposition } from '../../common/agentHostChatContributionsService.js';
import { AgentHostArtifactIntegrationsConfigKey, AgentHostArtifactToolsConfigKey, AgentHostMarkdownPlanRichLinksEnabledConfigKey, AgentHostWorkspaceSnapshotEnabledConfigKey, type ISchema, type SchemaDefinition, type SchemaValue } from '../../common/agentHostSchema.js';
import { createEditorInlineChatInstruction, type IChatSurfaceMeta, withChatSurfaceMeta } from '../../common/meta/agentChatSurfaceMeta.js';
import { readAgentMessageDelegationMeta, toAgentMessageDelegationMeta } from '../../common/meta/agentMessageDelegationMeta.js';
import { readSessionSandboxState, withSessionSandboxState } from '../../common/meta/agentSandboxStateMeta.js';
import { SendRemoteMessageToolReferenceName, withRemoteSessionOrigin } from '../../common/meta/agentRemoteSessionMeta.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { SessionServerToolName } from '../../common/serverToolNames.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { AgentHostDatabase } from '../../node/agentHostDatabase.js';
import { AH_CHAT_CONFIG_VALUES_DB_KEY, AH_CHAT_MODIFIED_TIME_DB_KEY } from '../../node/agentHostChatRowStore.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import { gitHubPullRequestArtifactWorkspaceSettingsKey } from '../../common/githubPullRequestArtifact.js';
import { toToolCallMeta } from '../../common/meta/agentToolCallMeta.js';
import { ChatOriginKind, MessageAttachmentKind } from '../../common/state/protocol/state.js';
import { AH_META_AUTO_ARCHIVED_AT_DB_KEY, AH_META_IS_ARCHIVED_DB_KEY, AH_META_IS_READ_DB_KEY, buildChatUri, buildDefaultChatUri, buildSubagentChatUri, ChatInteractivity, MessageKind, PendingMessageKind, ResponsePartKind, SessionStatus, ToolCallConfirmationReason, ToolCallStatus, TurnState, withSessionExternal, type ISessionGitHubState, type Message, type PendingMessage, type ResponsePart, type Turn } from '../../common/state/sessionState.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostClientConnectionService, IAgentHostClientConnectionService } from '../../node/agentHostClientConnectionService.js';
import { AgentHostChatContributions } from '../../node/agentHostChatContributionsService.js';
import { AgentHostPeerChatStore, IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { createTestAgentHostProviderService } from './testAgentHostProviderService.js';
import { IAgentHostSessionTitleController, type AutomaticTitleGenerationStrategy } from '../../node/agentHostSessionTitleController.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentHostArtifactEventService, IAgentHostArtifactEventService } from '../../node/artifactIntegrations/agentHostArtifactRuntime.js';
import { AgentHostArtifactIntegrationDirectory, IAgentHostArtifactIntegrationDirectory } from '../../node/artifactIntegrations/agentHostArtifactIntegrationDirectory.js';
import { ArtifactIntegrationRegistry } from '../../../artifactIntegrations/common/artifactIntegrationRegistry.js';
import { IAgentHostTerminalManager } from '../../node/agentHostTerminalManager.js';
import { AgentHostLocalTurns, IAgentHostLocalTurns } from '../../node/agentHostLocalTurns.js';
import { AgentHostTelemetryReporter, IAgentHostTelemetryReporter } from '../../node/agentHostTelemetryReporter.js';
import { AgentHostToolCallTracker, IAgentHostToolCallTracker } from '../../node/agentHostToolCallTracker.js';
import { IFolderIsolationService } from '../../node/chatContributions/folderIsolation/folderIsolation.js';
import { AgentHostTurnTracker, IAgentHostTurnTracker } from '../../node/agentHostTurnTracker.js';
import { AgentHostLocalCommands, IAgentHostLocalCommands } from '../../node/localCommands/localChatCommand.js';
import { registerBuiltInChatContributions } from '../../node/chatContributions/builtInChatContributions.js';
import { IAgentServiceNextActionPrediction } from '../../node/agentServiceNextActionPrediction.js';
import { withNextActionSuggestion } from '../../common/meta/agentNextActionPredictionMeta.js';
import { NextActionPredictionContribution } from '../../node/chatContributions/nextActionPrediction/nextActionPredictionContribution.js';
import { nullNextActionPrediction } from './agentServiceTestUtils.js';
import { IAgentHostPullRequestAutopilotService } from '../../node/agentHostPullRequestAutopilot.js';
import { nullPullRequestAutopilotService } from './pullRequestAutopilotTestUtils.js';
import { AgentHostChatInputService, IAgentHostChatInputService } from '../../node/agentHostChatInputService.js';
import { AgentHostAuthenticationService, IAgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import { AgentHostSubscriptionService } from '../../node/agentHostSubscriptionService.js';
import { AgentSessionRegistry, IAgentSessionRegistry } from '../../node/agentSessionRegistry.js';
import { AdditionalWorktreeLifecycleService, IAdditionalWorktreeLifecycleService } from '../../node/chatContributions/additionalWorktreeLifecycle/additionalWorktreeLifecycleService.js';
import { IAgentHostWorktreeCleanupService } from '../../node/agentHostWorktreeCleanupService.js';
import type { IWorktreeRemovalRequest } from '../../node/agentHostWorktreeRemovalDatabase.js';
import { ChatArchiveContribution } from '../../node/chatContributions/chatArchive/chatArchiveContribution.js';
import { ChatReadContribution } from '../../node/chatContributions/chatRead/chatReadContribution.js';
import { LocalCommandContribution } from '../../node/chatContributions/localCommand/localCommandContribution.js';
import { MarkUnreadContribution } from '../../node/chatContributions/markUnread/markUnreadContribution.js';
import { QueueDrainContribution } from '../../node/chatContributions/queueDrain/queueDrainContribution.js';
import { ISessionWorkspaceConversionService } from '../../node/chatContributions/sessionWorkspaceConversion/sessionWorkspaceConversionService.js';
import { IAgentHostScheduledChatMoves } from '../../node/chatContributions/scheduledChatMoves/scheduledChatMovesService.js';
import { IAgentHostResumeAfterRestart } from '../../node/chatContributions/resumeAfterRestart/resumeAfterRestartService.js';
import { IAgentHostArchivedChatWorkspaceService } from '../../node/chatContributions/chatArchive/archivedChatWorkspaceService.js';
import { SessionWorkspaceConversionContribution } from '../../node/chatContributions/sessionWorkspaceConversion/sessionWorkspaceConversionContribution.js';
import { SessionTitleContribution } from '../../node/chatContributions/sessionTitle/sessionTitleContribution.js';
import { SideChatContribution } from '../../node/chatContributions/sideChat/sideChatContribution.js';
import { TurnDelegationContribution } from '../../node/chatContributions/turnDelegation/turnDelegationContribution.js';
import { injectSideChatContext } from '../../node/chatContributions/sideChat/sideChatContext.js';
import { createArtifactIntegrationsInstruction } from '../../node/shared/artifactIntegrationServerTools.js';
import { constObservable } from '../../../../base/common/observable.js';
import { AGENT_HOST_TITLE_SOURCE_USER, customChatTitleMetadataKey, customChatTitleSourceMetadataKey, SESSION_CUSTOM_TITLE_KEY, SESSION_CUSTOM_TITLE_SOURCE_KEY } from '../../node/shared/persistSessionMetadata.js';
import { ADDITIONAL_WORKTREES_METADATA_KEY, writeSessionAdditionalWorktrees } from '../../node/shared/sessionAdditionalWorktrees.js';
import { buildWorktreeAnnouncementText, buildWorktreeGitLfsNotification, detachedWorktreeRecordUri, IAgentHostWorktreeIsolation, type IWorktreeMetadata, NullAgentHostWorktreeIsolation, prependAnnouncementToFirstTurn } from '../../node/shared/worktreeIsolation.js';
import { gitLfsPointerFilesInstruction } from '../../node/chatContributions/worktreeGitLfs/worktreeGitLfsContribution.js';
import { createNoopGitService, createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';
import { createLegacyChatMetadataPersistence, createTestSessionStateStore, seedSessionAdditionalWorktrees, createTestChatRows } from './chatMetadataTestHelpers.js';
import { MockAgent } from './mockAgent.js';
import { TestAgentHostTerminalManager } from './testAgentHostTerminalManager.js';
import '../../node/localCommands/localChatCommands.contribution.js';
import { createLiveChatOwnership, createTestChatOwnershipService, noOlderBuildCopyParticipant } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';

let calls: string[] = [];
let envelopeRejectionReasons: (string | undefined)[] = [];

abstract class TestContribution extends Disposable implements IAgentHostChatContribution {
	constructor(protected readonly _context: IAgentHostChatContributionContext, ..._services: BrandedService[]) {
		super();
	}
}

class RecordingTitleController implements IAgentHostSessionTitleController {
	declare readonly _serviceBrand: undefined;

	constructor(
		private readonly _observed: string[] | undefined,
		private readonly _sessionTitleInstruction: string | undefined,
	) { }

	readonly seededTitles: string[] = [];
	readonly provisionalTitles: string[] = [];
	readonly renamedTitles: { channel: string; chatChannel: string | undefined }[] = [];
	readonly refinedTitles: { channel: string; chatChannel: string | undefined; successful: boolean }[] = [];

	readonly titleGenerationStrategies = new Map<string, AutomaticTitleGenerationStrategy>();
	getAutomaticTitleGenerationStrategy(channel?: string): AutomaticTitleGenerationStrategy {
		return channel ? this.titleGenerationStrategies.get(channel) ?? 'utility' : 'utility';
	}
	async restoreTitleGenerationStrategy(): Promise<void> { }

	seedTitleFromFirstMessage(_channel: string, userPrompt: string): void {
		this.seededTitles.push(userPrompt);
	}

	seedProvisionalTitle(_channel: string, suggestedTitle: string): void {
		this.provisionalTitles.push(suggestedTitle);
	}
	refineTitleFromFirstTurn(channel: string, chatChannel?: string, successful = true): void {
		this.refinedTitles.push({ channel, chatChannel, successful });
		if (successful) {
			this._observed?.push('sessionTitle');
		}
	}
	generateForkedTitle(): void { }
	async generateExternalSessionTitle(): Promise<void> { }
	cancelTitleGeneration(): void { }
	clearSession(): void { }
	markTitleAuto(): void { }
	markTitleRenamed(channel: string, chatChannel?: string): void {
		this.renamedTitles.push({ channel, chatChannel });
	}
	isTitleRenamed(): boolean {
		return false;
	}
	async prepareInstructionForAgent(): Promise<string | undefined> {
		return this._sessionTitleInstruction;
	}
}

class RecordingGitStateService implements IAgentHostGitStateService {
	declare readonly _serviceBrand: undefined;
	readonly onDidRefreshSessionGitState = Event.None;
	readonly onDidChangeSessionGitHubState = Event.None;

	readonly pullRequestAttachments: string[] = [];
	readonly pendingPullRequestReconciliations: string[] = [];

	constructor(private readonly _observed: string[] | undefined) { }

	async refreshSessionGitState(_sessionKey: string): Promise<void> { }
	getMaterializedWorktreeMeta(_sessionKey: string, _branchName: string): undefined { return undefined; }
	async setFolderGitState(): Promise<void> { }
	async resolveSessionBaseBranchRef(_sessionKey: string): Promise<string | undefined> { return undefined; }
	async setSessionGitHubState(_sessionKey: string, _state: ISessionGitHubState): Promise<void> { }
	async recordSessionMerge(_sessionKey: string, _commit: string): Promise<void> { }
	async attachSessionGitHubPullRequest(sessionKey: string): Promise<void> {
		this.pullRequestAttachments.push(sessionKey);
		this._observed?.push('githubReferences');
	}
	async reconcilePendingRecordedPullRequests(chat: string): Promise<void> {
		this.pendingPullRequestReconciliations.push(chat);
	}
}

class RecordingWorktreeCleanupService implements IAgentHostWorktreeCleanupService {
	declare readonly _serviceBrand: undefined;
	readonly archiveCalls: { handle: string; archived: boolean; strictCleanup: boolean | undefined }[] = [];

	async requestSessionWorktreeRemoval(): Promise<void> { }
	async prepareSessionWorktreeCleanup(): Promise<void> { }
	async sessionWorktreeCleanup() { return { state: 'unknown' } as const; }
	async listManagedWorktrees() { return []; }
	async cleanupManagedWorktree(): Promise<void> { }
	async restoreSessionWorktree(): Promise<void> { }
	async setDetachedWorktreeArchived(handle: string, archived: boolean, strictCleanup?: boolean): Promise<void> {
		this.archiveCalls.push({ handle, archived, strictCleanup });
	}
	async claimDetachedWorktree(): Promise<void> { }
	async reconcileDetachedWorktrees(): Promise<void> { }
	async deleteDetachedWorktree(): Promise<void> { }
	async prepareSessionDeletion(): Promise<readonly IWorktreeRemovalRequest[]> { return []; }
	trackScratchAllocation(): IDisposable { return Disposable.None; }
	schedule(): void { }
	start(): void { }
	async runPass(): Promise<void> { }
}

class RecordingWorktreeIsolation extends NullAgentHostWorktreeIsolation {
	readonly metadata = new Map<string, IWorktreeMetadata>();

	constructor(private readonly _observed: string[] | undefined) {
		super();
	}

	override async applyRestoreAnnouncement(sessionUri: URI, turns: readonly Turn[]): Promise<readonly Turn[]> {
		this._observed?.push('worktreeAnnouncement');
		const metadata = this.metadata.get(sessionUri.toString());
		return metadata ? prependAnnouncementToFirstTurn(turns, buildWorktreeAnnouncementText(metadata.branchName)) : turns;
	}

	override async readWorktreeMetadata(sessionUri: URI): Promise<IWorktreeMetadata | undefined> {
		return this.metadata.get(sessionUri.toString());
	}

}

/** Reads a string field from a recorded telemetry payload without asserting its shape. */
function readEventDataString(data: unknown, key: string): string | undefined {
	if (typeof data !== 'object' || data === null) {
		return undefined;
	}
	const record: Record<string, unknown> = { ...data };
	return typeof record[key] === 'string' ? record[key] : undefined;
}

class FirstMementoContribution extends TestContribution {
	static readonly id = 'firstMemento';
	static context: IAgentHostChatContributionContext | undefined;

	constructor(context: IAgentHostChatContributionContext, ...services: BrandedService[]) {
		super(context, ...services);
		FirstMementoContribution.context = context;
	}
}

class SecondMementoContribution extends TestContribution {
	static readonly id = 'secondMemento';
	static context: IAgentHostChatContributionContext | undefined;

	constructor(context: IAgentHostChatContributionContext, ...services: BrandedService[]) {
		super(context, ...services);
		SecondMementoContribution.context = context;
	}
}

class OrderedFirstContribution extends TestContribution {
	static readonly id = 'orderedFirst';
	readonly order = 10;

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.turnId === 'ordered') {
			calls.push('first');
		}
	}
}

class OrderedSecondContribution extends TestContribution {
	static readonly id = 'orderedSecond';
	readonly order = 0;

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.turnId === 'ordered') {
			calls.push('second');
		}
	}
}

class OrderedThirdContribution extends TestContribution {
	static readonly id = 'orderedThird';
	readonly order = 10;

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.turnId === 'ordered') {
			calls.push('third');
		}
	}
}

class ThrowingContribution extends TestContribution {
	static readonly id = 'throwing';
	readonly order = 20;

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.turnId === 'throwing') {
			throw new Error('expected');
		}
	}
}

class FollowingContribution extends TestContribution {
	static readonly id = 'following';
	readonly order = 21;

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.turnId === 'throwing') {
			calls.push('following');
		}
	}
}

class ThrowingActionContribution extends TestContribution {
	static readonly id = 'throwingAction';
	readonly order = 20;

	onDidApplyClientAction(): void {
		throw new Error('expected');
	}
}

class FollowingActionContribution extends TestContribution {
	static readonly id = 'followingAction';
	readonly order = 21;

	onDidApplyClientAction(): void {
		calls.push('followingAction');
	}
}

class OrderedFirstEnvelopeContribution extends TestContribution {
	static readonly id = 'orderedFirstEnvelope';
	readonly order = 10;

	onDidDispatchAction(): void {
		calls.push('first');
	}
}

class OrderedSecondEnvelopeContribution extends TestContribution {
	static readonly id = 'orderedSecondEnvelope';
	readonly order = 0;

	onDidDispatchAction(): void {
		calls.push('second');
	}
}

class OrderedThirdEnvelopeContribution extends TestContribution {
	static readonly id = 'orderedThirdEnvelope';
	readonly order = 10;

	onDidDispatchAction(): void {
		calls.push('third');
	}
}

class ThrowingEnvelopeContribution extends TestContribution {
	static readonly id = 'throwingEnvelope';
	readonly order = 20;

	onDidDispatchAction(): void {
		throw new Error('expected');
	}
}

class FollowingEnvelopeContribution extends TestContribution {
	static readonly id = 'followingEnvelope';
	readonly order = 21;

	onDidDispatchAction(): void {
		calls.push('followingEnvelope');
	}
}

class ThrowingShutdownContribution extends TestContribution {
	static readonly id = 'throwingShutdown';
	readonly order = 20;

	onWillShutdown(): void {
		throw new Error('expected');
	}
}

class FollowingShutdownContribution extends TestContribution {
	static readonly id = 'followingShutdown';
	readonly order = 21;

	onWillShutdown(): void {
		calls.push('followingShutdown');
	}
}

class RejectionReasonEnvelopeContribution extends TestContribution {
	static readonly id = 'rejectionReasonEnvelope';

	onDidDispatchAction(envelope: IDispatchedAction): void {
		envelopeRejectionReasons.push(envelope.rejectionReason);
	}
}

class OrderedFirstOutgoingTurnContribution extends TestContribution {
	static readonly id = 'orderedFirstOutgoingTurn';
	readonly order = 10;

	onOutgoingTurn(): undefined {
		calls.push('first');
		return undefined;
	}
}

class OrderedSecondOutgoingTurnContribution extends TestContribution {
	static readonly id = 'orderedSecondOutgoingTurn';
	readonly order = 0;

	onOutgoingTurn(): undefined {
		calls.push('second');
		return undefined;
	}
}

class OrderedThirdOutgoingTurnContribution extends TestContribution {
	static readonly id = 'orderedThirdOutgoingTurn';
	readonly order = 10;

	onOutgoingTurn(): undefined {
		calls.push('third');
		return undefined;
	}
}

class ThrowingOutgoingTurnObserverContribution extends TestContribution {
	static readonly id = 'throwingOutgoingTurnObserver';
	readonly order = 20;

	onOutgoingTurn(): undefined {
		throw new Error('expected');
	}
}

class FollowingOutgoingTurnObserverContribution extends TestContribution {
	static readonly id = 'followingOutgoingTurnObserver';
	readonly order = 21;

	onOutgoingTurn(): undefined {
		calls.push('followingOutgoingTurn');
		return undefined;
	}
}

class ReasonContribution extends TestContribution {
	static readonly id = 'reason';

	onTurnEnd(turn: ITurnEnd): void {
		if (turn.turnId === 'reason') {
			calls.push(turn.reason.kind);
		}
	}
}

class OptionalContribution extends TestContribution {
	static readonly id = 'optional';
}

class OutgoingTurnOrderFirstContribution extends TestContribution {
	static readonly id = 'outgoingTurnOrderFirst';
	readonly order = 11;

	onOutgoingTurn(turn: IOutgoingTurn) {
		return turn.turnId === 'send-order' ? { instructions: ['first'] } : undefined;
	}
}

class OutgoingTurnOrderSecondContribution extends TestContribution {
	static readonly id = 'outgoingTurnOrderSecond';
	readonly order = 10;

	onOutgoingTurn(turn: IOutgoingTurn) {
		return turn.turnId === 'send-order' ? { instructions: ['second'] } : undefined;
	}
}

class AsyncOutgoingTurnContribution extends TestContribution {
	static readonly id = 'asyncOutgoingTurn';
	readonly order = 20;

	async onOutgoingTurn(turn: IOutgoingTurn) {
		if (turn.turnId !== 'send-async') {
			return undefined;
		}
		await timeout(25);
		calls.push('async');
		return { instructions: ['async'] };
	}
}

class ThrowingOutgoingTurnContribution extends TestContribution {
	static readonly id = 'throwingOutgoingTurn';
	readonly order = 30;

	onOutgoingTurn(turn: IOutgoingTurn) {
		if (turn.turnId === 'send-failure') {
			throw new Error('expected');
		}
		return undefined;
	}
}

class FollowingOutgoingTurnContribution extends TestContribution {
	static readonly id = 'followingOutgoingTurn';
	readonly order = 31;

	onOutgoingTurn(turn: IOutgoingTurn) {
		return turn.turnId === 'send-failure' ? { instructions: ['following'] } : undefined;
	}
}

class EmptyOutgoingTurnContribution extends TestContribution {
	static readonly id = 'emptyOutgoingTurn';
	readonly order = 40;

	onOutgoingTurn(turn: IOutgoingTurn) {
		if (turn.turnId === 'send-empty-array') {
			return { instructions: [] };
		}
		if (turn.turnId === 'send-empty-object') {
			return {};
		}
		return undefined;
	}
}

class UndefinedIncomingRequestContribution extends TestContribution {
	static readonly id = 'undefinedIncomingRequest';

	onIncomingRequest(): undefined {
		return undefined;
	}
}

class AcceptingIncomingRequestContribution extends TestContribution {
	static readonly id = 'acceptingIncomingRequest';

	onIncomingRequest(): IncomingRequestDisposition {
		return { kind: 'accept' };
	}
}

class HandlingIncomingRequestContribution extends TestContribution {
	static readonly id = 'handlingIncomingRequest';
	readonly order = 10;

	onIncomingRequest(): IncomingRequestDisposition {
		calls.push('handled');
		return { kind: 'handled' };
	}
}

class SourceRecordingIncomingRequestContribution extends TestContribution {
	static readonly id = 'sourceRecordingIncomingRequest';

	onIncomingRequest(request: IIncomingRequest): IncomingRequestDisposition {
		calls.push(request.source);
		return { kind: 'accept' };
	}
}

class FirstRejectingIncomingRequestContribution extends TestContribution {
	static readonly id = 'firstRejectingIncomingRequest';
	readonly order = 10;

	onIncomingRequest(): IncomingRequestDisposition {
		calls.push('first');
		return { kind: 'reject', error: { errorType: 'first', message: 'first rejection' }, stage: 'validation' };
	}
}

class SecondRejectingIncomingRequestContribution extends TestContribution {
	static readonly id = 'secondRejectingIncomingRequest';
	readonly order = 20;

	onIncomingRequest(): IncomingRequestDisposition {
		calls.push('second');
		return { kind: 'reject', error: { errorType: 'second', message: 'second rejection' }, stage: 'validation' };
	}
}

class ThrowingIncomingRequestContribution extends TestContribution {
	static readonly id = 'throwingIncomingRequest';
	readonly order = 10;

	onIncomingRequest(): IncomingRequestDisposition {
		throw new Error('expected');
	}
}

class FollowingIncomingRequestContribution extends TestContribution {
	static readonly id = 'followingIncomingRequest';
	readonly order = 20;

	onIncomingRequest(): IncomingRequestDisposition {
		calls.push('following');
		return { kind: 'accept' };
	}
}

class FirstMessageReplacementContribution extends TestContribution {
	static readonly id = 'firstMessageReplacement';
	readonly order = 10;

	onOutgoingTurn(turn: IOutgoingTurn) {
		return turn.turnId === 'message-threading'
			? { text: 'first replacement' }
			: undefined;
	}
}

class SecondMessageReplacementContribution extends TestContribution {
	static readonly id = 'secondMessageReplacement';
	readonly order = 20;

	onOutgoingTurn(turn: IOutgoingTurn) {
		return turn.turnId === 'message-threading'
			? { text: `${turn.message.text} then second` }
			: undefined;
	}
}

class MessageObserverContribution extends TestContribution {
	static readonly id = 'messageObserver';
	readonly order = 30;

	onOutgoingTurn(turn: IOutgoingTurn) {
		if (turn.turnId === 'message-threading') {
			calls.push(turn.message.text);
		}
		return undefined;
	}
}

class FirstHydrationContribution extends TestContribution {
	static readonly id = 'firstHydration';
	readonly order = 10;

	onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): readonly Turn[] {
		calls.push(`first:${turns.map(turn => turn.id).join(',')}`);
		return [...turns, hydrationTurn('first')];
	}
}

class SecondHydrationContribution extends TestContribution {
	static readonly id = 'secondHydration';
	readonly order = 20;

	onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): readonly Turn[] {
		calls.push(`second:${turns.map(turn => turn.id).join(',')}`);
		return [...turns, hydrationTurn('second')];
	}
}

class AsyncHydrationContribution extends TestContribution {
	static readonly id = 'asyncHydration';

	async onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): Promise<readonly Turn[]> {
		await timeout(25);
		calls.push('async');
		return [...turns, hydrationTurn('async')];
	}
}

class PreviousHydrationContribution extends TestContribution {
	static readonly id = 'previousHydration';
	readonly order = 10;

	onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): readonly Turn[] {
		return [...turns, hydrationTurn('previous')];
	}
}

class ThrowingHydrationContribution extends TestContribution {
	static readonly id = 'throwingHydration';
	readonly order = 20;

	onHydrateTurns(): readonly Turn[] {
		throw new Error('expected');
	}
}

class FollowingHydrationContribution extends TestContribution {
	static readonly id = 'followingHydration';
	readonly order = 30;

	onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): readonly Turn[] {
		calls.push(`following:${turns.map(turn => turn.id).join(',')}`);
		return turns;
	}
}

class FirstChatHydrationContribution extends TestContribution {
	static readonly id = 'firstChatHydration';
	readonly order = 10;

	onHydrateChat(_context: IHydrationContext, restored: IRestoredChat): IRestoredChat {
		return { ...restored, title: 'first' };
	}
}

class SecondChatHydrationContribution extends TestContribution {
	static readonly id = 'secondChatHydration';
	readonly order = 20;

	onHydrateChat(_context: IHydrationContext, restored: IRestoredChat): IRestoredChat {
		return { ...restored, draft: { text: `${restored.title} draft`, origin: { kind: MessageKind.User } } };
	}
}

class AsyncChatHydrationContribution extends TestContribution {
	static readonly id = 'asyncChatHydration';
	readonly order = 10;

	async onHydrateChat(_context: IHydrationContext, restored: IRestoredChat): Promise<IRestoredChat> {
		await timeout(25);
		return { ...restored, title: 'async' };
	}
}

class PreviousChatHydrationContribution extends TestContribution {
	static readonly id = 'previousChatHydration';
	readonly order = 10;

	onHydrateChat(_context: IHydrationContext, restored: IRestoredChat): IRestoredChat {
		return { ...restored, title: 'previous', draft: { text: 'previous draft', origin: { kind: MessageKind.User } } };
	}
}

class ThrowingChatHydrationContribution extends TestContribution {
	static readonly id = 'throwingChatHydration';
	readonly order = 20;

	onHydrateChat(): IRestoredChat {
		throw new Error('expected');
	}
}

class FollowingChatHydrationContribution extends TestContribution {
	static readonly id = 'followingChatHydration';
	readonly order = 30;

	onHydrateChat(_context: IHydrationContext, restored: IRestoredChat): IRestoredChat {
		calls.push(`following:${restored.title}`);
		return restored;
	}
}

class BeforeSideChatHydrationContribution extends TestContribution {
	static readonly id = 'beforeSideChatHydration';
	readonly order = 450;

	onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): readonly Turn[] {
		calls.push(turns.some(turn => turn.message.text.startsWith('<side-chat-context>')) ? 'beforeSideChat:seed' : 'beforeSideChat:plain');
		return turns;
	}
}

class AfterSideChatHydrationContribution extends TestContribution {
	static readonly id = 'afterSideChatHydration';
	readonly order = 600;

	onHydrateTurns(_context: IHydrationContext, turns: readonly Turn[]): readonly Turn[] {
		calls.push(turns.some(turn => turn.message.text.startsWith('<side-chat-context>')) ? 'afterSideChat:seed' : 'afterSideChat:plain');
		return turns;
	}
}

function createConfigurationService(enableSendInstructions: boolean, enableWorkspaceSnapshot = false): IAgentConfigurationService {
	const agentConfigService = { _serviceBrand: undefined } as IAgentConfigurationService;
	agentConfigService.getEffectiveWorkingDirectories = () => undefined;
	agentConfigService.getRootValue = <D extends SchemaDefinition, K extends keyof D & string>(_schema: ISchema<D>, key: K): SchemaValue<D[K]> | undefined => {
		return (enableSendInstructions && (key === AgentHostMarkdownPlanRichLinksEnabledConfigKey || key === AgentHostArtifactToolsConfigKey || key === AgentHostArtifactIntegrationsConfigKey)) || (enableWorkspaceSnapshot && key === AgentHostWorkspaceSnapshotEnabledConfigKey)
			? true as SchemaValue<D[K]>
			: undefined;
	};
	return agentConfigService;
}

function createContributions(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, ...contributions: readonly (IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string })[]): AgentHostChatContributions {
	const logService = new NullLogService();
	const instantiationService = disposables.add(new InstantiationService(new ServiceCollection(
		[ILogService, logService],
	), /*strict*/ true));
	const service = new AgentHostChatContributions(logService, instantiationService);
	for (const contribution of contributions) {
		disposables.add(service.registerContribution(contribution));
	}
	return service;
}

function createSideChatContributions(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, inheritedTurnId?: string, selectionText?: string, options?: { readonly sourceIsToolChat?: boolean; readonly database?: TestSessionDatabase }) {
	const logService = new NullLogService();
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	const session = 'agent-host-session://side-chat';
	const sourceChat = options?.sourceIsToolChat ? buildSubagentChatUri(session, 'source-tool') : buildDefaultChatUri(session);
	const sideChat = buildChatUri(session, 'side');
	stateManager.createSession({
		resource: session,
		provider: 'test',
		title: 'Side Chat',
		status: SessionStatus.IsRead,
		createdAt: '2025-01-01T00:00:00.000Z',
		modifiedAt: '2025-01-01T00:00:00.000Z',
		defaultChat: buildDefaultChatUri(session),
	});
	if (options?.sourceIsToolChat) {
		stateManager.addChat(session, sourceChat, creationTimeChatStorageResource(session, sourceChat, buildDefaultChatUri(session)), {
			title: 'Source Tool',
			origin: { kind: ChatOriginKind.Tool, chat: buildDefaultChatUri(session), toolCallId: 'source-tool' },
		});
	}
	stateManager.addChat(session, sideChat, creationTimeChatStorageResource(session, sideChat, buildDefaultChatUri(session)), {
		title: 'Side Chat',
		origin: {
			kind: ChatOriginKind.SideChat,
			chat: sourceChat,
			turnId: 'source-turn',
			...(selectionText !== undefined ? { selection: { text: selectionText } } : {}),
		},
		...(inheritedTurnId !== undefined ? { inheritedTurnId } : {}),
	});
	const sessionDataService = createSessionDataService(options?.database ?? new TestSessionDatabase());
	const localTurns = new AgentHostLocalTurns(createTestChatRows(sessionDataService, disposables), logService);
	const instantiationService = disposables.add(new InstantiationService(new ServiceCollection(
		[ILogService, logService],
		[IAgentHostStateManager, stateManager],
		[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
		[IAgentHostLocalTurns, localTurns],
		[ISessionDataService, sessionDataService],
	), /*strict*/ true));
	const service: IAgentHostChatContributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
	disposables.add(service.registerContribution(SideChatContribution));
	return { service, stateManager, session, sourceChat, sideChat, localTurns };
}

function createSessionTitleContributions(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, chatPersistence?: IAgentHostPeerChatPersistenceService) {
	const logService = new NullLogService();
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	const session = 'agent-host-session://session-title';
	const defaultChat = buildDefaultChatUri(session);
	const peerChat = buildChatUri(session, 'peer');
	stateManager.createSession({
		resource: session,
		provider: 'test',
		title: 'Initial',
		status: SessionStatus.IsRead,
		createdAt: '2025-01-01T00:00:00.000Z',
		modifiedAt: '2025-01-01T00:00:00.000Z',
		defaultChat: buildDefaultChatUri(session),
	});
	stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, buildDefaultChatUri(session)), { title: 'Peer' });

	const database = new TestSessionDatabase();
	const sessionDataService = createSessionDataService(database);
	const titleController = new RecordingTitleController(undefined, undefined);
	const telemetryService = new CapturingTelemetryService();
	const services = new ServiceCollection(
		[ILogService, logService],
		[IAgentHostStateManager, stateManager],
		[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
		[ISessionDataService, sessionDataService],
		[IAgentHostSessionStateStore, createTestSessionStateStore(new AgentHostDatabase(':memory:'), sessionDataService)],
		[IAgentHostSessionTitleController, titleController],
		[IAgentHostPeerChatPersistenceService, chatPersistence ?? {
			_serviceBrand: undefined, setRead: async () => { }, setArchived: async () => { },
			...createLegacyChatMetadataPersistence(sessionDataService),
		}],
		[IAgentHostTelemetryReporter, new AgentHostTelemetryReporter(telemetryService)],
		[IAgentHostClientConnectionService, disposables.add(new AgentHostClientConnectionService())],
	);
	const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
	const turnTracker = disposables.add(instantiationService.createInstance(AgentHostTurnTracker));
	services.set(IAgentHostTurnTracker, turnTracker);
	const service: IAgentHostChatContributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
	disposables.add(service.registerContribution(SessionTitleContribution));
	return { service, stateManager, database, titleController, session, defaultChat, peerChat, turnTracker, telemetryService };
}

function createTurnDelegationContributions(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>) {
	const logService = new NullLogService();
	const database = new TestSessionDatabase();
	const sessionDataService = createSessionDataService(database);
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	const services = new ServiceCollection(
		[ILogService, logService],
		[ISessionDataService, sessionDataService],
		[IAgentHostSessionStateStore, createTestSessionStateStore(new AgentHostDatabase(':memory:'), sessionDataService)],
		[IAgentHostStateManager, stateManager],
		[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
	);
	const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
	const service: IAgentHostChatContributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
	disposables.add(service.registerContribution(TurnDelegationContribution));
	const session = 'copilot:/target';
	return { service, database, session, chat: buildDefaultChatUri(session) };
}

function createBuiltInContributions(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>, observed?: string[], enableSendInstructions = false, sessionStatus = SessionStatus.IsRead, useCompactArtifactPrompts = false, surface?: IChatSurfaceMeta, copilotWorkspace?: URI) {
	const logService = new NullLogService();
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	const fileService = disposables.add(new FileService(logService));
	const fileSystemProvider = disposables.add(new InMemoryFileSystemProvider());
	disposables.add(fileService.registerProvider(Schemas.file, fileSystemProvider));
	stateManager.createSession({
		resource: 'agent-host-session://test',
		provider: copilotWorkspace ? 'copilotcli' : 'test',
		title: 'Test',
		status: sessionStatus,
		...(copilotWorkspace ? { workingDirectories: [copilotWorkspace.toString()] } : {}),
		createdAt: '2025-01-01T00:00:00.000Z',
		modifiedAt: '2025-01-01T00:00:00.000Z',
		_meta: withChatSurfaceMeta(undefined, surface ?? (enableSendInstructions ? { surface: 'terminal', osName: 'Linux' } : undefined)),
		defaultChat: buildDefaultChatUri('agent-host-session://test'),
	});
	if (observed) {
		stateManager.dispatchServerAction(buildDefaultChatUri('agent-host-session://test'), queuedMessage('queue-order', 'queue order'));
	}
	disposables.add(stateManager.onDidEmitEnvelope(envelope => {
		if (envelope.action.type === ActionType.SessionIsReadChanged) {
			observed?.push('markUnread');
		}
	}));
	const changesets = { _serviceBrand: undefined } as IAgentHostChangesetService;
	changesets.onTurnComplete = () => { };
	changesets.refreshSessionChangeset = () => { };
	const checkpointService: IAgentHostCheckpointService = {
		...NULL_CHECKPOINT_SERVICE,
		captureTurnCheckpoint: async () => { observed?.push('checkpointAndChangeset'); },
	};
	const usageDatabase = new TestSessionDatabase();
	const originalGetTurnUsages = usageDatabase.getTurnUsages.bind(usageDatabase);
	usageDatabase.getTurnUsages = async () => {
		observed?.push('persistedTurnUsage');
		return originalGetTurnUsages();
	};
	const originalGetPersistedTurns = usageDatabase.getPersistedTurns.bind(usageDatabase);
	usageDatabase.getPersistedTurns = async () => {
		observed?.push('persistedFailedTurns');
		return originalGetPersistedTurns();
	};
	const agentConfigService = createConfigurationService(enableSendInstructions, !!copilotWorkspace);
	// The session-level applied sandbox state, as the real service reports it while the default chat uses the session's selection.
	agentConfigService.getSessionSandboxEnabled = session => readSessionSandboxState(stateManager.getSessionState(session))?.enabled;
	// The session's config, as the real service reports it for a chat without values of its own.
	agentConfigService.getChatConfigState = target => stateManager.getSessionState(target.session)?.config;
	const sessionDataService = createSessionDataService(usageDatabase);
	const worktree = new RecordingWorktreeIsolation(observed);
	const worktreeCleanup = new RecordingWorktreeCleanupService();
	const sessionRegistry = disposables.add(new AgentSessionRegistry(disposables.add(new AgentHostDatabase(':memory:'))));
	const gitStateService = new RecordingGitStateService(observed);
	const gitService = createNoopGitService();
	const sessionStateStore = createTestSessionStateStore(new AgentHostDatabase(':memory:'), sessionDataService);
	const additionalWorktreeLifecycle = new AdditionalWorktreeLifecycleService(sessionStateStore, worktreeCleanup);
	const services = new ServiceCollection(
		[ILogService, logService],
		[IAgentHostCheckpointService, checkpointService],
		[IAgentHostChangesetService, changesets],
		[IAgentConfigurationService, agentConfigService],
		[IAgentHostStateManager, stateManager],
		[IAgentHostGitStateService, gitStateService],
		[IAgentHostGitService, gitService],
		[IDiffComputeService, new InProcessDiffComputeService()],
		[IAgentSessionRegistry, sessionRegistry],
		[IFileService, fileService],
		[IAgentEditAttributionService, new NullAgentEditAttributionService()],
		[ISessionDataService, sessionDataService],
		[IAgentHostSessionStateStore, sessionStateStore],
		[IAgentHostTerminalManager, disposables.add(new TestAgentHostTerminalManager())],
		[IAgentHostWorktreeIsolation, worktree],
		[IAgentHostWorktreeCleanupService, worktreeCleanup],
		[IAdditionalWorktreeLifecycleService, additionalWorktreeLifecycle],
		[IAgentHostClientConnectionService, disposables.add(new AgentHostClientConnectionService())],
		[IAgentHostPeerChatPersistenceService, {
			...createLegacyChatMetadataPersistence(sessionDataService),
			_serviceBrand: undefined,
			setRead: async () => { },
			setArchived: async () => { },
		}],
	);
	services.set(IAgentHostArchivedChatWorkspaceService, { _serviceBrand: undefined, setChatWorkspaceAttached: async () => { } } satisfies IAgentHostArchivedChatWorkspaceService);
	services.set(ISessionWorkspaceConversionService, {
		_serviceBrand: undefined,
		supportsChatIsolation: () => false,
		canIsolateChat: () => false,
		requestChatIsolation: () => { },
		restoreChatIsolation: async () => { },
		requestSessionWorkspaceUpdate: () => true,
		isPending: () => false,
		isConversionTurn: () => false,
		onDidChangePending: Event.None,
		cancel: () => { },
		updateSessionWorkspace: async () => { observed?.push('sessionWorkspaceConversion'); },
	});
	services.set(IAgentHostScheduledChatMoves, { _serviceBrand: undefined, schedule: () => { }, turnEnded: () => { observed?.push('scheduledChatMoves'); } } satisfies IAgentHostScheduledChatMoves);
	services.set(IAgentHostResumeAfterRestart, { _serviceBrand: undefined, recordWorkingChats: () => { }, willResumeWorkingChats: () => false } satisfies IAgentHostResumeAfterRestart);
	services.set(IAgentHostSessionTitleController, new RecordingTitleController(observed, enableSendInstructions ? 'rename instruction' : undefined));
	services.set(IFolderIsolationService, { _serviceBrand: undefined, request: () => { }, onTurnEnd: () => { }, isMoving: () => false, isRequested: () => false } satisfies IFolderIsolationService);
	const queueAgent = new MockAgent();
	const providerService = createTestAgentHostProviderService(() => queueAgent);
	services.set(IAgentHostProviderService, providerService);
	const chatOwnership = createTestChatOwnershipService(stateManager);
	services.set(IAgentHostChatOwnershipService, chatOwnership);
	const authenticationService = disposables.add(new AgentHostAuthenticationService(logService));
	services.set(IAgentHostAuthenticationService, authenticationService);
	services.set(IAgentHostChatInputService, disposables.add(new AgentHostChatInputService(stateManager, providerService, disposables.add(new AgentHostSubscriptionService(chatOwnership)), chatOwnership, authenticationService, sessionStateStore)));
	const chatRows = sessionStateStore.chatRows;
	const localTurns = new AgentHostLocalTurns(chatRows, logService);
	services.set(IAgentHostLocalTurns, localTurns);
	const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
	const service = disposables.add(new AgentHostChatContributions(logService, instantiationService));
	services.set(IAgentHostChatContributions, service);
	services.set(IAgentHostArtifactEventService, disposables.add(new AgentHostArtifactEventService()));
	services.set(IAgentHostPullRequestAutopilotService, nullPullRequestAutopilotService);
	const artifactIntegrationDirectory = disposables.add(new AgentHostArtifactIntegrationDirectory(disposables.add(new ArtifactIntegrationRegistry())));
	services.set(IAgentHostArtifactIntegrationDirectory, artifactIntegrationDirectory);
	const telemetryReporter = new AgentHostTelemetryReporter(new CapturingTelemetryService());
	services.set(IAgentHostTelemetryReporter, telemetryReporter);
	services.set(IAgentHostTurnTracker, disposables.add(instantiationService.createInstance(AgentHostTurnTracker)));
	services.set(IAgentHostToolCallTracker, disposables.add(instantiationService.createInstance(AgentHostToolCallTracker)));
	const localCommands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
	services.set(IAgentHostLocalCommands, localCommands);
	const host: IAgentHostChatContributionHost = {
		hostLaunchKind: AgentHostLaunchKind.Unknown,
		sendTurnMessage: () => observed?.push('queueDrain'),
	};
	disposables.add(service.registerHost(host));
	services.set(IAgentServiceNextActionPrediction, nullNextActionPrediction);
	disposables.add(registerBuiltInChatContributions(service));
	return { service, stateManager, database: usageDatabase, sessionDataService, fileService, session: 'agent-host-session://test', worktree, worktreeCleanup, additionalWorktreeLifecycle, sessionRegistry, changesets, checkpointService, logService, gitStateService, gitService, agentConfigService, localTurns, chatRows, sessionStateStore, artifactIntegrationDirectory, providerService };
}

function configureRemoteSessionReply(stateManager: AgentHostStateManager, session: string, options?: { readonly metadata?: Record<string, unknown>; readonly enabled?: boolean }): Record<string, unknown> {
	const metadata = options?.metadata ?? withRemoteSessionOrigin(stateManager.getSessionState(session)?._meta, {
		session: 'remote-origin-copilot:/source',
		chat: 'remote-origin-copilot:/source#original-chat',
		depth: 1,
	});
	stateManager.dispatchServerAction(session, { type: ActionType.SessionMetaChanged, _meta: metadata });
	stateManager.dispatchServerAction(session, {
		type: ActionType.SessionActiveClientSet,
		activeClient: {
			clientId: 'remote-reply-client',
			tools: options?.enabled === false ? [] : [{ name: SendRemoteMessageToolReferenceName, description: 'Reply', inputSchema: { type: 'object' } }],
			customizations: [],
		},
	});
	return metadata;
}

function createQueueDrainContributions(disposables: ReturnType<typeof ensureNoDisposablesAreLeakedInTestSuite>) {
	const logService = new NullLogService();
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	const session = 'agent-host-session://queue';
	const chat = buildDefaultChatUri(session);
	stateManager.createSession({
		resource: session,
		provider: 'test',
		title: 'Queue',
		status: SessionStatus.IsRead,
		createdAt: '2025-01-01T00:00:00.000Z',
		modifiedAt: '2025-01-01T00:00:00.000Z',
		defaultChat: buildDefaultChatUri(session),
	});
	const sessionDataService = createSessionDataService(new TestSessionDatabase());
	const services = new ServiceCollection(
		[IAgentHostAuthenticationService, disposables.add(new AgentHostAuthenticationService(logService))],
		[ILogService, logService],
		[IAgentHostStateManager, stateManager],
		[IAgentConfigurationService, disposables.add(new AgentConfigurationService(stateManager, logService))],
		[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
		[ISessionDataService, sessionDataService],
		[IAgentHostSessionStateStore, createTestSessionStateStore(new AgentHostDatabase(':memory:'), sessionDataService)],
		[IAgentHostPeerChatPersistenceService, { _serviceBrand: undefined, ...createLegacyChatMetadataPersistence(sessionDataService) }],
		[IAgentHostTerminalManager, disposables.add(new TestAgentHostTerminalManager())],
		[IAgentHostClientConnectionService, disposables.add(new AgentHostClientConnectionService())],
	);
	let conversionPending = false;
	services.set(IAgentHostArchivedChatWorkspaceService, { _serviceBrand: undefined, setChatWorkspaceAttached: async () => { } } satisfies IAgentHostArchivedChatWorkspaceService);
	services.set(ISessionWorkspaceConversionService, {
		_serviceBrand: undefined,
		supportsChatIsolation: () => false,
		canIsolateChat: () => false,
		requestChatIsolation: () => { },
		restoreChatIsolation: async () => { },
		requestSessionWorkspaceUpdate: () => true,
		isPending: () => conversionPending,
		isConversionTurn: () => false,
		onDidChangePending: Event.None,
		cancel: () => {
			conversionPending = false;
		},
		updateSessionWorkspace: async () => { },
	});
	services.set(IAgentHostScheduledChatMoves, { _serviceBrand: undefined, schedule: () => { }, turnEnded: () => { } } satisfies IAgentHostScheduledChatMoves);
	services.set(IAgentHostResumeAfterRestart, { _serviceBrand: undefined, recordWorkingChats: () => { }, willResumeWorkingChats: () => false } satisfies IAgentHostResumeAfterRestart);
	const mockAgent = new MockAgent();
	let agent: MockAgent | undefined = mockAgent;
	const pendingMessages: (PendingMessage | undefined)[] = [];
	const pendingMessageSenders: (string | undefined)[] = [];
	let steeringReady = true;
	mockAgent.setPendingMessages = (_chat, steeringMessage, _queuedMessages, steeringSender) => {
		if (steeringMessage && !steeringReady) {
			return false;
		}
		pendingMessages.push(steeringMessage);
		pendingMessageSenders.push(steeringSender?.clientId);
		return true;
	};
	services.set(IAgentHostProviderService, createTestAgentHostProviderService(() => agent));
	services.set(IAgentHostLocalTurns, new AgentHostLocalTurns(createTestChatRows(sessionDataService, disposables), logService));
	const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
	const service = disposables.add(new AgentHostChatContributions(logService, instantiationService));
	services.set(IAgentHostChatContributions, service);
	const titleController = new RecordingTitleController(undefined, undefined);
	services.set(IAgentHostSessionTitleController, titleController);
	const telemetryService = new CapturingTelemetryService();
	const telemetryReporter = new AgentHostTelemetryReporter(telemetryService);
	services.set(IAgentHostTelemetryReporter, telemetryReporter);
	const turnTracker = disposables.add(instantiationService.createInstance(AgentHostTurnTracker));
	services.set(IAgentHostTurnTracker, turnTracker);
	services.set(IAgentHostToolCallTracker, disposables.add(instantiationService.createInstance(AgentHostToolCallTracker)));
	const localCommands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
	services.set(IAgentHostLocalCommands, localCommands);
	const admitted: { channel: string; message: Message; clientId: string | undefined; hostLaunchKind: AgentHostLaunchKind }[] = [];
	const admittedClientContexts: IAgentHostClientTelemetryContext[] = [];
	const admittedCredentials: (IAgentHostCredentialSource | undefined)[] = [];
	disposables.add(service.registerHost({
		hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
		sendTurnMessage: options => {
			admitted.push({ channel: options.turnChannel, message: options.message, clientId: options.senderClientId, hostLaunchKind: options.clientContext.hostLaunchKind });
			admittedClientContexts.push(options.clientContext);
			admittedCredentials.push(options.credentials);
		},
	}));
	disposables.add(service.registerContribution(LocalCommandContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));
	disposables.add(service.registerContribution(SessionWorkspaceConversionContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));
	disposables.add(service.registerContribution(QueueDrainContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));
	return { service, stateManager, session, chat, agent: mockAgent, turnTracker, pendingMessages, pendingMessageSenders, admitted, admittedClientContexts, admittedCredentials, titleController, telemetryService, clearAgent: () => agent = undefined, setConversionPending: (pending: boolean) => conversionPending = pending, setSteeringReady: (ready: boolean) => steeringReady = ready };
}

function appliedClientAction(channel: string, session: string, action: IAppliedClientAction['action'], clientId = 'client'): IAppliedClientAction {
	return {
		channel,
		session,
		action,
		clientId,
		clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow),
	};
}

function dispatchedAction(channel: string, session: string, action: IDispatchedAction['action'], rejectionReason?: string): IDispatchedAction {
	return {
		channel,
		session,
		action,
		rejectionReason,
	};
}

function queuedMessage(id: string, text: string): { type: ActionType.ChatPendingMessageSet; kind: PendingMessageKind.Queued; id: string; message: Message } {
	return { type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Queued, id, message: { text, origin: { kind: MessageKind.User } } };
}

function turnEnd(turnId: string, reason: ITurnEnd['reason'] = { kind: 'success' }): ITurnEnd {
	return { session: 'agent-host-session://test', channel: buildDefaultChatUri('agent-host-session://test'), turnId, reason };
}

function outgoingTurn(turnId: string, text = turnId): IOutgoingTurn {
	return {
		session: 'agent-host-session://test',
		chat: 'agent-host-session://test',
		message: { text, origin: { kind: MessageKind.User } },
		turnId,
	};
}

function incomingRequest(session = 'agent-host-session://test', chat = buildDefaultChatUri(session), source: IIncomingRequest['source'] = 'direct'): IIncomingRequest {
	return {
		session,
		chat,
		turnChannel: chat,
		message: { text: 'incoming request', origin: { kind: MessageKind.User } },
		turnId: 'incoming-request',
		source,
		clientId: 'client',
		clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow),
	};
}

function hydrationContext(): IHydrationContext {
	const session = 'agent-host-session://test';
	// The default chat stores under its session.
	return { session, chat: buildDefaultChatUri(session), isDefaultChat: true, storageResource: session };
}

function hydrationTurn(id: string): Turn {
	return {
		id,
		state: TurnState.Complete,
		message: { text: id, origin: { kind: MessageKind.User } },
		responseParts: [],
		usage: undefined,
	};
}

suite('AgentHostChatContributions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		calls = [];
		envelopeRejectionReasons = [];
		FirstMementoContribution.context = undefined;
		SecondMementoContribution.context = undefined;
	});

	test('creates contribution-scoped mementos from their factories', () => {
		let factoryCalls = 0;
		const sharedName = createChatMementoKey<number>('shared', () => ++factoryCalls);
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution, SecondMementoContribution));
		const first = FirstMementoContribution.context!.memento(sharedName, 'agent-host-chat://first');
		const firstAgain = FirstMementoContribution.context!.memento(sharedName, 'agent-host-chat://first');
		const second = SecondMementoContribution.context!.memento(sharedName, 'agent-host-chat://first');

		assert.strictEqual(first, firstAgain);
		assert.deepStrictEqual([first.get(), second.get(), factoryCalls], [1, 2, 2]);
		contributions.dispose();
	});

	test('chat archive contribution persists accepted peer chat actions and logs failures', async () => {
		const session = 'agent-host-session://archive';
		const peerChat = buildChatUri(session, 'peer');
		const failingChat = buildChatUri(session, 'failing-peer');
		const persisted: { session: string; chat: string; archived: boolean }[] = [];
		const workspace: { session: string; chat: string; attached: boolean }[] = [];
		const cleared: { session: string; chat: string | undefined }[] = [];
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error, ...args: unknown[]): void {
				errors.push([message, ...args].map(value => String(value)).join(' '));
			}
		};
		const peerChatPersistenceService: IAgentHostPeerChatPersistenceService = {
			...createLegacyChatMetadataPersistence(createSessionDataService()),
			_serviceBrand: undefined,
			setRead: async () => { },
			setArchived: async (session: URI, chat: URI, archived: boolean) => {
				if (chat.toString() === failingChat) {
					throw new Error('write failed');
				}
				persisted.push({ session: session.toString(), chat: chat.toString(), archived });
			},
		};
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		stateManager.createSession({
			resource: session,
			provider: 'test',
			title: 'Archive',
			status: SessionStatus.IsRead,
			createdAt: '2025-01-01T00:00:00.000Z',
			modifiedAt: '2025-01-01T00:00:00.000Z',
			defaultChat: buildDefaultChatUri(session),
		});
		stateManager.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, buildDefaultChatUri(session)));
		stateManager.addChat(session, failingChat, creationTimeChatStorageResource(session, failingChat, buildDefaultChatUri(session)));
		stateManager.dispatchServerAction(peerChat, { type: ActionType.ChatIsReadChanged, isRead: false });
		stateManager.dispatchServerAction(failingChat, { type: ActionType.ChatIsReadChanged, isRead: false });
		const agent = new class extends MockAgent {
			clearCanvasContinuity(session: URI, chat?: URI): void {
				cleared.push({ session: session.toString(), chat: chat?.toString() });
			}
		}('test');
		disposables.add(toDisposable(() => agent.dispose()));
		const database = new TestSessionDatabase();
		const services = new ServiceCollection(
			[ILogService, logService],
			[IAgentHostStateManager, stateManager],
			[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
			[IAgentHostProviderService, createTestAgentHostProviderService(() => agent)],
			[IAgentHostPeerChatPersistenceService, peerChatPersistenceService],
			[IAgentHostArchivedChatWorkspaceService, {
				_serviceBrand: undefined,
				setChatWorkspaceAttached: async (session: URI, chat: URI, attached: boolean) => { workspace.push({ session: session.toString(), chat: chat.toString(), attached }); },
			} satisfies IAgentHostArchivedChatWorkspaceService],
			[IAgentHostSessionStateStore, createTestSessionStateStore(new AgentHostDatabase(':memory:'), createSessionDataService(database))],
		);
		const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
		const contributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		disposables.add(contributions.registerContribution(ChatArchiveContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));

		contributions.didDispatchAction(dispatchedAction(peerChat, session, { type: ActionType.ChatIsArchivedChanged, isArchived: true }));
		contributions.didDispatchAction(dispatchedAction(peerChat, session, { type: ActionType.ChatIsArchivedChanged, isArchived: false }));
		contributions.didDispatchAction(dispatchedAction(peerChat, session, { type: ActionType.ChatIsArchivedChanged, isArchived: true }, 'rejected'));
		contributions.didDispatchAction(dispatchedAction(buildDefaultChatUri(session), session, { type: ActionType.ChatIsArchivedChanged, isArchived: true }));
		contributions.didDispatchAction(dispatchedAction(failingChat, session, { type: ActionType.ChatIsArchivedChanged, isArchived: true }));
		await timeout(25);
		// Each chat's modified time is written in the background through its own database, which can take longer.
		const modifiedTimes = () => database.setMetadataCalls.filter(call => call.key === AH_CHAT_MODIFIED_TIME_DB_KEY).map(call => JSON.parse(call.value));
		while (modifiedTimes().length < 3) {
			await Event.toPromise(database.onDidChangeMetadata);
		}

		const modifiedTime = Date.parse('2025-01-01T00:00:00.000Z');
		assert.deepStrictEqual({
			persisted,
			workspace,
			cleared,
			errors,
			modifiedTimes: modifiedTimes(),
			peerRead: !!((stateManager.getChatState(peerChat)?.status ?? 0) & SessionStatus.IsRead),
			failingRead: !!((stateManager.getChatState(failingChat)?.status ?? 0) & SessionStatus.IsRead),
		}, {
			persisted: [
				{ session, chat: peerChat, archived: true },
				{ session, chat: peerChat, archived: false },
			],
			workspace: [
				{ session, chat: peerChat, attached: false },
				{ session, chat: peerChat, attached: true },
				{ session, chat: failingChat, attached: false },
			],
			cleared: [
				{ session, chat: peerChat },
				{ session, chat: failingChat },
			],
			errors: [`Error: write failed [ChatArchiveContribution] Failed to persist archived state for ${failingChat}`],
			// The actions here are not reduced, so each chat keeps its creation time.
			modifiedTimes: [
				{ chat: peerChat, modifiedTime },
				{ chat: peerChat, modifiedTime },
				{ chat: failingChat, modifiedTime },
			],
			peerRead: true,
			failingRead: true,
		});
	});

	test('chat archive contribution persists a default-shaped peer and skips the recorded default chat', async () => {
		const session = 'agent-host-session://archive-role';
		const recordedDefault = buildChatUri(session, 'primary');
		const shapedPeer = buildDefaultChatUri(session);
		const persisted: { chat: string; archived: boolean }[] = [];
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		stateManager.createSession({ resource: session, defaultChat: recordedDefault, provider: 'test', title: 'Archive', status: SessionStatus.IsRead, createdAt: '2025-01-01T00:00:00.000Z', modifiedAt: '2025-01-01T00:00:00.000Z' });
		stateManager.addChat(session, shapedPeer, creationTimeChatStorageResource(session, shapedPeer, stateManager.getDefaultChat(session)));
		const agent = new MockAgent('test');
		disposables.add(toDisposable(() => agent.dispose()));
		const services = new ServiceCollection(
			[ILogService, logService],
			[IAgentHostStateManager, stateManager],
			[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
			[IAgentHostProviderService, createTestAgentHostProviderService(() => agent)],
			[IAgentHostPeerChatPersistenceService, {
				...createLegacyChatMetadataPersistence(createSessionDataService()),
				_serviceBrand: undefined,
				setRead: async () => { },
				setArchived: async (_session: URI, chat: URI, archived: boolean) => { persisted.push({ chat: chat.toString(), archived }); },
			} satisfies IAgentHostPeerChatPersistenceService],
			[IAgentHostArchivedChatWorkspaceService, { _serviceBrand: undefined, setChatWorkspaceAttached: async () => { } } satisfies IAgentHostArchivedChatWorkspaceService],
			[IAgentHostSessionStateStore, createTestSessionStateStore(new AgentHostDatabase(':memory:'), createSessionDataService(new TestSessionDatabase()))],
		);
		const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
		const contributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		disposables.add(contributions.registerContribution(ChatArchiveContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));

		contributions.didDispatchAction(dispatchedAction(recordedDefault, session, { type: ActionType.ChatIsArchivedChanged, isArchived: true }));
		contributions.didDispatchAction(dispatchedAction(shapedPeer, session, { type: ActionType.ChatIsArchivedChanged, isArchived: true }));
		await timeout(25);

		assert.deepStrictEqual(persisted, [{ chat: shapedPeer, archived: true }]);
	});

	test('mark unread contribution updates each completed chat while the session is already unread', () => {
		const session = 'agent-host-session://unread';
		const firstPeer = buildChatUri(session, 'first-peer');
		const secondPeer = buildChatUri(session, 'second-peer');
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		stateManager.createSession({
			resource: session,
			provider: 'test',
			title: 'Unread',
			status: SessionStatus.IsRead,
			createdAt: '2025-01-01T00:00:00.000Z',
			modifiedAt: '2025-01-01T00:00:00.000Z',
			defaultChat: buildDefaultChatUri(session),
		});
		stateManager.addChat(session, firstPeer, creationTimeChatStorageResource(session, firstPeer, buildDefaultChatUri(session)));
		stateManager.addChat(session, secondPeer, creationTimeChatStorageResource(session, secondPeer, buildDefaultChatUri(session)));
		const chatReadChanges: { chat: string; isRead: boolean }[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatIsReadChanged) {
				chatReadChanges.push({ chat: envelope.channel, isRead: envelope.action.isRead });
			}
		}));
		const services = new ServiceCollection(
			[ILogService, logService],
			[IAgentHostStateManager, stateManager],
			[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
		);
		const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
		const contributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		disposables.add(contributions.registerContribution(MarkUnreadContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));

		contributions.turnEnd({ session, channel: firstPeer, turnId: 'first', reason: { kind: 'success' } });
		contributions.turnEnd({ session, channel: secondPeer, turnId: 'second', reason: { kind: 'success' } });
		contributions.turnEnd({ session, channel: buildDefaultChatUri(session), turnId: 'default', reason: { kind: 'success' } });
		contributions.turnEnd({ session, channel: firstPeer, turnId: undefined, reason: { kind: 'rejected', error: { errorType: 'requestFailed', message: 'rejected' }, recoverable: true } });

		assert.deepStrictEqual({
			chatReadChanges,
			defaultChatIsRead: !!(stateManager.getChatState(buildDefaultChatUri(session))!.status & SessionStatus.IsRead),
			firstPeerIsRead: !!(stateManager.getChatState(firstPeer)!.status & SessionStatus.IsRead),
			secondPeerIsRead: !!(stateManager.getChatState(secondPeer)!.status & SessionStatus.IsRead),
			sessionIsRead: !!(stateManager.getSessionState(session)!.status & SessionStatus.IsRead),
		}, {
			chatReadChanges: [
				{ chat: firstPeer, isRead: false },
				{ chat: secondPeer, isRead: false },
				{ chat: buildDefaultChatUri(session), isRead: false },
			],
			defaultChatIsRead: false,
			firstPeerIsRead: false,
			secondPeerIsRead: false,
			sessionIsRead: false,
		});
	});

	test('mark unread contribution leaves the parent read when tool and hidden chats complete', () => {
		const session = 'agent-host-session://tool-unread';
		const toolChat = buildChatUri(session, 'tool');
		const hiddenChat = buildChatUri(session, 'hidden');
		const logService = new NullLogService();
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		stateManager.createSession({
			resource: session,
			provider: 'test',
			title: 'Tool unread',
			status: SessionStatus.IsRead,
			createdAt: '2025-01-01T00:00:00.000Z',
			modifiedAt: '2025-01-01T00:00:00.000Z',
			defaultChat: buildDefaultChatUri(session),
		});
		stateManager.addChat(session, toolChat, creationTimeChatStorageResource(session, toolChat, buildDefaultChatUri(session)), {
			origin: { kind: ChatOriginKind.Tool, chat: buildDefaultChatUri(session), toolCallId: 'tool-call' },
		});
		stateManager.addChat(session, hiddenChat, creationTimeChatStorageResource(session, hiddenChat, buildDefaultChatUri(session)), {
			interactivity: ChatInteractivity.Hidden,
		});
		const services = new ServiceCollection(
			[ILogService, logService],
			[IAgentHostStateManager, stateManager],
			[IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager)],
		);
		const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
		const contributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		disposables.add(contributions.registerContribution(MarkUnreadContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));

		contributions.turnEnd({ session, channel: toolChat, turnId: 'tool-turn', reason: { kind: 'success' } });
		contributions.turnEnd({ session, channel: hiddenChat, turnId: 'hidden-turn', reason: { kind: 'success' } });

		assert.deepStrictEqual({
			sessionIsRead: !!(stateManager.getSessionState(session)!.status & SessionStatus.IsRead),
			toolChatIsRead: !!(stateManager.getChatState(toolChat)!.status & SessionStatus.IsRead),
			hiddenChatIsRead: !!(stateManager.getChatState(hiddenChat)!.status & SessionStatus.IsRead),
		}, {
			sessionIsRead: true,
			toolChatIsRead: false,
			hiddenChatIsRead: false,
		});
	});

	test('chat read contribution persists accepted default and peer chat actions and logs failures', async () => {
		const session = 'agent-host-session://read';
		const peerChat = buildChatUri(session, 'peer');
		const failingChat = buildChatUri(session, 'failing-peer');
		const persisted: { session: string; chat: string; isRead: boolean }[] = [];
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error, ...args: unknown[]): void {
				errors.push([message, ...args].map(value => String(value)).join(' '));
			}
		};
		const peerChatPersistenceService: IAgentHostPeerChatPersistenceService = {
			...createLegacyChatMetadataPersistence(createSessionDataService()),
			_serviceBrand: undefined,
			setRead: async (session: URI, chat: URI, isRead: boolean) => {
				if (chat.toString() === failingChat) {
					throw new Error('write failed');
				}
				persisted.push({ session: session.toString(), chat: chat.toString(), isRead });
			},
			setArchived: async () => { },
		};
		const database = new TestSessionDatabase();
		const services = new ServiceCollection(
			[ILogService, logService],
			[IAgentHostPeerChatPersistenceService, peerChatPersistenceService],
			[ISessionDataService, createSessionDataService(database)],
			[IAgentHostSessionStateStore, createTestSessionStateStore(new AgentHostDatabase(':memory:'), createSessionDataService(database))],
		);
		const instantiationService = disposables.add(new InstantiationService(services, /*strict*/ true));
		const contributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		disposables.add(contributions.registerContribution(ChatReadContribution as unknown as IConstructorSignature<IAgentHostChatContribution, [IAgentHostChatContributionContext]> & { readonly id: string }));

		contributions.didDispatchAction(dispatchedAction(peerChat, session, { type: ActionType.ChatIsReadChanged, isRead: true }));
		contributions.didDispatchAction(dispatchedAction(peerChat, session, { type: ActionType.ChatIsReadChanged, isRead: false }));
		contributions.didDispatchAction(dispatchedAction(peerChat, session, { type: ActionType.ChatIsReadChanged, isRead: true }, 'rejected'));
		contributions.didDispatchAction(dispatchedAction(buildDefaultChatUri(session), session, { type: ActionType.ChatIsReadChanged, isRead: true }));
		contributions.didDispatchAction(dispatchedAction(failingChat, session, { type: ActionType.ChatIsReadChanged, isRead: true }));
		await timeout(25);

		assert.deepStrictEqual({ persisted, defaultChatMetadata: database.setMetadataCalls, errors }, {
			persisted: [
				{ session, chat: peerChat, isRead: true },
				{ session, chat: peerChat, isRead: false },
				{ session, chat: buildDefaultChatUri(session), isRead: true },
			],
			defaultChatMetadata: [],
			errors: [`Error: write failed [ChatReadContribution] Failed to persist read state for ${failingChat}`],
		});
	});

	test('deleteMemento drops a keyed entry so it is recreated from its factory', () => {
		const keyed = createChatMementoKey<number, [messageId: string]>('deletable', () => 0);
		disposables.add(createContributions(disposables, FirstMementoContribution));
		const context = FirstMementoContribution.context!;
		const kept = context.memento(keyed, 'agent-host-chat://first', 'keep');
		const dropped = context.memento(keyed, 'agent-host-chat://first', 'drop');
		kept.set(1, undefined);
		dropped.set(2, undefined);

		context.deleteMemento(keyed, 'agent-host-chat://first', 'drop');

		assert.deepStrictEqual([
			context.memento(keyed, 'agent-host-chat://first', 'keep').get(),
			context.memento(keyed, 'agent-host-chat://first', 'drop').get(),
		], [1, 0]);
	});

	test('rejects a second registration of the same contribution id', () => {
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution));

		assert.throws(() => contributions.registerContribution(FirstMementoContribution), /already registered/);
	});

	test('memento cleanup deletes only the selected entry before invoking its callback once', () => {
		const cleaned: number[] = [];
		disposables.add(createContributions(disposables, FirstMementoContribution, SecondMementoContribution));
		const context = FirstMementoContribution.context!;
		const chat = 'agent-host-chat://cleanup';
		const key = createChatMementoKey<number, [messageId: string, retry: number, active: boolean]>('cleanup', () => 0, value => {
			cleaned.push(value);
			context.deleteMemento(key, chat, 'drop', 1, true);
		});
		context.memento(key, chat, 'drop', 1, true).set(1, undefined);
		context.memento(key, chat, 'keep', 1, true).set(2, undefined);
		context.memento(key, chat, 'drop', 2, true).set(3, undefined);
		context.memento(key, chat, 'drop', 1, false).set(4, undefined);
		SecondMementoContribution.context!.memento(key, chat, 'drop', 1, true).set(5, undefined);

		context.deleteMemento(key, chat, 'drop', 1, true);
		context.deleteMemento(key, chat, 'drop', 1, true);

		assert.deepStrictEqual({
			cleaned,
			retained: [
				context.memento(key, chat, 'keep', 1, true).get(),
				context.memento(key, chat, 'drop', 2, true).get(),
				context.memento(key, chat, 'drop', 1, false).get(),
				SecondMementoContribution.context!.memento(key, chat, 'drop', 1, true).get(),
			],
		}, { cleaned: [1], retained: [2, 3, 4, 5] });
	});

	test('memento cleanup owns only the current observable value on chat eviction', () => {
		const cleaned: string[] = [];
		const key = createChatMementoKey('cleanup', () => 'initial', value => cleaned.push(value));
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution));
		const context = FirstMementoContribution.context!;
		const chat = 'agent-host-chat://cleanup';
		const memento = context.memento(key, chat);
		memento.set('replacement', undefined);
		context.memento(key, 'agent-host-chat://retained');
		assert.deepStrictEqual(cleaned, []);

		contributions.disposeChatState(chat);
		contributions.disposeChatState(chat);
		memento.set('detached', undefined);

		assert.deepStrictEqual(cleaned, ['replacement']);
	});

	test('memento cleanup evicts session and owned chats before running any callbacks', () => {
		const cleaned: string[] = [];
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution));
		const context = FirstMementoContribution.context!;
		const session = 'agent-host-session://cleanup';
		const firstChat = buildChatUri(session, 'first');
		const secondChat = buildChatUri(session, 'second');
		const chatKey = createChatMementoKey<string, [messageId: string]>('cleanup', () => '', value => cleaned.push(value));
		const sessionKey = createSessionMementoKey('cleanup', () => 'session', value => {
			cleaned.push(value);
			contributions.disposeSessionState(session);
			context.deleteMemento(chatKey, firstChat, 'one');
		});
		for (const chat of [firstChat, secondChat]) {
			contributions.turnEnd({ session, channel: chat, turnId: 'turn', reason: { kind: 'success' } });
		}
		context.memento(sessionKey, session);
		context.memento(chatKey, firstChat, 'one').set('first', undefined);
		context.memento(chatKey, secondChat, 'two').set('second', undefined);
		context.memento(chatKey, 'agent-host-chat://retained', 'one').set('retained', undefined);
		context.memento(sessionKey, 'agent-host-session://retained').set('retained-session', undefined);

		contributions.disposeSessionState(session);
		contributions.disposeSessionState(session);

		assert.deepStrictEqual(cleaned, ['session', 'first', 'second']);
	});

	test('memento cleanup runs once on contribution unregistration and service disposal', () => {
		const cleaned: string[] = [];
		const chatKey = createChatMementoKey('cleanup', () => 'chat', value => cleaned.push(value));
		const sessionKey = createSessionMementoKey('cleanup', () => 'session', value => cleaned.push(value));
		const contributions = disposables.add(createContributions(disposables));
		const registration = disposables.add(contributions.registerContribution(FirstMementoContribution));
		const first = FirstMementoContribution.context!;
		first.memento(chatKey, 'agent-host-chat://cleanup');
		first.memento(sessionKey, 'agent-host-session://cleanup');

		registration.dispose();
		registration.dispose();
		disposables.add(contributions.registerContribution(SecondMementoContribution));
		const second = SecondMementoContribution.context!;
		second.memento(chatKey, 'agent-host-chat://cleanup').set('second-chat', undefined);
		second.memento(sessionKey, 'agent-host-session://cleanup').set('second-session', undefined);
		contributions.dispose();
		contributions.dispose();
		first.deleteMemento(chatKey, 'agent-host-chat://cleanup');
		second.deleteMemento(sessionKey, 'agent-host-session://cleanup');

		assert.deepStrictEqual(cleaned, ['chat', 'session', 'second-chat', 'second-session']);
	});

	test('memento cleanup logs failures without blocking other values or contributions', () => {
		const cleaned: string[] = [];
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void {
				errors.push(String(message));
			}
		};
		const instantiationService = disposables.add(new InstantiationService(new ServiceCollection([ILogService, logService]), true));
		const contributions = disposables.add(new AgentHostChatContributions(logService, instantiationService));
		disposables.add(contributions.registerContribution(FirstMementoContribution));
		disposables.add(contributions.registerContribution(SecondMementoContribution));
		const failing = createChatMementoKey('failing', () => 'failure', value => {
			cleaned.push(value);
			throw new Error('cleanup failed');
		});
		const succeeding = createSessionMementoKey('succeeding', () => 'success', value => cleaned.push(value));
		FirstMementoContribution.context!.memento(failing, 'agent-host-chat://cleanup');
		FirstMementoContribution.context!.memento(succeeding, 'agent-host-session://cleanup');
		SecondMementoContribution.context!.memento(succeeding, 'agent-host-session://cleanup').set('second', undefined);

		contributions.dispose();
		contributions.dispose();

		assert.deepStrictEqual({ cleaned, errors }, {
			cleaned: ['failure', 'success', 'second'],
			errors: ['[AgentHostChatContributions] Contribution \'firstMemento\' failed to dispose memento: cleanup failed'],
		});
	});

	test('distinguishes memento extra key segments and evicts chat state', () => {
		const keyed = createChatMementoKey<number, [messageId: string, retry: number]>('keyed', () => 0);
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution));
		const context = FirstMementoContribution.context!;
		const first = context.memento(keyed, 'agent-host-chat://first', 'one', 0);
		const second = context.memento(keyed, 'agent-host-chat://first', 'two', 0);
		const retained = context.memento(keyed, 'agent-host-chat://second', 'one', 0);
		first.set(1, undefined);
		second.set(2, undefined);
		retained.set(3, undefined);

		contributions.disposeChatState('agent-host-chat://first');

		assert.deepStrictEqual([first.get(), second.get()], [1, 2]);
		assert.notStrictEqual(context.memento(keyed, 'agent-host-chat://first', 'one', 0), first);
		assert.strictEqual(context.memento(keyed, 'agent-host-chat://first', 'one', 0).get(), 0);
		assert.strictEqual(context.memento(keyed, 'agent-host-chat://second', 'one', 0), retained);
	});

	test('evicts session state and the chat state of the owners passed by the host, not the sessions named by chat URIs', () => {
		const chatKey = createChatMementoKey<number>('chat', () => 0);
		const sessionKey = createSessionMementoKey<number>('session', () => 0);
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution));
		const context = FirstMementoContribution.context!;
		const sessionResource = 'agent-host-session://session';
		const firstChatResource = buildChatUri(sessionResource, 'first');
		const secondChatResource = buildChatUri(sessionResource, 'second');
		// Named by the evicted session's URI but owned by another session.
		const retainedChatResource = buildChatUri(sessionResource, 'retained');
		for (const [channel, session] of [[firstChatResource, sessionResource], [secondChatResource, sessionResource], [retainedChatResource, 'agent-host-session://retained']]) {
			contributions.turnEnd({ session, channel, turnId: 'turn', reason: { kind: 'success' } });
		}
		const firstChat = context.memento(chatKey, firstChatResource);
		const secondChat = context.memento(chatKey, secondChatResource);
		const retainedChat = context.memento(chatKey, retainedChatResource);
		const session = context.memento(sessionKey, sessionResource);

		contributions.disposeSessionState(sessionResource);

		assert.notStrictEqual(context.memento(chatKey, firstChatResource), firstChat);
		assert.notStrictEqual(context.memento(chatKey, secondChatResource), secondChat);
		assert.strictEqual(context.memento(chatKey, retainedChatResource), retainedChat);
		assert.notStrictEqual(context.memento(sessionKey, sessionResource), session);
	});

	test('supports queued-sender mementos keyed by message id', () => {
		interface IQueuedMessageSender {
			readonly messageId: string;
		}
		const queuedSender = createChatMementoKey<IQueuedMessageSender | undefined, [messageId: string]>('queueDrain.sender', () => undefined);
		const contributions = disposables.add(createContributions(disposables, FirstMementoContribution));
		const context = FirstMementoContribution.context!;
		const sender = context.memento(queuedSender, 'agent-host-chat://queue', 'message-1');
		sender.set({ messageId: 'message-1' }, undefined);

		assert.deepStrictEqual(sender.get(), { messageId: 'message-1' });
		assert.strictEqual(context.memento(queuedSender, 'agent-host-chat://queue', 'message-2').get(), undefined);
		contributions.disposeChatState('agent-host-chat://queue');
		assert.strictEqual(context.memento(queuedSender, 'agent-host-chat://queue', 'message-1').get(), undefined);
	});

	test('queue drain skips active and empty chats, and runs leftover steering before queued work', () => {
		const active = createQueueDrainContributions(disposables);
		active.stateManager.dispatchServerAction(active.chat, queuedMessage('active', 'active'));
		active.stateManager.dispatchServerAction(active.chat, chatTurnStarted('active-turn', 'running', '2025-01-01T00:00:00.000Z'));
		active.service.turnEnd({ session: active.session, channel: active.chat, turnId: 'active-turn', reason: { kind: 'localCommand' } });

		const steering = createQueueDrainContributions(disposables);
		steering.stateManager.dispatchServerAction(steering.chat, queuedMessage('queued', 'queued'));
		steering.stateManager.dispatchServerAction(steering.chat, {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'steering',
			message: { text: 'steering', origin: { kind: MessageKind.User } },
		});
		steering.service.turnEnd({ session: steering.session, channel: steering.chat, turnId: 'steering-turn', reason: { kind: 'localCommand' } });

		const empty = createQueueDrainContributions(disposables);
		empty.service.turnEnd({ session: empty.session, channel: empty.chat, turnId: 'empty-turn', reason: { kind: 'localCommand' } });

		// The steering message was never handed to the agent, so nothing else would ever send it.
		assert.deepStrictEqual([active, steering, empty].map(queue => queue.admitted.map(admission => admission.message.text)), [[], ['steering'], []]);
	});

	test('queue drain waits while session workspace conversion is pending', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, queuedMessage('queued', 'queued'));
		queue.setConversionPending(true);

		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'conversion-turn', reason: { kind: 'success' } });
		const admission = queue.service.incomingRequest(incomingRequest(queue.session, queue.chat));

		assert.deepStrictEqual({
			admitted: queue.admitted,
			queuedMessages: queue.stateManager.getSessionState(queue.chat)?.queuedMessages?.map(message => message.message.text),
			admission,
		}, {
			admitted: [],
			queuedMessages: ['queued'],
			admission: {
				kind: 'reject',
				error: {
					errorType: 'workspaceConversionPending',
					message: 'Wait for workspace setup to finish before sending another message.',
				},
				stage: 'validation',
			},
		});
	});

	test('workspace conversion release waits for the affected chat to complete before draining its queue', () => {
		const queue = createQueueDrainContributions(disposables);
		const peer = buildChatUri(queue.session, 'peer');
		queue.stateManager.addChat(queue.session, peer, creationTimeChatStorageResource(queue.session, peer, buildDefaultChatUri(queue.session)));
		queue.setConversionPending(true);
		for (const [chat, text] of [[queue.chat, 'main queued'], [peer, 'peer queued']]) {
			const action = queuedMessage(text, text);
			queue.stateManager.dispatchServerAction(chat, action);
			queue.service.didApplyClientAction(appliedClientAction(chat, queue.session, action));
		}
		const peerAdmission = queue.service.incomingRequest(incomingRequest(queue.session, peer));
		assert.deepStrictEqual({
			admitted: queue.admitted.length, peerAdmission: peerAdmission.kind,
			queued: [queue.chat, peer].map(chat => queue.stateManager.getChatState(chat)?.queuedMessages?.map(message => message.message.text)),
		}, { admitted: 0, peerAdmission: 'reject', queued: [['main queued'], ['peer queued']] });
		queue.setConversionPending(false);
		const admittedOnRelease = queue.admitted.length;
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'continuation', reason: { kind: 'success' } });
		assert.deepStrictEqual({
			admittedOnRelease,
			admitted: queue.admitted.map(turn => ({ chat: turn.channel, message: turn.message.text })),
			peerQueue: queue.stateManager.getChatState(peer)?.queuedMessages?.map(message => message.message.text),
		}, {
			admittedOnRelease: 0,
			admitted: [{ chat: queue.chat, message: 'main queued' }],
			peerQueue: ['peer queued'],
		});
	});

	for (const kind of ['cancelled', 'error'] as const) {
		test(`a ${kind} workspace-change turn retains queued work in every chat`, () => {
			const queue = createQueueDrainContributions(disposables);
			const peer = buildChatUri(queue.session, 'peer');
			queue.stateManager.addChat(queue.session, peer, creationTimeChatStorageResource(queue.session, peer, buildDefaultChatUri(queue.session)));
			queue.setConversionPending(true);
			for (const chat of [queue.chat, peer]) {
				const action = queuedMessage(chat, 'queued task');
				queue.stateManager.dispatchServerAction(chat, action);
				queue.service.didApplyClientAction(appliedClientAction(chat, queue.session, action));
			}
			queue.service.turnEnd({
				session: queue.session,
				channel: queue.chat,
				turnId: 'workspace-change',
				reason: kind === 'error' ? { kind, error: { errorType: 'test', message: 'failed' }, resumable: false } : { kind },
			});
			assert.deepStrictEqual({
				admitted: queue.admitted,
				admission: queue.service.incomingRequest(incomingRequest(queue.session, queue.chat)).kind,
				queued: [queue.chat, peer].map(chat => queue.stateManager.getChatState(chat)?.queuedMessages?.map(message => message.message.text)),
			}, { admitted: [], admission: 'accept', queued: [['queued task'], ['queued task']] });
		});
	}

	test('queue drain captures senders, handles pending actions, and honors reordering', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'running', '2025-01-01T00:00:00.000Z'));
		const first = queuedMessage('first', 'first');
		const second = queuedMessage('second', 'second');
		const reordered: IAppliedClientAction['action'] = { type: ActionType.ChatQueuedMessagesReordered, order: ['second', 'first'] };
		const removed: IAppliedClientAction['action'] = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Queued, id: 'first' };
		queue.stateManager.dispatchServerAction(queue.chat, first);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, first, 'first-client'));
		queue.stateManager.dispatchServerAction(queue.chat, second);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, second, 'second-client'));
		queue.stateManager.dispatchServerAction(queue.chat, reordered);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, reordered, 'reorder-client'));
		queue.stateManager.dispatchServerAction(queue.chat, removed);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, removed, 'remove-client'));
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('active-turn', 1));
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active-turn', reason: { kind: 'localCommand' } });

		assert.deepStrictEqual({
			pendingMessages: queue.pendingMessages.map(message => message?.message.text),
			admitted: queue.admitted.map(admission => [admission.message.text, admission.clientId]),
		}, {
			pendingMessages: [],
			admitted: [['second', 'second-client']],
		});
	});

	test('queue drain retains the queuing connection source and resolves its latest token only when work is runnable', async () => {
		const queue = createQueueDrainContributions(disposables);
		const resource = 'https://api.github.com';
		const source = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }));
		await source.authenticate({ resource, token: 'queued-original' }, [resource]);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'running', '2025-01-01T00:00:00.000Z'));
		const action = queuedMessage('scoped', 'scoped queued work');
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction({ ...appliedClientAction(queue.chat, queue.session, action, 'scoped-client'), credentials: source });
		await source.authenticate({ resource, token: 'queued-rotated' }, [resource]);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('active-turn', 1));
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active-turn', reason: { kind: 'success' } });
		assert.deepStrictEqual({
			sameConnection: queue.admittedCredentials[0] === source,
			credential: queue.admittedCredentials[0]?.getCredential({ resource })?.token,
			actor: queue.admitted[0]?.clientId,
		}, { sameConnection: true, credential: 'queued-rotated', actor: 'scoped-client' });
	});

	for (const sourceKind of ['closed connection', 'revoked snapshot'] as const) {
		test(`queue drain forwards a non-renewable ${sourceKind} to the normal visible failure path`, async () => {
			const queue = createQueueDrainContributions(disposables);
			const resource = 'https://api.github.com';
			queue.agent.getProtectedResources = () => [{ resource }];
			let usable = true;
			const scope = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }));
			await scope.authenticate({ resource, token: 'original' }, [resource]);
			const credentials = sourceKind === 'closed connection' ? scope : captureCredentialSource({
				getCredential: () => ({ resource, token: 'original', revision: 1, expiresAt: undefined, isUsable: () => usable }),
			}, [{ resource }]);
			queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active', 'running', '2025-01-01T00:00:00.000Z'));
			const action = queuedMessage('pending', 'pending work');
			queue.stateManager.dispatchServerAction(queue.chat, action);
			queue.service.didApplyClientAction({ ...appliedClientAction(queue.chat, queue.session, action), credentials });
			scope.dispose();
			usable = false;
			queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('active', 1));
			queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active', reason: { kind: 'success' } });
			assert.deepStrictEqual({
				admitted: queue.admitted.length,
				originalSource: queue.admittedCredentials[0] === credentials,
				pending: queue.stateManager.getChatState(queue.chat)?.queuedMessages,
			}, { admitted: 1, originalSource: true, pending: undefined });
			assert.throws(() => captureCredentialSource(queue.admittedCredentials[0]!, [{ resource }]), { code: AhpErrorCodes.AuthRequired });
		});
	}

	for (const kind of [PendingMessageKind.Queued, PendingMessageKind.Steering]) {
		test(`queue drain preserves disconnected ${kind} work and resumes once with a fresh sponsor`, async () => {
			const queue = createQueueDrainContributions(disposables);
			queue.setSteeringReady(false);
			const resource = 'https://api.github.com';
			queue.agent.getProtectedResources = () => [{ resource }];
			const changed = disposables.add(new Emitter<void>());
			let current: IAgentHostCredentialSource | undefined;
			const source = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }, undefined, undefined, chat => {
				assert.strictEqual(chat, queue.chat);
				return { onDidChange: changed.event, resolve: () => current };
			}));
			await source.authenticate({ resource, token: 'original' }, [resource]);
			current = source;
			queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active', 'running', '2025-01-01T00:00:00.000Z'));
			const action = { ...queuedMessage('pending', 'pending work'), kind };
			queue.stateManager.dispatchServerAction(queue.chat, action);
			queue.service.didApplyClientAction({ ...appliedClientAction(queue.chat, queue.session, action, 'original-client'), credentials: source });
			source.dispose();
			current = undefined;
			queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('active', 1));
			queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active', reason: { kind: 'success' } });
			changed.fire();
			const waiting = {
				pending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.id),
				active: queue.stateManager.getActiveTurnId(queue.chat),
				admitted: queue.admitted.length,
				telemetry: queue.telemetryService.events.length,
			};
			const fresh = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }));
			current = fresh;
			changed.fire();
			const beforeAuthentication = queue.admitted.length;
			await fresh.authenticate({ resource, token: 'fresh' }, [resource]);
			changed.fire();
			await fresh.authenticate({ resource, token: 'later-rotation' }, [resource]);
			fresh.dispose();
			changed.fire();
			assert.deepStrictEqual({
				waiting,
				beforeAuthentication,
				admitted: queue.admitted.map(turn => [turn.message.text, turn.clientId]),
				captured: queue.admittedCredentials[0]?.getCredential({ resource })?.token,
				pending: queue.stateManager.getChatState(queue.chat)?.queuedMessages,
				listening: changed.hasListeners(),
			}, {
				waiting: { pending: ['pending'], active: undefined, admitted: 0, telemetry: 0 },
				beforeAuthentication: 0,
				admitted: [['pending work', 'original-client']],
				captured: 'fresh',
				pending: undefined,
				listening: false,
			});
		});
	}

	test('queue drain waits for the principal resource even when the provider marks it optional', async () => {
		const queue = createQueueDrainContributions(disposables);
		const resource = 'https://api.github.com';
		queue.agent.getProtectedResources = () => [{ resource, required: false }];
		const changed = disposables.add(new Emitter<void>());
		const principal = { apiOrigin: resource, userId: '123' };
		const fresh = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }, principal));
		const credentials: IAgentHostCredentialSource = {
			principal,
			getCredential: request => fresh.getCredential(request),
			createQueuedCredentialSource: () => ({ onDidChange: changed.event, resolve: () => fresh }),
		};
		const action = queuedMessage('pending', 'pending work');
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction({ ...appliedClientAction(queue.chat, queue.session, action), credentials });
		const waiting = queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.id);
		const before = queue.admitted.length;
		await fresh.authenticate({ resource, token: 'principal-token' }, [resource]);
		changed.fire();
		assert.deepStrictEqual({
			waiting, before, admitted: queue.admitted.length,
			captured: queue.admittedCredentials[0]?.getCredential({ resource })?.token,
		}, { waiting: ['pending'], before: 0, admitted: 1, captured: 'principal-token' });
	});

	for (const outcome of ['cancelled', 'error'] as const) {
		for (const previouslyWaiting of [false, true]) {
			test(`queue drain does not retry ${previouslyWaiting ? 'waiting' : 'unstarted'} messages on credential events after ${outcome}`, async () => {
				const queue = createQueueDrainContributions(disposables);
				const resource = 'https://api.github.com';
				queue.agent.getProtectedResources = () => [{ resource }];
				const changed = disposables.add(new Emitter<void>());
				let current: IAgentHostCredentialSource | undefined = undefined;
				const source = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }, undefined, undefined,
					() => ({ onDidChange: changed.event, resolve: () => current })));
				await source.authenticate({ resource, token: 'live' }, [resource]);
				queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active', 'running', '2025-01-01T00:00:00.000Z'));
				const action = queuedMessage('pending', 'pending work');
				queue.stateManager.dispatchServerAction(queue.chat, action);
				queue.service.didApplyClientAction({ ...appliedClientAction(queue.chat, queue.session, action), credentials: source });
				if (previouslyWaiting) {
					queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('active', 1));
					queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active', reason: { kind: 'success' } });
					queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active', 'new user request', '2025-01-01T00:00:01.000Z'));
				}
				const error = { errorType: 'requestFailed', message: 'failed' };
				queue.stateManager.dispatchServerAction(queue.chat, outcome === 'cancelled'
					? { type: ActionType.ChatTurnCancelled, turnId: 'active', duration: 1 }
					: { type: ActionType.ChatError, turnId: 'active', duration: 1, part: { kind: ResponsePartKind.Error, error, resumable: false } });
				queue.service.turnEnd({
					session: queue.session, channel: queue.chat, turnId: 'active',
					reason: outcome === 'cancelled' ? { kind: 'cancelled' } : { kind: 'error', error, resumable: false },
				});
				current = source;
				changed.fire();
				const paused = {
					admitted: queue.admitted.length,
					pending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.id),
				};
				queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('retry', 'new user request', '2025-01-01T00:00:02.000Z'));
				queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('retry', 1));
				queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'retry', reason: { kind: 'success' } });
				assert.deepStrictEqual({ paused, admittedAfterUserRequest: queue.admitted.length }, {
					paused: { admitted: 0, pending: ['pending'] }, admittedAfterUserRequest: 1,
				});
			});
		}
	}

	for (const cleanup of ['message', 'chat'] as const) {
		test(`queue drain releases pending credential listeners when the ${cleanup} is removed`, async () => {
			const queue = createQueueDrainContributions(disposables);
			const changed = disposables.add(new Emitter<void>());
			const source = disposables.add(new AgentHostAuthenticationScope(async params => params, () => { }, undefined, undefined,
				() => ({ onDidChange: changed.event, resolve: () => undefined })));
			queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active', 'running', '2025-01-01T00:00:00.000Z'));
			const action = queuedMessage('pending', 'pending work');
			queue.stateManager.dispatchServerAction(queue.chat, action);
			queue.service.didApplyClientAction({ ...appliedClientAction(queue.chat, queue.session, action), credentials: source });
			const before = changed.hasListeners();
			if (cleanup === 'message') {
				const remove = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Queued, id: action.id } as const;
				queue.stateManager.dispatchServerAction(queue.chat, remove);
				queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, remove));
			} else {
				queue.stateManager.removeSession(queue.session);
			}
			changed.fire();
			assert.deepStrictEqual({ before, after: changed.hasListeners(), admitted: queue.admitted.length }, { before: true, after: false, admitted: 0 });
		});
	}

	test('queue drain keeps per-message senders across removal and ignores duplicate handoff', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active', 'Working', '2026-10-14T00:00:00.000Z'));
		const first: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'first',
			message: { text: 'first', origin: { kind: MessageKind.User } },
		};
		const second: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'second',
			message: { text: 'second', origin: { kind: MessageKind.User } },
		};
		const removeFirst: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageRemoved,
			kind: PendingMessageKind.Steering,
			id: 'first',
		};
		const removeSecond: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageRemoved,
			kind: PendingMessageKind.Steering,
			id: 'second',
		};

		queue.stateManager.dispatchServerAction(queue.chat, first);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, first, 'first-client'));
		queue.stateManager.dispatchServerAction(queue.chat, second);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, second, 'second-client'));
		queue.stateManager.dispatchServerAction(queue.chat, removeFirst);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, removeFirst, 'first-client'));
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, { type: ActionType.ChatQueuedMessagesReordered, order: [] }, 'other-client'));
		queue.stateManager.dispatchServerAction(queue.chat, removeSecond);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, removeSecond, 'second-client'));
		queue.stateManager.dispatchServerAction(queue.chat, second);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, { type: ActionType.ChatQueuedMessagesReordered, order: [] }, 'other-client'));

		assert.deepStrictEqual({
			messages: queue.pendingMessages.map(message => message?.id),
			senders: queue.pendingMessageSenders,
		}, {
			messages: ['first', 'second', 'second'],
			senders: ['first-client', 'second-client', undefined],
		});
	});

	test('queue drain delivers independent steering once with per-message senders', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'Working', '2026-10-08T00:00:00.000Z'));
		for (const id of ['a', 'b']) {
			const action: IAppliedClientAction['action'] = {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering, id, message: { text: id, origin: { kind: MessageKind.User } },
			};
			queue.stateManager.dispatchServerAction(queue.chat, action);
			queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action, `client-${id}`));
			queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action, `client-${id}`));
		}
		const remove: IDispatchedAction['action'] = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id: 'a' };
		queue.stateManager.dispatchServerAction(queue.chat, remove);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, remove));
		assert.deepStrictEqual({
			delivered: queue.pendingMessages.map(message => message?.id),
			senders: queue.pendingMessageSenders,
			pending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.id),
		}, { delivered: ['a', 'b'], senders: ['client-a', 'client-b'], pending: ['b'] });
	});

	test('queue drain withdraws steering the user removes mid-turn, but not steering the agent consumed', () => {
		const queue = createQueueDrainContributions(disposables);
		const withdrawn: string[] = [];
		queue.agent.withdrawSteeringMessage = (_chat, id) => { withdrawn.push(id); };
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'Working', '2026-10-17T00:00:00.000Z'));
		for (const id of ['removed-by-user', 'consumed-by-agent']) {
			const steer: IAppliedClientAction['action'] = {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering, id, message: { text: id, origin: { kind: MessageKind.User } },
			};
			queue.stateManager.dispatchServerAction(queue.chat, steer);
			queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, steer));
		}
		const userRemoval: IAppliedClientAction['action'] = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id: 'removed-by-user' };
		queue.stateManager.dispatchServerAction(queue.chat, userRemoval);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, userRemoval));
		const agentCleanup: IDispatchedAction['action'] = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id: 'consumed-by-agent' };
		queue.stateManager.dispatchServerAction(queue.chat, agentCleanup);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, agentCleanup));

		assert.deepStrictEqual({
			handedToAgent: queue.pendingMessages.map(message => message?.id),
			withdrawn,
		}, {
			handedToAgent: ['removed-by-user', 'consumed-by-agent'],
			withdrawn: ['removed-by-user'],
		});
	});

	test('queue drain holds independent steering until a turn starts', () => {
		const queue = createQueueDrainContributions(disposables);
		const steer: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering, id: 'a', message: { text: 'A', origin: { kind: MessageKind.User } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steer);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steer));
		const before = [...queue.pendingMessages];
		const start: IDispatchedAction['action'] = chatTurnStarted('active-turn', 'Working', '2026-10-08T00:00:00.000Z');
		queue.stateManager.dispatchServerAction(queue.chat, start);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, start));
		assert.deepStrictEqual({ before, after: queue.pendingMessages.map(message => message?.id) }, { before: [], after: ['a'] });
	});

	test('queue drain retries deferred steering when provider progress arrives', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.setSteeringReady(false);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'Working', '2026-10-08T00:00:00.000Z'));
		const steer: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering, id: 'a', message: { text: 'A', origin: { kind: MessageKind.User } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steer);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steer));
		const before = [...queue.pendingMessages];
		queue.setSteeringReady(true);
		const progress: IDispatchedAction['action'] = {
			type: ActionType.ChatResponsePart, turnId: 'active-turn',
			part: { kind: ResponsePartKind.Markdown, id: 'part', content: 'Working' },
		};
		queue.stateManager.dispatchServerAction(queue.chat, progress);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, progress));
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, progress));
		assert.deepStrictEqual({ before, after: queue.pendingMessages.map(message => message?.id) }, { before: [], after: ['a'] });
	});

	test('queue drain clears deferred independent steering when its turn is cancelled', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.setSteeringReady(false);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'Working', '2026-10-08T00:00:00.000Z'));
		const steer: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering, id: 'a', message: { text: 'A', origin: { kind: MessageKind.User } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steer);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steer));
		queue.stateManager.dispatchServerAction(queue.chat, { type: ActionType.ChatTurnCancelled, turnId: 'active-turn', duration: 0 });
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active-turn', reason: { kind: 'cancelled' } });
		assert.deepStrictEqual({
			delivered: queue.pendingMessages,
			pending: queue.stateManager.getChatState(queue.chat)?.queuedMessages,
		}, { delivered: [], pending: undefined });
	});

	test('queue drain clears accepted steering cancelled before SDK consumption and can run queued work later', () => {
		const queue = createQueueDrainContributions(disposables);
		const start: IDispatchedAction['action'] = chatTurnStarted('active-turn', 'Working', '2026-10-14T00:00:00.000Z');
		queue.stateManager.dispatchServerAction(queue.chat, start);
		const steer: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageSet, kind: PendingMessageKind.Steering,
			id: 'accepted', message: { text: 'A', origin: { kind: MessageKind.User } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steer);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steer));
		queue.stateManager.dispatchServerAction(queue.chat, queuedMessage('queued', 'Later'));
		queue.stateManager.dispatchServerAction(queue.chat, { type: ActionType.ChatTurnCancelled, turnId: 'active-turn', duration: 0 });
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active-turn', reason: { kind: 'cancelled' } });
		const afterCancellation = queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.id);
		const admittedOnCancel = queue.admitted.length;
		queue.stateManager.dispatchServerAction(queue.chat, { ...start, turnId: 'next-turn' });
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, { ...start, turnId: 'next-turn' }));
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('next-turn', 0));
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'next-turn', reason: { kind: 'success' } });
		assert.deepStrictEqual({
			delivered: queue.pendingMessages.map(message => message?.id),
			afterCancellation, admittedOnCancel,
			admitted: queue.admitted.map(turn => turn.message.text),
		}, { delivered: ['accepted'], afterCancellation: ['queued'], admittedOnCancel: 0, admitted: ['Later'] });
	});

	function startTurn(queue: ReturnType<typeof createQueueDrainContributions>, turnId: string): void {
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted(turnId, 'Working', '2026-10-17T00:00:00.000Z'));
	}

	function completeTurn(queue: ReturnType<typeof createQueueDrainContributions>, turnId = queue.stateManager.getActiveTurnId(queue.chat)!): void {
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete(turnId, 1));
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId, reason: { kind: 'success' } });
	}

	function sendSteering(queue: ReturnType<typeof createQueueDrainContributions>, id: string, text: string): void {
		const steer: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering, id, message: { text, origin: { kind: MessageKind.User } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steer);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, steer));
	}

	test('queue drain runs steering sent as the turn ends as the next turn instead of leaving it stuck', () => {
		const queue = createQueueDrainContributions(disposables);
		startTurn(queue, 'active-turn');
		// The agent already finished its work, so it can no longer take steering for this turn.
		queue.setSteeringReady(false);
		sendSteering(queue, 'late', 'Also update the docs');
		completeTurn(queue, 'active-turn');

		assert.deepStrictEqual({
			nextTurn: queue.admitted.map(admission => ({ text: admission.message.text, sender: admission.clientId })),
			stillPending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.message.text),
		}, {
			nextTurn: [{ text: 'Also update the docs', sender: 'client' }],
			stillPending: undefined,
		});
	});

	test('queue drain hands steering to the agent with the provenance of its author', () => {
		const queue = createQueueDrainContributions(disposables);
		const handedToAgent: unknown[] = [];
		queue.agent.sendSteeringMessage = (_chat, message, _sender, provenance) => {
			handedToAgent.push([message.id, provenance]);
			return true;
		};
		startTurn(queue, 'active-turn');
		sendSteering(queue, 'person', 'Also update the docs');
		const delegated: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'coordinator',
			message: { text: 'Check the tests', origin: { kind: MessageKind.Agent }, _meta: toAgentMessageDelegationMeta({ sourceSession: 'copilot:/coordinator', sourceChat: 'copilot:/coordinator/chat' }) },
		};
		queue.stateManager.dispatchServerAction(queue.chat, delegated);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, delegated));

		assert.deepStrictEqual(handedToAgent, [
			['person', { kind: 'user' }],
			['coordinator', { kind: 'agent', id: 'copilot:/coordinator/chat' }],
		]);
	});

	test('queue drain runs steering the agent hands back unsent as the next turn instead of dropping it', async () => {
		const queue = createQueueDrainContributions(disposables);
		const handBack = new DeferredPromise<boolean>();
		const handedToAgent: string[] = [];
		queue.agent.sendSteeringMessage = (_chat, message) => {
			handedToAgent.push(message.id);
			return handBack.p;
		};
		startTurn(queue, 'active-turn');
		sendSteering(queue, 'late', 'Also update the docs');
		// The turn ends while the agent is still preparing the steering message.
		completeTurn(queue, 'active-turn');
		const admittedWhileAgentHeldIt = queue.admitted.map(admission => admission.message.text);
		handBack.complete(false);
		await timeout(0);

		assert.deepStrictEqual({
			handedToAgent,
			admittedWhileAgentHeldIt,
			nextTurn: queue.admitted.map(admission => admission.message.text),
			stillPending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.message.text),
		}, {
			handedToAgent: ['late'],
			admittedWhileAgentHeldIt: [],
			nextTurn: ['Also update the docs'],
			stillPending: undefined,
		});
	});

	test('queue drain steers the running turn with steering the agent hands back after an earlier turn ended', async () => {
		const queue = createQueueDrainContributions(disposables);
		const handBack = new DeferredPromise<boolean>();
		const handedToAgent: string[] = [];
		queue.agent.sendSteeringMessage = (_chat, message) => {
			handedToAgent.push(message.id);
			return handedToAgent.length === 1 ? handBack.p : true;
		};
		startTurn(queue, 'first-turn');
		sendSteering(queue, 'late', 'Also update the docs');
		// A new turn is already running by the time the agent hands the message back.
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('first-turn', 1));
		startTurn(queue, 'second-turn');
		handBack.complete(false);
		await timeout(0);

		assert.deepStrictEqual({ handedToAgent, admitted: queue.admitted }, { handedToAgent: ['late', 'late'], admitted: [] });
	});

	/** Starts a turn with a queued message and two steering messages the agent holds until the test settles them. */
	function holdTwoSteeringMessages(queue: ReturnType<typeof createQueueDrainContributions>): Map<string, DeferredPromise<boolean>> {
		const handoffs = new Map<string, DeferredPromise<boolean>>();
		queue.agent.sendSteeringMessage = (_chat, message) => {
			const handoff = new DeferredPromise<boolean>();
			handoffs.set(message.id, handoff);
			return handoff.p;
		};
		startTurn(queue, 'active-turn');
		const queued = queuedMessage('queued', 'Later');
		queue.stateManager.dispatchServerAction(queue.chat, queued);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, queued));
		sendSteering(queue, 'late', 'Also update the docs');
		sendSteering(queue, 'failing', 'And the changelog');
		return handoffs;
	}

	function consumeSteering(queue: ReturnType<typeof createQueueDrainContributions>, id: string): void {
		const consumed: IDispatchedAction['action'] = { type: ActionType.ChatPendingMessageRemoved, kind: PendingMessageKind.Steering, id };
		queue.stateManager.dispatchServerAction(queue.chat, consumed);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, consumed));
	}

	test('queue drain runs handed-back steering as the next turn once another held steering message fails to send', async () => {
		const queue = createQueueDrainContributions(disposables);
		const handoffs = holdTwoSteeringMessages(queue);
		completeTurn(queue, 'active-turn');
		// The agent hands the first message back unsent while it still holds the second.
		handoffs.get('late')!.complete(false);
		await timeout(0);
		const admittedWhileAgentHeldOne = queue.admitted.map(admission => admission.message.text);
		// Sending the second message fails, so the agent clears it and reports it as handled.
		consumeSteering(queue, 'failing');
		handoffs.get('failing')!.complete(true);
		await timeout(0);

		assert.deepStrictEqual({
			handedToAgent: [...handoffs.keys()],
			admittedWhileAgentHeldOne,
			nextTurn: queue.admitted.map(admission => admission.message.text),
			stillPending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.message.text),
		}, {
			handedToAgent: ['late', 'failing'],
			admittedWhileAgentHeldOne: [],
			nextTurn: ['Also update the docs'],
			stillPending: ['Later'],
		});
	});

	test('queue drain does not start queued work when steering the agent held settles after the turn was cancelled', async () => {
		const queue = createQueueDrainContributions(disposables);
		const handoffs = holdTwoSteeringMessages(queue);
		queue.stateManager.dispatchServerAction(queue.chat, { type: ActionType.ChatTurnCancelled, turnId: 'active-turn', duration: 0 });
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active-turn', reason: { kind: 'cancelled' } });
		// The agent drops both messages because the turn was cancelled.
		for (const [id, handoff] of handoffs) {
			consumeSteering(queue, id);
			handoff.complete(true);
		}
		await timeout(0);

		assert.deepStrictEqual({
			admitted: queue.admitted.map(admission => admission.message.text),
			stillPending: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.message.text),
		}, {
			admitted: [],
			stillPending: ['Later'],
		});
	});

	test('queue drain runs late steering before queued messages, then the queued messages in order', () => {
		const queue = createQueueDrainContributions(disposables);
		startTurn(queue, 'active-turn');
		for (const [id, text] of [['queued-1', 'First queued'], ['queued-2', 'Second queued']]) {
			const queued = queuedMessage(id, text);
			queue.stateManager.dispatchServerAction(queue.chat, queued);
			queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, queued));
		}
		queue.setSteeringReady(false);
		sendSteering(queue, 'late', 'Also update the docs');
		completeTurn(queue, 'active-turn');
		completeTurn(queue);
		completeTurn(queue);

		assert.deepStrictEqual(queue.admitted.map(admission => admission.message.text), ['Also update the docs', 'First queued', 'Second queued']);
	});

	test('queue drain runs the first of several late steering messages as the next turn and steers it with the rest', () => {
		const queue = createQueueDrainContributions(disposables);
		startTurn(queue, 'active-turn');
		queue.setSteeringReady(false);
		sendSteering(queue, 'late-1', 'First late');
		sendSteering(queue, 'late-2', 'Second late');
		completeTurn(queue, 'active-turn');
		// Once the agent is running the new turn, it can take the remaining steering message.
		queue.setSteeringReady(true);
		const progress: IDispatchedAction['action'] = {
			type: ActionType.ChatResponsePart, turnId: queue.stateManager.getActiveTurnId(queue.chat)!,
			part: { kind: ResponsePartKind.Markdown, id: 'part', content: 'Working' },
		};
		queue.stateManager.dispatchServerAction(queue.chat, progress);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, progress));

		assert.deepStrictEqual({
			nextTurn: queue.admitted.map(admission => admission.message.text),
			steeredIntoIt: queue.pendingMessages.map(message => message?.message.text),
		}, {
			nextTurn: ['First late'],
			steeredIntoIt: ['Second late'],
		});
	});

	test('queue drain keeps queued work waiting while the agent still holds steering after its turn ends', () => {
		const queue = createQueueDrainContributions(disposables);
		startTurn(queue, 'active-turn');
		const queued = queuedMessage('queued', 'Later');
		queue.stateManager.dispatchServerAction(queue.chat, queued);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, queued));
		sendSteering(queue, 'held', 'Also update the docs');
		completeTurn(queue, 'active-turn');
		const admittedWhileAgentHeldIt = queue.admitted.map(admission => admission.message.text);
		// The agent delivers the steering message as its own turn.
		const steeringTurn: IDispatchedAction['action'] = {
			type: ActionType.ChatTurnStarted, turnId: 'steering-turn',
			startedAt: '2026-10-17T00:00:00.000Z',
			message: { text: 'Also update the docs', origin: { kind: MessageKind.User } },
			queuedMessageId: 'held',
		};
		queue.stateManager.dispatchServerAction(queue.chat, steeringTurn);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steeringTurn));
		completeTurn(queue, 'steering-turn');

		assert.deepStrictEqual({
			handedToAgent: queue.pendingMessages.map(message => message?.id),
			admittedWhileAgentHeldIt,
			admitted: queue.admitted.map(admission => admission.message.text),
		}, {
			handedToAgent: ['held'],
			admittedWhileAgentHeldIt: [],
			admitted: ['Later'],
		});
	});

	test('queue drain forwards server-dispatched steering to the provider', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, {
			type: ActionType.ChatTurnStarted,
			turnId: 'active-turn',
			startedAt: '2025-01-01T00:00:00.000Z',
			message: { text: 'running', origin: { kind: MessageKind.Agent } },
		});
		const steering: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'server-steering',
			message: { text: 'change direction', origin: { kind: MessageKind.Agent } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steering);

		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steering));

		assert.deepStrictEqual({
			messages: queue.pendingMessages.map(message => message?.id),
			senders: queue.pendingMessageSenders,
		}, {
			messages: ['server-steering'],
			senders: [undefined],
		});
	});

	test('queue drain forwards a handoff as prompt text with the initiating client', () => {
		const queue = createQueueDrainContributions(disposables);
		const clientContext = { ...createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow), assignmentContext: 'caller-context' };
		queue.turnTracker.turnStarted(queue.agent, queue.chat, queue.session, 'active-turn', undefined, undefined, 'default', undefined, undefined, clientContext, 'initiating-client');
		startTurn(queue, 'active-turn');
		const message = { text: '/rename Suggested title', origin: { kind: MessageKind.Tool } };
		const queued = { ...queuedMessage('handoff', message.text), message };
		queue.stateManager.dispatchServerAction(queue.chat, queued);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, queued));
		completeTurn(queue, 'active-turn');

		assert.deepStrictEqual({
			admitted: queue.admitted.map(({ clientId, message }) => ({ clientId, message })),
			clientContext: queue.admittedClientContexts[0],
		}, {
			admitted: [{ clientId: 'initiating-client', message }],
			clientContext,
		});
		queue.turnTracker.turnCompleted(queue.chat, 'active-turn', 'success');
	});

	test('queue drain does not consume queued work when server steering cleanup follows cancellation', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'running', '2025-01-01T00:00:00.000Z'));
		const queued = queuedMessage('queued', 'stay paused');
		queue.stateManager.dispatchServerAction(queue.chat, queued);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, queued));
		const steering: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'steering',
			message: { text: 'change direction', origin: { kind: MessageKind.Agent } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steering);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, steering));
		queue.stateManager.dispatchServerAction(queue.chat, {
			type: ActionType.ChatTurnCancelled,
			turnId: 'active-turn',
			duration: 1,
		});
		const removed: IDispatchedAction['action'] = {
			type: ActionType.ChatPendingMessageRemoved,
			kind: PendingMessageKind.Steering,
			id: 'steering',
		};
		queue.stateManager.dispatchServerAction(queue.chat, removed);
		queue.service.didDispatchAction(dispatchedAction(queue.chat, queue.session, removed));

		assert.deepStrictEqual({
			admitted: queue.admitted,
			queued: queue.stateManager.getChatState(queue.chat)?.queuedMessages?.map(message => message.message.text),
			pendingMessages: queue.pendingMessages.map(message => message?.id),
		}, {
			admitted: [],
			queued: ['stay paused'],
			pendingMessages: ['steering'],
		});
	});

	test('queue drain does not forward client-dispatched steering twice', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'running', '2025-01-01T00:00:00.000Z'));
		const steering: IAppliedClientAction['action'] = {
			type: ActionType.ChatPendingMessageSet,
			kind: PendingMessageKind.Steering,
			id: 'client-steering',
			message: { text: 'change direction', origin: { kind: MessageKind.User } },
		};
		queue.stateManager.dispatchServerAction(queue.chat, steering);
		queue.service.didDispatchAction({
			...dispatchedAction(queue.chat, queue.session, steering),
			origin: { clientId: 'client', clientSeq: 1 },
		});
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, steering));

		assert.deepStrictEqual({
			messages: queue.pendingMessages.map(message => message?.id),
			senders: queue.pendingMessageSenders,
		}, {
			messages: ['client-steering'],
			senders: ['client'],
		});
	});

	test('queue drain defers stale queued actions until a resumable turn completes', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('resumable-turn', 'running', '2025-01-01T00:00:00.000Z'));
		queue.stateManager.dispatchServerAction(queue.chat, {
			type: ActionType.ChatError,
			turnId: 'resumable-turn',
			duration: 1,
			part: { kind: ResponsePartKind.Error, error: { errorType: 'requestFailed', message: 'failed' }, resumable: true },
		});
		const queued = queuedMessage('queued', 'queued');
		queue.stateManager.dispatchServerAction(queue.chat, queued);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, queued));
		const admittedWhileFailed = queue.admitted.map(admission => admission.message.text);

		queue.stateManager.dispatchServerAction(queue.chat, { type: ActionType.ChatTurnResume, turnId: 'resumable-turn' });
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('resumable-turn', 2));
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'resumable-turn', reason: { kind: 'success' } });

		assert.deepStrictEqual({
			admittedWhileFailed,
			admittedAfterCompletion: queue.admitted.map(admission => admission.message.text),
		}, {
			admittedWhileFailed: [],
			admittedAfterCompletion: ['queued'],
		});
	});

	test('queue drain falls back after chat-memento eviction', () => {
		const queue = createQueueDrainContributions(disposables);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnStarted('active-turn', 'running', '2025-01-01T00:00:00.000Z'));
		const action = queuedMessage('queued', 'queued');
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action, 'original-client'));
		queue.service.disposeChatState(queue.chat);
		queue.stateManager.dispatchServerAction(queue.chat, chatTurnComplete('active-turn', 1));
		queue.service.turnEnd({ session: queue.session, channel: queue.chat, turnId: 'active-turn', reason: { kind: 'localCommand' } });

		assert.deepStrictEqual(queue.admitted, [{
			channel: queue.chat,
			message: { text: 'queued', origin: { kind: MessageKind.User } },
			clientId: undefined,
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
		}]);
	});

	test('queue drain dispatches no-agent errors itself', () => {
		const queue = createQueueDrainContributions(disposables);
		const actions: ActionType[] = [];
		const errorTypes: string[] = [];
		disposables.add(queue.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatPendingMessageSet || envelope.action.type === ActionType.ChatTurnStarted || envelope.action.type === ActionType.ChatError) {
				actions.push(envelope.action.type);
			}
			if (envelope.action.type === ActionType.ChatError) {
				errorTypes.push(envelope.action.part.error.errorType);
			}
		}));
		queue.clearAgent();
		const action = queuedMessage('queued', 'queued');
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action));

		assert.deepStrictEqual({ actions, errorTypes }, {
			actions: [ActionType.ChatPendingMessageSet, ActionType.ChatTurnStarted, ActionType.ChatError],
			errorTypes: ['noAgent'],
		});
	});

	test('queue drain intercepts local commands and seeds their suggested title', async () => {
		const queue = createQueueDrainContributions(disposables);
		const action = queuedMessage('rename', '/rename Suggested title');
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action));
		await timeout(25);
		await timeout(25);

		assert.deepStrictEqual({
			admitted: queue.admitted,
			provisionalTitles: queue.titleController.provisionalTitles,
		}, {
			admitted: [],
			provisionalTitles: ['Suggested title'],
		});
	});

	test('does not handle bang commands from non-user messages', () => {
		const contributions = createBuiltInContributions(disposables);
		const dispositions = [
			MessageKind.Agent,
			MessageKind.Tool,
			MessageKind.Automation,
			MessageKind.SystemNotification,
		].map(origin => contributions.service.incomingRequest({
			...incomingRequest(contributions.session),
			message: { text: '!echo hi', origin: { kind: origin } },
		}).kind);

		assert.deepStrictEqual(dispositions, [
			'accept',
			'accept',
			'accept',
			'accept',
		]);
	});

	test('continues to handle rename commands from agent messages', () => {
		const contributions = createBuiltInContributions(disposables);
		const disposition = contributions.service.incomingRequest({
			...incomingRequest(contributions.session),
			message: { text: '/rename Agent title', origin: { kind: MessageKind.Agent } },
		});

		assert.deepStrictEqual(disposition, { kind: 'handled' });
	});

	test('queue drain forwards agent-originated bang messages', () => {
		const queue = createQueueDrainContributions(disposables);
		const action = {
			...queuedMessage('agent-bang', '!echo hi'),
			message: { text: '!echo hi', origin: { kind: MessageKind.Agent } },
		} satisfies PendingMessage & { type: ActionType.ChatPendingMessageSet };
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action));

		assert.deepStrictEqual(queue.admitted.map(({ message }) => message), [{
			text: '!echo hi',
			origin: { kind: MessageKind.Agent },
		}]);
	});

	test('queue drain reports queued telemetry source', () => {
		const queue = createQueueDrainContributions(disposables);
		const action = queuedMessage('queued', 'queued');
		queue.stateManager.dispatchServerAction(queue.chat, action);
		queue.service.didApplyClientAction(appliedClientAction(queue.chat, queue.session, action));

		assert.ok(queue.telemetryService.events.some(event =>
			event.eventName === 'agentHost.userMessageSent'
			&& readEventDataString(event.data, 'source') === 'queued'
		));
	});

	test('runs contributions in order while preserving registration order for ties', () => {
		const contributions = disposables.add(createContributions(disposables, OrderedFirstContribution, OrderedSecondContribution, OrderedThirdContribution));
		contributions.turnEnd(turnEnd('ordered'));

		assert.deepStrictEqual(calls, ['second', 'first', 'third']);
	});

	test('runs envelope contributions in order while preserving registration order for ties', () => {
		const contributions = disposables.add(createContributions(disposables, OrderedFirstEnvelopeContribution, OrderedSecondEnvelopeContribution, OrderedThirdEnvelopeContribution));
		contributions.didDispatchAction(dispatchedAction('agent-host-chat://test', 'agent-host-session://test', { type: ActionType.ChatQueuedMessagesReordered, order: [] }));

		assert.deepStrictEqual(calls, ['second', 'first', 'third']);
	});

	test('dispatches outgoing turns in contribution order while preserving registration order for ties', async () => {
		const contributions = disposables.add(createContributions(disposables, OrderedFirstOutgoingTurnContribution, OrderedSecondOutgoingTurnContribution, OrderedThirdOutgoingTurnContribution));
		await contributions.outgoingTurn(outgoingTurn('ordered'));

		assert.deepStrictEqual(calls, ['second', 'first', 'third']);
	});

	test('a queued suggestion that starts its turn at once leaves no record of its take behind', () => {
		const contributions = createBuiltInContributions(disposables);
		const chat = buildDefaultChatUri(contributions.session);
		const action = { ...queuedMessage('taken', 'Yes, go ahead'), message: { text: 'Yes, go ahead', origin: { kind: MessageKind.User }, _meta: withNextActionSuggestion(undefined, { id: 'suggestion' }) } };
		contributions.stateManager.dispatchServerAction(chat, action);
		// As the host does: every dispatched envelope reaches the contributions.
		disposables.add(contributions.stateManager.onDidEmitEnvelope(envelope => contributions.service.didDispatchAction(dispatchedAction(envelope.channel, contributions.session, envelope.action))));
		contributions.service.didApplyClientAction(appliedClientAction(chat, contributions.session, action));
		const nap = [...(contributions.service as unknown as { _registeredContributions: Map<unknown, { readonly id: string; readonly context: IAgentHostChatContributionContext }> })._registeredContributions.values()].find(r => r.id === NextActionPredictionContribution.id)!;
		assert.deepStrictEqual({
			started: contributions.stateManager.getChatState(chat)?.activeTurn?.message.text,
			queuedTake: nap.context.memento(createChatMementoKey<boolean, [messageId: string]>('nextActionPrediction.queuedTake', () => false), chat, 'taken').get(),
		}, { started: 'Yes, go ahead', queuedTake: false });
	});

	test('runs built-in turn-end contributions in the original sequence', () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);
		contributions.service.turnEnd(turnEnd('built-in-order'));

		assert.deepStrictEqual(observed, ['checkpointAndChangeset', 'sessionWorkspaceConversion', 'scheduledChatMoves', 'queueDrain', 'githubReferences', 'sessionTitle', 'markUnread']);
	});

	for (const source of ['direct', 'queued'] as const) {
		test(`refreshes repository roots for every working directory before a ${source} turn`, () => {
			const contributions = createBuiltInContributions(disposables);
			const directories = [URI.file('/work/first'), URI.file('/work/second')];
			const requests: { directory: string; refreshIfNone: boolean | undefined }[] = [];
			contributions.agentConfigService.getEffectiveWorkingDirectories = () => directories.map(directory => directory.toString());
			contributions.gitService.getRepositoryRoot = async (directory, options) => {
				requests.push({ directory: directory.toString(), refreshIfNone: options?.refreshIfNone });
				return undefined;
			};

			const disposition = contributions.service.incomingRequest(incomingRequest(contributions.session, buildDefaultChatUri(contributions.session), source));

			assert.deepStrictEqual({ disposition, requests }, {
				disposition: { kind: 'accept' },
				requests: directories.map(directory => ({ directory: directory.toString(), refreshIfNone: true })),
			});
		});
	}

	test('refreshes repository roots before end-of-turn checkpoint capture', () => {
		const contributions = createBuiltInContributions(disposables);
		const observed: string[] = [];
		contributions.agentConfigService.getEffectiveWorkingDirectories = () => [URI.file('/work').toString()];
		contributions.gitService.getRepositoryRoot = async () => {
			observed.push('gitRepositoryRoots');
			return undefined;
		};
		contributions.checkpointService.captureTurnCheckpoint = async () => { observed.push('checkpointAndChangeset'); };

		contributions.service.turnEnd(turnEnd('root-refresh-order'));

		assert.deepStrictEqual(observed, ['gitRepositoryRoots', 'checkpointAndChangeset']);
	});

	test('cancelled turns refresh tracked changesets without capturing a completed Git checkpoint', () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);
		const calls: Array<{ channel: string; turnId: string | undefined }> = [];
		contributions.changesets.onTurnComplete = (channel, turnId) => { calls.push({ channel, turnId }); };
		const turn = turnEnd('cancelled', { kind: 'cancelled' });
		contributions.service.turnEnd(turn);
		assert.deepStrictEqual({ calls, checkpoint: observed.includes('checkpointAndChangeset') }, {
			calls: [{ channel: turn.channel, turnId: turn.turnId }, { channel: turn.session, turnId: turn.turnId }],
			checkpoint: false,
		});
	});

	test('refreshes repository roots for completed and cancelled turns, not rejected or resumable requests', () => {
		const contributions = createBuiltInContributions(disposables);
		const refreshed: string[] = [];
		contributions.agentConfigService.getEffectiveWorkingDirectories = channel => [URI.file(`/work/${URI.parse(channel).authority}`).toString()];
		contributions.gitService.getRepositoryRoot = async directory => {
			refreshed.push(directory.path);
			return undefined;
		};
		const error = { errorType: 'requestFailed', message: 'failed' };

		for (const reason of [
			{ kind: 'success' },
			{ kind: 'cancelled' },
			{ kind: 'error', error, resumable: false },
			{ kind: 'error', error, resumable: true },
			{ kind: 'rejected', error, recoverable: true },
			{ kind: 'localCommand' },
		] satisfies ITurnEnd['reason'][]) {
			contributions.service.turnEnd({ ...turnEnd('root-refresh', reason), channel: `agent-host-session://${reason.kind}-${reason.kind === 'error' ? reason.resumable : false}` });
		}

		assert.deepStrictEqual(refreshed, [
			'/work/success-false',
			'/work/cancelled-false',
			'/work/error-false',
		]);
	});

	test('refreshes the target chat directories instead of its owning session directories', () => {
		const contributions = createBuiltInContributions(disposables);
		const directories = [URI.file('/work/peer')];
		const peerChat = buildChatUri(contributions.session, 'peer');
		const lookups: string[] = [];
		contributions.stateManager.addChat(contributions.session, peerChat, creationTimeChatStorageResource(contributions.session, peerChat, buildDefaultChatUri(contributions.session)), { title: 'Peer' });
		contributions.agentConfigService.getEffectiveWorkingDirectories = channel => channel === peerChat ? directories.map(directory => directory.toString()) : [URI.file('/work/parent').toString()];
		contributions.gitService.getRepositoryRoot = async directory => {
			lookups.push(directory.toString());
			return undefined;
		};

		contributions.service.incomingRequest(incomingRequest(contributions.session, peerChat));
		contributions.service.turnEnd({ ...turnEnd('peer-root-refresh'), channel: peerChat });

		assert.deepStrictEqual(lookups, [directories[0].toString(), directories[0].toString()]);
	});

	test('skips repository refresh for turns without working directories', () => {
		const contributions = createBuiltInContributions(disposables);
		let lookups = 0;
		contributions.gitService.getRepositoryRoot = async () => {
			lookups++;
			return undefined;
		};

		contributions.service.incomingRequest(incomingRequest());
		contributions.service.turnEnd(turnEnd('workspaceless-root-refresh'));

		assert.strictEqual(lookups, 0);
	});

	test('logs repository refresh failures without blocking turn admission', async () => {
		const contributions = createBuiltInContributions(disposables);
		const warnings: string[] = [];
		contributions.agentConfigService.getEffectiveWorkingDirectories = () => [URI.file('/work').toString()];
		contributions.logService.warn = message => { warnings.push(String(message)); };
		contributions.gitService.getRepositoryRoot = async () => { throw new Error('refresh failed'); };

		const disposition = contributions.service.incomingRequest(incomingRequest());
		await timeout(0);

		assert.deepStrictEqual({ disposition, warnings }, {
			disposition: { kind: 'accept' },
			warnings: [`[GitRepositoryRoots] Failed to refresh repository root for ${URI.file('/work').toString()}`],
		});
	});

	for (const reason of [
		{ kind: 'success' },
		{ kind: 'error', error: { errorType: 'requestFailed', message: 'failed' }, resumable: false },
	] satisfies ITurnEnd['reason'][]) {
		for (const rejected of [false, true]) {
			for (const owner of ['session', 'defaultChat', 'peerChat'] as const) {
				test(`${owner} ${reason.kind} schedules tracked changes without waiting for checkpoint capture that ${rejected ? 'rejects' : 'resolves'}`, async () => {
					const contributions = createBuiltInContributions(disposables);
					const checkpoint = new DeferredPromise<void>();
					const captures: { session: string; chat: string; turnId: string }[] = [];
					const recomputes: Parameters<IAgentHostChangesetService['onTurnComplete']>[] = [];
					const refreshes: Parameters<IAgentHostChangesetService['refreshSessionChangeset']>[] = [];
					const warnings: string[] = [];
					contributions.checkpointService.captureTurnCheckpoint = (session, chat, turnId) => {
						captures.push({ session: session.toString(), chat: chat.toString(), turnId });
						return checkpoint.p;
					};
					contributions.changesets.onTurnComplete = (...args) => { recomputes.push(args); };
					contributions.changesets.refreshSessionChangeset = (...args) => { refreshes.push(args); };
					contributions.logService.warn = message => { warnings.push(String(message)); };
					const channel = owner === 'session' ? contributions.session
						: owner === 'defaultChat' ? buildDefaultChatUri(contributions.session)
							: buildChatUri(contributions.session, 'peer');
					const turn: ITurnEnd = {
						...turnEnd('checkpoint-pending', reason),
						channel,
						clientContext: createUnknownAgentHostClientTelemetryContext(AgentHostClientType.EditorWindow),
					};

					contributions.service.turnEnd(turn);
					const whilePending = { recomputes: [...recomputes], refreshes: [...refreshes] };
					if (rejected) {
						await checkpoint.error(new Error('checkpoint failed'));
					} else {
						await checkpoint.complete();
					}
					await timeout(0);

					const expected = [
						[channel, turn.turnId, turn.clientContext],
						...(channel === turn.session ? [] : [[turn.session, turn.turnId, turn.clientContext]]),
					];
					assert.deepStrictEqual({ captures, whilePending, recomputes, refreshes, warnings }, {
						captures: [{ session: turn.session, chat: channel, turnId: turn.turnId }],
						whilePending: { recomputes: expected, refreshes: [] },
						recomputes: expected,
						refreshes: [],
						warnings: rejected ? [`[AgentSideEffects] Turn checkpoint capture failed for ${turn.session}/${turn.turnId}: checkpoint failed`] : [],
					});
				});
			}
		}
	}

	test('reconciles GitHub references after every started turn outcome', () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);

		contributions.service.turnEnd(turnEnd('success'));
		contributions.service.turnEnd(turnEnd('cancelled', { kind: 'cancelled' }));
		contributions.service.turnEnd(turnEnd('error', {
			kind: 'error',
			error: { errorType: 'requestFailed', message: 'failed' },
			resumable: false,
		}));

		assert.strictEqual(observed.filter(entry => entry === 'githubReferences').length, 3);
	});

	test('reconciles the pull request of the folder the turn ran in', () => {
		const contributions = createBuiltInContributions(disposables);
		const session = 'agent-host-session://folders';
		const sessionFolder = 'file:///session';
		const peerFolder = 'file:///peer';
		contributions.stateManager.createSession({
			resource: session,
			provider: 'test',
			title: 'Folders',
			status: SessionStatus.IsRead,
			createdAt: '2025-01-01T00:00:00.000Z',
			modifiedAt: '2025-01-01T00:00:00.000Z',
			workingDirectories: [sessionFolder],
			defaultChat: buildDefaultChatUri(session),
		});
		const sessionFolderChat = buildChatUri(session, 'session-folder');
		const peerFolderChat = buildChatUri(session, 'peer-folder');
		contributions.stateManager.addChat(session, sessionFolderChat, creationTimeChatStorageResource(session, sessionFolderChat, buildDefaultChatUri(session)), { workingDirectories: [sessionFolder] });
		contributions.stateManager.addChat(session, peerFolderChat, creationTimeChatStorageResource(session, peerFolderChat, buildDefaultChatUri(session)), { workingDirectories: [peerFolder] });

		for (const channel of [session, buildDefaultChatUri(session), sessionFolderChat, peerFolderChat]) {
			contributions.service.turnEnd({ session, channel, turnId: channel, reason: { kind: 'success' } });
		}

		assert.deepStrictEqual({
			attachments: contributions.gitStateService.pullRequestAttachments,
			pending: contributions.gitStateService.pendingPullRequestReconciliations,
		}, {
			// The session reconciles the session folder's pull request; the peer chat reconciles its own folder's.
			attachments: [session, session, session, peerFolderChat],
			pending: [],
		});
	});

	test('resumable errors defer checkpoint capture until the logical turn ends', () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);
		contributions.service.turnEnd(turnEnd('resumable-error', {
			kind: 'error',
			error: { errorType: 'requestFailed', message: 'failed' },
			resumable: true,
		}));

		assert.deepStrictEqual({
			checkpointAndChangeset: observed.includes('checkpointAndChangeset'),
			queueDrain: observed.includes('queueDrain'),
			markUnread: observed.includes('markUnread'),
		}, {
			checkpointAndChangeset: false,
			queueDrain: false,
			markUnread: true,
		});
	});

	test('does not resurface a read session when an admission-rejected turn ends', () => {
		const contributions = createBuiltInContributions(disposables);
		const readChanges: boolean[] = [];
		disposables.add(contributions.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.SessionIsReadChanged) {
				readChanges.push(envelope.action.isRead);
			}
		}));

		contributions.service.turnEnd(turnEnd('rejected', {
			kind: 'rejected',
			error: { errorType: 'noAgent', message: 'No agent found for session' },
			recoverable: true,
		}));
		const rejectedReadChanges = [...readChanges];
		contributions.service.turnEnd(turnEnd('error', {
			kind: 'error',
			error: { errorType: 'requestFailed', message: 'failed' },
			resumable: false,
		}));

		assert.deepStrictEqual({
			rejectedReadChanges,
			errorReadChanges: readChanges,
		}, {
			rejectedReadChanges: [],
			errorReadChanges: [false],
		});
	});

	test('skips all built-in turn-end contributions for rejected requests', () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);
		contributions.service.turnEnd(turnEnd('rejected', {
			kind: 'rejected',
			error: { errorType: 'noAgent', message: 'No agent found for session' },
			recoverable: true,
		}));

		assert.deepStrictEqual({
			checkpointAndChangeset: observed.includes('checkpointAndChangeset'),
			queueDrain: observed.includes('queueDrain'),
			githubReferences: observed.includes('githubReferences'),
			sessionTitle: observed.includes('sessionTitle'),
			markUnread: observed.includes('markUnread'),
			scheduledChatMoves: observed.includes('scheduledChatMoves'),
		}, {
			checkpointAndChangeset: false,
			queueDrain: false,
			githubReferences: false,
			sessionTitle: false,
			markUnread: false,
			scheduledChatMoves: false,
		});
	});

	test('drains the queue but skips other turn-end contributions for local commands', () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);
		contributions.service.turnEnd(turnEnd('local-command', { kind: 'localCommand' }));

		assert.deepStrictEqual({
			queueDrain: observed.includes('queueDrain'),
			checkpointAndChangeset: observed.includes('checkpointAndChangeset'),
			githubReferences: observed.includes('githubReferences'),
			sessionTitle: observed.includes('sessionTitle'),
			markUnread: observed.includes('markUnread'),
		}, {
			queueDrain: true,
			checkpointAndChangeset: false,
			githubReferences: false,
			sessionTitle: false,
			markUnread: false,
		});
	});

	test('captures each root turn title strategy before sending and preserves it through completion', async () => {
		const titles = createSessionTitleContributions(disposables);
		const agent = disposables.add(new MockAgent());
		const strategies = ['activeAgent', 'utility', 'deferred'] as const;
		for (const strategy of strategies) {
			titles.titleController.titleGenerationStrategies.set(titles.session, strategy);
			titles.turnTracker.turnStarted(agent, titles.peerChat, titles.session, strategy, undefined, undefined, 'default', undefined, undefined);
			await titles.service.outgoingTurn({
				session: titles.session, chat: titles.peerChat, turnId: strategy,
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			});
		}
		titles.titleController.titleGenerationStrategies.set(titles.session, 'utility');
		for (const strategy of strategies) {
			titles.turnTracker.turnCompleted(titles.peerChat, strategy, 'success');
		}
		assert.deepStrictEqual(titles.telemetryService.events.map(event => {
			const data = event.data as { turnId: string; titleGenerationStrategy?: string };
			return { turnId: data.turnId, strategy: data.titleGenerationStrategy };
		}), strategies.map(strategy => ({ turnId: strategy, strategy })));
	});

	test('does not attach root title strategy to subagent turns or turns that already ended', async () => {
		const titles = createSessionTitleContributions(disposables);
		const agent = disposables.add(new MockAgent());
		const child = buildSubagentChatUri(titles.session, 'child');
		for (const chat of [titles.defaultChat, child]) {
			titles.turnTracker.turnStarted(agent, chat, titles.session, 'turn', undefined, undefined, 'default', undefined, undefined, undefined, undefined, undefined, chat === child ? 'child' : undefined);
			if (chat === titles.defaultChat) {
				titles.turnTracker.turnCompleted(chat, 'turn', 'cancelled');
			}
			await titles.service.outgoingTurn({
				session: titles.session, chat, turnId: 'turn',
				message: { text: 'hello', origin: { kind: MessageKind.User } },
			});
			titles.turnTracker.turnCompleted(chat, 'turn', 'success');
		}
		assert.deepStrictEqual(titles.telemetryService.events.map(event => {
			const data = event.data as { titleGenerationStrategy?: string };
			return data.titleGenerationStrategy;
		}), [undefined, undefined]);
	});

	test('places the workspace snapshot between the Markdown plan and chat surface instructions on a Copilot first turn', async () => {
		const workspace = URI.file('/workspace');
		const contributions = createBuiltInContributions(disposables, undefined, true, undefined, undefined, undefined, workspace);
		await contributions.fileService.writeFile(URI.joinPath(workspace, 'meta.json'), VSBuffer.fromString(''));
		const chat = buildDefaultChatUri(contributions.session);
		const message = { text: 'first-turn-send-order', origin: { kind: MessageKind.User } } as const;
		contributions.stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnStarted, turnId: 'first-turn', startedAt: '2025-01-01T00:00:00.000Z', message });
		const result = await contributions.service.outgoingTurn({ session: contributions.session, chat, message, turnId: 'first-turn', workingDirectories: [workspace] });

		assert.deepStrictEqual((result.instructions ?? []).map(instruction => ['<rich_plan_markdown>', '<workspace_info>', '<terminal_chat>'].find(tag => instruction.includes(tag)) ?? instruction), ['<rich_plan_markdown>', '<workspace_info>', '<terminal_chat>', 'rename instruction']);
	});

	test('runs built-in outgoing-turn contributions in the original sequence', async () => {
		const contributions = createBuiltInContributions(disposables, undefined, true);
		configureRemoteSessionReply(contributions.stateManager, contributions.session);
		const sideChat = buildChatUri(contributions.session, 'side');
		contributions.stateManager.addChat(contributions.session, sideChat, creationTimeChatStorageResource(contributions.session, sideChat, buildDefaultChatUri(contributions.session)), {
			title: 'Side Chat',
			origin: { kind: ChatOriginKind.SideChat, chat: buildDefaultChatUri(contributions.session), turnId: 'source-turn' },
		});
		contributions.stateManager.dispatchServerAction(contributions.session, {
			type: ActionType.SessionServerToolsChanged,
			tools: [{ name: SessionServerToolName.CheckoutPullRequestSession, description: 'Check out', inputSchema: { type: 'object' } }],
		});
		const text = 'built-in-send-order https://github.com/owner/repo/pull/1';
		const result = await contributions.service.outgoingTurn({
			session: contributions.session,
			chat: sideChat,
			message: { text, origin: { kind: MessageKind.User } },
			turnId: 'built-in-send-order',
		});

		assert.deepStrictEqual((result.instructions ?? []).map(instruction => {
			if (instruction.includes('<rich_plan_markdown>')) {
				return 'markdownPlanRichLinks';
			}
			if (instruction.includes('<terminal_chat>')) {
				return 'chatSurface';
			}
			if (instruction.includes('<remote_session_origin>')) {
				return 'remoteSessionOrigin';
			}
			if (instruction === 'rename instruction') {
				return 'sessionTitle';
			}
			if (instruction.includes('<pull_request_references>')) {
				return 'pullRequestCheckoutHint';
			}
			return undefined;
		}), ['markdownPlanRichLinks', 'chatSurface', 'remoteSessionOrigin', 'sessionTitle', 'pullRequestCheckoutHint']);
		assert.deepStrictEqual(result.message, { text: injectSideChatContext(text), origin: { kind: MessageKind.User } });
	});

	test('supplies stable remote reply instructions on every turn without changing the task text', async () => {
		const contributions = createBuiltInContributions(disposables);
		configureRemoteSessionReply(contributions.stateManager, contributions.session);
		const messages = ['Exact initial task', 'Exact follow-up task'].map(text => ({ text, origin: { kind: MessageKind.Agent } }));
		const results: IOutgoingTurnContributionResult[] = [];
		for (const [index, message] of messages.entries()) {
			results.push(await contributions.service.outgoingTurn({
				session: contributions.session, chat: buildDefaultChatUri(contributions.session), message, turnId: `${index}`,
			}));
		}
		const instruction = results[0].instructions?.[0] ?? '';
		assert.deepStrictEqual({
			messages: results.map(result => result.message),
			stableInstructions: results[0].instructions?.length === 1 && results[0].instructions[0] === results[1].instructions?.[0],
			exactOrigin: instruction.includes('session "origin"') && instruction.includes('exact originating chat'),
			toolDiscovery: instruction.includes('Load send_remote_message with tool search if needed'),
			noPolling: instruction.includes('do not sleep or poll'),
			noRetry: instruction.includes('Do not retry uncertain delivery'),
		}, { messages, stableInstructions: true, exactOrigin: true, toolDiscovery: true, noPolling: true, noRetry: true });
	});

	test('remote reply guidance requires reports for delegated work without acknowledgement loops', async () => {
		const contributions = createBuiltInContributions(disposables);
		configureRemoteSessionReply(contributions.stateManager, contributions.session);
		const result = await contributions.service.outgoingTurn({
			session: contributions.session, chat: buildDefaultChatUri(contributions.session),
			message: { text: 'Check whether the repository exists', origin: { kind: MessageKind.Agent } }, turnId: 'report-back',
		});
		const instruction = result.instructions?.[0] ?? '';
		assert.deepStrictEqual({
			noImplicitForwarding: instruction.includes('Final answers are not forwarded'),
			requiredBeforeFinishing: instruction.includes('send_remote_message with session "origin" before ending your turn'),
			followUps: instruction.includes('including follow-ups'),
			noReminderRequired: instruction.includes('For each delegated task'),
			blockers: instruction.includes('results, blockers, or questions'),
			explicitOptOut: instruction.includes('unless explicitly told not to report back'),
			noAcknowledgementLoop: instruction.includes('Do not acknowledge messages with no new task or question'),
			honestDelivery: instruction.includes('Only claim delivery after "sent" or "queued"'),
			visibleFailure: instruction.includes('report failures here'),
		}, {
			noImplicitForwarding: true, requiredBeforeFinishing: true, followUps: true, noReminderRequired: true,
			blockers: true, explicitOptOut: true, noAcknowledgementLoop: true, honestDelivery: true, visibleFailure: true,
		});
	});

	test('a restored turn loses a model router decision call whose decisions chat is gone', async () => {
		const { service, stateManager, session } = createBuiltInContributions(disposables);
		const defaultChat = buildDefaultChatUri(session);
		const kept = buildSubagentChatUri(session, 'kept');
		stateManager.addChat(session, kept, kept, { origin: { kind: ChatOriginKind.Tool, chat: defaultChat, toolCallId: 'kept' }, interactivity: ChatInteractivity.ReadOnly });
		const decision = (toolCallId: string, chat: string): ResponsePart => ({
			kind: ResponsePartKind.ToolCall,
			toolCall: {
				status: ToolCallStatus.Completed, toolCallId, toolName: 'model_router_decision', displayName: 'Model Router Decision', invocationMessage: 'Daily: Picked quick',
				confirmed: ToolCallConfirmationReason.NotNeeded, success: true, pastTenseMessage: 'Daily: Picked quick', _meta: toToolCallMeta({ toolKind: 'modelRouterDecision', subagentChatUri: chat }),
			},
		});
		// A failed turn is saved whole, so it comes back with the decision calls it had.
		const turns = await service.hydrateTurns(
			{ session, chat: defaultChat, isDefaultChat: true, storageResource: creationTimeChatStorageResource(session, defaultChat, defaultChat) },
			[{ ...hydrationTurn('failed'), responseParts: [decision('kept', kept), decision('lost', buildSubagentChatUri(session, 'lost'))] }],
		);
		assert.deepStrictEqual(turns.map(turn => turn.responseParts.map(part => part.kind === ResponsePartKind.ToolCall ? part.toolCall.toolCallId : part.kind)), [['kept']]);
	});

	test('restores remote reply guidance from session metadata independently of compacted history', async () => {
		const first = createBuiltInContributions(disposables);
		const metadata = configureRemoteSessionReply(first.stateManager, first.session);
		const restoredMetadata: Record<string, unknown> = JSON.parse(JSON.stringify(metadata));
		const restored = createBuiltInContributions(disposables);
		configureRemoteSessionReply(restored.stateManager, restored.session, { metadata: restoredMetadata });
		await restored.service.hydrateTurns({ session: restored.session, chat: buildDefaultChatUri(restored.session), isDefaultChat: true, storageResource: creationTimeChatStorageResource(restored.session, buildDefaultChatUri(restored.session), buildDefaultChatUri(restored.session)) }, [hydrationTurn('compacted-history')]);
		const message: Message = { text: 'Continue the exact task', origin: { kind: MessageKind.Agent } };
		const result = await restored.service.outgoingTurn({
			session: restored.session, chat: buildDefaultChatUri(restored.session), message, turnId: 'restored-turn',
		});
		assert.deepStrictEqual({
			message: result.message,
			hasReplyGuidance: result.instructions?.some(instruction => instruction.includes('<remote_session_origin>')),
			requiresReport: result.instructions?.some(instruction => instruction.includes('send_remote_message with session "origin" before ending your turn')),
		}, { message, hasReplyGuidance: true, requiresReport: true });
	});

	test('omits remote reply guidance when the origin or enabled reply tool is absent', async () => {
		const contributions = createBuiltInContributions(disposables);
		const turn: IOutgoingTurn = {
			session: contributions.session, chat: buildDefaultChatUri(contributions.session),
			message: { text: 'Task', origin: { kind: MessageKind.User } }, turnId: 'guidance-gates',
		};
		configureRemoteSessionReply(contributions.stateManager, contributions.session, { metadata: {} });
		const noOrigin = await contributions.service.outgoingTurn(turn);
		configureRemoteSessionReply(contributions.stateManager, contributions.session, { enabled: false });
		const noTool = await contributions.service.outgoingTurn(turn);
		configureRemoteSessionReply(contributions.stateManager, contributions.session);
		const enabled = await contributions.service.outgoingTurn(turn);
		configureRemoteSessionReply(contributions.stateManager, contributions.session, { enabled: false });
		const disabledAgain = await contributions.service.outgoingTurn(turn);
		assert.deepStrictEqual([noOrigin, noTool, enabled, disabledAgain].map(result =>
			result.instructions?.some(instruction => instruction.includes('<remote_session_origin>')) ?? false,
		), [false, false, true, false]);
	});

	test('awaits external session adoption before later outgoing contributions', async () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables);
		class FollowingAdoptionContribution extends TestContribution {
			static readonly id = 'followingAdoption';
			readonly order = 61;
			onOutgoingTurn(): undefined {
				observed.push('following');
				return undefined;
			}
		}
		disposables.add(contributions.service.registerContribution(FollowingAdoptionContribution));
		contributions.stateManager.setSessionMeta(contributions.session, withSessionExternal(undefined, true));
		await contributions.sessionRegistry.register(URI.parse(contributions.session), {
			provider: 'test', startTime: 1, source: 'discovery',
		}, { checkTombstone: true });
		disposables.add(contributions.sessionRegistry.onDidAdoptSession(() => observed.push('adopted')));

		await contributions.service.outgoingTurn({
			session: contributions.session,
			chat: buildDefaultChatUri(contributions.session),
			turnId: 'adoption-order',
			message: { text: 'Continue', origin: { kind: MessageKind.User } },
		});
		assert.deepStrictEqual(observed, ['adopted', 'following']);
	});

	test('adds artifact guidance only to the first turn of a chat', async () => {
		const contributions = createBuiltInContributions(disposables, undefined, true);
		const integrations = [{ id: 'test.example', label: 'Example', description: 'Example resources', automationOptions: [] }];
		disposables.add(contributions.artifactIntegrationDirectory.register('window', {
			access: { acquireArtifact: async () => { throw new Error('Unused'); } },
			integrations: constObservable(integrations),
		}));
		const instruction = createArtifactIntegrationsInstruction(integrations);
		const defaultChat = buildDefaultChatUri(contributions.session);
		const peerChat = buildChatUri(contributions.session, 'peer-artifacts');
		const restoredChat = buildChatUri(contributions.session, 'restored-artifacts');
		const emptyRestoredChat = buildChatUri(contributions.session, 'empty-restored-artifacts');
		for (const [chat, title] of [[peerChat, 'Peer'], [restoredChat, 'Restored'], [emptyRestoredChat, 'Empty']] as const) {
			contributions.stateManager.addChat(contributions.session, chat, chat, {
				title,
				origin: { kind: ChatOriginKind.User },
			});
		}
		await contributions.service.hydrateTurns({ session: contributions.session, chat: restoredChat, isDefaultChat: false, storageResource: restoredChat }, [hydrationTurn('restored-turn')]);
		await contributions.service.hydrateTurns({ session: contributions.session, chat: emptyRestoredChat, isDefaultChat: false, storageResource: emptyRestoredChat }, []);
		const getArtifactInstructions = async (chat: string, turnId: string) => {
			const result = await contributions.service.outgoingTurn({
				session: contributions.session,
				chat,
				message: { text: turnId, origin: { kind: MessageKind.User } },
				turnId,
			});
			return result.instructions?.filter(value => value === instruction) ?? [];
		};
		const expected = [instruction];

		assert.deepStrictEqual({
			firstDefault: await getArtifactInstructions(defaultChat, 'default-1'),
			secondDefault: await getArtifactInstructions(defaultChat, 'default-2'),
			firstPeer: await getArtifactInstructions(peerChat, 'peer-1'),
			secondPeer: await getArtifactInstructions(peerChat, 'peer-2'),
			restored: await getArtifactInstructions(restoredChat, 'restored-2'),
			firstEmptyRestored: await getArtifactInstructions(emptyRestoredChat, 'empty-1'),
			secondEmptyRestored: await getArtifactInstructions(emptyRestoredChat, 'empty-2'),
		}, {
			firstDefault: expected,
			secondDefault: [],
			firstPeer: expected,
			secondPeer: [],
			restored: [],
			firstEmptyRestored: expected,
			secondEmptyRestored: [],
		});
	});

	test('first-turn artifact guidance lists the kinds that host and client integrations support', async () => {
		const contributions = createBuiltInContributions(disposables, undefined, true);
		const integrations = [{ id: 'extension.exp', label: 'ExP', description: 'ExP experiment links', automationOptions: [{ id: 'autoAnalyze', label: 'Automatically Analyze in 7 Days' }] }];
		disposables.add(contributions.artifactIntegrationDirectory.register('window', {
			access: { acquireArtifact: async () => { throw new Error('Unused'); } },
			integrations: constObservable(integrations),
		}));
		const chat = buildDefaultChatUri(contributions.session);
		const instructions = async (turnId: string) => (await contributions.service.outgoingTurn({
			session: contributions.session,
			chat,
			message: { text: turnId, origin: { kind: MessageKind.User } },
			turnId,
		})).instructions?.filter(instruction => instruction.startsWith('Integrations add')) ?? [];

		assert.deepStrictEqual({ first: await instructions('first'), second: await instructions('second') }, {
			first: [createArtifactIntegrationsInstruction(integrations)],
			second: [],
		});
	});

	test('does not mention unavailable artifact tools', async () => {
		const contributions = createBuiltInContributions(disposables);
		const instructions = [];
		for (const turnId of ['first', 'second']) {
			const result = await contributions.service.outgoingTurn({
				session: contributions.session,
				chat: buildDefaultChatUri(contributions.session),
				message: { text: turnId, origin: { kind: MessageKind.User } },
				turnId,
			});
			instructions.push(result.instructions);
		}
		assert.deepStrictEqual(instructions, [undefined, undefined]);
	});

	test('title refinement receives terminal outcomes and preserves default-chat identity', () => {
		const titles = createSessionTitleContributions(disposables);
		const turn = { session: titles.session, channel: titles.defaultChat, turnId: 'turn-1' };
		titles.service.turnEnd({ ...turn, reason: { kind: 'cancelled' } });
		titles.service.turnEnd({ ...turn, reason: { kind: 'localCommand' } });
		titles.service.turnEnd({ ...turn, reason: { kind: 'error', error: { errorType: 'test', message: 'Failed' }, resumable: false } });
		titles.service.turnEnd({ ...turn, reason: { kind: 'rejected', error: { errorType: 'test', message: 'Rejected' }, recoverable: true } });
		titles.service.turnEnd({ ...turn, reason: { kind: 'success' } });
		assert.deepStrictEqual(titles.titleController.refinedTitles, [false, false, false, true].map(successful => ({
			channel: titles.session, chatChannel: titles.defaultChat, successful,
		})));
	});

	test('actualizes bounded editor inline context before sending the turn', async () => {
		const file = URI.file('/workspace/inline.ts');
		const unrelatedFile = URI.file('/workspace/unrelated.ts');
		const contributions = createBuiltInContributions(
			disposables,
			undefined,
			false,
			SessionStatus.IsRead,
			false,
			{ surface: 'editorInline', languageId: 'typescript', targetUri: file.toString() },
		);
		const sourceLines = Array.from({ length: 20 }, (_, index) => `${index + 1}: ${'x'.repeat(1000)}`);
		await contributions.fileService.writeFile(file, VSBuffer.fromString(sourceLines.join('\n')));
		await contributions.fileService.writeFile(unrelatedFile, VSBuffer.fromString('unrelated selection'));

		const message: Message = {
			text: 'change this',
			origin: { kind: MessageKind.User },
			attachments: [
				{
					type: MessageAttachmentKind.Resource,
					uri: unrelatedFile.toString(),
					label: 'unrelated.ts',
					displayKind: 'selection',
					selection: {
						range: {
							start: { line: 0, character: 0 },
							end: { line: 0, character: 9 },
						},
					},
				},
				{
					type: MessageAttachmentKind.Resource,
					uri: file.toString(),
					label: 'inline.ts',
					displayKind: 'selection',
					selection: {
						range: {
							start: { line: 4, character: 0 },
							end: { line: 4, character: 10 },
						},
					},
				},
			],
		};
		const result = await contributions.service.outgoingTurn({
			session: contributions.session,
			chat: buildDefaultChatUri(contributions.session),
			message,
			turnId: 'editor-inline-context',
		});

		const expectedContext = [
			'<editor_inline_context>',
			'File: inline.ts',
			`Target 5:1-5:11; '>' marks target lines:`,
			...sourceLines.slice(0, 16).map((line, index) => `${index === 4 ? '>' : ' '} ${String(index + 1).padStart(2)} | ${line.slice(0, 217)}...`),
			'</editor_inline_context>',
			'',
			'change this',
		].join('\n');
		assert.deepStrictEqual(result, {
			instructions: [createEditorInlineChatInstruction({ surface: 'editorInline', languageId: 'typescript', targetUri: file.toString() })],
			message: { ...message, text: expectedContext },
		});
	});

	test('does not use an unmatched editor inline attachment as authoritative context', async () => {
		const file = URI.file('/workspace/inline.ts');
		const contributions = createBuiltInContributions(
			disposables,
			undefined,
			false,
			SessionStatus.IsRead,
			false,
			{ surface: 'editorInline', targetUri: URI.file('/workspace/expected.ts').toString() },
		);
		await contributions.fileService.writeFile(file, VSBuffer.fromString('const value = 1;'));
		const message: Message = {
			text: 'change this',
			origin: { kind: MessageKind.User },
			attachments: [{
				type: MessageAttachmentKind.Resource,
				uri: file.toString(),
				label: 'inline.ts',
				displayKind: 'selection',
				selection: {
					range: {
						start: { line: 0, character: 0 },
						end: { line: 0, character: 5 },
					},
				},
			}],
		};

		const result = await contributions.service.outgoingTurn({
			session: contributions.session,
			chat: buildDefaultChatUri(contributions.session),
			message,
			turnId: 'unmatched-editor-inline-context',
		});

		assert.deepStrictEqual(result.message, message);
	});

	test('does not mark an end-exclusive editor inline range line as selected', async () => {
		const file = URI.file('/workspace/inline.ts');
		const contributions = createBuiltInContributions(
			disposables,
			undefined,
			false,
			SessionStatus.IsRead,
			false,
			{ surface: 'editorInline', targetUri: file.toString() },
		);
		await contributions.fileService.writeFile(file, VSBuffer.fromString('first\nsecond\nthird'));
		const message: Message = {
			text: 'change this',
			origin: { kind: MessageKind.User },
			attachments: [{
				type: MessageAttachmentKind.Resource,
				uri: file.toString(),
				label: 'inline.ts',
				displayKind: 'selection',
				selection: {
					range: {
						start: { line: 0, character: 0 },
						end: { line: 1, character: 0 },
					},
				},
			}],
		};

		const result = await contributions.service.outgoingTurn({
			session: contributions.session,
			chat: buildDefaultChatUri(contributions.session),
			message,
			turnId: 'end-exclusive-editor-inline-context',
		});

		assert.strictEqual(result.message.text, [
			'<editor_inline_context>',
			'File: inline.ts',
			`Target 1:1-2:1; '>' marks target lines:`,
			'> 1 | first',
			'  2 | second',
			'  3 | third',
			'</editor_inline_context>',
			'',
			'change this',
		].join('\n'));
	});

	test('updates and persists an independent chat title', async () => {
		const titles = createSessionTitleContributions(disposables);
		const action = { type: ActionType.SessionTitleChanged, title: 'Renamed peer' } as const;
		titles.stateManager.dispatchServerAction(titles.peerChat, action);
		titles.service.didApplyClientAction(appliedClientAction(titles.peerChat, titles.session, action));

		assert.deepStrictEqual({
			chatTitle: titles.stateManager.getChatState(titles.peerChat)?.title,
			chatLocalTitle: await titles.database.getMetadata(SESSION_CUSTOM_TITLE_KEY),
			chatLocalSource: await titles.database.getMetadata(SESSION_CUSTOM_TITLE_SOURCE_KEY),
			persistedTitle: await titles.database.getMetadata(customChatTitleMetadataKey(titles.peerChat)),
			persistedSource: await titles.database.getMetadata(customChatTitleSourceMetadataKey(titles.peerChat)),
			renamedTitles: titles.titleController.renamedTitles,
		}, {
			chatTitle: 'Renamed peer',
			chatLocalTitle: 'Renamed peer',
			chatLocalSource: AGENT_HOST_TITLE_SOURCE_USER,
			persistedTitle: 'Renamed peer',
			persistedSource: AGENT_HOST_TITLE_SOURCE_USER,
			renamedTitles: [{ channel: titles.session, chatChannel: titles.peerChat }],
		});
	});

	test('cascades a default chat title to the session', async () => {
		const titles = createSessionTitleContributions(disposables);
		const action = { type: ActionType.SessionTitleChanged, title: 'Renamed default' } as const;
		const channels: string[] = [];
		disposables.add(titles.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.SessionTitleChanged) {
				channels.push(envelope.channel);
			}
		}));
		titles.stateManager.dispatchServerAction(titles.defaultChat, action);
		titles.service.didApplyClientAction(appliedClientAction(titles.defaultChat, titles.session, action));

		assert.deepStrictEqual({
			channels,
			sessionTitle: titles.stateManager.getSessionState(titles.session)?.title,
			chatTitle: titles.stateManager.getChatState(titles.defaultChat)?.title,
			persistedSessionTitle: await titles.database.getMetadata(SESSION_CUSTOM_TITLE_KEY),
			persistedSessionSource: await titles.database.getMetadata(SESSION_CUSTOM_TITLE_SOURCE_KEY),
			persistedChatTitle: await titles.database.getMetadata(customChatTitleMetadataKey(titles.defaultChat)),
			persistedChatSource: await titles.database.getMetadata(customChatTitleSourceMetadataKey(titles.defaultChat)),
			renamedTitles: titles.titleController.renamedTitles,
		}, {
			channels: [titles.defaultChat, titles.session],
			sessionTitle: 'Renamed default',
			chatTitle: 'Renamed default',
			persistedSessionTitle: 'Renamed default',
			persistedSessionSource: AGENT_HOST_TITLE_SOURCE_USER,
			persistedChatTitle: 'Renamed default',
			persistedChatSource: AGENT_HOST_TITLE_SOURCE_USER,
			renamedTitles: [
				{ channel: titles.session, chatChannel: titles.defaultChat },
				{ channel: titles.session, chatChannel: undefined },
			],
		});
	});

	for (const [name, addChat] of [
		['a tool-origin chat', (titles: ReturnType<typeof createSessionTitleContributions>, chat: string) => titles.stateManager.addChat(titles.session, chat, creationTimeChatStorageResource(titles.session, chat, titles.defaultChat), { title: 'Subagent', origin: { kind: ChatOriginKind.Tool, chat: titles.defaultChat, toolCallId: 'tool-call' } })],
		['a hidden chat', (titles: ReturnType<typeof createSessionTitleContributions>, chat: string) => titles.stateManager.addChat(titles.session, chat, creationTimeChatStorageResource(titles.session, chat, titles.defaultChat), { title: 'Hidden', interactivity: ChatInteractivity.Hidden })],
	] as const) {
		test(`carries a session rename to the default chat when the only other chat is ${name}`, async () => {
			const titles = createSessionTitleContributions(disposables);
			titles.stateManager.removeChat(titles.session, titles.peerChat);
			titles.stateManager.updateChatTitle(titles.session, titles.defaultChat, 'List folder files');
			addChat(titles, buildChatUri(titles.session, 'other'));
			const action = { type: ActionType.SessionTitleChanged, title: 'S4' } as const;
			titles.stateManager.dispatchServerAction(titles.session, action);
			titles.service.didApplyClientAction(appliedClientAction(titles.session, titles.session, action));

			assert.deepStrictEqual({
				sessionTitle: titles.stateManager.getSessionState(titles.session)?.title,
				chatTitle: titles.stateManager.getChatState(titles.defaultChat)?.title,
				catalogTitle: titles.stateManager.getSessionState(titles.session)?.chats.find(chat => chat.resource === titles.defaultChat)?.title,
				persistedChatTitle: await titles.database.getMetadata(customChatTitleMetadataKey(titles.defaultChat)),
				persistedChatSource: await titles.database.getMetadata(customChatTitleSourceMetadataKey(titles.defaultChat)),
			}, {
				sessionTitle: 'S4',
				chatTitle: 'S4',
				catalogTitle: 'S4',
				persistedChatTitle: 'S4',
				persistedChatSource: AGENT_HOST_TITLE_SOURCE_USER,
			});
		});
	}

	test('keeps the default chat title on a session rename when the session has a peer chat', async () => {
		const titles = createSessionTitleContributions(disposables);
		titles.stateManager.updateChatTitle(titles.session, titles.defaultChat, 'List folder files');
		const action = { type: ActionType.SessionTitleChanged, title: 'S4' } as const;
		titles.stateManager.dispatchServerAction(titles.session, action);
		titles.service.didApplyClientAction(appliedClientAction(titles.session, titles.session, action));

		assert.deepStrictEqual({
			sessionTitle: titles.stateManager.getSessionState(titles.session)?.title,
			defaultChatTitle: titles.stateManager.getChatState(titles.defaultChat)?.title,
			peerChatTitle: titles.stateManager.getChatState(titles.peerChat)?.title,
			persistedChatTitle: await titles.database.getMetadata(customChatTitleMetadataKey(titles.defaultChat)),
		}, {
			sessionTitle: 'S4',
			defaultChatTitle: 'List folder files',
			peerChatTitle: 'Peer',
			persistedChatTitle: undefined,
		});
	});

	test('persists a session channel title', async () => {
		const titles = createSessionTitleContributions(disposables);
		const action = { type: ActionType.SessionTitleChanged, title: 'Renamed session' } as const;
		titles.stateManager.dispatchServerAction(titles.session, action);
		titles.service.didApplyClientAction(appliedClientAction(titles.session, titles.session, action));

		assert.deepStrictEqual({
			sessionTitle: titles.stateManager.getSessionState(titles.session)?.title,
			persistedTitle: await titles.database.getMetadata(SESSION_CUSTOM_TITLE_KEY),
			persistedSource: await titles.database.getMetadata(SESSION_CUSTOM_TITLE_SOURCE_KEY),
			renamedTitles: titles.titleController.renamedTitles,
		}, {
			sessionTitle: 'Renamed session',
			persistedTitle: 'Renamed session',
			persistedSource: AGENT_HOST_TITLE_SOURCE_USER,
			renamedTitles: [{ channel: titles.session, chatChannel: undefined }],
		});
	});

	test('runs built-in hydration contributions in the original sequence', async () => {
		const observed: string[] = [];
		const contributions = createBuiltInContributions(disposables, observed);
		disposables.add(contributions.service.registerContribution(BeforeSideChatHydrationContribution));
		disposables.add(contributions.service.registerContribution(AfterSideChatHydrationContribution));
		const sideChat = buildChatUri(contributions.session, 'side');
		contributions.stateManager.addChat(contributions.session, sideChat, creationTimeChatStorageResource(contributions.session, sideChat, buildDefaultChatUri(contributions.session)), {
			title: 'Side Chat',
			origin: { kind: ChatOriginKind.SideChat, chat: buildDefaultChatUri(contributions.session), turnId: 'source-turn' },
		});

		const turns = await contributions.service.hydrateTurns({ session: contributions.session, chat: sideChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, sideChat, buildDefaultChatUri(contributions.session)) }, [
			hydrationTurn('inherited'),
			{ ...hydrationTurn('built-in-hydration-order'), message: { text: injectSideChatContext('side question'), origin: { kind: MessageKind.User } } },
		]);

		assert.deepStrictEqual(observed, ['persistedTurnUsage', 'persistedFailedTurns']);
		assert.deepStrictEqual(calls, ['beforeSideChat:seed', 'afterSideChat:plain']);
		assert.deepStrictEqual(turns.map(turn => [turn.id, turn.message.text]), [['built-in-hydration-order', 'side question']]);
	});

	test('tells each chat in a worktree with Git LFS pointer files until a turn that carries it succeeds, and warns once where the worktree is announced', async () => {
		const contributions = createBuiltInContributions(disposables);
		const defaultChat = buildDefaultChatUri(contributions.session);
		const peerChat = buildChatUri(contributions.session, 'peer');
		const restoredChat = buildChatUri(contributions.session, 'restored');
		const folder = URI.file('/workspace/repository');
		const worktreeDirectory = URI.file('/workspace/repository.worktrees/feature');
		for (const chat of [peerChat, restoredChat]) {
			contributions.stateManager.addChat(contributions.session, chat, creationTimeChatStorageResource(contributions.session, chat, defaultChat), {
				title: 'Peer Chat',
				origin: { kind: ChatOriginKind.User },
				workingDirectories: [worktreeDirectory.toString()],
			});
		}
		contributions.worktree.metadata.set(URI.parse(contributions.session).toString(), { branchName: 'agents/feature', worktreePath: worktreeDirectory, gitLfsPointerFiles: true });
		const warnings: string[] = [];
		disposables.add(contributions.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatResponsePart && envelope.action.part.kind === ResponsePartKind.SystemNotification) {
				warnings.push(envelope.channel);
			}
		}));
		await contributions.service.hydrateTurns({ session: contributions.session, chat: restoredChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, restoredChat, defaultChat) }, [hydrationTurn('restored-turn')]);
		contributions.stateManager.dispatchServerAction(defaultChat, chatTurnStarted('default-turn', 'Fix it', '2025-01-01T00:00:00.000Z'));
		const instructed = async (chat: string, workingDirectory: URI, turnId = 'default-turn') => {
			const result = await contributions.service.outgoingTurn({ session: contributions.session, chat, message: { text: 'Fix it', origin: { kind: MessageKind.User } }, turnId, workingDirectories: [workingDirectory] });
			return result.instructions?.includes(gitLfsPointerFilesInstruction) ?? false;
		};
		const defaultFirst = await instructed(defaultChat, worktreeDirectory, 'failed-turn');
		contributions.service.turnEnd({ session: contributions.session, channel: defaultChat, turnId: 'failed-turn', reason: { kind: 'error', error: { errorType: 'requestFailed', message: 'Provider setup failed' }, resumable: false } });
		const defaultRetry = await instructed(defaultChat, worktreeDirectory);
		contributions.service.turnEnd({ session: contributions.session, channel: defaultChat, turnId: 'default-turn', reason: { kind: 'success' } });

		assert.deepStrictEqual({
			instructed: {
				defaultFirst,
				defaultRetry,
				defaultAfterSuccess: await instructed(defaultChat, worktreeDirectory),
				peerInFolder: await instructed(peerChat, folder),
				peerConvertedToWorktree: await instructed(peerChat, URI.joinPath(worktreeDirectory, 'src')),
				restored: await instructed(restoredChat, worktreeDirectory),
			},
			warnings,
		}, {
			instructed: { defaultFirst: true, defaultRetry: true, defaultAfterSuccess: false, peerInFolder: false, peerConvertedToWorktree: true, restored: true },
			warnings: [defaultChat],
		});
	});

	test('tells a restored chat about Git LFS pointer files after its worktree is recreated with them, and warns unless its history shows the warning', async () => {
		const contributions = createBuiltInContributions(disposables);
		const defaultChat = buildDefaultChatUri(contributions.session);
		const worktreeDirectory = URI.file('/workspace/repository.worktrees/feature');
		const metadataKey = URI.parse(contributions.session).toString();
		const warnedTurns: string[] = [];
		disposables.add(contributions.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatResponsePart && envelope.action.part.kind === ResponsePartKind.SystemNotification) {
				warnedTurns.push(envelope.action.turnId);
			}
		}));
		const restore = async (history: Turn) => {
			contributions.service.disposeChatState(defaultChat);
			await contributions.service.hydrateTurns({ session: contributions.session, chat: defaultChat, isDefaultChat: true, storageResource: creationTimeChatStorageResource(contributions.session, defaultChat, defaultChat) }, [history]);
		};
		const instructed = async (turnId: string) => {
			contributions.stateManager.dispatchServerAction(defaultChat, chatTurnStarted(turnId, 'Fix it', '2025-01-01T00:00:00.000Z'));
			const result = await contributions.service.outgoingTurn({ session: contributions.session, chat: defaultChat, message: { text: 'Fix it', origin: { kind: MessageKind.User } }, turnId, workingDirectories: [worktreeDirectory] });
			contributions.service.turnEnd({ session: contributions.session, channel: defaultChat, turnId, reason: { kind: 'success' } });
			contributions.stateManager.dispatchServerAction(defaultChat, chatTurnComplete(turnId, 1));
			return result.instructions?.includes(gitLfsPointerFilesInstruction) ?? false;
		};

		contributions.worktree.metadata.set(metadataKey, { branchName: 'agents/feature', worktreePath: worktreeDirectory });
		await restore(hydrationTurn('with-contents'));
		contributions.worktree.metadata.set(metadataKey, { branchName: 'agents/feature', worktreePath: worktreeDirectory, gitLfsPointerFiles: true });
		const afterRecreation = await instructed('after-recreation');
		await restore({ ...hydrationTurn('with-warning'), responseParts: [buildWorktreeGitLfsNotification()] });
		const afterRestoreWithWarning = await instructed('after-restore');

		assert.deepStrictEqual({ afterRecreation, afterRestoreWithWarning, warnedTurns }, {
			afterRecreation: true,
			afterRestoreWithWarning: true,
			warnedTurns: ['after-recreation'],
		});
	});

	test('shows the created worktree announcement in its owning peer chat', async () => {
		const contributions = createBuiltInContributions(disposables);
		const ownerChat = buildChatUri(contributions.session, 'worktree-owner');
		const otherChat = buildChatUri(contributions.session, 'other-chat');
		const worktreeDirectory = URI.file('/workspace/repository.worktrees/feature');
		const handle = generateUuid();
		const branchName = 'agents/feature';
		for (const chat of [ownerChat, otherChat]) {
			contributions.stateManager.addChat(contributions.session, chat, creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)), {
				title: 'Peer Chat',
				origin: { kind: ChatOriginKind.User },
				workingDirectories: [worktreeDirectory.toString()],
			});
		}
		await seedSessionAdditionalWorktrees(contributions.sessionDataService, URI.parse(contributions.session), [{
			handle,
			workingDirectory: worktreeDirectory.toString(),
			repositoryRoot: URI.file('/workspace/repository').toString(),
			chat: ownerChat,
		}]);
		contributions.worktree.metadata.set(detachedWorktreeRecordUri(handle).toString(), { branchName });

		const liveParts: { channel: string; content: string }[] = [];
		disposables.add(contributions.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatResponsePart && envelope.action.part.kind === ResponsePartKind.Markdown) {
				liveParts.push({ channel: envelope.channel, content: envelope.action.part.content });
			}
		}));
		contributions.stateManager.dispatchServerAction(ownerChat, chatTurnStarted('owner-turn', 'Fix it', '2025-01-01T00:00:00.000Z'));
		const outgoing = { session: contributions.session, chat: ownerChat, message: { text: 'Fix it', origin: { kind: MessageKind.User } }, turnId: 'owner-turn' } as const;
		await contributions.service.outgoingTurn(outgoing);
		await contributions.service.outgoingTurn(outgoing);
		await contributions.service.outgoingTurn({ ...outgoing, chat: otherChat });

		const restored = await contributions.service.hydrateTurns(
			{ session: contributions.session, chat: ownerChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, ownerChat, buildDefaultChatUri(contributions.session)) },
			[hydrationTurn('restored-owner-turn')],
		);
		const otherRestored = await contributions.service.hydrateTurns(
			{ session: contributions.session, chat: otherChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, otherChat, buildDefaultChatUri(contributions.session)) },
			[hydrationTurn('restored-other-turn')],
		);

		assert.deepStrictEqual({
			liveParts,
			restored: restored[0].responseParts.map(part => part.kind === ResponsePartKind.Markdown ? { kind: part.kind, content: part.content } : { kind: part.kind }),
			otherRestored: otherRestored[0].responseParts,
			rawOwnership: await contributions.database.getMetadata(ADDITIONAL_WORKTREES_METADATA_KEY),
		}, {
			liveParts: [{ channel: ownerChat, content: buildWorktreeAnnouncementText(branchName) }],
			restored: [{
				kind: ResponsePartKind.Markdown,
				content: buildWorktreeAnnouncementText(branchName),
			}],
			otherRestored: [],
			rawOwnership: JSON.stringify([{
				handle,
				workingDirectory: worktreeDirectory.toString(),
				repositoryRoot: URI.file('/workspace/repository').toString(),
				chat: ownerChat,
			}]),
		});
	});

	async function seedOwnedWorktreeChat(contributions: ReturnType<typeof createBuiltInContributions>, branchName: string) {
		const chat = buildChatUri(contributions.session, 'worktree-owner');
		const worktreeDirectory = URI.file('/workspace/repository.worktrees/feature');
		const handle = generateUuid();
		contributions.stateManager.addChat(contributions.session, chat, creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)), {
			title: 'Peer Chat',
			origin: { kind: ChatOriginKind.User },
			workingDirectories: [worktreeDirectory.toString()],
		});
		const ownWorktree = async () => {
			await seedSessionAdditionalWorktrees(contributions.sessionDataService, URI.parse(contributions.session), [{
				handle,
				workingDirectory: worktreeDirectory.toString(),
				repositoryRoot: URI.file('/workspace/repository').toString(),
				chat,
			}]);
			contributions.worktree.metadata.set(detachedWorktreeRecordUri(handle).toString(), { branchName });
		};
		const liveParts: string[] = [];
		disposables.add(contributions.stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.action.type === ActionType.ChatResponsePart && envelope.action.part.kind === ResponsePartKind.Markdown) {
				liveParts.push(envelope.action.part.content);
			}
		}));
		const sendTurn = async (turnId: string) => {
			contributions.stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, 'Fix it', '2025-01-01T00:00:00.000Z'));
			await contributions.service.outgoingTurn({ session: contributions.session, chat, message: { text: 'Fix it', origin: { kind: MessageKind.User } }, turnId });
		};
		return { chat, liveParts, sendTurn, ownWorktree };
	}

	test('does not announce a worktree again for a chat it was handed over to', async () => {
		const contributions = createBuiltInContributions(disposables);
		const { chat, liveParts, sendTurn, ownWorktree } = await seedOwnedWorktreeChat(contributions, 'agents/feature');
		await ownWorktree();
		contributions.service.didHandOverWorktree(contributions.session, chat);

		await sendTurn('after-hand-over');

		assert.deepStrictEqual(liveParts, []);
	});

	test('restores the original worktree notice once for a chat it was handed over to', async () => {
		const contributions = createBuiltInContributions(disposables);
		const { chat, ownWorktree } = await seedOwnedWorktreeChat(contributions, 'agents/feature');
		await ownWorktree();
		contributions.service.didHandOverWorktree(contributions.session, chat);

		const restored = await contributions.service.hydrateTurns(
			{ session: contributions.session, chat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)) },
			[hydrationTurn('first'), hydrationTurn('second')],
		);

		assert.deepStrictEqual(restored.map(turn => turn.responseParts.filter(part => part.kind === ResponsePartKind.Markdown).map(part => part.content)), [[buildWorktreeAnnouncementText('agents/feature')], []]);
	});

	test('announces a new worktree once for a chat that already has turns', async () => {
		const contributions = createBuiltInContributions(disposables);
		const { chat, liveParts, sendTurn, ownWorktree } = await seedOwnedWorktreeChat(contributions, 'agents/isolated');
		await sendTurn('turn-before-worktree');
		contributions.stateManager.dispatchServerAction(chat, chatTurnComplete('turn-before-worktree', 1));
		await ownWorktree();

		await sendTurn('first-turn-in-worktree');
		await sendTurn('second-turn-in-worktree');

		assert.deepStrictEqual(liveParts, [buildWorktreeAnnouncementText('agents/isolated')]);
	});

	test('persists and restores agent-authored turn delegation through a provider turn id', async () => {
		const contributions = createTurnDelegationContributions(disposables);
		const delegation = {
			sourceSession: 'copilot:/source',
			sourceChat: buildDefaultChatUri('copilot:/source'),
			sourceTurnId: 'source-turn',
		};
		await contributions.service.outgoingTurn({
			session: contributions.session,
			chat: contributions.chat,
			turnId: 'host-turn',
			message: {
				text: 'delegated prompt',
				origin: { kind: MessageKind.Agent },
				_meta: toAgentMessageDelegationMeta(delegation),
			},
		});
		const [directlyRestored] = await contributions.service.hydrateTurns(
			{ session: contributions.session, chat: contributions.chat, isDefaultChat: true, storageResource: creationTimeChatStorageResource(contributions.session, contributions.chat, buildDefaultChatUri(contributions.session)) },
			[hydrationTurn('host-turn')],
		);
		await contributions.database.setTurnEventId('host-turn', 'provider-turn');
		const [providerRestored] = await contributions.service.hydrateTurns(
			{ session: contributions.session, chat: contributions.chat, isDefaultChat: true, storageResource: creationTimeChatStorageResource(contributions.session, contributions.chat, buildDefaultChatUri(contributions.session)) },
			[hydrationTurn('provider-turn')],
		);

		assert.deepStrictEqual(
			[directlyRestored, providerRestored].map(turn => ({
				origin: turn.message.origin,
				delegation: readAgentMessageDelegationMeta(turn.message),
			})),
			[
				{ origin: { kind: MessageKind.Agent }, delegation },
				{ origin: { kind: MessageKind.Agent }, delegation },
			],
		);
	});

	test('isolates a throwing contribution', () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingContribution, FollowingContribution));
		contributions.turnEnd(turnEnd('throwing'));

		assert.deepStrictEqual(calls, ['following']);
	});

	test('isolates a throwing action contribution', () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingActionContribution, FollowingActionContribution));
		contributions.didApplyClientAction(appliedClientAction('agent-host-chat://test', 'agent-host-session://test', { type: ActionType.ChatQueuedMessagesReordered, order: [] }));

		assert.deepStrictEqual(calls, ['followingAction']);
	});

	test('isolates a throwing envelope contribution', () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingEnvelopeContribution, FollowingEnvelopeContribution));
		contributions.didDispatchAction(dispatchedAction('agent-host-chat://test', 'agent-host-session://test', { type: ActionType.ChatQueuedMessagesReordered, order: [] }));

		assert.deepStrictEqual(calls, ['followingEnvelope']);
	});

	test('isolates a throwing shutdown contribution', () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingShutdownContribution, FollowingShutdownContribution));
		contributions.willShutdown();

		assert.deepStrictEqual(calls, ['followingShutdown']);
	});

	test('passes envelope rejection reasons to contributions', () => {
		const contributions = disposables.add(createContributions(disposables, RejectionReasonEnvelopeContribution));
		const action = { type: ActionType.ChatQueuedMessagesReordered, order: [] as string[] } as const;
		contributions.didDispatchAction(dispatchedAction('agent-host-chat://test', 'agent-host-session://test', action, 'rejected'));
		contributions.didDispatchAction(dispatchedAction('agent-host-chat://test', 'agent-host-session://test', action));

		assert.deepStrictEqual(envelopeRejectionReasons, ['rejected', undefined]);
	});

	test('skips rejected session flags while persisting config values', async () => {
		const contributions = createBuiltInContributions(disposables);
		const config = {
			mode: 'plan',
			autoApprove: 'default',
			[SessionConfigKey.ShellInitScripts]: [{ shell: 'bash', script: 'export TRANSIENT=1' }],
		};
		contributions.stateManager.setSessionConfig(contributions.session, {
			schema: { type: 'object', properties: {} },
			values: config,
		});
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsReadChanged, isRead: false }, 'rejected'));
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: true }, 'rejected'));
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionConfigChanged, config: { mode: 'interactive' } }, 'rejected'));
		await contributions.sessionStateStore.whenIdle(undefined);

		assert.deepStrictEqual({
			isRead: await contributions.database.getMetadata(AH_META_IS_READ_DB_KEY),
			isArchived: await contributions.database.getMetadata(AH_META_IS_ARCHIVED_DB_KEY),
			configValues: await contributions.database.getMetadata('configValues'),
		}, {
			isRead: undefined,
			isArchived: undefined,
			configValues: JSON.stringify({ mode: 'plan', autoApprove: 'default' }),
		});
	});

	test('clears session and cross-provider peer canvas continuity when an unloaded session is archived', () => {
		const contributions = createBuiltInContributions(disposables);
		const session = URI.parse(contributions.session);
		const peer = URI.parse(buildChatUri(session, 'cross-provider'));
		contributions.stateManager.addChat(contributions.session, peer.toString(), creationTimeChatStorageResource(contributions.session, peer.toString(), buildDefaultChatUri(contributions.session)), { provider: 'peer' });
		const summary = contributions.stateManager.getSessionSummary(contributions.session);
		assert.ok(summary);
		contributions.stateManager.prepareSessionSummariesForListing([summary]);
		contributions.stateManager.removeSession(contributions.session);
		const cleared: { provider: string; session: string; chat?: string }[] = [];
		const sessionProvider = disposables.add(new class extends MockAgent {
			clearCanvasContinuity(targetSession: URI, chat?: URI): void {
				cleared.push({ provider: 'session', session: targetSession.toString(), ...(chat ? { chat: chat.toString() } : {}) });
			}
		}('session'));
		const chatProvider = disposables.add(new class extends MockAgent {
			clearCanvasContinuity(targetSession: URI, chat?: URI): void {
				cleared.push({ provider: 'chat', session: targetSession.toString(), ...(chat ? { chat: chat.toString() } : {}) });
			}
		}('peer'));
		contributions.providerService.getProviderForSession = () => sessionProvider;
		contributions.providerService.getProvider = provider => provider === 'peer' ? chatProvider : undefined;
		contributions.providerService.getProviderForChat = (_session, chat) => chat?.toString() === peer.toString() ? chatProvider : sessionProvider;

		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: true }));

		assert.deepStrictEqual(cleared, [
			{ provider: 'session', session: contributions.session },
			{ provider: 'chat', session: contributions.session, chat: peer.toString() },
		]);
	});

	test('keeps sandbox selections live without persisting them through session metadata', async () => {
		const contributions = createBuiltInContributions(disposables);
		const values = {
			[SessionConfigKey.SandboxEnabled]: 'off',
			[SessionConfigKey.ShellInitScripts]: [{ shell: 'bash', script: 'export TRANSIENT=1' }],
		};
		contributions.stateManager.setSessionConfig(contributions.session, {
			schema: { type: 'object', properties: {} }, values,
		});
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionConfigChanged, config: values }));
		await contributions.sessionStateStore.whenIdle(undefined);
		assert.deepStrictEqual({
			persisted: await contributions.database.getMetadata('configValues'),
			live: contributions.stateManager.getSessionState(contributions.session)?.config?.values,
		}, { persisted: '{}', live: values });
	});

	for (const sandboxEnabled of ['on', 'off']) {
		test(`preserves persisted sandbox ${sandboxEnabled} until the runtime confirms a new selection`, async () => {
			const contributions = createBuiltInContributions(disposables);
			await contributions.database.setMetadata('configValues', JSON.stringify({ sandboxEnabled, mode: 'interactive' }));
			const pending = sandboxEnabled === 'on' ? 'off' : 'on';
			const values = { sandboxEnabled: pending, mode: 'plan' };
			contributions.stateManager.setSessionConfig(contributions.session, {
				schema: { type: 'object', properties: {} }, values,
			});
			contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, {
				type: ActionType.SessionConfigChanged, config: { mode: 'plan' },
			}));
			await contributions.sessionStateStore.whenIdle(undefined);
			const beforeConfirmation = JSON.parse((await contributions.database.getMetadata('configValues'))!);

			const meta = withSessionSandboxState(undefined, { enabled: pending === 'on' });
			contributions.stateManager.setSessionMeta(contributions.session, meta);
			contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, {
				type: ActionType.SessionMetaChanged, _meta: meta,
			}));
			await contributions.sessionStateStore.whenIdle(undefined);

			assert.deepStrictEqual({
				beforeConfirmation,
				afterConfirmation: JSON.parse((await contributions.database.getMetadata('configValues'))!),
				live: contributions.stateManager.getSessionState(contributions.session)?.config?.values,
			}, {
				beforeConfirmation: { sandboxEnabled, mode: 'plan' },
				afterConfirmation: { sandboxEnabled: pending, mode: 'plan' },
				live: values,
			});
		});
	}

	test('persists applied sandbox state instead of pending or failed selections', async () => {
		const contributions = createBuiltInContributions(disposables);
		const snapshots: string[] = [];
		const values = { [SessionConfigKey.SandboxEnabled]: 'off', mode: 'plan' };
		contributions.stateManager.setSessionConfig(contributions.session, {
			schema: { type: 'object', properties: {} }, values,
		});
		const publish = async (enabled: boolean, failed = false) => {
			const meta = withSessionSandboxState(undefined, {
				enabled,
				...(failed ? { error: { clientId: 'client', clientSeq: 1, message: 'Rejected' } } : {}),
			});
			contributions.stateManager.setSessionMeta(contributions.session, meta);
			contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, {
				type: ActionType.SessionMetaChanged, _meta: meta,
			}));
			await contributions.sessionStateStore.whenIdle(undefined);
			snapshots.push((await contributions.database.getMetadata('configValues'))!);
		};
		await publish(true);
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, {
			type: ActionType.SessionConfigChanged, config: { sandboxEnabled: 'off' },
		}));
		await contributions.sessionStateStore.whenIdle(undefined);
		snapshots.push((await contributions.database.getMetadata('configValues'))!);
		await publish(true, true);
		await publish(false);
		assert.deepStrictEqual(snapshots.map(value => JSON.parse(value)), [
			{ sandboxEnabled: 'on', mode: 'plan' },
			{ sandboxEnabled: 'on', mode: 'plan' },
			{ sandboxEnabled: 'on', mode: 'plan' },
			{ sandboxEnabled: 'off', mode: 'plan' },
		]);
	});

	test('persists artifact-scoped workspace settings through the existing session metadata path', async () => {
		const contributions = createBuiltInContributions(disposables);
		const config = {
			[gitHubPullRequestArtifactWorkspaceSettingsKey('pr')]: { chat: buildDefaultChatUri(contributions.session), workingDirectory: 'file:///repo', ignoredChecks: ['Optional *'] },
			[gitHubPullRequestArtifactWorkspaceSettingsKey('another-pr')]: null,
		};
		contributions.stateManager.setSessionConfig(contributions.session, { schema: { type: 'object', properties: {} }, values: config });
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionConfigChanged, config }));
		await contributions.sessionStateStore.whenIdle(undefined);
		assert.deepStrictEqual(JSON.parse((await contributions.database.getMetadata('configValues'))!), config);
	});

	test('clears automatic archive time when a session is unarchived', async () => {
		const contributions = createBuiltInContributions(disposables);
		await contributions.database.setMetadata(AH_META_AUTO_ARCHIVED_AT_DB_KEY, String(Date.now()));

		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: false }));
		// The write is queued on the session state store when the action is dispatched: wait for it, not for time.
		await contributions.sessionStateStore.whenIdle(undefined);

		assert.deepStrictEqual({
			central: (await contributions.sessionStateStore.readWithoutImport(URI.parse(contributions.session), [AH_META_AUTO_ARCHIVED_AT_DB_KEY, AH_META_IS_ARCHIVED_DB_KEY])).get(AH_META_AUTO_ARCHIVED_AT_DB_KEY) ?? '',
			mirror: await contributions.database.getMetadata(AH_META_AUTO_ARCHIVED_AT_DB_KEY),
		}, { central: '', mirror: '' });
	});

	test('synchronizes additional worktrees for manual, automatic, and unarchive actions', async () => {
		const contributions = createBuiltInContributions(disposables);
		const session = URI.parse(contributions.session);
		const handle = generateUuid();
		await writeSessionAdditionalWorktrees(contributions.sessionStateStore, session, [{
			handle,
			workingDirectory: URI.file('/worktree').toString(),
			repositoryRoot: URI.file('/repository').toString(),
		}]);

		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: true }));
		await timeout(0);
		contributions.additionalWorktreeLifecycle.runWithAutomaticArchive(session, () =>
			contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: true })));
		await timeout(0);
		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: false }));
		await timeout(0);

		assert.deepStrictEqual(contributions.worktreeCleanup.archiveCalls, [
			{ handle, archived: true, strictCleanup: false },
			{ handle, archived: true, strictCleanup: true },
			{ handle, archived: false, strictCleanup: false },
		]);
	});

	test('skips rejected and chat-scoped additional worktree archive actions', async () => {
		const contributions = createBuiltInContributions(disposables);
		const session = URI.parse(contributions.session);
		await writeSessionAdditionalWorktrees(contributions.sessionStateStore, session, [{
			handle: generateUuid(),
			workingDirectory: URI.file('/worktree').toString(),
			repositoryRoot: URI.file('/repository').toString(),
		}]);

		contributions.service.didDispatchAction(dispatchedAction(contributions.session, contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: true }, 'rejected'));
		contributions.service.didDispatchAction(dispatchedAction(buildDefaultChatUri(contributions.session), contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: true }));
		await timeout(0);

		assert.deepStrictEqual(contributions.worktreeCleanup.archiveCalls, []);
	});

	test('persists turn usage from envelopes but skips subagent chats', async () => {
		const contributions = createBuiltInContributions(disposables);
		const usage = { inputTokens: 10, outputTokens: 5 };
		const chat = buildDefaultChatUri(contributions.session);
		const subagentChat = buildSubagentChatUri(contributions.session, 'tool-call');
		contributions.stateManager.addChat(contributions.session, subagentChat, creationTimeChatStorageResource(contributions.session, subagentChat, chat), { origin: { kind: ChatOriginKind.Tool, chat, toolCallId: 'tool-call' } });
		contributions.service.didDispatchAction(dispatchedAction(chat, contributions.session, { type: ActionType.ChatUsage, turnId: 'parent-turn', usage }));
		contributions.service.didDispatchAction(dispatchedAction(subagentChat, contributions.session, { type: ActionType.ChatUsage, turnId: 'subagent-turn', usage }));
		await contributions.sessionStateStore.whenIdle(undefined);

		assert.deepStrictEqual([...(await contributions.database.getTurnUsages()).entries()], [
			['parent-turn', JSON.stringify(usage)],
		]);
	});

	test('isolates a throwing outgoing-turn contribution', async () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingOutgoingTurnObserverContribution, FollowingOutgoingTurnObserverContribution));
		await contributions.outgoingTurn(outgoingTurn('failure'));

		assert.deepStrictEqual(calls, ['followingOutgoingTurn']);
	});

	test('propagates the terminal outcome reason', () => {
		const contributions = disposables.add(createContributions(disposables, ReasonContribution));
		contributions.turnEnd(turnEnd('reason', { kind: 'cancelled' }));

		assert.deepStrictEqual(calls, ['cancelled']);
	});

	test('skips contributions without an onTurnEnd hook', () => {
		const contributions = disposables.add(createContributions(disposables, OptionalContribution));
		contributions.turnEnd(turnEnd('optional'));

		assert.deepStrictEqual(calls, []);
	});

	test('collects outgoing-turn instructions in contribution order', async () => {
		const contributions = disposables.add(createContributions(disposables, OutgoingTurnOrderFirstContribution, OutgoingTurnOrderSecondContribution));

		assert.deepStrictEqual(await contributions.outgoingTurn(outgoingTurn('send-order')), {
			instructions: ['second', 'first'],
			message: { text: 'send-order', origin: { kind: MessageKind.User } },
		});
	});

	test('awaits asynchronous outgoing-turn contributions', async () => {
		const contributions = disposables.add(createContributions(disposables, AsyncOutgoingTurnContribution));

		assert.deepStrictEqual(await contributions.outgoingTurn(outgoingTurn('send-async')), {
			instructions: ['async'],
			message: { text: 'send-async', origin: { kind: MessageKind.User } },
		});
		assert.deepStrictEqual(calls, ['async']);
	});

	test('isolates a failing outgoing-turn contribution', async () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingOutgoingTurnContribution, FollowingOutgoingTurnContribution));

		assert.deepStrictEqual(await contributions.outgoingTurn(outgoingTurn('send-failure')), {
			instructions: ['following'],
			message: { text: 'send-failure', origin: { kind: MessageKind.User } },
		});
	});

	test('omits empty outgoing-turn contribution results', async () => {
		const contributions = disposables.add(createContributions(disposables, EmptyOutgoingTurnContribution));

		assert.deepStrictEqual(await contributions.outgoingTurn(outgoingTurn('send-empty-array')), {
			message: { text: 'send-empty-array', origin: { kind: MessageKind.User } },
		});
		assert.deepStrictEqual(await contributions.outgoingTurn(outgoingTurn('send-empty-object')), {
			message: { text: 'send-empty-object', origin: { kind: MessageKind.User } },
		});
	});

	test('accepts incoming requests when no contribution objects', () => {
		const contributions = disposables.add(createContributions(disposables, UndefinedIncomingRequestContribution, AcceptingIncomingRequestContribution));

		assert.deepStrictEqual(contributions.incomingRequest(incomingRequest()), { kind: 'accept' });
	});

	test('stops at a handled incoming-request disposition in contribution order', () => {
		const contributions = disposables.add(createContributions(disposables, FollowingIncomingRequestContribution, HandlingIncomingRequestContribution));

		assert.deepStrictEqual({
			disposition: contributions.incomingRequest(incomingRequest()),
			calls,
		}, {
			disposition: { kind: 'handled' },
			calls: ['handled'],
		});
	});

	test('passes incoming request sources to contributions', () => {
		const contributions = disposables.add(createContributions(disposables, SourceRecordingIncomingRequestContribution));
		contributions.incomingRequest(incomingRequest(undefined, undefined, 'queued'));
		contributions.incomingRequest(incomingRequest());

		assert.deepStrictEqual(calls, ['queued', 'direct']);
	});

	test('stops at the first non-accept incoming-request disposition in contribution order', () => {
		const contributions = disposables.add(createContributions(disposables, SecondRejectingIncomingRequestContribution, FirstRejectingIncomingRequestContribution));

		assert.deepStrictEqual(contributions.incomingRequest(incomingRequest()), {
			kind: 'reject',
			error: { errorType: 'first', message: 'first rejection' },
			stage: 'validation',
		});
		assert.deepStrictEqual(calls, ['first']);
	});

	test('fails closed when an incoming-request contribution throws', () => {
		const contributions = disposables.add(createContributions(disposables, ThrowingIncomingRequestContribution, FollowingIncomingRequestContribution));

		assert.deepStrictEqual(contributions.incomingRequest(incomingRequest()), {
			kind: 'reject',
			error: {
				errorType: 'internalError',
				message: 'Turn admission contribution \'throwingIncomingRequest\' failed',
			},
			stage: 'validation',
		});
		assert.deepStrictEqual(calls, []);
	});

	test('skips contributions without an onIncomingRequest hook', () => {
		const contributions = disposables.add(createContributions(disposables, OrderedFirstContribution));

		assert.deepStrictEqual(contributions.incomingRequest(incomingRequest()), { kind: 'accept' });
	});

	test('rejects incoming requests for archived sessions and read-only chats', () => {
		const archived = createBuiltInContributions(disposables, undefined, false, SessionStatus.IsRead | SessionStatus.IsArchived);
		const archivedChat = createBuiltInContributions(disposables);
		const archivedPeerChat = buildChatUri(archivedChat.session, 'archived');
		archivedChat.stateManager.addChat(archivedChat.session, archivedPeerChat, creationTimeChatStorageResource(archivedChat.session, archivedPeerChat, buildDefaultChatUri(archivedChat.session)), { title: 'Archived' });
		archivedChat.stateManager.dispatchServerAction(archivedPeerChat, { type: ActionType.ChatIsArchivedChanged, isArchived: true });
		const readOnly = createBuiltInContributions(disposables);
		const readOnlyChat = buildChatUri(readOnly.session, 'read-only');
		readOnly.stateManager.addChat(readOnly.session, readOnlyChat, creationTimeChatStorageResource(readOnly.session, readOnlyChat, buildDefaultChatUri(readOnly.session)), { title: 'Read-only', interactivity: ChatInteractivity.ReadOnly });

		assert.deepStrictEqual({
			archived: archived.service.incomingRequest(incomingRequest(archived.session)),
			archivedChat: archivedChat.service.incomingRequest(incomingRequest(archivedChat.session, archivedPeerChat)),
			readOnly: readOnly.service.incomingRequest(incomingRequest(readOnly.session, readOnlyChat)),
		}, {
			archived: {
				kind: 'reject',
				error: {
					errorType: 'archived',
					message: 'This session is archived and read-only. Restore the session to continue the conversation.',
				},
				stage: 'validation',
			},
			archivedChat: {
				kind: 'reject',
				error: {
					errorType: 'archived',
					message: 'This chat is archived and read-only. Restore the chat to continue the conversation.',
				},
				stage: 'validation',
			},
			readOnly: {
				kind: 'reject',
				error: {
					errorType: 'readOnly',
					message: 'This chat is read-only.',
				},
				stage: 'validation',
			},
		});
	});

	test('admits an unarchived session default chat with a stale archive flag', () => {
		const contributions = createBuiltInContributions(disposables, undefined, false, SessionStatus.IsRead | SessionStatus.IsArchived);
		const defaultChat = buildDefaultChatUri(contributions.session);
		const archivedPeerChat = buildChatUri(contributions.session, 'archived');
		contributions.stateManager.addChat(contributions.session, archivedPeerChat, creationTimeChatStorageResource(contributions.session, archivedPeerChat, buildDefaultChatUri(contributions.session)), { title: 'Archived' });
		contributions.stateManager.dispatchServerAction(defaultChat, { type: ActionType.ChatIsArchivedChanged, isArchived: true });
		contributions.stateManager.dispatchServerAction(archivedPeerChat, { type: ActionType.ChatIsArchivedChanged, isArchived: true });
		contributions.stateManager.dispatchServerAction(contributions.session, { type: ActionType.SessionIsArchivedChanged, isArchived: false });

		assert.deepStrictEqual({
			defaultChat: contributions.service.incomingRequest(incomingRequest(contributions.session, defaultChat)),
			peerChat: contributions.service.incomingRequest(incomingRequest(contributions.session, archivedPeerChat)),
		}, {
			defaultChat: { kind: 'accept' },
			peerChat: {
				kind: 'reject',
				error: {
					errorType: 'archived',
					message: 'This chat is archived and read-only. Restore the chat to continue the conversation.',
				},
				stage: 'validation',
			},
		});
	});

	test('handles local commands before rejecting archived and read-only chats', () => {
		const archived = createBuiltInContributions(disposables, undefined, false, SessionStatus.IsRead | SessionStatus.IsArchived);
		const readOnly = createBuiltInContributions(disposables);
		const readOnlyChat = buildChatUri(readOnly.session, 'read-only');
		readOnly.stateManager.addChat(readOnly.session, readOnlyChat, creationTimeChatStorageResource(readOnly.session, readOnlyChat, buildDefaultChatUri(readOnly.session)), { title: 'Read-only', interactivity: ChatInteractivity.ReadOnly });

		assert.deepStrictEqual({
			archived: archived.service.incomingRequest({
				...incomingRequest(archived.session),
				message: { text: '/rename Archived', origin: { kind: MessageKind.User } },
			}),
			readOnly: readOnly.service.incomingRequest({
				...incomingRequest(readOnly.session, readOnlyChat),
				message: { text: '/rename Read-only', origin: { kind: MessageKind.User } },
			}),
		}, {
			archived: { kind: 'handled' },
			readOnly: { kind: 'handled' },
		});
	});

	test('threads outgoing messages through contributions in order', async () => {
		const contributions = disposables.add(createContributions(disposables, MessageObserverContribution, SecondMessageReplacementContribution, FirstMessageReplacementContribution));

		assert.deepStrictEqual(await contributions.outgoingTurn(outgoingTurn('message-threading')), {
			message: { text: 'first replacement then second', origin: { kind: MessageKind.User } },
		});
		assert.deepStrictEqual(calls, ['first replacement then second']);
	});

	test('omits source transcript for a completed side-chat source turn', async () => {
		const sideChat = createSideChatContributions(disposables, undefined, 'MOONVALE99');
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-turn', 'source question', '2025-01-01T00:00:00.000Z'));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('source-turn', 1));

		const firstMessage = { text: 'side question', origin: { kind: MessageKind.User } };
		const first = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: firstMessage,
			turnId: 'side-turn',
		});

		sideChat.stateManager.dispatchServerAction(sideChat.sideChat, {
			type: ActionType.ChatTurnStarted,
			turnId: 'side-turn',
			startedAt: '2025-01-01T00:00:00.000Z',
			message: firstMessage,
		});
		sideChat.stateManager.dispatchServerAction(sideChat.sideChat, chatTurnComplete('side-turn', 1));
		sideChat.service.turnEnd({
			session: sideChat.session,
			channel: sideChat.sideChat,
			turnId: 'side-turn',
			reason: { kind: 'success' },
		});
		const later = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'follow up', origin: { kind: MessageKind.User } },
			turnId: 'later-turn',
		});

		assert.deepStrictEqual({
			firstMessage: first.message.text,
			laterMessage: later.message.text,
		}, {
			firstMessage: injectSideChatContext('side question', undefined, undefined, 'MOONVALE99'),
			laterMessage: 'follow up',
		});
	});

	test('includes source transcript for a completed tool-origin side-chat source turn', async () => {
		const sideChat = createSideChatContributions(disposables, undefined, 'selected text', { sourceIsToolChat: true });
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-turn', 'source question', '2025-01-01T00:00:00.000Z'));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('source-turn', 1));

		const first = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'side question', origin: { kind: MessageKind.User } },
			turnId: 'side-turn',
		});

		assert.strictEqual(first.message.text, injectSideChatContext('side question', undefined, 'User request:\nsource question', 'selected text'));
	});

	test('keeps completed turns before an active tool-origin side-chat source turn', async () => {
		const sideChat = createSideChatContributions(disposables, undefined, undefined, { sourceIsToolChat: true });
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('completed-turn', 'completed question', '2025-01-01T00:00:00.000Z'));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('completed-turn', 1));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-turn', 'active question', '2025-01-01T00:00:01.000Z'));

		const first = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'side question', origin: { kind: MessageKind.User } },
			turnId: 'side-turn',
		});

		assert.strictEqual(first.message.text, injectSideChatContext('side question', undefined, 'User request:\ncompleted question\n\n---\n\nUser request:\nactive question'));
	});

	test('includes source transcript for an active side-chat source turn', async () => {
		const sideChat = createSideChatContributions(disposables);
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-turn', 'source question', '2025-01-01T00:00:00.000Z'));

		const first = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'side question', origin: { kind: MessageKind.User } },
			turnId: 'side-turn',
		});

		assert.strictEqual(first.message.text, injectSideChatContext('side question', undefined, 'User request:\nsource question'));
	});

	test('preserves active side-chat context when the source completes during metadata lookup', async () => {
		const metadataReadStarted = new DeferredPromise<void>();
		const releaseMetadata = new DeferredPromise<void>();
		const database = new class extends TestSessionDatabase {
			override async getMetadata(key: string): Promise<string | undefined> {
				metadataReadStarted.complete();
				await releaseMetadata.p;
				return super.getMetadata(key);
			}
		}();
		const sideChat = createSideChatContributions(disposables, undefined, undefined, { database });
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-turn', 'source question'));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, {
			type: ActionType.ChatResponsePart,
			turnId: 'source-turn',
			part: { kind: ResponsePartKind.Markdown, id: 'partial', content: 'partial answer' },
		});

		const sending = sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'side question', origin: { kind: MessageKind.User } },
			turnId: 'side-turn',
		});
		await metadataReadStarted.p;
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('source-turn', 1));
		await releaseMetadata.complete();

		assert.strictEqual((await sending).message.text, injectSideChatContext('side question', 'partial answer', 'User request:\nsource question'));
	});

	test('includes only local context after the active side-chat fork anchor', async () => {
		const sideChat = createSideChatContributions(disposables);
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-concrete', 'source question', '2025-01-01T00:00:00.000Z'));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('source-concrete', 1));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('local-turn', '!command', '2025-01-01T00:00:01.000Z'));
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('local-turn', 1));
		sideChat.localTurns.noteInMemory(sideChat.session, sideChat.sourceChat, 'local-turn', 'source-concrete', 1);
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnStarted('source-turn', 'still running', '2025-01-01T00:00:02.000Z'));

		const first = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'side question', origin: { kind: MessageKind.User } },
			turnId: 'side-turn',
		});

		assert.strictEqual(first.message.text, injectSideChatContext('side question', undefined, 'User request:\n!command\n\n---\n\nUser request:\nstill running'));
	});

	test('injects context after failed or cancelled first side-chat attempts', async () => {
		const reasons: readonly ITurnEnd['reason'][] = [
			{ kind: 'error', error: { errorType: 'test', message: 'failed' }, resumable: false },
			{ kind: 'cancelled' },
		];
		for (const reason of reasons) {
			const sideChat = createSideChatContributions(disposables);
			const firstMessage = { text: 'first attempt', origin: { kind: MessageKind.User } };
			await sideChat.service.outgoingTurn({
				session: sideChat.session,
				chat: sideChat.sideChat,
				message: firstMessage,
				turnId: 'first-turn',
			});
			sideChat.stateManager.dispatchServerAction(sideChat.sideChat, {
				type: ActionType.ChatTurnStarted,
				turnId: 'first-turn',
				startedAt: '2025-01-01T00:00:00.000Z',
				message: firstMessage,
			});
			if (reason.kind === 'error') {
				sideChat.stateManager.dispatchServerAction(sideChat.sideChat, {
					type: ActionType.ChatError,
					turnId: 'first-turn',
					duration: 1,
					part: {
						kind: ResponsePartKind.Error,
						error: reason.error,
					},
				});
			} else {
				sideChat.stateManager.dispatchServerAction(sideChat.sideChat, {
					type: ActionType.ChatTurnCancelled,
					turnId: 'first-turn',
					duration: 1,
				});
			}
			sideChat.service.turnEnd({
				session: sideChat.session,
				channel: sideChat.sideChat,
				turnId: 'first-turn',
				reason,
			});

			const retry = await sideChat.service.outgoingTurn({
				session: sideChat.session,
				chat: sideChat.sideChat,
				message: { text: 'retry', origin: { kind: MessageKind.User } },
				turnId: 'retry-turn',
			});

			assert.strictEqual(retry.message.text, injectSideChatContext('retry'));
		}
	});

	test('includes source transcript for a host-injected local source turn', async () => {
		const sideChat = createSideChatContributions(disposables);
		const localMessage = { text: '/rename Side Chat', origin: { kind: MessageKind.User } };
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, {
			type: ActionType.ChatTurnStarted,
			turnId: 'source-turn',
			startedAt: '2025-01-01T00:00:00.000Z',
			message: localMessage,
		});
		sideChat.stateManager.dispatchServerAction(sideChat.sourceChat, chatTurnComplete('source-turn', 1));
		sideChat.localTurns.noteInMemory(sideChat.session, sideChat.sourceChat, 'source-turn', undefined, 1);

		const firstProviderMessage = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'side question', origin: { kind: MessageKind.User } },
			turnId: 'provider-turn',
		});

		assert.strictEqual(firstProviderMessage.message.text, injectSideChatContext('side question', undefined, 'User request:\n/rename Side Chat'));
	});

	test('strips inherited turns and context while hydrating a side chat', async () => {
		const sideChat = createSideChatContributions(disposables, 'inherited');
		const turns = await sideChat.service.hydrateTurns(
			{ session: sideChat.session, chat: sideChat.sideChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(sideChat.session, sideChat.sideChat, buildDefaultChatUri(sideChat.session)) },
			[
				hydrationTurn('inherited'),
				{ ...hydrationTurn('seed'), message: { text: injectSideChatContext('side question'), origin: { kind: MessageKind.User } } },
				hydrationTurn('follow-up'),
			],
		);

		assert.deepStrictEqual(turns.map(turn => [turn.id, turn.message.text]), [
			['seed', 'side question'],
			['follow-up', 'follow-up'],
		]);
	});

	test('uses the host-persisted inherited turn id before the side chat sends its first turn', async () => {
		const sideChat = createSideChatContributions(disposables, 'inherited');
		const turns = await sideChat.service.hydrateTurns(
			{ session: sideChat.session, chat: sideChat.sideChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(sideChat.session, sideChat.sideChat, buildDefaultChatUri(sideChat.session)) },
			[hydrationTurn('inherited'), hydrationTurn('side-turn')],
		);

		assert.deepStrictEqual(turns.map(turn => turn.id), ['side-turn']);
	});

	test('does not re-inject context after hydration finds a completed side-chat turn', async () => {
		const sideChat = createSideChatContributions(disposables, 'inherited');
		await sideChat.service.hydrateTurns(
			{ session: sideChat.session, chat: sideChat.sideChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(sideChat.session, sideChat.sideChat, buildDefaultChatUri(sideChat.session)) },
			[
				hydrationTurn('inherited'),
				{ ...hydrationTurn('seed'), message: { text: injectSideChatContext('side question'), origin: { kind: MessageKind.User } } },
			],
		);

		const later = await sideChat.service.outgoingTurn({
			session: sideChat.session,
			chat: sideChat.sideChat,
			message: { text: 'follow up', origin: { kind: MessageKind.User } },
			turnId: 'later-turn',
		});

		assert.strictEqual(later.message.text, 'follow up');
	});

	test('finds the side-chat boundary from its seed marker without a persisted inherited turn id', async () => {
		const sideChat = createSideChatContributions(disposables);
		const turns = await sideChat.service.hydrateTurns(
			{ session: sideChat.session, chat: sideChat.sideChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(sideChat.session, sideChat.sideChat, buildDefaultChatUri(sideChat.session)) },
			[
				hydrationTurn('inherited'),
				{ ...hydrationTurn('seed'), message: { text: injectSideChatContext('side question'), origin: { kind: MessageKind.User } } },
				hydrationTurn('follow-up'),
			],
		);

		assert.deepStrictEqual(turns.map(turn => turn.id), ['seed', 'follow-up']);
	});

	test('preserves side-chat history when its boundary cannot be located', async () => {
		const sideChat = createSideChatContributions(disposables);
		const input = [hydrationTurn('restored-turn')];

		assert.strictEqual(await sideChat.service.hydrateTurns({ session: sideChat.session, chat: sideChat.sideChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(sideChat.session, sideChat.sideChat, buildDefaultChatUri(sideChat.session)) }, input), input);
	});

	test('leaves a non-side-chat origin untouched', async () => {
		const sideChat = createSideChatContributions(disposables);
		const ordinaryChat = buildChatUri(sideChat.session, 'ordinary');
		sideChat.stateManager.addChat(sideChat.session, ordinaryChat, creationTimeChatStorageResource(sideChat.session, ordinaryChat, buildDefaultChatUri(sideChat.session)), { title: 'Ordinary' });
		const input = [hydrationTurn('ordinary')];

		assert.strictEqual(await sideChat.service.hydrateTurns({ session: sideChat.session, chat: ordinaryChat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(sideChat.session, ordinaryChat, buildDefaultChatUri(sideChat.session)) }, input), input);
	});

	test('threads hydrated turns through contributions in order', async () => {
		const contributions = disposables.add(createContributions(disposables, SecondHydrationContribution, FirstHydrationContribution));

		const turns = await contributions.hydrateTurns(hydrationContext(), [hydrationTurn('initial')]);

		assert.deepStrictEqual(calls, ['first:initial', 'second:initial,first']);
		assert.deepStrictEqual(turns.map(turn => turn.id), ['initial', 'first', 'second']);
	});

	test('persists a terminal failed turn after its nearest non-local predecessor', async () => {
		const contributions = createBuiltInContributions(disposables);
		const chat = buildDefaultChatUri(contributions.session);
		const providerTurn = hydrationTurn('provider-turn');
		const localTurn = {
			...hydrationTurn('local-command'),
			message: { text: '/rename Renamed', origin: { kind: MessageKind.User } },
		};
		contributions.stateManager.dispatchServerAction(chat, {
			type: ActionType.ChatTurnStarted,
			turnId: providerTurn.id,
			startedAt: '2025-01-01T00:00:00.000Z',
			message: providerTurn.message,
		});
		contributions.stateManager.dispatchServerAction(chat, chatTurnComplete(providerTurn.id, 1));
		contributions.stateManager.dispatchServerAction(chat, {
			type: ActionType.ChatTurnStarted,
			turnId: localTurn.id,
			startedAt: '2025-01-01T00:01:00.000Z',
			message: localTurn.message,
		});
		contributions.stateManager.dispatchServerAction(chat, chatTurnComplete(localTurn.id, 1));
		contributions.localTurns.record(contributions.session, chat, localTurn, providerTurn.id);
		contributions.stateManager.dispatchServerAction(chat, chatTurnStarted('failed-turn', 'failed prompt', '2025-01-01T00:02:00.000Z'));
		contributions.stateManager.dispatchServerAction(chat, {
			type: ActionType.ChatError,
			turnId: 'failed-turn',
			duration: 1,
			part: { kind: ResponsePartKind.Error, error: { errorType: 'requestFailed', message: 'failed' } },
		});
		contributions.service.turnEnd({
			session: contributions.session,
			channel: chat,
			turnId: 'failed-turn',
			reason: { kind: 'error', error: { errorType: 'requestFailed', message: 'failed' }, resumable: false },
		});
		await timeout(0);
		await contributions.chatRows.getPersistedTurns(URI.parse(contributions.session), URI.parse(chat));

		const [record] = (await contributions.database.getPersistedTurns()).filter(candidate => candidate.kind === 'failed');
		assert.ok(record);
		const restored = await contributions.service.hydrateTurns({ session: contributions.session, chat, isDefaultChat: true, storageResource: creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)) }, [providerTurn]);

		assert.deepStrictEqual({
			anchor: record.anchorTurnId,
			restored: restored.map(turn => turn.id),
		}, {
			anchor: providerTurn.id,
			restored: [providerTurn.id, 'failed-turn'],
		});
	});

	test('persists neither resumable failures nor failures that later complete successfully', async () => {
		const contributions = createBuiltInContributions(disposables);
		const chat = buildDefaultChatUri(contributions.session);
		const error = { errorType: 'requestFailed', message: 'failed' };
		for (const turnId of ['resumable-turn', 'completed-turn']) {
			contributions.stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, turnId, '2025-01-01T00:00:00.000Z'));
			contributions.stateManager.dispatchServerAction(chat, {
				type: ActionType.ChatError,
				turnId,
				duration: 1,
				part: { kind: ResponsePartKind.Error, error, ...(turnId === 'resumable-turn' ? { resumable: true } : {}) },
			});
			contributions.service.turnEnd({
				session: contributions.session,
				channel: chat,
				turnId,
				reason: { kind: 'error', error, resumable: turnId === 'resumable-turn' },
			});
		}
		await timeout(0);
		contributions.stateManager.dispatchServerAction(chat, { type: ActionType.ChatTurnResume, turnId: 'completed-turn' });
		contributions.stateManager.dispatchServerAction(chat, chatTurnComplete('completed-turn', 1));
		contributions.service.turnEnd({ session: contributions.session, channel: chat, turnId: 'completed-turn', reason: { kind: 'success' } });
		await timeout(0);

		assert.deepStrictEqual((await contributions.database.getPersistedTurns()).filter(record => record.kind === 'failed'), []);
	});

	test('awaits asynchronous hydration contributions', async () => {
		const contributions = disposables.add(createContributions(disposables, AsyncHydrationContribution));

		const turns = await contributions.hydrateTurns(hydrationContext(), []);

		assert.deepStrictEqual(calls, ['async']);
		assert.deepStrictEqual(turns.map(turn => turn.id), ['async']);
	});

	test('preserves the previous turns when a hydration contribution fails', async () => {
		const contributions = disposables.add(createContributions(disposables, FollowingHydrationContribution, ThrowingHydrationContribution, PreviousHydrationContribution));

		const turns = await contributions.hydrateTurns(hydrationContext(), []);

		assert.deepStrictEqual(calls, ['following:previous']);
		assert.deepStrictEqual(turns.map(turn => turn.id), ['previous']);
	});

	test('threads restored chat state through contributions in order', async () => {
		const contributions = disposables.add(createContributions(disposables, SecondChatHydrationContribution, FirstChatHydrationContribution));

		const restored = await contributions.hydrateChat(hydrationContext(), {});

		assert.deepStrictEqual(restored, {
			title: 'first',
			draft: { text: 'first draft', origin: { kind: MessageKind.User } },
		});
	});

	test('awaits asynchronous chat hydration contributions', async () => {
		const contributions = disposables.add(createContributions(disposables, SecondChatHydrationContribution, AsyncChatHydrationContribution));

		assert.deepStrictEqual(await contributions.hydrateChat(hydrationContext(), {}), {
			title: 'async',
			draft: { text: 'async draft', origin: { kind: MessageKind.User } },
		});
	});

	test('preserves the previous chat state when a hydration contribution fails', async () => {
		const contributions = disposables.add(createContributions(disposables, FollowingChatHydrationContribution, ThrowingChatHydrationContribution, PreviousChatHydrationContribution));

		const restored = await contributions.hydrateChat(hydrationContext(), {});

		assert.deepStrictEqual({ calls, restored }, {
			calls: ['following:previous'],
			restored: {
				title: 'previous',
				draft: { text: 'previous draft', origin: { kind: MessageKind.User } },
			},
		});
	});

	test('skips contributions without an onHydrateChat hook', async () => {
		const contributions = disposables.add(createContributions(disposables, OrderedFirstContribution));
		const restored = { title: 'initial' };

		assert.strictEqual(await contributions.hydrateChat(hydrationContext(), restored), restored);
	});

	test('runs built-in chat hydration contributions in the original sequence', async () => {
		const contributions = createBuiltInContributions(disposables);
		const chat = buildChatUri(contributions.session, 'peer');
		const titleKey = customChatTitleMetadataKey(chat);
		const draft = { text: 'Restored draft', origin: { kind: MessageKind.User } };
		await contributions.database.setMetadata(titleKey, 'Restored title');
		await contributions.database.setChatDraft(URI.parse(chat), draft);
		await contributions.database.setMetadata(AH_CHAT_CONFIG_VALUES_DB_KEY, JSON.stringify({ chat, values: { autoApprove: 'autoApprove' } }));
		const getMetadata = contributions.database.getMetadata.bind(contributions.database);
		const getChatDraft = contributions.database.getChatDraft.bind(contributions.database);
		contributions.database.getMetadata = async key => {
			if (key === titleKey) {
				calls.push('sessionTitle');
			} else if (key === AH_CHAT_CONFIG_VALUES_DB_KEY) {
				calls.push('chatConfig');
			}
			return getMetadata(key);
		};
		contributions.database.getChatDraft = async resource => {
			calls.push('chatDraft');
			return getChatDraft(resource);
		};

		const restored = await contributions.service.hydrateChat({ session: contributions.session, chat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)) }, {});

		assert.deepStrictEqual({ calls, restored }, {
			calls: ['sessionTitle', 'chatDraft', 'chatConfig'],
			restored: {
				title: 'Restored title',
				draft,
				config: { values: { autoApprove: 'autoApprove' } },
			},
		});
	});

	test('hydrates a chat-local title before the session compatibility mirror', async () => {
		const contributions = createBuiltInContributions(disposables);
		const chat = buildChatUri(contributions.session, 'peer');
		await contributions.database.setMetadata(SESSION_CUSTOM_TITLE_KEY, 'Chat-local title');
		await contributions.database.setMetadata(customChatTitleMetadataKey(chat), 'Legacy title');

		assert.deepStrictEqual(await contributions.service.hydrateChat({ session: contributions.session, chat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)) }, {}), {
			title: 'Chat-local title',
		});
	});

	test('accepts a cached chat title without reading title metadata', async () => {
		const contributions = createBuiltInContributions(disposables);
		const chat = buildChatUri(contributions.session, 'peer');
		let metadataReads = 0;
		// Loading the session state (first row access) legitimately reads metadata; warm it up first.
		await contributions.chatRows.getDraft(URI.parse(contributions.session), URI.parse(chat));
		const getMetadata = contributions.database.getMetadata.bind(contributions.database);
		contributions.database.getMetadata = async key => {
			// The chat's own config is not title metadata; reading it is part of every chat's restore.
			if (key !== AH_CHAT_CONFIG_VALUES_DB_KEY) {
				metadataReads++;
			}
			return getMetadata(key);
		};

		disposables.add(toDisposable(() => { contributions.database.getMetadata = getMetadata; }));
		assert.deepStrictEqual({
			restored: await contributions.service.hydrateChat({ session: contributions.session, chat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, chat, buildDefaultChatUri(contributions.session)) }, { title: 'Cached title' }),
			metadataReads,
		}, {
			restored: { title: 'Cached title' },
			metadataReads: 0,
		});
	});

	test('hydrates authoritative normalized titles and clears from a full catalog instead of accepting stale cached titles', async () => {
		const database = disposables.add(new AgentHostDatabase(':memory:'));
		const persistence = new AgentHostPeerChatStore(database, createSessionDataService(new TestSessionDatabase()), new NullLogService(), createLiveChatOwnership(() => undefined, () => undefined), createTestSessionStateStore(database, createSessionDataService(new TestSessionDatabase())), noOlderBuildCopyParticipant);
		const contributions = createSessionTitleContributions(disposables, persistence);
		await database.registerRuntimeSession(contributions.session, { provider: 'test', startTime: 1, source: 'explicit' }, { checkTombstone: true });
		const peers = Array.from({ length: 100 }, (_, index) => ({
			chat: buildChatUri(contributions.session, `restored-${index}`), order: index + 1,
			metadata: { ...(index > 0 ? { summary: `Authoritative ${index}` } : {}) },
		}));
		await database.registerChatCatalogV2(contributions.session, {
			defaultChat: { chat: contributions.defaultChat, order: 0 },
			peers,
			privateDescendants: Array.from({ length: 899 }, (_, index) => ({ chat: buildChatUri(contributions.session, `private-${index}`) })),
		});
		const restored = await Promise.all(peers.map(peer => contributions.service.hydrateChat({
			session: contributions.session, chat: peer.chat, isDefaultChat: false, storageResource: creationTimeChatStorageResource(contributions.session, peer.chat, buildDefaultChatUri(contributions.session)),
		}, { title: 'Stale cached title' })));
		assert.deepStrictEqual(restored.map(chat => chat.title), peers.map(peer => peer.metadata.summary));
	});
});
