/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mnemonicButtonLabel } from '../../../../../base/common/labels.js';
import * as dom from '../../../../../base/browser/dom.js';
import * as touch from '../../../../../base/browser/touch.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { CountBadge } from '../../../../../base/browser/ui/countBadge/countBadge.js';
import { IAction, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { disposableTimeout, Limiter, RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { getOrSet, ResourceMap } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename, dirname } from '../../../../../base/common/resources.js';
import { autorun, IObservable, IReader, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, IActionListDelegate, IActionListItem, IActionListOptions } from '../../../../../platform/actionWidget/browser/actionList.js';
import { ITabDescriptor } from '../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { IMenuService, MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { DevContainerSample, devContainerSamples, devContainerSampleUri, findDevContainerSample, getDevContainerSampleUrl } from '../../../../../platform/agentHost/common/devContainerSamples.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpression, IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { IFolderLocation } from '../../../../../platform/workspace/common/folderLocations.js';
import { WORKSPACE_FILTER } from '../../../../../platform/workspace/common/workspace.js';
import { FolderLocationKind, getCurrentFolderLocationDescription, getFolderLocationDetail, getNewWorktreeDetail, getNewWorktreeLabel, groupFolderLocations } from '../../../chat/browser/agentSessions/agentHost/agentHostFolderLocationSections.js';
import { IGitHubInfo, isActiveSessionStatus, ISessionWorkspace, ISessionWorkspaceConfig, ISessionWorkspaceBrowseAction, ISessionWorkspaceBrowseOptions, SESSION_WORKSPACE_GROUP_GITHUB, SESSION_WORKSPACE_GROUP_LOCAL, SESSION_WORKSPACE_GROUP_REMOTE } from '../../../../services/sessions/common/session.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { cloneRepository } from '../cloneRepository.js';
import { IAgentHostFilterService } from '../../common/agentHostFilter.js';
import { IRecentWorkspace, ISessionsRecentWorkspacesService, isWorktreeWorkspaceUri } from '../sessionsRecentWorkspacesService.js';
import { IAgentHostSessionsProvider, isAgentHostEnvironmentAvailable, isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { SessionWorkspacePickerGroupContext } from '../../common/contextkeys.js';
import { compareWorkspaceRecency, IRecentSessionWorkspace, ISessionWorkspacesService, IWorkspaceRecency, SessionWorkspaceError } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { observableSessionWorkspacesEnabled } from '../../common/sessionConfig.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { DEFAULT_SESSION_WORKSPACE_ICON, getSessionWorkspaceIcon } from '../../../../services/sessions/common/sessionWorkspaceAppearance.js';
import { EDIT_SESSION_WORKSPACE_COMMAND_ID, INewSessionWorkspaceOptions, NEW_SESSION_WORKSPACE_COMMAND_ID, OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, REMOVE_SESSION_WORKSPACE_COMMAND_ID, SESSION_WORKSPACE_EDITOR_WHEN } from '../workspaceEditor/sessionWorkspaceEditorCommands.js';
// eslint-disable-next-line local/code-import-patterns -- TODO: move remote host options out of providers
import { getStatusHover, getStatusLabel, removeRemoteHost, showRemoteHostOptions } from '../../providers/remoteAgentHost/browser/remoteHostOptions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles, defaultCountBadgeStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { areDevContainerSamplesEnabled, DevContainerAgentHostEnabledSettingId, DevContainerSamplesEnabledSettingId, DevContainerWslcEnabledSettingId } from '../../common/devContainerAgentHostService.js';
import { reportNewChatPickerClosed } from '../newChatPickerTelemetry.js';
import { Menus } from '../menus.js';
import { markOnboardingTarget } from '../../../onboarding/browser/spotlight/onboardingTarget.js';
import { NewSessionWorkspacePreselectionSource } from '../newSessionComposerService.js';
import { IWorkspaceSelectionSnapshot, WorkspaceSelectionOrigin, WorkspaceSessionFallbackState } from '../../../../services/sessions/common/workspaceSelection.js';
import { type IResolvedFolderWorkspace, SessionWorkspaceFallback } from './sessionWorkspaceFallback.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { ADDITIONAL_FOLDER_CONTEXT_ID_PREFIX, ADDITIONAL_REPOSITORY_CONTEXT_ID_PREFIX, getAdditionalFolderContextId, getAdditionalRepositoryContextId } from '../../common/newChatContextIds.js';
import { getSessionsTelemetryProviderId, logSessionWorkspaceAction, SessionWorkspaceActionSource } from '../../common/sessionsTelemetry.js';
import { registerPickerKeybindingPresentation } from './newChatPickerKeybinding.js';
import { getNoWorkspaceChoicePresentation } from './noWorkspaceChoice.js';
import { createSessionPickerToolbar } from './sessionPickerToolbar.js';
import { getEnvironmentWorkspaceProvider, ISessionCreationEnvironment, resolveEnvironmentWorkspace } from './sessionEnvironmentPicker.js';

export type { IResolvedFolderWorkspace } from './sessionWorkspaceFallback.js';

type DevContainerSampleSelectedEvent = {
	sampleId: DevContainerSample['id'];
};

type DevContainerSampleSelectedClassification = {
	owner: 'chrmarti';
	comment: 'Records accepted user selections of Dev Container samples in the Agents workspace picker, not container provisioning or session creation.';
	sampleId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The selected built-in sample catalog identifier: go, dotnet, node, php, python, or rust. Does not contain a workspace path or repository URL.' };
};

const FILTER_THRESHOLD = 10;

/**
 * The icon of a worktree in a composer's folder picker: New Worktree, each worktree of the window's folder, and the
 * picker's chip at one.
 */
const WORKSPACE_PICKER_WORKTREE_ICON = Codicon.worktree;

/** How workspace picker rows are laid out: the folder name, then its location as a description that truncates first. */
export const WORKSPACE_PICKER_LIST_OPTIONS = {
	className: 'sessions-new-chat-picker-list',
	useFullHeight: true,
	reserveSubmenuSpace: false,
	inlineDescription: true,
	showGroupTitleOnFirstItem: true,
	hideDefaultKeybindingTooltip: true,
} as const satisfies IActionListOptions;

/**
 * How the rows of a picker restricted to a window's folders are laid out: as the Agents window's isolation picker lays out
 * its choices, by the action list's own icons, which its details align with.
 */
export const RESTRICTED_WORKSPACE_PICKER_LIST_OPTIONS = {
	...WORKSPACE_PICKER_LIST_OPTIONS,
	className: `${WORKSPACE_PICKER_LIST_OPTIONS.className} sessions-restricted-workspace-picker-list`,
} as const satisfies IActionListOptions;

/**
 * Grace period for a restored remote workspace's provider to reach Connected
 * before we fall back to no selection. SSH tunnels typically connect within
 * a couple seconds; if it hasn't connected by then, we'd rather show no
 * selection than leave the user staring at an unreachable workspace.
 */
const RESTORE_CONNECT_GRACE_MS = 5000;
export const MAX_NEW_PICKER_RECENT_WORKSPACES = 10;
/**
 * A touch tap fires a Gesture Tap and, shortly after, a browser "ghost" click at the same position.
 * The picker may render under that position before the click arrives, so the click can be retargeted
 * to a picker item rather than the trigger.
 */
const GHOST_CLICK_GUARD_MS = 500;
const GHOST_CLICK_GUARD_DISTANCE = 30;

/**
 * Item type used in the action list.
 */
export interface IWorkspacePickerItem {
	readonly id?: string;
	readonly folderUri?: URI;
	readonly ariaLabel?: string;
	/** The resolved workspace (used for unavailable-provider checks). */
	readonly providerId?: string;
	readonly browseActionIndex?: number;
	readonly browseAction?: ISessionWorkspaceBrowseAction;
	readonly attachAsContext?: boolean;
	readonly checked?: boolean;
	/** Whether selecting this folder should use its Dev Container. */
	preferDevContainer?: boolean;
	/** Command to execute when this item is selected. */
	readonly commandId?: string;
	/** Inline action to run when this item is selected. */
	readonly run?: () => void;
	/** The workspace this item selects, of the workspaces the picker lists, whose default folder is {@link folderUri}. */
	readonly sessionWorkspaceUri?: URI;
	/** Whether this item asks for a `.code-workspace` file, adds it to the workspaces the picker lists and selects it. */
	readonly opensWorkspaceFile?: boolean;
	/** Whether this item opens the Workspace editor on a new workspace, and selects the workspace once created. */
	readonly createsWorkspace?: boolean;
}

/** A bounded category of a picked {@link IWorkspacePickerItem}, safe to send in telemetry. */
type WorkspacePickerSelectionKind = 'noWorkspace' | 'newWorktree' | 'workspace' | 'missingWorkspace' | 'openWorkspaceFile' | 'newWorkspace' | 'browse' | 'browseAsContext' | 'devContainer' | 'folder' | 'repository' | 'remote' | 'command' | 'action' | 'other';

/**
 * The {@link WorkspacePickerSelectionKind} of `item`, whose folder, if any, resolves to a workspace of `group`, and whose
 * browse action, if any, attaches what it picks as context when `browseActionAttachesContext`.
 */
function getWorkspacePickerSelectionKind(item: IWorkspacePickerItem, group: string | undefined, browseActionAttachesContext: boolean): WorkspacePickerSelectionKind {
	if (item.id === 'workspacePicker.chat') {
		return 'noWorkspace';
	}
	if (item.id === 'workspacePicker.newWorktree') {
		return 'newWorktree';
	}
	if (item.sessionWorkspaceUri) {
		return 'workspace';
	}
	// A missing workspace has no folder: it opens Edit Workspace
	if (item.id?.startsWith('workspacePicker.sessionWorkspace.')) {
		return 'missingWorkspace';
	}
	if (item.opensWorkspaceFile) {
		return 'openWorkspaceFile';
	}
	if (item.createsWorkspace) {
		return 'newWorkspace';
	}
	if (item.browseActionIndex !== undefined || item.browseAction) {
		return item.attachAsContext || browseActionAttachesContext ? 'browseAsContext' : 'browse';
	}
	if (item.preferDevContainer) {
		return 'devContainer';
	}
	if (item.folderUri) {
		return group === SESSION_WORKSPACE_GROUP_LOCAL ? 'folder'
			: group === SESSION_WORKSPACE_GROUP_GITHUB ? 'repository'
				: 'remote';
	}
	if (item.commandId) {
		return 'command';
	}
	if (item.run) {
		return 'action';
	}
	return 'other';
}

export interface IWorkspacePickerOptions {
	readonly searchWorkspaceTargetDirectly?: boolean;
	readonly environment?: IObservable<ISessionCreationEnvironment | undefined>;
	readonly environmentPickerEnabled?: IObservable<boolean>;
	readonly onUserSelection?: () => void;
	readonly whenSelectionAccepted?: () => Promise<boolean>;
	readonly canSelectWorkspace?: (folderUri: URI, providerId: string | undefined) => Promise<boolean>;
	readonly canRestoreWorkspace?: () => boolean;
	readonly restoreFromSessions?: boolean;
	readonly sessionWorkspaceProviderFilter?: (providerId: string) => boolean;
	readonly getWorkspaceGroupAction?: (group: string | undefined) => IWorkspacePickerGroupAction | undefined;
	readonly getNoWorkspaceOption?: () => IWorkspacePickerNoWorkspaceOption | undefined;
	/**
	 * Whether the picker keeps whether No Workspace is selected itself, as a composer outside the main window does, rather
	 * than reading it from the recent workspaces it shares with the main window's composer.
	 */
	readonly ownNoWorkspaceSelection?: boolean;
	/**
	 * The only folders the picker offers and selects, such as the folders of an editor window and their linked checkouts:
	 * no recent workspace and no browse action. It offers No Workspace and {@link newWorktree} before and after them. With
	 * a single folder and nothing else to offer, the picker shows it read-only. Unset or empty, it offers any workspace.
	 */
	readonly allowedFolders?: IObservable<readonly URI[]>;
	/** The `.code-workspace` file whose default folder is the first of the {@link allowedFolders}: selecting that folder selects it as the workspace. */
	readonly allowedWorkspace?: IObservable<URI | undefined>;
	/**
	 * Whether the session of the selected folder can work in more folders, which the user then adds to it. `undefined` while
	 * that is not known, such as before its draft is created after a restart.
	 */
	readonly supportsSessionFolders?: IObservable<boolean | undefined>;
	/** How the picker shows an allowed folder, such as a linked checkout of a window's folder: by its name and branch. */
	readonly getAllowedFolderPresentation?: (folderUri: URI) => IAllowedFolderPresentation | undefined;
	/** Offers New Worktree after the {@link allowedFolders}: a session that works in a new worktree of the selected folder. */
	readonly newWorktree?: IWorkspacePickerNewWorktreeOption;
}

/**
 * How a picker restricted to its allowed folders shows one of them ({@link IWorkspacePickerOptions.getAllowedFolderPresentation}),
 * such as a linked checkout of a window's folder. A presentation with a label also gives the folder's description.
 */
export interface IAllowedFolderPresentation extends Partial<Omit<IFolderLocation, 'uri'>> {
	/**
	 * The section the folder shows in: Folder for a folder of the window, such as its primary checkout, and Worktrees for a
	 * linked checkout of it. Once any allowed folder has one, the picker offers New Worktree first and then the two sections;
	 * otherwise it shows the folders in their order, without sections.
	 */
	readonly kind?: FolderLocationKind;
	/** Whether the window's folder is at this folder now: it shows first in its section, described as current. */
	readonly current?: boolean;
}

/** The New Worktree choice of a picker restricted to its allowed folders ({@link IWorkspacePickerOptions.newWorktree}). */
export interface IWorkspacePickerNewWorktreeOption {
	/** Whether the session of the selected folder can work in a new worktree. */
	isAvailable(): boolean;
	isSelected(): boolean;
	setSelected(selected: boolean): void;
}

export interface IWorkspacePickerGroupAction {
	readonly label: string;
	readonly description?: string;
	readonly icon: ThemeIcon;
	readonly commandId: string;
	readonly hideWorkspaceItems?: boolean;
}

export interface IWorkspacePickerNoWorkspaceOption {
	readonly description: string;
	readonly isSelected: boolean;
	readonly selectedLabel?: string;
	readonly select: () => void;
	readonly submenuActions?: readonly IAction[];
}

export interface IWorkspacePickerTrigger {
	readonly label?: string;
	readonly ariaLabel: string;
	readonly tooltip?: string | (() => string);
	readonly focusCommand?: { readonly id: string; readonly when: ContextKeyExpression; readonly enabled: IObservable<boolean> };
	readonly icon?: ThemeIcon;
	readonly contextViewLayer?: number;
	readonly hideNoWorkspaceOption?: boolean;
	readonly hideIconWhenAttached?: boolean;
	readonly reflectsWorkspace?: boolean;
	readonly clearable?: IObservable<boolean>;
	readonly group?: string;
	readonly attachesContext?: boolean;
	readonly hideWhenWorkspaceSelected?: boolean;
	readonly hideWhenNoWorkspaceSelected?: boolean;
	readonly hideWhenNoGitHubRepository?: boolean;
}

export interface IResolvedBrowseSelection {
	readonly workspace: ISessionWorkspace;
	readonly providerId: string;
}

interface IBrowsedWorkspaceSelection extends IResolvedBrowseSelection {
	readonly action: ISessionWorkspaceBrowseAction;
}

interface IAttachedRepositorySelection extends IResolvedBrowseSelection {
	readonly attachmentId: string;
}

interface IRestoredWorkspaceSelection {
	readonly resolved: IResolvedFolderWorkspace;
	readonly source: NewSessionWorkspacePreselectionSource;
	readonly origin: WorkspaceSelectionOrigin;
	/** The workspace the checked folder was picked for. */
	readonly sessionWorkspaceUri?: URI;
	/** The folders the user added to the session of the checked folder. */
	readonly addedSessionFolders?: readonly URI[];
}

interface IWorkspacePickerTriggerElements {
	readonly slot: HTMLElement;
	icon?: HTMLElement;
	label?: HTMLElement;
	badge?: CountBadge;
	chevron?: HTMLElement;
	clearButton?: Button;
}

type IWorkspacePickerAction = IAction & { ariaLabel?: string; icon?: ThemeIcon; hoverContent?: string; onRemove?: () => void };

function getWorkspacePickerItemAriaLabel(item: IActionListItem<IWorkspacePickerItem>): string {
	return item.item?.ariaLabel ?? item.label ?? '';
}

function getRemoteHostStatusDescription(provider: IAgentHostSessionsProvider, status: RemoteAgentHostConnectionStatus): string {
	if (provider.hostDescription) {
		const availability = provider.hostDescription.get();
		if (status.kind === 'disconnected') {
			return availability;
		}
		const connection = status.kind === 'connected' ? localize('workspacePicker.statusConnected', "Connected") : getStatusLabel(status);
		return localize('workspacePicker.hostDescription', "{0} · {1}", availability, connection);
	}
	const statusLabel = getStatusLabel(status);
	const activeSessionCount = provider.getSessions()
		.filter(session => !session.isArchived.get() && isActiveSessionStatus(session.status.get()))
		.length;
	if (activeSessionCount === 0) {
		return statusLabel;
	}

	return activeSessionCount === 1
		? localize('workspacePicker.statusWithActiveSession', "{0} · {1} active session", statusLabel, activeSessionCount)
		: localize('workspacePicker.statusWithActiveSessions', "{0} · {1} active sessions", statusLabel, activeSessionCount);
}

/** The last selection revision of any picker. Each picker's next revision is the next one, so that no two pickers have the same. */
let lastSelectionRevision = 0;

/**
 * A unified workspace picker that shows workspaces from all registered session
 * providers in a single dropdown.
 *
 * Browse actions from providers are appended at the bottom of the list.
 */
export class WorkspacePicker extends Disposable {

	protected readonly _onDidSelectWorkspace = this._register(new Emitter<URI | undefined>());
	readonly onDidSelectWorkspace: Event<URI | undefined> = this._onDidSelectWorkspace.event;
	private readonly _onDidSelectWorkspaceMode = this._register(new Emitter<{ readonly folderUri: URI; readonly preferDevContainer: boolean }>());
	readonly onDidSelectWorkspaceMode = this._onDidSelectWorkspaceMode.event;
	private readonly _onDidChangeSelectedWorkspaceFolders = this._register(new Emitter<URI>());
	/**
	 * The folders of the selected workspace changed, as its file was edited, or its file moved, as it was renamed, which the
	 * selection follows: a workspace that starts with another folder now is selected in it, where it can be. Fires the
	 * workspace's URI, as it is now.
	 */
	readonly onDidChangeSelectedWorkspaceFolders: Event<URI> = this._onDidChangeSelectedWorkspaceFolders.event;
	protected readonly _onDidChangeSelection = this._register(new Emitter<void>());
	readonly onDidChangeSelection: Event<void> = this._onDidChangeSelection.event;
	private readonly _onDidChangeChatPetPlatform = this._register(new Emitter<void>());
	readonly onDidChangeChatPetPlatform = Event.any(this.onDidChangeSelection, this._onDidChangeChatPetPlatform.event);
	private readonly _onDidSelectContext = this._register(new Emitter<ISessionWorkspace>());
	readonly onDidSelectContext: Event<ISessionWorkspace> = this._onDidSelectContext.event;
	private readonly _onDidSelectFolderContext = this._register(new Emitter<URI>());
	readonly onDidSelectFolderContext: Event<URI> = this._onDidSelectFolderContext.event;
	private readonly _onDidSelectRepositoryContext = this._register(new Emitter<IResolvedBrowseSelection>());
	readonly onDidSelectRepositoryContext: Event<IResolvedBrowseSelection> = this._onDidSelectRepositoryContext.event;
	private readonly _onDidRemoveAttachedContext = this._register(new Emitter<string>());
	readonly onDidRemoveAttachedContext: Event<string> = this._onDidRemoveAttachedContext.event;

	private _selectedFolderUri: URI | undefined;
	/** The workspace picked from the workspaces the picker lists, while its default folder stays selected. */
	private _selectedSessionWorkspaceUri: URI | undefined;
	/** Watches the workspace file of the selected workspace, so that its edits are followed however far back in the history it is. */
	private readonly _selectedWorkspaceFileWatch = this._register(new MutableDisposable());
	private _watchedSelectedWorkspaceUri: URI | undefined;
	/**
	 * The folders the restored workspace resolved to when its selection was last announced, until another selection. The
	 * workspace may resolve later or differently: VS Code's recent workspace files load after startup, and the files of
	 * the Agents' own workspaces are read again after their stored folders.
	 */
	private _restoredSessionWorkspaceFolders: string | undefined;
	/**
	 * The workspace restored with the selected folder while it is not known, such as one of VS Code's recent workspace
	 * files before they load, one no longer listed, or one whose file is missing. It is selected while it is known: a
	 * workspace that is not known is never selected, as a session cannot be created in it. Another selection forgets it.
	 */
	private _pendingRestoredSessionWorkspaceUri: URI | undefined;
	/** The folders the user added to the session of the selection, besides its folder and its workspace's folders. */
	private _addedSessionFolders: readonly URI[] = [];
	/** Whether the selection is remembered as the checked recent workspace, which then keeps {@link _addedSessionFolders} for a restart. */
	private _selectionPersisted = false;
	/** Whether No Workspace is selected, with {@link IWorkspacePickerOptions.ownNoWorkspaceSelection} or {@link _noWorkspaceUnpersisted}. */
	private _noWorkspaceSelected = false;
	/** Whether No Workspace is selected without remembering it in the recent workspaces, such as an environment's only choice. */
	private _noWorkspaceUnpersisted = false;
	/** Whether No Workspace was picked as an automatic fallback (e.g. instead of pre-selecting an untrusted workspace). */
	private _noWorkspaceAutomaticFallback = false;
	private _selectedResolved: IResolvedFolderWorkspace | undefined;
	private _selectedDevContainerFolderUri: URI | undefined;
	private _preselectionSource = NewSessionWorkspacePreselectionSource.None;
	private _selectionOrigin = WorkspaceSelectionOrigin.None;
	private _selectionGeneration = 0;
	private _sessionRestoreGeneration = 0;
	private readonly _sessionRestoreState = observableValue<{ readonly generation: number; readonly selectionGeneration: number; readonly state: WorkspaceSessionFallbackState } | undefined>(this, undefined);
	private readonly _sessionWorkspaceFallback: SessionWorkspaceFallback | undefined;
	private readonly _localWorkspaceChecks = this._register(new Limiter<void>(4));

	/**
	 * Set to `true` once the user has explicitly picked or cleared a workspace.
	 * Until then, late-arriving provider registrations are allowed to upgrade
	 * the current (auto-restored) selection to the user's stored "checked"
	 * entry. After the user has acted, providers coming and going never move
	 * the selection out from under them.
	 */
	private _userHasPicked = false;

	/**
	 * Watches the connection status of a restored remote workspace. Cleared when
	 * the user explicitly picks, when the connection succeeds, or when it fails
	 * and we fall back.
	 */
	private readonly _connectionStatusWatch = this._register(new MutableDisposable());
	private readonly _gitHubInfoWatch = this._register(new MutableDisposable());
	private readonly _providerSessionTypesWatch = this._register(new MutableDisposable());
	private readonly _localBrowseAction: ISessionWorkspaceBrowseAction = {
		label: localize('workspacePicker.browseSelectLocal', "Select..."),
		group: SESSION_WORKSPACE_GROUP_LOCAL,
		icon: Codicon.folderOpened,
		providerId: '',
		run: async () => (await this._browseForLocalFolder())?.workspace,
	};
	/**
	 * "Primary" trigger. This is the most recently created entry. Preserved for subclass
	 * read access (e.g. {@link WebWorkspacePicker} anchors its mobile sheet here) and for
	 * {@link showPicker} calls that do not supply an anchor.
	 */
	protected _triggerElement: HTMLElement | undefined;
	/** All live trigger elements. Label updates fan out to every entry. */
	private readonly _triggerElements = new Set<HTMLElement>();
	private readonly _triggerOptions = new Map<HTMLElement, IWorkspacePickerTrigger>();
	private readonly _triggerContents = new Map<HTMLElement, IWorkspacePickerTriggerElements>();
	private readonly _contextSelections = new Map<string, ISessionWorkspace[]>();
	private readonly _workspaceItemIds = new Map<string, number>();
	private readonly _remoteItemIds = new Map<string, number>();
	private readonly _renderDisposables = this._register(new DisposableStore());
	private readonly _additionalRepositorySelections = new Map<string, IAttachedRepositorySelection>();
	private readonly _additionalFolderSelections = new Map<string, IResolvedFolderWorkspace>();
	private readonly _devContainerAvailability = new Map<string, boolean | 'error' | Promise<boolean | 'error'>>();
	private readonly _onDidChangeDevContainerAvailability = this._register(new Emitter<void>());
	readonly onDidChangeDevContainerAvailability = this._onDidChangeDevContainerAvailability.event;
	private readonly _devContainerAvailabilityLimiter = this._register(new Limiter<boolean>(4));
	private readonly _devContainerAvailabilityRefresh = this._register(new RunOnceScheduler(() => {
		const activeTrigger = this._activeTriggerElement;
		if (!activeTrigger || !this.actionWidgetService.isVisible) {
			return;
		}
		this.actionWidgetService.updateItems(this._buildItems(), undefined, { preserveHover: true, preserveScrollPosition: true });
	}, 50));
	private _attachedContext: readonly IChatRequestVariableEntry[] = [];
	private readonly _pickerGroupContext: IContextKey<string>;
	private _activeTriggerElement: HTMLElement | undefined;
	protected _directPickerGroup: string | undefined;
	protected _directPickerAttachesContext: boolean | undefined;

	/**
	 * Currently active workspace tab (a group label contributed by a
	 * provider, e.g. `"This Computer"` / `"Cloud"` / `"Remote"`).
	 */
	private _activeTab: string | undefined;
	private readonly _workspacesEnabled: IObservable<boolean>;


	get selectedFolderUri(): URI | undefined {
		return this._selectedFolderUri;
	}

	/**
	 * Returns the currently selected folder resolved to a workspace via the
	 * first provider that can resolve it. Used internally for rendering
	 * (label, icon, group). The provider association is not part of the
	 * picker's public contract — callers should use {@link selectedFolderUri}
	 * and let the management service rediscover the provider.
	 */
	get selectedResolved(): IResolvedFolderWorkspace | undefined {
		return this._selectedResolved;
	}

	/** The workspace picked from the workspaces the picker lists, while its default folder is the selected folder. */
	get selectedSessionWorkspace(): IRecentSessionWorkspace | undefined {
		const uri = this._selectedSessionWorkspaceUri;
		const workspace = uri && this._workspacesEnabled.get() ? this.sessionWorkspacesService.getWorkspace(uri) : undefined;
		return workspace && this._selectedFolderUri && workspace.folders.length > 0 && this.uriIdentityService.extUri.isEqual(workspace.folders[0], this._selectedFolderUri)
			? workspace
			: undefined;
	}

	/** The current default folder of a workspace the picker lists, while it is listed. */
	getSessionWorkspaceFolder(uri: URI): URI | undefined {
		return this._workspacesEnabled.get() ? this.sessionWorkspacesService.getWorkspace(uri)?.folders[0] : undefined;
	}

	/** The workspace configuration to create the session in: that of the picked workspace's file, when it could be read. */
	get selectedWorkspaceConfig(): ISessionWorkspaceConfig | undefined {
		const workspace = this.selectedSessionWorkspace;
		return workspace && !workspace.missing
			? { uri: workspace.uri, name: workspace.name, folders: workspace.folders }
			: undefined;
	}

	/**
	 * The folders the session of the selection works in, its folder first: its workspace's folders, or its folder, and
	 * the folders the user added. `undefined` for the selected folder alone, or its workspace's folders alone.
	 */
	get sessionFolderUris(): readonly URI[] | undefined {
		const folderUri = this._selectedFolderUri;
		if (!folderUri || !this._addedSessionFolders.length) {
			return undefined;
		}
		return [...(this.selectedSessionWorkspace?.folders ?? [folderUri]), ...this._addedSessionFolders];
	}

	/** The folders the user added to the session of the selection. */
	get addedSessionFolderUris(): readonly URI[] {
		return this._addedSessionFolders;
	}

	/**
	 * Whether the user can add folders to the session of the selected folder: as its agent can, on this computer. While that
	 * is not known, a selection that has folders the user added, such as one a restart restored, can take more.
	 */
	get canAddSessionFolders(): boolean {
		const folderUri = this._selectedFolderUri;
		const supportsSessionFolders = this.options.supportsSessionFolders;
		const supported = supportsSessionFolders?.get() ?? (!!supportsSessionFolders && this._addedSessionFolders.length > 0);
		return !!folderUri && supported
			&& this._getNoWorkspaceOption()?.isSelected !== true
			&& this._resolveFolder(folderUri)?.workspace.group === SESSION_WORKSPACE_GROUP_LOCAL;
	}

	/**
	 * Whether the selection is still to be restored: nothing is selected, which neither the user nor another chose, such as
	 * after a restart before the provider of the remembered workspace registers. Its added folders are not known yet.
	 */
	get isRestoringSelection(): boolean {
		return !this._selectedFolderUri && !this._userHasPicked && this._canRestoreWorkspace();
	}

	/**
	 * Lets the user pick folders and adds them to the session of the selected folder.
	 * @returns whether it added any: the user picked folders the session does not work in yet, for the same selection.
	 */
	async promptForSessionFolders(): Promise<boolean> {
		if (!this.canAddSessionFolders) {
			return false;
		}
		const generation = this._selectionGeneration;
		const picked = await this.fileDialogService.showOpenDialog({
			title: localize('workspacePicker.addSessionFolders.title', "Add Folders to Session"),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: true,
			openLabel: mnemonicButtonLabel(localize({ key: 'workspacePicker.addSessionFolders.open', comment: ['&& denotes a mnemonic'] }, "&&Add")),
			// The session works on this computer, also in a window connected to a remote
			availableFileSystems: [Schemas.file],
		});
		const folders = picked?.filter(folder => folder.scheme === Schemas.file);
		// Folders picked for a selection that changed while picking do not apply to it
		if (!folders?.length || generation !== this._selectionGeneration) {
			return false;
		}
		return this._addSessionFolders(folders, true);
	}

	/** Adds folders to the session of the selected folder, but none it already works in. */
	addSessionFolders(folders: readonly URI[]): void {
		this._addSessionFolders(folders, false);
	}

	/**
	 * @param byUser Whether the user picked the folders, which makes the selection the user's: its draft asks to trust them,
	 *        as for a folder the user selects, rather than falling back to No Workspace as a restored selection does.
	 * @returns whether it added any.
	 */
	private _addSessionFolders(folders: readonly URI[], byUser: boolean): boolean {
		const folderUri = this._selectedFolderUri;
		if (!folderUri) {
			return false;
		}
		const extUri = this.uriIdentityService.extUri;
		const sessionFolders = [...(this.sessionFolderUris ?? this.selectedSessionWorkspace?.folders ?? [folderUri])];
		const added = [...this._addedSessionFolders];
		for (const folder of folders) {
			if (!sessionFolders.some(existing => extUri.isEqual(existing, folder))) {
				sessionFolders.push(folder);
				added.push(folder);
			}
		}
		if (added.length === this._addedSessionFolders.length) {
			return false;
		}
		if (byUser) {
			this._userHasPicked = true;
			this._selectionOrigin = WorkspaceSelectionOrigin.User;
		}
		this._setAddedSessionFolders(added);
		return true;
	}

	private _isSameFolderList(folders: readonly URI[], others: readonly URI[]): boolean {
		const extUri = this.uriIdentityService.extUri;
		return folders.length === others.length && folders.every((folder, index) => extUri.isEqual(folder, others[index]));
	}

	/**
	 * Whether the selected workspace can no longer be the selection's, as an edit of its file left it without folders,
	 * starting with one this picker cannot select, or no longer listed, or its file can no longer be read. Its session is
	 * not created in its former folder alone.
	 */
	get isSelectedWorkspaceUnavailable(): boolean {
		const uri = this._selectedSessionWorkspaceUri;
		if (!uri || !this._workspacesEnabled.get()) {
			return false;
		}
		// A workspace that is no longer listed, such as a recently opened workspace file reduced to one folder, or whose
		// file can no longer be read, keeping its last known folders, is no workspace to create a session in
		const workspace = this.selectedSessionWorkspace;
		return !this.sessionWorkspacesService.getWorkspace(uri) || !workspace || !!workspace.missing;
	}

	/**
	 * Changes with each selection, of the user's or another's, but not as the selection follows its workspace's file:
	 * what was sent for one selection is not sent for another.
	 */
	get selectionId(): number {
		return this._selectionGeneration - this._workspaceFollowingSelections;
	}

	/** The selections that followed the selected workspace's file, which {@link selectionId} leaves out. */
	private _workspaceFollowingSelections = 0;

	/**
	 * Changes with every change of the selection, from any source: the user's picks, another's, restores, clears, its
	 * session's folders and its workspace's file. Unlike {@link selectionId}, it tells whether anything changed at all.
	 * No other picker has the same revision, so that it also tells this picker's selection from another's.
	 */
	get selectionRevision(): number {
		return this._selectionRevision;
	}

	private _selectionRevision = ++lastSelectionRevision;

	/** Removes a folder the user added to the session of the selected folder. */
	removeSessionFolder(folder: URI): void {
		const extUri = this.uriIdentityService.extUri;
		if (this.isRestoringSelection) {
			// Its pill can show before the selection it belongs to is restored, as after a restart: removed from that selection once restored
			this._removedWhileRestoring.push(folder);
			return;
		}
		this._setAddedSessionFolders(this._addedSessionFolders.filter(added => !extUri.isEqual(added, folder)));
	}

	/** The folders the user removed while the selection was still to be restored, which its restore leaves out. */
	private _removedWhileRestoring: URI[] = [];

	/** Removes the folders the user added, for the next session of the selection. */
	resetSessionFolders(): void {
		this._setAddedSessionFolders([]);
	}

	private _setAddedSessionFolders(folders: readonly URI[]): void {
		if (this._isSameFolderList(folders, this._addedSessionFolders)) {
			return;
		}
		const previous = this._addedSessionFolders;
		this._addedSessionFolders = folders;
		this._persistAddedSessionFolders(previous);
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
		// The session of the selection works in other folders now
		this._onDidSelectWorkspace.fire(this._selectedFolderUri);
	}

	/**
	 * Records the added folders with the checked recent workspace while it is the selection, so that a restart restores them.
	 * A disposed picker, such as one whose composer a send replaced, records them only while the checked recent workspace
	 * still has the folders it had: another composer of the same folder can have recorded its own since.
	 */
	private _persistAddedSessionFolders(previous: readonly URI[]): void {
		const checked = this._selectionPersisted ? this._restoreCheckedWorkspace() : undefined;
		const folderUri = checked?.workspace.folders[0]?.root;
		if (checked && folderUri && this.uriIdentityService.extUri.isEqual(folderUri, this._selectedFolderUri)
			&& (!this._store.isDisposed || this._isSameFolderList(checked.addedSessionFolders ?? [], previous))) {
			// Adding folders to its session is not a new pick of the folder
			this.recentWorkspacesService.addRecentWorkspace(folderUri, checked.providerId, true, checked.sessionWorkspaceUri, this._addedSessionFolders, { keepRecency: true });
		}
	}

	/** Removes the restored added folders that are gone. Only a not-found error means a folder is gone; one that can't be read for now stays. */
	private async _removeMissingAddedSessionFolders(): Promise<void> {
		const folders = this._addedSessionFolders;
		const missing = await Promise.all(folders.map(async folder => {
			const error = folder.scheme === Schemas.file && this.fileService.hasProvider(folder) ? await this._statLocalFolder(folder) : undefined;
			return !!error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND;
		}));
		// The checks apply only to the list they checked, which every change of the added folders replaces, also with the same
		// folders for another selection
		if (missing.includes(true) && !this._store.isDisposed && folders === this._addedSessionFolders) {
			this._setAddedSessionFolders(folders.filter((_, index) => !missing[index]));
		}
	}

	get additionalFolderUris(): readonly URI[] {
		return Array.from(this._additionalFolderSelections.values(), selection => selection.workspace.folders[0].root);
	}

	get attachedContextWorkspaces(): readonly ISessionWorkspace[] {
		return Array.from(this._additionalRepositorySelections.values(), selection => selection.workspace);
	}

	clearAttachedContext(): void {
		if (this._additionalFolderSelections.size === 0 && this._additionalRepositorySelections.size === 0) {
			return;
		}
		this._additionalFolderSelections.clear();
		this._additionalRepositorySelections.clear();
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
	}

	syncAttachedContext(attachments: readonly IChatRequestVariableEntry[]): void {
		this._attachedContext = attachments;
		if (!this._syncAttachedContext()) {
			this._updateTriggerLabel();
		}
	}

	private _syncAttachedContext(): boolean {
		const attachmentIds = new Set(this._attachedContext.map(attachment => attachment.id));
		let changed = false;
		for (const [key, contexts] of this._contextSelections) {
			const retained = contexts.filter(context => attachmentIds.has(`github-context:${context.uri.toString()}`));
			if (retained.length === contexts.length) {
				continue;
			}
			changed = true;
			if (retained.length > 0) {
				this._contextSelections.set(key, retained);
			} else {
				this._contextSelections.delete(key);
			}
		}
		for (const [key, selection] of this._additionalFolderSelections) {
			if (!attachmentIds.has(getAdditionalFolderContextId(selection.workspace.folders[0].root))) {
				this._additionalFolderSelections.delete(key);
				changed = true;
			}
		}
		for (const [key, selection] of this._additionalRepositorySelections) {
			if (!attachmentIds.has(selection.attachmentId)) {
				this._additionalRepositorySelections.delete(key);
				changed = true;
			}
		}
		for (const attachment of this._attachedContext) {
			if (attachment.id.startsWith(ADDITIONAL_FOLDER_CONTEXT_ID_PREFIX) && URI.isUri(attachment.value)) {
				const resolved = this._resolveFolder(attachment.value);
				if (resolved?.workspace.group === SESSION_WORKSPACE_GROUP_LOCAL) {
					const key = this.uriIdentityService.extUri.getComparisonKey(attachment.value);
					if (!this._additionalFolderSelections.has(key)) {
						this._additionalFolderSelections.set(key, resolved);
						changed = true;
					}
				}
			} else if (attachment.id.startsWith(ADDITIONAL_REPOSITORY_CONTEXT_ID_PREFIX) && URI.isUri(attachment.value)) {
				const resolved = this._resolveFolder(attachment.value);
				const repositoryId = resolved && this._getRepositoryIdForResolvedWorkspace(resolved);
				if (resolved?.workspace.group === SESSION_WORKSPACE_GROUP_GITHUB && repositoryId && !this._additionalRepositorySelections.has(repositoryId)) {
					this._additionalRepositorySelections.set(repositoryId, { ...resolved, attachmentId: attachment.id });
					changed = true;
				}
			}
		}
		if (changed) {
			this._updateTriggerLabel();
			this._onDidChangeSelection.fire();
		}
		return changed;
	}

	get preselectionSource(): NewSessionWorkspacePreselectionSource {
		return this._preselectionSource;
	}

	get selectionSnapshot(): IWorkspaceSelectionSnapshot {
		const restoreState = this._sessionRestoreState.get();
		return {
			folderUri: this._selectedFolderUri,
			origin: this._selectionOrigin,
			state: this.isNoWorkspaceSelected() ? 'noWorkspace' : !this._selectedFolderUri ? 'none' : this._selectedResolved ? 'selected' : 'unresolved',
			historyState: this.recentWorkspacesService.historyLoadState.get(),
			sessionFallbackState: !this._sessionWorkspaceFallback ? 'disabled'
				: restoreState?.generation === this._sessionRestoreGeneration && restoreState.selectionGeneration === this._selectionGeneration && !this._userHasPicked && this._canRestoreWorkspace()
					? restoreState.state : 'idle',
			registeredProviderCount: this.sessionsProvidersService.getProviders().length,
		};
	}

	matchesSelectedWorkspace(workspace: ISessionWorkspace, reader?: IReader): boolean {
		const folderUri = workspace.folders[0]?.root;
		if (folderUri && this._selectedFolderUri && this.uriIdentityService.extUri.isEqual(folderUri, this._selectedFolderUri)) {
			return true;
		}

		const selectedRepositoryId = this._getCurrentRepositoryId(reader);
		return selectedRepositoryId !== undefined && selectedRepositoryId === this._getRepositoryId(workspace, reader);
	}

	/**
	 * Whether {@link workspace}, such as a draft's, is the workspace of {@link folderUri}: that folder, or the GitHub
	 * repository of that folder, such as the one a cloud agent works on for a local clone. Another local folder is
	 * another workspace, even a clone of the same repository.
	 */
	isWorkspaceOfFolder(workspace: ISessionWorkspace, folderUri: URI, reader?: IReader): boolean {
		const root = workspace.folders[0]?.root;
		if (root && this.uriIdentityService.extUri.isEqual(root, folderUri)) {
			return true;
		}
		if (workspace.group !== SESSION_WORKSPACE_GROUP_GITHUB) {
			return false;
		}
		const resolved = this._isSelectedFolder(folderUri) && this._selectedResolved ? this._selectedResolved : this._resolveFolder(folderUri);
		const repositoryId = resolved && this._getRepositoryIdForResolvedWorkspace(resolved, reader);
		return repositoryId !== undefined && repositoryId === this._getRepositoryId(workspace, reader);
	}

	constructor(
		protected readonly options: IWorkspacePickerOptions,
		@IActionWidgetService protected readonly actionWidgetService: IActionWidgetService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ISessionsProvidersService protected readonly sessionsProvidersService: ISessionsProvidersService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspacesService: ISessionsRecentWorkspacesService,
		@IRemoteAgentHostService private readonly remoteAgentHostService: IRemoteAgentHostService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@INotificationService private readonly notificationService: INotificationService,
		@IHoverService _hoverService: IHoverService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IFileService private readonly fileService: IFileService,
		@IDialogService private readonly dialogService: IDialogService,
		@IAgentHostFilterService private readonly agentHostFilterService: IAgentHostFilterService,
		@IProgressService private readonly progressService: IProgressService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@ILabelService private readonly labelService: ILabelService,
		@IProductService productService: IProductService,
	) {
		super();
		// First, so that the revision has moved for every other listener of a change
		this._register(Event.any<unknown>(this._onDidChangeSelection.event, this._onDidSelectWorkspace.event)(() => this._selectionRevision = ++lastSelectionRevision));
		// Read from the configuration, not the workspaces service, so that the service is only created while workspaces are on
		this._workspacesEnabled = observableSessionWorkspacesEnabled(this.configurationService, productService);
		let initialized = false;
		// The folders of each workspace as last read, to tell when the selected workspace's folders change
		let workspaceFolders = new ResourceMap<readonly URI[]>(uri => this.uriIdentityService.extUri.getComparisonKey(uri));
		this._register(autorun(reader => {
			const workspaces = this._workspacesEnabled.read(reader) ? this.sessionWorkspacesService.workspaces.read(reader) : [];
			const historyLoadState = this.recentWorkspacesService.historyLoadState.read(reader);
			const previousFolders = this._selectedSessionWorkspaceUri && workspaceFolders.get(this._selectedSessionWorkspaceUri);
			workspaceFolders = new ResourceMap<readonly URI[]>(workspaces.map((workspace): [URI, readonly URI[]] => [workspace.uri, workspace.folders]), uri => this.uriIdentityService.extUri.getComparisonKey(uri));
			const renamed = this._followRenamedSessionWorkspace();
			// The selected workspace's folders as last read are kept while it is not listed, such as while its file is read
			// again, so that a change is noticed once it is listed again
			if (this._selectedSessionWorkspaceUri && previousFolders && !workspaceFolders.has(this._selectedSessionWorkspaceUri)) {
				workspaceFolders.set(this._selectedSessionWorkspaceUri, previousFolders);
			}
			if (initialized) {
				this._reconcileSelectedWorkspace(workspaceFolders, previousFolders, renamed, historyLoadState !== 'loading');
			}
			initialized = true;
		}));

		this._pickerGroupContext = SessionWorkspacePickerGroupContext.bindTo(this.contextKeyService);
		this._register(this._devContainerAvailabilityLimiter.onDrained(() => this._devContainerAvailabilityRefresh.schedule()));
		this._register(autorun(reader => {
			this.options.environment?.read(reader);
			this.options.environmentPickerEnabled?.read(reader);
			this._updateTriggerLabel();
			this._selectionGeneration++;
			this._devContainerAvailabilityRefresh.schedule();
		}));
		this._sessionWorkspaceFallback = this.options.restoreFromSessions === false
			? undefined
			: this._register(this.instantiationService.createInstance(SessionWorkspaceFallback, {
				canUseProvider: providerId => this._canRestoreProviderWorkspace(providerId),
				isProviderUnavailable: providerId => this._isProviderUnavailable(providerId),
				resolveWorkspace: (folderUri, preferredProviderId) => this._resolveFolder(folderUri, preferredProviderId),
			}));
		this._watchProviderSessionTypes();
		const allowedFolders = this.options.allowedFolders;
		if (allowedFolders) {
			// Whether the picker is read-only follows its allowed folders, such as as a folder joins the window; a selected
			// folder that leaves them, such as one removed from the window, gives way to the first of them
			this._register(autorun(reader => {
				allowedFolders.read(reader);
				const allowedWorkspace = this.options.allowedWorkspace?.read(reader);
				const allowed = this._getAllowedFolders();
				if (allowed && this._selectedFolderUri && !this._isAllowedFolder(this._selectedFolderUri)) {
					this.setSelectedWorkspace(allowed[0], { persist: false });
				} else if (allowedWorkspace && this._selectedFolderUri && this._isAllowedWorkspaceFolder(this._selectedFolderUri) && !this.uriIdentityService.extUri.isEqual(this._selectedSessionWorkspaceUri, allowedWorkspace)) {
					// Keeps the folders the user added, besides those of the workspace
					this.setSelectedWorkspace(this._selectedFolderUri, { persist: false, providerId: this._selectedResolved?.providerId, sessionWorkspaceUri: allowedWorkspace, sessionFolders: this.sessionFolderUris });
				}
				this._reconcileSelectedAllowedFolder();
				this._updateTriggerLabel();
			}));
		}
		if (this._sessionWorkspaceFallback) {
			this._register(this._sessionWorkspaceFallback.onDidChange(() => this._restoreAutomaticSelection()));
		}

		// Restore selected workspace from storage
		const restored = this._restoreSelectedWorkspace();
		this._applySelection(restored?.resolved, restored?.source, restored?.origin, restored?.sessionWorkspaceUri, restored?.addedSessionFolders);
		if (this._selectedResolved) {
			this._watchForConnectionFailure(this._selectedResolved);
		} else {
			this._scheduleSessionWorkspaceRestore();
		}

		// React to provider registrations/removals: re-validate the current
		// selection, and if the user hasn't explicitly picked yet, re-restore
		// from storage so we upgrade from any fallback to the user's actual
		// stored selection once its provider arrives.
		this._register(this.sessionsProvidersService.onDidChangeProviders(() => {
			this._watchProviderSessionTypes();
			this._clearDevContainerAvailability();
			this._sessionWorkspaceFallback?.refreshProviders();
			if (this._selectedFolderUri) {
				// Re-resolve in case the previous resolving provider was removed.
				const reresolved = this._resolveFolder(this._selectedFolderUri);
				const canonical = reresolved ? undefined : this._canonicalAllowedFolder(this._selectedFolderUri);
				if (canonical && !this.uriIdentityService.extUri.isEqual(canonical, this._selectedFolderUri)) {
					// Restricted to its allowed folders: selected again by the allowed folder the window's folder is at
					this._selectedResolved = undefined;
					this._reconcileSelectedAllowedFolder();
				} else if (!reresolved) {
					this._selectedFolderUri = undefined;
					this._selectedResolved = undefined;
					this._selectedDevContainerFolderUri = undefined;
					this._preselectionSource = NewSessionWorkspacePreselectionSource.None;
					this._selectionOrigin = WorkspaceSelectionOrigin.None;
					this._connectionStatusWatch.clear();
					this._gitHubInfoWatch.clear();
					this._updateTriggerLabel();
					this._onDidChangeSelection.fire();
					this._onDidSelectWorkspace.fire(undefined);
				} else {
					this._selectedResolved = reresolved;
					this._watchSelectedGitHubInfo();
				}
			}
			this._restoreAutomaticSelection();
			this._syncAttachedContext();
			this._refreshPickerItems();
		}));

		// VS Code's recent-workspace history is loaded asynchronously.
		this._register(this.recentWorkspacesService.onDidChangeRecentWorkspaces(() => {
			this._restoreAutomaticSelection();
			this._refreshRecentWorkspaces();
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(DevContainerAgentHostEnabledSettingId) || e.affectsConfiguration(RemoteAgentHostsEnabledSettingId)
				|| e.affectsConfiguration(DevContainerSamplesEnabledSettingId) || e.affectsConfiguration(DevContainerWslcEnabledSettingId) || e.affectsConfiguration('chat.disableAIFeatures')) {
				this._clearDevContainerAvailability(true);
			}
		}));
		this._register(this.fileService.onDidFilesChange(e => {
			const changedResources = [...e.rawAdded, ...e.rawUpdated, ...e.rawDeleted];
			if (changedResources.some(resource => resource.path.endsWith('/.devcontainer')
				|| resource.path.endsWith('/.devcontainer.json')
				|| resource.path.endsWith('/.devcontainer/devcontainer.json'))) {
				this._clearDevContainerAvailability(true);
			}
		}));
	}

	protected _selectWorkspaceGroup(group: string): void {
		this._activeTab = group;
		this._pickerGroupContext.set(group);
	}

	/**
	 * Renders the project picker trigger button into the given container.
	 * Returns the container element.
	 *
	 * Calling it again replaces the trigger created by the previous
	 * {@link render} call.
	 */
	render(container: HTMLElement, hoverDelegate?: IHoverDelegate): HTMLElement {
		this._renderDisposables.clear();

		const slot = dom.append(container, dom.$('.sessions-chat-picker-slot.sessions-chat-workspace-picker'));
		this._renderDisposables.add({ dispose: () => slot.remove() });
		this._renderDisposables.add(this._addTrigger(slot, undefined, hoverDelegate));

		return slot;
	}

	/**
	 * Renders another trigger without replacing the primary picker controls.
	 */
	renderAdditionalTrigger(container: HTMLElement, options: IWorkspacePickerTrigger): IDisposable {
		const disposables = new DisposableStore();
		const slot = dom.append(container, dom.$('.sessions-chat-picker-slot.sessions-chat-workspace-picker'));
		disposables.add({ dispose: () => slot.remove() });
		disposables.add(this._addTrigger(slot, options));
		return disposables;
	}

	renderCategoryTriggers(container: HTMLElement, triggers: readonly IWorkspacePickerTrigger[], label?: string, hoverDelegate?: IHoverDelegate): HTMLElement {
		this._renderDisposables.clear();
		const row = dom.append(container, dom.$('.sessions-workspace-category-picker'));
		this._renderDisposables.add({ dispose: () => row.remove() });
		if (label) {
			const rowLabel = dom.append(row, dom.$('span.sessions-workspace-category-picker-label'));
			rowLabel.textContent = label;
		}
		for (const options of triggers) {
			const slot = dom.append(row, dom.$('.sessions-chat-picker-slot.sessions-workspace-category-picker-slot'));
			slot.classList.toggle('sessions-workspace-picker-trigger', options.reflectsWorkspace === true);
			this._renderDisposables.add(this._addTrigger(slot, options, hoverDelegate));
		}
		const platformObserver = this._renderDisposables.add(new dom.DisposableResizeObserver(
			'WorkspacePicker.chatPetPlatforms',
			() => this._onDidChangeChatPetPlatform.fire(),
			dom.getWindow(row),
		));
		for (const trigger of this._triggerElements) {
			this._renderDisposables.add(platformObserver.observe(trigger));
		}

		return row;
	}

	getChatPetPlatformElements(): readonly HTMLElement[] {
		return Array.from(this._triggerElements);
	}

	/**
	 * Shared trigger-creation core for {@link render}. Wires up the click /
	 * keyboard / touch handlers and the per-trigger lifecycle.
	 */
	private _addTrigger(slot: HTMLElement, options?: IWorkspacePickerTrigger, hoverDelegate?: IHoverDelegate): IDisposable {
		const triggerDisposables = new DisposableStore();

		const tooltip = options?.tooltip;
		const getTooltip = typeof tooltip === 'function' ? () => {
			const label = tooltip();
			return options?.focusCommand?.enabled.get() ? this.keybindingService.appendKeybinding(label, options.focusCommand.id) : label;
		} : undefined;
		const { trigger, action } = createSessionPickerToolbar(triggerDisposables, slot, this.instantiationService,
			options?.focusCommand?.id ?? 'sessions.workspacePicker', options?.ariaLabel ?? localize('workspacePicker.chooseWorkspace', "Choose Workspace"),
			() => this.showPicker(false, trigger, options?.group, options?.attachesContext), hoverDelegate, getTooltip);
		trigger.tabIndex = 0;
		trigger.role = 'button';
		trigger.setAttribute('aria-haspopup', 'listbox');
		trigger.setAttribute('aria-expanded', 'false');

		this._triggerElements.add(trigger);
		const contents: IWorkspacePickerTriggerElements = { slot };
		this._triggerContents.set(trigger, contents);
		if (options) {
			this._triggerOptions.set(trigger, options);
		}
		this._triggerElement = trigger;
		this._renderTriggerLabel(trigger);
		if (options?.clearable) {
			const clearButton = triggerDisposables.add(new Button(slot, {
				...defaultButtonStyles,
				hoverDelegate,
				buttonBackground: undefined,
				buttonHoverBackground: undefined,
				buttonForeground: undefined,
				buttonBorder: undefined,
			}));
			clearButton.element.classList.add('sessions-workspace-clear-button');
			clearButton.icon = Codicon.closeCompact;
			const clearLabel = localize('workspacePicker.clearWorkspace', "Chat without a workspace");
			clearButton.setAriaLabel(clearLabel);
			clearButton.setTitle(clearLabel);
			triggerDisposables.add(clearButton.onDidClick(() => {
				this.clearSelection();
				trigger.focus();
				status(localize('workspacePicker.workspaceCleared', "Workspace cleared. You can chat without a workspace or choose another workspace."));
			}));
			contents.clearButton = clearButton;
			triggerDisposables.add(dom.addDisposableListener(slot, dom.EventType.FOCUS_IN, e => {
				slot.classList.toggle('workspace-focus-visible', dom.isHTMLElement(e.target) && e.target.matches(':focus-visible'));
			}));
			triggerDisposables.add(dom.addDisposableListener(slot, dom.EventType.FOCUS_OUT, () => {
				slot.classList.remove('workspace-focus-visible');
			}));
			triggerDisposables.add(autorun(reader => {
				options.clearable?.read(reader);
				this._renderTriggerLabel(trigger);
			}));
		}
		if (options?.tooltip) {
			if (options.focusCommand) {
				registerPickerKeybindingPresentation(
					triggerDisposables,
					trigger,
					typeof options.tooltip === 'function' ? options.ariaLabel : options.tooltip,
					options.focusCommand.id,
					options.focusCommand.when,
					options.focusCommand.enabled,
					this.commandService,
					this.contextMenuService,
					action,
					this.keybindingService,
				);
			} else if (typeof options.tooltip === 'string') {
				action.tooltip = options.tooltip;
			}
		}
		// Onboarding spotlight target — id is referenced by the "new session" tour
		// in vs/sessions/contrib/onboardingTours.
		triggerDisposables.add(markOnboardingTarget(trigger, 'sessions.newSession.workspacePicker', {
			open: () => this.showPicker(false, trigger, options?.group, options?.attachesContext),
			hasSelection: () => !!this._selectedFolderUri,
			onDidSelect: Event.map(Event.filter(this.onDidSelectWorkspace, uri => !!uri && this._selectionOrigin === WorkspaceSelectionOrigin.User), () => this.options.whenSelectionAccepted?.() ?? Promise.resolve(true)),
		}));

		triggerDisposables.add(touch.Gesture.addTarget(trigger));
		let pendingTap: { readonly at: number; readonly pageX: number; readonly pageY: number } | undefined;
		triggerDisposables.add(dom.addDisposableListener(dom.getWindow(trigger).document, dom.EventType.CLICK, e => {
			if (!pendingTap || this._now() - pendingTap.at >= GHOST_CLICK_GUARD_MS) {
				pendingTap = undefined;
				return;
			}
			if (e.detail > 0
				&& Math.abs(e.pageX - pendingTap.pageX) < GHOST_CLICK_GUARD_DISTANCE
				&& Math.abs(e.pageY - pendingTap.pageY) < GHOST_CLICK_GUARD_DISTANCE) {
				pendingTap = undefined;
				dom.EventHelper.stop(e, true);
			}
		}, true));
		triggerDisposables.add(dom.addDisposableListener(trigger, touch.EventType.Tap, (e) => {
			pendingTap = { at: this._now(), pageX: e.pageX, pageY: e.pageY };
			dom.EventHelper.stop(e, true);
			this.showPicker(false, trigger, options?.group, options?.attachesContext);
		}));
		triggerDisposables.add(dom.addDisposableListener(trigger, dom.EventType.CLICK, (e) => {
			dom.EventHelper.stop(e, true);
			this.showPicker(false, trigger, options?.group, options?.attachesContext);
		}));
		triggerDisposables.add(dom.addDisposableListener(trigger, dom.EventType.KEY_DOWN, (e) => {
			if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
				dom.EventHelper.stop(e, true);
				this.showPicker(false, trigger, options?.group, options?.attachesContext);
			}
		}));

		triggerDisposables.add({
			dispose: () => {
				this._triggerContents.get(trigger)?.badge?.dispose();
				this._triggerElements.delete(trigger);
				this._triggerOptions.delete(trigger);
				this._triggerContents.delete(trigger);
				if (this._triggerElement === trigger) {
					// Demote to any other live trigger so subclasses that read
					// `_triggerElement` (e.g. WebWorkspacePicker's mobile sheet
					// path) don't dereference a removed node.
					this._triggerElement = this._triggerElements.values().next().value;
				}
			},
		});

		return triggerDisposables;
	}

	/** Overridable clock so the ghost-click guard can be tested deterministically. */
	protected _now(): number {
		return Date.now();
	}

	/**
	 * Shows the workspace picker dropdown anchored to a trigger element.
	 *
	 * @param force When true, re-show even if the picker is already visible.
	 *              Used internally when swapping items in place after a tab
	 *              change.
	 * @param anchor The specific trigger element to anchor the popup to. When
	 *               omitted, defaults to the most-recently rendered trigger.
	 *               Pass through when more than one trigger is live and the
	 *               popup should align with the one the user actually clicked.
	 */
	showPicker(force = false, anchor?: HTMLElement, preferredGroup?: string, attachesContext?: boolean): void {
		const triggerElement = anchor ?? this._triggerElement;
		if (!triggerElement || this._isReadOnly()) {
			return;
		}
		const alreadyVisible = this.actionWidgetService.isVisible;
		if (alreadyVisible) {
			if (this._activeTriggerElement === triggerElement) {
				if (!force) {
					this._hidePicker();
					return;
				}
			}
			this._hidePicker();
		}
		this._activeTriggerElement = triggerElement;
		this._workspaceFilter = '';
		this._setDirectPickerFilter(preferredGroup, attachesContext);
		if (preferredGroup === SESSION_WORKSPACE_GROUP_GITHUB && attachesContext === false && !this._getCurrentRepositoryId()) {
			const items = this._buildItems();
			const directBrowseItem = items.length === 1 && items[0].kind === ActionListItemKind.Action
				? items[0].item
				: undefined;
			if (directBrowseItem?.browseActionIndex !== undefined && !items[0].disabled) {
				this._activeTriggerElement = undefined;
				this._setTriggerExpanded(triggerElement, false);
				void this._dispatchPickerItem(directBrowseItem).finally(() => {
					this._directPickerGroup = undefined;
					this._directPickerAttachesContext = undefined;
					triggerElement.focus();
				});
				return;
			}
		}

		if (preferredGroup === undefined) {
			this._activeTab = undefined;
		}
		this._showFlatPicker(triggerElement);
		void this._removeMissingLocalWorkspaces().catch(onUnexpectedError);
		if (!alreadyVisible && (preferredGroup === undefined || preferredGroup === SESSION_WORKSPACE_GROUP_REMOTE)
			&& this.configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)
			&& !this.agentHostFilterService.isDiscovering) {
			void this.agentHostFilterService.rediscover('automatic').then(success => {
				if (!success) {
					this.notificationService.warn(localize('workspacePicker.refreshHostsFailed', "Could not refresh remote hosts. Showing the last known hosts."));
				}
			}, onUnexpectedError);
		}
	}

	protected _setDirectPickerFilter(group: string | undefined, attachesContext: boolean | undefined): void {
		this._directPickerGroup = group;
		this._directPickerAttachesContext = attachesContext;
		if (group !== undefined) {
			this._selectWorkspaceGroup(group);
		}
	}

	refreshPresentation(): void {
		this._updateTriggerLabel();
	}

	protected _getAvailableTabs(): ITabDescriptor[] {
		const byLabel = new Map<string, ITabDescriptor>();
		const remoteAgentHostsEnabled = this.configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId);
		if (remoteAgentHostsEnabled) {
			byLabel.set(SESSION_WORKSPACE_GROUP_REMOTE, {
				id: SESSION_WORKSPACE_GROUP_REMOTE,
				icon: Codicon.beaker,
				tooltip: `${SESSION_WORKSPACE_GROUP_REMOTE} (${localize('workspacePicker.experimental', "Experimental")})`,
			});
		}
		for (const provider of this.sessionsProvidersService.getProviders()) {
			if (!this._isWorkspaceProviderVisible(provider.id)) {
				continue;
			}
			if (provider.supportsLocalWorkspaces && !byLabel.has(SESSION_WORKSPACE_GROUP_LOCAL)) {
				byLabel.set(SESSION_WORKSPACE_GROUP_LOCAL, { id: SESSION_WORKSPACE_GROUP_LOCAL });
			}
			for (const action of provider.browseActions) {
				if (action.group === SESSION_WORKSPACE_GROUP_REMOTE && !remoteAgentHostsEnabled) {
					continue;
				}
				const group = this._getTabGroup(action.group);
				if (group && !byLabel.has(group)) {
					byLabel.set(group, { id: group });
				}
			}
		}
		return Array.from(byLabel.values()).sort((a, b) =>
			a.id === SESSION_WORKSPACE_GROUP_LOCAL ? -1
				: b.id === SESSION_WORKSPACE_GROUP_LOCAL ? 1
					: a.id.localeCompare(b.id));
	}

	private _buildDelegate(triggerElement: HTMLElement, hide: () => void): IActionListDelegate<IWorkspacePickerItem> {
		return {
			onSelect: (item) => {
				void this._dispatchPickerItem(item);
				hide();
			},
			onHide: () => {
				this._workspaceFilter = '';
				this._setTriggerExpanded(triggerElement, false);
				if (this._activeTriggerElement === triggerElement) {
					this._activeTriggerElement = undefined;
					this._directPickerGroup = undefined;
					this._directPickerAttachesContext = undefined;
				}
				triggerElement.focus();
			},
		};
	}

	protected _buildListOptions(items: readonly IActionListItem<IWorkspacePickerItem>[], pickerWidth: number | undefined): IActionListOptions {
		const options = this._getAllowedFolders() ? RESTRICTED_WORKSPACE_PICKER_LIST_OPTIONS : WORKSPACE_PICKER_LIST_OPTIONS;
		const isConsolidatedWorkspacePicker = this._directPickerAttachesContext !== true;
		const showFilter = isConsolidatedWorkspacePicker
			|| items.filter(i => i.kind === ActionListItemKind.Action).length > FILTER_THRESHOLD;
		// Tab reaches the focused row's actions, such as Edit Workspace or Remove, as no row has a hover panel to tab through
		const tabThroughItemActions = isConsolidatedWorkspacePicker || undefined;
		return showFilter
			? {
				...options,
				tabThroughItemActions,
				showFilter: true,
				focusFilterOnOpen: isConsolidatedWorkspacePicker,
				filterPlaceholder: isConsolidatedWorkspacePicker ? localize('workspacePicker.filter', "Search") : undefined,
				submenuPointerIntent: isConsolidatedWorkspacePicker || undefined,
				submenuHoverDelay: isConsolidatedWorkspacePicker ? 0 : undefined,
				minWidth: pickerWidth,
				maxWidth: pickerWidth,
				onDidChangeFilter: value => {
					this._workspaceFilter = value.trim().toLocaleLowerCase();
					this._refreshPickerItems();
				},
			}
			: { ...options, tabThroughItemActions, submenuHoverDelay: isConsolidatedWorkspacePicker ? 0 : undefined, minWidth: pickerWidth, maxWidth: pickerWidth };
	}

	/**
	 * Flat (no-tabs) presentation. Delegates rendering to the shared
	 * `IActionWidgetService` so we benefit from its keybindings, focus
	 * tracking and submenu chrome.
	 */
	private _showFlatPicker(triggerElement: HTMLElement): void {
		const items = this._buildItems();
		const delegate = this._buildDelegate(triggerElement, () => this._hidePicker());
		this._setTriggerExpanded(triggerElement, true);

		this.actionWidgetService.show<IWorkspacePickerItem>(
			'workspacePicker',
			false,
			items,
			delegate,
			triggerElement,
			undefined,
			[],
			{
				getAriaLabel: getWorkspacePickerItemAriaLabel,
				getWidgetAriaLabel: () => localize('workspacePicker.ariaLabel', "Workspace Picker"),
				// Restricted to its folders, it marks its selected choice ({@link _withSelectionMarks})
				isChecked: item => this._getAllowedFolders() && item.kind === ActionListItemKind.Action ? !!item.item?.checked : undefined,
			},
			this._buildListOptions(items, undefined),
			this._triggerOptions.get(triggerElement)?.contextViewLayer,
		);
	}

	/**
	 * Dispatch logic for a picker item once the user picks it. Shared
	 * between the desktop action-widget delegate and any mobile sheet
	 * subclass that opts to render a different UI but reuse the
	 * selection semantics. Treats unavailable workspaces as a no-op.
	 */
	protected async _dispatchPickerItem(item: IWorkspacePickerItem, browseOptions?: ISessionWorkspaceBrowseOptions): Promise<boolean> {
		const generation = ++this._selectionGeneration;
		this._reportPickerClosed(item);
		if (item.run) {
			item.run();
			return true;
		} else if (item.commandId) {
			void this.commandService.executeCommand(item.commandId);
			return true;
		}
		if (item.opensWorkspaceFile || item.createsWorkspace) {
			const workspaceItem = item.opensWorkspaceFile ? await this._openWorkspaceFile(generation) : await this._createWorkspace(generation);
			if (!workspaceItem) {
				return false;
			}
			item = workspaceItem;
		}
		if (item.folderUri && item.providerId && this._isProviderUnavailable(item.providerId)) {
			// Workspace belongs to an unavailable remote — ignore selection
			return false;
		}
		if (item.browseActionIndex !== undefined || item.browseAction) {
			const selection = await this._executeBrowseAction(item.browseActionIndex, item.browseAction, browseOptions);
			const folderUri = selection?.workspace.folders[0]?.root;
			if (!folderUri || generation !== this._selectionGeneration) {
				return false;
			}
			const attachesContext = selection.action?.attachesContext === true || item.attachAsContext === true;
			const environment = attachesContext ? undefined : this._getEnvironment();
			const selectsWorkspace = !attachesContext || !this._selectedFolderUri && !this.options.environment?.get();
			let relatedWorkspace = selectsWorkspace
				? environment
					? this._findRelatedEnvironmentWorkspace(selection.workspace, environment)
					: this._findRelatedLocalWorkspace(selection.workspace)
				: undefined;
			if (!relatedWorkspace && environment?.kind === 'local' && selection.workspace.group === SESSION_WORKSPACE_GROUP_GITHUB) {
				const repositoryId = this._getRepositoryId(selection.workspace);
				if (repositoryId) {
					const clonedFolderUri = await cloneRepository(this.commandService, this.notificationService, `https://github.com/${repositoryId}.git`);
					if (!clonedFolderUri || generation !== this._selectionGeneration) {
						return false;
					}
					const resolved = resolveEnvironmentWorkspace(environment, this.sessionsProvidersService.getProviders(), clonedFolderUri);
					if (resolved) {
						relatedWorkspace = { providerId: resolved.provider.id, workspace: resolved.workspace };
					}
				}
			}
			if (!relatedWorkspace && environment?.kind === 'remote' && selection.workspace.group === SESSION_WORKSPACE_GROUP_GITHUB) {
				relatedWorkspace = await this._cloneRepositoryInEnvironment(selection.workspace, environment, generation);
				if (!relatedWorkspace || generation !== this._selectionGeneration) {
					return false;
				}
			}
			const selectedFolderUri = relatedWorkspace?.workspace.folders[0]?.root ?? folderUri;
			const selectedProviderId = relatedWorkspace?.providerId ?? selection.providerId;
			if (!await this._canSelectWorkspace(selectedFolderUri, selectedProviderId, attachesContext)) {
				return false;
			}
			if (generation !== this._selectionGeneration) {
				return false;
			}
			const action = selection.action;
			if (action?.attachesContext) {
				if (action.group) {
					const key = `${action.group}:context`;
					const contexts = this._contextSelections.get(key) ?? [];
					if (!contexts.some(context => context.uri.toString() === selection.workspace.uri.toString())) {
						this._contextSelections.set(key, [...contexts, selection.workspace]);
					}
					this._updateTriggerLabel();
				}
				this._onDidSelectContext.fire(selection.workspace);
				if (this._selectedFolderUri || this.options.environment?.get()) {
					return true;
				}
			}
			if (item.attachAsContext) {
				if (action?.group === SESSION_WORKSPACE_GROUP_GITHUB
					&& action.attachesContext !== true
					&& action.supportsContextAttachment === true) {
					return this._attachAdditionalRepository(selection.workspace, selection.providerId);
				}
				if (action === this._localBrowseAction) {
					return this._attachAdditionalFolder(folderUri, selection.providerId);
				}
				return false;
			}
			const preferDevContainer = environment?.kind === 'container';
			this._selectedDevContainerFolderUri = preferDevContainer ? selectedFolderUri : undefined;
			this._onDidSelectWorkspaceMode.fire({ folderUri: selectedFolderUri, preferDevContainer });
			this._selectFolder(
				selectedFolderUri,
				true,
				selectedProviderId,
			);
			return true;
		} else if (item.folderUri) {
			if (item.providerId && !await this._connectProviderOnDemand(item.providerId)) {
				return false;
			}
			if (generation !== this._selectionGeneration) {
				return false;
			}
			if (!await this._canSelectWorkspace(item.folderUri, item.providerId)) {
				return false;
			}
			if (generation !== this._selectionGeneration) {
				return false;
			}
			// A folder works in itself, not in a new worktree of it
			if (this.options.newWorktree?.isSelected()) {
				this.options.newWorktree.setSelected(false);
				this._updateTriggerLabel();
			}
			this._selectedDevContainerFolderUri = item.preferDevContainer ? item.folderUri : undefined;
			this._onDidSelectWorkspaceMode.fire({ folderUri: item.folderUri, preferDevContainer: item.preferDevContainer === true });
			this._selectFolder(item.folderUri, true, item.providerId, undefined, undefined, undefined, item.sessionWorkspaceUri);
			const pickedWorkspace = item.sessionWorkspaceUri && this.selectedSessionWorkspace;
			if (pickedWorkspace && this.uriIdentityService.extUri.isEqual(pickedWorkspace.uri, item.sessionWorkspaceUri)) {
				this.sessionWorkspacesService.touchWorkspace(pickedWorkspace.uri);
			}
			const sample = findDevContainerSample(item.folderUri);
			if (sample) {
				this.telemetryService.publicLog2<DevContainerSampleSelectedEvent, DevContainerSampleSelectedClassification>('devContainerSampleSelected', { sampleId: sample.id });
			}
			return true;
		}
		return false;
	}

	/**
	 * Asks for a `.code-workspace` file on this computer and adds it to the workspaces the picker lists. Returns the item that selects
	 * it as its row there does, in its default folder; nothing when the user cancels, the file can't be opened, or another
	 * selection was made meanwhile.
	 */
	private async _openWorkspaceFile(generation: number): Promise<IWorkspacePickerItem | undefined> {
		const picked = await this.fileDialogService.showOpenDialog({
			title: localize('workspacePicker.openWorkspaceFile.title', "Open Workspace from File"),
			openLabel: mnemonicButtonLabel(localize({ key: 'workspacePicker.openWorkspaceFile.open', comment: ['&& denotes a mnemonic'] }, "&&Open")),
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			filters: WORKSPACE_FILTER,
			// The session works on this computer, also in a window connected to a remote
			availableFileSystems: [Schemas.file],
		});
		const file = picked?.[0];
		if (!file) {
			logSessionWorkspaceAction(this.telemetryService, { action: 'open', kind: 'workspace', source: 'picker', outcome: 'cancelled', folderCount: 0 });
			return undefined;
		}
		if (generation !== this._selectionGeneration) {
			return undefined;
		}
		let workspace: IRecentSessionWorkspace;
		try {
			// Under its current URI when it is known by an earlier one
			workspace = await this.sessionWorkspacesService.openWorkspace(this.sessionWorkspacesService.getWorkspace(file)?.uri ?? file);
		} catch (error) {
			logSessionWorkspaceAction(this.telemetryService, { action: 'open', kind: 'workspace', source: 'picker', outcome: 'failed', errorCode: error instanceof SessionWorkspaceError ? error.code : 'unknown', folderCount: 0 });
			this.notificationService.error(localize('workspacePicker.openWorkspaceFile.failed', "Could not open the workspace file '{0}': {1}", basename(file), toErrorMessage(error)));
			return undefined;
		}
		logSessionWorkspaceAction(this.telemetryService, { action: 'open', kind: 'workspace', source: 'picker', outcome: 'done', folderCount: workspace.folders.length });
		if (generation !== this._selectionGeneration) {
			return undefined;
		}
		return this._getSessionWorkspaceItem(workspace);
	}

	/**
	 * Opens the Workspace editor on a new workspace. Returns the item that selects the workspace created as its row in the
	 * picker does, in its default folder; nothing when the user cancels or another selection was made meanwhile.
	 */
	private async _createWorkspace(generation: number): Promise<IWorkspacePickerItem | undefined> {
		let workspace: IRecentSessionWorkspace | undefined;
		try {
			// The picker selects it, rather than a new session starting in it elsewhere
			const options: INewSessionWorkspaceOptions = { source: 'picker', openNewSession: false };
			workspace = await this.commandService.executeCommand<IRecentSessionWorkspace | undefined>(NEW_SESSION_WORKSPACE_COMMAND_ID, options);
		} catch (error) {
			onUnexpectedError(error);
			return undefined;
		}
		if (!workspace?.folders.length || generation !== this._selectionGeneration) {
			return undefined;
		}
		return this._getSessionWorkspaceItem(workspace);
	}

	/** The item that selects `workspace` as its row in the picker does, in its default folder, with that row's provider. */
	private _getSessionWorkspaceItem(workspace: IRecentSessionWorkspace): IWorkspacePickerItem {
		const folderUri = workspace.folders[0];
		const providerId = this._resolveFolder(folderUri)?.providerId
			?? this.sessionsProvidersService.getProviders().find(provider => provider.supportsLocalWorkspaces && this._isWorkspaceProviderVisible(provider.id))?.id;
		return { folderUri, providerId, sessionWorkspaceUri: workspace.uri };
	}

	private _attachAdditionalFolder(folderUri: URI, providerId: string | undefined): boolean {
		if (!this._selectedFolderUri || this.uriIdentityService.extUri.isEqual(this._selectedFolderUri, folderUri)) {
			return false;
		}
		const resolved = this._resolveFolder(folderUri, providerId);
		if (resolved?.workspace.group !== SESSION_WORKSPACE_GROUP_LOCAL) {
			return false;
		}
		const key = this.uriIdentityService.extUri.getComparisonKey(folderUri);
		if (!this._additionalFolderSelections.has(key)) {
			this._additionalFolderSelections.set(key, resolved);
			this.recentWorkspacesService.addRecentWorkspace(folderUri, providerId, false);
			this._updateTriggerLabel();
			this._onDidSelectFolderContext.fire(folderUri);
		}
		return true;
	}

	private _attachAdditionalRepository(workspace: ISessionWorkspace, providerId: string): boolean {
		if (!this._selectedFolderUri || workspace.group !== SESSION_WORKSPACE_GROUP_GITHUB) {
			return false;
		}
		const repositoryId = this._getRepositoryId(workspace);
		if (!repositoryId) {
			return false;
		}
		if (!this._additionalRepositorySelections.has(repositoryId)) {
			const selection = { workspace, providerId };
			this._additionalRepositorySelections.set(repositoryId, {
				...selection,
				attachmentId: getAdditionalRepositoryContextId(workspace.uri),
			});
			this.recentWorkspacesService.addRecentWorkspace(workspace.folders[0].root, providerId, false);
			this._updateTriggerLabel();
			this._onDidSelectRepositoryContext.fire(selection);
			this._onDidChangeSelection.fire();
		}
		return true;
	}

	protected _findRelatedLocalWorkspace(workspace: ISessionWorkspace): IResolvedFolderWorkspace | undefined {
		const repositoryId = this._getRepositoryId(workspace);
		if (!repositoryId) {
			return undefined;
		}
		const matchesRepository = (candidate: IResolvedFolderWorkspace) =>
			candidate.workspace.group === SESSION_WORKSPACE_GROUP_LOCAL
			&& this._getRepositoryIdForResolvedWorkspace(candidate) === repositoryId;
		if (this._selectedResolved && matchesRepository(this._selectedResolved)) {
			return this._selectedResolved;
		}
		return this._getRecentWorkspaces().find(matchesRepository);
	}

	private async _cloneRepositoryInEnvironment(workspace: ISessionWorkspace, environment: ISessionCreationEnvironment, generation: number): Promise<IResolvedFolderWorkspace | undefined> {
		const repositoryId = this._getRepositoryId(workspace);
		const provider = environment.providerIds.map(id => this.sessionsProvidersService.getProvider(id)).find(provider => provider?.cloneRepository);
		if (!provider?.cloneRepository || !repositoryId) {
			this.notificationService.warn(localize('workspacePicker.cloneUnsupported', "Repository cloning is not supported by {0}.", environment.label));
			return undefined;
		}
		if (!await this._connectProviderOnDemand(provider.id) || generation !== this._selectionGeneration) {
			return undefined;
		}
		const cancellation = new CancellationTokenSource();
		try {
			const repository = URI.from({ scheme: Schemas.https, authority: 'github.com', path: `/${repositoryId}` });
			const cloned = await this.progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('workspacePicker.cloningRepository', "Cloning {0} in {1}...", repositoryId, environment.label),
				cancellable: true,
			}, () => provider.cloneRepository!(repository, cancellation.token), () => cancellation.cancel());
			if (cancellation.token.isCancellationRequested) {
				return undefined;
			}
			return { providerId: provider.id, workspace: cloned };
		} catch (error) {
			if (!isCancellationError(error)) {
				this.notificationService.error(localize('workspacePicker.cloneFailed', "Could not clone the repository in {0}: {1}", environment.label, error instanceof Error ? error.message : String(error)));
			}
			return undefined;
		} finally {
			cancellation.dispose();
		}
	}

	private _findRelatedEnvironmentWorkspace(workspace: ISessionWorkspace, environment: ISessionCreationEnvironment): IResolvedFolderWorkspace | undefined {
		const repositoryId = this._getRepositoryId(workspace);
		if (!repositoryId) {
			return undefined;
		}
		const providers = this.sessionsProvidersService.getProviders();
		const resolve = (candidate: IResolvedFolderWorkspace | undefined): IResolvedFolderWorkspace | undefined => {
			if (!candidate || this._getRepositoryIdForResolvedWorkspace(candidate) !== repositoryId) {
				return undefined;
			}
			const folderUri = candidate.workspace.folders[0]?.root;
			const resolved = folderUri && resolveEnvironmentWorkspace(environment, providers, folderUri);
			return resolved ? { providerId: resolved.provider.id, workspace: resolved.workspace } : undefined;
		};
		for (const candidate of [this._selectedResolved, ...this._getRecentWorkspaces()]) {
			const resolved = resolve(candidate);
			if (resolved) {
				return resolved;
			}
		}
		return undefined;
	}

	private _getRepositoryId(workspace: ISessionWorkspace, reader?: IReader, resolveMetadata = true): string | undefined {
		if (resolveMetadata) {
			for (const folder of workspace.folders) {
				folder.gitRepository?.resolveGitHubInfo?.();
			}
		}
		const info = workspace.folders
			.map(folder => folder.gitRepository?.gitHubInfo.read(reader))
			.find(candidate => candidate !== undefined);
		if (info) {
			return `${info.owner}/${info.repo}`.toLowerCase();
		}
		if (workspace.group !== SESSION_WORKSPACE_GROUP_GITHUB) {
			return undefined;
		}
		const pathSegments = workspace.folders[0]?.root.path.split('/').filter(Boolean);
		return pathSegments?.[0] && pathSegments[1]
			? `${pathSegments[0]}/${pathSegments[1]}`.toLowerCase()
			: undefined;
	}

	private _watchProviderSessionTypes(): void {
		const store = new DisposableStore();
		this._providerSessionTypesWatch.value = store;
		for (const provider of this.sessionsProvidersService.getProviders()) {
			store.add(provider.onDidChangeSessionTypes(() => this._refreshPickerItems()));
			if (isAgentHostProvider(provider) && provider.isVisibleInEnvironmentPicker) {
				const visibility = provider.isVisibleInEnvironmentPicker;
				let initialized = false;
				store.add(autorun(reader => {
					visibility.read(reader);
					if (initialized) {
						this._refreshPickerItems();
					}
					initialized = true;
				}));
			}
			if (isAgentHostProvider(provider) && provider.onDidChangeDevContainerAvailability) {
				store.add(provider.onDidChangeDevContainerAvailability(() => this._clearDevContainerAvailability(true)));
			}
		}
	}

	protected _refreshPickerItems(): void {
		const activeTrigger = this._activeTriggerElement;
		if (activeTrigger && this.actionWidgetService.isVisible) {
			this.actionWidgetService.updateItems(this._buildItems(), undefined, { preserveHover: true, preserveScrollPosition: true });
		}
	}

	protected _refreshRecentWorkspaces(): void {
		this._refreshPickerItems();
	}

	private _getCurrentRepositoryId(reader?: IReader): string | undefined {
		const workspace = this._getSelectedRepositoryWorkspace(reader);
		return workspace && this._getRepositoryId(workspace, reader);
	}

	/**
	 * Emits `newChatPickerClosed` telemetry on user selection. The
	 * "before" value is read from storage (the currently-checked recent
	 * workspace) if available, otherwise from the in-memory selection.
	 * The "after" value comes from the item the user picked — undefined
	 * when the item is a browse action or command rather than a workspace.
	 */
	private _reportPickerClosed(item: IWorkspacePickerItem): void {
		const beforeFromStorage = this._restoreCheckedWorkspace();
		const before = beforeFromStorage ?? this._selectedResolved;
		const afterUri = item.folderUri;
		const afterResolved = afterUri ? this._resolveFolder(afterUri) : undefined;
		// As the item runs it: some browse actions, such as picking an issue, attach context by themselves
		const browseAction = item.browseAction ?? (item.browseActionIndex !== undefined ? this._getAllBrowseActions()[item.browseActionIndex] : undefined);
		reportNewChatPickerClosed(this.telemetryService, {
			id: 'NewChatWorkspacePicker',
			name: 'NewChatWorkspacePicker',
			optionIdBefore: before?.workspace?.uri.toString(),
			optionIdAfter: afterResolved?.workspace?.uri.toString(),
			optionLabelBefore: before?.workspace?.label,
			optionLabelAfter: afterResolved?.workspace?.label,
			isPII: true,
			selectionKind: getWorkspacePickerSelectionKind(item, afterResolved?.workspace.group, browseAction?.attachesContext === true),
		});
	}

	/**
	 * Programmatically set the selected workspace by folder URI.
	 * @param folderUri The folder URI to select.
	 * @param options.fireEvent Whether to fire the onDidSelectWorkspace event. Defaults to true.
	 * @param options.providerId Optional providerId hint that wins over any historical
	 *        recent entry's provider. Use when the caller knows which provider should
	 *        own the resulting session (e.g. "New Session" invoked from a workspace
	 *        section in the sessions list, where the existing sessions for the
	 *        workspace were created by a specific provider).
	 * @param options.persist Whether to persist the selection as a recent workspace. Defaults to true.
	 * @param options.sessionWorkspaceUri The workspace, of those the picker lists, of the session the folder is selected for.
	 * @param options.sessionFolders The folders of the session the folder is selected for, the folder first.
	 */
	setSelectedWorkspace(folderUri: URI, options?: { fireEvent?: boolean; providerId?: string; persist?: boolean; preferDevContainer?: boolean; origin?: WorkspaceSelectionOrigin; sessionWorkspaceUri?: URI; sessionFolders?: readonly URI[] }): void {
		const devContainerFolderUri = options?.preferDevContainer ? folderUri : undefined;
		const origin = options?.origin ?? WorkspaceSelectionOrigin.Programmatic;
		const preserveOrigin = (origin === WorkspaceSelectionOrigin.RestoredDraft || origin === WorkspaceSelectionOrigin.SessionSync)
			&& this._isSelectedFolder(folderUri);
		// A session that syncs its folder before it has the workspace and folders it was requested in keeps the picked ones
		const keepsSession = preserveOrigin && origin === WorkspaceSelectionOrigin.SessionSync;
		const sessionWorkspaceUri = options?.sessionWorkspaceUri ?? (keepsSession ? this._selectedSessionWorkspaceUri : undefined);
		const extUri = this.uriIdentityService.extUri;
		// A session that syncs the selection it has already, such as once its configuration arrives, makes no new selection
		if (keepsSession && this._selectedResolved && (!options?.providerId || options.providerId === this._selectedResolved.providerId)
			&& extUri.isEqual(sessionWorkspaceUri, this._selectedSessionWorkspaceUri) && extUri.isEqual(devContainerFolderUri, this._selectedDevContainerFolderUri)) {
			return;
		}
		this._selectedDevContainerFolderUri = devContainerFolderUri;
		const addedSessionFolders = keepsSession
			? this._addedSessionFolders
			: this._getAddedSessionFolders(folderUri, sessionWorkspaceUri, options?.sessionFolders);
		// The draft of a restored selection syncing its folder, and the workspace it was created in, keeps the selection
		// following its workspace: its folders may have been known only as they were stored
		const keepsRestoredWorkspace = keepsSession && (!options?.sessionWorkspaceUri || this.uriIdentityService.extUri.isEqual(options.sessionWorkspaceUri, this._selectedSessionWorkspaceUri));
		const restoredSessionWorkspaceFolders = keepsRestoredWorkspace ? this._restoredSessionWorkspaceFolders : undefined;
		const pendingRestoredSessionWorkspaceUri = keepsRestoredWorkspace && !options?.sessionWorkspaceUri ? this._pendingRestoredSessionWorkspaceUri : undefined;
		// Syncing its session's folder keeps the selection remembered in the recent workspaces, also without persisting it again
		const selectionPersisted = keepsSession && this._selectionPersisted;
		this._selectFolder(
			folderUri,
			options?.fireEvent ?? true,
			options?.providerId,
			options?.persist ?? true,
			NewSessionWorkspacePreselectionSource.ProvidedWorkspace,
			preserveOrigin ? this._selectionOrigin : origin,
			sessionWorkspaceUri,
			// Before the selection's events, so that its pills never go away meanwhile
			addedSessionFolders,
		);
		this._restoredSessionWorkspaceFolders = restoredSessionWorkspaceFolders;
		this._pendingRestoredSessionWorkspaceUri = pendingRestoredSessionWorkspaceUri;
		this._selectionPersisted ||= selectionPersisted;
	}

	/** The folders of a session besides its folder and its workspace's folders. */
	private _getAddedSessionFolders(folderUri: URI, sessionWorkspaceUri: URI | undefined, sessionFolders: readonly URI[] | undefined): readonly URI[] {
		if (!sessionFolders?.length) {
			return [];
		}
		const extUri = this.uriIdentityService.extUri;
		const workspace = sessionWorkspaceUri && this._workspacesEnabled.get() ? this.sessionWorkspacesService.getWorkspace(sessionWorkspaceUri) : undefined;
		const folders = workspace?.folders ?? [folderUri];
		return sessionFolders.filter(folder => !folders.some(existing => extUri.isEqual(existing, folder)));
	}

	private _setTriggerExpanded(trigger: HTMLElement, expanded: boolean): void {
		trigger.setAttribute('aria-expanded', String(expanded));
		this._triggerContents.get(trigger)?.slot.classList.toggle('workspace-picker-open', expanded);
	}

	private _hidePicker(): void {
		if (this.actionWidgetService.isVisible) {
			this.actionWidgetService.hide();
		}
		if (this._activeTriggerElement) {
			this._setTriggerExpanded(this._activeTriggerElement, false);
		}
		this._activeTriggerElement = undefined;
		this._directPickerGroup = undefined;
		this._directPickerAttachesContext = undefined;
	}

	/**
	 * Clears the selected project.
	 */
	clearSelection(): void {
		// Restricted to its allowed folders, it always has one of them
		if (this._getAllowedFolders()) {
			return;
		}
		this.options.onUserSelection?.();
		this._selectionGeneration++;
		this._hidePicker();
		this._userHasPicked = true;
		this._removedWhileRestoring = [];
		this._connectionStatusWatch.clear();
		this._selectedFolderUri = undefined;
		this._selectedResolved = undefined;
		this._selectionPersisted = false;
		this._restoredSessionWorkspaceFolders = undefined;
		this._pendingRestoredSessionWorkspaceUri = undefined;
		this._noWorkspaceSelected = false;
		this._noWorkspaceUnpersisted = false;
		this._noWorkspaceAutomaticFallback = false;
		this._preselectionSource = NewSessionWorkspacePreselectionSource.None;
		this._selectionOrigin = WorkspaceSelectionOrigin.None;
		if (this._shouldPersistSelection()) {
			this.recentWorkspacesService.clearCheckedWorkspace();
		}
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
		this._onDidSelectWorkspace.fire(undefined);
	}

	isNoWorkspaceSelected(): boolean {
		return !!this.options.getNoWorkspaceOption && (this.options.ownNoWorkspaceSelection || this._noWorkspaceUnpersisted
			? this._noWorkspaceSelected
			: this.recentWorkspacesService.isNoWorkspaceChecked());
	}

	isNoWorkspaceUnpersisted(): boolean {
		return this._noWorkspaceSelected && this._noWorkspaceUnpersisted;
	}

	isNoWorkspaceAutomaticFallback(): boolean {
		return this._noWorkspaceSelected && this._noWorkspaceAutomaticFallback;
	}

	/**
	 * Selects No Workspace.
	 * @param persist Whether to remember it as the selection of the recent workspaces, which the main window's composer
	 *        starts from. Defaults to true.
	 * @param automaticFallback Whether this selection is an automatic fallback (e.g. skipping an untrusted pre-selected workspace).
	 */
	selectNoWorkspace(userSelection = true, persist = true, automaticFallback = false): void {
		if (userSelection) {
			this.options.onUserSelection?.();
		}
		this._selectionGeneration++;
		this._sessionRestoreGeneration++;
		this._hidePicker();
		this._userHasPicked = true;
		this._connectionStatusWatch.clear();
		this._applySelection(undefined);
		this._noWorkspaceSelected = true;
		this._noWorkspaceUnpersisted = !persist;
		this._noWorkspaceAutomaticFallback = automaticFallback && !userSelection;
		if (persist) {
			this.recentWorkspacesService.checkNoWorkspace();
		}
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
	}

	/**
	 * Clears the selection if it matches the given URI.
	 */
	removeFromRecents(uri: URI): void {
		if (this._selectedFolderUri && this.uriIdentityService.extUri.isEqual(this._selectedFolderUri, uri)) {
			this.clearSelection();
		}
	}

	private _selectFolder(
		folderUri: URI,
		fireEvent = true,
		providerIdHint?: string,
		persist = true,
		source = NewSessionWorkspacePreselectionSource.User,
		origin = WorkspaceSelectionOrigin.User,
		sessionWorkspaceUri?: URI,
		addedSessionFolders: readonly URI[] = [],
	): void {
		if (!this._isAllowedFolder(folderUri)) {
			return;
		}
		folderUri = this._canonicalAllowedFolder(folderUri);
		if (source === NewSessionWorkspacePreselectionSource.User) {
			this.options.onUserSelection?.();
		}
		this._selectionGeneration++;
		this._userHasPicked = true;
		this._removedWhileRestoring = [];
		this._connectionStatusWatch.clear();
		// Prefer the caller-supplied providerId hint, then the historical
		// providerId stored in the recents for this URI, so re-picking a
		// Local Agent Host folder restores the Local Agent Host association
		// even when another provider also resolves the URI.
		const storedProviderId = this.recentWorkspacesService.getRecentWorkspaces()
			.find(r => this.uriIdentityService.extUri.isEqual(r.workspace.folders[0]?.root, folderUri))
			?.providerId;
		const resolved = this._resolveFolder(folderUri, providerIdHint ?? storedProviderId);
		const additionalFolderKey = this.uriIdentityService.extUri.getComparisonKey(folderUri);
		const additionalFolder = this._additionalFolderSelections.get(additionalFolderKey);
		const removedAdditionalFolder = this._additionalFolderSelections.delete(additionalFolderKey);
		const repositoryId = resolved && this._getRepositoryIdForResolvedWorkspace(resolved);
		const additionalRepository = repositoryId ? this._additionalRepositorySelections.get(repositoryId) : undefined;
		const removedAdditionalRepository = repositoryId ? this._additionalRepositorySelections.delete(repositoryId) : false;
		if (removedAdditionalFolder && additionalFolder) {
			this._onDidRemoveAttachedContext.fire(getAdditionalFolderContextId(additionalFolder.workspace.folders[0].root));
		}
		if (removedAdditionalRepository && additionalRepository) {
			this._onDidRemoveAttachedContext.fire(additionalRepository.attachmentId);
		}
		this._selectedFolderUri = folderUri;
		this._selectedSessionWorkspaceUri = sessionWorkspaceUri ?? (this._isAllowedWorkspaceFolder(folderUri) ? this.options.allowedWorkspace?.get() : undefined);
		this._watchSelectedWorkspaceFile();
		this._restoredSessionWorkspaceFolders = undefined;
		this._pendingRestoredSessionWorkspaceUri = undefined;
		this._addedSessionFolders = addedSessionFolders;
		this._selectedResolved = resolved;
		this._noWorkspaceSelected = false;
		this._noWorkspaceUnpersisted = false;
		this._noWorkspaceAutomaticFallback = false;
		this._watchSelectedGitHubInfo();
		this._preselectionSource = source;
		this._selectionOrigin = origin;
		this._selectionPersisted = persist && this._shouldPersistSelection();
		if (this._selectionPersisted) {
			// A workspace's selection records its default folder for a restart, as no pick of that folder: only the workspace was used
			this.recentWorkspacesService.addRecentWorkspace(folderUri, resolved?.providerId, true, sessionWorkspaceUri, addedSessionFolders, { keepRecency: !!sessionWorkspaceUri });
		}
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
		if (fireEvent) {
			this._onDidSelectWorkspace.fire(folderUri);
		}
	}

	protected _shouldPersistSelection(): boolean {
		return true;
	}

	/**
	 * The one transition of the selection as the Workspaces group changes, such as when the selected workspace's file is
	 * edited, renamed, read again or loaded. In this order:
	 * 1. Folders the user added that the selected workspace lists now become its own.
	 * 2. A restored workspace that was not known yet is selected once it is ({@link _resolvePendingRestoredSessionWorkspace}).
	 * 3. When the selected workspace was renamed or its folders changed, the selection follows it: into the folder it starts
	 *    with now, as the same selection ({@link selectionId}), or in place. It fires {@link onDidChangeSelection} and then
	 *    {@link onDidChangeSelectedWorkspaceFolders} once.
	 * 4. Otherwise a restored workspace that resolves to other folders than it was announced with is announced again
	 *    ({@link _reannounceRestoredSessionWorkspace}).
	 *
	 * @param workspaceFolders The folders of each listed workspace, and those last read of the selected one while it is not listed.
	 * @param previousFolders The folders of the selected workspace before the change.
	 * @param renamed Whether the selected workspace was renamed, which {@link _followRenamedSessionWorkspace} followed.
	 * @param historyLoaded Whether VS Code's recent workspace history has loaded.
	 */
	private _reconcileSelectedWorkspace(workspaceFolders: ResourceMap<readonly URI[]>, previousFolders: readonly URI[] | undefined, renamed: boolean, historyLoaded: boolean): void {
		this._forgetAddedFoldersOfSelectedWorkspace();
		this._resolvePendingRestoredSessionWorkspace();
		const workspaceUri = this._selectedSessionWorkspaceUri;
		const folders = workspaceUri && workspaceFolders.get(workspaceUri);
		// A renamed workspace is followed into its new file also with the same folders
		const followsWorkspaceFolders = !!previousFolders && !!workspaceUri && !!folders && !!this._selectedFolderUri && (renamed || !this._isSameFolderList(previousFolders, folders));
		// The selection following its workspace's folders below tells their change once
		if (!followsWorkspaceFolders) {
			this._reannounceRestoredSessionWorkspace(historyLoaded);
		}
		this._updateTriggerLabel();
		if (!followsWorkspaceFolders || !workspaceUri || !folders) {
			return;
		}
		if (folders.length && !this.uriIdentityService.extUri.isEqual(folders[0], this._selectedFolderUri)) {
			// The workspace starts with another folder now: it stays selected, in that folder, where a composer can work in it.
			// Its file changed, not the user's pick. A selection the recent workspaces remember moves there too, so that a
			// restart restores it there, with the folders the user added.
			const source = this._preselectionSource === NewSessionWorkspacePreselectionSource.User ? NewSessionWorkspacePreselectionSource.ProvidedWorkspace : this._preselectionSource;
			const selectionGeneration = this._selectionGeneration;
			// A restored selection that follows its workspace keeps following it
			const restoredSessionWorkspaceFolders = this._restoredSessionWorkspaceFolders;
			this._selectFolder(folders[0], false, this._selectedResolved?.providerId, this._selectionPersisted, source, this._selectionOrigin, workspaceUri, this._addedSessionFolders);
			if (this.uriIdentityService.extUri.isEqual(this._selectedSessionWorkspaceUri, workspaceUri)) {
				this._restoredSessionWorkspaceFolders = restoredSessionWorkspaceFolders;
			}
			if (this.uriIdentityService.extUri.isEqual(this._selectedFolderUri, folders[0])) {
				// The same selection, which followed its workspace. Its generation still changes, for what checked its former folder.
				this._workspaceFollowingSelections += this._selectionGeneration - selectionGeneration;
			}
		} else {
			this._onDidChangeSelection.fire();
		}
		this._onDidChangeSelectedWorkspaceFolders.fire(workspaceUri);
		if (this._restoredSessionWorkspaceFolders !== undefined) {
			this._restoredSessionWorkspaceFolders = this._getSelectedSessionWorkspaceFolders();
		}
	}

	/**
	 * Selects the selected workspace by the file it has now, once it is renamed, which moves its file: watches that file,
	 * and has the checked recent entry restore the workspace by it.
	 * @returns whether the selected workspace was renamed.
	 */
	private _followRenamedSessionWorkspace(): boolean {
		const uri = this._selectedSessionWorkspaceUri;
		const current = uri && this._workspacesEnabled.get() ? this.sessionWorkspacesService.getWorkspace(uri)?.uri : undefined;
		const extUri = this.uriIdentityService.extUri;
		if (!uri || !current || extUri.isEqual(uri, current)) {
			return false;
		}
		this._selectedSessionWorkspaceUri = current;
		this._watchSelectedWorkspaceFile();
		const checked = this._shouldPersistSelection() ? this._restoreCheckedWorkspace() : undefined;
		const checkedFolder = checked?.workspace.folders[0]?.root;
		if (checked && checkedFolder && extUri.isEqual(checked.sessionWorkspaceUri, uri)) {
			// Renaming its workspace is not a new pick of the folder
			this.recentWorkspacesService.addRecentWorkspace(checkedFolder, checked.providerId, true, current, checked.addedSessionFolders, { keepRecency: true });
		}
		return true;
	}

	private _watchSelectedWorkspaceFile(): void {
		const uri = this._selectedSessionWorkspaceUri;
		if (this.uriIdentityService.extUri.isEqual(uri, this._watchedSelectedWorkspaceUri)) {
			return;
		}
		this._watchedSelectedWorkspaceUri = uri;
		this._selectedWorkspaceFileWatch.value = uri ? this.recentWorkspacesService.watchWorkspaceFile(uri) : undefined;
	}

	/**
	 * Apply a restored selection without firing events or persisting. Used
	 * during construction and after provider list changes.
	 */
	private _applySelection(resolved: IResolvedFolderWorkspace | undefined, source = NewSessionWorkspacePreselectionSource.None, origin = WorkspaceSelectionOrigin.None, sessionWorkspaceUri?: URI, addedSessionFolders: readonly URI[] = []): void {
		this._selectedSessionWorkspaceUri = resolved ? sessionWorkspaceUri : undefined;
		this._watchSelectedWorkspaceFile();
		this._selectedResolved = resolved;
		this._selectedFolderUri = resolved?.workspace.folders[0]?.root;
		// A restored workspace is selected only as it is known, with this folder first, and its file not missing
		const restoredWorkspace = this.selectedSessionWorkspace;
		const known = !!restoredWorkspace && !restoredWorkspace.missing;
		this._pendingRestoredSessionWorkspaceUri = this._selectedSessionWorkspaceUri && !known ? this._selectedSessionWorkspaceUri : undefined;
		if (this._selectedSessionWorkspaceUri && !known) {
			this._selectedSessionWorkspaceUri = undefined;
			this._watchSelectedWorkspaceFile();
		}
		this._restoredSessionWorkspaceFolders = this._selectedSessionWorkspaceUri && this._getSelectedSessionWorkspaceFolders();
		// The folders added to the restored selection, but none its workspace lists by now, nor any the user removed meanwhile
		const extUri = this.uriIdentityService.extUri;
		const removed = this._removedWhileRestoring;
		this._removedWhileRestoring = [];
		const restoredAdded = this._selectedFolderUri ? this._getAddedSessionFolders(this._selectedFolderUri, this._selectedSessionWorkspaceUri, addedSessionFolders) : [];
		this._addedSessionFolders = restoredAdded.filter(folder => !removed.some(removedFolder => extUri.isEqual(removedFolder, folder)));
		this._selectionPersisted = !!resolved && source === NewSessionWorkspacePreselectionSource.CheckedWorkspace && this._shouldPersistSelection();
		if (this._addedSessionFolders.length < restoredAdded.length) {
			this._persistAddedSessionFolders(restoredAdded);
		}
		if (this._addedSessionFolders.length) {
			void this._removeMissingAddedSessionFolders();
		}
		if (resolved) {
			this._noWorkspaceSelected = false;
			this._noWorkspaceUnpersisted = false;
			this._noWorkspaceAutomaticFallback = false;
		}
		this._watchSelectedGitHubInfo();
		this._preselectionSource = resolved ? source : NewSessionWorkspacePreselectionSource.None;
		this._selectionOrigin = resolved ? origin : WorkspaceSelectionOrigin.None;
	}

	/**
	 * Announces the restored selection again when its workspace resolves to other folders than when it was restored, so
	 * that the draft is in the workspace as it is. A workspace whose file is missing leaves its folder selected alone.
	 */
	private _reannounceRestoredSessionWorkspace(historyLoaded: boolean): void {
		const previous = this._restoredSessionWorkspaceFolders;
		const workspaceUri = this._selectedSessionWorkspaceUri;
		if (previous === undefined || !workspaceUri) {
			return;
		}
		// One of VS Code's recent workspace files that can no longer be read is no longer listed, rather than missing: it is
		// gone once VS Code's history loaded without it, and only not listed for now while it loads
		const listed = this._workspacesEnabled.get() && !!this.sessionWorkspacesService.getWorkspace(workspaceUri);
		if (!listed && !historyLoaded) {
			return;
		}
		const folders = this._getSelectedSessionWorkspaceFolders();
		if (listed && folders === previous) {
			return;
		}
		if (!listed || this.selectedSessionWorkspace?.missing) {
			// Its folder alone, until the workspace is known again
			this._pendingRestoredSessionWorkspaceUri = workspaceUri;
			this._selectedSessionWorkspaceUri = undefined;
			this._restoredSessionWorkspaceFolders = undefined;
			this._watchSelectedWorkspaceFile();
		} else {
			this._restoredSessionWorkspaceFolders = folders;
		}
		// As its workspace's folders change: the draft is replaced keeping its choices
		this._onDidChangeSelection.fire();
		this._onDidChangeSelectedWorkspaceFolders.fire(workspaceUri);
	}

	/** Selects the workspace restored with the selected folder once it is known, with that folder first and its file not missing. */
	private _resolvePendingRestoredSessionWorkspace(): void {
		const uri = this._pendingRestoredSessionWorkspaceUri;
		const workspace = uri && this._selectedFolderUri && this._workspacesEnabled.get() ? this.sessionWorkspacesService.getWorkspace(uri) : undefined;
		if (!uri || !workspace || workspace.missing || !this.uriIdentityService.extUri.isEqual(workspace.folders[0], this._selectedFolderUri)) {
			return;
		}
		this._pendingRestoredSessionWorkspaceUri = undefined;
		this._selectedSessionWorkspaceUri = uri;
		this._watchSelectedWorkspaceFile();
		this._restoredSessionWorkspaceFolders = this._getSelectedSessionWorkspaceFolders();
		this._forgetAddedFoldersOfSelectedWorkspace();
		// As its workspace's folders change: the draft is replaced keeping its choices
		this._onDidChangeSelection.fire();
		this._onDidChangeSelectedWorkspaceFolders.fire(uri);
	}

	/**
	 * Forgets the folders the user added that the selected workspace lists by now, which are its own, before its folders'
	 * change is announced: a workspace can list them once it is known or as its file is edited.
	 */
	private _forgetAddedFoldersOfSelectedWorkspace(): void {
		const folderUri = this._selectedFolderUri;
		const added = folderUri ? this._getAddedSessionFolders(folderUri, this._selectedSessionWorkspaceUri, this._addedSessionFolders) : this._addedSessionFolders;
		if (!this._isSameFolderList(added, this._addedSessionFolders)) {
			const previous = this._addedSessionFolders;
			this._addedSessionFolders = added;
			this._persistAddedSessionFolders(previous);
		}
	}

	private _getSelectedSessionWorkspaceFolders(): string {
		const workspace = this.selectedSessionWorkspace;
		return workspace?.missing ? 'missing' : workspace?.folders.map(folder => this.uriIdentityService.extUri.getComparisonKey(folder)).join('\n') ?? '';
	}

	private _watchSelectedGitHubInfo(): void {
		const store = new DisposableStore();
		this._gitHubInfoWatch.value = store;
		const observed = new Set<IObservable<IGitHubInfo | undefined>>();
		for (const workspace of this._getSelectedRepositoryWorkspaceCandidates()) {
			for (const folder of workspace.folders) {
				folder.gitRepository?.resolveGitHubInfo?.();
				const gitHubInfo = folder.gitRepository?.gitHubInfo;
				if (gitHubInfo && !observed.has(gitHubInfo)) {
					observed.add(gitHubInfo);
					store.add(autorun(reader => {
						gitHubInfo.read(reader);
						this._updateTriggerLabel();
					}));
				}
			}
		}
	}

	private _getSelectedRepositoryWorkspace(reader?: IReader): ISessionWorkspace | undefined {
		return this._getSelectedRepositoryWorkspaceCandidates().find(workspace => this._getRepositoryId(workspace, reader) !== undefined);
	}

	private _getSelectedRepositoryWorkspaceCandidates(): ISessionWorkspace[] {
		if (!this._selectedResolved || !this._selectedFolderUri) {
			return [];
		}
		return this._getRepositoryWorkspaceCandidates(this._selectedResolved);
	}

	private _getRepositoryIdForResolvedWorkspace(selection: IResolvedFolderWorkspace, reader?: IReader): string | undefined {
		for (const workspace of this._getRepositoryWorkspaceCandidates(selection)) {
			const repositoryId = this._getRepositoryId(workspace, reader);
			if (repositoryId) {
				return repositoryId;
			}
		}
		return undefined;
	}

	private _getRepositoryWorkspaceCandidates(selection: IResolvedFolderWorkspace): ISessionWorkspace[] {
		const folderUri = selection.workspace.folders[0]?.root;
		if (!folderUri) {
			return [selection.workspace];
		}
		const candidates = [selection.workspace];
		for (const provider of this.sessionsProvidersService.getProviders()) {
			if (provider.id === selection.providerId) {
				continue;
			}
			const workspace = provider.resolveWorkspace(folderUri);
			if (workspace?.group === SESSION_WORKSPACE_GROUP_LOCAL) {
				candidates.push(workspace);
			}
		}
		return candidates;
	}

	/**
	 * Iterate providers and return the first resolution of the folder URI.
	 * When `preferredProviderId` is given, that provider is tried first so a
	 * user's historical pick survives provider iteration order changes.
	 */
	private _resolveFolder(folderUri: URI, preferredProviderId?: string): IResolvedFolderWorkspace | undefined {
		if (preferredProviderId) {
			const preferred = this.sessionsProvidersService.getProvider(preferredProviderId);
			const workspace = preferred?.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: preferredProviderId, workspace };
			}
		}
		for (const provider of this.sessionsProvidersService.getProviders()) {
			const workspace = provider.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: provider.id, workspace };
			}
		}
		return undefined;
	}

	/**
	 * Executes a provider browse action referenced directly or by picker index.
	 */
	private async _executeBrowseAction(actionIndex: number | undefined, browseAction?: ISessionWorkspaceBrowseAction, options?: ISessionWorkspaceBrowseOptions): Promise<IBrowsedWorkspaceSelection | undefined> {
		const action = browseAction ?? (actionIndex !== undefined ? this._getAllBrowseActions()[actionIndex] : undefined);
		if (!action) {
			return undefined;
		}

		// Let the action-list widget hide before a browse action opens another picker.
		await Promise.resolve();
		if (options?.token.isCancellationRequested || action.providerId && !this._isWorkspaceProviderVisible(action.providerId)) {
			return undefined;
		}
		try {
			if (action === this._localBrowseAction) {
				const selection = await this._browseForLocalFolder();
				return selection ? { ...selection, action } : undefined;
			}
			const actionProvider = this.sessionsProvidersService.getProvider(action.providerId);
			const currentWorkspace = action.attachesContext && this._selectedFolderUri
				? (actionProvider?.resolveWorkspace(this._selectedFolderUri) ?? this._selectedResolved?.workspace)
				: (this._getSelectedRepositoryWorkspace() ?? this._selectedResolved?.workspace);
			const workspace = await action.run(currentWorkspace, options);
			return workspace && !options?.token.isCancellationRequested ? { workspace, providerId: action.providerId, action } : undefined;
		} catch {
			// browse action was cancelled or failed
		}
		return undefined;
	}

	/** Rechecks the selected folder before a draft becomes a persistent session. */
	async validateSelectedWorkspace(): Promise<boolean> {
		const folderUri = this._selectedFolderUri;
		// Keep the draft alive so the composer can restore its input after a rejected send.
		return !folderUri || this._validateLocalWorkspace(folderUri, false);
	}

	protected async _removeMissingLocalWorkspaces(): Promise<void> {
		await Promise.all(this._getRecentWorkspaces(true).map(({ workspace }) => {
			const folderUri = workspace.folders[0]?.root ?? workspace.uri;
			return this._localWorkspaceChecks.queue(async () => {
				if (folderUri.scheme === Schemas.file && this.fileService.hasProvider(folderUri)) {
					const error = await this._statLocalFolder(folderUri);
					if (error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND && !this._store.isDisposed) {
						this._removeRecentWorkspace(folderUri);
					}
				}
			});
		}));
	}

	private async _validateLocalWorkspace(folderUri: URI, removeMissingWorkspace = true): Promise<boolean> {
		if (folderUri.scheme === Schemas.file && this.fileService.hasProvider(folderUri)) {
			const generation = this._selectionGeneration;
			const error = await this._statLocalFolder(folderUri);
			if (generation !== this._selectionGeneration) {
				return false;
			}
			if (error && toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				await this.dialogService.info(
					localize('pathNotAccessibleTitle', "Could not access the path"),
					localize('pathNotAccessibleDetail', "Could not access '{0}': {1}", folderUri.fsPath, toErrorMessage(error)),
				);
				return false;
			}
			if (error) {
				if (removeMissingWorkspace) {
					this._removeRecentWorkspace(folderUri);
				}
				await this.dialogService.info(
					localize('pathNotExistTitle', "Path does not exist"),
					localize('pathNotExistDetail', "The path '{0}' does not exist on this computer.", folderUri.fsPath),
				);
				return false;
			}
		}
		return true;
	}

	/**
	 * The error reading a local folder, if any. Only a not-found error means the folder is gone. Others, such as a share
	 * that is offline or a permission error, may not last.
	 */
	private async _statLocalFolder(folderUri: URI): Promise<Error | undefined> {
		try {
			await this.fileService.stat(folderUri);
			return undefined;
		} catch (error) {
			return error;
		}
	}

	private async _canSelectWorkspace(folderUri: URI, providerId: string | undefined, attachesContext = false): Promise<boolean> {
		if (!await this._validateLocalWorkspace(folderUri)) {
			return false;
		}
		const environment = attachesContext ? undefined : this._getEnvironment();
		if (environment) {
			const provider = getEnvironmentWorkspaceProvider(environment, this.sessionsProvidersService.getProviders(), folderUri);
			if (!provider) {
				this.notificationService.warn(localize('workspacePicker.incompatibleEnvironment', "Choose a workspace available in {0}.", environment.label));
				return false;
			}
			if (environment.kind === 'container') {
				const available = await this.whenDevContainerWorkspaceAvailable(folderUri, provider.id);
				if (available !== true) {
					this.notificationService.warn(available === 'error'
						? localize('workspacePicker.containerCheckFailed', "Could not check Dev Container support. Try again or choose another environment.")
						: localize('workspacePicker.containerRequired', "Choose a folder with an available Dev Container configuration."));
					return false;
				}
			}
		}
		const canSelect = !this.options.canSelectWorkspace
			|| await this.options.canSelectWorkspace(folderUri, providerId);
		return canSelect && (!providerId || this._isWorkspaceProviderVisible(providerId));
	}

	/**
	 * Collects browse actions from all registered providers, scoped to the
	 * currently active tab when tabs are shown.
	 */
	protected _getAllBrowseActions(): ISessionWorkspaceBrowseAction[] {
		return this._getBrowseActions(this._getEnvironment()).filter(a =>
			(!this._isTabFiltered() || this._isGroupInActiveTab(a.group))
			&& (this._directPickerAttachesContext === undefined || Boolean(a.attachesContext) === this._directPickerAttachesContext)
		);
	}

	/**
	 * The browse actions for an environment: its providers', and the repository sources of local-capable providers,
	 * which resolve through it. On a remote host a repository is a folder, one it has or a clone, so a host that
	 * neither offers folders nor clones, such as an extension's host of jobs, gets none.
	 */
	private _getBrowseActions(environment: ISessionCreationEnvironment | undefined): ISessionWorkspaceBrowseAction[] {
		const providers = this.sessionsProvidersService.getProviders().filter(provider => this._isWorkspaceProviderVisible(provider.id)
			&& (!environment || environment.providerIds.includes(provider.id) || provider.supportsLocalWorkspaces));
		const all = providers.flatMap(p => p.browseActions);
		const hasLocalSupport = providers.some(provider => provider.supportsLocalWorkspaces
			&& (!environment || environment.providerIds.includes(provider.id)));
		if (hasLocalSupport) {
			all.unshift(this._localBrowseAction);
		}
		const isEnvironmentAction = (action: ISessionWorkspaceBrowseAction) => !!environment?.providerIds.includes(action.providerId);
		if (environment?.kind !== 'remote'
			|| all.some(action => action.group === SESSION_WORKSPACE_GROUP_REMOTE && isEnvironmentAction(action))
			|| providers.some(provider => environment.providerIds.includes(provider.id) && provider.cloneRepository && provider.canCloneRepository !== false)) {
			return all;
		}
		return all.filter(action => isEnvironmentAction(action) || action.group !== SESSION_WORKSPACE_GROUP_GITHUB || action.attachesContext === true);
	}

	/** Whether an environment offers a workspace to work in, so that working without one is not the only choice. */
	offersWorkspaces(environment: ISessionCreationEnvironment): boolean {
		return this._getBrowseActions(environment).some(action => action.attachesContext !== true);
	}

	private _isWorkspaceProviderVisible(providerId: string): boolean {
		const provider = this.sessionsProvidersService.getProvider(providerId);
		return provider?.supportsWorkspaceSelection !== false
			&& (!provider || !isAgentHostProvider(provider) || provider.isVisibleInEnvironmentPicker?.get() !== false);
	}

	private _getEnvironment(): ISessionCreationEnvironment | undefined {
		return this._directPickerAttachesContext === true ? undefined : this.options.environment?.get();
	}

	getEnvironmentWorkspace(environment: ISessionCreationEnvironment, reader?: IReader, preferredFolderUri?: URI): IResolvedFolderWorkspace | undefined {
		const resolve = (folderUri: URI): IResolvedFolderWorkspace | undefined => {
			const resolved = resolveEnvironmentWorkspace(environment, this.sessionsProvidersService.getProviders(), folderUri);
			if (!resolved || environment.kind === 'container' && this.getDevContainerWorkspaceAvailability(folderUri, resolved.provider.id) !== true) {
				return undefined;
			}
			return { providerId: resolved.provider.id, workspace: resolved.workspace };
		};
		const preferred = preferredFolderUri && resolve(preferredFolderUri);
		if (preferred) {
			return preferred;
		}
		if (!this._selectedFolderUri) {
			return undefined;
		}
		const direct = resolve(this._selectedFolderUri);
		if (direct) {
			return direct;
		}
		const repositoryId = this._getCurrentRepositoryId(reader);
		if (repositoryId) {
			for (const candidate of this._getRecentWorkspaces()) {
				for (const folder of candidate.workspace.folders) {
					const workspace = { ...candidate.workspace, folders: [folder] };
					if (this._getRepositoryIdForResolvedWorkspace({ providerId: candidate.providerId, workspace }, reader) === repositoryId) {
						const resolved = resolve(folder.root);
						if (resolved) {
							return resolved;
						}
					}
				}
			}
		}
		return undefined;
	}

	private _getWorkspaceIcon(workspace: ISessionWorkspace): ThemeIcon {
		const folderUri = workspace.folders[0]?.root;
		if (folderUri && this._isSelectedFolder(folderUri) && this._isNewWorktreeSelected()) {
			return WORKSPACE_PICKER_WORKTREE_ICON;
		}
		const presentationIcon = folderUri && this._getAllowedFolderIcon(this._getAllowedFolderPresentation(folderUri));
		if (presentationIcon) {
			return presentationIcon;
		}
		if (this._getEnvironment()?.kind === 'remote' && workspace.group === SESSION_WORKSPACE_GROUP_REMOTE && !workspace.isVirtualWorkspace) {
			return Codicon.folder;
		}
		if (workspace.group === SESSION_WORKSPACE_GROUP_LOCAL) {
			return Codicon.folder;
		}
		if (workspace.group === SESSION_WORKSPACE_GROUP_GITHUB) {
			return Codicon.repo;
		}
		return workspace.icon;
	}

	private _getTabGroup(group: string | undefined): string | undefined {
		return group === SESSION_WORKSPACE_GROUP_GITHUB
			? SESSION_WORKSPACE_GROUP_REMOTE
			: group;
	}

	private _isGroupInActiveTab(group: string | undefined): boolean {
		if (this._directPickerGroup !== undefined) {
			return group === this._directPickerGroup;
		}
		const availableTabs = this._getAvailableTabs();
		const activeTab = this._activeTab ?? (availableTabs.length === 1 ? availableTabs[0].id : undefined);
		return this._getTabGroup(group) === activeTab;
	}

	/**
	 * Opens a folder picker dialog and returns the chosen URI. The folder's
	 * provider is rediscovered later by the management service when the
	 * session is created — no provider quick-pick is needed here.
	 */
	private async _browseForLocalFolder(): Promise<IResolvedBrowseSelection | undefined> {
		const localProviders = this.sessionsProvidersService.getProviders().filter(p => p.supportsLocalWorkspaces);
		if (localProviders.length === 0) {
			return undefined;
		}

		const currentFolder = this._selectedFolderUri?.scheme === Schemas.file ? this._selectedFolderUri : undefined;
		const result = await this.fileDialogService.showOpenDialog({
			canSelectFolders: true,
			canSelectFiles: false,
			canSelectMany: false,
			defaultUri: currentFolder ? this.uriIdentityService.extUri.dirname(currentFolder) : undefined,
		});
		if (!result?.length) {
			return undefined;
		}

		// Resolve through any local provider so the returned ISessionWorkspace
		// carries a label/icon for the browse-action handshake; the actual
		// provider used to create the session is rediscovered at creation time.
		for (const provider of localProviders) {
			const workspace = provider.resolveWorkspace(result[0]);
			if (workspace) {
				return { workspace, providerId: provider.id };
			}
		}
		return undefined;
	}

	/** True when the picker is currently scoped to a single tab. */
	protected _isTabFiltered(): boolean {
		return this._directPickerGroup !== undefined;
	}

	private _getActivePickerGroup(): string | undefined {
		return this._directPickerGroup ?? (this._directPickerAttachesContext !== undefined ? this._activeTab : undefined);
	}

	/**
	 * Builds the picker items list from recent workspaces.
	 *
	 * Items are shown in a flat recency-sorted list (most recently used first)
	 * without source grouping. Own recents come first, followed by VS Code
	 * recent folders.
	 */
	protected _buildItems(): IActionListItem<IWorkspacePickerItem>[] {
		const restricted = this._buildRestrictedItems();
		if (restricted) {
			return restricted;
		}
		const items: IActionListItem<IWorkspacePickerItem>[] = [];
		const environment = this._getEnvironment();
		const hasEnvironmentPicker = !!environment || this.options.environmentPickerEnabled?.get() === true;
		const environmentItems: IActionListItem<IWorkspacePickerItem>[] = [];
		let checkingContainers = false;
		let failedContainerChecks = false;

		// Collect recent workspaces from picker storage across all providers
		const allProviders = this.sessionsProvidersService.getProviders().filter(provider => this._isWorkspaceProviderVisible(provider.id));
		const providerIds = new Set(allProviders.map(p => p.id));
		const availableTabs = this._getAvailableTabs();
		const activeGroup = this._activeTab ?? (availableTabs.length === 1 ? availableTabs[0].id : undefined);
		let workspaceGroupAction = this.options.getWorkspaceGroupAction?.(activeGroup);
		let workspaceGroupActionGroup = activeGroup;
		if (!workspaceGroupAction && activeGroup === undefined) {
			workspaceGroupAction = this.options.getWorkspaceGroupAction?.(SESSION_WORKSPACE_GROUP_GITHUB);
			workspaceGroupActionGroup = workspaceGroupAction ? SESSION_WORKSPACE_GROUP_GITHUB : undefined;
		}
		if (!workspaceGroupAction && activeGroup === SESSION_WORKSPACE_GROUP_REMOTE) {
			const gitHubGroupAction = this.options.getWorkspaceGroupAction?.(SESSION_WORKSPACE_GROUP_GITHUB);
			workspaceGroupAction = gitHubGroupAction ? { ...gitHubGroupAction, hideWorkspaceItems: false } : undefined;
			workspaceGroupActionGroup = workspaceGroupAction ? SESSION_WORKSPACE_GROUP_GITHUB : undefined;
		}
		const tabFilter = this._isTabFiltered()
			? (w: IResolvedFolderWorkspace) => this._isGroupInActiveTab(w.workspace.group)
			: undefined;
		const useRemoteSubmenu = !hasEnvironmentPicker && this._directPickerGroup === undefined;
		const remotePickerItem: { id: string; run?: () => void } = { id: 'workspacePicker.remote' };
		const remoteSubmenuActions: IAction[] = [];
		const remoteFilterItems: IActionListItem<IWorkspacePickerItem>[] = [];
		let devContainerActionIndex = 0;
		const setRemotePickerRun = (run: () => void): void => {
			remotePickerItem.run = run;
		};
		const createWorkspaceModeActions = (workspace: ISessionWorkspace, folderUri: URI, providerId: string, item: IWorkspacePickerItem): IAction[] | undefined => {
			if (environment || findDevContainerSample(folderUri)
				|| (workspace.group !== SESSION_WORKSPACE_GROUP_LOCAL && workspace.group !== SESSION_WORKSPACE_GROUP_REMOTE)
				|| this._isProviderUnavailable(providerId)
				|| !this._isDevContainerWorkspaceAvailable(folderUri, providerId)) {
				return undefined;
			}
			const usingDevContainer = !!this._selectedDevContainerFolderUri && this.uriIdentityService.extUri.isEqual(this._selectedDevContainerFolderUri, folderUri);
			const actionId = `workspacePicker.devContainer.${getSessionsTelemetryProviderId(providerId)}.${devContainerActionIndex++}`;
			const selectMode = (preferDevContainer: boolean): void => {
				item.preferDevContainer = preferDevContainer;
			};
			return [
				toAction({
					id: `${actionId}.host`,
					label: workspace.group === SESSION_WORKSPACE_GROUP_LOCAL
						? localize('workspacePicker.devContainer.local', "Use This Computer")
						: localize('workspacePicker.devContainer.remote', "Use Remote Host"),
					tooltip: '',
					checked: !usingDevContainer,
					run: () => selectMode(false),
				}),
				toAction({
					id: `${actionId}.container`,
					label: localize('workspacePicker.devContainer.use', "Use Dev Container"),
					tooltip: '',
					checked: usingDevContainer,
					run: () => selectMode(true),
				}),
			];
		};
		// Own recents first, then VS Code recents (merged and deduplicated by the service)
		const recentWorkspaces = this._directPickerAttachesContext === true
			? []
			: this._getRecentWorkspaces()
				.filter(w => providerIds.has(w.providerId))
				.filter(w => !tabFilter || tabFilter(w))
				.filter(w => !workspaceGroupAction?.hideWorkspaceItems || w.workspace.group !== workspaceGroupActionGroup)
				.filter(w => this._matchesWorkspaceFilter(w.workspace))
				.filter(({ workspace }) => {
					if (!environment) {
						return true;
					}
					const folderUri = workspace.folders[0]?.root;
					const provider = folderUri && getEnvironmentWorkspaceProvider(environment, allProviders, folderUri, false);
					if (!folderUri || !provider) {
						return false;
					}
					if (environment.kind !== 'container') {
						return true;
					}
					const available = this.getDevContainerWorkspaceAvailability(folderUri, provider.id);
					checkingContainers ||= available === undefined;
					failedContainerChecks ||= available === 'error';
					return available === true;
				});
		const getRepositoryId = (resolved: IResolvedFolderWorkspace) => this._workspaceFilter
			? this._getRepositoryId(resolved.workspace, undefined, false)
			: this._getRepositoryIdForResolvedWorkspace(resolved);
		const localRepositoryIds = new Set(recentWorkspaces
			.filter(({ workspace }) => workspace.group === SESSION_WORKSPACE_GROUP_LOCAL)
			.map(getRepositoryId)
			.filter(repositoryId => repositoryId !== undefined));

		const recentWorkspaceEntries = recentWorkspaces
			.map(resolved => ({
				...resolved,
				repositoryId: getRepositoryId(resolved),
			}))
			.filter(({ workspace, repositoryId }) =>
				workspace.group !== SESSION_WORKSPACE_GROUP_GITHUB
				|| !repositoryId
				|| !localRepositoryIds?.has(repositoryId))
			.slice(0, this._workspaceFilter ? undefined : MAX_NEW_PICKER_RECENT_WORKSPACES);
		type RecentWorkspaceEntry = (typeof recentWorkspaceEntries)[number];
		const isRepositoryEntry = ({ workspace }: RecentWorkspaceEntry) => ThemeIcon.isEqual(this._getWorkspaceIcon(workspace), Codicon.repo);
		const orderByWorkspaceKind = (entries: readonly RecentWorkspaceEntry[]) => [
			...entries.filter(entry => !isRepositoryEntry(entry)),
			...entries.filter(isRepositoryEntry),
		];
		const ownRecentEntries = recentWorkspaceEntries.filter(entry => !entry.isSessionWorkspace);
		// Workspaces list among the recent folders, most recently used first, where sessions work on this computer
		const sessionWorkspaceItems = this._directPickerAttachesContext !== true && (!environment || environment.kind === 'local')
			&& (activeGroup === undefined || activeGroup === SESSION_WORKSPACE_GROUP_LOCAL)
			? this._buildSessionWorkspaceItems(allProviders)
			: [];
		const recentFolderRows = ownRecentEntries.filter(entry => !isRepositoryEntry(entry)).map(entry => ({ kind: 'folder' as const, entry, recency: entry }));
		const recentRows: readonly ({ readonly kind: 'folder'; readonly entry: RecentWorkspaceEntry } | { readonly kind: 'workspace'; readonly workspaceItem: IActionListItem<IWorkspacePickerItem> })[] = [
			// A workspace used as recently as a folder, such as both by a version that did not record when, lists first, as
			// workspaces did before they listed with the folders
			...(sessionWorkspaceItems.length
				? [...sessionWorkspaceItems, ...recentFolderRows].sort((a, b) => compareWorkspaceRecency(a.recency, b.recency))
				: recentFolderRows),
			...ownRecentEntries.filter(isRepositoryEntry).map(entry => ({ kind: 'folder' as const, entry })),
			...orderByWorkspaceKind(recentWorkspaceEntries.filter(entry => entry.isSessionWorkspace)).map(entry => ({ kind: 'folder' as const, entry })),
		];

		let previousRecentWorkspaceIsRepository: boolean | undefined;
		for (const row of recentRows) {
			// Workspaces list with the folders, before the repositories
			if (row.kind === 'workspace') {
				previousRecentWorkspaceIsRepository = false;
				items.push(row.workspaceItem);
				continue;
			}
			const { workspace, providerId, repositoryId } = row.entry;
			const folderUri = workspace.folders[0]?.root;
			if (!folderUri) {
				continue;
			}
			const environmentProvider = environment && getEnvironmentWorkspaceProvider(environment, allProviders, folderUri, false);
			if (environment && !environmentProvider) {
				continue;
			}
			const icon = this._getWorkspaceIcon(workspace);
			const selected = this._isSelectedFolder(folderUri)
				|| (repositoryId !== undefined && repositoryId === this._getCurrentRepositoryId());
			const attached = this._additionalFolderSelections.has(this.uriIdentityService.extUri.getComparisonKey(folderUri))
				|| (repositoryId !== undefined && this._additionalRepositorySelections.has(repositoryId));
			const item: IWorkspacePickerItem = {
				id: `workspacePicker.workspace.${getOrSet(this._workspaceItemIds, this.uriIdentityService.extUri.getComparisonKey(folderUri), this._workspaceItemIds.size)}`,
				folderUri,
				providerId: environmentProvider ? environmentProvider.id : providerId,
				checked: selected || attached || undefined,
				preferDevContainer: environment?.kind === 'container' || !!findDevContainerSample(folderUri),
			};
			const modeActions = createWorkspaceModeActions(workspace, folderUri, providerId, item);
			const recentWorkspaceIsRepository = ThemeIcon.isEqual(icon, Codicon.repo);
			if (previousRecentWorkspaceIsRepository !== undefined && previousRecentWorkspaceIsRepository !== recentWorkspaceIsRepository) {
				items.push({ kind: ActionListItemKind.Separator, label: '' });
			}
			previousRecentWorkspaceIsRepository = recentWorkspaceIsRepository;
			const submenuActions = modeActions
				? [new SubmenuAction(
					`workspacePicker.devContainer.${getSessionsTelemetryProviderId(providerId)}.${devContainerActionIndex}.options`,
					'',
					modeActions,
				)]
				: undefined;
			items.push({
				kind: ActionListItemKind.Action,
				label: environmentProvider ? this._getWorkspaceLabel(workspace, environmentProvider.id) : workspace.label,
				description: workspace.description,
				group: { title: '', icon },
				disabled: this._isProviderUnavailable(providerId),
				item,
				submenuActions,
				onRemove: () => this._removeRecentWorkspace(folderUri),
			});
		}

		// Browse actions from all providers (filtered to the active tab)
		const remoteAgentHostsEnabled = this.configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId);
		const isEnvironmentFolderAction = (action: ISessionWorkspaceBrowseAction) => environment?.kind === 'remote'
			&& action.group === SESSION_WORKSPACE_GROUP_REMOTE
			&& environment.providerIds.includes(action.providerId);
		const allBrowseActions = this._getAllBrowseActions()
			.map((action, index) => ({ action, index }))
			.filter(({ action }) => remoteAgentHostsEnabled || action.group !== SESSION_WORKSPACE_GROUP_REMOTE)
			.filter(({ action }) => !workspaceGroupAction?.hideWorkspaceItems || action.group !== workspaceGroupActionGroup)
			.sort((a, b) => Number(isEnvironmentFolderAction(b.action)) - Number(isEnvironmentFolderAction(a.action)));
		// Remote providers with connection status — shown as dynamic rows in
		// the Remote tab or the unified picker.
		const remoteProviders = allProviders.filter(isAgentHostProvider).filter(p => p.connectionStatus !== undefined);
		const includeRemoteProviders = !hasEnvironmentPicker && remoteAgentHostsEnabled
			&& (activeGroup === undefined || activeGroup === SESSION_WORKSPACE_GROUP_REMOTE);
		if (items.length > 0 && (workspaceGroupAction || allBrowseActions.length > 0)) {
			items.push({ kind: ActionListItemKind.Separator, label: '' });
		}

		if (workspaceGroupAction) {
			items.push({
				kind: ActionListItemKind.Action,
				label: workspaceGroupAction.label,
				description: workspaceGroupAction.description,
				group: { title: '', icon: workspaceGroupAction.icon },
				item: { commandId: workspaceGroupAction.commandId },
			});
		}

		// Render each browse action individually. Within a tab, actions are
		// already constrained to a single category, so cross-provider
		// merging is no longer meaningful.
		let hasRepositoryAttachmentAction = false;
		allBrowseActions.forEach(({ action, index }) => {
			const isEnvironmentFolder = isEnvironmentFolderAction(action);
			const browseItems = hasEnvironmentPicker && action.group === SESSION_WORKSPACE_GROUP_REMOTE && !isEnvironmentFolder ? environmentItems : items;
			const actionIcon = isEnvironmentFolder || action === this._localBrowseAction
				? Codicon.folder
				: action.icon;
			const actionLabel = isEnvironmentFolder || action === this._localBrowseAction
				&& this._directPickerAttachesContext !== true
				? localize('workspacePicker.openFolder', "Open Folder...")
				: action.label.replace(/(?:\.\.\.|\u2026)$/, '');
			const isPromotedRemoteBrowseAction = useRemoteSubmenu && action.group === SESSION_WORKSPACE_GROUP_REMOTE;
			const itemLabel = isPromotedRemoteBrowseAction ? action.description || actionLabel : actionLabel;
			const actionProvider = action.providerId ? this.sessionsProvidersService.getProvider(action.providerId) : undefined;
			const redundantEnvironmentDescription = actionProvider && environment?.providerIds.includes(actionProvider.id) && action.description === actionProvider.label;
			const browseDescription = isPromotedRemoteBrowseAction && action.description ? actionLabel : redundantEnvironmentDescription ? undefined : action.description;
			const hostDescription = actionProvider && isAgentHostProvider(actionProvider) ? actionProvider.hostDescription?.get() : undefined;
			const itemDescription = hostDescription
				? redundantEnvironmentDescription ? hostDescription : localize('workspacePicker.browseHostDescription', "{0} · {1}", browseDescription ?? actionLabel, hostDescription)
				: browseDescription;
			const isUnavailable = this._isProviderUnavailable(action.providerId);
			const isRepositoryAction = action.group === SESSION_WORKSPACE_GROUP_GITHUB && action.attachesContext !== true;
			browseItems.push({
				kind: ActionListItemKind.Action,
				label: itemLabel,
				description: itemDescription,
				group: { title: '', icon: actionIcon },
				disabled: isUnavailable,
				item: { browseActionIndex: index },
			});
			// Under Open Folder..., where the picker lists workspaces
			if (action === this._localBrowseAction
				&& this._directPickerAttachesContext !== true
				&& (!environment || environment.kind === 'local')
				&& this._workspacesEnabled.get()) {
				browseItems.push({
					kind: ActionListItemKind.Action,
					label: localize('workspacePicker.openWorkspaceFile', "Open Workspace from File..."),
					group: { title: '', icon: DEFAULT_SESSION_WORKSPACE_ICON },
					disabled: isUnavailable,
					item: { opensWorkspaceFile: true },
				});
				// Where the window has the Workspace editor
				if (this.contextKeyService.contextMatchesRules(SESSION_WORKSPACE_EDITOR_WHEN)) {
					browseItems.push({
						kind: ActionListItemKind.Action,
						label: localize('workspacePicker.newWorkspace', "New Workspace..."),
						group: { title: '', icon: Codicon.emptyWindow },
						disabled: isUnavailable,
						item: { createsWorkspace: true },
					});
				}
			}
			const canAttachFolder = action === this._localBrowseAction
				&& !!this._selectedFolderUri
				&& this._getActivePickerGroup() === SESSION_WORKSPACE_GROUP_LOCAL
				&& (this._directPickerAttachesContext === true);
			const canAttachRepository = isRepositoryAction
				&& action.supportsContextAttachment === true
				&& !!this._selectedFolderUri
				&& this._isGroupInActiveTab(SESSION_WORKSPACE_GROUP_GITHUB)
				&& !hasRepositoryAttachmentAction;
			if (canAttachFolder || canAttachRepository) {
				hasRepositoryAttachmentAction ||= canAttachRepository;
				browseItems.push({
					kind: ActionListItemKind.Action,
					label: canAttachFolder
						? localize('workspacePicker.attachFolder', "Attach Folder")
						: localize('workspacePicker.attachRepository', "Attach Repository"),
					description: action.description,
					group: { title: '', icon: actionIcon },
					disabled: isUnavailable,
					item: { browseActionIndex: index, attachAsContext: true },
				});
			}
		});

		if (this._directPickerAttachesContext !== true
			&& (!environment || environment.providerIds.includes(LOCAL_AGENT_HOST_PROVIDER_ID) && environment.kind !== 'cloud')
			&& (!activeGroup || activeGroup === SESSION_WORKSPACE_GROUP_LOCAL)
			&& areDevContainerSamplesEnabled(this.configurationService)
			&& allProviders.some(provider => provider.id === LOCAL_AGENT_HOST_PROVIDER_ID && isAgentHostProvider(provider))) {
			const sampleItem: { folderUri?: URI; providerId: string; preferDevContainer: boolean } = {
				providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
				preferDevContainer: true,
			};
			const filterItems = devContainerSamples.map(sample => ({
				kind: ActionListItemKind.Action,
				label: sample.name,
				description: getDevContainerSampleUrl(sample),
				group: { title: '', icon: Codicon.remote },
				item: { folderUri: devContainerSampleUri(sample), providerId: LOCAL_AGENT_HOST_PROVIDER_ID, preferDevContainer: true },
			}));
			(hasEnvironmentPicker ? environmentItems : items).push({
				kind: ActionListItemKind.Action,
				label: localize('workspacePicker.devContainer.samples', "Dev Container Sample"),
				group: { title: '', icon: Codicon.remote },
				item: sampleItem,
				submenuActions: [new SubmenuAction('workspacePicker.devContainer.samples', '', devContainerSamples.map(sample => toAction({
					id: `workspacePicker.devContainer.sample.${sample.id}`,
					label: sample.name,
					tooltip: getDevContainerSampleUrl(sample),
					run: () => { sampleItem.folderUri = devContainerSampleUri(sample); },
				})))],
				filterItems,
				openSubmenuOnClick: true,
			});
		}

		if (environmentItems.length > 0) {
			if (items.length > 0 && items[items.length - 1].kind !== ActionListItemKind.Separator) {
				items.push({ kind: ActionListItemKind.Separator, label: '' });
			}
			items.push(...environmentItems);
		}

		// Inline "Manage" entries: dynamic remote provider rows + menu-contributed
		// actions filtered by the `sessionWorkspacePickerGroup` context key.
		const manageActions: IAction[] = [];
		if (includeRemoteProviders) {
			for (const provider of remoteProviders) {
				const status = provider.connectionStatus!.get();
				const statusDescription = getRemoteHostStatusDescription(provider, status);
				const action = toAction({
					id: `workspacePicker.remote.${getSessionsTelemetryProviderId(provider.id)}.${getOrSet(this._remoteItemIds, provider.id, this._remoteItemIds.size)}`,
					label: provider.label,
					tooltip: statusDescription,
					enabled: true,
					run: () => {
						this._hidePicker();
						this._showRemoteHostOptionsDelayed(provider);
					},
				});
				const extended = action as IWorkspacePickerAction;
				extended.ariaLabel = localize('workspacePicker.remoteAriaLabel', "{0}, {1}", provider.label, statusDescription);
				extended.icon = RemoteAgentHostConnectionStatus.isIncompatible(status)
					? Codicon.warning
					: Codicon.remote;
				const lastConnectionError = this.remoteAgentHostService.connections.find(connection => connection.address === provider.remoteAddress)?.lastConnectionError;
				extended.hoverContent = getStatusHover(status, provider.remoteAddress, lastConnectionError);
				if (provider.remoteAddress && provider.canRemove !== false) {
					extended.onRemove = async () => {
						await removeRemoteHost(provider, this.remoteAgentHostService, this.configurationService);
					};
				}
				if (useRemoteSubmenu) {
					const submenuAction = toAction({
						id: action.id,
						label: localize('workspacePicker.manageRemoteHost', "Manage {0}", action.label),
						tooltip: action.tooltip,
						enabled: action.enabled,
						run: () => setRemotePickerRun(() => action.run()),
					});
					Object.assign(submenuAction, {
						icon: extended.icon,
						hoverContent: extended.hoverContent,
						onRemove: extended.onRemove,
					});
					remoteSubmenuActions.push(submenuAction);
					remoteFilterItems.push({
						kind: ActionListItemKind.Action,
						label: submenuAction.label,
						description: submenuAction.tooltip || undefined,
						group: { title: '', icon: extended.icon },
						item: { run: () => action.run(), ariaLabel: extended.ariaLabel },
						onRemove: extended.onRemove,
					});
				} else {
					manageActions.push(action);
				}
			}
		}

		const menuContextKeyService = useRemoteSubmenu
			? this.contextKeyService.createOverlay([[SessionWorkspacePickerGroupContext.key, SESSION_WORKSPACE_GROUP_REMOTE]])
			: this.contextKeyService;
		const menuActions = hasEnvironmentPicker ? [] : this.menuService.getMenuActions(Menus.SessionWorkspaceManage, menuContextKeyService, { renderShortTitle: true });
		for (const [, actions] of menuActions) {
			for (const menuAction of actions) {
				if (menuAction instanceof MenuItemAction) {
					const icon = ThemeIcon.isThemeIcon(menuAction.item.icon) ? menuAction.item.icon : undefined;
					if (useRemoteSubmenu) {
						const submenuAction = toAction({
							id: menuAction.id,
							label: menuAction.label,
							tooltip: menuAction.tooltip,
							enabled: menuAction.enabled,
							run: () => setRemotePickerRun(() => menuAction.run()),
						});
						Object.assign(submenuAction, { icon });
						remoteSubmenuActions.push(submenuAction);
						remoteFilterItems.push({
							kind: ActionListItemKind.Action,
							label: submenuAction.label,
							description: submenuAction.tooltip || undefined,
							group: { title: '', icon },
							disabled: !submenuAction.enabled,
							item: { run: () => menuAction.run() },
						});
					} else {
						manageActions.push(Object.assign(menuAction, { icon }));
					}
				}
			}
		}

		if (remoteSubmenuActions.length > 0) {
			if (items.length > 0 && items[items.length - 1].kind !== ActionListItemKind.Separator) {
				items.push({ kind: ActionListItemKind.Separator, label: '' });
			}
			items.push({
				kind: ActionListItemKind.Action,
				label: localize('workspacePicker.remote', "Remote"),
				group: { title: '', icon: Codicon.remote },
				item: remotePickerItem,
				hover: { preserveVerticalPosition: true, alignToAnchorTop: true },
				submenuActions: [new SubmenuAction('workspacePicker.remote.options', '', remoteSubmenuActions)],
				filterItems: remoteFilterItems,
				openSubmenuOnClick: true,
				submenuOptions: {
					showFilter: true,
					filterPlaceholder: localize('workspacePicker.remoteFilter', "Search Remote"),
					filterAsCombobox: true,
					focusFilterOnOpen: true,
					minWidth: 180,
					hideDefaultKeybindingTooltip: true,
					stopToolbarPointerPropagation: true,
				},
			});
		}

		if (manageActions.length > 0) {
			if (items.length > 0 && items[items.length - 1].kind !== ActionListItemKind.Separator) {
				items.push({ kind: ActionListItemKind.Separator, label: '' });
			}
			for (const action of manageActions) {
				const extended = action as IWorkspacePickerAction;
				items.push({
					kind: ActionListItemKind.Action,
					label: action.label,
					description: extended.onRemove || extended.ariaLabel ? action.tooltip || undefined : undefined,
					group: { title: '', icon: extended.icon ?? Codicon.settingsGear },
					item: { run: () => action.run(), commandId: action.id, ariaLabel: extended.ariaLabel },
					onRemove: extended.onRemove,
				});
			}
		}

		if (items.length === 0 && this._getActivePickerGroup() === SESSION_WORKSPACE_GROUP_GITHUB) {
			items.push({
				kind: ActionListItemKind.Action,
				label: localize('workspacePicker.githubLoading', "GitHub repositories are still loading"),
				group: { title: '', icon: Codicon.loading },
				disabled: true,
				item: {},
			});
		}

		if (environment?.kind === 'container' && !items.some(item => item.item?.folderUri)) {
			items.unshift({
				kind: ActionListItemKind.Action,
				label: checkingContainers
					? localize('workspacePicker.checkingContainers', "Checking Dev Container Folders...")
					: failedContainerChecks
						? localize('workspacePicker.containerChecksFailed', "Could Not Check Dev Container Folders")
						: localize('workspacePicker.noContainerFolders', "No Compatible Dev Container Folders"),
				description: localize('workspacePicker.containerFoldersHint', "Open a folder with a Dev Container configuration, or choose another environment."),
				disabled: true,
				item: {},
			});
		}
		return this._withNewWorktreeItem(this._withNoWorkspaceItem(items));
	}

	/**
	 * Marks the selected choice with a check in front of each choice's own icon, as a picker of a few choices does, such as
	 * one restricted to a window's folders.
	 */
	/** Shows the items of a picker restricted to its allowed folders by their own icons, without a check mark on the selected one: its trigger shows which it is. */
	private _withItemIcons(items: IActionListItem<IWorkspacePickerItem>[]): IActionListItem<IWorkspacePickerItem>[] {
		return items.map(item => item.kind === ActionListItemKind.Action ? {
			...item,
			group: { ...item.group, title: item.group?.title ?? '', icon: item.group?.icon ?? Codicon.blank },
		} : item);
	}

	/** Puts New Worktree after `items`, when the composer offers it for the selected folder. */
	private _withNewWorktreeItem(items: IActionListItem<IWorkspacePickerItem>[]): IActionListItem<IWorkspacePickerItem>[] {
		const newWorktreeItem = this._getNewWorktreeItem();
		if (newWorktreeItem) {
			if (items.length) {
				items.push({ kind: ActionListItemKind.Separator, label: '' });
			}
			items.push(newWorktreeItem);
		}
		return items;
	}

	/** The New Worktree choice, when the composer offers it for the selected folder. */
	private _getNewWorktreeItem(): IActionListItem<IWorkspacePickerItem> | undefined {
		const newWorktree = this.options.newWorktree;
		const newWorktreeSelected = this._isNewWorktreeSelected();
		if (!newWorktree || this._directPickerAttachesContext === true || !this._selectedFolderUri || this.isNoWorkspaceSelected() || !newWorktree.isAvailable()) {
			return undefined;
		}
		return {
			kind: ActionListItemKind.Action,
			label: getNewWorktreeLabel(),
			description: undefined,
			ariaDescription: localize('workspacePicker.newWorktreeDescription', "Start the session in a new worktree of the selected folder."),
			group: { title: '', icon: WORKSPACE_PICKER_WORKTREE_ICON },
			item: {
				id: 'workspacePicker.newWorktree',
				checked: newWorktreeSelected || undefined,
				run: () => {
					newWorktree.setSelected(true);
					this._updateTriggerLabel();
					this._onDidChangeSelection.fire();
				},
			},
		};
	}

	/** Puts the No Workspace choice before `items`, when the composer offers one. */
	private _withNoWorkspaceItem(items: IActionListItem<IWorkspacePickerItem>[]): IActionListItem<IWorkspacePickerItem>[] {
		const noWorkspaceOption = this._getNoWorkspaceOption();
		const hideNoWorkspaceOption = this._activeTriggerElement
			? this._triggerOptions.get(this._activeTriggerElement)?.hideNoWorkspaceOption === true
			: false;
		if (!noWorkspaceOption || this._directPickerAttachesContext === true || hideNoWorkspaceOption) {
			return items;
		}

		const noWorkspaceAriaDescription = localize('workspacePicker.noFolderDescription', "Start the session in a temporary directory.");
		const noWorkspace: IActionListItem<IWorkspacePickerItem> = {
			kind: ActionListItemKind.Action,
			label: this._getNoWorkspaceLabel(),
			description: undefined,
			ariaDescription: noWorkspaceAriaDescription,
			group: { title: '', icon: getNoWorkspaceChoicePresentation(undefined).icon },
			item: {
				id: 'workspacePicker.chat',
				checked: noWorkspaceOption.isSelected || undefined,
				run: noWorkspaceOption.submenuActions?.length ? undefined : () => {
					noWorkspaceOption.select();
					this._updateTriggerLabel();
					this._onDidChangeSelection.fire();
				},
			},
			submenuActions: noWorkspaceOption.submenuActions ? [...noWorkspaceOption.submenuActions] : undefined,
			openSubmenuOnClick: !!noWorkspaceOption.submenuActions?.length,
			hover: noWorkspaceOption.submenuActions?.length
				? { preserveVerticalPosition: true, alignToAnchorTop: true }
				: undefined,
		};
		return items.length > 0
			? [noWorkspace, { kind: ActionListItemKind.Separator, label: '' }, ...items]
			: [noWorkspace, ...items];
	}

	protected _getNoWorkspaceOption(): IWorkspacePickerNoWorkspaceOption | undefined {
		return this.options.getNoWorkspaceOption?.();
	}

	protected _getNoWorkspaceLabel(): string {
		return getNoWorkspaceChoicePresentation(undefined).label;
	}

	private _getSelectedNoWorkspaceLabel(): string {
		return this._getNoWorkspaceOption()?.selectedLabel ?? this._getNoWorkspaceLabel();
	}

	getEnvironmentActions(environment: ISessionCreationEnvironment): IAction[] {
		const provider = environment.kind === 'remote' && this.sessionsProvidersService.getProvider(environment.providerIds[0]);
		return provider && isAgentHostProvider(provider) ? [toAction({
			id: `environmentPicker.manage.${getSessionsTelemetryProviderId(provider.id)}`,
			label: localize('workspacePicker.manageRemoteHost', "Manage {0}", provider.label),
			run: () => {
				this.actionWidgetService.hide();
				this._showRemoteHostOptionsDelayed(provider);
			},
		})] : [];
	}

	private _showRemoteHostOptionsDelayed(provider: IAgentHostSessionsProvider): void {
		// Defer one tick so the action widget fully tears down (focus/DOM cleanup)
		// before the QuickPick opens and claims focus.
		const timeout = setTimeout(() => {
			this.instantiationService.invokeFunction(accessor => showRemoteHostOptions(accessor, provider));
		}, 1);
		this._renderDisposables.add({ dispose: () => clearTimeout(timeout) });
	}

	protected _updateTriggerLabel(): void {
		for (const trigger of this._triggerElements) {
			this._renderTriggerLabel(trigger);
		}
	}

	refreshTriggerLabel(): void {
		this._updateTriggerLabel();
	}

	protected _renderTriggerLabel(trigger: HTMLElement): void {
		const options = this._triggerOptions.get(trigger);
		const contents = this._triggerContents.get(trigger);
		if (!contents) {
			return;
		}
		if (options) {
			const reflectsWorkspace = options.reflectsWorkspace === true;
			this._resolveSelectedAllowedFolder();
			const noWorkspaceSelected = reflectsWorkspace && this._getNoWorkspaceOption()?.isSelected === true;
			const workspace = noWorkspaceSelected ? undefined : this._selectedResolved?.workspace;
			// Restricted to its allowed folders, it has no No Workspace to clear to
			const clearable = reflectsWorkspace && options.clearable?.get() === true && !this._getAllowedFolders();
			const canClear = clearable && workspace !== undefined;
			const readOnly = reflectsWorkspace && this._isReadOnly();
			contents.slot.classList.toggle('workspace-clearable', canClear);
			if (contents.clearButton) {
				contents.clearButton.element.hidden = !canClear;
			}
			const isSelectedCategory = options.attachesContext !== true
				&& options.group !== undefined
				&& options.group === workspace?.group;
			const contextCount = options.group && options.attachesContext
				? Math.max(
					this._contextSelections.get(`${options.group}:context`)?.length ?? 0,
					options.group === SESSION_WORKSPACE_GROUP_GITHUB
						? this._attachedContext.filter(attachment => attachment.id.startsWith('github-context:')).length
						: 0,
				)
				: 0;
			const additionalWorkspaceCount = options.attachesContext !== true && (reflectsWorkspace || isSelectedCategory)
				? this._additionalFolderSelections.size + this._additionalRepositorySelections.size
				: 0;
			const badgeCount = Math.max(contextCount, additionalWorkspaceCount);
			const repositoryWorkspace = this._getSelectedRepositoryWorkspace();
			const relatedGitHubInfo = options.group === SESSION_WORKSPACE_GROUP_GITHUB && options.attachesContext === false
				? repositoryWorkspace?.folders.map(folder => folder.gitRepository?.gitHubInfo.get()).find(info => info !== undefined)
				: undefined;
			const hideForSelectedWorkspace = workspace !== undefined
				&& options.hideWhenWorkspaceSelected === true
				&& options.group !== workspace.group;
			const hideForMissingWorkspace = workspace === undefined && options.hideWhenNoWorkspaceSelected === true;
			const hideForMissingGitHubRepository = options.hideWhenNoGitHubRepository === true
				&& this._getCurrentRepositoryId() === undefined;
			contents.slot.toggleAttribute('hidden', hideForSelectedWorkspace || hideForMissingWorkspace || hideForMissingGitHubRepository);
			trigger.classList.toggle('selected', noWorkspaceSelected || (reflectsWorkspace && workspace !== undefined) || isSelectedCategory || badgeCount > 0 || relatedGitHubInfo !== undefined);
			const chip = reflectsWorkspace && workspace ? this._getSessionWorkspaceChip() ?? this._getLocationChip(workspace, this._selectedResolved?.providerId) : undefined;
			const workspaceIcon = chip?.icon ?? (workspace ? this._getWorkspaceIcon(workspace) : undefined);
			const icon = noWorkspaceSelected
				? getNoWorkspaceChoicePresentation(undefined).icon
				: (reflectsWorkspace ? workspaceIcon : undefined)
				?? (relatedGitHubInfo ? Codicon.repo : (isSelectedCategory && workspace ? workspaceIcon : options.icon));
			if (!icon || (options.hideIconWhenAttached === true && badgeCount > 0)) {
				contents.icon?.remove();
				contents.icon = undefined;
			} else {
				if (!contents.icon) {
					contents.icon = renderIcon(icon);
					trigger.prepend(contents.icon);
				}
				contents.icon.className = ThemeIcon.asClassName(icon);
			}
			const emptyLabel = reflectsWorkspace && (clearable || this.options.environment?.get())
				? localize('workspacePicker.chooseWorkspace', "Choose Workspace")
				: options.label;
			const label = noWorkspaceSelected
				? this._getSelectedNoWorkspaceLabel()
				: (reflectsWorkspace && workspace
					? this._getWorkspaceLabel(workspace, this._selectedResolved?.providerId)
					: undefined)
				?? (relatedGitHubInfo ? `${relatedGitHubInfo.owner}/${relatedGitHubInfo.repo}` : (isSelectedCategory && workspace ? this._getWorkspaceLabel(workspace, this._selectedResolved?.providerId) : emptyLabel));
			trigger.setAttribute('aria-label', badgeCount > 0
				? localize('workspacePicker.attachedContextCountAriaLabel', "{0}, {1} attached", options.ariaLabel, badgeCount)
				: readOnly && workspace && label
					? localize('workspacePicker.windowFolderAriaLabel', "New session in this window's folder {0}", label)
					: label && label !== emptyLabel
						? localize('workspacePicker.categorySelectionAriaLabel', "{0}: {1}", options.label ?? options.ariaLabel, label)
						: options.ariaLabel);
			if (chip && badgeCount === 0) {
				// What it is, a folder, a worktree or New Worktree, by name for screen readers
				trigger.setAttribute('aria-label', chip.description);
			}
			if (reflectsWorkspace) {
				this._setTriggerReadOnly(trigger, readOnly);
			}
			const shownLabel = chip ? chip.label : label;
			if (shownLabel) {
				contents.label ??= dom.append(trigger, dom.$('span.sessions-chat-dropdown-label'));
				contents.label.textContent = shownLabel;
			} else {
				contents.label?.remove();
				contents.label = undefined;
			}
			if (badgeCount > 0) {
				contents.badge ??= new CountBadge(trigger, { count: badgeCount }, defaultCountBadgeStyles);
				contents.badge.setCount(badgeCount);
			} else {
				contents.badge?.dispose();
				contents.badge = undefined;
			}
			if (readOnly) {
				contents.chevron?.remove();
				contents.chevron = undefined;
				return;
			}
			if (!contents.chevron) {
				contents.chevron = renderIcon(Codicon.chevronDownCompact);
				contents.chevron.classList.add('sessions-chat-dropdown-chevron');
				contents.chevron.setAttribute('aria-hidden', 'true');
			}
			trigger.append(contents.chevron);
			return;
		}

		dom.clearNode(trigger);
		const noWorkspaceSelected = this._getNoWorkspaceOption()?.isSelected === true;
		const workspace = noWorkspaceSelected ? undefined : this._selectedResolved?.workspace;
		const label = noWorkspaceSelected
			? this._getSelectedNoWorkspaceLabel()
			: workspace ? this._getWorkspaceLabel(workspace, this._selectedResolved?.providerId) : localize('pickWorkspace', "workspace");
		const icon = noWorkspaceSelected ? Codicon.commentDiscussion : workspace?.icon ?? DEFAULT_SESSION_WORKSPACE_ICON;

		const readOnly = this._isReadOnly();
		trigger.setAttribute('aria-label', noWorkspaceSelected
			? localize('workspacePicker.noWorkspaceSelectedAriaLabel', "New session with no workspace")
			: workspace
				? readOnly
					? localize('workspacePicker.windowFolderAriaLabel', "New session in this window's folder {0}", label)
					: localize('workspacePicker.selectedAriaLabel', "New session in {0}", label)
				: localize('workspacePicker.pickAriaLabel', "Start by picking a workspace"));
		this._setTriggerReadOnly(trigger, readOnly);

		contents.icon = dom.append(trigger, renderIcon(icon));
		contents.label = dom.append(trigger, dom.$('span.sessions-chat-dropdown-label'));
		contents.label.textContent = label;
		if (!readOnly) {
			dom.append(trigger, renderIcon(Codicon.chevronDownCompact)).classList.add('sessions-chat-dropdown-chevron');
		}
	}

	/** Shows whether `trigger` is read-only; a trigger that never was keeps no `aria-disabled`, as a picker offering any workspace. */
	private _setTriggerReadOnly(trigger: HTMLElement, readOnly: boolean): void {
		if (readOnly || trigger.hasAttribute('aria-disabled')) {
			trigger.setAttribute('aria-disabled', String(readOnly));
		}
		trigger.setAttribute('aria-haspopup', readOnly ? 'false' : 'listbox');
		trigger.classList.toggle('read-only', readOnly);
	}

	private _getWorkspaceLabel(workspace: ISessionWorkspace, providerId: string | undefined): string {
		const folderUri = workspace.folders[0]?.root;
		const label = (folderUri && this._getAllowedFolderPresentation(folderUri)?.label) || this._getFolderWorkspaceLabel(workspace, providerId);
		return folderUri && this._isNewWorktreeSelected() && this._isSelectedFolder(folderUri)
			? localize('workspacePicker.newWorktree.label', "{0} - New Worktree", label)
			: label;
	}

	private _getFolderWorkspaceLabel(workspace: ISessionWorkspace, providerId: string | undefined): string {
		const environment = this.options.environment?.get();
		if (environment && providerId && environment.providerIds.includes(providerId) && !workspace.isVirtualWorkspace) {
			return workspace.folders[0]?.name ?? workspace.label;
		}
		return !this.options.environment?.get() && this._selectedDevContainerFolderUri && this.uriIdentityService.extUri.isEqual(this._selectedDevContainerFolderUri, workspace.folders[0]?.root)
			? localize('workspacePicker.devContainer.label', "{0} - Dev Container", workspace.label)
			: workspace.label;
	}

	private _isDevContainerWorkspaceAvailable(folderUri: URI, providerId: string): boolean {
		return this.getDevContainerWorkspaceAvailability(folderUri, providerId) === true;
	}

	async whenDevContainerWorkspaceAvailable(folderUri: URI, providerId: string): Promise<boolean | 'error'> {
		const provider = this._getDevContainerProvider(folderUri, providerId);
		if (!provider) {
			return false;
		}
		const key = `${provider.id}:${this.uriIdentityService.extUri.getComparisonKey(folderUri)}`;
		if (this._devContainerAvailability.get(key) === 'error') {
			this._devContainerAvailability.delete(key);
		}
		const available = this.getDevContainerWorkspaceAvailability(folderUri, provider.id);
		return available ?? await this._devContainerAvailability.get(key) ?? false;
	}

	private _getDevContainerProvider(folderUri: URI, providerId: string): IAgentHostSessionsProvider | undefined {
		let provider = this.sessionsProvidersService.getProvider(providerId);
		if (!provider || !isAgentHostProvider(provider) || !provider.isDevContainerWorkspaceAvailable) {
			provider = this.sessionsProvidersService.getProviders().find(candidate =>
				isAgentHostProvider(candidate)
				&& !!candidate.isDevContainerWorkspaceAvailable
				&& candidate.resolveWorkspace(folderUri)?.group === SESSION_WORKSPACE_GROUP_LOCAL
			);
		}
		return provider && isAgentHostProvider(provider) && provider.isDevContainerWorkspaceAvailable ? provider : undefined;
	}

	getDevContainerWorkspaceAvailability(folderUri: URI, providerId: string): boolean | 'error' | undefined {
		const provider = this._getDevContainerProvider(folderUri, providerId);
		if (!provider) {
			return false;
		}
		const key = `${provider.id}:${this.uriIdentityService.extUri.getComparisonKey(folderUri)}`;
		const cached = this._devContainerAvailability.get(key);
		if (typeof cached === 'boolean' || cached === 'error') {
			return cached;
		}
		if (cached) {
			return undefined;
		}
		const availability = this._devContainerAvailabilityLimiter.queue(() => provider.isDevContainerWorkspaceAvailable!(folderUri))
			.catch(error => {
				onUnexpectedError(error);
				return 'error' as const;
			});
		this._devContainerAvailability.set(key, availability);
		void availability.then(available => {
			if (this._devContainerAvailability.get(key) !== availability) {
				return;
			}
			this._devContainerAvailability.set(key, available);
			this._onDidChangeDevContainerAvailability.fire();
			this._devContainerAvailabilityRefresh.schedule();
		});
		return undefined;
	}

	private _clearDevContainerAvailability(refreshVisiblePicker = false): void {
		this._devContainerAvailability.clear();
		this._devContainerAvailabilityLimiter.clear();
		this._devContainerAvailabilityRefresh.cancel();
		this._onDidChangeDevContainerAvailability.fire();
		if (refreshVisiblePicker) {
			this._devContainerAvailabilityRefresh.schedule();
		}
	}

	/**
	 * Returns whether the given provider is a remote that is currently unavailable
	 * (incompatible, or disconnected/still connecting without on-demand connect).
	 * Returns false for providers without connection status (e.g. local providers).
	 */
	protected _isProviderUnavailable(providerId: string): boolean {
		const provider = this.sessionsProvidersService.getProvider(providerId);
		if (!provider || !isAgentHostProvider(provider) || !provider.connectionStatus) {
			return false;
		}
		const connectionStatus = provider.connectionStatus.get();
		return !isAgentHostEnvironmentAvailable(provider)
			|| RemoteAgentHostConnectionStatus.isIncompatible(connectionStatus)
			|| (!RemoteAgentHostConnectionStatus.isConnected(connectionStatus) && !provider.canConnectOnDemand);
	}

	private async _connectProviderOnDemand(providerId: string): Promise<boolean> {
		const provider = this.sessionsProvidersService.getProvider(providerId);
		if (!provider || !isAgentHostProvider(provider) || !provider.connectionStatus) {
			return true;
		}
		const connectionStatus = provider.connectionStatus.get();
		if (RemoteAgentHostConnectionStatus.isConnected(connectionStatus)) {
			return true;
		}
		if (RemoteAgentHostConnectionStatus.isIncompatible(connectionStatus) || !provider.canConnectOnDemand || !provider.connect) {
			return false;
		}
		const initialMessage = localize('workspacePicker.connectingRemoteAgentHost', "Connecting to {0}...", provider.label);
		const handle = this.notificationService.notify({
			severity: Severity.Info,
			message: initialMessage,
			progress: { infinite: true },
		});
		status(initialMessage);
		const progressListener = provider.onDidReportConnectProgress?.(progress => {
			if (!provider.remoteAddress || progress.connectionKey === provider.remoteAddress) {
				handle.updateMessage(progress.message);
				status(progress.message);
			}
		});
		let connected = false;
		try {
			await provider.connect();
			connected = RemoteAgentHostConnectionStatus.isConnected(provider.connectionStatus.get());
		} catch {
		} finally {
			progressListener?.dispose();
			handle.close();
		}
		if (connected) {
			return true;
		}
		const message = localize('workspacePicker.connectRemoteAgentHostFailed', "Failed to connect to {0}.", provider.label);
		this.notificationService.error(message);
		status(message);
		return false;
	}

	protected _isSelectedFolder(folderUri: URI | undefined): boolean {
		if (this._getNoWorkspaceOption()?.isSelected || !this._selectedFolderUri || !folderUri) {
			return false;
		}
		return this.uriIdentityService.extUri.isEqual(this._selectedFolderUri, folderUri);
	}

	private _restoreSelectedWorkspace(): IRestoredWorkspaceSelection | undefined {
		if (!this._canRestoreWorkspace()) {
			return undefined;
		}

		// Try the checked entry first
		const checked = this._restoreCheckedWorkspace();
		if (checked && this._canRestoreProviderWorkspace(checked.providerId)) {
			return {
				resolved: checked,
				source: NewSessionWorkspacePreselectionSource.CheckedWorkspace,
				origin: WorkspaceSelectionOrigin.CheckedWorkspace,
				sessionWorkspaceUri: checked.sessionWorkspaceUri,
				addedSessionFolders: checked.addedSessionFolders,
			};
		}

		// Agents-owned recents are ordered before VS Code's general recents.
		try {
			for (const recent of this.recentWorkspacesService.getRecentWorkspaces()) {
				const folderUri = recent.workspace.folders[0]?.root;
				if (!folderUri || !this._canRestoreProviderWorkspace(recent.providerId) || isWorktreeWorkspaceUri(folderUri) || this._isProviderUnavailable(recent.providerId)) {
					continue;
				}
				return {
					resolved: recent,
					source: NewSessionWorkspacePreselectionSource.RecentWorkspace,
					origin: recent.source === 'agents' ? WorkspaceSelectionOrigin.AgentsRecent
						: recent.source === 'vscodeWorkspace' ? WorkspaceSelectionOrigin.VSCodeWorkspace : WorkspaceSelectionOrigin.VSCodeRecent,
				};
			}
			return undefined;
		} catch {
			return undefined;
		}
	}

	protected _resetAutomaticSelection(): void {
		this._selectionGeneration++;
		this._sessionRestoreGeneration++;
		this._userHasPicked = false;
		this._connectionStatusWatch.clear();
		this._applySelection(undefined);
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
		this._onDidSelectWorkspace.fire(undefined);
		this._sessionWorkspaceFallback?.refreshProviders();
		this._restoreAutomaticSelection();
	}

	/** Re-runs automatic selection and reports whether it changed synchronously. */
	refreshAutomaticSelection(): boolean {
		return this._restoreAutomaticSelection();
	}

	/** Waits for history and the latest session-workspace lookup and reports whether both completed successfully. */
	async whenWorkspaceRestored(token: CancellationToken): Promise<boolean> {
		if (!this._userHasPicked) {
			await waitForState(this.recentWorkspacesService.historyLoadState, state => state !== 'loading', undefined, token);
			while (!this._userHasPicked && this._sessionRestoreState.get()?.state === 'pending') {
				await waitForState(this._sessionRestoreState, state => state?.state !== 'pending', undefined, token);
			}
		}
		return this.recentWorkspacesService.historyLoadState.get() === 'loaded'
			&& this._sessionRestoreState.get()?.state === 'completed';
	}

	private _restoreAutomaticSelection(): boolean {
		if (this._userHasPicked || !this._canRestoreWorkspace()) {
			return false;
		}
		const restored = this._restoreSelectedWorkspace();
		if (!restored) {
			if (!this._selectedFolderUri || this._preselectionSource === NewSessionWorkspacePreselectionSource.ExistingSessions) {
				this._scheduleSessionWorkspaceRestore();
			}
			return false;
		}
		this._sessionRestoreGeneration++;
		if (this._isSelectedFolder(restored.resolved.workspace.folders[0]?.root)) {
			this._selectedResolved = restored.resolved;
			this._preselectionSource = restored.source;
			return false;
		}
		this._applySelection(restored.resolved, restored.source, restored.origin, restored.sessionWorkspaceUri, restored.addedSessionFolders);
		this._updateTriggerLabel();
		this._onDidChangeSelection.fire();
		this._onDidSelectWorkspace.fire(this._selectedFolderUri);
		this._watchForConnectionFailure(restored.resolved);
		return true;
	}

	private _scheduleSessionWorkspaceRestore(): void {
		if (!this._sessionWorkspaceFallback || this._userHasPicked || !this._canRestoreWorkspace()) {
			return;
		}
		const restoreGeneration = ++this._sessionRestoreGeneration;
		const selectionGeneration = this._selectionGeneration;
		this._sessionRestoreState.set({ generation: restoreGeneration, selectionGeneration, state: 'pending' }, undefined);
		void this._sessionWorkspaceFallback.findWorkspace().then(restored => {
			if (this._sessionRestoreState.get()?.generation === restoreGeneration) {
				this._sessionRestoreState.set({ generation: restoreGeneration, selectionGeneration, state: 'completed' }, undefined);
			}
			if (restoreGeneration !== this._sessionRestoreGeneration
				|| selectionGeneration !== this._selectionGeneration
				|| this._userHasPicked
				|| !this._canRestoreWorkspace()) {
				return;
			}
			if (this._restoreSelectedWorkspace()) {
				this._restoreAutomaticSelection();
				return;
			}
			if (!restored) {
				if (this._preselectionSource === NewSessionWorkspacePreselectionSource.ExistingSessions) {
					this._applySelection(undefined);
					this._updateTriggerLabel();
					this._onDidChangeSelection.fire();
					this._onDidSelectWorkspace.fire(undefined);
				}
				return;
			}
			const folderUri = restored.workspace.folders[0]?.root;
			if (this._isSelectedFolder(folderUri)) {
				this._selectedResolved = restored;
				this._preselectionSource = NewSessionWorkspacePreselectionSource.ExistingSessions;
				return;
			}
			this._applySelection(restored, NewSessionWorkspacePreselectionSource.ExistingSessions, WorkspaceSelectionOrigin.ExistingSessions);
			this._updateTriggerLabel();
			this._onDidChangeSelection.fire();
			this._onDidSelectWorkspace.fire(this._selectedFolderUri);
			this._watchForConnectionFailure(restored);
		}).catch(error => {
			if (this._sessionRestoreState.get()?.generation === restoreGeneration) {
				this._sessionRestoreState.set({ generation: restoreGeneration, selectionGeneration, state: 'error' }, undefined);
			}
			onUnexpectedError(error);
		});
	}

	private _canRestoreProviderWorkspace(providerId: string): boolean {
		return this._isWorkspaceProviderVisible(providerId)
			&& (!this.options.sessionWorkspaceProviderFilter || this.options.sessionWorkspaceProviderFilter(providerId));
	}

	private _canRestoreWorkspace(): boolean {
		// Restricted to its allowed folders, the picker selects only what its composer asks for or the user picks
		return !this._getAllowedFolders() && !this.isNoWorkspaceSelected() && (this.options.canRestoreWorkspace?.() ?? true);
	}

	/**
	 * The items of a picker restricted to its allowed folders ({@link IWorkspacePickerOptions.allowedFolders}): the folders,
	 * New Worktree and the worktrees, and No Workspace when offered, with no recent workspace and no browse action. Undefined for a picker that is not.
	 */
	protected _buildRestrictedItems(): IActionListItem<IWorkspacePickerItem>[] | undefined {
		const allowedFolders = this._getAllowedFolders();
		if (!allowedFolders) {
			return undefined;
		}
		this._resolveSelectedAllowedFolder();
		const folders = this._buildAllowedFolderItems(allowedFolders);
		if (!folders.some(folder => folder.kind)) {
			return this._withItemIcons(this._withNoWorkspaceItem(this._withNewWorktreeItem(folders.map(folder => folder.item))));
		}

		// The folder and New Worktree first, each with what it does below its name, as the Agents window's isolation picker
		// shows them; then the worktrees under Worktrees
		const sections = groupFolderLocations(folders.map(folder => ({ item: folder.item, kind: folder.kind ?? 'folder', current: folder.current })));
		const items: IActionListItem<IWorkspacePickerItem>[] = sections.filter(section => section.kind !== 'worktree').flatMap(section => section.items).map(item => ({ ...item, detail: getFolderLocationDetail() }));
		const newWorktreeItem = this._getNewWorktreeItem();
		if (newWorktreeItem) {
			items.push({ ...newWorktreeItem, detail: getNewWorktreeDetail() });
		}
		const worktrees = sections.find(section => section.kind === 'worktree');
		if (worktrees) {
			items.push({ kind: ActionListItemKind.Separator, label: worktrees.title }, ...worktrees.items);
		}
		return this._withItemIcons(this._withNoWorkspaceItem(items));
	}

	/** The folders the picker is restricted to; none restrict it. */
	protected _getAllowedFolders(): readonly URI[] | undefined {
		const allowedFolders = this.options.allowedFolders?.get();
		return allowedFolders?.length ? allowedFolders : undefined;
	}

	/** Whether `folderUri` is the default folder of the {@link IWorkspacePickerOptions.allowedWorkspace allowed workspace}, which selects that workspace. */
	private _isAllowedWorkspaceFolder(folderUri: URI): boolean {
		const allowedFolders = this._getAllowedFolders();
		return !!this.options.allowedWorkspace?.get() && !!allowedFolders && this.uriIdentityService.extUri.isEqual(allowedFolders[0], folderUri);
	}

	private _isAllowedFolder(folderUri: URI): boolean {
		const allowedFolders = this._getAllowedFolders();
		return !allowedFolders || allowedFolders.some(folder => this.uriIdentityService.extUri.isEqual(folder, folderUri));
	}

	/** Whether the picker only shows its one allowed folder, once selected, without offering any other choice, such as No Workspace. */
	protected _isReadOnly(): boolean {
		const allowedFolders = this._getAllowedFolders();
		return !!allowedFolders && allowedFolders.length <= 1 && !!this._selectedFolderUri && !this._getNoWorkspaceOption() && !this.options.newWorktree?.isAvailable();
	}

	/** The items of a picker restricted to its allowed folders, one for each folder a provider resolves, with each one's section. */
	private _buildAllowedFolderItems(allowedFolders: readonly URI[]): { readonly item: IActionListItem<IWorkspacePickerItem>; readonly kind: IAllowedFolderPresentation['kind']; readonly current: boolean }[] {
		const items: { readonly item: IActionListItem<IWorkspacePickerItem>; readonly kind: IAllowedFolderPresentation['kind']; readonly current: boolean }[] = [];
		const newWorktreeSelected = this._isNewWorktreeSelected();
		for (const folderUri of allowedFolders) {
			const resolved = this._resolveFolder(folderUri, this._isSelectedFolder(folderUri) ? this._selectedResolved?.providerId : undefined);
			if (!resolved) {
				continue;
			}
			const presentation = this.options.getAllowedFolderPresentation?.(folderUri);
			const current = !!presentation?.current;
			items.push({
				kind: presentation?.kind,
				current,
				item: {
					kind: ActionListItemKind.Action,
					label: presentation?.label ?? resolved.workspace.label,
					description: current
						? getCurrentFolderLocationDescription()
						: presentation?.label !== undefined ? presentation.description : resolved.workspace.description,
					group: { title: '', icon: this._getAllowedFolderIcon(presentation) ?? this._getWorkspaceIcon(resolved.workspace) },
					disabled: this._isProviderUnavailable(resolved.providerId),
					item: {
						id: `workspacePicker.workspace.${getOrSet(this._workspaceItemIds, this.uriIdentityService.extUri.getComparisonKey(folderUri), this._workspaceItemIds.size)}`,
						folderUri,
						providerId: resolved.providerId,
						checked: (!newWorktreeSelected && this._isSelectedFolder(folderUri)) || undefined,
						// Its accessible name says where the window's folder is now, which its check does not
						ariaLabel: current ? localize('workspacePicker.currentFolderAriaLabel', "{0}, {1}", presentation?.label ?? resolved.workspace.label, getCurrentFolderLocationDescription()) : undefined,
					},
				},
			});
		}
		return items;
	}

	/**
	 * How the picker shows `folderUri` while it is restricted to its allowed folders, such as a worktree of the window's folder;
	 * an unrestricted picker shows every workspace as it is, as the Agents window's does.
	 */
	private _getAllowedFolderPresentation(folderUri: URI): IAllowedFolderPresentation | undefined {
		return this._getAllowedFolders() ? this.options.getAllowedFolderPresentation?.(folderUri) : undefined;
	}

	/** The icon of an allowed folder as the picker shows it: a worktree's is the picker's worktree icon. */
	private _getAllowedFolderIcon(presentation: IAllowedFolderPresentation | undefined): ThemeIcon | undefined {
		return presentation?.kind === 'worktree' ? WORKSPACE_PICKER_WORKTREE_ICON : presentation?.icon;
	}

	/**
	 * The chip of a picker whose allowed folders are a window's folder and its worktrees (with a {@link IAllowedFolderPresentation.kind}):
	 * by its icon, a folder or a worktree, and its name, or New Worktree by that name, with what it is for screen readers and on hover.
	 */
	private _getLocationChip(workspace: ISessionWorkspace, providerId: string | undefined): { readonly icon: ThemeIcon; readonly label: string | undefined; readonly description: string } | undefined {
		const folderUri = workspace.folders[0]?.root;
		const presentation = folderUri && this._getAllowedFolders() ? this.options.getAllowedFolderPresentation?.(folderUri) : undefined;
		if (!folderUri || !presentation?.kind) {
			return undefined;
		}
		const name = presentation.label ?? this._getFolderWorkspaceLabel(workspace, providerId);
		if (this._isSelectedFolder(folderUri) && this._isNewWorktreeSelected()) {
			// A new worktree of the window's folder, also from one of its worktrees; with several folders, also one without a kind,
			// which shows as a folder, which one a worktree is of is not known, so it is named by the worktree itself
			const folders = presentation.kind === 'worktree' ? this._getAllowedFolders()?.filter(candidate => (this.options.getAllowedFolderPresentation?.(candidate)?.kind ?? 'folder') === 'folder') : undefined;
			const primary = folders?.length === 1 ? folders[0] : undefined;
			const primaryResolved = primary ? this._resolveFolder(primary) : undefined;
			const of = primary && primaryResolved ? this.options.getAllowedFolderPresentation?.(primary)?.label ?? this._getFolderWorkspaceLabel(primaryResolved.workspace, primaryResolved.providerId) : name;
			return { icon: WORKSPACE_PICKER_WORKTREE_ICON, label: getNewWorktreeLabel(), description: localize('workspacePicker.newWorktreeChipDescription', "New worktree of {0}", of) };
		}
		return presentation.kind === 'worktree'
			? { icon: WORKSPACE_PICKER_WORKTREE_ICON, label: name, description: localize('workspacePicker.worktreeChipDescription', "Worktree: {0}", name) }
			: { icon: presentation.icon ?? Codicon.folder, label: name, description: localize('workspacePicker.folderChipDescription', "Folder: {0}", name) };
	}

	/** What the chip of a picker restricted to a window's folder and its worktrees shows, by name: for its hover. */
	getSelectedLocationDescription(): string | undefined {
		const selected = this._getNoWorkspaceOption()?.isSelected ? undefined : this._selectedResolved;
		return selected && (this._getSessionWorkspaceChip() ?? this._getLocationChip(selected.workspace, selected.providerId))?.description;
	}

	/** The chip of the picked workspace: its name and icon, described by its folders. */
	private _getSessionWorkspaceChip(): { readonly icon: ThemeIcon; readonly label: string; readonly description: string } | undefined {
		const workspace = this.selectedSessionWorkspace;
		return workspace && {
			icon: getSessionWorkspaceIcon(workspace.icon),
			label: workspace.name,
			description: localize('workspacePicker.sessionWorkspace.chipDescription', "Workspace {0}: {1}", workspace.name, workspace.folders.map(folder => this.labelService.getUriLabel(folder, { noPrefix: true })).join(', ')),
		};
	}

	/**
	 * The allowed folder to select for `folderUri`: itself, unless no provider resolves it but it is where the window's folder
	 * is, by another form of its path such as /private/tmp of /tmp: then the allowed folder marked as there that resolves.
	 */
	private _canonicalAllowedFolder(folderUri: URI): URI {
		const allowedFolders = this._getAllowedFolders();
		if (!allowedFolders || this._resolveFolder(folderUri) || !this.options.getAllowedFolderPresentation?.(folderUri)?.current) {
			return folderUri;
		}
		return allowedFolders.find(candidate => this.options.getAllowedFolderPresentation?.(candidate)?.current && !!this._resolveFolder(candidate)) ?? folderUri;
	}

	/** Resolves the selected allowed folder that no provider resolved as it was selected, as it renders: the same folder, silently. */
	private _resolveSelectedAllowedFolder(): void {
		if (this._selectedFolderUri && !this._selectedResolved && !this._noWorkspaceSelected && this._getAllowedFolders()) {
			const resolved = this._resolveFolder(this._selectedFolderUri);
			if (resolved) {
				this._selectedResolved = resolved;
				this._watchSelectedGitHubInfo();
			}
		}
	}

	/**
	 * As the allowed folders or the providers change: the selected allowed folder that does not resolve is selected again by
	 * its canonical allowed folder ({@link _canonicalAllowedFolder}), as any selection is, with its events, once.
	 */
	private _reconcileSelectedAllowedFolder(): void {
		const selected = this._selectedFolderUri;
		if (!selected || this._selectedResolved || this._noWorkspaceSelected || !this._getAllowedFolders()) {
			return;
		}
		const canonical = this._canonicalAllowedFolder(selected);
		if (!this.uriIdentityService.extUri.isEqual(canonical, selected)) {
			this._selectFolder(canonical, true, undefined, false, this._preselectionSource, this._selectionOrigin);
		} else if (this._resolveFolder(selected)) {
			this._resolveSelectedAllowedFolder();
			this._updateTriggerLabel();
			this._onDidChangeSelection.fire();
		}
	}

	/** Whether the selected folder's session works in a new worktree of it. */
	private _isNewWorktreeSelected(): boolean {
		return !!this._selectedFolderUri && !this.isNoWorkspaceSelected() && !!this.options.newWorktree?.isAvailable() && this.options.newWorktree.isSelected();
	}

	/**
	 * Restore only the checked (previously selected) workspace if any
	 * provider can resolve its URI. The provider's connection status is
	 * intentionally NOT checked — we honor the user's explicit pick even
	 * if the remote is still connecting or currently disconnected. The
	 * trigger label reflects the connection state separately
	 * (spinner / grayed).
	 */
	private _restoreCheckedWorkspace(): IRecentWorkspace | undefined {
		try {
			return this.recentWorkspacesService.getRecentWorkspaces(false).find(recent => {
				const folderUri = recent.workspace.folders[0]?.root;
				return recent.checked && !!folderUri && !isWorktreeWorkspaceUri(folderUri);
			});
		} catch {
			return undefined;
		}
	}

	/**
	 * When restoring a workspace whose provider isn't currently Connected,
	 * watch the connection status. Fires `onDidSelectWorkspace(undefined)`
	 * (which the view pane converts to `unsetNewSession()`) if:
	 *   - the status transitions to Disconnected after we start watching, or
	 *   - the status is still not Connected after a short grace period.
	 *
	 * The grace period covers a race: provider state can transition synchronously
	 * inside provider registration before our autorun's first read, so we may
	 * never observe an explicit Disconnected transition. The timer ensures we
	 * eventually fall back instead of leaving the picker showing an unreachable
	 * remote with no session.
	 *
	 * Has no effect once the user makes an explicit pick (`_userHasPicked`).
	 */
	private _watchForConnectionFailure(resolved: IResolvedFolderWorkspace): void {
		const provider = this.sessionsProvidersService.getProvider(resolved.providerId);
		if (!provider || !isAgentHostProvider(provider) || !provider.connectionStatus) {
			return;
		}
		const connStatus = provider.connectionStatus;
		if (RemoteAgentHostConnectionStatus.isConnected(connStatus.get())) {
			return;
		}

		const folderUri = resolved.workspace.folders[0]?.root;
		if (!folderUri) {
			return;
		}

		const store = new DisposableStore();
		this._connectionStatusWatch.value = store;

		const fallback = () => {
			this._connectionStatusWatch.clear();
			if (!this._userHasPicked && this._isSelectedFolder(folderUri)) {
				this._selectedFolderUri = undefined;
				this._selectedResolved = undefined;
				this._preselectionSource = NewSessionWorkspacePreselectionSource.None;
				this._selectionOrigin = WorkspaceSelectionOrigin.None;
				this._updateTriggerLabel();
				this._onDidChangeSelection.fire();
				this._onDidSelectWorkspace.fire(undefined);
			}
		};

		let isFirstRun = true;
		store.add(autorun(reader => {
			const status = connStatus.read(reader);
			const isBusy = RemoteAgentHostConnectionStatus.isConnecting(status)
				|| RemoteAgentHostConnectionStatus.isReconnecting(status);
			if (RemoteAgentHostConnectionStatus.isConnected(status)) {
				this._connectionStatusWatch.clear();
			} else if (!isBusy && !isFirstRun) {
				fallback();
			}
			isFirstRun = false;
		}));

		// Safety net: if the connection hasn't succeeded by the grace period,
		// fall back. Catches the case where the provider's status flips before
		// our autorun subscribes (so we never observe a transition).
		disposableTimeout(() => {
			if (!RemoteAgentHostConnectionStatus.isConnected(connStatus.get())) {
				fallback();
			}
		}, RESTORE_CONNECT_GRACE_MS, store);
	}

	// -- Recent workspaces (sessions' own history) --

	protected _workspaceFilter = '';

	/**
	 * The rows of the user's workspaces, each selecting its default (first) folder, with actions to edit and remove the
	 * workspace, and when it was last used, to list them with the recent folders.
	 */
	private _buildSessionWorkspaceItems(providers: readonly { readonly id: string; readonly supportsLocalWorkspaces?: boolean }[]): { readonly kind: 'workspace'; readonly workspaceItem: IActionListItem<IWorkspacePickerItem>; readonly recency: IWorkspaceRecency }[] {
		if (!this._workspacesEnabled.get()) {
			return [];
		}
		const extUri = this.uriIdentityService.extUri;
		const selectedWorkspaceUri = this.selectedSessionWorkspace?.uri;
		const localProviderId = providers.find(provider => provider.supportsLocalWorkspaces)?.id;
		const recencies = this.sessionWorkspacesService.getRecencies();
		const rows: { readonly kind: 'workspace'; readonly workspaceItem: IActionListItem<IWorkspacePickerItem>; readonly recency: IWorkspaceRecency }[] = [];
		for (const workspace of this.sessionWorkspacesService.workspaces.get()) {
			const folderUri = workspace.folders[0];
			if (!folderUri || (this._workspaceFilter && !this._matchesSessionWorkspaceFilter(workspace))) {
				continue;
			}
			const providerId = this._resolveFolder(folderUri)?.providerId ?? localProviderId;
			if (!providerId) {
				continue;
			}
			// As Open Recent in an editor window tells a workspace from a folder
			const label = localize('workspacePicker.sessionWorkspace.label', "{0} (Workspace)", workspace.name);
			const description = workspace.missing
				? localize('workspacePicker.sessionWorkspace.missing', "Workspace file missing")
				: this._getSessionWorkspaceFoldersDescription(workspace);
			const id = `workspacePicker.sessionWorkspace.${getOrSet(this._workspaceItemIds, `workspace:${extUri.getComparisonKey(workspace.uri)}`, this._workspaceItemIds.size)}`;
			const ariaLabel = workspace.missing
				? localize('workspacePicker.sessionWorkspace.missingAriaLabel', "{0}, {1}, activate to open Edit Workspace", label, description)
				: localize('workspacePicker.sessionWorkspace.ariaLabel', "{0}, {1}", label, description);
			rows.push({
				kind: 'workspace',
				recency: recencies.get(workspace.uri) ?? {},
				workspaceItem: {
					kind: ActionListItemKind.Action,
					label,
					description,
					group: { title: '', icon: workspace.missing ? Codicon.warning : getSessionWorkspaceIcon(workspace.icon) },
					disabled: !workspace.missing && this._isProviderUnavailable(providerId),
					// A missing workspace cannot be picked: it opens for editing, to repair or remove it
					item: workspace.missing
						? { id, ariaLabel, run: () => void this._runSessionWorkspaceCommand(EDIT_SESSION_WORKSPACE_COMMAND_ID, workspace.uri) }
						: {
							id,
							folderUri,
							providerId,
							sessionWorkspaceUri: workspace.uri,
							ariaLabel,
							checked: (!!selectedWorkspaceUri && extUri.isEqual(selectedWorkspaceUri, workspace.uri)) || undefined,
						},
					toolbarActions: [
						// A missing workspace's file can't be opened: it is there to repair or remove; an editor window opens only
						// a workspace on this computer
						...(workspace.missing || workspace.uri.scheme !== Schemas.file ? [] : [toAction({
							id: 'workspacePicker.sessionWorkspace.openInEditor',
							label: localize('workspacePicker.sessionWorkspace.openInEditor', "Open in Editor Window"),
							class: ThemeIcon.asClassName(Codicon.window),
							run: () => this._runSessionWorkspaceCommand(OPEN_SESSION_WORKSPACE_IN_EDITOR_COMMAND_ID, workspace.uri),
						})]),
						toAction({
							id: 'workspacePicker.sessionWorkspace.edit',
							label: localize('workspacePicker.sessionWorkspace.edit', "Edit Workspace"),
							class: ThemeIcon.asClassName(Codicon.gear),
							run: () => this._runSessionWorkspaceCommand(EDIT_SESSION_WORKSPACE_COMMAND_ID, workspace.uri),
						}),
						toAction({
							id: 'workspacePicker.sessionWorkspace.remove',
							label: localize('workspacePicker.sessionWorkspace.remove', "Remove Workspace"),
							class: ThemeIcon.asClassName(Codicon.closeSmall),
							run: () => this._runSessionWorkspaceCommand(REMOVE_SESSION_WORKSPACE_COMMAND_ID, workspace.uri),
						}),
					],
					toolbarDialogActionIds: ['workspacePicker.sessionWorkspace.edit', 'workspacePicker.sessionWorkspace.remove'],
				},
			});
		}
		return rows;
	}

	private _matchesSessionWorkspaceFilter(workspace: IRecentSessionWorkspace): boolean {
		return workspace.name.toLocaleLowerCase().includes(this._workspaceFilter)
			|| workspace.folders.some(folder => basename(folder).toLocaleLowerCase().includes(this._workspaceFilter));
	}

	/** The folder names of a workspace, with their parent folder when two share a name. */
	private _getSessionWorkspaceFoldersDescription(workspace: IRecentSessionWorkspace): string {
		const names = workspace.folders.map(folder => basename(folder));
		return workspace.folders
			.map((folder, index) => names.indexOf(names[index]) !== names.lastIndexOf(names[index])
				? `${basename(dirname(folder))}/${names[index]}`
				: names[index])
			.join(', ');
	}

	private async _runSessionWorkspaceCommand(commandId: string, workspaceUri: URI): Promise<void> {
		this.actionWidgetService.hide();
		try {
			await this.commandService.executeCommand(commandId, workspaceUri, 'picker' satisfies SessionWorkspaceActionSource);
		} catch (error) {
			onUnexpectedError(error);
		}
	}

	protected _matchesWorkspaceFilter(workspace: ISessionWorkspace): boolean {
		return !this._workspaceFilter
			|| workspace.label.toLocaleLowerCase().includes(this._workspaceFilter)
			|| workspace.description?.toLocaleLowerCase().includes(this._workspaceFilter) === true;
	}

	protected _getRecentWorkspaces(includeOlder = this._workspaceFilter.length > 0): (IResolvedFolderWorkspace & IWorkspaceRecency)[] {
		const recentWorkspaces = (includeOlder
			? this.recentWorkspacesService.getWorkspaceCatalog(true)
			: this.recentWorkspacesService.getRecentWorkspaces(true, true))
			.filter(workspace => this._isWorkspaceProviderVisible(workspace.providerId));
		const seen = new Set(recentWorkspaces.map(({ workspace }) =>
			this.uriIdentityService.extUri.getComparisonKey(workspace.folders[0]?.root ?? workspace.uri)));
		const sessionWorkspaces = (this._sessionWorkspaceFallback?.getWorkspaces() ?? []).filter(({ workspace }) => {
			const key = this.uriIdentityService.extUri.getComparisonKey(workspace.folders[0]?.root ?? workspace.uri);
			if (seen.has(key)) {
				return false;
			}
			seen.add(key);
			return true;
		});
		return [...recentWorkspaces, ...sessionWorkspaces];
	}

	protected _removeRecentWorkspace(folderUri: URI): void {
		this.recentWorkspacesService.removeRecentWorkspace(folderUri, true);

		// Clear current selection if it was the removed workspace
		if (this._isSelectedFolder(folderUri)) {
			this.options.onUserSelection?.();
			this._hidePicker();
			this._selectedFolderUri = undefined;
			this._selectedResolved = undefined;
			this._preselectionSource = NewSessionWorkspacePreselectionSource.None;
			this._selectionOrigin = WorkspaceSelectionOrigin.None;
			this._updateTriggerLabel();
			this._onDidSelectWorkspace.fire(undefined);
		}
	}

}
