/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StringSHA1 } from '../../../../base/common/hash.js';
import { getAgentHostHarnessForTelemetry, getAgentHostSessionTypeForTelemetry, isAcpAgentHostSessionType, isRemoteAgentHostSessionType } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import { ITelemetryService, normalizeModelRouterTelemetryId } from '../../../../platform/telemetry/common/telemetry.js';
import { reportSessionArtifactOpen, SessionArtifactOpenSource } from '../../../common/sessionArtifactOpenTelemetry.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID, REMOTE_AGENT_HOST_PROVIDER_PREFIX } from './agentHostSessionsProvider.js';
import { getWellKnownChangesetId, ISession, ISessionWorkspace, SessionArtifactKind } from '../../../services/sessions/common/session.js';
import { SessionWorkspaceError } from '../../../services/sessions/common/sessionWorkspaces.js';

/** Bounded provider categories emitted by Agents window telemetry. */
export type SessionsTelemetryProviderId = 'default-copilot' | 'local-agent-host' | 'remote-agent-host' | 'other';

/** Removes connection-specific details from a sessions provider identifier. */
export function getSessionsTelemetryProviderId(providerId: string): SessionsTelemetryProviderId {
	if (providerId === 'default-copilot' || providerId === LOCAL_AGENT_HOST_PROVIDER_ID) {
		return providerId;
	}
	if (providerId === 'remote-agent-host' || providerId.startsWith(REMOTE_AGENT_HOST_PROVIDER_PREFIX)) {
		return 'remote-agent-host';
	}
	return 'other';
}

/** Keeps the built-in `local` and `cloud` environments and reduces any other, such as a remote agent host's, to its provider category. */
export function getSessionsTelemetryEnvironmentId(environmentId: string): string {
	return environmentId === 'local' || environmentId === 'cloud' ? environmentId : getSessionsTelemetryProviderId(environmentId);
}

/** Removes the remote connection authority from an agent session type identifier. */
export function getSessionsTelemetryAgentId(sessionTypeId: string): string {
	return isRemoteAgentHostSessionType(sessionTypeId)
		? getAgentHostHarnessForTelemetry(sessionTypeId) ?? sessionTypeId
		: getAgentHostSessionTypeForTelemetry(sessionTypeId);
}

/**
 * Removes connection details from a model identifier. Remote agent host models are
 * identified as `{sessionType}:{model}` and that session type embeds the connection
 * authority, so only the provider-local model identifier is kept for them. Model
 * routers are reported as `modelRouter`.
 */
export function getSessionsTelemetryModelId(sessionTypeId: string, modelId: string | undefined): string | undefined {
	if (isAcpAgentHostSessionType(sessionTypeId)) {
		// A configured peer supplies its own model ids, which can name a private deployment.
		return undefined;
	}
	if (!modelId || !isRemoteAgentHostSessionType(sessionTypeId)) {
		return normalizeModelRouterTelemetryId(modelId);
	}
	const vendorPrefix = `${sessionTypeId}:`;
	return modelId.startsWith(vendorPrefix) ? normalizeModelRouterTelemetryId(modelId.slice(vendorPrefix.length)) : undefined;
}

/** Hashes a session identifier while preserving deterministic event correlation. */
export function hashSessionIdForTelemetry(sessionId: string): string {
	const sha1 = new StringSHA1();
	sha1.update(sessionId);
	return sha1.digest();
}

export interface ISessionComparisonModelOutcomeTelemetry {
	readonly comparisonId: string;
	readonly attemptIndex: number;
	readonly attemptCount: number;
	readonly providerId: SessionsTelemetryProviderId;
	readonly agentId: string;
	readonly modelId?: string;
	readonly recommended: boolean;
	readonly judgeProviderId: SessionsTelemetryProviderId;
	readonly judgeAgentId: string;
	readonly judgeModelId?: string;
}

type SessionComparisonModelOutcomeEvent = ISessionComparisonModelOutcomeTelemetry;

type SessionComparisonModelOutcomeClassification = {
	owner: 'meganrogge';
	comment: 'Tracks which provider, agent, and model combinations participate in judged comparisons and which combination the Judge recommends.';
	comparisonId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'A hashed identifier used to group model outcomes from the same comparison.' };
	attemptIndex: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The zero-based ordinal of this attempt among the attempts reviewed by the Judge.' };
	attemptCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of attempts reviewed by the Judge.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The bounded Sessions provider category used by this attempt.' };
	agentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The agent type identifier used by this attempt.' };
	modelId?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The resolved or configured model identifier used by this attempt.' };
	recommended: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the Judge recommended this attempt.' };
	judgeProviderId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The bounded Sessions provider category used by the Judge.' };
	judgeAgentId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The agent type identifier used by the Judge.' };
	judgeModelId?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The resolved or configured model identifier used by the Judge.' };
};

export function logSessionComparisonModelOutcome(telemetryService: ITelemetryService, data: ISessionComparisonModelOutcomeTelemetry): void {
	telemetryService.publicLog2<SessionComparisonModelOutcomeEvent, SessionComparisonModelOutcomeClassification>('agents/sessionComparisonModelOutcome', data);
}

export interface ISessionComparisonAttemptCompletedTelemetry {
	readonly comparisonId: string;
	readonly attemptIndex: number;
	readonly elapsedMs: number;
	readonly inputTokens?: number;
	readonly cachedTokens?: number;
	readonly outputTokens?: number;
	readonly tokenCountIsComplete: boolean;
}

type SessionComparisonAttemptCompletedEvent = ISessionComparisonAttemptCompletedTelemetry;

type SessionComparisonAttemptCompletedClassification = {
	owner: 'meganrogge';
	comment: 'Tracks elapsed time and token usage of a comparison attempt when its first turn becomes terminal.';
	comparisonId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'A hashed identifier used to join this attempt with its Judge model outcome.' };
	attemptIndex: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The zero-based ordinal of this attempt among the attempts reviewed by the Judge.' };
	elapsedMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Provider-reported elapsed milliseconds for the terminal first turn.' };
	inputTokens?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Input tokens for the first turn, omitted when usage is unavailable.' };
	cachedTokens?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Cached input tokens for the first turn, omitted when accounting is incomplete. Already included in inputTokens.' };
	outputTokens?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Output tokens for the first turn, omitted when usage is unavailable.' };
	tokenCountIsComplete: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Whether token accounting covers the complete first turn. False when usage is missing or partial.' };
};

export function logSessionComparisonAttemptCompleted(telemetryService: ITelemetryService, data: ISessionComparisonAttemptCompletedTelemetry): void {
	telemetryService.publicLog2<SessionComparisonAttemptCompletedEvent, SessionComparisonAttemptCompletedClassification>('agents/sessionComparisonAttemptCompleted', data);
}

/** Counts non-archived, non-automation sessions shown in the primary Sessions list. */
export function getNonArchivedSessionListCount(sessions: readonly ISession[]): number {
	return sessions.filter(session => !session.isArchived.get() && !(session.isAutomation?.get() ?? false)).length;
}

type SessionsListCompactViewStateEvent = {
	enabled: boolean;
};

type SessionsListCompactViewStateClassification = {
	owner: 'sandy081';
	comment: 'Tracks compact Sessions list adoption when the Sessions view initializes.';
	enabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the user has compact Sessions list view enabled.' };
};

/** Logs the profile-persisted compact Sessions list preference once when the Sessions view initializes. */
export function logSessionsListCompactViewState(telemetryService: ITelemetryService, enabled: boolean): void {
	telemetryService.publicLog2<SessionsListCompactViewStateEvent, SessionsListCompactViewStateClassification>('vscodeAgents.sessionsList/compactViewState', { enabled });
}

type SessionsListSeparateGroupsAndWorkspacesToggledEvent = {
	enabled: boolean;
};

type SessionsListSeparateGroupsAndWorkspacesToggledClassification = {
	owner: 'lszomoru';
	comment: 'The user turned Separate Groups and Workspaces on or off in the sessions list (its overflow menu, or the phone\'s view sheet).';
	enabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether groups and workspaces are separated after the toggle.' };
};

/** Logs that the user turned Separate Groups and Workspaces on or off in the sessions list. */
export function logSessionsListSeparateGroupsAndWorkspacesToggled(telemetryService: ITelemetryService, enabled: boolean): void {
	telemetryService.publicLog2<SessionsListSeparateGroupsAndWorkspacesToggledEvent, SessionsListSeparateGroupsAndWorkspacesToggledClassification>('vscodeAgents.sessionsList/separateGroupsAndWorkspacesToggled', { enabled });
}

export function logSessionArtifactOpen(telemetryService: ITelemetryService, sessionId: string, kind: SessionArtifactKind, isArtifact: boolean, source: SessionArtifactOpenSource = 'recorded'): void {
	reportSessionArtifactOpen(telemetryService, { surface: 'agentsWindow', agentSessionId: hashSessionIdForTelemetry(sessionId), kind, isArtifact, source });
}

// --- Titlebar button interactions ---

export type SessionsInteractionButton =
	| 'newSession'
	| 'runPrimaryTask'
	| 'addTask'
	| 'generateNewTask'
	| 'openTerminal'
	| 'openInVSCode';

export type SessionsInteractionSource = 'menu' | 'actionWidget' | 'titleBar' | 'sidebar';

type SessionsInteractionEvent = {
	button: string;
	source?: string;
};

type SessionsInteractionClassification = {
	owner: 'osortega';
	comment: 'Tracks user interactions with buttons in the Agents window';
	button: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The identifier of the button that was clicked' };
	source?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The UI surface that triggered the interaction (menu, actionWidget, titleBar or sidebar)' };
};

/**
 * Log a titlebar button interaction in the Agents window.
 */
export function logSessionsInteraction(telemetryService: ITelemetryService, button: SessionsInteractionButton, source?: SessionsInteractionSource): void {
	telemetryService.publicLog2<SessionsInteractionEvent, SessionsInteractionClassification>('vscodeAgents.interaction', source ? { button, source } : { button });
}

/** Presentation shown for a response-text selection in the Agents window. */
export type ResponseSelectionWidgetVariant = 'askQuestionInput' | 'actionMenu';

/** User interaction with the response-selection widget. */
export type ResponseSelectionWidgetAction = 'shown' | 'askQuestionOpened' | 'askQuestionSubmitted' | 'quote' | 'copy';

type ResponseSelectionWidgetEvent = {
	variant: ResponseSelectionWidgetVariant;
	action: ResponseSelectionWidgetAction;
};

type ResponseSelectionWidgetClassification = {
	owner: 'ulugbekna';
	comment: 'Measures exposure to and use of the response-text selection widget in the Agents window.';
	variant: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The widget presentation shown: the existing ask-question input or the experimental action menu.' };
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The widget exposure or action: shown, question opened or submitted, quote, or copy.' };
};

export function logResponseSelectionWidgetAction(telemetryService: ITelemetryService, variant: ResponseSelectionWidgetVariant, action: ResponseSelectionWidgetAction): void {
	telemetryService.publicLog2<ResponseSelectionWidgetEvent, ResponseSelectionWidgetClassification>('vscodeAgents.responseSelectionWidget/action', { variant, action });
}

// --- Changes panel interactions ---

type SidePanelToggleEvent = {
	visible: boolean;
};

type SidePanelToggleClassification = {
	owner: 'sandy081';
	comment: 'Tracks when the user toggles the Agents window side panel (editor area + auxiliary bar) open or closed.';
	visible: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the side panel is now visible.' };
};

export function logSidePanelToggle(telemetryService: ITelemetryService, visible: boolean): void {
	telemetryService.publicLog2<SidePanelToggleEvent, SidePanelToggleClassification>('vscodeAgents.layout/toggleSidePanel', { visible });
}

type ChangesViewVersionModeChangeEvent = {
	mode: string;
};

type ChangesViewVersionModeChangeClassification = {
	owner: 'osortega';
	comment: 'Tracks when the user switches the version mode in the Changes panel (Branch Changes, Session Changes, Last Turn).';
	mode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The well-known id of the changeset selected by the user, or other for a provider-defined changeset.' };
};

export function logChangesViewVersionModeChange(telemetryService: ITelemetryService, changesetId: string): void {
	telemetryService.publicLog2<ChangesViewVersionModeChangeEvent, ChangesViewVersionModeChangeClassification>('vscodeAgents.changesView/versionModeChange', { mode: getWellKnownChangesetId(changesetId) });
}

type ChangesViewFileSelectEvent = {
	changeType: string;
};

type ChangesViewFileSelectClassification = {
	owner: 'osortega';
	comment: 'Tracks when the user selects a changed file in the Changes panel.';
	changeType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The type of change (added, modified, deleted).' };
};

export function logChangesViewFileSelect(telemetryService: ITelemetryService, changeType: string): void {
	telemetryService.publicLog2<ChangesViewFileSelectEvent, ChangesViewFileSelectClassification>('vscodeAgents.changesView/fileSelect', { changeType });
}

type ChangesViewViewModeChangeEvent = {
	mode: string;
};

type ChangesViewViewModeChangeClassification = {
	owner: 'osortega';
	comment: 'Tracks when the user switches between list and tree view modes in the Changes panel.';
	mode: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The view mode selected by the user (list or tree).' };
};

export function logChangesViewViewModeChange(telemetryService: ITelemetryService, mode: string): void {
	telemetryService.publicLog2<ChangesViewViewModeChangeEvent, ChangesViewViewModeChangeClassification>('vscodeAgents.changesView/viewModeChange', { mode });
}

// --- Shared multi-root topology helpers ---

/**
 * The browser-projected git/non-git shape of a session's workspace folders,
 * used for telemetry. These counts come from workspace *metadata*
 * (`folder.gitRepository`), distinct from the agent host's Node-side git probe;
 * `folderCount === gitFolderCount + nonGitFolderCount`.
 */
export interface ISessionWorkspaceTopology {
	readonly folderCount: number;
	readonly gitFolderCount: number;
	readonly nonGitFolderCount: number;
	readonly isMultiRoot: boolean;
}

/**
 * Derives the reconcilable {@link ISessionWorkspaceTopology} from a session's
 * total and git-backed folder counts (`isMultiRoot` uses the folder-count
 * convention shared across sessions telemetry).
 */
export function classifySessionWorkspaceTopology(folderCount: number, gitFolderCount: number): ISessionWorkspaceTopology {
	return {
		folderCount: folderCount,
		gitFolderCount,
		nonGitFolderCount: folderCount - gitFolderCount,
		isMultiRoot: folderCount > 1,
	};
}

/** What a session's workspace is, for telemetry: no folder (a quick chat), one folder, several folders without a workspace file, or a `.code-workspace` file. */
export type SessionWorkspaceKind = 'none' | 'folder' | 'folders' | 'workspaceFile';

/** The {@link SessionWorkspaceKind} of a session's workspace. */
export function getSessionWorkspaceKind(workspace: Pick<ISessionWorkspace, 'folders' | 'workspaceConfig'> | undefined): SessionWorkspaceKind {
	if (workspace?.workspaceConfig) {
		return 'workspaceFile';
	}
	const folderCount = workspace?.folders.length ?? 0;
	return folderCount > 1 ? 'folders' : folderCount === 1 ? 'folder' : 'none';
}

// --- Workspaces and groups of the Agents window ---

/** What the user did with a workspace or a custom group. */
export type SessionWorkspaceAction = 'create' | 'edit' | 'remove' | 'delete' | 'openInEditor' | 'open';

/** Whether the user acted on a workspace or on a custom group of sessions. */
export type SessionWorkspaceActionKind = 'workspace' | 'group';

/** Where the user started the action. */
export type SessionWorkspaceActionSource =
	/** A sessions list header toolbar, row context menu, row double-click, or the list's own New Group. */
	| 'sessionsList'
	/** The New Session composer's workspace picker: a row's toolbar, a missing workspace's row, Open Workspace from File... or New Workspace... */
	| 'picker'
	/** The Workspace editor's Remove Workspace... for a missing workspace file. */
	| 'workspaceEditor'
	/** An editor window that hands its workspace file to the Agents window. */
	| 'editorWindow'
	/** New Workspace... or New Group... run without arguments: from a New menu or the Command Palette, which can't be told apart. */
	| 'newMenuOrCommandPalette'
	/** Edit, Remove or Open Workspace in Editor Window run without a workspace, which only the Command Palette does. */
	| 'commandPalette'
	| 'unknown';

const sessionWorkspaceActionSources: ReadonlySet<string> = new Set<SessionWorkspaceActionSource>(['sessionsList', 'picker', 'workspaceEditor', 'editorWindow', 'newMenuOrCommandPalette', 'commandPalette', 'unknown']);

/** Whether a command argument is a {@link SessionWorkspaceActionSource}. */
export function isSessionWorkspaceActionSource(value: unknown): value is SessionWorkspaceActionSource {
	return typeof value === 'string' && sessionWorkspaceActionSources.has(value);
}

/** How the action ended. */
export type SessionWorkspaceActionOutcome = 'done' | 'cancelled' | 'failed';

/**
 * Why the action failed: a {@link SessionWorkspaceError} code, or `removed` (the workspace or group was removed meanwhile,
 * such as in another window), `missing` (its workspace file is missing), `unavailable` (it is not on this computer) or
 * `unknown` (any other error).
 */
export type SessionWorkspaceActionError = SessionWorkspaceError['code'] | 'removed' | 'missing' | 'unavailable' | 'unknown';

/** Which fields of a workspace or group a Save changed. */
export interface ISessionWorkspaceChanges {
	readonly name: boolean;
	readonly icon: boolean;
	readonly color: boolean;
	/** Whether the set of folders changed, whatever their order. */
	readonly folders: boolean;
	/** Whether the default folder, the first, changed. */
	readonly defaultFolder: boolean;
}

/** One user act on a workspace or a custom group of the Agents window. */
export interface ISessionWorkspaceActionTelemetry {
	readonly action: SessionWorkspaceAction;
	readonly kind: SessionWorkspaceActionKind;
	readonly source: SessionWorkspaceActionSource;
	readonly outcome: SessionWorkspaceActionOutcome;
	readonly errorCode?: SessionWorkspaceActionError;
	/** The folders of the workspace acted on; 0 for a group, or when no workspace was picked. */
	readonly folderCount: number;
	/** What a done or failed edit changes; nothing otherwise. */
	readonly changes?: ISessionWorkspaceChanges;
}

type SessionWorkspaceActionEvent = {
	action: SessionWorkspaceAction;
	kind: SessionWorkspaceActionKind;
	source: SessionWorkspaceActionSource;
	outcome: SessionWorkspaceActionOutcome;
	errorCode: string;
	folderCount: number;
	nameChanged: boolean;
	iconChanged: boolean;
	colorChanged: boolean;
	foldersChanged: boolean;
	defaultFolderChanged: boolean;
};

type SessionWorkspaceActionClassification = {
	owner: 'lszomoru';
	comment: 'One user act on a workspace or a custom group of sessions in the Agents window: creating, editing, removing, deleting or opening it, and how that ended. Measures whether people create, use and reuse workspaces.';
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What the user did: create, edit, remove (keeping its workspace file), delete (also moving its workspace file to the trash), openInEditor (in an editor window), or open (an editor window handed its workspace file to the Agents window, or the user picked one with Open Workspace from File...).' };
	kind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What the user acted on: workspace, or group (a custom group of sessions).' };
	source: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the user started the action: sessionsList, picker (the New Session workspace picker), workspaceEditor, editorWindow, newMenuOrCommandPalette (New Workspace... or New Group... without arguments), commandPalette, or unknown.' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the action ended: done, cancelled by the user, or failed.' };
	errorCode: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Why a failed action failed: foldersUnknown, noTrash, folderNotWorkspaceFile, readOnly, removed (removed meanwhile), missing (workspace file missing), unavailable (not on this computer) or unknown; empty unless it failed.' };
	folderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of folders of the workspace acted on; 0 for a group or when no workspace was picked.' };
	nameChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether an edit changed the name; false for other actions.' };
	iconChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether an edit changed the icon; false for other actions.' };
	colorChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether an edit changed the color; false for other actions.' };
	foldersChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether an edit added or removed folders, whatever their order; false for other actions.' };
	defaultFolderChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether an edit changed the default folder, the first one; false for other actions.' };
};

/** Logs one user act on a workspace or a custom group, with no names, paths or URIs. */
export function logSessionWorkspaceAction(telemetryService: ITelemetryService, data: ISessionWorkspaceActionTelemetry): void {
	telemetryService.publicLog2<SessionWorkspaceActionEvent, SessionWorkspaceActionClassification>('agents/sessionWorkspaceAction', {
		action: data.action,
		kind: data.kind,
		source: data.source,
		outcome: data.outcome,
		errorCode: data.errorCode ?? '',
		folderCount: data.folderCount,
		nameChanged: data.changes?.name ?? false,
		iconChanged: data.changes?.icon ?? false,
		colorChanged: data.changes?.color ?? false,
		foldersChanged: data.changes?.folders ?? false,
		defaultFolderChanged: data.changes?.defaultFolder ?? false,
	});
}

/** Where the user changed the folders of a session: the New Session composer, or a running chat. */
export type SessionFoldersChangeSurface = 'composer' | 'runningChat';

/** Whether the user added folders to a session or removed one. */
export type SessionFoldersChangeAction = 'add' | 'remove';

/** How the change ended: folders added or removed, trust declined, refused by the session, or cancelled by the user. */
export type SessionFoldersChangeOutcome = 'added' | 'removed' | 'trustDeclined' | 'refused' | 'cancelled';

/** One user act that adds folders to, or removes a folder from, a session. */
export interface ISessionFoldersChangeTelemetry {
	readonly surface: SessionFoldersChangeSurface;
	readonly action: SessionFoldersChangeAction;
	readonly outcome: SessionFoldersChangeOutcome;
	/** The folders the session or chat works in afterwards, its first folder included. */
	readonly folderCountAfter: number;
}

type SessionFoldersChangedEvent = {
	surface: SessionFoldersChangeSurface;
	action: SessionFoldersChangeAction;
	outcome: SessionFoldersChangeOutcome;
	folderCountAfter: number;
};

type SessionFoldersChangedClassification = {
	owner: 'lszomoru';
	comment: 'One user act that adds folders to, or removes a folder from, a session in the Agents window, and how that ended. Measures whether people work in several folders without a workspace.';
	surface: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the user changed the folders: composer (the New Session composer) or runningChat (a running chat).' };
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the user added folders (add) or removed a folder (remove).' };
	outcome: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How it ended: added, removed, trustDeclined (the user did not trust the folders), refused (the session could not change its folders), or cancelled (no folder picked, or the chat changed meanwhile).' };
	folderCountAfter: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The number of folders the session or chat works in afterwards, its first folder included.' };
};

/** Logs one user act that adds folders to, or removes a folder from, a session, with no paths or URIs. */
export function logSessionFoldersChanged(telemetryService: ITelemetryService, data: ISessionFoldersChangeTelemetry): void {
	telemetryService.publicLog2<SessionFoldersChangedEvent, SessionFoldersChangedClassification>('agents/sessionFoldersChanged', {
		surface: data.surface,
		action: data.action,
		outcome: data.outcome,
		folderCountAfter: data.folderCountAfter,
	});
}

// --- Tunnel agent host discovery ---

export type TunnelDiscoveryTrigger =
	| 'startup'
	| 'rediscover'
	| 'sessionChange';

type TunnelDiscoveryResultEvent = {
	trigger: string;
	totalFound: number;
	withActiveHost: number;
	cachedBefore: number;
	autoConnectEnabled: boolean;
	hostsEnabled: boolean;
	success: boolean;
};

type TunnelDiscoveryResultClassification = {
	owner: 'osortega';
	comment: 'Tracks the outcome of agent-host tunnel discovery so we can diagnose stuck-after-discovery scenarios where tunnels are found but no providers ever appear.';
	trigger: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What initiated the discovery (startup, rediscover, sessionChange).' };
	totalFound: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of tunnels returned by the embedder after the protocol-version filter.' };
	withActiveHost: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of discovered tunnels that have a host process currently connected (hostConnectionCount > 0).' };
	cachedBefore: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of tunnels in the local recent-tunnels cache before this discovery run.' };
	autoConnectEnabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether chat.remoteAgentHostsAutoConnect is enabled.' };
	hostsEnabled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether chat.remoteAgentHostsEnabled is enabled.' };
	success: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether the discovery call itself completed (false when listTunnels threw).' };
};

export function logTunnelDiscoveryResult(
	telemetryService: ITelemetryService,
	data: {
		trigger: TunnelDiscoveryTrigger;
		totalFound: number;
		withActiveHost: number;
		cachedBefore: number;
		autoConnectEnabled: boolean;
		hostsEnabled: boolean;
		success: boolean;
	},
): void {
	telemetryService.publicLog2<TunnelDiscoveryResultEvent, TunnelDiscoveryResultClassification>('vscodeAgents.tunnelDiscovery/result', {
		trigger: data.trigger,
		totalFound: data.totalFound,
		withActiveHost: data.withActiveHost,
		cachedBefore: data.cachedBefore,
		autoConnectEnabled: data.autoConnectEnabled,
		hostsEnabled: data.hostsEnabled,
		success: data.success,
	});
}

// --- Tunnel agent host connect ---

export type TunnelConnectErrorCategory =
	| 'relayConnectionFailed'
	| 'auth'
	| 'authExpired'
	| 'network'
	| 'other';

export type TunnelConnectFailureReason =
	| 'hostOffline'
	| 'maxAttemptsReached'
	| 'auth'
	| 'authExpired';

type TunnelConnectAttemptEvent = {
	isReconnect: boolean;
	attempt: number;
	durationMs: number;
	success: boolean;
	errorCategory: string;
};

type TunnelConnectAttemptClassification = {
	owner: 'osortega';
	comment: 'Tracks individual agent-host tunnel connect attempts for performance and reliability.';
	isReconnect: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether this attempt was part of a reconnect cycle (true) or an initial connect (false).' };
	attempt: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Attempt number within the current connect session (1-based).' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Duration of this individual attempt in milliseconds.' };
	success: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether this individual attempt succeeded.' };
	errorCategory: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Category of error when the attempt failed (relayConnectionFailed, auth, authExpired, network, other); empty on success.' };
};

export function logTunnelConnectAttempt(telemetryService: ITelemetryService, data: { isReconnect: boolean; attempt: number; durationMs: number; success: boolean; errorCategory?: TunnelConnectErrorCategory }): void {
	telemetryService.publicLog2<TunnelConnectAttemptEvent, TunnelConnectAttemptClassification>('vscodeAgents.tunnelConnect/attempt', {
		isReconnect: data.isReconnect,
		attempt: data.attempt,
		durationMs: data.durationMs,
		success: data.success,
		errorCategory: data.errorCategory ?? '',
	});
}

type TunnelConnectResolvedEvent = {
	isReconnect: boolean;
	totalAttempts: number;
	totalDurationMs: number;
	success: boolean;
	failureReason: string;
};

type TunnelConnectResolvedClassification = {
	owner: 'osortega';
	comment: 'Tracks overall agent-host tunnel connect session outcomes for reliability.';
	isReconnect: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the resolved session was a reconnect cycle (true) or an initial connect (false).' };
	totalAttempts: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Total number of attempts made before resolution.' };
	totalDurationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; isMeasurement: true; comment: 'Total elapsed time from session start to resolution in milliseconds.' };
	success: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Whether the connect session ultimately succeeded.' };
	failureReason: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Reason the session terminated without connecting (hostOffline, maxAttemptsReached, auth, authExpired); empty on success.' };
};

export function logTunnelConnectResolved(telemetryService: ITelemetryService, data: { isReconnect: boolean; totalAttempts: number; totalDurationMs: number; success: boolean; failureReason?: TunnelConnectFailureReason }): void {
	telemetryService.publicLog2<TunnelConnectResolvedEvent, TunnelConnectResolvedClassification>('vscodeAgents.tunnelConnect/resolved', {
		isReconnect: data.isReconnect,
		totalAttempts: data.totalAttempts,
		totalDurationMs: data.totalDurationMs,
		success: data.success,
		failureReason: data.failureReason ?? '',
	});
}
