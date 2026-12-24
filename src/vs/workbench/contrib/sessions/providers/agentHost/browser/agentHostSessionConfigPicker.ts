/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/agentHostSessionConfigPicker.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { Gesture, EventType as TouchEventType } from '../../../../../../base/browser/touch.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ActionListItemKind, IActionListDelegate, IActionListItem, IActionListOptions } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { AnchorPosition } from '../../../../../../base/common/layout.js';
import { BaseActionViewItem, IActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { getDefaultHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Checkbox } from '../../../../../../base/browser/ui/toggle/toggle.js';
import { IAction, toAction } from '../../../../../../base/common/actions.js';
import { Delayer, raceCancellation, raceCancellationError, raceTimeout, SequencerByKey, timeout } from '../../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { isCancellationError, onUnexpectedError } from '../../../../../../base/common/errors.js';
import { combinedDisposable, Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { autorun, derived, IObservable, IReader, observableValue, waitForState } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import Severity from '../../../../../../base/common/severity.js';
import { equalsIgnoreCase } from '../../../../../../base/common/strings.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { IActionViewItemService, type IActionViewItemFactory } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, MenuItemAction, MenuRegistry, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { ISessionInputPickerVisibility } from '../../../common/sessionPickerVisibility.js';
import { FOCUS_NEW_SESSION_BRANCH_PICKER_COMMAND_ID, FOCUS_NEW_SESSION_WORKTREE_PICKER_COMMAND_ID } from '../../../common/sessionCommands.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { defaultCheckboxStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import type { ResolveSessionConfigResult, SessionConfigPropertySchema, SessionConfigSchema, SessionConfigValueItem } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { getSessionApprovalProperty, getSessionCheckoutBranchProperty, getSessionConfigPresentationKey, getSessionWorkspaceProperties, isSessionConfigWritable, readSessionIsolation, writeSessionIsolation } from '../../../../../../platform/agentHost/common/sessionConfigProperties.js';
import { IQuickInput, IQuickInputService, IQuickPickItem, QuickInputHideReason, QuickPickInput } from '../../../../../../platform/quickinput/common/quickInput.js';
import { ChatConfiguration, ChatPermissionLevel, isChatPermissionLevel } from '../../../../chat/common/constants.js';
import { maybeConfirmElevatedPermissionLevel } from '../../../../chat/common/chatPermissionWarnings.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../../../../chat/common/actions/chatContextKeys.js';
import { markOnboardingTarget } from '../../../../onboarding/browser/spotlight/onboardingTarget.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { type IChatInputPickerOptions } from '../../../../chat/browser/widget/input/chatInputPickerActionItem.js';
import { IChatInputPickerResponsiveState } from '../../../../chat/browser/widget/input/chatInputPickerResponsiveLayout.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../../services/sessions/browser/sessionsHostLayoutService.js';
import { getNewSessionRepositoryConfigGroup, Menus } from '../../../browser/menus.js';
import { DevContainerWorktreeEnabledSettingId, isDevContainerWorktreeEnabled } from '../../../common/devContainerAgentHostService.js';
import { BRANCH_PICKER_PULL_REQUESTS_SETTING } from '../../../common/chatConstants.js';
import { SessionIdContext, SessionProviderIdContext, IsPhoneLayoutContext, IsQuickChatSessionContext, NewSessionFolderPickerOffersNewWorktreeContext, SessionUsesExperimentalComposerLayoutContext } from '../../../common/contextkeys.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { reportNewChatPickerClosed } from '../../../browser/newChatPickerTelemetry.js';
import { NEW_WORKTREE_LABEL } from '../../../browser/chat/branchPicker.js';
import { observableSessionWorkspacesEnabled } from '../../../common/sessionConfig.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISessionChangesService } from '../../../../../services/sessions/common/sessionChangesService.js';
import { CHANGES_VIEW_ID } from '../../../common/changes.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { getFocusedSessionChatSource, IFocusedSessionHostService, InSessionHostScopeContext, ISessionChatSource, ISessionHost, ISessionHostService } from '../../../../../services/sessions/browser/sessionHost.js';
import { IChatPhoneInputPresenter } from '../../../../chat/browser/widget/input/chatPhoneInputPresenter.js';
import { createChatPhoneInputSessionContext } from '../../../browser/chatPhoneInputContext.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import type { ISessionsProvider } from '../../../common/sessionsProvider.js';
import { type IAgentHostSessionsProvider, isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID, REMOTE_AGENT_HOST_PROVIDER_RE } from '../../../common/agentHostSessionsProvider.js';
import { PermissionPicker } from '../../copilotChatSessions/browser/permissionPicker.js';
import { MobilePermissionPicker } from '../../copilotChatSessions/browser/mobilePermissionPicker.js';
import { isPhoneLayout } from '../../../../../browser/parts/sessions/mobileLayout.js';
import { showMobilePickerSheet, IMobilePickerSheetItem, IMobilePickerSheetSearchSource, MOBILE_PICKER_SHEET_CONFIRM } from '../../../browser/mobile/mobilePickerSheet.js';
import { AgentHostModePicker } from './agentHostModePicker.js';
import { MobileAgentHostModePicker } from './mobile/mobileAgentHostModePicker.js';
import { AgentHostPermissionPickerActionItem } from './agentHostPermissionPickerActionItem.js';
import { AgentHostPermissionPickerDelegate, isWellKnownModeSchema } from './agentHostPermissionPickerDelegate.js';
import { getSessionPullRequestUrl, SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID } from '../../../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { CheckoutOperationPreAction, checkoutOperationMeta, createBranchOperationMeta, isCheckoutOperationBranchConflictErrorData, isCheckoutOperationDirtyWorkingTreeErrorData } from '../../../../../../platform/agentHost/common/meta/agentCheckoutOperationMeta.js';
import { ProtocolError } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { AgentHostClaudePermissionModePicker } from './agentHostClaudePermissionModePicker.js';
import { AgentHostCodexApprovalsPicker } from './agentHostCodexApprovalsPicker.js';
import { getOrganizationDefaultApprovalLevel, isAutoApproveValuePolicyRestricted } from '../../../../chat/common/agentHostConfigPolicy.js';
import { getPermissionLevelBadge } from '../../../../chat/browser/agentSessions/agentHost/agentHostModePickerPresentation.js';
import { ensureSelectedBranchPickerItem, filterBranchPickerItems, getBranchPickerListOptions, IPinnedBranchGroup, takePinnedBranchItems } from '../../../../chat/browser/agentSessions/agentHost/agentHostBranchPicker.js';
import { type IChat, type ISessionChangeset, type ISessionChangesetOperation, UNCOMMITTED_CHANGES_CHANGESET_ID, ISession, SessionRepositoryKind } from '../../../../../services/sessions/common/session.js';
import { getSessionRepositoryName } from '../../../common/changesRepositories.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { IChatViewFactory } from '../../../browser/chatViewFactory.js';
import type { IConfigPickerItem, ISessionIsolationPickerPresentation } from '../../../browser/newSessionInputPresentation.js';
import { IGitHubService } from '../../../browser/github/githubService.js';
import { IGitHubPullRequestSummary } from '../../../common/github/types.js';
import { createPullRequestUrl } from '../../../common/github/utils.js';
import { appendPullRequestRows, getBranchPickerPullRequests, getPickedPullRequest, rememberPullRequestLabel, setCheckedOutPullRequest } from './agentHostBranchPullRequests.js';

const ExperimentalSessionComposerLayout = SessionUsesExperimentalComposerLayoutContext;
const LegacySessionComposerLayout = SessionUsesExperimentalComposerLayoutContext.negate();
const IsActiveSessionRemoteAgentHost = ContextKeyExpr.regex(SessionProviderIdContext.key, REMOTE_AGENT_HOST_PROVIDER_RE);
const IsActiveSessionLocalAgentHost = ContextKeyExpr.equals(SessionProviderIdContext.key, LOCAL_AGENT_HOST_PROVIDER_ID);
const AGENT_HOST_SESSION_CONFIG_PICKER_ID_PREFIX = 'sessions.agentHost.sessionConfigPicker';
const PICKER_OPEN_ATTRIBUTE = 'data-picker-open';
const MOBILE_BRANCH_PICKER_RESULT_LIMIT = 25;
const repositoryConfigSequencer = new SequencerByKey<string>();
const CREATE_BRANCH_ACTION_ID = 'create-branch';
const CREATE_BRANCH_LABEL = localize('agentHostSessionConfig.createBranch', "Create New Branch...");
const CREATE_BRANCH_FROM_LABEL = localize('agentHostSessionConfig.createBranchFrom', "Create New Branch From...");
/** How long a checkout in a repository other than the default waits for its changeset to offer Checkout. */
const REPOSITORY_CHECKOUT_TIMEOUT = 10_000;

function showActiveSessionModePicker(accessor: ServicesAccessor): void {
	const activeElement = dom.getActiveElement();
	const anchor = dom.isHTMLElement(activeElement) ? activeElement : dom.getActiveDocument().body;
	const picker = accessor.get(IInstantiationService).createInstance(
		isPhoneLayout(accessor.get(IWorkbenchLayoutService)) ? MobileAgentHostModePicker : AgentHostModePicker,
		getFocusedSessionChatSource(accessor.get(IFocusedSessionHostService)),
	);
	if (!picker.showPicker(anchor, () => picker.dispose())) {
		picker.dispose();
	}
}

/**
 * The isolation picker's value for worktree isolation of every Git folder: the
 * `worktree` isolation with the `all` {@link SessionConfigKey.WorktreeFolders}.
 */
const WORKTREE_FOR_ALL_FOLDERS_VALUE = 'worktree:allFolders';

export function getConfigIcon(property: string, value: unknown | undefined, hasUncommittedChanges = false): ThemeIcon | undefined {
	if (property === SessionConfigKey.Isolation) {
		if (value === 'folder' || value === 'workspace') {
			return Codicon.gitBranchCheckout;
		}
		if (value === 'worktree' || value === WORKTREE_FOR_ALL_FOLDERS_VALUE) {
			return Codicon.worktree;
		}
	}
	if (property === SessionConfigKey.Branch) {
		return hasUncommittedChanges
			? Codicon.gitBranchChanges
			: Codicon.gitBranch;
	}
	if (property === SessionConfigKey.AutoApprove) {
		if (value === 'autopilot') {
			return Codicon.rocket;
		}
		if (value === 'autoApprove') {
			return Codicon.warning;
		}
		if (value === 'assisted') {
			return Codicon.sparkle;
		}
		return Codicon.shield;
	}
	return undefined;
}

function formatUncommittedChanges(count: number): string {
	return count === 1
		? localize('agentHostSessionConfig.branchItemUncommittedSingular', "1 uncommitted file")
		: localize('agentHostSessionConfig.branchItemUncommittedPlural', "{0} uncommitted files", count);
}

/** Styles the badge of a row whose item has {@link IConfigPickerItem.secondaryBadge}. */
const SECONDARY_BADGE_CLASS = 'sessions-chat-config-secondary-badge';

function getBranchUncommittedChanges(branchName: string, repositoryBranchName: string | undefined, repositoryUncommittedChanges: number | undefined): number | undefined {
	return branchName === repositoryBranchName && (repositoryUncommittedChanges ?? 0) > 0
		? repositoryUncommittedChanges
		: undefined;
}

type CreateBranchSourceItem = IQuickPickItem & { value: string };

function toCreateBranchSourceItem(source: SessionConfigValueItem): CreateBranchSourceItem {
	return {
		value: source.value,
		label: source.label,
		detail: source.description,
		iconClass: ThemeIcon.asClassName(source.value.startsWith('refs/remotes/') ? Codicon.cloud : source.value.startsWith('refs/tags/') ? Codicon.tag : Codicon.gitBranch),
	};
}

/**
 * Builds the starting points for Create New Branch From.... The repository's default
 * branch comes first (its remote-tracking branch, then its local branch), followed by
 * HEAD, then local branches, remote branches, and tags under separate headings.
 */
function getCreateBranchSourceItems(head: SessionConfigValueItem, sources: readonly SessionConfigValueItem[], defaultBranchName: string | undefined, defaultRemoteBranchName: string | undefined): QuickPickInput<CreateBranchSourceItem>[] {
	const defaultValues = [
		defaultRemoteBranchName && `refs/remotes/${defaultRemoteBranchName}`,
		defaultBranchName && `refs/heads/${defaultBranchName}`,
		defaultBranchName,
	];
	const defaultSources: SessionConfigValueItem[] = [];
	for (const value of defaultValues) {
		const source = value ? sources.find(candidate => candidate.value === value) : undefined;
		if (source) {
			defaultSources.push(source);
		}
	}
	const items: QuickPickInput<CreateBranchSourceItem>[] = defaultSources.length
		? [
			{ type: 'separator', label: localize('agentHostSessionConfig.defaultBranchGroup', "Default Branch") },
			...defaultSources.map(toCreateBranchSourceItem),
			{ type: 'separator', label: localize('agentHostSessionConfig.currentBranchGroup', "Current Branch") },
			toCreateBranchSourceItem(head),
		]
		: [toCreateBranchSourceItem(head)];
	const otherSources = sources.filter(source => source.value !== 'HEAD' && !defaultSources.includes(source));
	for (const [label, group] of [
		[localize('agentHostSessionConfig.createBranch.localBranches', "Branches"), otherSources.filter(source => !source.value.startsWith('refs/remotes/') && !source.value.startsWith('refs/tags/'))],
		[localize('agentHostSessionConfig.createBranch.remoteBranches', "Remote Branches"), otherSources.filter(source => source.value.startsWith('refs/remotes/'))],
		[localize('agentHostSessionConfig.createBranch.tags', "Tags"), otherSources.filter(source => source.value.startsWith('refs/tags/'))],
	] as const) {
		if (group.length) {
			items.push({ type: 'separator', label }, ...group.map(toCreateBranchSourceItem));
		}
	}
	return items;
}

/**
 * Checks a new branch name against Git's naming rules and the existing local branches.
 * Returns an error message, a warning for a case-only match, or `undefined` when the name is usable.
 */
function validateCreateBranchName(name: string, branches: readonly SessionConfigValueItem[]): string | { content: string; severity: Severity } | undefined {
	// Reject names that violate Git's ref-format rules.
	if (!name || name === 'HEAD' || name === '@' || name.startsWith('-') || name.endsWith('.')
		|| name.includes('..') || name.includes('@{') || /[\s~^:?*[\\]/.test(name)
		|| Array.from(name).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
		|| name.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
		return localize('agentHostSessionConfig.createBranch.invalid', "Enter a valid Git branch name.");
	}
	// Git cannot store both a ref and another ref nested under the same name.
	if (branches.some(branch => branch.value === name || branch.value.startsWith(`${name}/`) || name.startsWith(`${branch.value}/`))) {
		return localize('agentHostSessionConfig.createBranch.exists', "A branch named '{0}' already exists or conflicts with an existing branch.", name);
	}
	const caseMatch = branches.find(branch => equalsIgnoreCase(branch.value, name));
	if (caseMatch) {
		return {
			content: localize('agentHostSessionConfig.createBranch.caseConflict', "Branch '{0}' already exists with different casing. This can cause problems on case-insensitive but case-preserving file systems. Press Enter to attempt creation anyway.", caseMatch.value),
			severity: Severity.Warning,
		};
	}
	return undefined;
}

/** The composer state captured when branch creation started, used to detect stale requests. */
interface ICreateBranchContext {
	readonly property: string;
	readonly branchValue: unknown;
	readonly chat: URI;
	readonly workspaceUri: URI | undefined;
}

interface IBranchPickerContext {
	readonly branchName?: string;
	readonly upstreamBranchName?: string;
	readonly defaultBranchName?: string;
	readonly defaultRemoteBranchName?: string;
	readonly uncommittedChanges?: number;
	readonly isWorktree: boolean;
	readonly query?: string;
	readonly onShowChanges?: () => Promise<void>;
	/**
	 * Lists pull requests after the branch rows `actionItems`, when the picker offers them, with `olderBranches`, the
	 * branch rows not listed as recent: without a query, only the pinned, the selected and a few recent branches are
	 * listed first, as branches are picked more often.
	 */
	readonly appendPullRequests?: (actionItems: IActionListItem<IConfigPickerItem>[], olderBranches: readonly IActionListItem<IConfigPickerItem>[]) => void;
}

/** How many branches other than the pinned and the selected ones the picker lists as recent, without a query, above pull requests. */
const RECENT_BRANCHES_ABOVE_PULL_REQUESTS = 3;
const RECENT_BRANCHES_GROUP_LABEL = localize('agentHostSessionConfig.recentBranchesGroup', "Branches (recent)");
const OLDER_BRANCHES_GROUP_LABEL = localize('agentHostSessionConfig.olderBranchesGroup', "Branches");
/** How long the base branch picker waits for the user to stop typing before it loads more pull requests to search. */
const PULL_REQUEST_SEARCH_DELAY = 300;

function toActionItems(property: string, items: readonly IConfigPickerItem[], currentValue: unknown | undefined, policyRestricted?: boolean, branchContext?: IBranchPickerContext, organizationDefault?: ChatPermissionLevel): IActionListItem<IConfigPickerItem>[] {
	const query = branchContext?.query?.toLowerCase();
	const pinnedGroups = property === SessionConfigKey.Branch ? getPinnedBranchGroups(currentValue, branchContext) : [];
	let pickerItems: readonly IConfigPickerItem[] = property === SessionConfigKey.Branch
		? ensureSelectedBranchPickerItem(items, currentValue, query)
		: items;
	const listsRecentBranches = !!branchContext?.appendPullRequests && !query;
	const olderBranches: IConfigPickerItem[] = [];
	if (listsRecentBranches) {
		// The host lists the most recently committed branches first
		const kept = new Set<unknown>([currentValue, ...pinnedGroups.flatMap(group => group.branches.map(branch => branch.name))]);
		const recentBranches: IConfigPickerItem[] = [];
		let recent = RECENT_BRANCHES_ABOVE_PULL_REQUESTS;
		for (const item of pickerItems) {
			(kept.has(item.value) || recent-- > 0 ? recentBranches : olderBranches).push(item);
		}
		pickerItems = recentBranches;
	}
	const toActionItem = (item: IConfigPickerItem, groupTitle = ''): IActionListItem<IConfigPickerItem> => {
		const policyDisabled = property === SessionConfigKey.AutoApprove && isAutoApproveValuePolicyRestricted(item.value, policyRestricted === true);
		const disabled = item.disabled || policyDisabled;
		const checked = isSelectedValue(currentValue, item.value);
		const uncommittedChanges = property === SessionConfigKey.Branch
			? getBranchUncommittedChanges(item.value, branchContext?.branchName, branchContext?.uncommittedChanges)
			: undefined;
		const uncommittedChangesDescription = uncommittedChanges !== undefined
			? formatUncommittedChanges(uncommittedChanges)
			: undefined;
		const detail = policyDisabled
			? localize('agentHostSessionConfig.policyDisabled', "Disabled by your organization. Contact your administrator.")
			: uncommittedChangesDescription ?? item.description;

		return {
			kind: ActionListItemKind.Action,
			label: item.label,
			...(property === SessionConfigKey.AutoApprove ? getPermissionLevelBadge(item.value, disabled, organizationDefault) : item.badge ? { badge: item.badge, ...(item.secondaryBadge ? { className: SECONDARY_BADGE_CLASS } : {}) } : {}),
			detail,
			group: { title: groupTitle, icon: getConfigIcon(property, item.value, uncommittedChanges !== undefined) },
			ariaDescription: detail,
			disabled,
			// The session's current choice stays reachable when it cannot be picked, so its reason can be read
			focusableWhenDisabled: disabled && checked && property === SessionConfigKey.Isolation,
			item: { ...item, checked: property === SessionConfigKey.Branch ? undefined : checked, ...(property === SessionConfigKey.Branch || property === SessionConfigKey.Isolation ? { id: item.value } : {}) },
			toolbarActions: property === SessionConfigKey.Branch && item.value === branchContext?.branchName && branchContext.onShowChanges
				? [toAction({
					id: 'sessions.agentHost.showBranchChanges',
					label: localize('agentHostSessionConfig.branchItemShowChanges', "Show Changes"),
					class: ThemeIcon.asClassName(Codicon.diffMultiple),
					run: branchContext.onShowChanges,
				})]
				: undefined,
		};
	};
	const actionItems = pickerItems.map(item => toActionItem(item));

	if (property === SessionConfigKey.Branch) {
		actionItems.unshift(...takePinnedBranchItems(actionItems, pinnedGroups, query, listsRecentBranches ? RECENT_BRANCHES_GROUP_LABEL : undefined));
		// Screen readers skip the separators, so the rows name their group
		branchContext?.appendPullRequests?.(actionItems, olderBranches.map(item => toActionItem(item, OLDER_BRANCHES_GROUP_LABEL)));
	}

	return actionItems;
}

/**
 * The branch groups pinned, in order, above the remaining branches.
 *
 * Both isolations pin the current branch first, when it is not the default
 * branch, then the default branch, and the selection does not reorder the
 * groups. Worktree isolation lists each branch after its remote-tracking branch
 * (the current branch's upstream, the default branch's remote); an upstream
 * that is the default branch's remote stays in the default branch group.
 * Folder isolation pins only local branches, because folder checkouts only
 * accept them, and takes the current branch from the selection, which the
 * provider keeps in sync with the checked-out branch.
 */
function getPinnedBranchGroups(currentValue: unknown, branchContext: IBranchPickerContext | undefined): readonly IPinnedBranchGroup[] {
	const defaultLabel = localize('agentHostSessionConfig.defaultBranchGroup', "Default Branch");
	const currentLabel = localize('agentHostSessionConfig.currentBranchGroup', "Current Branch");
	if (!branchContext?.isWorktree) {
		// Not the Git state's branch: it lags a picker checkout by up to the host's refresh interval.
		const selected = typeof currentValue === 'string' ? currentValue : undefined;
		return [
			{ label: currentLabel, branches: selected !== branchContext?.defaultBranchName ? [{ name: selected, isRemote: false }] : [] },
			{ label: defaultLabel, branches: [{ name: branchContext?.defaultBranchName, isRemote: false }] },
		];
	}

	return [
		{
			label: currentLabel,
			branches: branchContext.branchName !== branchContext.defaultBranchName
				? [
					{ name: branchContext.upstreamBranchName !== branchContext.defaultRemoteBranchName ? branchContext.upstreamBranchName : undefined, isRemote: true },
					{ name: branchContext.branchName, isRemote: false },
				]
				: [],
		},
		{
			label: defaultLabel,
			branches: [
				{ name: branchContext.defaultRemoteBranchName, isRemote: true },
				{ name: branchContext.defaultBranchName, isRemote: false },
			],
		},
	];
}

/** What the base branch chip tells of the repositories of its session. */
interface IBranchChipDescription {
	readonly title: string;
	readonly ariaValue: string;
	/** The hover. */
	readonly description: string;
	/** How many repositories other than the default one the chip lists, in its badge. */
	readonly otherRepositories: number;
}

/** A Git repository of a session of several repositories, as the base branch picker lists it. */
interface IRepositoryBranch {
	readonly root: URI;
	/** The working directory of the session folder the repository was found in. */
	readonly folder: URI;
	readonly name: string;
	/** The branch checked out in the repository, as the host last reported it. */
	readonly branchName: string | undefined;
	readonly defaultBranchName: string | undefined;
	readonly defaultRemoteBranchName: string | undefined;
	readonly uncommittedChanges: number | undefined;
	/** Whether the repository is that of the session's default folder, whose branch is the session's base branch. */
	readonly isDefault: boolean;
}

function isSelectedValue(currentValue: unknown | undefined, itemValue: string): boolean {
	if (typeof currentValue === 'boolean') {
		return currentValue === (itemValue === 'true');
	}
	return itemValue === currentValue;
}

function renderPickerTrigger(slot: HTMLElement, disabled: boolean, disposables: DisposableStore, onOpen: () => void): HTMLElement {
	const trigger = dom.append(slot, disabled ? dom.$('span.action-label') : dom.$('a.action-label'));
	if (disabled) {
		trigger.setAttribute('aria-readonly', 'true');
	} else {
		trigger.role = 'button';
		trigger.tabIndex = 0;
		trigger.setAttribute('aria-haspopup', 'listbox');
		trigger.setAttribute('aria-expanded', 'false');
		disposables.add(Gesture.addTarget(trigger));
		for (const eventType of [dom.EventType.CLICK, TouchEventType.Tap]) {
			disposables.add(dom.addDisposableListener(trigger, eventType, e => {
				dom.EventHelper.stop(e, true);
				onOpen();
			}));
		}
		disposables.add(dom.addDisposableListener(trigger, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				dom.EventHelper.stop(e, true);
				onOpen();
			}
		}));
	}
	slot.classList.toggle('disabled', disabled);

	return trigger;
}

// Track whether auto-approve warnings have been shown this VS Code session
/**
 * Marks bypass/autopilot as disabled if enterprise policy restricts
 * auto-approval. Returns the items and policy state.
 */
function applyAutoApproveFiltering(
	items: readonly IConfigPickerItem[],
	property: string,
	configurationService: IConfigurationService,
): { readonly items: readonly IConfigPickerItem[]; readonly policyRestricted: boolean } {
	if (property !== SessionConfigKey.AutoApprove) {
		return { items, policyRestricted: false };
	}
	const policyRestricted = configurationService.inspect<boolean>(ChatConfiguration.GlobalAutoApprove).policyValue === false;
	return { items, policyRestricted };
}

function isRenderableSessionConfigProperty(property: string, schema: SessionConfigPropertySchema, configSchema: SessionConfigSchema, isNewSession: boolean): boolean {
	const presentation = getSessionConfigPresentationKey(property, configSchema);
	const workspace = getSessionWorkspaceProperties(configSchema);
	if (presentation === SessionConfigKey.Isolation) {
		return schema.type === 'string' && !!schema.enum?.includes('worktree');
	}
	if (property === workspace.baseBranch?.key) {
		return !!schema.enumDynamic || !!schema.enum?.length;
	}
	if (presentation === 'newBranch') {
		return schema.type === 'string';
	}
	if (property === getSessionCheckoutBranchProperty(configSchema)?.key) {
		return true;
	}
	// The dedicated mode and approval pickers handle the editable controls.
	return !isSessionConfigWritable(schema, isNewSession) && (property === getSessionApprovalProperty(configSchema)?.key
		|| (property === SessionConfigKey.Mode && isWellKnownModeSchema(schema)));
}

function orderSessionConfigProperties(
	properties: ReadonlyArray<[string, SessionConfigPropertySchema]>,
	phoneLayout: boolean,
): ReadonlyArray<[string, SessionConfigPropertySchema]> {
	const schema: SessionConfigSchema = { type: 'object', properties: Object.fromEntries(properties) };
	const order = new Map<string, number>(phoneLayout
		? [
			[SessionConfigKey.Branch, 0],
			[SessionConfigKey.Isolation, 1],
		]
		: [
			[SessionConfigKey.Isolation, 0],
			[SessionConfigKey.Branch, 1],
		]);
	return properties
		.map(([key, schema], index) => ({ key, schema, index }))
		.sort((a, b) => {
			const aRank = order.get(getSessionConfigPresentationKey(a.key, schema)) ?? Number.MAX_SAFE_INTEGER;
			const bRank = order.get(getSessionConfigPresentationKey(b.key, schema)) ?? Number.MAX_SAFE_INTEGER;
			return aRank - bRank || a.index - b.index;
		})
		.map(({ key, schema }) => [key, schema] as [string, SessionConfigPropertySchema]);
}

/**
 * Shows a confirmation dialog for elevated auto-approve levels (Bypass
 * or legacy Autopilot). Delegates to the shared
 * {@link maybeConfirmElevatedPermissionLevel} so the copy, icons, and
 * "Don't show again" persistence stay consistent across every permission
 * picker. Returns `true` when confirmed (or not elevated), `false` when the
 * user cancels.
 */
async function confirmAutoApproveLevel(value: string, label: string, dialogService: IDialogService, storageService: IStorageService): Promise<boolean> {
	if (!isChatPermissionLevel(value)) {
		return true;
	}
	return maybeConfirmElevatedPermissionLevel(value, dialogService, storageService, { defaultSettingKey: ChatConfiguration.DefaultConfiguration, levelLabel: label });
}

function triggerAriaLabel(title: string, label: string, isReadOnly: boolean, hasUncommittedChanges: boolean): string {
	if (hasUncommittedChanges) {
		return isReadOnly
			? localize('agentHostSessionConfig.triggerAriaReadOnlyUncommitted', "{0}: {1}, Uncommitted Files, Read-Only", title, label)
			: localize('agentHostSessionConfig.triggerAriaUncommitted', "{0}: {1}, Uncommitted Files", title, label);
	}

	return isReadOnly
		? localize('agentHostSessionConfig.triggerAriaReadOnly', "{0}: {1}, Read-Only", title, label)
		: localize('agentHostSessionConfig.triggerAria', "{0}: {1}", title, label);
}

/** `text`, a picker's title or description, naming the repository the picker is scoped to, if any. */
function withRepositoryName(text: string, repositoryName: string | undefined): string {
	return repositoryName && text
		? localize({ key: 'agentHostSessionConfig.withRepository', comment: ['{0} is the title or description of a picker, {1} the name of the repository it applies to'] }, "{0} ({1})", text, repositoryName)
		: text;
}

class ConfigCheckboxControl extends Disposable {
	readonly slot: HTMLElement;
	readonly checkbox: Checkbox;

	private readonly _row: HTMLElement;
	private readonly _hover = this._register(new MutableDisposable<IDisposable>());
	private _enabled = true;
	private _tooltip: string | undefined;

	constructor(
		readonly sessionId: string,
		label: string,
		className: string,
		private readonly _hoverService: IHoverService,
		onToggle: (checked: boolean) => void,
		onboardingTarget?: string,
	) {
		super();

		this.slot = dom.$('.sessions-chat-picker-slot.sessions-chat-config-checkbox');
		this.slot.classList.add(className);
		this._row = dom.append(this.slot, dom.$('.action-label'));
		this.checkbox = this._register(new Checkbox(label, false, { ...defaultCheckboxStyles, size: 14 }));
		dom.append(this._row, this.checkbox.domNode);
		const labelSpan = dom.append(this._row, dom.$('span.sessions-chat-dropdown-label'));
		labelSpan.textContent = label;

		if (onboardingTarget) {
			this._register(markOnboardingTarget(this.slot, onboardingTarget));
		}
		this._register(this.checkbox.onChange(() => onToggle(this.checkbox.checked)));
		this._register(Gesture.addTarget(this._row));
		for (const eventType of [dom.EventType.CLICK, TouchEventType.Tap]) {
			this._register(dom.addDisposableListener(this._row, eventType, e => {
				dom.EventHelper.stop(e, true);
				if (!this._enabled) {
					return;
				}
				this.checkbox.checked = !this.checkbox.checked;
				onToggle(this.checkbox.checked);
			}));
		}
	}

	update(checked: boolean, readOnly: boolean, resolving: boolean, tooltip: string | undefined): void {
		this._enabled = !readOnly && !resolving;
		this.checkbox.checked = checked;
		if (readOnly) {
			this.checkbox.disable();
		} else {
			this.checkbox.enable();
			this.checkbox.domNode.setAttribute('aria-disabled', resolving ? 'true' : 'false');
		}
		this.slot.classList.toggle('disabled', readOnly);
		this.slot.classList.toggle('resolving', !readOnly && resolving);

		if (this._tooltip !== tooltip) {
			this._tooltip = tooltip;
			this._hover.value = tooltip ? this._hoverService.setupDelayedHover(this._row, { content: tooltip, appearance: { showPointer: true } }) : undefined;
		}
	}

	override dispose(): void {
		this.slot.remove();
		super.dispose();
	}
}

interface IAgentHostSessionConfigPickerOptions {
	readonly property?: string;
	readonly isolationPresentation?: ISessionIsolationPickerPresentation;
}

export class AgentHostSessionConfigPicker extends Disposable {

	protected readonly _renderDisposables = this._register(new DisposableStore());
	private readonly _propertyTriggers = new Map<string, HTMLElement>();
	private readonly _providerListeners = this._register(new DisposableMap<string>());
	private readonly _isolationCheckbox = this._register(new MutableDisposable<ConfigCheckboxControl>());
	private readonly _hostMarker = this._register(new MutableDisposable());
	private readonly _pickerPresentation = this._register(new MutableDisposable());
	protected readonly _filterDelayer = this._register(new Delayer<readonly IActionListItem<IConfigPickerItem>[]>(200));
	private _container: HTMLElement | undefined;
	private _focusableElement: HTMLElement | undefined;
	private _openedPickerSessionId: string | undefined;
	private _pickerOpenSequence = 0;
	private readonly _branchCreationInput = this._register(new MutableDisposable<DisposableStore>());
	private _focusable = false;
	private _hoverDelegate: IHoverDelegate = getDefaultHoverDelegate('element');

	/**
	 * Session/property-scoped value→label cache for `enumDynamic`
	 * properties (e.g. branch), populated whenever `_getItems` fetches
	 * completions. `enumDynamic` completions are transient protocol
	 * data — only `value` is persisted via `setSessionConfigValue`/
	 * `resolveSessionConfig` — so this is the only place a completion's
	 * `label` for a previously-picked value can be recovered once the
	 * dropdown/sheet closes. Static `enum` properties don't need this:
	 * their label is always derivable from `schema.enum`/`enumLabels`.
	 *
	 * Keyed by session so entries don't leak across sessions: this picker
	 * is only ever created for the new-session composer (`Menus.NewSession-
	 * RepositoryConfig`), and that composer's `_session` tracks the
	 * globally active session — so the *same* picker instance can observe
	 * a sequence of different (not-yet-created) draft sessions as the user
	 * switches between them. `_renderConfigPickers` evicts entries for any
	 * session other than the current one on every render, so the map never
	 * grows beyond the properties of the currently active session.
	 */
	private readonly _dynamicValueLabels = new Map<string, Map<string, string>>();

	protected readonly _session: IObservable<ISession | undefined>;
	/** The chat of {@link _session} whose config the picker shows and sets. */
	protected readonly _chat: IObservable<IChat | undefined>;
	private readonly _property: string | undefined;
	private readonly _isolationPresentation: ISessionIsolationPickerPresentation | undefined;
	private readonly _workspacesEnabled: IObservable<boolean>;
	/** Whether the session's folders are in at least two Git repositories, as the host finds them. */
	private readonly _hasSeveralGitRepositories: IObservable<boolean>;
	/**
	 * The name of the repository of the session's default folder, which the pickers scoped to it show, when the folders are
	 * in several Git repositories; `undefined` otherwise.
	 */
	private readonly _defaultRepositoryName: IObservable<string | undefined>;
	/** The session's Git repositories, in folder order, when its folders are in several; empty otherwise. */
	private readonly _repositoryBranches: IObservable<readonly IRepositoryBranch[]>;

	constructor(
		source: ISessionChatSource,
		options: IAgentHostSessionConfigPickerOptions | undefined,
		@IActionWidgetService protected readonly _actionWidgetService: IActionWidgetService,
		@IConfigurationService protected readonly _configurationService: IConfigurationService,
		@IContextKeyService protected readonly _contextKeyService: IContextKeyService,
		@IDialogService protected readonly _dialogService: IDialogService,
		@IHoverService protected readonly _hoverService: IHoverService,
		@ISessionsProvidersService protected readonly _sessionsProvidersService: ISessionsProvidersService,
		@ITelemetryService protected readonly _telemetryService: ITelemetryService,
		@IWorkbenchLayoutService protected readonly _layoutService: IWorkbenchLayoutService,
		@ISessionsHostLayoutService protected readonly _hostLayoutService: ISessionsHostLayoutService,
		@IStorageService protected readonly _storageService: IStorageService,
		@ISessionChangesService private readonly _sessionChangesService: ISessionChangesService,
		@IViewsService protected readonly _viewsService: IViewsService,
		@INotificationService protected readonly _notificationService: INotificationService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@ISessionInputPickerVisibility private readonly _pickerVisibility: ISessionInputPickerVisibility,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IProductService productService: IProductService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IGitHubService private readonly _gitHubService: IGitHubService,
	) {
		super();
		this._session = source.session;
		this._chat = source.chat;
		this._property = options?.property;
		this._isolationPresentation = options?.isolationPresentation;
		this._workspacesEnabled = observableSessionWorkspacesEnabled(this._configurationService, productService);
		this._hasSeveralGitRepositories = derived(this, reader => {
			// The roots of the folders' own repositories, once the host has found them: folders in one repository share its
			// root. Until then, which folders share a repository is not known.
			const roots = new ResourceSet(uri => this._uriIdentityService.extUri.getComparisonKey(uri));
			for (const repository of this._session.read(reader)?.workspace.read(reader)?.repositories ?? []) {
				if (repository.kind === SessionRepositoryKind.Folder) {
					roots.add(repository.root);
				}
			}
			return roots.size > 1;
		});
		this._repositoryBranches = derived(this, reader => {
			if (!this._hasSeveralGitRepositories.read(reader)) {
				return [];
			}
			const workspace = this._session.read(reader)?.workspace.read(reader);
			const defaultFolder = workspace?.folders[0];
			if (!workspace || !defaultFolder) {
				return [];
			}
			const extUri = this._uriIdentityService.extUri;
			const repositories: IRepositoryBranch[] = [];
			for (const folder of workspace.folders) {
				for (const repository of workspace.repositories ?? []) {
					if (repository.kind !== SessionRepositoryKind.Folder || !extUri.isEqual(repository.folder, folder.workingDirectory) || repositories.some(listed => extUri.isEqual(listed.root, repository.root))) {
						continue;
					}
					repositories.push({
						root: repository.root,
						folder: folder.workingDirectory,
						name: getSessionRepositoryName(repository, folder, extUri),
						branchName: repository.gitRepository?.branchName ?? folder.gitRepository?.branchName,
						defaultBranchName: repository.gitRepository?.defaultBranchName ?? folder.gitRepository?.defaultBranchName,
						defaultRemoteBranchName: repository.gitRepository?.defaultRemoteBranchName ?? folder.gitRepository?.defaultRemoteBranchName,
						uncommittedChanges: repository.gitRepository?.uncommittedChanges ?? folder.gitRepository?.uncommittedChanges,
						isDefault: folder === defaultFolder,
					});
				}
			}
			return repositories;
		});
		this._defaultRepositoryName = derived(this, reader => this._repositoryBranches.read(reader).find(repository => repository.isDefault)?.name);

		this._register(toDisposable(() => this._propertyTriggers.clear()));
		this._register(autorun(reader => {
			this._session.read(reader);
			this._workspacesEnabled.read(reader);
			this._hasSeveralGitRepositories.read(reader);
			this._defaultRepositoryName.read(reader);
			for (const changeset of this._chat.read(reader)?.changesets.read(reader) ?? []) {
				changeset.operations?.read(reader);
			}
			this._renderConfigPickers();
		}));

		this._register(this._sessionsProvidersService.onDidChangeProviders(e => {
			for (const provider of e.removed) {
				this._providerListeners.deleteAndDispose(provider.id);
			}
			this._watchProviders(e.added);
			this._renderConfigPickers();
		}));
		this._watchProviders(this._sessionsProvidersService.getProviders({ includeSessionBackends: true }));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(DevContainerWorktreeEnabledSettingId) || e.affectsConfiguration(BRANCH_PICKER_PULL_REQUESTS_SETTING)) {
				this._renderConfigPickers();
			}
		}));

		// Re-render when the layout crosses the phone breakpoint so the
		// isolation control swaps between the desktop checkbox and the
		// phone chip (which routes to the unified repository sheet).
		this._register(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(new Set([IsPhoneLayoutContext.key]))) {
				this._renderConfigPickers();
			}
		}));
		this._register(toDisposable(() => {
			if (this._openedPickerSessionId) {
				this._actionWidgetService.hide(true);
			}
		}));
	}

	private _watchProviders(providers: readonly ISessionsProvider[]): void {
		for (const provider of providers) {
			if (!isAgentHostProvider(provider) || this._providerListeners.has(provider.id)) {
				continue;
			}
			// Re-rendering replaces the chips, so a change in any other session
			// would detach a chip mid-click and the click would be lost.
			this._providerListeners.set(provider.id, provider.onDidChangeSessionConfig(sessionId => {
				if (sessionId === this._session.get()?.sessionId) {
					this._renderConfigPickers();
				}
			}));
		}
	}

	render(container: HTMLElement, hoverDelegate?: IHoverDelegate): HTMLElement | undefined {
		this._hoverDelegate = hoverDelegate ?? getDefaultHoverDelegate('element');
		this._isolationCheckbox.clear();
		container.classList.add('sessions-chat-agent-host-config-host');
		this._hostMarker.value = toDisposable(() => container.classList.remove('sessions-chat-agent-host-config-host'));
		this._container = dom.append(container, dom.$('.sessions-chat-agent-host-config'));
		this._renderConfigPickers();
		return this._focusableElement;
	}

	setFocusable(focusable: boolean): void {
		this._focusable = focusable;
		if (this._property === undefined) {
			return;
		}
		if (this._focusableElement) {
			this._focusableElement.tabIndex = focusable ? 0 : -1;
		}
	}

	focus(): void {
		this._focusableElement?.focus();
	}

	private _renderConfigPickers(): void {
		if (!this._container) {
			return;
		}

		const session = this._session.get();
		const pickerClosedBySessionChange = !!this._openedPickerSessionId && this._openedPickerSessionId !== session?.sessionId;
		const activeElement = dom.getActiveElement();
		const focusedProperty = this._container.contains(activeElement)
			? activeElement?.closest<HTMLElement>('[data-session-config-property]')?.dataset.sessionConfigProperty
			: undefined;
		const restoreFocus = focusedProperty !== undefined || this._focusableElement === activeElement || pickerClosedBySessionChange;
		let focusToRestore: HTMLElement | undefined;
		this._renderDisposables.clear();
		this._propertyTriggers.clear();
		this._focusableElement = undefined;
		const checkboxSlots = new Set([
			this._isolationCheckbox.value?.slot,
		]);
		for (const child of Array.from(this._container.children)) {
			if (!checkboxSlots.has(child as HTMLElement)) {
				child.remove();
			}
		}

		if (pickerClosedBySessionChange) {
			this._actionWidgetService.hide(true);
			this._openedPickerSessionId = undefined;
		}
		this._evictDynamicValueLabelsForOtherSessions(session?.sessionId);
		const provider = session ? this._getProvider(session.providerId, session.sessionId) : undefined;
		const chat = this._chat.get();
		const resolvedConfig = session && chat && provider?.getSessionConfig(session.sessionId, chat.resource);
		if (!session || !chat || !provider || !resolvedConfig) {
			this._isolationCheckbox.clear();
			return;
		}

		// In the running-session flow only `sessionMutable` properties can
		// actually be changed (non-mutable ones would no-op in
		// `setSessionConfigValue`). In the new-session flow any property is
		// changeable because changes trigger a full config re-resolve — so
		// non-mutable properties like `isolation` must remain visible and
		// interactive there.
		const isNewSession = provider.getCreateSessionConfig(session.sessionId) !== undefined;
		const properties = this._orderProperties(Object.entries(resolvedConfig.schema.properties));
		let renderedIsolationCheckbox = false;

		for (const [property, schema] of properties) {
			if (this._property !== undefined && property !== this._property) {
				continue;
			}
			if (!isRenderableSessionConfigProperty(property, schema, resolvedConfig.schema, isNewSession)) {
				continue;
			}
			if (!this._shouldRenderProperty(property, schema, isNewSession)) {
				continue;
			}
			const value = this._getPickerValue(provider, session.sessionId, property, schema, resolvedConfig.values[property] ?? schema.default);
			const presentation = getSessionConfigPresentationKey(property, resolvedConfig.schema);
			const isReadOnly = this._isReadOnlyChip(property, schema, isNewSession);
			const isLoading = this._isPickerDisabled(provider, session.sessionId, property);
			if (presentation === SessionConfigKey.Isolation && !isNewSession && this._shouldRenderIsolationAsCheckbox(schema)) {
				this._renderIsolationCheckbox(provider, session.sessionId, schema, value, isReadOnly, !isReadOnly && isLoading);
				this._focusableElement = this._isolationCheckbox.value?.checkbox.domNode;
				renderedIsolationCheckbox = true;
				continue;
			}
			const slot = dom.append(this._container, dom.$('.sessions-chat-picker-slot'));
			slot.dataset.sessionConfigProperty = property;
			if (presentation === SessionConfigKey.Isolation) {
				slot.classList.add('sessions-chat-isolation-picker');
				this._renderDisposables.add(markOnboardingTarget(slot, 'sessions.newSession.isolation'));
			}

			// `renderPickerTrigger`'s `disabled` flag means "read-only"
			// (renders a `<span>` with `aria-readonly`). The resolving
			// state is transient and uses `aria-disabled` while preserving
			// the trigger's appearance. The click handler bails when resolving
			// in `_showPicker`.
			const trigger = renderPickerTrigger(slot, isReadOnly, this._renderDisposables, () => {
				void this._showPicker(provider, session.sessionId, property, schema, trigger).catch(onUnexpectedError);
			});
			if (isNewSession && !isReadOnly && !isLoading && (presentation === SessionConfigKey.Branch || presentation === SessionConfigKey.Isolation)) {
				this._renderDisposables.add(this._pickerVisibility.registerPicker(presentation === SessionConfigKey.Branch ? 'branch' : 'worktree', options => {
					void this._showPicker(provider, session.sessionId, property, schema, trigger, options?.focusValue).catch(onUnexpectedError);
				}));
			}
			this._focusableElement = trigger;
			this._propertyTriggers.set(property, trigger);
			if (property === focusedProperty) {
				focusToRestore = trigger;
			}

			// The Branch chip owns its own hover in `_renderTrigger`, because
			// the content depends on the repository's uncommitted-changes
			// state and therefore has to be re-evaluated without a re-render.
			// The optional isolation presentation also owns a state-dependent hover.
			const isolationPresentation = presentation === SessionConfigKey.Isolation && isNewSession && !isReadOnly && !isLoading
				? this._isolationPresentation : undefined;
			const tooltip = presentation !== SessionConfigKey.Branch
				? presentation === SessionConfigKey.Isolation
					? localize('agentHostSessionConfig.isolationTooltip', "Working copy for the session")
					: (schema.description ?? schema.title)
				: undefined;
			if (tooltip && !isolationPresentation) {
				const content = () => presentation === SessionConfigKey.Isolation && isNewSession && !isReadOnly
					? this._keybindingService.appendKeybinding(tooltip, FOCUS_NEW_SESSION_WORKTREE_PICKER_COMMAND_ID)
					: tooltip;
				this._renderDisposables.add(this._hoverService.setupManagedHover(this._hoverDelegate, trigger, content));
			}
			if (!isReadOnly && isLoading) {
				slot.classList.add('resolving');
				trigger.setAttribute('aria-disabled', 'true');
			}
			this._renderTrigger(trigger, session.sessionId, property, schema, value, isReadOnly);
			if (isolationPresentation) {
				const label = this._getLabel(session.sessionId, property, schema, value);
				this._renderDisposables.add(isolationPresentation.renderTrigger({
					trigger, sessionId: session.sessionId, title: schema.title, label,
					ariaLabel: triggerAriaLabel(schema.title, label, false, false),
					tooltip, hoverDelegate: this._hoverDelegate,
				}));
			}
		}

		if (!renderedIsolationCheckbox) {
			this._isolationCheckbox.clear();
		}
		this.setFocusable(this._focusable);
		const focusTarget = focusToRestore ?? this._focusableElement;
		if (restoreFocus && focusTarget?.isConnected) {
			focusTarget.focus();
		}
	}

	/**
	 * Order the schema properties for rendering. The base implementation
	 * enforces a stable visual sequence for well-known properties:
	 * Isolation (worktree/folder) first, then Branch. Any other properties
	 * keep their original schema order after these two. Subclasses can
	 * override to impose a different deterministic visual sequence
	 * (e.g. the mobile chip row groups Approvals | Branch | Worktree).
	 */
	protected _orderProperties(properties: ReadonlyArray<[string, SessionConfigPropertySchema]>): ReadonlyArray<[string, SessionConfigPropertySchema]> {
		return orderSessionConfigProperties(properties, false);
	}

	/**
	 * Decide whether a property's chip should be rendered for the current
	 * session. The base implementation hides non-mutable properties in
	 * running sessions (they would render as dead pills). Subclasses can
	 * override to keep specific properties visible as readonly chips —
	 * see {@link _isReadOnlyChip}.
	 */
	protected _shouldRenderProperty(property: string, schema: SessionConfigPropertySchema, isNewSession: boolean): boolean {
		return isNewSession || !!schema.sessionMutable;
	}

	/**
	 * Decide whether a property's trigger should render as readonly
	 * (no chevron, no popup). The base implementation defers to the
	 * schema's `readOnly` flag. Subclasses that opt in to rendering
	 * non-mutable chips via {@link _shouldRenderProperty} should
	 * override this to also mark them readonly at runtime.
	 */
	protected _isReadOnlyChip(property: string, schema: SessionConfigPropertySchema, isNewSession: boolean): boolean {
		return !!schema.readOnly;
	}

	protected async _setSessionConfigValue(provider: IAgentHostSessionsProvider, sessionId: string, property: string, value: unknown): Promise<void> {
		const presentation = this._presentationProperty(sessionId, property);
		const isDraftRepositoryProperty = provider.getCreateSessionConfig(sessionId) !== undefined
			&& (presentation === SessionConfigKey.Isolation || presentation === SessionConfigKey.Branch);
		const chat = this._requireChat(provider, sessionId);
		if (!isDraftRepositoryProperty) {
			await provider.setSessionConfigValue(sessionId, chat, property, value);
			return;
		}

		let treeish: string | undefined;
		if (presentation === SessionConfigKey.Branch) {
			if (typeof value !== 'string' || value.length === 0) {
				throw new Error('Branch configuration values must be non-empty strings.');
			}
			treeish = value;
		}

		// The new-session isolation choice also sets which folders get a worktree.
		const worktreeFolders = this._isNewSessionIsolationChoice(sessionId, property, provider.getSessionConfig(sessionId, chat)?.schema.properties[property])
			? value === WORKTREE_FOR_ALL_FOLDERS_VALUE ? 'all' : 'primary'
			: undefined;
		if (value === WORKTREE_FOR_ALL_FOLDERS_VALUE && worktreeFolders === undefined) {
			throw new Error('Worktrees for all folders are not available for this session.');
		}
		const configOperation = repositoryConfigSequencer.queue(sessionId, async () => {
			if (worktreeFolders !== undefined) {
				await this._setIsolationWithWorktreeFolders(provider, sessionId, chat, property, value === WORKTREE_FOR_ALL_FOLDERS_VALUE ? 'worktree' : value, worktreeFolders);
				return;
			}
			const shouldCheckout = this._requiresBranchCheckout(provider, sessionId, property);
			if (!shouldCheckout) {
				await provider.setSessionConfigValue(sessionId, chat, property, value);
				return;
			}
			if (!treeish) {
				throw new Error('Branch checkout requires a non-empty treeish.');
			}

			const changeset = this._getCheckoutChangeset(sessionId);
			if (!changeset) {
				throw new Error('Branch checkout is not available for this session.');
			}

			const checkedOut = await this._invokeCheckoutOperation(changeset, treeish);
			if (checkedOut) {
				// The host forgets a pull request checked out before, too
				setCheckedOutPullRequest(sessionId, undefined);
				await provider.setSessionConfigValue(sessionId, chat, property, value);
			}
		});
		provider.trackSessionConfigOperation(sessionId, configOperation);
		await configOperation;
	}

	/**
	 * Sets the isolation of the draft `sessionId` and its {@link SessionConfigKey.WorktreeFolders}, which
	 * the isolation write re-resolves, so the folders are written to the configuration it resolves to.
	 */
	private async _setIsolationWithWorktreeFolders(provider: IAgentHostSessionsProvider, sessionId: string, chat: URI, property: string, isolation: unknown, worktreeFolders: 'primary' | 'all'): Promise<void> {
		const setsWorktreeFolders = () => {
			const config = provider.getSessionConfig(sessionId, chat);
			const schema = config?.schema.properties[SessionConfigKey.WorktreeFolders];
			return !!schema?.enum?.includes(worktreeFolders) && isSessionConfigWritable(schema, true)
				&& (config?.values[SessionConfigKey.WorktreeFolders] ?? schema.default) !== worktreeFolders;
		};
		if (!setsWorktreeFolders() || provider.getSessionConfig(sessionId, chat)?.values[property] !== isolation) {
			await provider.setSessionConfigValue(sessionId, chat, property, isolation);
		}
		if (setsWorktreeFolders()) {
			await provider.setSessionConfigValue(sessionId, chat, SessionConfigKey.WorktreeFolders, worktreeFolders);
		}
	}

	private async _invokeCheckoutOperation(changeset: ISessionChangeset, treeish: string): Promise<boolean> {
		let errorMessage: string | undefined;
		try {
			await changeset.invokeOperation(
				AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				undefined,
				checkoutOperationMeta(treeish),
			);

			return true;
		} catch (error) {
			if (!(error instanceof ProtocolError) || !isCheckoutOperationDirtyWorkingTreeErrorData(error.data)) {
				throw error;
			}

			errorMessage = error instanceof Error ? error.message : String(error);
		}

		const { result } = await this._dialogService.prompt<CheckoutOperationPreAction>({
			type: 'warning',
			message: localize('agentHostSessionConfigPicker.checkoutDirty', "Your local changes would be overwritten when checking out '{0}'.", treeish),
			detail: new MarkdownString(errorMessage),
			buttons: [
				{
					label: localize('agentHostSessionConfigPicker.checkoutStash', "Stash & Checkout"),
					run: () => CheckoutOperationPreAction.Stash,
				},
				{
					label: localize('agentHostSessionConfigPicker.checkoutCommit', "Commit & Checkout"),
					run: () => CheckoutOperationPreAction.Commit,
				},
			],
			cancelButton: true,
		});
		if (!result) {
			return false;
		}

		await changeset.invokeOperation(
			AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
			undefined,
			checkoutOperationMeta(treeish, result),
		);

		return true;
	}

	protected _requiresBranchCheckout(provider: IAgentHostSessionsProvider, sessionId: string, property: string): boolean {
		const config = this._getSessionConfig(provider, sessionId);
		const workspace = config && getSessionWorkspaceProperties(config.schema);
		return property === workspace?.baseBranch?.key
			&& workspace.isolationKey === SessionConfigKey.Isolation
			&& provider.getCreateSessionConfig(sessionId) !== undefined
			&& config?.values[SessionConfigKey.Isolation] === 'folder';
	}

	/** The chat this picker configures for `sessionId`: the chat its host shows of the session, or the session's main chat. */
	protected _getChat(provider: IAgentHostSessionsProvider, sessionId: string): URI | undefined {
		const session = this._session.get();
		return session?.sessionId === sessionId
			? this._chat.get()?.resource
			: provider.getSessions().find(candidate => candidate.sessionId === sessionId)?.mainChat.get().resource;
	}

	private _requireChat(provider: IAgentHostSessionsProvider, sessionId: string): URI {
		const chat = this._getChat(provider, sessionId);
		if (!chat) {
			throw new Error(`Cannot configure unknown session '${sessionId}'.`);
		}
		return chat;
	}

	protected _getSessionConfig(provider: IAgentHostSessionsProvider, sessionId: string): ResolveSessionConfigResult | undefined {
		const chat = this._getChat(provider, sessionId);
		return chat && provider.getSessionConfig(sessionId, chat);
	}

	protected _isPickerDisabled(provider: IAgentHostSessionsProvider, sessionId: string, property: string): boolean {
		const chat = this._getChat(provider, sessionId);
		// Checkout operations hydrate after the draft config; their absence does not make the schema read-only.
		return (!!chat && provider.isSessionConfigResolving(sessionId, chat).get())
			|| (this._requiresBranchCheckout(provider, sessionId, property) && !this._getCheckoutChangeset(sessionId));
	}

	protected _getCheckoutChangeset(sessionId: string): ISessionChangeset | undefined {
		const session = this._session.get();
		if (session?.sessionId !== sessionId) {
			return undefined;
		}

		return this._chat.get()?.changesets.get()?.find(changeset =>
			changeset.id === UNCOMMITTED_CHANGES_CHANGESET_ID
			&& changeset.operations.get().some(operation => operation.id === AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID)
		);
	}

	/** Returns the changeset that supports branch creation when the current session can set a base branch. */
	protected _getCreateBranchChangeset(provider: IAgentHostSessionsProvider, sessionId: string): ISessionChangeset | undefined {
		const session = this._session.get();
		if (!provider.supportsCreateBranch || session?.sessionId !== sessionId || provider.getCreateSessionConfig(sessionId) === undefined) {
			return undefined;
		}
		const config = this._getSessionConfig(provider, sessionId);
		const workspace = config && getSessionWorkspaceProperties(config.schema);
		const branch = workspace?.baseBranch;
		// New Worktree creates its own branch when the session starts.
		if (!config || !workspace || readSessionIsolation(workspace.isolation, config.values[workspace.isolationKey] ?? workspace.isolation?.schema.default) !== 'folder') {
			return undefined;
		}
		if (!branch?.schema.enumDynamic || !isSessionConfigWritable(branch.schema, true)) {
			return undefined;
		}
		if (!session.workspace.get()?.folders[0]?.gitRepository) {
			return undefined;
		}
		const changeset = this._getCheckoutChangeset(sessionId);
		const checkout = changeset?.operations.get().find(operation => operation.id === AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID);
		// A declined confirmation resolves invokeOperation without indicating that Git did not run.
		return checkout && !checkout.confirmation ? changeset : undefined;
	}

	/**
	 * Coordinates branch creation from the current HEAD or a selected source, then asks the host to create it.
	 * @param from Whether to ask for a starting branch or tag before asking for the new branch name.
	 */
	protected async _createBranch(provider: IAgentHostSessionsProvider, sessionId: string, property: string, branches: Promise<readonly SessionConfigValueItem[] | undefined> | undefined, from = false): Promise<void> {
		if (!this._isCurrentSession(provider, sessionId) || this._isPickerDisabled(provider, sessionId, property)) {
			return;
		}
		const config = this._getSessionConfig(provider, sessionId);
		const schema = config?.schema.properties[property];
		if (!config || !schema || !isSessionConfigWritable(schema, true) || !this._getCreateBranchChangeset(provider, sessionId)) {
			return;
		}
		const chat = this._requireChat(provider, sessionId);
		const workspaceUri = this._session.get()?.workspace.get()?.uri;
		const context: ICreateBranchContext = { property, branchValue: config.values[property], chat, workspaceUri };
		const focusProperty = this._property ?? property;
		this._propertyTriggers.get(focusProperty)?.focus();
		const inputDisposables = new DisposableStore();
		this._branchCreationInput.value = inputDisposables;
		try {
			const cancellation = new CancellationTokenSource();
			inputDisposables.add(toDisposable(() => cancellation.dispose(true)));
			const token = cancellation.token;
			const repository = this._getRepositoryBranchState(sessionId);
			let startPoint = 'HEAD';
			let sourceLabel = repository.branchName ?? startPoint;
			if (from) {
				const loading = inputDisposables.add(this._quickInputService.createInputBox());
				loading.placeholder = localize('agentHostSessionConfig.createBranch.selectSource', "Select a branch or tag to create the new branch from");
				loading.busy = true;
				const cancelLoading = inputDisposables.add(loading.onDidHide(() => cancellation.cancel()));
				loading.show();
				this._trackCreateBranchInputFocus(provider, sessionId, focusProperty, inputDisposables);
				const sourceDetails = await raceCancellationError(provider.getBranchCreationSources(sessionId), token);
				if (token.isCancellationRequested || !this._isCurrentSession(provider, sessionId)) {
					return;
				}
				const head = sourceDetails.find(source => source.value === 'HEAD') ?? {
					value: 'HEAD',
					label: localize('agentHostSessionConfig.createBranch.unknownHead', "HEAD (Commit Details Unavailable)"),
				};
				// Rich sources include remote branches and tags; older hosts provide only ordinary completions.
				const sources = sourceDetails.some(source => source.value === 'HEAD')
					? sourceDetails
					: await raceCancellationError(provider.getSessionConfigCompletions(sessionId, property), token);
				const items = getCreateBranchSourceItems(head, sources, repository.defaultBranchName, repository.defaultRemoteBranchName);
				inputDisposables.delete(cancelLoading);
				const sourcePromise = this._quickInputService.pick(items, {
					value: loading.value,
					placeHolder: localize('agentHostSessionConfig.createBranch.selectSource', "Select a branch or tag to create the new branch from"),
					matchOnDetail: true,
					sortByLabel: false,
				}, token);
				this._trackCreateBranchInputFocus(provider, sessionId, focusProperty, inputDisposables);
				const source = await sourcePromise;
				if (!source || token.isCancellationRequested || !this._isCurrentSession(provider, sessionId)) {
					return;
				}
				startPoint = source.value;
				sourceLabel = source.detail
					? localize('agentHostSessionConfig.createBranch.sourceDetails', "{0} ({1})", source.label, source.detail)
					: source.label;
			}
			const branchNamePromise = this._quickInputService.input({
				prompt: localize('agentHostSessionConfig.createBranch.prompt', "Enter a name for the new branch, starting from '{0}'.", sourceLabel),
				placeHolder: localize('agentHostSessionConfig.createBranch.placeholder', "Branch name"),
				ignoreFocusLost: true,
				validateInput: async name => {
					const invalidName = validateCreateBranchName(name, []);
					if (invalidName || !branches) {
						return invalidName;
					}
					const input: (IQuickInput & { readonly value?: string }) | undefined = this._quickInputService.currentQuickInput;
					const existingBranches = await raceCancellation(branches, token);
					if (input?.value !== undefined && input.value !== name) {
						return localize('agentHostSessionConfig.createBranch.nameChanged', "The branch name changed. Press Enter to submit the current name.");
					}
					return validateCreateBranchName(name, existingBranches ?? []);
				},
			}, token);
			this._trackCreateBranchInputFocus(provider, sessionId, focusProperty, inputDisposables);
			const branchName = await branchNamePromise;
			if (branchName === undefined || token.isCancellationRequested || !this._isCurrentSession(provider, sessionId)) {
				return;
			}
			// Keep repository configuration operations for this session ordered.
			const operation = repositoryConfigSequencer.queue(sessionId, () => this._runCreateBranchOperation(provider, sessionId, context, branchName, startPoint));
			provider.trackSessionConfigOperation(sessionId, operation);
			await operation;
		} catch (error) {
			if (!isCancellationError(error)) {
				this._notificationService.error(error);
			}
		} finally {
			if (this._branchCreationInput.value === inputDisposables) {
				this._branchCreationInput.clear();
			}
		}
	}

	/** Restores focus to the branch picker if a Quick Input outlives its trigger element. */
	private _trackCreateBranchInputFocus(provider: IAgentHostSessionsProvider, sessionId: string, focusProperty: string, inputDisposables: DisposableStore): void {
		const input = this._quickInputService.currentQuickInput;
		const trigger = this._propertyTriggers.get(focusProperty);
		if (!input || !trigger) {
			return;
		}
		inputDisposables.add(input.onWillHide(({ reason }) => {
			if (reason !== QuickInputHideReason.Blur && !trigger.isConnected && dom.getActiveElement()?.closest('.quick-input-widget')) {
				// Quick Input cannot restore a replaced trigger; focus its replacement after hiding.
				queueMicrotask(() => {
					if (!this._quickInputService.currentQuickInput && this._isCurrentSession(provider, sessionId)) {
						this._propertyTriggers.get(focusProperty)?.focus();
					}
				});
			}
		}));
	}

	/**
	 * Creates the branch on the agent host and selects it, unless the session, chat,
	 * workspace, or branch changed since the user started creating it. Selecting
	 * worktree isolation meanwhile makes {@link _getCreateBranchChangeset} return nothing.
	 */
	private async _runCreateBranchOperation(provider: IAgentHostSessionsProvider, sessionId: string, context: ICreateBranchContext, branchName: string, startPoint: string): Promise<void> {
		if (!this._isCurrentSession(provider, sessionId)) {
			return;
		}
		const { property, branchValue, chat, workspaceUri } = context;
		const currentConfig = this._getSessionConfig(provider, sessionId);
		const changeset = this._getCreateBranchChangeset(provider, sessionId);
		if (!changeset
			|| provider.isSessionConfigResolving(sessionId, this._requireChat(provider, sessionId)).get()
			|| !isEqual(this._getChat(provider, sessionId), chat)
			|| !isEqual(this._session.get()?.workspace.get()?.uri, workspaceUri)
			|| currentConfig?.values[property] !== branchValue) {
			return;
		}
		await changeset.invokeOperation(AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, undefined, createBranchOperationMeta(branchName, startPoint));
		if (workspaceUri && isEqual(provider.getDraftWorkspaceUri(sessionId), workspaceUri)) {
			// Once Git succeeds, update the captured draft even if another session became active.
			await provider.setSessionConfigValue(sessionId, chat, property, branchName);
		}
	}

	private _withCreateBranchAction(provider: IAgentHostSessionsProvider, sessionId: string, property: string, isBranchPicker: boolean, items: IActionListItem<IConfigPickerItem>[], branchCompletions: Promise<readonly SessionConfigValueItem[] | undefined> | undefined): IActionListItem<IConfigPickerItem>[] {
		return isBranchPicker && this._getCreateBranchChangeset(provider, sessionId)
			? [...items, ...(items.length ? [{ kind: ActionListItemKind.Separator }] : []), {
				kind: ActionListItemKind.Action,
				label: CREATE_BRANCH_LABEL,
				showAlways: true,
				group: { title: '', icon: Codicon.gitBranchCreate },
				item: { id: CREATE_BRANCH_ACTION_ID, value: '', label: CREATE_BRANCH_LABEL, run: () => { void this._createBranch(provider, sessionId, property, branchCompletions).catch(onUnexpectedError); } },
			}, {
				kind: ActionListItemKind.Action,
				label: CREATE_BRANCH_FROM_LABEL,
				showAlways: true,
				group: { title: '', icon: Codicon.gitBranchCreate },
				item: { id: `${CREATE_BRANCH_ACTION_ID}:from`, value: '', label: CREATE_BRANCH_FROM_LABEL, run: () => { void this._createBranch(provider, sessionId, property, branchCompletions, true).catch(onUnexpectedError); } },
			}]
			: items;
	}

	protected _renderTrigger(trigger: HTMLElement, sessionId: string, property: string, schema: SessionConfigPropertySchema, value: unknown | undefined, isReadOnly: boolean): void {
		dom.clearNode(trigger);

		const presentation = this._presentationProperty(sessionId, property);
		const pullRequest = presentation === SessionConfigKey.Branch ? this._getPickedPullRequest(sessionId, property, value) : undefined;
		if (pullRequest) {
			this._renderPullRequestTrigger(trigger, schema, pullRequest.label, pullRequest.inWorktree, isReadOnly);
			return;
		}
		// In a session of several repositories, the chip names the repository its branch is of: [repo] name +N [branch] branch
		const repositoryName = this._getScopedRepositoryName(sessionId, presentation);
		const listsRepositories = !!repositoryName && this._listsRepositories(sessionId);
		let badge: HTMLElement | undefined;
		if (repositoryName) {
			// A direct child of the trigger, so the icon is sized and spaced as the branch icon
			dom.append(trigger, renderIcon(Codicon.repo)).classList.add('sessions-chat-repository-icon');
			const repository = dom.append(trigger, dom.$('span.sessions-chat-repository'));
			dom.append(repository, dom.$('span.sessions-chat-repository-name', undefined, repositoryName));
			// A badge after the repository name counts the other repositories the chip lists; the aria label names them
			badge = listsRepositories ? dom.append(repository, dom.$('span.sessions-chat-repository-count', { 'aria-hidden': 'true' })) : undefined;
		}
		const icon = getConfigIcon(presentation, value);
		const iconElement = icon
			? dom.append(trigger, renderIcon(icon))
			: undefined;

		const labelSpan = dom.append(trigger, dom.$('span.sessions-chat-dropdown-label'));
		const label = this._getLabel(sessionId, property, schema, value);
		labelSpan.textContent = label;
		// What the chip tells of its repositories, as they are now: it opens their list, so it tells the branch of each
		const describe = (reader: IReader | undefined): IBranchChipDescription => {
			const repositories = listsRepositories ? this._repositoryBranches.read(reader) : [];
			if (repositories.length < 2) {
				return { title: withRepositoryName(schema.title, repositoryName), ariaValue: label, description: withRepositoryName(schema.description ?? schema.title, repositoryName), otherRepositories: 0 };
			}
			const otherRepositories = repositories.filter(repository => !repository.isDefault);
			const otherBranches = otherRepositories.map(repository => localize({ key: 'agentHostSessionConfig.repositoryBranch', comment: ['{0} is a repository, {1} its branch'] }, "{0}: {1}", repository.name, this._getRepositoryBaseBranch(sessionId, repository) ?? '?'));
			const branches = [localize({ key: 'agentHostSessionConfig.defaultRepositoryBranch', comment: ['{0} is a repository, {1} its branch'] }, "{0} (default): {1}", repositoryName, label), ...otherBranches];
			// As the chip reads: the repository and its badge, then the branch, then the branches of the repositories the badge counts
			const countedRepositoryName = otherRepositories.length === 1
				? localize({ key: 'agentHostSessionConfig.repositoryAndOtherRepository', comment: ['{0} is the name of a repository, {1} the number of other repositories, which is 1'] }, "{0}, {1} other repository", repositoryName, otherRepositories.length)
				: localize({ key: 'agentHostSessionConfig.repositoryAndOtherRepositories', comment: ['{0} is the name of a repository, {1} the number of other repositories'] }, "{0}, {1} other repositories", repositoryName, otherRepositories.length);
			return { title: withRepositoryName(schema.title, countedRepositoryName), ariaValue: [label, ...otherBranches].join(', '), description: branches.join('\n'), otherRepositories: otherRepositories.length };
		};
		const initial = describe(undefined);
		if (badge) {
			badge.textContent = `+${initial.otherRepositories}`;
		}
		trigger.setAttribute('aria-label', triggerAriaLabel(initial.title, initial.ariaValue, isReadOnly, false));

		if (presentation === SessionConfigKey.Branch && icon && iconElement) {
			this._trackBranchRepositoryState(trigger, iconElement, icon, badge, describe, value, isReadOnly);
		} else if (property === SessionConfigKey.AutoApprove) {
			trigger.classList.toggle('warning', value === 'autopilot' || value === 'assisted');
			trigger.classList.toggle('info', value === 'autoApprove');
		}
	}

	/** The Branch chip of a new session started from the pull request labeled `label` instead of a base branch. */
	private _renderPullRequestTrigger(trigger: HTMLElement, schema: SessionConfigPropertySchema, label: string, inWorktree: boolean, isReadOnly: boolean): void {
		dom.append(trigger, renderIcon(Codicon.gitPullRequest));
		dom.append(trigger, dom.$('span.sessions-chat-dropdown-label')).textContent = label;
		trigger.setAttribute('aria-label', triggerAriaLabel(schema.title, label, isReadOnly, false));
		const description = inWorktree
			? localize('agentHostSessionConfig.pullRequestHover', "Starts from pull request {0} in a new worktree", label)
			: localize('agentHostSessionConfig.checkedOutPullRequestHover', "Starts from pull request {0}, checked out in this folder", label);
		this._renderDisposables.add(this._hoverService.setupManagedHover(this._hoverDelegate, trigger, () => this._pickerVisibility.visibility.read(undefined).branch
			? this._keybindingService.appendKeybinding(description, FOCUS_NEW_SESSION_BRANCH_PICKER_COMMAND_ID)
			: description));
	}

	/**
	 * The pull request the new session `sessionId` starts from instead of a base branch: in a new worktree of it, or, when
	 * the session works in its folder, on its head branch, which `branch`, the value of its base branch `property`, is.
	 * Shown whatever the setting offering pull requests, as the session starts from it all the same.
	 */
	private _getPickedPullRequest(sessionId: string, property: string, branch: unknown): { readonly label: string; readonly inWorktree: boolean } | undefined {
		const session = this._session.get();
		const provider = session?.sessionId === sessionId ? this._getProvider(session.providerId, sessionId) : undefined;
		return provider && provider.getCreateSessionConfig(sessionId) !== undefined
			? getPickedPullRequest(sessionId, getSessionPullRequestUrl(this._getSessionConfig(provider, sessionId)?.values), this._requiresBranchCheckout(provider, sessionId, property) ? branch : undefined)
			: undefined;
	}

	private _isBranchPickerPullRequestsEnabled(): boolean {
		return this._configurationService.getValue<boolean>(BRANCH_PICKER_PULL_REQUESTS_SETTING) === true;
	}

	/**
	 * The GitHub repository whose pull requests the base branch picker of the new session `sessionId` lists, when its
	 * host can start the session's draft from one: in a new worktree of the pull request, or, when it works in its
	 * folder, by checking the pull request's head branch out there. Not offered for a session of several Git
	 * repositories, nor for one in a Dev Container, whose worktree is prepared before its first request would bring the
	 * pull request.
	 */
	private _getPullRequestRepository(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema): { readonly owner: string; readonly repo: string } | undefined {
		const config = this._getSessionConfig(provider, sessionId);
		if (!this._isBranchPickerPullRequestsEnabled() || provider.supportsPullRequestCheckout !== true || !config || !schema.enumDynamic || provider.getCreateSessionConfig(sessionId) === undefined || this._hasSeveralGitRepositories.get() || provider.isDevContainerEnabled?.(sessionId) === true) {
			return undefined;
		}
		const workspace = getSessionWorkspaceProperties(config.schema);
		if (workspace.isolationKey !== SessionConfigKey.Isolation || property !== workspace.baseBranchKey || !isSessionConfigWritable(config.schema.properties[SessionConfigKey.PullRequestUrl], true)) {
			return undefined;
		}
		const isolation = config.values[SessionConfigKey.Isolation] ?? workspace.isolation?.schema.default;
		if (this._requiresBranchCheckout(provider, sessionId, property) ? !this._getCheckoutChangeset(sessionId) : isolation !== 'worktree') {
			return undefined;
		}
		const gitHubInfo = this._session.get()?.workspace.get()?.folders[0]?.gitRepository?.gitHubInfo.get();
		return gitHubInfo && { owner: gitHubInfo.owner, repo: gitHubInfo.repo };
	}

	/**
	 * Starts the new session `sessionId` from `pullRequest` rather than a base branch: in a new worktree of the pull
	 * request, or, when the session works in its folder, by checking its head branch out in the folder. Which one is
	 * decided once the repository writes queued before it are done, as they can change the isolation.
	 */
	private async _selectPullRequest(provider: IAgentHostSessionsProvider, sessionId: string, property: string, repository: { readonly owner: string; readonly repo: string }, pullRequest: IGitHubPullRequestSummary): Promise<void> {
		if (!this._isCurrentSession(provider, sessionId) || this._isPickerDisabled(provider, sessionId, property)) {
			return;
		}
		const pullRequestUrl = createPullRequestUrl(repository.owner, repository.repo, pullRequest.number, this._gitHubService.enterpriseHost);
		rememberPullRequestLabel(pullRequestUrl, pullRequest);
		reportNewChatPickerClosed(this._telemetryService, {
			id: 'NewChatAgentHostSessionConfigPicker',
			name: `NewChatAgentHostSessionConfigPicker.${property}`,
			optionIdBefore: undefined,
			optionIdAfter: undefined,
			optionLabelBefore: undefined,
			optionLabelAfter: undefined,
			isPII: true,
		});
		const chat = this._requireChat(provider, sessionId);
		const startInWorktree = () => provider.setSessionConfigValue(sessionId, chat, SessionConfigKey.PullRequestUrl, pullRequestUrl);
		const configOperation = repositoryConfigSequencer.queue(sessionId, async () => {
			if (!this._requiresBranchCheckout(provider, sessionId, property)) {
				return startInWorktree();
			}
			const changeset = this._getCheckoutChangeset(sessionId);
			if (!changeset) {
				throw new Error('Branch checkout is not available for this session.');
			}
			try {
				await changeset.invokeOperation(AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, undefined, checkoutOperationMeta(pullRequest.headRef, undefined, pullRequestUrl));
			} catch (error) {
				const dirty = error instanceof ProtocolError && isCheckoutOperationDirtyWorkingTreeErrorData(error.data);
				if (!dirty && !(error instanceof ProtocolError && isCheckoutOperationBranchConflictErrorData(error.data))) {
					throw error;
				}
				// The local changes, or the local branch of the head branch's name, stay as they are: the pull request is checked out in a new worktree instead
				const { result } = await this._dialogService.prompt({
					type: 'warning',
					message: dirty
						? localize('agentHostSessionConfigPicker.pullRequestCheckoutDirty', "Your local changes would be overwritten when checking out pull request #{0}.", pullRequest.number)
						: localize('agentHostSessionConfigPicker.pullRequestCheckoutBranchConflict', "The local branch '{0}' differs from the branch of pull request #{1}.", pullRequest.headRef, pullRequest.number),
					detail: dirty
						? localize('agentHostSessionConfigPicker.pullRequestCheckoutDirtyDetail', "Check out the pull request in a new worktree instead, leaving your local changes in this folder.")
						: localize('agentHostSessionConfigPicker.pullRequestCheckoutBranchConflictDetail', "Check out the pull request in a new worktree instead, leaving your local branch as it is."),
					buttons: [{ label: localize('agentHostSessionConfigPicker.pullRequestCheckoutWorktree', "Checkout in Worktree"), run: () => true }],
					cancelButton: true,
				});
				return result ? startInWorktree() : undefined;
			}
			setCheckedOutPullRequest(sessionId, pullRequest);
			await provider.setSessionConfigValue(sessionId, chat, property, pullRequest.headRef);
		});
		provider.trackSessionConfigOperation(sessionId, configOperation);
		await configOperation;
	}

	/**
	 * Keeps the Branch chip's glyph, aria label, and hover in sync with the
	 * checked-out branch and uncommitted-changes count reported by the agent host.
	 *
	 * The chip only adopts the dirty state when its selected base branch matches
	 * the repository's checked-out branch. Picker rows apply the same rule.
	 *
	 * The state is patched onto the existing nodes rather than routed through
	 * `_renderConfigPickers`, which tears the whole chip row down: the host
	 * re-probes git whenever it observes a file change, so a flip while the
	 * user has the branch dropdown open would otherwise destroy its anchor.
	 */
	private _trackBranchRepositoryState(trigger: HTMLElement, iconElement: HTMLElement, icon: ThemeIcon, badge: HTMLElement | undefined, describe: (reader: IReader) => IBranchChipDescription, value: unknown | undefined, isReadOnly: boolean): void {
		let appliedHoverContent: string | undefined;
		const hover = this._renderDisposables.add(new MutableDisposable<IDisposable>());

		this._renderDisposables.add(autorun(reader => {
			// Only a positive count counts as uncommitted changes. `undefined`
			// means the host has not reported git state — an untrusted folder,
			// no connection, a folder that isn't a repository, or a worktree
			// still resolving its directory — and an unknown state must never
			// render as if the repository were dirty.
			const session = this._session.read(reader);
			const repository = session?.workspace.read(reader)?.folders[0]?.gitRepository;
			const uncommittedChanges = typeof value === 'string'
				? getBranchUncommittedChanges(value, repository?.branchName, repository?.uncommittedChanges)
				: undefined;
			const hasUncommittedChanges = uncommittedChanges !== undefined;
			const { title, ariaValue, description, otherRepositories } = describe(reader);

			iconElement.className = '';
			iconElement.classList.add(...ThemeIcon.asClassNameArray(hasUncommittedChanges ? Codicon.gitBranchChanges : icon));
			trigger.setAttribute('aria-label', triggerAriaLabel(title, ariaValue, isReadOnly, hasUncommittedChanges));
			if (badge) {
				badge.textContent = `+${otherRepositories}`;
				badge.hidden = otherRepositories === 0;
			}

			const content = !hasUncommittedChanges
				? description
				: uncommittedChanges === 1
					? localize('agentHostSessionConfig.branchHoverUncommittedChangeWithDescription', "{0}, {1} uncommitted file", description, uncommittedChanges)
					: localize('agentHostSessionConfig.branchHoverUncommittedChangesWithDescription', "{0}, {1} uncommitted files", description, uncommittedChanges);

			// This autorun re-runs for any workspace change, not just an
			// uncommitted-changes flip, so only touch the hover when the text
			// actually changed — and clear the old one *before* registering the
			// replacement. `IHoverService` keys its keyboard-accessible hovers
			// by target element and the outgoing disposable deletes that key
			// unconditionally, so registering first would leave the trigger
			// unreachable via `workbench.action.showHover`.
			if (appliedHoverContent !== content) {
				appliedHoverContent = content;
				hover.clear();

				hover.value = content
					? this._hoverService.setupManagedHover(this._hoverDelegate, trigger, () => this._pickerVisibility.visibility.read(undefined).branch ? this._keybindingService.appendKeybinding(content, FOCUS_NEW_SESSION_BRANCH_PICKER_COMMAND_ID) : content)
					: undefined;
			}
		}));
	}

	/**
	 * Whether the isolation property should render as a checkbox
	 * (Worktree on/off) rather than a dropdown. Only on non-phone
	 * layouts and only when the schema offers both folder and worktree.
	 */
	protected _shouldRenderIsolationAsCheckbox(schema: SessionConfigPropertySchema): boolean {
		return !isPhoneLayout(this._layoutService)
			&& Array.isArray(schema.enum)
			&& schema.enum.includes('worktree')
			&& (schema.enum.includes('folder') || schema.enum.includes('workspace'));
	}

	private _renderIsolationCheckbox(provider: IAgentHostSessionsProvider, sessionId: string, schema: SessionConfigPropertySchema, value: unknown | undefined, isReadOnly: boolean, isLoading: boolean): void {
		const label = NEW_WORKTREE_LABEL;
		const worktreeIndex = schema.enum?.indexOf('worktree') ?? -1;
		const checked = value === 'worktree';
		const combinationDisabled = !this._isDevContainerWorktreeEnabled()
			&& provider.isDevContainerEnabled?.(sessionId) === true
			&& !checked;
		const tooltip = combinationDisabled
			? localize('agentHostSessionConfig.isolation.devContainerDisabled', "New Worktree cannot be combined with Dev Container execution.")
			: (worktreeIndex >= 0 ? schema.enumDescriptions?.[worktreeIndex] : undefined) ?? schema.description ?? schema.title;

		let control = this._isolationCheckbox.value;
		if (!control || control.sessionId !== sessionId) {
			control = new ConfigCheckboxControl(
				sessionId,
				label,
				'sessions-chat-isolation-checkbox',
				this._hoverService,
				checked => this._applyIsolationValue(sessionId, checked),
				'sessions.newSession.isolation',
			);
			this._isolationCheckbox.value = control;
			this._container?.prepend(control.slot);
		}
		control.update(checked, isReadOnly || combinationDisabled, isLoading, tooltip);
	}

	private _isDevContainerWorktreeEnabled(): boolean {
		return isDevContainerWorktreeEnabled(this._session.get()?.workspace.get()?.uri, this._configurationService);
	}

	private _applyIsolationValue(sessionId: string, checked: boolean): void {
		const session = this._session.get();
		if (!session || session.sessionId !== sessionId) {
			return;
		}
		const provider = this._getProvider(session.providerId, session.sessionId);
		const resolvedConfig = provider && this._getSessionConfig(provider, sessionId);
		const isolationProperty = resolvedConfig && getSessionWorkspaceProperties(resolvedConfig.schema).isolation;
		if (!provider || !resolvedConfig || !isolationProperty) {
			return;
		}
		const { key: property, schema } = isolationProperty;
		const before = resolvedConfig.values[property] ?? schema.default;
		const nextValue = writeSessionIsolation(isolationProperty, checked ? 'worktree' : 'folder');
		if (nextValue === undefined || !isSessionConfigWritable(schema, provider.getCreateSessionConfig(sessionId) !== undefined)) {
			return;
		}
		reportNewChatPickerClosed(this._telemetryService, {
			id: 'NewChatAgentHostSessionConfigPicker',
			name: `NewChatAgentHostSessionConfigPicker.${property}`,
			optionIdBefore: typeof before === 'string' ? before : undefined,
			optionIdAfter: nextValue,
			optionLabelBefore: typeof before === 'string' ? this._getLabel(sessionId, property, schema, before) : undefined,
			optionLabelAfter: this._getLabel(sessionId, property, schema, nextValue),
			isPII: false,
		});
		this._setSessionConfigValue(provider, sessionId, property, nextValue).catch(onUnexpectedError);
	}

	/**
	 * Shows the picker for `property` below `trigger`, focusing the option for `focusValue`, if any, rather than the selected one.
	 * The base branch picker of a session of several repositories lists the repositories first, unless `showDefaultRepositoryBranches`.
	 */
	protected async _showPicker(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, trigger: HTMLElement, focusValue?: string, showDefaultRepositoryBranches = false): Promise<void> {
		if (!isSessionConfigWritable(schema, provider.getCreateSessionConfig(sessionId) !== undefined) || this._actionWidgetService.isVisible || !this._isCurrentSession(provider, sessionId)) {
			return;
		}
		// Mobile bottom-sheet override dispatches through this entry
		// point, so guard here for both invocation paths.
		if (this._isPickerDisabled(provider, sessionId, property)) {
			return;
		}

		const presentation = this._presentationProperty(sessionId, property);
		if (presentation === 'newBranch' && !schema.enum && !schema.enumDynamic) {
			const value = await this._quickInputService.input({
				title: schema.title,
				prompt: schema.description,
				value: String(this._getSessionConfig(provider, sessionId)?.values[property] ?? schema.default ?? ''),
			});
			if (value !== undefined && this._isCurrentSession(provider, sessionId)) {
				await this._setSessionConfigValue(provider, sessionId, property, value);
			}
			return;
		}
		const listsRepositories = presentation === SessionConfigKey.Branch && this._listsRepositories(sessionId);
		if (listsRepositories && !showDefaultRepositoryBranches) {
			this._showRepositoryList(provider, sessionId, property, schema, trigger, this._repositoryBranches.get());
			return;
		}
		const isAutoApproveProperty = property === SessionConfigKey.AutoApprove;
		const config = this._getSessionConfig(provider, sessionId);
		const currentValue = this._getPickerValue(provider, sessionId, property, schema, config?.values[property] ?? schema.default);
		const isBranchPicker = presentation === SessionConfigKey.Branch;
		const branchCompletionsPromise = isBranchPicker && schema.enumDynamic
			? provider.getSessionConfigCompletions(sessionId, property)
			: undefined;
		let branchCompletions: readonly SessionConfigValueItem[] | undefined;
		let branchCompletionError: Error | undefined;
		const trackedBranchCompletionsPromise = branchCompletionsPromise?.then(
			completions => branchCompletions = completions,
			error => {
				branchCompletionError = error instanceof Error ? error : new Error(String(error));
				if (this._isCurrentSession(provider, sessionId)) {
					this._notificationService.error(branchCompletionError);
				}
				return undefined;
			},
		);
		if (trackedBranchCompletionsPromise) {
			// Fast local requests keep the existing open-with-items behavior. A request
			// still pending after this turn opens with a loading row and updates in place.
			await timeout(0);
			if (!this._isCurrentSession(provider, sessionId) || this._actionWidgetService.isVisible) {
				return;
			}
		}
		let pickerItems: readonly IConfigPickerItem[] = [];
		const isolationRecommendation = presentation === SessionConfigKey.Isolation ? this._isolationPresentation?.getRecommendation(sessionId) : undefined;
		const isolationKey = config && getSessionWorkspaceProperties(config.schema).isolation?.key;
		const repositoryConfigContainer = isBranchPicker
			? trigger.closest<HTMLElement>('.new-chat-repo-config-container')
			: undefined;
		const onShowChanges = isBranchPicker
			? () => this._showChanges()
			: undefined;
		// The pull requests the session can start from instead of a base branch, listed once they load
		const pullRequestRepository = isBranchPicker ? this._getPullRequestRepository(provider, sessionId, property, schema) : undefined;
		const pullRequests = pullRequestRepository && getBranchPickerPullRequests(this._gitHubService, pullRequestRepository.owner, pullRequestRepository.repo);
		let pullRequestsUnavailable = false;
		let pullRequestQuery = '';
		const getAppendPullRequests = (query: string | undefined): IBranchPickerContext['appendPullRequests'] => {
			// Without them, as when the repository has no open ones, all branches are listed as usual
			if (!pullRequests || !pullRequestRepository || pullRequestsUnavailable || (pullRequests.loaded && pullRequests.getAll().length === 0)) {
				return undefined;
			}
			return (actionItems, olderBranches) => appendPullRequestRows(actionItems, pullRequests, query, olderBranches, pullRequest => {
				this._selectPullRequest(provider, sessionId, property, pullRequestRepository, pullRequest).catch(error => {
					if (!isCancellationError(error)) {
						this._notificationService.error(error);
					}
				});
			});
		};
		const buildActionItems = async (query?: string) => {
			const waitingForBranches = branchCompletionsPromise && branchCompletions === undefined;
			const rawItems = waitingForBranches ? [] : await this._getItems(provider, sessionId, property, schema, query, branchCompletions);
			if (!this._isCurrentSession(provider, sessionId)) {
				return { optionItems: [], actionItems: [] };
			}
			const { items: filteredItems, policyRestricted } = applyAutoApproveFiltering(rawItems, property, this._configurationService);
			pickerItems = isolationRecommendation?.decorateOptions(filteredItems) ?? filteredItems;
			const filteredConfig = this._getSessionConfig(provider, sessionId);
			const filteredValue = this._getPickerValue(provider, sessionId, property, schema, filteredConfig?.values[property] ?? schema.default);
			const rows = toActionItems(presentation, pickerItems, filteredValue, policyRestricted, {
				...this._getRepositoryBranchState(sessionId),
				isWorktree: isolationKey !== undefined && filteredConfig?.values[isolationKey] === 'worktree',
				query,
				onShowChanges,
				appendPullRequests: getAppendPullRequests(query),
			}, getOrganizationDefaultApprovalLevel(this._configurationService));
			if (waitingForBranches) {
				const label = branchCompletionError
					? localize('agentHostSessionConfig.branchLoadFailed', "Unable to load branches")
					: localize('agentHostSessionConfig.branchLoading', "Loading branches...");
				rows.push({
					kind: ActionListItemKind.Action,
					label,
					group: { title: '', icon: branchCompletionError ? Codicon.warning : Codicon.loading },
					disabled: true,
				});
			}
			const optionItems = this._withCreateBranchAction(provider, sessionId, property, isBranchPicker, rows, trackedBranchCompletionsPromise);
			const items = isolationRecommendation?.appendItems(optionItems) ?? optionItems;
			const actionItems = listsRepositories && !query ? [...this._repositoryListBackItems(provider, sessionId, property, schema, trigger), ...items] : items;
			return { optionItems, actionItems };
		};
		const branchLoadPending = !!trackedBranchCompletionsPromise && branchCompletions === undefined && !branchCompletionError;
		const { optionItems, actionItems } = await buildActionItems();
		if (!actionItems.length) {
			return;
		}
		let pickerHidden = false;
		// Cancelled by the next search for more pull requests, or when the picker hides
		let pullRequestSearch: CancellationTokenSource | undefined;
		// Lists the pull requests loaded so far for the current filter, unless the user has typed past it. A list that
		// filters out everything is shown too, rather than the rows of the pull requests still loading.
		const updatePullRequestItems = async () => {
			const query = pullRequestQuery;
			const { actionItems: updatedItems } = await buildActionItems(query);
			if (!pickerHidden && query === pullRequestQuery) {
				this._actionWidgetService.updateItems(updatedItems, undefined, { preserveScrollPosition: true });
			}
		};
		const findMorePullRequests = (query: string) => {
			pullRequestQuery = query;
			pullRequestSearch?.dispose(true);
			pullRequestSearch = undefined;
			if (!pullRequests?.loaded || pickerHidden || pullRequestsUnavailable || !query.trim()) {
				return;
			}
			const search = pullRequestSearch = new CancellationTokenSource();
			// Once the user stops typing, as most queries are for a branch and each search can load several pages
			timeout(PULL_REQUEST_SEARCH_DELAY, search.token).then(() => pullRequests.findMore(query, search.token)).then(
				// A page loaded for a filter the user has typed past can hold matches of the current one
				loadedMore => loadedMore ? updatePullRequestItems() : undefined,
				() => { /* cancelled, or the pull requests loaded so far stay listed */ },
			).catch(onUnexpectedError);
		};

		const delegate: IActionListDelegate<IConfigPickerItem> = {
			onSelect: async item => {
				this._actionWidgetService.hide();
				if (item.run) {
					item.run();
					return;
				}
				if (item.disabled || !this._isCurrentSession(provider, sessionId) || this._isPickerDisabled(provider, sessionId, property)) {
					return;
				}
				if (presentation === SessionConfigKey.Isolation && !this._canSelectIsolation(provider, sessionId, item.value)) {
					return;
				}
				isolationRecommendation?.onSelect(item.value === WORKTREE_FOR_ALL_FOLDERS_VALUE ? 'worktree' : item.value);

				const currentItem = pickerItems.find(candidate => isSelectedValue(currentValue, candidate.value));
				reportNewChatPickerClosed(this._telemetryService, {
					id: 'NewChatAgentHostSessionConfigPicker',
					name: `NewChatAgentHostSessionConfigPicker.${property}`,
					optionIdBefore: typeof currentValue === 'string' ? currentValue : undefined,
					optionIdAfter: item.value,
					optionLabelBefore: currentItem?.label,
					optionLabelAfter: item.label,
					isPII: !!schema.enumDynamic,
				});

				if (isAutoApproveProperty && item.value !== 'default') {
					const confirmed = await confirmAutoApproveLevel(item.value, item.label, this._dialogService, this._storageService);
					if (!confirmed) {
						return;
					}
				}

				const nextValue = schema.type === 'boolean' ? item.value === 'true' : item.value;
				this._setSessionConfigValue(provider, sessionId, property, nextValue).catch(error => {
					if (!isCancellationError(error)) {
						this._notificationService.error(error);
					}
				});
			},
			onFilter: schema.enumDynamic
				? query => {
					findMorePullRequests(query);
					const getActionItems = async () => (await buildActionItems(query)).actionItems;
					return isBranchPicker ? getActionItems() : this._filterDelayer.trigger(getActionItems);
				}
				: undefined,
			onHide: () => {
				this._pickerOpenSequence++;
				this._pickerPresentation.clear();
				this._openedPickerSessionId = undefined;
				trigger.setAttribute('aria-expanded', 'false');
				repositoryConfigContainer?.removeAttribute(PICKER_OPEN_ATTRIBUTE);
				if (this._isCurrentSession(provider, sessionId)) {
					trigger.focus();
				}
			},
		};

		this._openedPickerSessionId = sessionId;
		const pickerOpenSequence = ++this._pickerOpenSequence;
		trigger.setAttribute('aria-expanded', 'true');
		repositoryConfigContainer?.setAttribute(PICKER_OPEN_ATTRIBUTE, 'true');
		const filterPlaceholder = localize('agentHostSessionConfig.filter', "Filter options...");
		this._actionWidgetService.show<IConfigPickerItem>(
			`agentHostSessionConfig.${property}`,
			false,
			actionItems,
			delegate,
			trigger,
			undefined,
			[],
			{
				getAriaLabel: item => {
					const label = item.badge
						? localize('agentHostSessionConfig.itemAriaLabelWithBadge', "{0}, {1}", item.label ?? '', item.badge)
						: item.label ?? '';
					const groupLabel = item.group?.title
						? localize('agentHostSessionConfig.itemAriaLabelWithGroup', "{0}, {1}", label, item.group.title)
						: label;
					return item.ariaDescription
						? localize('agentHostSessionConfig.itemAriaLabelWithDescription', "{0}, {1}", groupLabel, item.ariaDescription)
						: groupLabel;
				},
				getWidgetAriaLabel: () => localize('agentHostSessionConfig.ariaLabel', "{0} Picker", withRepositoryName(schema.title, this._getScopedRepositoryName(sessionId, presentation))),
			},
			isBranchPicker
				// Count the branches rather than the items, which add the default branch's remote only for worktrees.
				? {
					...getBranchPickerListOptions(branchCompletions?.length ?? (branchCompletionsPromise ? 11 : pickerItems.length), filterPlaceholder),
					title: schema.title,
					description: schema.description,
					// The pull requests a filter finds are not all listed without one
					...(pullRequests ? { showFilter: true, filterPlaceholder: localize('agentHostSessionConfig.filterBranchesAndPullRequests', "Filter branches and pull requests...") } : {}),
				}
				: {
					title: schema.title,
					description: schema.description,
					...(pickerItems.length > 10 ? { showFilter: true, filterPlaceholder } : {}),
					className: isolationRecommendation?.className,
					minWidth: isolationRecommendation?.minWidth ?? 255,
					anchorPosition: AnchorPosition.BELOW,
				},
		);
		this._pickerPresentation.value = combinedDisposable(
			toDisposable(() => {
				pickerHidden = true;
				pullRequestSearch?.dispose(true);
			}),
			isolationRecommendation?.onDidShow?.(optionItems, items => {
				this._actionWidgetService.updateItems(items, undefined, { preserveScrollPosition: true });
			}) ?? Disposable.None,
		);
		// Branch groups keep a fixed order, so focus the selected branch wherever it is listed.
		const focusId = focusValue ?? (isBranchPicker && typeof currentValue === 'string' ? currentValue : undefined);
		if (focusId !== undefined && actionItems.some(item => item.item?.id === focusId && !item.disabled)) {
			this._actionWidgetService.focusItemById(focusId);
		}
		if (branchLoadPending) {
			void trackedBranchCompletionsPromise?.then(async () => {
				if (pickerOpenSequence !== this._pickerOpenSequence || pickerHidden) {
					return;
				}
				await updatePullRequestItems();
			}).catch(onUnexpectedError);
		}
		// Pull requests loaded a moment ago are listed already
		if (pullRequests && !pullRequests.loaded) {
			pullRequests.load().catch(() => {
				// The branches stay listed without the pull requests
				pullRequestsUnavailable = true;
			}).then(async () => {
				if (pickerHidden) {
					return;
				}
				await updatePullRequestItems();
				// The user may have filtered before the first page loaded
				findMorePullRequests(pullRequestQuery);
			}).catch(onUnexpectedError);
		}
	}

	/**
	 * Whether the base branch picker of the new session `sessionId` lists its repositories first, to pick the branch of
	 * each: with several repositories, unless a worktree isolates the default folder only, whose branch is the only one
	 * the session starts from.
	 */
	private _listsRepositories(sessionId: string): boolean {
		const session = this._session.get();
		const provider = session?.sessionId === sessionId ? this._getProvider(session.providerId, sessionId) : undefined;
		if (!provider || provider.getCreateSessionConfig(sessionId) === undefined || this._repositoryBranches.get().length < 2) {
			return false;
		}
		const config = this._getSessionConfig(provider, sessionId);
		const isolation = config && getSessionWorkspaceProperties(config.schema).isolation;
		return !isolation || this._getPickerValue(provider, sessionId, isolation.key, isolation.schema, config.values[isolation.key] ?? isolation.schema.default) !== 'worktree';
	}

	/**
	 * Whether the new session `sessionId` creates a worktree for each of its Git repositories (New Worktree for All
	 * Folders), each from a base branch of its own: when the host takes those branches, else from the branch checked out.
	 */
	private _picksWorktreeFolderBranches(provider: IAgentHostSessionsProvider, sessionId: string): boolean {
		const config = this._getSessionConfig(provider, sessionId);
		const isolation = config && getSessionWorkspaceProperties(config.schema).isolation;
		return !!isolation && (config.values[isolation.key] ?? isolation.schema.default) === 'worktree' && config.values[SessionConfigKey.WorktreeFolders] === 'all'
			&& isSessionConfigWritable(config.schema.properties[SessionConfigKey.WorktreeFolderBranches], true);
	}

	/**
	 * The branch the session starts from in `repository`, a repository other than the default one: with a worktree of its
	 * own from a base branch of its own, the branch picked for it, else its default branch, as for the default
	 * repository's worktree; else the branch checked out in it.
	 */
	private _getRepositoryBaseBranch(sessionId: string, repository: IRepositoryBranch): string | undefined {
		const session = this._session.get();
		const provider = session?.sessionId === sessionId ? this._getProvider(session.providerId, sessionId) : undefined;
		return provider && this._picksWorktreeFolderBranches(provider, sessionId)
			? provider.getWorktreeFolderBranch(sessionId, repository.folder) ?? repository.defaultRemoteBranchName ?? repository.defaultBranchName ?? repository.branchName
			: repository.branchName;
	}

	/** The first step of the base branch picker of a session of several repositories: its repositories, with their branches. */
	private _showRepositoryList(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, trigger: HTMLElement, repositories: readonly IRepositoryBranch[]): void {
		const config = this._getSessionConfig(provider, sessionId);
		const defaultValue = config?.values[property] ?? schema.default;
		const defaultBranch = this._getLabel(sessionId, property, schema, defaultValue);
		const items = repositories.map((repository): IActionListItem<IConfigPickerItem> => {
			const baseBranch = repository.isDefault ? undefined : this._getRepositoryBaseBranch(sessionId, repository);
			const detail = repository.isDefault ? defaultBranch : baseBranch ?? '';
			// The branch is decorated as on the chip: with uncommitted changes when it is the one checked out and they exist
			const branch = repository.isDefault ? (typeof defaultValue === 'string' ? defaultValue : undefined) : baseBranch;
			const uncommittedChanges = branch !== undefined ? getBranchUncommittedChanges(branch, repository.branchName, repository.uncommittedChanges) : undefined;
			const branchIcon = getConfigIcon(SessionConfigKey.Branch, branch, uncommittedChanges !== undefined) ?? Codicon.gitBranch;
			// [branch] name as on the chip, and a chevron, as choosing the repository lists its branches
			const description = new MarkdownString(detail ? `$(${branchIcon.id}) ` : '', { supportThemeIcons: true }).appendText(detail).appendMarkdown(' $(chevron-right)');
			return {
				kind: ActionListItemKind.Action,
				label: repository.name,
				description,
				ariaDescription: uncommittedChanges !== undefined
					? localize({ key: 'agentHostSessionConfig.repositoryBranchUncommitted', comment: ['{0} is a branch, {1} how many uncommitted files it has, e.g. 2 uncommitted files'] }, "{0}, {1}", detail, formatUncommittedChanges(uncommittedChanges))
					: detail,
				className: 'sessions-chat-repository-row',
				group: { title: '', icon: Codicon.repo },
				item: {
					id: repository.root.toString(),
					value: repository.root.toString(),
					label: repository.name,
					run: () => {
						const open = repository.isDefault
							? this._showPicker(provider, sessionId, property, schema, trigger, undefined, true)
							: this._showRepositoryBranches(provider, sessionId, property, schema, trigger, repository);
						open.catch(onUnexpectedError);
					},
				},
			};
		});
		this._showPickerWidget(sessionId, property, trigger, items, {
			onSelect: item => {
				this._actionWidgetService.hide();
				item.run?.();
			},
		}, localize('agentHostSessionConfig.repositoriesAria', "Repositories"), { minWidth: 255, anchorPosition: AnchorPosition.BELOW });
		this._actionWidgetService.focusItemById(repositories.find(repository => repository.isDefault)?.root.toString() ?? '');
	}

	/** The rows that lead back from the branches of one repository to the list of repositories. */
	private _repositoryListBackItems(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, trigger: HTMLElement): IActionListItem<IConfigPickerItem>[] {
		const label = localize('agentHostSessionConfig.allRepositories', "All Repositories");
		return [{
			kind: ActionListItemKind.Action,
			label,
			group: { title: '', icon: Codicon.arrowLeft },
			item: { value: '', label, run: () => this._showPicker(provider, sessionId, property, schema, trigger).catch(onUnexpectedError) },
		}, { kind: ActionListItemKind.Separator }];
	}

	/**
	 * The branches of a repository other than the default one. Picking one sets the base branch of the repository's
	 * worktree when it gets one of its own, else checks the branch out in the repository.
	 */
	private async _showRepositoryBranches(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, trigger: HTMLElement, repository: IRepositoryBranch): Promise<void> {
		const completions = await provider.getSessionConfigCompletions(sessionId, property, undefined, repository.folder);
		if (!this._isCurrentSession(provider, sessionId) || this._actionWidgetService.isVisible) {
			return;
		}
		const isWorktree = this._picksWorktreeFolderBranches(provider, sessionId);
		const baseBranch = this._getRepositoryBaseBranch(sessionId, repository);
		const toItems = (query?: string) => toActionItems(SessionConfigKey.Branch, filterBranchPickerItems(completions, query).map(item => this._fromCompletionItem(item)), baseBranch, false, {
			branchName: repository.branchName,
			defaultBranchName: repository.defaultBranchName,
			defaultRemoteBranchName: repository.defaultRemoteBranchName,
			uncommittedChanges: repository.uncommittedChanges,
			isWorktree,
			query,
		});
		const filterPlaceholder = localize('agentHostSessionConfig.filter', "Filter options...");
		this._showPickerWidget(sessionId, property, trigger, [...this._repositoryListBackItems(provider, sessionId, property, schema, trigger), ...toItems()], {
			onSelect: item => {
				this._actionWidgetService.hide();
				if (item.run) {
					item.run();
					return;
				}
				if (item.value === baseBranch || !this._isCurrentSession(provider, sessionId)) {
					return;
				}
				const chat = isWorktree ? this._getChat(provider, sessionId) : undefined;
				const pick = !isWorktree
					? this._checkoutRepositoryBranch(sessionId, repository, item.value)
					: chat ? provider.setWorktreeFolderBranch(sessionId, chat, repository.folder, item.value) : Promise.resolve();
				pick.catch(error => {
					if (!isCancellationError(error)) {
						this._notificationService.error(error);
					}
				});
			},
			onFilter: async query => toItems(query),
		}, withRepositoryName(schema.title, repository.name), getBranchPickerListOptions(completions.length, filterPlaceholder));
		if (baseBranch) {
			this._actionWidgetService.focusItemById(baseBranch);
		}
	}

	/** Checks `treeish` out in `repository`, through the Checkout operation of its own Uncommitted changeset. */
	private async _checkoutRepositoryBranch(sessionId: string, repository: IRepositoryBranch, treeish: string): Promise<void> {
		const session = this._session.get();
		const changeset = session?.sessionId === sessionId ? session.getRepositoryChangeset?.(repository.root, UNCOMMITTED_CHANGES_CHANGESET_ID) : undefined;
		// Nothing else observes the repository's own changeset, so its operations arrive once this subscribes to it
		const offersCheckout = (operations: readonly ISessionChangesetOperation[]) => operations.some(operation => operation.id === AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID);
		if (!changeset || !await raceTimeout(waitForState(changeset.operations, offersCheckout).then(() => true), REPOSITORY_CHECKOUT_TIMEOUT, () => { })) {
			throw new Error(localize('agentHostSessionConfig.checkoutUnavailable', "Branches of {0} cannot be checked out for this session.", repository.name));
		}
		await repositoryConfigSequencer.queue(sessionId, () => this._invokeCheckoutOperation(changeset, treeish));
	}

	/** Shows `items` in the action widget below `trigger`, as the picker of `property`. */
	private _showPickerWidget(sessionId: string, property: string, trigger: HTMLElement, items: IActionListItem<IConfigPickerItem>[], delegate: Pick<IActionListDelegate<IConfigPickerItem>, 'onSelect' | 'onFilter'>, ariaLabel: string, listOptions: IActionListOptions): void {
		const repositoryConfigContainer = trigger.closest<HTMLElement>('.new-chat-repo-config-container');
		this._openedPickerSessionId = sessionId;
		trigger.setAttribute('aria-expanded', 'true');
		repositoryConfigContainer?.setAttribute(PICKER_OPEN_ATTRIBUTE, 'true');
		this._actionWidgetService.show<IConfigPickerItem>(`agentHostSessionConfig.${property}`, false, items, {
			...delegate,
			onHide: () => {
				this._openedPickerSessionId = undefined;
				trigger.setAttribute('aria-expanded', 'false');
				repositoryConfigContainer?.removeAttribute(PICKER_OPEN_ATTRIBUTE);
				if (this._session.get()?.sessionId === sessionId) {
					trigger.focus();
				}
			},
		}, trigger, undefined, [], {
			getAriaLabel: item => item.ariaDescription ? localize('agentHostSessionConfig.itemAriaLabelWithDescription', "{0}, {1}", item.label ?? '', item.ariaDescription) : item.label ?? '',
			getWidgetAriaLabel: () => localize('agentHostSessionConfig.ariaLabel', "{0} Picker", ariaLabel),
		}, listOptions);
	}

	protected _isCurrentSession(provider: IAgentHostSessionsProvider, sessionId: string): boolean {
		const session = this._session.get();
		return !!session && session.sessionId === sessionId && this._getProvider(session.providerId, session.sessionId) === provider;
	}

	private async _showChanges(): Promise<void> {
		this._actionWidgetService.hide();
		const session = this._session.get();
		if (this._hostLayoutService.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop && session) {
			if ((this._getRepositoryBranchState(session.sessionId).uncommittedChanges ?? 0) > 0) {
				this._hostLayoutService.revealEditorPartExplicitly();
			}
			const suppression = this._hostLayoutService.suppressEditorPartAutoVisibility();
			try {
				await this._sessionChangesService.openChangesEditor(session.resource);
			} finally {
				suppression.dispose();
			}
		}
		await this._viewsService.openView(CHANGES_VIEW_ID, true);
	}

	/**
	 * The name of the repository the `presentation` picker of `sessionId` is scoped to, when the session has several Git
	 * repositories: the base branch is that of the default folder's repository.
	 */
	protected _getScopedRepositoryName(sessionId: string, presentation: string): string | undefined {
		return presentation === SessionConfigKey.Branch && this._session.get()?.sessionId === sessionId
			? this._defaultRepositoryName.get()
			: undefined;
	}

	protected _getRepositoryBranchState(sessionId: string): { branchName: string | undefined; upstreamBranchName: string | undefined; defaultBranchName: string | undefined; defaultRemoteBranchName: string | undefined; uncommittedChanges: number | undefined } {
		const session = this._session.get();
		const repository = session?.sessionId === sessionId
			? session.workspace.get()?.folders[0]?.gitRepository
			: undefined;

		return {
			branchName: repository?.branchName,
			upstreamBranchName: repository?.upstreamBranchName,
			defaultBranchName: repository?.defaultBranchName,
			defaultRemoteBranchName: repository?.defaultRemoteBranchName,
			uncommittedChanges: repository?.uncommittedChanges,
		};
	}

	/**
	 * Returns the picker items for `property`. Base branch results are filtered by `query`
	 * and, when `branchResultLimit` is set, capped at that many results.
	 */
	protected async _getItems(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, query?: string, branchCompletions?: readonly SessionConfigValueItem[], branchResultLimit?: number): Promise<readonly IConfigPickerItem[]> {
		if (this._isNewSessionIsolationPicker(sessionId, property, schema)) {
			const worktreeDisabled = !this._isDevContainerWorktreeEnabled() && provider.isDevContainerEnabled?.(sessionId) === true;
			return [schema.enum?.includes('workspace') ? 'workspace' : 'folder', 'worktree'].filter(value => schema.enum?.includes(value)).map((value): IConfigPickerItem => ({
				value,
				label: this._getLabel(sessionId, property, schema, value),
				description: value === 'worktree'
					? worktreeDisabled
						? localize('agentHostSessionConfig.isolation.devContainerDisabled', "New Worktree cannot be combined with Dev Container execution.")
						: this._getSeveralRepositoriesIsolationDescription(provider, sessionId, value) ?? localize('agentHostSessionConfig.isolation.worktreeDescription', "Creates a separate copy for this session")
					: this._getSeveralRepositoriesIsolationDescription(provider, sessionId, value) ?? localize('agentHostSessionConfig.isolation.branchDescription', "Works in the repository already on this computer"),
				disabled: value === 'worktree' && worktreeDisabled,
			})).concat(this._getWorktreeForAllFoldersItems(provider, sessionId, property, schema, worktreeDisabled));
		}
		if (schema.type === 'boolean') {
			return [
				{ value: 'true', label: localize('agentHostSessionConfig.boolean.true', "On") },
				{ value: 'false', label: localize('agentHostSessionConfig.boolean.false', "Off") },
			];
		}
		const isBaseBranch = this._presentationProperty(sessionId, property) === SessionConfigKey.Branch;
		const dynamicItems = schema.enumDynamic
			? branchCompletions ?? await provider.getSessionConfigCompletions(sessionId, property, isBaseBranch ? undefined : query || undefined)
			: undefined;
		if (dynamicItems) {
			const items = (isBaseBranch ? filterBranchPickerItems(dynamicItems, query, branchResultLimit) : dynamicItems)
				.map(item => this._fromCompletionItem(item));
			this._cacheDynamicValueLabels(sessionId, property, items);
			return items;
		}

		// Static enum: schema.enum/enumLabels already carry a reliable
		// label mapping, so there's no need to cache these separately.
		const isolationChoice = this._isNewSessionIsolationChoice(sessionId, property, schema);
		const worktreeDisabled = isolationChoice && !this._isDevContainerWorktreeEnabled() && provider.isDevContainerEnabled?.(sessionId) === true;
		return (schema.enum ?? []).map((value, index): IConfigPickerItem => value === 'worktree' && worktreeDisabled
			? {
				value,
				label: schema.enumLabels?.[index] ?? value,
				description: localize('agentHostSessionConfig.isolation.devContainerDisabled', "New Worktree cannot be combined with Dev Container execution."),
				disabled: true,
			}
			: {
				value: String(value),
				label: schema.enumLabels?.[index] ?? String(value),
				description: (isolationChoice ? this._getSeveralRepositoriesIsolationDescription(provider, sessionId, String(value)) : undefined) ?? schema.enumDescriptions?.[index],
			}).concat(this._getWorktreeForAllFoldersItems(provider, sessionId, property, schema, worktreeDisabled));
	}

	/**
	 * The description of the isolation `value` when the new session also offers a worktree for each of its Git
	 * repositories, as New Worktree then isolates the first folder only; `undefined` otherwise.
	 */
	private _getSeveralRepositoriesIsolationDescription(provider: IAgentHostSessionsProvider, sessionId: string, value: string): string | undefined {
		if (!this._offersWorktreeForAllFolders(provider, sessionId)) {
			return undefined;
		}
		switch (value) {
			case 'worktree': {
				const repositoryName = this._defaultRepositoryName.get();
				return repositoryName
					? localize({ key: 'agentHostSessionConfig.isolation.worktreeRepositoryDescription', comment: ['{0} is the name of the repository of the default folder of the session'] }, "Creates a separate copy of {0}; uses the other folders as they are", repositoryName)
					: localize('agentHostSessionConfig.isolation.worktreeFirstFolderDescription', "Creates a separate copy of the first folder; uses the other folders as they are");
			}
			case 'folder':
			case 'workspace':
				return localize('agentHostSessionConfig.isolation.branchFoldersDescription', "Works in the existing folders");
			default:
				return undefined;
		}
	}

	/**
	 * Whether the isolation `value` can still be selected for `sessionId`: a worktree is not combined with
	 * Dev Container execution, and worktrees for all folders need the folders that offer them.
	 */
	protected _canSelectIsolation(provider: IAgentHostSessionsProvider, sessionId: string, value: string): boolean {
		const isWorktree = value === 'worktree' || value === WORKTREE_FOR_ALL_FOLDERS_VALUE;
		if (isWorktree && !this._isDevContainerWorktreeEnabled() && provider.isDevContainerEnabled?.(sessionId)) {
			return false;
		}
		return value !== WORKTREE_FOR_ALL_FOLDERS_VALUE || this._isolationOffersWorktreeForAllFolders(provider, sessionId);
	}

	/**
	 * Whether the new session's writable isolation choice offers worktrees for all folders, the only choice of
	 * {@link SessionConfigKey.WorktreeFolders}, which never gets a picker of its own.
	 */
	private _isolationOffersWorktreeForAllFolders(provider: IAgentHostSessionsProvider, sessionId: string): boolean {
		const config = this._getSessionConfig(provider, sessionId);
		const isolation = config && getSessionWorkspaceProperties(config.schema).isolation;
		return !!isolation
			&& isSessionConfigWritable(isolation.schema, true)
			&& this._isNewSessionIsolationChoice(sessionId, isolation.key, isolation.schema)
			&& this._offersWorktreeForAllFolders(provider, sessionId);
	}

	/**
	 * The isolation item that creates a worktree for every Git folder, when the new session offers it, or as the session's
	 * choice when its folders don't offer it, which it keeps until the user picks another.
	 */
	private _getWorktreeForAllFoldersItems(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, worktreeDisabled: boolean): IConfigPickerItem[] {
		if (!this._isNewSessionIsolationChoice(sessionId, property, schema)) {
			return [];
		}
		const offered = this._offersWorktreeForAllFolders(provider, sessionId);
		if (!offered && this._getPickerValue(provider, sessionId, property, schema, this._getSessionConfig(provider, sessionId)?.values[property]) !== WORKTREE_FOR_ALL_FOLDERS_VALUE) {
			return [];
		}
		return [{
			value: WORKTREE_FOR_ALL_FOLDERS_VALUE,
			label: this._getLabel(sessionId, property, schema, WORKTREE_FOR_ALL_FOLDERS_VALUE),
			description: worktreeDisabled
				? localize('agentHostSessionConfig.isolation.devContainerDisabled', "New Worktree cannot be combined with Dev Container execution.")
				: offered
					? localize('agentHostSessionConfig.isolation.worktreeForAllFoldersDescription', "Creates a separate copy of each Git folder for this session")
					: localize('agentHostSessionConfig.isolation.worktreeForAllFoldersKept', "Saved choice; not available here"),
			disabled: worktreeDisabled || !offered,
		}];
	}

	private _fromCompletionItem(item: SessionConfigValueItem): IConfigPickerItem {
		return {
			value: item.value,
			label: item.label,
			description: item.description,
		};
	}

	private _dynamicValueLabelsKey(sessionId: string, property: string): string {
		return `${sessionId}\0${property}`;
	}

	private _cacheDynamicValueLabels(sessionId: string, property: string, items: readonly IConfigPickerItem[]): void {
		const key = this._dynamicValueLabelsKey(sessionId, property);
		let labels = this._dynamicValueLabels.get(key);
		if (!labels) {
			labels = new Map();
			this._dynamicValueLabels.set(key, labels);
		}

		for (const item of items) {
			labels.set(item.value, item.label);
		}
	}

	/**
	 * Drops cached labels for any session other than `sessionId`. Called on
	 * every render so the cache tracks whichever session the picker is
	 * currently bound to, instead of accumulating entries for every draft
	 * session this (potentially long-lived) picker instance has ever shown.
	 */
	private _evictDynamicValueLabelsForOtherSessions(sessionId: string | undefined): void {
		if (!sessionId) {
			return;
		}

		const prefix = `${sessionId}\0`;
		for (const key of this._dynamicValueLabels.keys()) {
			if (!key.startsWith(prefix)) {
				this._dynamicValueLabels.delete(key);
			}
		}
	}

	private _getLabel(sessionId: string, property: string, schema: SessionConfigPropertySchema, value: unknown | undefined): string {
		if (value === WORKTREE_FOR_ALL_FOLDERS_VALUE) {
			return localize('agentHostSessionConfig.isolation.worktreeForAllFolders', "New Worktree for All Folders");
		}
		if (this._isNewSessionIsolationPicker(sessionId, property, schema)) {
			return value === 'worktree'
				? NEW_WORKTREE_LABEL
				: value === 'folder' || value === 'workspace'
					? localize('agentHostSessionConfig.isolation.branch', "Branch")
					: schema.title;
		}
		if (schema.type === 'boolean') {
			return value === true
				? localize('agentHostSessionConfig.boolean.onLabel', "On")
				: localize('agentHostSessionConfig.boolean.offLabel', "Off");
		}
		if (typeof value === 'string') {
			if (schema.enumDynamic) {
				// Look up the dynamic value label. If we are unable
				// to lookup the dynamic value label, we fall back to
				// the value itself.
				const key = this._dynamicValueLabelsKey(sessionId, property);
				const dynamicLabel = this._dynamicValueLabels.get(key)?.get(value);
				if (dynamicLabel) {
					return dynamicLabel;
				}
			}

			const index = schema.enum?.indexOf(value) ?? -1;
			return index >= 0 ? schema.enumLabels?.[index] ?? value : value;
		}
		return schema.title;
	}

	/**
	 * The isolation picker's value of `property`: {@link WORKTREE_FOR_ALL_FOLDERS_VALUE} when the session isolates all
	 * of its folders, also when its folders don't offer it, as the choice still applies; else `value`.
	 */
	protected _getPickerValue(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, value: unknown): unknown {
		return value === 'worktree'
			&& this._isNewSessionIsolationChoice(sessionId, property, schema)
			&& this._getSessionConfig(provider, sessionId)?.values[SessionConfigKey.WorktreeFolders] === 'all'
			? WORKTREE_FOR_ALL_FOLDERS_VALUE
			: value;
	}

	/** Whether a new session can create a worktree for each of its Git repositories: it has workspaces and at least two. */
	private _offersWorktreeForAllFolders(provider: IAgentHostSessionsProvider, sessionId: string): boolean {
		const schema = this._getSessionConfig(provider, sessionId)?.schema.properties[SessionConfigKey.WorktreeFolders];
		return this._session.get()?.sessionId === sessionId
			&& this._workspacesEnabled.get()
			&& !!schema?.enum?.includes('all')
			&& isSessionConfigWritable(schema, true)
			&& this._hasSeveralGitRepositories.get();
	}

	/** Whether `property` is the desktop picker of {@link _isNewSessionIsolationChoice}, which offers Branch and New Worktree. */
	private _isNewSessionIsolationPicker(sessionId: string, property: string, schema: SessionConfigPropertySchema | undefined): boolean {
		return !!schema && this._shouldRenderIsolationAsCheckbox(schema) && this._isNewSessionIsolationChoice(sessionId, property, schema);
	}

	/** Whether `property` is a new session's choice between its folder and a worktree, in any layout. */
	private _isNewSessionIsolationChoice(sessionId: string, property: string, schema: SessionConfigPropertySchema | undefined): boolean {
		const session = this._session.get();
		return !!schema
			&& this._presentationProperty(sessionId, property) === SessionConfigKey.Isolation
			&& !!schema.enum?.includes('worktree')
			&& (schema.enum.includes('folder') || schema.enum.includes('workspace'))
			&& schema.enum?.length === 2
			&& !schema.enumDynamic
			&& session?.sessionId === sessionId
			&& this._getProvider(session.providerId, session.sessionId)?.getCreateSessionConfig(sessionId) !== undefined;
	}

	protected _getProvider(providerId: string, sessionId?: string): IAgentHostSessionsProvider | undefined {
		const provider = this._sessionsProvidersService.getProvider(providerId, sessionId);
		return provider && isAgentHostProvider(provider) ? provider : undefined;
	}

	protected _presentationProperty(sessionId: string, property: string): string {
		const session = this._session.get();
		const chat = this._chat.get();
		const config = session?.sessionId === sessionId && chat ? this._getProvider(session.providerId, session.sessionId)?.getSessionConfig(sessionId, chat.resource) : undefined;
		return config ? getSessionConfigPresentationKey(property, config.schema) : property;
	}
}

/**
 * Phone variant of {@link AgentHostSessionConfigPicker} that routes the
 * Isolation and Branch pickers through a unified bottom sheet rather
 * than the desktop action-widget popup.
 *
 * On desktop viewports the inherited `_showPicker` falls through to the
 * base implementation, so this class is safe to keep through
 * viewport-class transitions.
 *
 * Defined in the same file as the base class to avoid a circular ESM
 * dependency (the `extends` clause runs at class-definition time, which
 * is during module evaluation — a separate file that imported the base
 * would hit "Cannot access before initialization").
 */
export class MobileAgentHostSessionConfigPicker extends AgentHostSessionConfigPicker {

	/**
	 * On phone the chip lane has a fixed visual sequence — Default
	 * Approvals (rendered by a separate left-side picker), then Branch,
	 * then Worktree. Other supported controls follow in schema order.
	 *
	 * On desktop viewports this subclass is also instantiated (see the
	 * factory in `AgentHostSessionConfigPickersContribution` — it always
	 * picks the mobile-aware subclass so `_showPicker` can route to the
	 * bottom sheet on phones), so we must defer to the base ordering
	 * (Isolation first, Branch second) when not on a phone layout.
	 */
	protected override _orderProperties(properties: ReadonlyArray<[string, SessionConfigPropertySchema]>): ReadonlyArray<[string, SessionConfigPropertySchema]> {
		return orderSessionConfigProperties(properties, isPhoneLayout(this._layoutService));
	}

	/**
	 * Keep Branch and Isolation visible in running sessions even when
	 * the schema marks them non-mutable. Their value is informational
	 * — the user wants to see what the running session is using —
	 * and the chip renders as readonly via {@link _isReadOnlyChip}.
	 * All other properties defer to the base behavior (hide if
	 * non-mutable in a running session).
	 */
	protected override _shouldRenderProperty(property: string, schema: SessionConfigPropertySchema, isNewSession: boolean): boolean {
		const session = this._session.get();
		const presentation = session ? this._presentationProperty(session.sessionId, property) : property;
		const isUnifiedRepoProperty = presentation === SessionConfigKey.Isolation || presentation === SessionConfigKey.Branch;
		return isUnifiedRepoProperty || super._shouldRenderProperty(property, schema, isNewSession);
	}

	/**
	 * Mark non-mutable properties as readonly chips in running sessions
	 * so taps don't try to open a picker (which would no-op at the
	 * provider boundary). The schema's own `readOnly` flag still wins.
	 */
	protected override _isReadOnlyChip(property: string, schema: SessionConfigPropertySchema, isNewSession: boolean): boolean {
		return super._isReadOnlyChip(property, schema, isNewSession) || (!isNewSession && !schema.sessionMutable);
	}

	protected override async _showPicker(provider: IAgentHostSessionsProvider, sessionId: string, property: string, schema: SessionConfigPropertySchema, trigger: HTMLElement, focusValue?: string, showDefaultRepositoryBranches?: boolean): Promise<void> {
		if (!isPhoneLayout(this._layoutService)) {
			return super._showPicker(provider, sessionId, property, schema, trigger, focusValue, showDefaultRepositoryBranches);
		}

		// Mirror the base `_showPicker` guard (the repo-sheet path below bypasses
		// it): bail while resolving so injected disabled chips don't open a sheet.
		if (this._isPickerDisabled(provider, sessionId, property)) {
			return;
		}

		const presentation = this._presentationProperty(sessionId, property);
		if (presentation === SessionConfigKey.Isolation || presentation === SessionConfigKey.Branch) {
			await this._showUnifiedRepoSheet(provider, sessionId, trigger);
			return;
		}

		return super._showPicker(provider, sessionId, property, schema, trigger, focusValue);
	}

	private async _showUnifiedRepoSheet(provider: IAgentHostSessionsProvider, sessionId: string, trigger: HTMLElement): Promise<void> {
		if (!this._isCurrentSession(provider, sessionId)) {
			return;
		}
		const config = this._getSessionConfig(provider, sessionId);
		if (!config) {
			return;
		}

		const workspace = getSessionWorkspaceProperties(config.schema);
		const isolationProperty = workspace.isolationKey;
		const branchProperty = workspace.baseBranchKey;
		const isolationSchema = workspace.isolation?.schema;
		const branchSchema = workspace.baseBranch?.schema;
		const isNewSession = provider.getCreateSessionConfig(sessionId) !== undefined;
		const canSelectIsolation = isSessionConfigWritable(isolationSchema, isNewSession);
		const canSelectBranch = isSessionConfigWritable(branchSchema, isNewSession)
			&& (!this._requiresBranchCheckout(provider, sessionId, branchProperty) || !!this._getCheckoutChangeset(sessionId));
		let branchCompletionsLoad: Promise<readonly SessionConfigValueItem[] | undefined> | undefined;

		const [isolationItems, branchItems] = await Promise.all([
			isolationSchema && canSelectIsolation
				? this._getItems(provider, sessionId, isolationProperty, isolationSchema)
				: Promise.resolve([] as readonly IConfigPickerItem[]),
			branchSchema && !branchSchema.enumDynamic && canSelectBranch
				? this._getItems(provider, sessionId, branchProperty, branchSchema, undefined, undefined, MOBILE_BRANCH_PICKER_RESULT_LIMIT)
				: Promise.resolve([] as readonly IConfigPickerItem[]),
		]);
		if (!this._isCurrentSession(provider, sessionId)) {
			return;
		}

		const isolationValue = config.values[isolationProperty] ?? isolationSchema?.default;
		const branchValue = config.values[branchProperty] ?? branchSchema?.default;
		const repositoryState = this._getRepositoryBranchState(sessionId);
		const sheetItems: IMobilePickerSheetItem[] = [];
		const canCreateBranch = canSelectBranch && !!this._getCreateBranchChangeset(provider, sessionId);
		let createBranchSelected: 'current' | 'from' | undefined;

		const idToConfig = new Map<string, { property: string; value: string; label: string; isPII: boolean }>();
		const registerId = (property: string, item: IConfigPickerItem, isPII: boolean): string => {
			const id = `${property}\0${item.value}`;
			if (!idToConfig.has(id)) {
				idToConfig.set(id, { property, ...item, isPII });
			}
			return id;
		};

		isolationItems.forEach((item, index) => {
			sheetItems.push({
				id: registerId(isolationProperty, item, !!isolationSchema?.enumDynamic),
				label: item.label,
				description: item.description,
				wrapDescription: true,
				icon: getConfigIcon(SessionConfigKey.Isolation, item.value),
				checked: !!isolationSchema && item.value === this._getPickerValue(provider, sessionId, isolationProperty, isolationSchema, isolationValue),
				disabled: item.disabled,
				sectionTitle: index === 0 ? (isolationSchema?.title ?? localize('mobileAgentHostSessionConfig.repoSheet.isolationSection', "Isolation")) : undefined,
			});
		});

		const branchSectionTitle = withRepositoryName(branchSchema?.title ?? localize('mobileAgentHostSessionConfig.repoSheet.branchSection', "Base Branch"), this._getScopedRepositoryName(sessionId, SessionConfigKey.Branch));
		if (!branchSchema?.enumDynamic) {
			branchItems.forEach((item, index) => {
				const uncommittedChanges = getBranchUncommittedChanges(item.value, repositoryState.branchName, repositoryState.uncommittedChanges);

				sheetItems.push({
					id: registerId(branchProperty, item, !!branchSchema?.enumDynamic),
					label: item.label,
					description: uncommittedChanges !== undefined
						? formatUncommittedChanges(uncommittedChanges)
						: item.description,
					icon: getConfigIcon(SessionConfigKey.Branch, item.value, uncommittedChanges !== undefined),
					checked: item.value === branchValue,
					sectionTitle: index === 0 ? branchSectionTitle : undefined,
				});
			});
		}

		if (sheetItems.length === 0 && !branchSchema?.enumDynamic) {
			return;
		}

		let search: IMobilePickerSheetSearchSource | undefined;
		if (branchSchema?.enumDynamic && canSelectBranch) {
			search = {
				placeholder: localize('mobileAgentHostSessionConfig.repoSheet.branchSearchPlaceholder', "Search branches"),
				ariaLabel: localize('mobileAgentHostSessionConfig.repoSheet.branchSearchAria', "Search base branches"),
				resultsSectionTitle: branchSectionTitle,
				emptyMessage: localize('mobileAgentHostSessionConfig.repoSheet.branchSearchEmpty', "No matching branches."),
				loadItems: async (query, token) => {
					branchCompletionsLoad ??= provider.getSessionConfigCompletions(sessionId, branchProperty).catch(error => {
						this._notificationService.error(error);
						return undefined;
					});
					const branchCompletions = await branchCompletionsLoad;
					if (token.isCancellationRequested || !this._isCurrentSession(provider, sessionId)) {
						return [];
					}
					if (!branchCompletions) {
						return [{ id: 'branch-load-failed', label: localize('agentHostSessionConfig.branchLoadFailed', "Unable to load branches"), disabled: true }];
					}
					const items = await this._getItems(provider, sessionId, branchProperty, branchSchema, query, branchCompletions, MOBILE_BRANCH_PICKER_RESULT_LIMIT);
					if (token.isCancellationRequested || !this._isCurrentSession(provider, sessionId)) {
						return [];
					}
					const rows: IMobilePickerSheetItem[] = items.map(item => {
						const uncommittedChanges = getBranchUncommittedChanges(item.value, repositoryState.branchName, repositoryState.uncommittedChanges);

						return {
							id: registerId(branchProperty, item, !!branchSchema.enumDynamic),
							label: item.label,
							description: uncommittedChanges !== undefined
								? formatUncommittedChanges(uncommittedChanges)
								: item.description,
							icon: getConfigIcon(SessionConfigKey.Branch, item.value, uncommittedChanges !== undefined),
							checked: item.value === branchValue,
						};
					});
					if (canCreateBranch) {
						rows.push({
							id: CREATE_BRANCH_ACTION_ID,
							label: CREATE_BRANCH_LABEL,
							icon: Codicon.gitBranchCreate,
							navigates: true,
							sectionTitle: '',
						}, {
							id: `${CREATE_BRANCH_ACTION_ID}:from`,
							label: CREATE_BRANCH_FROM_LABEL,
							icon: Codicon.gitBranchCreate,
							navigates: true,
						});
					}
					return rows;
				},
			};
		}

		trigger.setAttribute('aria-expanded', 'true');
		await showMobilePickerSheet(
			this._layoutService.mainContainer,
			localize('mobileAgentHostSessionConfig.repoSheet.title', "Worktree"),
			sheetItems,
			{
				search,
				// Branch picks stay open for further branch searches. Isolation
				// changes close the sheet so its branch rows cannot become stale.
				stayOpenOnSelect: true,
				onDidSelect: (id) => {
					if (!this._isCurrentSession(provider, sessionId)) {
						return MOBILE_PICKER_SHEET_CONFIRM;
					}
					if (canCreateBranch && id === CREATE_BRANCH_ACTION_ID) {
						createBranchSelected = 'current';
						return MOBILE_PICKER_SHEET_CONFIRM;
					}
					if (canCreateBranch && id === `${CREATE_BRANCH_ACTION_ID}:from`) {
						createBranchSelected = 'from';
						return MOBILE_PICKER_SHEET_CONFIRM;
					}
					const selection = idToConfig.get(id);
					// Close the sheet rather than show a choice it can no longer make as selected
					if (selection?.property === isolationProperty && !this._canSelectIsolation(provider, sessionId, selection.value)) {
						return MOBILE_PICKER_SHEET_CONFIRM;
					}
					if (selection) {
						const beforeValue = this._getSessionConfig(provider, sessionId)?.values[selection.property];
						reportNewChatPickerClosed(this._telemetryService, {
							id: 'NewChatAgentHostSessionConfigPicker',
							name: `NewChatAgentHostSessionConfigPicker.${selection.property}`,
							optionIdBefore: typeof beforeValue === 'string' ? beforeValue : undefined,
							optionIdAfter: selection.value,
							optionLabelBefore: undefined,
							optionLabelAfter: selection.label,
							isPII: selection.isPII,
						});
						this._setSessionConfigValue(provider, sessionId, selection.property, selection.value).catch(onUnexpectedError);
						if (selection.property === isolationProperty) {
							return MOBILE_PICKER_SHEET_CONFIRM;
						}
					}
					return undefined;
				},
			},
		);
		trigger.setAttribute('aria-expanded', 'false');
		if (createBranchSelected) {
			await this._createBranch(provider, sessionId, branchProperty, branchCompletionsLoad, createBranchSelected === 'from');
		} else if (this._isCurrentSession(provider, sessionId)) {
			trigger.focus();
		}
	}
}

interface IConfigPickerWidget extends IDisposable {
	render(container: HTMLElement, hoverDelegate?: IHoverDelegate): HTMLElement | void;
	focus?(): void;
	setFocusable?(focusable: boolean): void;
	showPicker?(anchor: HTMLElement, onHide?: () => void): boolean | void;
}

export class PickerActionViewItem extends BaseActionViewItem implements IChatInputPickerResponsiveState {
	private _compact = false;
	private _focusableElement: HTMLElement | undefined;

	constructor(
		private readonly _picker: IConfigPickerWidget,
		disposable?: IDisposable,
		private readonly _manageFocusableElement = false,
		options?: IActionViewItemOptions,
		/** The menu action this picker renders, so toolbars can identify the picker. */
		action: IAction = { id: '', label: '', enabled: true, class: undefined, tooltip: '', run: () => { } },
	) {
		super(undefined, action, options);
		if (disposable) {
			this._register(disposable);
		}
	}

	override render(container: HTMLElement): void {
		this.element = container;
		this._focusableElement = this._picker.render(container, this.options.hoverDelegate) ?? undefined;
		container.classList.toggle('compact-picker', this._compact);
	}

	override focus(): void {
		if (this._manageFocusableElement) {
			if (this._picker.setFocusable) {
				this._picker.setFocusable(true);
			} else if (this._focusableElement) {
				this._focusableElement.tabIndex = 0;
			}
			if (this._picker.focus) {
				this._picker.focus();
			} else {
				this._focusableElement?.focus();
			}
			return;
		}
		if (this._picker.focus) {
			this._picker.focus();
		} else if (this._focusableElement) {
			this._focusableElement.focus();
		} else if (this.element) {
			this._focusFirstTabStop(this.element);
		} else {
			super.focus();
		}
	}

	override isFocused(): boolean {
		return this.element
			? dom.isAncestorOfActiveElement(this.element)
			: super.isFocused();
	}

	override blur(): void {
		if (this._manageFocusableElement) {
			if (this._picker.setFocusable) {
				this._picker.setFocusable(false);
			} else if (this._focusableElement) {
				this._focusableElement.tabIndex = -1;
			}
			const activeElement = dom.getActiveElement();
			if (this.element && dom.isHTMLElement(activeElement) && dom.isAncestor(activeElement, this.element)) {
				activeElement.blur();
			}
			return;
		}
		const activeElement = dom.getActiveElement();
		if (this.element && dom.isHTMLElement(activeElement) && dom.isAncestor(activeElement, this.element)) {
			activeElement.blur();
		} else {
			super.blur();
		}
	}

	override setFocusable(focusable: boolean): void {
		if (this.element) {
			this.element.tabIndex = -1;
			if (this._manageFocusableElement) {
				if (this._picker.setFocusable) {
					this._picker.setFocusable(focusable);
				} else if (this._focusableElement) {
					this._focusableElement.tabIndex = focusable ? 0 : -1;
				}
			}
		}
	}

	private _focusFirstTabStop(container: HTMLElement): boolean {
		for (const child of container.children) {
			if (!dom.isHTMLElement(child)) {
				continue;
			}
			if (child.tabIndex >= 0) {
				child.focus();
				if (dom.isActiveElement(child)) {
					return true;
				}
			}
			if (this._focusFirstTabStop(child)) {
				return true;
			}
		}
		return false;
	}

	isCompact(): boolean {
		return this._compact;
	}

	setCompact(compact: boolean): void {
		this._compact = compact;
		this.element?.classList.toggle('compact-picker', compact);
	}

	show(anchor?: HTMLElement): void {
		const target = anchor ?? this.element;
		if (target) {
			this._picker.showPicker?.(target);
		}
	}

	override dispose(): void {
		this._picker.dispose();
		super.dispose();
	}
}

export class AgentHostSessionConfigPickerContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'sessions.contrib.agentHostSessionConfigPicker';

	private readonly _repositoryMenuItems = this._register(new DisposableStore());
	private readonly _repositoryPropertyRegistrations = this._register(new DisposableMap<string>());
	private readonly _providerListeners = this._register(new DisposableMap<string>());

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
		@ISessionHostService private readonly _sessionHostService: ISessionHostService,
		@IChatPhoneInputPresenter private readonly _phonePresenter: IChatPhoneInputPresenter,
		@IChatViewFactory private readonly _chatViewFactory: IChatViewFactory,
	) {
		super();
		// The mode-picker factories below pick the mobile subclass at
		// view-item construction time when the viewport is phone, and
		// the desktop class otherwise. The session-config picker
		// always uses the mobile-aware subclass because its
		// `_showPicker` override falls back to `super._showPicker()`
		// on desktop. The static import of `MobileAgentHostModePicker`
		// / `MobileAgentHostSessionConfigPicker` creates a circular
		// dependency (mobile → base → mobile), but ESM handles it
		// because the classes are only accessed inside these factory
		// callbacks, which run at `AfterRestored` — well after both
		// modules have finished evaluating.
		let shownKey: string | undefined;
		this._register(autorun(reader => {
			const key = this._readShownSessions(reader).map(shown => `${shown.session.sessionId} ${shown.chat.toString()}`).join('\n');
			if (key !== shownKey) {
				shownKey = key;
				this._refreshRepositoryMenuItems(actionViewItemService);
			}
		}));
		this._watchProviders(this._sessionsProvidersService.getProviders({ includeSessionBackends: true }), actionViewItemService);
		this._register(this._sessionsProvidersService.onDidChangeProviders(e => {
			for (const provider of e.removed) {
				this._providerListeners.deleteAndDispose(provider.id);
			}
			this._watchProviders(e.added, actionViewItemService);
			this._refreshRepositoryMenuItems(actionViewItemService);
		}));
		this._register(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(new Set([IsPhoneLayoutContext.key]))) {
				this._refreshRepositoryMenuItems(actionViewItemService);
			}
		}));
		this._register(actionViewItemService.register(
			Menus.NewSessionControl,
			NEW_SESSION_MODE_PICKER_ID,
			(_action, _options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return new PickerActionViewItem(scopedInstantiationService.createInstance(
					isPhoneLayout(this._layoutService) ? MobileAgentHostModePicker : AgentHostModePicker,
					host,
				));
			},
		));
		// The chat input's menus are the workbench's: their items show only in session host scopes (InSessionHostScopeContext).
		const registerRunningSessionPicker = (actionId: string, factory: IActionViewItemFactory) => {
			this._register(actionViewItemService.register(MenuId.ChatInput, actionId, factory));
			this._register(actionViewItemService.register(MenuId.ChatInputSecondary, actionId, factory));
		};
		registerRunningSessionPicker(
			RUNNING_SESSION_MODE_PICKER_ID,
			(_action, _options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return new PickerActionViewItem(scopedInstantiationService.createInstance(
					isPhoneLayout(this._layoutService) ? MobileAgentHostModePicker : AgentHostModePicker,
					host,
				));
			},
		);
		this._register(actionViewItemService.register(
			Menus.NewSessionControl,
			NEW_SESSION_APPROVE_PICKER_ID,
			(_action, _options, scopedInstantiationService) => this._createNewSessionPermissionPicker(scopedInstantiationService),
		));
		this._register(actionViewItemService.register(
			Menus.NewSessionControl,
			NEW_SESSION_PERMISSION_MODE_PICKER_ID,
			(_action, _options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return this._createEnumPermissionPicker(scopedInstantiationService.createInstance(AgentHostClaudePermissionModePicker, host), host);
			},
		));
		this._register(actionViewItemService.register(
			Menus.NewSessionControl,
			NEW_SESSION_CODEX_APPROVALS_PICKER_ID,
			(_action, _options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return this._createEnumPermissionPicker(scopedInstantiationService.createInstance(AgentHostCodexApprovalsPicker, host), host);
			},
		));
		registerRunningSessionPicker(
			RUNNING_SESSION_CONFIG_PICKER_ID,
			this._createRunningSessionPermissionPickerFactory(),
		);
		registerRunningSessionPicker(
			RUNNING_SESSION_PERMISSION_MODE_PICKER_ID,
			(_action, _options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return this._createEnumPermissionPicker(scopedInstantiationService.createInstance(AgentHostClaudePermissionModePicker, host), host);
			},
		);
		registerRunningSessionPicker(
			RUNNING_SESSION_CODEX_APPROVALS_PICKER_ID,
			(_action, _options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return this._createEnumPermissionPicker(scopedInstantiationService.createInstance(AgentHostCodexApprovalsPicker, host), host);
			},
		);
	}

	private _watchProviders(providers: readonly ISessionsProvider[], actionViewItemService: IActionViewItemService): void {
		for (const provider of providers) {
			if (!isAgentHostProvider(provider) || this._providerListeners.has(provider.id)) {
				continue;
			}
			// Menu items are derived only from visible sessions; refreshing them recreates the repository pickers.
			this._providerListeners.set(provider.id, provider.onDidChangeSessionConfig(sessionId => {
				if (this._readShownSessions(undefined).some(shown => shown.session.sessionId === sessionId)) {
					this._refreshRepositoryMenuItems(actionViewItemService);
				}
			}));
		}
	}

	private _readShownSessions(reader: IReader | undefined): readonly { readonly session: ISession; readonly chat: URI }[] {
		const shown = new Map<string, { readonly session: ISession; readonly chat: URI }>();
		const add = (session: ISession | undefined, chat: IChat | undefined) => {
			if (session && !shown.has(session.sessionId)) {
				shown.set(session.sessionId, { session, chat: (chat ?? session.mainChat.read(reader)).resource });
			}
		};
		for (const pane of this._sessionsService.slotPanes.read(reader)) {
			add(pane.session.read(reader), pane.chat.read(reader));
		}
		for (const host of this._sessionHostService.hosts.read(reader)) {
			add(host.session.read(reader), host.chat.read(reader));
		}
		return [...shown.values()];
	}

	private _refreshRepositoryMenuItems(actionViewItemService: IActionViewItemService): void {
		this._repositoryMenuItems.clear();
		for (const { session, chat } of this._readShownSessions(undefined)) {
			const provider = this._sessionsProvidersService.getProvider(session.providerId, session.sessionId);
			if (!provider || !isAgentHostProvider(provider)) {
				continue;
			}
			const config = provider.getSessionConfig(session.sessionId, chat);
			if (!config) {
				continue;
			}
			const isNewSession = provider.getCreateSessionConfig(session.sessionId) !== undefined;
			const workspace = getSessionWorkspaceProperties(config.schema);
			const properties = orderSessionConfigProperties(
				Object.entries(config.schema.properties),
				isPhoneLayout(this._layoutService),
			).filter(([property, schema]) =>
				isRenderableSessionConfigProperty(property, schema, config.schema, isNewSession) &&
				(isNewSession || schema.sessionMutable || property === workspace.isolation?.key || property === workspace.baseBranch?.key)
			);
			const branchIndex = properties.findIndex(([property]) => property === workspace.baseBranch?.key);
			const isolationIndex = properties.findIndex(([property]) => property === workspace.isolation?.key);
			if (!isPhoneLayout(this._layoutService) && isolationIndex > branchIndex && branchIndex >= 0) {
				[properties[branchIndex], properties[isolationIndex]] = [properties[isolationIndex], properties[branchIndex]];
			}

			properties.forEach(([property, schema], index) => {
				const commandId = this._registerRepositoryProperty(property, actionViewItemService);
				const order = index + 1;
				const workspaceScoped = property === workspace.isolation?.key || property === workspace.baseBranch?.key
					|| property === getSessionCheckoutBranchProperty(config.schema)?.key || getSessionConfigPresentationKey(property, config.schema) === 'newBranch';
				this._repositoryMenuItems.add(MenuRegistry.appendMenuItem(Menus.NewSessionRepositoryConfig, {
					command: {
						id: commandId,
						title: schema.title ?? property,
					},
					group: getNewSessionRepositoryConfigGroup(order, commandId),
					order,
					when: ContextKeyExpr.and(
						ChatContextKeys.enabled,
						workspaceScoped ? IsQuickChatSessionContext.negate() : undefined,
						// Where the composer offers New Worktree itself, its isolation picker would offer it a second time
						property === workspace.isolation?.key ? NewSessionFolderPickerOffersNewWorktreeContext.negate() : undefined,
						SessionIdContext.isEqualTo(session.sessionId),
					),
				}));
			});
		}
	}

	private _registerRepositoryProperty(property: string, actionViewItemService: IActionViewItemService): string {
		const commandId = `${AGENT_HOST_SESSION_CONFIG_PICKER_ID_PREFIX}.${encodeURIComponent(property)}`;
		if (this._repositoryPropertyRegistrations.has(commandId)) {
			return commandId;
		}

		const store = new DisposableStore();
		store.add(CommandsRegistry.registerCommand(commandId, () => { }));
		store.add(actionViewItemService.register(
			Menus.NewSessionRepositoryConfig,
			commandId,
			(action, options, scopedInstantiationService) => {
				const host = scopedInstantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
				return new PickerActionViewItem(
					scopedInstantiationService.createInstance(MobileAgentHostSessionConfigPicker, host, {
						property,
						isolationPresentation: this._chatViewFactory.newSessionInput?.createIsolationPicker?.(host.session, scopedInstantiationService),
					}),
					undefined,
					true,
					options,
					action,
				);
			},
		));
		this._repositoryPropertyRegistrations.set(commandId, store);
		return commandId;
	}

	/**
	 * On the new-chat page (left of the toolbar), use the sessions
	 * {@link PermissionPicker} so the styling matches the surrounding sessions
	 * pickers (font size, padding, icon size).
	 */
	private _createNewSessionPermissionPicker(instantiationService: IInstantiationService): PickerActionViewItem {
		const host = instantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
		const delegate = instantiationService.createInstance(AgentHostPermissionPickerDelegate, host);
		const picker = instantiationService.createInstance(MobilePermissionPicker, delegate);
		return new PickerActionViewItem(picker, delegate);
	}

	private _createEnumPermissionPicker(picker: AgentHostClaudePermissionModePicker | AgentHostCodexApprovalsPicker, host: ISessionHost): PickerActionViewItem {
		if (this._phonePresenter.supportsUnifiedConfiguration?.get()) {
			picker.setPickerPresenter(anchor => this._phonePresenter.showCombinedModeAndModelSheet(anchor, {
				kind: 'session',
				getSessionContext: () => createChatPhoneInputSessionContext(host.session.get(), host.chat.get()),
				initialSection: 'permissions',
			}));
		}
		return new PickerActionViewItem(picker);
	}

	/**
	 * Inside a running chat widget, use the workbench
	 * {@link PermissionPickerActionItem} so it matches the standard chat-input
	 * picker presentation in either toolbar.
	 */
	private _createRunningSessionPermissionPickerFactory(): IActionViewItemFactory {
		return (action, _options, instantiationService) => {
			if (!(action instanceof MenuItemAction)) {
				return undefined;
			}
			if (this._phonePresenter.supportsUnifiedConfiguration?.get()) {
				return this._createNewSessionPermissionPicker(instantiationService);
			}
			const host = instantiationService.invokeFunction(accessor => accessor.get(ISessionHost));
			const pickerOptions = {
				compact: observableValue<boolean, void>(action, false),
				listOptions: { minWidth: 255 },
			} satisfies IChatInputPickerOptions;
			return instantiationService.createInstance(
				AgentHostPermissionPickerActionItem,
				action,
				pickerOptions,
				host,
			);
		};
	}
}

// ---- New session auto-approve picker (left side, NewSessionControl) ----

const NEW_SESSION_APPROVE_PICKER_ID = 'sessions.agentHost.newSessionApprovePicker';

export class NewSessionApprovePickerAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_APPROVE_PICKER_ID,
			title: localize2('agentHostNewSessionApprovePicker', "Session Approvals"),
			f1: false,
			menu: [{
				id: Menus.NewSessionControl,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.or(IsActiveSessionLocalAgentHost, IsActiveSessionRemoteAgentHost)),
			}],
		});
	}

	override async run(): Promise<void> { }
}

const NEW_SESSION_PERMISSION_MODE_PICKER_ID = 'sessions.agentHost.newSessionPermissionModePicker';

export class NewSessionPermissionModePickerAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_PERMISSION_MODE_PICKER_ID,
			title: localize2('agentHostNewSessionPermissionModePicker', "Approvals"),
			f1: false,
			menu: [{
				id: Menus.NewSessionControl,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.or(IsActiveSessionLocalAgentHost, IsActiveSessionRemoteAgentHost)),
			}],
		});
	}

	override async run(): Promise<void> { }
}

// ---- New session Codex approvals picker (NewSessionControl) ----
// Codex-specific "Approvals" chip. Shares the NewSessionControl navigation
// group with the Claude permission-mode picker (order 2); the two are
// mutually exclusive because each hides itself when the active session's
// schema doesn't expose its backing property.

const NEW_SESSION_CODEX_APPROVALS_PICKER_ID = 'sessions.agentHost.newSessionCodexApprovalsPicker';

export class NewSessionCodexApprovalsPickerAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_CODEX_APPROVALS_PICKER_ID,
			title: localize2('agentHostNewSessionCodexApprovalsPicker', "Approvals"),
			f1: false,
			menu: [{
				id: Menus.NewSessionControl,
				group: 'navigation',
				order: 3,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.or(IsActiveSessionLocalAgentHost, IsActiveSessionRemoteAgentHost)),
			}],
		});
	}

	override async run(): Promise<void> { }
}

// ---- New session mode picker (NewSessionControl) ----

const NEW_SESSION_MODE_PICKER_ID = 'sessions.agentHost.newSessionModePicker';

export class NewSessionModePickerAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_MODE_PICKER_ID,
			title: localize2('agentHostNewSessionModePicker', "Agent Mode"),
			f1: false,
			menu: [{
				id: Menus.NewSessionControl,
				group: 'navigation',
				order: 0,
				// On phone the {@link MobileChatInputConfigPicker} replaces
				// this picker with a unified mode + model bottom sheet, so
				// gate this desktop-only Action out of phone layouts.
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled,
					ContextKeyExpr.or(IsActiveSessionLocalAgentHost, IsActiveSessionRemoteAgentHost),
					IsPhoneLayoutContext.negate(),
				),
			}],
		});
	}

	override async run(): Promise<void> { }
}


// ---- Running session config picker ----

const RUNNING_SESSION_CONFIG_PICKER_ID = 'sessions.agentHost.runningSessionConfigPicker';

export class RunningSessionConfigPickerAction extends Action2 {
	constructor() {
		super({
			id: RUNNING_SESSION_CONFIG_PICKER_ID,
			title: localize2('agentHostRunningSessionConfigPicker', "Session Approvals"),
			f1: false,
			menu: [{
				id: MenuId.ChatInput,
				group: 'navigation',
				order: 0.2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, InSessionHostScopeContext, ExperimentalSessionComposerLayout),
			}, {
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 10,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, InSessionHostScopeContext, LegacySessionComposerLayout),
			}],
		});
	}

	override async run(): Promise<void> { }
}

const RUNNING_SESSION_PERMISSION_MODE_PICKER_ID = 'sessions.agentHost.runningSessionPermissionModePicker';

export class RunningSessionPermissionModePickerAction extends Action2 {
	constructor() {
		super({
			id: RUNNING_SESSION_PERMISSION_MODE_PICKER_ID,
			title: localize2('agentHostRunningSessionPermissionModePicker', "Approvals"),
			f1: false,
			menu: [{
				id: MenuId.ChatInput,
				group: 'navigation',
				order: 0.3,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, InSessionHostScopeContext, ExperimentalSessionComposerLayout),
			}, {
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 11,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, InSessionHostScopeContext, LegacySessionComposerLayout),
			}],
		});
	}

	override async run(): Promise<void> { }
}

// ---- Running session Codex approvals picker ----
// Codex-specific "Approvals" chip for a running session. Mutually exclusive
// with the Claude permission-mode picker (order 11) — each hides when its
// backing property is absent from the active session's schema.

const RUNNING_SESSION_CODEX_APPROVALS_PICKER_ID = 'sessions.agentHost.runningSessionCodexApprovalsPicker';

export class RunningSessionCodexApprovalsPickerAction extends Action2 {
	constructor() {
		super({
			id: RUNNING_SESSION_CODEX_APPROVALS_PICKER_ID,
			title: localize2('agentHostRunningSessionCodexApprovalsPicker', "Approvals"),
			f1: false,
			menu: [{
				id: MenuId.ChatInput,
				group: 'navigation',
				order: 0.4,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, InSessionHostScopeContext, ExperimentalSessionComposerLayout),
			}, {
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 12,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeyExprs.isAgentHostSession, InSessionHostScopeContext, LegacySessionComposerLayout),
			}],
		});
	}

	override async run(): Promise<void> { }
}


// ---- Running session mode picker (before approvals) ----

const RUNNING_SESSION_MODE_PICKER_ID = 'sessions.agentHost.runningSessionModePicker';

export class RunningSessionModePickerAction extends Action2 {
	constructor() {
		super({
			id: RUNNING_SESSION_MODE_PICKER_ID,
			title: localize2('agentHostRunningSessionModePicker', "Agent Mode"),
			f1: false,
			menu: [{
				id: MenuId.ChatInput,
				group: 'navigation',
				order: 0.1,
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled,
					ChatContextKeyExprs.isAgentHostSession,
					InSessionHostScopeContext,
					ChatContextKeys.hasPendingDelegationTarget.negate(),
					ExperimentalSessionComposerLayout,
				),
			}, {
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 9,
				// Hide the agent mode picker while a delegation (continue in) target is pending.
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled,
					ChatContextKeyExprs.isAgentHostSession,
					InSessionHostScopeContext,
					ChatContextKeys.hasPendingDelegationTarget.negate(),
					LegacySessionComposerLayout,
				),
			}],
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		showActiveSessionModePicker(accessor);
	}
}
/**
 * Registers the configuration pickers of new and running agent host sessions, until the returned disposable is disposed.
 *
 * Call it once per window, from the one module or contribution that owns these registrations: its registrations are
 * global, and registering them twice throws or duplicates them.
 */
export function registerAgentHostSessionConfigPickerActions(): IDisposable {
	const store = new DisposableStore();

	store.add(registerAction2(NewSessionApprovePickerAction));
	store.add(registerAction2(NewSessionPermissionModePickerAction));
	store.add(registerAction2(NewSessionCodexApprovalsPickerAction));
	store.add(registerAction2(NewSessionModePickerAction));
	store.add(registerAction2(RunningSessionConfigPickerAction));
	store.add(registerAction2(RunningSessionPermissionModePickerAction));
	store.add(registerAction2(RunningSessionCodexApprovalsPickerAction));
	store.add(registerAction2(RunningSessionModePickerAction));

	return store;
}
