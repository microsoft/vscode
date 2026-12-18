/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, IReader, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IExtUri } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { hasKey, isDefined } from '../../../../base/common/types.js';
import { IMatch } from '../../../../base/common/filters.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuRegistry, MenuId, registerAction2, MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService, isConfigured } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { InputFocusedContext } from '../../../../platform/contextkey/common/contextkeys.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatWindow, IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { openChatInWindow } from '../../chatWindow/browser/openChatInWindow.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IKeybindings, KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { WorkbenchListFocusContextKey } from '../../../../platform/list/browser/listService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { ActiveEditorContext, ChordRepeatContext, EditorAreaFocusContext, FocusedViewContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, LayoutModeContext } from '../../../../workbench/common/contextkeys.js';
import { IWorkbenchLayoutService, Parts } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { getQuickNavigateHandler, inQuickPickContext } from '../../../../workbench/browser/quickaccess.js';
import { Menus, SessionHeaderMenus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';
import { CanGoBackContext, CanGoForwardContext, MultipleSessionsVisibleContext, SessionIsArchivedContext, SessionIsCreatedContext, SessionHasSplitChatsContext, SessionIsMaximizedContext, SessionIsStickyContext, SessionsFocusContext, SessionSupportsForkContext, SessionSupportsMultipleChatsContext, SessionSupportsRenameContext, SessionsWelcomeVisibleContext, SessionIdContext, SessionHasMultipleCommittedChatsContext, SessionHasMultipleOpenChatsContext, SessionsPickerVisibleContext, SessionActiveChatIsClosableContext, SessionFocusedChatIsRenameTargetContext, SessionActiveChatIsDeletableContext, SessionActiveChatIsUntitledContext, SessionChatsPickerVisibleContext, SessionActiveChatHasSideChatsContext, SessionActiveChatResourceContext, SessionsEditorScopeContext, SessionsHasClosedItemContext, IsNewChatSessionContext, SESSIONS_LIST_PROMOTE_NEW_CHAT_ACTION_DEFAULT, SessionsListPromoteNewChatActionContext, SessionHeaderActiveChatIsPinnedContext, SessionHeaderShowsChatContext, SessionHeaderTargetsChatContext, SessionInChatEditorContext, SessionItemIsMultiSelectionContext, IsPhoneLayoutContext, SessionToolbarShowsSessionContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { SessionsTitleBarNewSessionEnabledContext } from '../../../common/agentsWindowContextKeys.js';
import { ADD_CHAT_TO_SESSION_COMMAND_ID, ARRANGE_SESSIONS_COMMAND_ID, CLOSE_CHAT_COMMAND_ID, CLOSE_OTHER_CHATS_COMMAND_ID, CLOSE_SESSION_COMMAND_ID, DETACH_CHAT_COMMAND_ID, EVEN_SESSION_SIZES_COMMAND_ID, FOCUS_ACTIVE_SESSION_COMMAND_ID, FOCUS_NEXT_CHAT_GROUP_COMMAND_ID, FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID, MOVE_CHAT_TO_NEXT_GROUP_COMMAND_ID, MOVE_CHAT_TO_PREVIOUS_GROUP_COMMAND_ID, RENAME_CHAT_COMMAND_ID, RENAME_SESSION_COMMAND_ID, SESSION_GRID_DOCK_COMMANDS, SESSION_GRID_FOCUS_COMMANDS, SESSION_GRID_MOVE_COMMANDS, SPLIT_CHAT_GROUP_DOWN_COMMAND_ID, SPLIT_CHAT_GROUP_RIGHT_COMMAND_ID, TOGGLE_MAXIMIZE_SESSION_COMMAND_ID, TOGGLE_PIN_CHAT_COMMAND_ID, TOGGLE_PIN_SESSION_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISideChatPlacementService } from '../../../../workbench/contrib/sessions/browser/sideChatPlacement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { getWindowHost, IFocusedSessionHostService, ISessionHost, SessionHostKind } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { IChatHostOpenerService } from '../../../../workbench/services/sessions/browser/chatHostOpener.js';
import { ISessionCommandTarget, resolveCommandOriginHost, resolveGridCommandPane, resolveGridCommandView, resolvePaneCommandTarget, resolveSessionCommandTarget } from '../../../../workbench/contrib/sessions/browser/sessionCommandTarget.js';
import { WindowCanvasInput } from '../../../../workbench/contrib/sessions/browser/windowCanvas.js';
import { ChatOriginKind, getChatCapabilities, getGitHubPullRequestRefs, getHighestPriorityPullRequestIcon, getSessionPresentationWorkspace, getSessionWorkspaceKind, getUntitledSessionTitle, IChat, isSideChatOf, ISession, SessionStatus, SessionWorkspaceKind } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { $, append, EventHelper, EventLike, getWindow, isMouseEvent, ModifierKeyEmitter, reset } from '../../../../base/browser/dom.js';
import { BaseActionViewItem, IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { NewSplitButtonActionViewItem } from '../../../../workbench/contrib/sessions/browser/newSplitButton/newSplitButtonActionViewItem.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindingLabel/keybindingLabel.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { isWeb, OS } from '../../../../base/common/platform.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { asCssVariable } from '../../../../platform/theme/common/colorRegistry.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { markOnboardingTarget } from '../../../../workbench/contrib/onboarding/browser/spotlight/onboardingTarget.js';
import { IWorkbenchAssignmentService } from '../../../../workbench/services/assignment/common/assignmentService.js';
import { registerViewNavigationCommand } from '../../../../workbench/browser/actions/navigationActions.js';
import { agentsNewSessionButtonBackground, agentsNewSessionButtonBorder, agentsNewSessionButtonForeground, agentsNewSessionButtonHoverBackground } from '../../../../workbench/contrib/sessions/common/theme.js';
import { logSessionsInteraction, SessionsInteractionSource } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { NEW_SESSION_ACTION_ID, NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/chatConstants.js';
import { IWindowCommandContext } from '../../../../workbench/common/windowCommandContext.js';
import { groupSessionsForPicker } from './sessionsPicker.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { SessionSearchModel } from '../../../../workbench/contrib/sessions/common/sessionSearch.js';
import { getSessionConversationActionId, SESSION_CONVERSATION_SIDE_CHATS_GROUP } from '../../../../workbench/contrib/sessions/browser/sessionConversationGroups.js';
import { SessionsList } from '../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { ISessionChatItem, SessionChatItemCanDeleteContext, SessionChatItemCanMoveContext, SessionChatItemCanRenameContext, SessionChatItemHasMoveDestinationContext, SessionChatItemIsArchivedContext, SessionChatItemIsUntitledContext, SessionItemHasMoveDestinationContext, SessionItemInExternalSectionContext, SessionItemIsCloudContext, SessionsGrouping, SessionsListFocusedChatItemContext } from '../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionsView, SessionsViewGroupingContext, SessionsViewId } from '../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import './media/newSessionActionViewItem.css';
import { INewSessionComposerService } from '../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { Direction } from '../../../../base/browser/ui/grid/grid.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';
import { ForkConversationActionId } from '../../../../workbench/contrib/chat/browser/actions/chatForkActions.js';
import { ChatMoveSettingId } from '../../../../platform/agentHost/common/agentHostChatMove.js';
import { ChatEntitlementContextKeys, IChatEntitlementService } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { getChatMoveDestinations, getSessionMoveDestinations, isChatMoveDndEnabled, isCrossAgentChatMoveEnabled, ISessionsListMoveDestination, runSessionsListMove, SessionsListMove } from '../../../../workbench/contrib/sessions/browser/views/sessionsListChatMove.js';

export const NEW_SESSION_BUTTON_STYLE_SETTING = 'sessions.newSessionButton.style';
export const NEW_SESSION_BUTTON_STYLE_TREATMENT = 'agentSessionsNewSessionButtonStyle';
export type NewSessionButtonStyle = 'default' | 'lightweight' | 'lightweightWithKeybindingBackground';

// -- Show Sessions Picker --

/** The chat window of `host`, by the host of its window: none for the main window. */
export function getChatWindowOfHost(host: ISessionHost | undefined, chatWindowService: IChatWindowService): IChatWindow | undefined {
	const windowHost = host && getWindowHost(host);
	const windowId = windowHost?.kind === SessionHostKind.ChatWindow ? windowHost.windowId.get() : undefined;
	return windowId === undefined ? undefined : chatWindowService.getWindow(windowId);
}

/** The chat window the Sessions picker runs in, by the host it runs for: what it opens there opens in that window. */
export function getSessionsPickerChatWindow(target: ISessionCommandTarget | undefined, chatWindowService: IChatWindowService): IChatWindow | undefined {
	return getChatWindowOfHost(target?.host, chatWindowService);
}

/**
 * Opens `session`, picked in the Sessions picker of the chat window `window`, as a tab of that window, as opening a chat in
 * a window does: beside the window's active chat, in a group of its own, to the side; where it shows in a window already,
 * there.
 */
export function openPickedSessionInChatWindow(accessor: ServicesAccessor, session: ISession, window: IChatWindow, options: { readonly preserveFocus: boolean; readonly toSide: boolean }): Promise<void> {
	return openChatInWindow(accessor, session, undefined, { window, preserveFocus: options.preserveFocus, beside: options.toSide ? window.chat.get() : undefined });
}

/**
 * Opens a new session, picked in the Sessions picker: in the chat window `window` it runs in, as a new session of that
 * window, as a tab of its active chat or beside it to the side; elsewhere in the main window.
 */
export async function openPickedNewSession(accessor: ServicesAccessor, window: IChatWindow | undefined, options: { readonly preserveFocus: boolean; readonly toSide: boolean }): Promise<void> {
	if (window) {
		await accessor.get(IChatWindowService).openNewChat(window, { beside: options.toSide, preserveFocus: options.preserveFocus });
		return;
	}
	const sessionsService = accessor.get(ISessionsService);
	sessionsService.openNewSession();
	sessionsService.focusActiveSession();
}

export const SHOW_SESSIONS_PICKER_COMMAND_ID = 'sessions.showSessionsPicker';

registerAction2(class ShowSessionsPickerAction extends Action2 {
	constructor() {
		super({
			id: SHOW_SESSIONS_PICKER_COMMAND_ID,
			title: localize2('showSessionsPicker', "Show Sessions Picker"),
			f1: true,
			category: SessionsCategories.Sessions,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyR,
				mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | KeyCode.KeyR },
				weight: KeybindingWeight.SessionsContrib,
				when: IsSessionsWindowContext,
			},
		});
	}

	override async run(accessor: ServicesAccessor) {
		const sessionsService = accessor.get(ISessionsService);
		const quickInputService = accessor.get(IQuickInputService);
		const sessionsListModelService = accessor.get(ISessionsListModelService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const sessionsProvidersService = accessor.get(ISessionsProvidersService);
		const contextKeyService = accessor.get(IContextKeyService);
		const composerService = accessor.get(INewSessionComposerService);

		const instantiationService = accessor.get(IInstantiationService);
		const target = resolveSessionCommandTarget(accessor, []);
		const activeSessionId = target?.session?.sessionId;
		// Picked in a chat window, a session opens as a tab of that window
		const chatWindow = getSessionsPickerChatWindow(target, accessor.get(IChatWindowService));

		interface ISessionPickItem extends IQuickPickItem {
			session?: ISession;
		}

		const toPickItem = (session: ISession, reader: IReader): ISessionPickItem => {
			const title = session.title.read(reader) || getUntitledSessionTitle(session.isQuickChat?.read(reader) ?? false);

			// Status icon, mirroring the sessions list and session header.
			const status = session.status.read(reader);
			const isRead = session.isRead.read(reader);
			const isArchived = session.isArchived.read(reader);
			const workspace = session.workspace.read(reader);
			const gitHubInfo = workspace?.folders[0]?.gitRepository?.gitHubInfo.read(reader);
			// A provider icon is authoritative: the workspace's pull requests may belong to other chats.
			const completedStateIcon = session.completedStateIcon
				? session.completedStateIcon.read(reader)
				: getHighestPriorityPullRequestIcon(getGitHubPullRequestRefs(gitHubInfo).map(pullRequest => pullRequest.icon));
			const icon = sessionsListModelService.getStatusIcon(status, isRead, isArchived, completedStateIcon);

			// Second row: workspace (with its icon, like the session header /
			// list) and the relative time. A leading blank icon aligns the
			// workspace icon under the title text (the status icon sits in the
			// left gutter).
			const detailParts: string[] = [];
			const presentationWorkspace = workspace?.label ? getSessionPresentationWorkspace(session, reader) : undefined;
			if (presentationWorkspace?.label) {
				const kind = getSessionWorkspaceKind(presentationWorkspace);
				const workspaceIcon = presentationWorkspace.typeIcon ?? (kind === SessionWorkspaceKind.Virtual ? Codicon.cloud : kind === SessionWorkspaceKind.Folder ? Codicon.folder : Codicon.worktree);
				detailParts.push(`$(${Codicon.blank.id}) $(${workspaceIcon.id}) ${presentationWorkspace.label}`);
			} else {
				detailParts.push(`$(${Codicon.blank.id})`);
			}
			detailParts.push(fromNow(session.updatedAt.read(reader), true, true));

			return {
				id: session.sessionId,
				label: title,
				detail: detailParts.join(' \u00B7 '),
				iconClass: ThemeIcon.asClassName(icon),
				iconColor: icon.color,
				session,
			};
		};

		const picker = quickInputService.createQuickPick<ISessionPickItem>({ useSeparators: true });
		// Hosts that can search also find sessions by their messages, which matching on labels and details cannot.
		const providerSearches = sessionsProvidersService.getProviders().map(provider => provider.createSessionSearch?.()).filter(isDefined);
		picker.placeholder = providerSearches.length
			? localize('searchSessionsWithMessages', "Search sessions by name, folder, or message")
			: localize('searchSessions', "Search sessions by name or folder");
		picker.canAcceptInBackground = true;
		// Match on the detail row too so sessions can be found by their folder.
		picker.matchOnDetail = true;
		// Keep recency order and groups when filtering instead of re-sorting by label match.
		picker.sortByLabel = false;

		const disposables = new DisposableStore();
		disposables.add(picker);
		const search = disposables.add(new SessionSearchModel(providerSearches));
		disposables.add(picker.onDidChangeValue(value => search.setQuery(value)));
		const sessionsChanged = observableSignalFromEvent('sessionsPickerSessionsChanged', sessionsManagementService.onDidChangeSessions);
		disposables.add(autorun(reader => {
			sessionsChanged.read(reader);
			const { recent, other } = sessionsService.getRecentlyOpenedSessions();
			const sessionGroups = groupSessionsForPicker(recent, other, reader);
			const items: (ISessionPickItem | IQuickPickSeparator)[] = [{
				id: 'newSession',
				label: `$(add) ${localize('newSession', "New Session")}`,
				session: undefined,
			}];
			// The hosts' matches: those in a session's title show in its usual place, those only in a message after the rest.
			const searchResults = search.results.read(reader) ?? [];
			const titleMatches = new Map<string, IMatch[]>();
			const messageMatches = searchResults.filter(result => {
				if (result.matchInTitle || result.match === result.session.title.read(reader)) {
					titleMatches.set(result.session.sessionId, [...result.highlights]);
					return false;
				}
				return true;
			});
			let firstSessionItem: ISessionPickItem | undefined;
			const shownSessions = new Set<string>();
			const appendSessions = (label: string, sessions: readonly ISession[]): void => {
				if (sessions.length === 0) {
					return;
				}
				items.push({ type: 'separator', label });
				for (const session of sessions) {
					const highlights = titleMatches.get(session.sessionId);
					// Always shown when the host matched its title, which the picker's own filter may not match.
					const item: ISessionPickItem = highlights ? { ...toPickItem(session, reader), alwaysShow: true, highlights: { label: highlights } } : toPickItem(session, reader);
					shownSessions.add(session.sessionId);
					firstSessionItem ??= item;
					items.push(item);
				}
			};

			appendSessions(localize('sessionsPickerNeedsInput', "needs input"), sessionGroups.needsInput);
			appendSessions(localize('sessionsPickerUnread', "unread"), sessionGroups.unread);
			appendSessions(localize('recentlyOpened', "recently opened"), sessionGroups.recent);
			appendSessions(localize('otherSessions', "other sessions"), sessionGroups.other);

			// Matches the groups above do not show, such as done sessions, and sessions found only by a message.
			const otherMatches = searchResults.filter(result => !shownSessions.has(result.session.sessionId) || messageMatches.includes(result));
			if (otherMatches.length) {
				items.push({ type: 'separator', label: localize('sessionsPickerOtherMatches', "other matches") });
				for (const result of otherMatches) {
					const highlights = titleMatches.get(result.session.sessionId);
					// Always shown: the picker's own filter may not match the query as the host did.
					items.push(highlights
						? { ...toPickItem(result.session, reader), id: `match:${result.session.sessionId}`, alwaysShow: true, highlights: { label: highlights } }
						: { ...toPickItem(result.session, reader), id: `message:${result.session.sessionId}`, detail: `$(${Codicon.blank.id}) $(${Codicon.comment.id}) ${result.match}`, alwaysShow: true });
				}
			}
			const activeItemId = picker.activeItems[0]?.id;
			picker.items = items;
			const activeItem = activeItemId
				? items.find((item): item is ISessionPickItem => item.type !== 'separator' && item.id === activeItemId)
				: firstSessionItem;
			if (activeItem) {
				picker.activeItems = [activeItem];
			}
		}));

		// Expose a context key while the picker is open so the navigate
		// keybindings (bound to the same chord as this command) can advance the
		// selection instead of re-opening the picker.
		const pickerVisibleContext = SessionsPickerVisibleContext.bindTo(contextKeyService);
		pickerVisibleContext.set(true);
		disposables.add(toDisposable(() => pickerVisibleContext.reset()));

		const openSelected = (selected: ISessionPickItem, inBackground: boolean, toSide: boolean): void => {
			composerService.notifyUserNavigation();
			if (!selected.session) {
				void instantiationService.invokeFunction(accessor => openPickedNewSession(accessor, chatWindow, { preserveFocus: inBackground, toSide })).catch(onUnexpectedError);
				return;
			}

			if (chatWindow) {
				const session = selected.session;
				void instantiationService.invokeFunction(accessor => openPickedSessionInChatWindow(accessor, session, chatWindow, { preserveFocus: inBackground, toSide })).catch(onUnexpectedError);
				return;
			}

			// Open to the side: place the session in a new grid slot next to the
			// currently active session instead of replacing it. Falls back to a
			// normal open when there is no active session to anchor against or the
			// session is already the active one.
			if (toSide && activeSessionId !== undefined && selected.session.sessionId !== activeSessionId) {
				void sessionsService.openSessionsAt([selected.session], activeSessionId, 'right', { preserveFocus: inBackground, activate: inBackground ? false : 'first', source: 'sessionsList' }).catch(onUnexpectedError);
			} else {
				sessionsService.openSession(selected.session.resource, { preserveFocus: inBackground, source: 'sessionsList' });
			}
		};

		disposables.add(picker.onDidAccept(e => {
			const [selected] = picker.selectedItems;
			if (selected) {
				const toSide = picker.keyMods.ctrlCmd || picker.keyMods.alt;
				openSelected(selected, e.inBackground, toSide);
			}
			// Background accept (e.g. Right Arrow) keeps the picker open so the
			// user can continue navigating, mirroring editor quick open.
			if (!e.inBackground) {
				picker.hide();
			}
		}));
		disposables.add(picker.onDidHide(() => disposables.dispose()));

		picker.show();
	}
});

// -- Sessions Picker Quick Navigation --
// While the sessions picker is open, pressing the same chord again advances the
// active item (and Shift goes backwards), so the user can hold the modifier and
// tab through sessions, then release to open the focused one.

const SESSIONS_PICKER_NAVIGATE_NEXT_ID = 'sessions.showSessionsPicker.navigateNext';
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: SESSIONS_PICKER_NAVIGATE_NEXT_ID,
	weight: KeybindingWeight.SessionsContrib + 50,
	handler: getQuickNavigateHandler(SESSIONS_PICKER_NAVIGATE_NEXT_ID, true),
	when: SessionsPickerVisibleContext,
	primary: KeyMod.CtrlCmd | KeyCode.KeyR,
	mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | KeyCode.KeyR },
});

const SESSIONS_PICKER_NAVIGATE_PREVIOUS_ID = 'sessions.showSessionsPicker.navigatePrevious';
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: SESSIONS_PICKER_NAVIGATE_PREVIOUS_ID,
	weight: KeybindingWeight.SessionsContrib + 50,
	handler: getQuickNavigateHandler(SESSIONS_PICKER_NAVIGATE_PREVIOUS_ID, false),
	when: SessionsPickerVisibleContext,
	primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyR,
	mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyR },
});

// -- Go Back --

const sessionNavigationWhen = ContextKeyExpr.and(IsSessionsWindowContext,
	ContextKeyExpr.or(EditorAreaFocusContext.toNegated(), ActiveEditorContext.isEqualTo(WindowCanvasInput.EDITOR_ID)));

registerAction2(class GoBackAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.goBack',
			title: {
				...localize2('sessionsGoBack', "Go Back"),
				mnemonicTitle: localize({ key: 'miSessionsBack', comment: ['&& denotes a mnemonic'] }, "&&Back")
			},
			f1: true,
			icon: Codicon.arrowLeft,
			tooltip: localize('sessionsGoBackTooltip', "Go Back One Session"),
			category: SessionsCategories.Sessions,
			precondition: CanGoBackContext,
			keybinding: [{
				// Higher than `WorkbenchContrib` so the `Ctrl+Shift+Tab` secondary wins over the
				// editor quick-open actions (which bind the same chord at `WorkbenchContrib`).
				weight: KeybindingWeight.SessionsContrib,
				win: { primary: KeyMod.Alt | KeyCode.LeftArrow, secondary: [KeyCode.BrowserBack, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Tab] },
				mac: { primary: KeyMod.WinCtrl | KeyCode.Minus, secondary: [KeyCode.BrowserBack, KeyMod.WinCtrl | KeyMod.Shift | KeyCode.Tab] },
				linux: { primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Minus, secondary: [KeyMod.Alt | KeyCode.LeftArrow, KeyCode.BrowserBack, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Tab] },
				when: sessionNavigationWhen,
			}, {
				weight: KeybindingWeight.SessionsContrib,
				mac: { primary: KeyMod.Alt | KeyCode.LeftArrow },
				when: ContextKeyExpr.and(sessionNavigationWhen, InputFocusedContext.negate(), EditorContextKeys.textInputFocus.negate()),
			}],
			menu: [{
				id: AgentsWindowMenus.TitleBarCenterLeft,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), SessionsWelcomeVisibleContext.toNegated()),
			}, {
				id: AgentsWindowMenus.GoMenu,
				group: '1_history_nav',
				order: 1,
			}]
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ISessionsService).openPreviousSession();
	}
});

// -- Go Forward --

registerAction2(class GoForwardAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.goForward',
			title: {
				...localize2('sessionsGoForward', "Go Forward"),
				mnemonicTitle: localize({ key: 'miSessionsForward', comment: ['&& denotes a mnemonic'] }, "&&Forward")
			},
			f1: true,
			icon: Codicon.arrowRight,
			tooltip: localize('sessionsGoForwardTooltip', "Go Forward One Session"),
			category: SessionsCategories.Sessions,
			precondition: CanGoForwardContext,
			keybinding: [{
				// Higher than `WorkbenchContrib` so the `Ctrl+Tab` secondary wins over the
				// editor quick-open actions (which bind the same chord at `WorkbenchContrib`).
				weight: KeybindingWeight.SessionsContrib,
				win: { primary: KeyMod.Alt | KeyCode.RightArrow, secondary: [KeyCode.BrowserForward, KeyMod.CtrlCmd | KeyCode.Tab] },
				mac: { primary: KeyMod.WinCtrl | KeyMod.Shift | KeyCode.Minus, secondary: [KeyCode.BrowserForward, KeyMod.WinCtrl | KeyCode.Tab] },
				linux: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Minus, secondary: [KeyMod.Alt | KeyCode.RightArrow, KeyCode.BrowserForward, KeyMod.CtrlCmd | KeyCode.Tab] },
				when: sessionNavigationWhen,
			}, {
				weight: KeybindingWeight.SessionsContrib,
				mac: { primary: KeyMod.Alt | KeyCode.RightArrow },
				when: ContextKeyExpr.and(sessionNavigationWhen, InputFocusedContext.negate(), EditorContextKeys.textInputFocus.negate()),
			}],
			menu: [{
				id: AgentsWindowMenus.TitleBarCenterLeft,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), SessionsWelcomeVisibleContext.toNegated()),
			}, {
				id: AgentsWindowMenus.GoMenu,
				group: '1_history_nav',
				order: 2,
			}]
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ISessionsService).openNextSession();
	}
});

// -- Focus Active Session --

registerAction2(class FocusActiveSessionAction extends Action2 {
	constructor() {
		super({
			id: FOCUS_ACTIVE_SESSION_COMMAND_ID,
			title: localize2('focusActiveSession', "Focus Active Session"),
			f1: true,
			category: SessionsCategories.Sessions,
			keybinding: {
				// Like Open Chat (Agent) in editor windows. Must outrank its binding
				// (WorkbenchContrib) so that in the sessions window the chord
				// focuses the active session. Using the normal open chat action will not work for new session views.
				// The Open Chat and Toggle Chat chord opens the Sessions view instead.
				weight: KeybindingWeight.SessionsContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyI,
				linux: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyI
				},
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		// In a chat window, the input of the chat its host shows, in that window; never another window's.
		const host = resolveSessionCommandTarget(accessor, [])?.host;
		if (host && getWindowHost(host).kind === SessionHostKind.ChatWindow) {
			const chat = host.chat.get();
			const widget = chat && accessor.get(IChatWidgetService).getWidgetBySessionResource(chat.resource);
			widget?.focusInput();
			return;
		}
		accessor.get(ISessionsService).focusActiveSession();
	}
});

/**
 * The Sessions grid shows in the main window only. Its commands are not enabled in a chat window, whose chats are editors
 * with the editor groups' own commands, and do nothing while a chat window is the focused host, rather than act on the
 * main window's grid.
 */
const sessionGridWindowWhen = IsAuxiliaryWindowContext.toNegated();

function isChatWindowFocused(accessor: ServicesAccessor): boolean {
	return accessor.get(IFocusedSessionHostService).getFocusedHost()?.kind === SessionHostKind.ChatWindow;
}

function withActiveSessionView(accessor: ServicesAccessor, action: (view: NonNullable<ReturnType<ISessionsPartService['getSessionView']>>) => void): void {
	const view = resolveGridCommandView(accessor);
	if (view) {
		action(view);
	}
}

registerAction2(class FocusPreviousChatGroupAction extends Action2 {
	constructor() {
		super({
			id: FOCUS_PREVIOUS_CHAT_GROUP_COMMAND_ID,
			title: localize2('focusPreviousChatGroup', "Focus Previous Chat Group"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: sessionGridWindowWhen,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.LeftArrow),
				when: ContextKeyExpr.and(IsSessionsWindowContext, EditorAreaFocusContext.toNegated()),
			},
		});
	}

	override run(accessor: ServicesAccessor): void {
		withActiveSessionView(accessor, view => view.focusAdjacentChatGroup('previous'));
	}
});

registerAction2(class FocusNextChatGroupAction extends Action2 {
	constructor() {
		super({
			id: FOCUS_NEXT_CHAT_GROUP_COMMAND_ID,
			title: localize2('focusNextChatGroup', "Focus Next Chat Group"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: sessionGridWindowWhen,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.RightArrow),
				when: ContextKeyExpr.and(IsSessionsWindowContext, EditorAreaFocusContext.toNegated()),
			},
		});
	}

	override run(accessor: ServicesAccessor): void {
		withActiveSessionView(accessor, view => view.focusAdjacentChatGroup('next'));
	}
});

registerAction2(class SplitChatGroupRightAction extends Action2 {
	constructor() {
		super({
			id: SPLIT_CHAT_GROUP_RIGHT_COMMAND_ID,
			title: localize2('splitChatGroupRight', "Split Chat Group Right"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: sessionGridWindowWhen,
		});
	}

	override run(accessor: ServicesAccessor): void {
		withActiveSessionView(accessor, view => view.splitActiveChat('right'));
	}
});

registerAction2(class SplitChatGroupDownAction extends Action2 {
	constructor() {
		super({
			id: SPLIT_CHAT_GROUP_DOWN_COMMAND_ID,
			title: localize2('splitChatGroupDown', "Split Chat Group Down"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: sessionGridWindowWhen,
		});
	}

	override run(accessor: ServicesAccessor): void {
		withActiveSessionView(accessor, view => view.splitActiveChat('bottom'));
	}
});

registerAction2(class MoveChatToPreviousGroupAction extends Action2 {
	constructor() {
		super({
			id: MOVE_CHAT_TO_PREVIOUS_GROUP_COMMAND_ID,
			title: localize2('moveChatToPreviousGroup', "Move Chat to Previous Group"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: sessionGridWindowWhen,
		});
	}

	override run(accessor: ServicesAccessor): void {
		withActiveSessionView(accessor, view => view.moveActiveChatToAdjacentGroup('previous'));
	}
});

registerAction2(class MoveChatToNextGroupAction extends Action2 {
	constructor() {
		super({
			id: MOVE_CHAT_TO_NEXT_GROUP_COMMAND_ID,
			title: localize2('moveChatToNextGroup', "Move Chat to Next Group"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: sessionGridWindowWhen,
		});
	}

	override run(accessor: ServicesAccessor): void {
		withActiveSessionView(accessor, view => view.moveActiveChatToAdjacentGroup('next'));
	}
});

registerAction2(class DetachChatAction extends Action2 {
	constructor() {
		super({
			id: DETACH_CHAT_COMMAND_ID,
			title: localize2('detachChat', "Detach Chat into New Pane"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, ChatContextKeys.enabled, SessionIsCreatedContext, SessionActiveChatIsClosableContext),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const sessionsService = accessor.get(ISessionsService);
		const view = resolveGridCommandView(accessor);
		const pane = view && sessionsService.getPaneOfHost(view.host);
		const chat = pane?.chat.get();
		if (pane && chat) {
			await sessionsService.detachChat(pane, chat.resource);
		}
	}
});

// -- Focus Nth Session in the Grid (Cmd/Ctrl+1..9) --
// Mirrors VS Code's "Focus Editor Group N": Ctrl/Cmd+1..8 focus that grid slot
// and Ctrl/Cmd+9 focuses the LAST slot. Does nothing when the slot doesn't exist.
// While an editor part has focus, the keys stay with its own editor group commands.

for (let index = 0; index < 9; index++) {
	const position = index + 1;
	const isLast = position === 9;
	registerAction2(class FocusSessionByPositionAction extends Action2 {
		constructor() {
			super({
				id: `sessions.focusSessionInGrid${position}`,
				title: isLast
					? localize2('focusLastSessionInGrid', "Focus Last Session in Grid")
					: localize2('focusSessionInGrid', "Focus Session {0} in Grid", position),
				f1: true,
				category: SessionsCategories.Sessions,
				precondition: sessionGridWindowWhen,
				keybinding: {
					weight: KeybindingWeight.SessionsContrib,
					primary: KeyMod.CtrlCmd | (KeyCode.Digit1 + index),
					when: ContextKeyExpr.and(IsSessionsWindowContext, EditorAreaFocusContext.negate()),
				},
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			if (isChatWindowFocused(accessor)) {
				return;
			}
			const sessionsService = accessor.get(ISessionsService);
			const sessionsPartService = accessor.get(ISessionsPartService);

			const pane = sessionsPartService.getPaneAtPosition(isLast ? -1 : index);
			if (!pane) {
				return;
			}
			sessionsService.activatePane(pane);
			sessionsPartService.focusPane(pane);
		}
	});
}

// -- Close All Sessions --

registerAction2(class CloseAllSessionsAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.closeAllSessions',
			title: localize2('closeAllSessions', "Close All Sessions"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: IsSessionsWindowContext,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyW),
				// Only fire from the keyboard while a session (its chat view) has focus.
				when: ContextKeyExpr.and(IsSessionsWindowContext, SessionsFocusContext),
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		accessor.get(ISessionsService).closeAllSessions();
	}
});

// -- Chat tab navigation, rename, new chat, & close (within the active session's tab strip) --

// These chords sit just above the session-level navigation/close commands so
// they win while a multi-chat session is focused, falling back to the
// session-level commands when the tab strip is not shown.
const CHAT_TAB_KEYBINDING_WEIGHT = KeybindingWeight.SessionsContrib + 10;

interface IChatRenameContext {
	readonly session: ISession;
	readonly chat: IChat;
	readonly inline?: boolean;
}

function getSessionsList(accessor: ServicesAccessor): SessionsList | undefined {
	return accessor.get(IViewsService).getViewWithId<SessionsView>(SessionsViewId)?.sessionsControl;
}

function getChatRenameContext(accessor: ServicesAccessor, context?: IChatRenameContext): IChatRenameContext | undefined {
	if (context) {
		return context;
	}

	const sessionsList = getSessionsList(accessor);
	const focusedChat = sessionsList?.getFocusedChatItem();
	if (focusedChat) {
		return focusedChat;
	}
	if (sessionsList?.getFocusedSessions() !== undefined) {
		return undefined;
	}

	const sessionView = accessor.get(ISessionsPartService).getFocusedSessionView();
	const session = sessionView?.getSession();
	const chat = sessionView?.getFocusedChat();
	return session && chat ? { session, chat } : undefined;
}

async function renameChatWithQuickInput(accessor: ServicesAccessor, context: IChatRenameContext): Promise<void> {
	const extUri = accessor.get(IUriIdentityService).extUri;
	const quickInputService = accessor.get(IQuickInputService);
	const sessionsManagementService = accessor.get(ISessionsManagementService);
	const { session, chat } = context;
	const resource = chat.resource;
	const initialChat = session.chats.get().find(candidate => extUri.isEqual(candidate.resource, resource));
	if (!initialChat || extUri.isEqual(resource, session.mainChat.get().resource) || initialChat.status.get() === SessionStatus.Untitled || !getChatCapabilities(initialChat, session, undefined).canRename) {
		return;
	}

	const initialTitle = initialChat.title.get().trim() || localize('untitledChat', "Untitled Chat");
	const newTitle = await quickInputService.input({
		value: initialTitle,
		prompt: localize('renameChat.prompt', "New chat title"),
		validateInput: async value => value.trim() ? undefined : localize('renameChat.empty', "Title cannot be empty"),
	});
	const trimmedTitle = newTitle?.trim();
	if (!trimmedTitle || trimmedTitle === initialTitle) {
		return;
	}

	const currentChat = session.chats.get().find(candidate => extUri.isEqual(candidate.resource, resource));
	if (!currentChat || extUri.isEqual(resource, session.mainChat.get().resource) || currentChat.status.get() === SessionStatus.Untitled || !getChatCapabilities(currentChat, session, undefined).canRename) {
		return;
	}

	await sessionsManagementService.renameChat(session, resource, trimmedTitle);
}

registerAction2(class RenameChatAction extends Action2 {
	constructor() {
		super({
			id: RENAME_CHAT_COMMAND_ID,
			title: localize2('renameActiveChat', "Rename..."),
			f1: false,
			category: SessionsCategories.Sessions,
			keybinding: {
				primary: KeyCode.F2,
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				when: ContextKeyExpr.and(
					IsSessionsWindowContext,
					ContextKeyExpr.or(
						SessionFocusedChatIsRenameTargetContext,
						ContextKeyExpr.and(FocusedViewContext.isEqualTo(SessionsViewId), WorkbenchListFocusContextKey, SessionsListFocusedChatItemContext),
					),
				),
			},
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '4_manage',
				order: 1,
				when: ContextKeyExpr.and(SessionChatItemCanRenameContext, SessionChatItemIsUntitledContext.negate()),
			}, ...SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/4_manage',
				order: 10,
				when: ContextKeyExpr.and(SessionIsCreatedContext, SessionHeaderShowsChatContext, SessionFocusedChatIsRenameTargetContext, SessionIsArchivedContext.negate()),
			}))],
		});
	}

	override async run(accessor: ServicesAccessor, context?: IChatRenameContext | ISession, chat?: IChat, ...rest: unknown[]): Promise<void> {
		let renameContext: IChatRenameContext | undefined;
		if (context && hasKey(context, { session: true })) {
			renameContext = context;
		} else if (context && chat) {
			renameContext = { session: context, chat, inline: true };
		}
		if (!renameContext) {
			const sessionsList = getSessionsList(accessor);
			const focusedChat = sessionsList?.getFocusedChatItem();
			if (focusedChat && sessionsList?.beginRenameChat(focusedChat)) {
				return;
			}
		}
		if (renameContext?.inline && resolvePaneCommandTarget(accessor, [context, chat, ...rest])?.view?.startChatTitleEditing(renameContext.chat.resource)) {
			return;
		}
		if (!renameContext && accessor.get(ISessionsPartService).getFocusedSessionView()?.startFocusedChatTitleEditing?.()) {
			return;
		}
		const target = getChatRenameContext(accessor, renameContext);
		if (target) {
			await renameChatWithQuickInput(accessor, target);
		}
	}
});

registerAction2(class OpenSessionListChatToSideAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.list.openChatToSide',
			title: localize2('splitView', "Split View"),
			f1: false,
			menu: {
				id: Menus.SessionChatItemOpenIn,
				group: 'navigation',
				order: 1,
			},
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionChatItem): Promise<void> {
		if (!context) {
			return;
		}
		const sessionsService = accessor.get(ISessionsService);
		if (!await sessionsService.canOpenSession(context.session)) {
			return;
		}
		await sessionsService.openChatToSide(context.session, context.chat.resource);
	}
});

registerAction2(class OpenSessionListChatInEditorWindowAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.list.openInEditorWindow',
			title: localize2('editorWindow', "Editor Window"),
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, SessionItemIsMultiSelectionContext.negate()),
			menu: [Menus.SessionItemOpenIn, Menus.SessionChatItemOpenIn].map(id => ({
				id,
				group: '1_editor',
				order: 3,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, IsPhoneLayoutContext.negate()),
			})),
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISession[] | ISessionChatItem): Promise<void> {
		const target = Array.isArray(context)
			? context.length === 1 ? { session: context[0], chat: context[0].mainChat.get() } : undefined
			: context;
		if (target) {
			await accessor.get(ICommandService).executeCommand(isWeb ? 'sessions.openInVSCode' : 'agents.openSessionInVSCode', target);
		}
	}
});

/** Moves a nested session (a chat of a session) into a new session of its own, like dropping it on the list's empty space. */
export const PROMOTE_CHAT_TO_SESSION_ACTION_ID = 'sessions.list.promoteChatToSession';

registerAction2(class PromoteChatToSessionAction extends Action2 {
	constructor() {
		super({
			id: PROMOTE_CHAT_TO_SESSION_ACTION_ID,
			title: localize2('moveChatToNewSession', "Move to New Session"),
			f1: false,
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '2_organize',
				order: 4,
				when: ContextKeyExpr.and(ContextKeyExpr.equals(`config.${ChatMoveSettingId.Enabled}`, true), ChatContextKeys.enabled, SessionChatItemCanMoveContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionChatItem): Promise<boolean> {
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const configurationService = accessor.get(IConfigurationService);
		if (!context || !isChatMoveDndEnabled(configurationService, accessor.get(IChatEntitlementService)) || !sessionsManagementService.canMoveChat(context.session, context.chat)) {
			return false;
		}
		const move: SessionsListMove = { kind: 'chat', session: context.session, chat: context.chat, destination: { kind: 'newSession' } };
		const sessionsList = getSessionsList(accessor);
		// Like a drop on the list, reveal and select the new session in the list once it shows it.
		return runSessionsListMove(move, sessionsManagementService, accessor.get(INotificationService), accessor.get(ILogService), {
			watch: sessionsList && (watched => sessionsList.watchMove(watched)),
		});
	}
});

/** The label of both "move into another session" commands; the quick pick's title says which kind of move it is. */
const MOVE_TO_SESSION_LABEL = localize2('moveToSession', "Move to Session...");

export const MOVE_CHAT_TO_SESSION_ACTION_ID = 'sessions.list.moveChatToSession';
export const MOVE_SESSION_INTO_SESSION_ACTION_ID = 'sessions.list.moveSessionIntoSession';

interface IMoveDestinationPickItem extends IQuickPickItem {
	readonly destination: ISessionsListMoveDestination;
}

/** Lets the user pick the session to move into, the most recently updated first. Resolves to `undefined` when cancelled. */
async function pickMoveDestination(quickInputService: IQuickInputService, destinations: readonly ISessionsListMoveDestination[], title: string, placeHolder: string): Promise<ISessionsListMoveDestination | undefined> {
	const items: IMoveDestinationPickItem[] = [...destinations]
		.sort((a, b) => b.session.updatedAt.get().getTime() - a.session.updatedAt.get().getTime())
		.map(destination => {
			const chatCount = destination.session.chats.get().length;
			return {
				label: destination.session.title.get(),
				description: destination.session.workspace.get()?.label,
				detail: chatCount === 1 ? localize('moveToSession.oneChat', "1 chat") : localize('moveToSession.chats', "{0} chats", chatCount),
				destination,
			};
		});
	const picked = await quickInputService.pick(items, { title, placeHolder, matchOnDescription: true, matchOnDetail: true });
	return picked?.destination;
}

/** Captures what a move needs from the accessor, which is not valid after the destination pick. */
function getMoveRunner(accessor: ServicesAccessor): (move: SessionsListMove) => Promise<boolean> {
	const sessionsManagementService = accessor.get(ISessionsManagementService);
	const notificationService = accessor.get(INotificationService);
	const logService = accessor.get(ILogService);
	const sessionsList = getSessionsList(accessor);
	return move => runSessionsListMove(move, sessionsManagementService, notificationService, logService, {
		watch: sessionsList && (watched => sessionsList.watchMove(watched)),
	});
}

registerAction2(class MoveChatToSessionAction extends Action2 {
	constructor() {
		super({
			id: MOVE_CHAT_TO_SESSION_ACTION_ID,
			title: MOVE_TO_SESSION_LABEL,
			f1: false,
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '2_organize',
				order: 3,
				when: ContextKeyExpr.and(ContextKeyExpr.equals(`config.${ChatMoveSettingId.Enabled}`, true), ChatContextKeys.enabled, SessionChatItemCanMoveContext, SessionChatItemHasMoveDestinationContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionChatItem): Promise<boolean> {
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const quickInputService = accessor.get(IQuickInputService);
		const runMove = getMoveRunner(accessor);
		const configurationService = accessor.get(IConfigurationService);
		if (!context || !isChatMoveDndEnabled(configurationService, accessor.get(IChatEntitlementService))) {
			return false;
		}
		const crossAgent = isCrossAgentChatMoveEnabled(configurationService);
		const destinations = getChatMoveDestinations(context.session, context.chat, sessionsManagementService.getSessions(), sessionsManagementService, crossAgent);
		if (!destinations.length) {
			return false;
		}
		const title = context.chat.title.get();
		const destination = await pickMoveDestination(quickInputService, destinations,
			localize('moveChatToSession.title', "Move '{0}' to Session", title),
			localize('moveChatToSession.placeholder', "Select the session to move '{0}' into; it becomes the session's last chat", title));
		if (!destination) {
			return false;
		}
		// The pick is asynchronous: check the destination still takes the chat.
		const current = getChatMoveDestinations(context.session, context.chat, sessionsManagementService.getSessions(), sessionsManagementService, crossAgent).find(candidate => candidate.session === destination.session);
		if (!current) {
			return false;
		}
		return runMove({ kind: 'chat', session: context.session, chat: context.chat, destination: { kind: 'session', session: current.session, after: current.after } });
	}
});

registerAction2(class MoveSessionIntoSessionAction extends Action2 {
	constructor() {
		super({
			id: MOVE_SESSION_INTO_SESSION_ACTION_ID,
			title: MOVE_TO_SESSION_LABEL,
			f1: false,
			precondition: SessionItemIsMultiSelectionContext.negate(),
			menu: [{
				id: MenuId.SessionItemContextMenu,
				group: '2_organize',
				order: 3,
				when: ContextKeyExpr.and(ContextKeyExpr.equals(`config.${ChatMoveSettingId.Enabled}`, true), ChatContextKeys.enabled, SessionItemHasMoveDestinationContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISession | ISession[]): Promise<boolean> {
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const quickInputService = accessor.get(IQuickInputService);
		const runMove = getMoveRunner(accessor);
		const session = Array.isArray(context) ? (context.length === 1 ? context[0] : undefined) : context;
		const configurationService = accessor.get(IConfigurationService);
		if (!session || !isChatMoveDndEnabled(configurationService, accessor.get(IChatEntitlementService))) {
			return false;
		}
		const crossAgent = isCrossAgentChatMoveEnabled(configurationService);
		const destinations = getSessionMoveDestinations(session, sessionsManagementService.getSessions(), sessionsManagementService, crossAgent);
		if (!destinations.length) {
			return false;
		}
		const title = session.title.get();
		const destination = await pickMoveDestination(quickInputService, destinations,
			localize('moveSessionIntoSession.title', "Move '{0}' into Session", title),
			localize('moveSessionIntoSession.placeholder', "Select the session to nest '{0}' under; it becomes the session's last chat", title));
		if (!destination) {
			return false;
		}
		const current = getSessionMoveDestinations(session, sessionsManagementService.getSessions(), sessionsManagementService, crossAgent).find(candidate => candidate.session === destination.session);
		if (!current) {
			return false;
		}
		return runMove({ kind: 'session', session, destination: current.session, after: current.after });
	}
});

registerAction2(class DeleteSessionListChatAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.list.deleteChat',
			title: localize2('deleteChat', "Delete..."),
			icon: Codicon.trash,
			f1: false,
			menu: [{
				id: Menus.SessionChatItemContext,
				group: '4_manage',
				order: 2,
				when: SessionChatItemCanDeleteContext,
			}, {
				id: Menus.SessionChatItemToolbar,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(SessionChatItemCanDeleteContext, SessionChatItemIsUntitledContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionChatItem): Promise<void> {
		if (!context || !getChatCapabilities(context.chat, context.session, undefined).canDelete) {
			return;
		}
		await accessor.get(ISessionsManagementService).deleteChat(
			context.session,
			context.chat.resource,
			context.chat.status.get() === SessionStatus.Untitled ? { skipConfirmation: true } : undefined,
		);
	}
});

// "New Nested Session" starts a nested session from the Sessions list.

registerAction2(class AddChatToSessionAction extends Action2 {
	constructor() {
		super({
			id: ADD_CHAT_TO_SESSION_COMMAND_ID,
			title: localize2('chatCompositeBar.addChat', "New Nested Session"),
			icon: Codicon.add,
			precondition: SessionItemIsMultiSelectionContext.negate(),
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				// Like Cmd/Ctrl+T in a browser — opens a new chat tab within the
				// active session. Scoped so it does not steal the shortcut outside
				// the agents window or when the session does not support multiple chats.
				when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, EditorAreaFocusContext.toNegated(), SessionIsCreatedContext, SessionSupportsMultipleChatsContext, SessionIsArchivedContext.negate()),
				primary: KeyMod.CtrlCmd | KeyCode.KeyT,
			},
			menu: [{
				id: Menus.SessionItemToolbar,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(SessionsListPromoteNewChatActionContext, SessionSupportsMultipleChatsContext, SessionIsArchivedContext.negate(), SessionItemInExternalSectionContext.negate(), SessionItemIsCloudContext.negate()),
			}, {
				id: Menus.SessionItemContextMenu,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(SessionSupportsMultipleChatsContext, SessionIsArchivedContext.negate(), SessionItemInExternalSectionContext.negate()),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISession | ISession[], ...rest: unknown[]): Promise<void> {
		const sessionsService = accessor.get(ISessionsService);
		const sessionsPartService = accessor.get(ISessionsPartService);
		const target = Array.isArray(context) ? context[0] : context ?? resolveGridCommandView(accessor)?.getSession();
		if (!target) {
			return;
		}
		await sessionsService.openNewChatInSession(target, { from: resolveCommandOriginHost(accessor, [context, ...rest]) });
		const activePane = sessionsService.activePane.get();
		if (activePane && activePane.session.get()?.sessionId === target.sessionId) {
			sessionsPartService.focusPane(activePane);
		} else {
			sessionsPartService.focusNewSessionSlot();
		}
	}
});

registerAction2(class ForkSessionAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.list.forkSession',
			title: localize2('forkSession', "Fork Session"),
			icon: Codicon.repoForked,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, SessionItemIsMultiSelectionContext.negate()),
			menu: [{
				id: Menus.SessionItemContextMenu,
				group: 'navigation',
				order: 2.5,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionSupportsForkContext, SessionIsArchivedContext.negate(), SessionItemInExternalSectionContext.negate()),
			}, {
				id: Menus.SessionChatItemContext,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionSupportsForkContext, SessionChatItemIsArchivedContext.negate(), SessionChatItemIsUntitledContext.negate()),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISession[] | ISessionChatItem): Promise<void> {
		const chat = Array.isArray(context) ? (context.length === 1 ? context[0].mainChat.get() : undefined) : context?.chat;
		if (!chat) {
			return;
		}
		const commandService = accessor.get(ICommandService);
		// The fork starts after the chat's last turn, which is known once its history is loaded.
		const reference = await accessor.get(IChatService).acquireOrLoadSession(chat.resource, ChatAgentLocation.Chat, CancellationToken.None, 'ForkSessionAction');
		try {
			await commandService.executeCommand(ForkConversationActionId, chat.resource);
		} finally {
			reference?.dispose();
		}
	}
});

function navigateChatTab(accessor: ServicesAccessor, direction: 'next' | 'previous'): void {
	const sessionsService = accessor.get(ISessionsService);
	const sessionsPartService = accessor.get(ISessionsPartService);
	const extUri = accessor.get(IUriIdentityService).extUri;
	const target = resolveGridCommandPane(accessor);
	if (!target) {
		return;
	}
	const { pane, session, host } = target;
	const tabs = pane.tabs.visibleChatTabs.get();
	if (tabs.length < 2) {
		return;
	}
	const activeChat = pane.chat.get();
	const currentIndex = activeChat ? tabs.findIndex(chat => extUri.isEqual(chat.resource, activeChat.resource)) : -1;
	const from = currentIndex === -1 ? 0 : currentIndex;
	const delta = direction === 'next' ? 1 : -1;
	const next = tabs[(from + delta + tabs.length) % tabs.length];
	sessionsService.openChat(session, next.resource, { from: host });
	sessionsPartService.focusPane(pane);
}

registerAction2(class NavigateNextChatAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.chatCompositeBar.navigateNextChat',
			title: localize2('navigateNextChat', "Go to Next Chat"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: SessionHasMultipleOpenChatsContext,
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, EditorAreaFocusContext.toNegated(), SessionHasMultipleOpenChatsContext),
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.BracketRight,
			},
		});
	}
	override run(accessor: ServicesAccessor): void {
		navigateChatTab(accessor, 'next');
	}
});

registerAction2(class NavigatePreviousChatAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.chatCompositeBar.navigatePreviousChat',
			title: localize2('navigatePreviousChat', "Go to Previous Chat"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: SessionHasMultipleOpenChatsContext,
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, EditorAreaFocusContext.toNegated(), SessionHasMultipleOpenChatsContext),
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.BracketLeft,
			},
		});
	}
	override run(accessor: ServicesAccessor): void {
		navigateChatTab(accessor, 'previous');
	}
});

// The close action is shared by chat tabs and chat-group headers. A main-chat
// group is removed without hiding the session's main chat.

registerAction2(class CloseChatAction extends Action2 {
	constructor() {
		super({
			id: CLOSE_CHAT_COMMAND_ID,
			title: localize2('closeActiveChat', "Close"),
			icon: Codicon.closeSmall,
			// Hidden from the palette because closing a chat requires either an
			// explicit tab context or an active chat group.
			f1: false,
			category: SessionsCategories.Sessions,
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				// Intercept Ctrl/Cmd+W (which otherwise closes the session) only
				// while the active chat is a closeable non-main chat, so it closes
				// the chat tab instead — like closing a tab vs the window.
				when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, EditorAreaFocusContext.toNegated(), SessionActiveChatIsClosableContext),
				primary: KeyMod.CtrlCmd | KeyCode.KeyW,
				win: { primary: KeyMod.CtrlCmd | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyCode.KeyW] },
			},
			menu: [{
				id: Menus.SessionChatTab,
				group: 'navigation',
				order: 10,
			}, ...SessionHeaderMenus.map(id => ({
				id,
				when: ContextKeyExpr.and(SessionHeaderShowsChatContext, SessionActiveChatIsClosableContext),
				group: 'secondary/0_pane',
				order: 10,
			}))],
		});
	}
	override async run(accessor: ServicesAccessor, sessionArg: ISession | undefined, chat?: IChat, ...rest: unknown[]): Promise<void> {
		const sessionsService = accessor.get(ISessionsService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const target = resolvePaneCommandTarget(accessor, [sessionArg, chat, ...rest]);
		if (!target) {
			return;
		}
		const session = target.pane?.session.get();
		const sessionView = target.view;
		chat ??= sessionView?.getActiveChat() ?? target.pane?.chat.get() ?? target.host.chat.get();
		if (!chat) {
			return;
		}
		// A chat another surface shows, such as a chat editor, closes there, also its session's main chat.
		const shownBy = accessor.get(IChatHostOpenerService).getOpenerOf(chat.resource);
		if (shownBy) {
			await shownBy.close(chat.resource);
			return;
		}
		if (!session) {
			return;
		}
		if (extUri.isEqual(chat.resource, session.mainChat.get().resource)) {
			await sessionView?.closeChatGroup(chat.resource);
			return;
		}
		// An untitled (in-composer) draft has nothing to reopen, so delete it
		// outright; a committed chat is hidden (reopenable).
		if (chat.status.get() === SessionStatus.Untitled) {
			if (await sessionsManagementService.deleteChat(session, chat.resource, { skipConfirmation: true })) {
				await sessionView?.closeChatGroup(chat.resource);
			}
		} else {
			await sessionView?.closeChatGroup(chat.resource);
			await sessionsService.closeChat(session, chat);
		}
	}
});

MenuRegistry.appendMenuItem(Menus.SessionBarToolbar, {
	command: {
		id: CLOSE_CHAT_COMMAND_ID,
		title: localize('closeChatGroup', "Close"),
		tooltip: localize('closeChatGroupTooltip', "Close Chat Group"),
		icon: Codicon.closeSmall,
	},
	when: ContextKeyExpr.and(SessionHeaderShowsChatContext, SessionActiveChatIsClosableContext),
	group: 'navigation',
	order: 30,
});

/**
 * Closes `chats` of `session` as one gesture, so they are not offered to Reopen
 * Closed Chat or Session: that would reopen only the last chat of the batch.
 * An untitled draft has nothing to reopen, so it is deleted. The main chat, when
 * listed, is hidden like the others: deleting it would delete the session.
 */
async function closeChatsTogether(sessionsService: ISessionsService, sessionsManagementService: ISessionsManagementService, extUri: IExtUri, session: ISession, chats: readonly IChat[]): Promise<void> {
	const mainResource = session.mainChat.get().resource;
	for (const chat of chats) {
		if (chat.status.get() === SessionStatus.Untitled && !extUri.isEqual(chat.resource, mainResource)) {
			await sessionsManagementService.deleteChat(session, chat.resource, { skipConfirmation: true });
		} else {
			await sessionsService.closeChat(session, chat, { skipHistory: true, allowMainChat: true });
		}
	}
}

registerAction2(class CloseAllChatsAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.chatCompositeBar.closeAllChats',
			title: localize2('closeAllChats', "Close All Chats"),
			f1: true,
			category: SessionsCategories.Sessions,
			// Enabled (palette + keybinding) only while the active session has more
			// than one open chat, so the chord targets the focused session and
			// stays inert for single-chat sessions.
			precondition: SessionHasMultipleOpenChatsContext,
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				when: ContextKeyExpr.and(
					IsSessionsWindowContext,
					sessionGridWindowWhen,
					// While a modal editor has focus, let VS Code's own
					// closeEditorsInGroup (same chord) act on the editor group.
					EditorAreaFocusContext.toNegated(),
					SessionHasMultipleOpenChatsContext
				),
				// Mirror VS Code's "Close All Editors in Group" chord (Ctrl/Cmd+K W):
				// a session is the Agents-window analogue of an editor group. Note
				// "Close All Sessions" already owns Ctrl/Cmd+K Ctrl/Cmd+W.
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.KeyW),
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const sessionsService = accessor.get(ISessionsService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const target = resolveGridCommandPane(accessor);
		if (!target) {
			return;
		}
		const { pane, session } = target;

		const mainResource = session.mainChat.get().resource;
		await closeChatsTogether(sessionsService, sessionsManagementService, extUri, session, pane.tabs.openChats.get().filter(chat => !extUri.isEqual(chat.resource, mainResource)));
	}
});

// Close Others acts on the tabs of the strip it is run from, as it does in an
// editor group, and keeps only the chat of the tab: the main chat closes too,
// and comes back from the sidebar or the chats menu. When the chat its host
// shows is one it closes, it selects the kept chat first: closing would
// otherwise fall back to the parent of a side chat or to a chat of another
// group. Any other selection stays.
registerAction2(class CloseOtherChatsAction extends Action2 {
	constructor() {
		super({
			id: CLOSE_OTHER_CHATS_COMMAND_ID,
			title: localize2('closeOtherChats', "Close Other Chats"),
			// Hidden from the palette because it needs the chat tab it keeps and
			// the tabs of its strip.
			f1: false,
			category: SessionsCategories.Sessions,
		});
	}

	override async run(accessor: ServicesAccessor, session?: ISession, keptChat?: IChat, hostContext?: unknown, stripChats?: readonly IChat[]): Promise<void> {
		if (!session || !keptChat || !stripChats) {
			return;
		}
		const sessionsService = accessor.get(ISessionsService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const extUri = accessor.get(IUriIdentityService).extUri;
		const chats = stripChats.filter(chat => !extUri.isEqual(chat.resource, keptChat.resource));
		const host = resolveCommandOriginHost(accessor, [session, keptChat, hostContext]);
		const shownChat = host?.chat.get();
		if (host && shownChat && chats.some(chat => extUri.isEqual(chat.resource, shownChat.resource))) {
			// Awaited because closing a chat cancels a selection still in flight.
			await sessionsService.openChat(session, keptChat.resource, { from: host });
		}
		await closeChatsTogether(sessionsService, sessionsManagementService, extUri, session, chats);
	}
});

registerAction2(class DeleteChatAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.chatCompositeBar.deleteChat',
			title: localize2('deleteActiveChat', "Delete Chat"),
			icon: Codicon.trash,
			f1: true,
			category: SessionsCategories.Sessions,
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				// Delete / Cmd+Backspace (Mac) — mirrors the file-delete keybinding
				// in the Explorer. Scoped so it never fires while typing in an input
				// (chat composer, rename field, etc.) or on the session's main chat.
				when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, SessionsFocusContext, EditorAreaFocusContext.toNegated(), InputFocusedContext.toNegated(), SessionActiveChatIsDeletableContext),
				primary: KeyCode.Delete,
				mac: {
					primary: KeyMod.CtrlCmd | KeyCode.Backspace,
					secondary: [KeyCode.Delete],
				},
			},
			menu: SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/4_manage',
				order: 20,
				when: ContextKeyExpr.and(SessionHeaderTargetsChatContext, SessionActiveChatIsDeletableContext, SessionActiveChatIsUntitledContext),
			})),
		});
	}

	override async run(accessor: ServicesAccessor, session?: ISession, chat?: IChat): Promise<void> {
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const target = !session || !chat ? resolveGridCommandPane(accessor) : undefined;
		session ??= target?.session;
		if (!session) {
			return;
		}
		// Without a chat, the chat the grid's active pane shows of the session.
		chat ??= target?.session === session ? target.pane.chat.get() : undefined;
		// The main chat and worker (subagent) chats report `canDelete: false`.
		if (!chat || !getChatCapabilities(chat, session, undefined).canDelete) {
			return;
		}
		await sessionsManagementService.deleteChat(
			session,
			chat.resource,
			chat.status.get() === SessionStatus.Untitled ? { skipConfirmation: true } : undefined,
		);
	}
});

registerAction2(class ReopenLastClosedChatAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.chatCompositeBar.reopenLastClosedChat',
			title: localize2('chatCompositeBar.reopenLastClosedChat', "Reopen Last Closed Chat"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: SessionSupportsMultipleChatsContext,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const sessionsService = accessor.get(ISessionsService);
		const sessionsPartService = accessor.get(ISessionsPartService);
		const target = resolveGridCommandPane(accessor);
		if (!target) {
			return;
		}
		const lastClosed = target.pane.tabs.lastClosedChat;
		if (!lastClosed) {
			return;
		}
		await sessionsService.openChat(target.session, lastClosed.resource, { from: target.host });
		sessionsPartService.focusPane(target.pane);
	}
});

registerAction2(class ReopenLastClosedItemAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.reopenLastClosedItem',
			title: localize2('reopenLastClosedItem', "Reopen Closed Chat or Session"),
			category: SessionsCategories.Sessions,
			keybinding: {
				weight: CHAT_TAB_KEYBINDING_WEIGHT,
				// Like Ctrl/Cmd+Shift+T in a browser. Outside the editor scope the
				// chord always belongs to the sessions area (it is a no-op when
				// nothing was closed); inside it, VS Code's own Reopen Closed
				// Editor takes over.
				when: ContextKeyExpr.and(IsSessionsWindowContext, SessionsEditorScopeContext.negate()),
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyT,
			},
			menu: {
				id: MenuId.CommandPalette,
				when: ContextKeyExpr.and(IsSessionsWindowContext, SessionsHasClosedItemContext),
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ISessionsService).reopenLastClosedItem();
	}
});

// A no-input quick pick (pure switcher) over the active session's open chats,
// each shown with a chat icon. Driven by Ctrl+Tab / Ctrl+Shift+Tab in
// editor-switcher (MRU) style: opens with quick navigate active, so holding the
// modifier and pressing Tab cycles and releasing accepts the focused chat. These
// are gated to sessions with more than one open chat at a higher weight than the
// session-history secondary on the same chord, so they fall back to session
// navigation otherwise. The same picker is also reachable from the palette ("Go
// to Chat in Session"), which additionally lists closed chats and skips drafts.

export const SHOW_CHATS_PICKER_COMMAND_ID = 'sessions.showChatsPicker';
const QUICK_SWITCH_NEXT_CHAT_ID = 'sessions.quickSwitchNextChat';
const QUICK_SWITCH_PREVIOUS_CHAT_ID = 'sessions.quickSwitchPreviousChat';
const CHATS_PICKER_QUICK_NAVIGATE_NEXT_ID = 'sessions.chatsPicker.quickNavigateNext';
const CHATS_PICKER_QUICK_NAVIGATE_PREVIOUS_ID = 'sessions.chatsPicker.quickNavigatePrevious';

// The open chords are gated to not fire while another quick pick is already
// showing (inQuickPickContext negated), so e.g. the editor's own Ctrl+Tab picker
// keeps the chord for its own navigation instead of this opening on top of it.
// The Ctrl+Tab MRU switcher cycles open chats only, so it is gated on more than
// one open tab. (The palette command, which also lists closed chats, is gated on
// more than one committed chat instead.)
const ChatsPickerScopeContext = ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, EditorAreaFocusContext.toNegated(), SessionHasMultipleOpenChatsContext, inQuickPickContext.negate());

function openChatsPicker(accessor: ServicesAccessor, mru?: { readonly backward: boolean }): void {
	const sessionsService = accessor.get(ISessionsService);
	const quickInputService = accessor.get(IQuickInputService);
	const sessionsPartService = accessor.get(ISessionsPartService);
	const contextKeyService = accessor.get(IContextKeyService);
	const keybindingService = accessor.get(IKeybindingService);

	const target = resolveGridCommandPane(accessor);
	if (!target) {
		return;
	}
	const { pane, session, host } = target;
	const extUri = accessor.get(IUriIdentityService).extUri;

	interface IChatPickItem extends IQuickPickItem {
		readonly chat: IChat;
	}

	const toItem = (chat: IChat): IChatPickItem => {
		const updatedAt = chat.updatedAt.get();
		return {
			label: chat.title.get()?.trim() || localize('untitledChat', "Untitled Chat"),
			...(updatedAt ? { description: fromNow(updatedAt, true, true) } : {}),
			iconClass: ThemeIcon.asClassName(Codicon.commentDiscussion),
			chat,
		};
	};

	// MRU mode cycles every open tab (including in-composer drafts) so the set of
	// switchable chats matches the SessionHasMultipleOpenChatsContext gate. The
	// searchable palette flow instead skips untitled drafts (no meaningful title,
	// mirroring the Side Chats dropdown) and adds the closed chats below.
	const openItems = (mru
		? pane.tabs.visibleChatTabs.get()
		: pane.tabs.visibleChatTabs.get().filter(chat => chat.status.get() !== SessionStatus.Untitled)
	).map(toItem);
	// Closed chats are hidden from the tab strip but still reopenable. They are
	// only offered in the searchable palette flow — not the Ctrl+Tab MRU switcher,
	// which mirrors the editor switcher and cycles open items only.
	const closedItems = mru ? [] : pane.tabs.closedChats.get()
		.filter(chat => chat.status.get() !== SessionStatus.Untitled && chat.origin?.kind !== ChatOriginKind.Tool)
		.map(toItem);

	// Navigation order: open chats first, then closed chats.
	const pickItems = [...openItems, ...closedItems];
	if (pickItems.length === 0) {
		return;
	}

	const displayItems: (IChatPickItem | IQuickPickSeparator)[] = closedItems.length === 0
		? openItems
		: [
			{ type: 'separator', label: localize('openChatsGroup', "Open") },
			...openItems,
			{ type: 'separator', label: localize('closedChatsGroup', "Closed") },
			...closedItems,
		];

	const activeChat = pane.chat.get();
	const activeIndex = Math.max(0, activeChat ? pickItems.findIndex(item => extUri.isEqual(item.chat.resource, activeChat.resource)) : -1);
	// MRU style starts on the adjacent chat so a single tap+release switches to
	// it; palette invocation (non-MRU) focuses the active chat.
	const startIndex = mru ? (activeIndex + (mru.backward ? -1 : 1) + pickItems.length) % pickItems.length : activeIndex;

	const disposables = new DisposableStore();
	const picker = disposables.add(quickInputService.createQuickPick<IChatPickItem>({ useSeparators: true }));
	picker.items = displayItems;
	picker.activeItems = [pickItems[startIndex]];
	if (mru) {
		// Editor-switcher style: no filter input, and quick navigate stays active so
		// releasing the modifier accepts the focused chat. The modifier is taken
		// from the quick-navigate keybinding's chord.
		picker.hideInput = true;
		picker.quickNavigate = { keybindings: keybindingService.lookupKeybindings(CHATS_PICKER_QUICK_NAVIGATE_NEXT_ID) };
	} else {
		// Palette flow: a searchable list across the Open and Closed groups.
		picker.placeholder = localize('searchChats', "Search chats by name");
		picker.matchOnDescription = true;
	}

	// Expose a context key while the picker is open so the navigate keybindings
	// (bound to the same chords) advance the selection instead of re-opening.
	const pickerVisibleContext = SessionChatsPickerVisibleContext.bindTo(contextKeyService);
	pickerVisibleContext.set(true);
	disposables.add(toDisposable(() => pickerVisibleContext.reset()));

	disposables.add(picker.onDidAccept(() => {
		const [selected] = picker.selectedItems;
		if (selected) {
			sessionsService.openChat(session, selected.chat.resource, { from: host });
			sessionsPartService.focusPane(pane);
		}
		picker.hide();
	}));
	disposables.add(picker.onDidHide(() => disposables.dispose()));

	picker.show();
}

registerAction2(class ShowChatsPickerAction extends Action2 {
	constructor() {
		super({
			id: SHOW_CHATS_PICKER_COMMAND_ID,
			title: localize2('showChatsPicker', "Go to Chat in Session"),
			f1: true,
			category: SessionsCategories.Sessions,
			precondition: SessionHasMultipleCommittedChatsContext,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, EditorAreaFocusContext.toNegated(), inQuickPickContext.negate()),
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyO,
			},
		});
	}
	override run(accessor: ServicesAccessor): void {
		openChatsPicker(accessor);
	}
});

// Ctrl+Tab / Ctrl+Shift+Tab open the picker in editor-switcher (MRU) mode. Hidden
// from the palette (f1: false) since they only make sense held; the chord wins
// over the session-history secondary via the higher weight while multi-chat.
registerAction2(class QuickSwitchNextChatAction extends Action2 {
	constructor() {
		super({
			id: QUICK_SWITCH_NEXT_CHAT_ID,
			title: localize2('quickSwitchNextChat', "Quick Switch to Next Chat"),
			f1: false,
			category: SessionsCategories.Sessions,
			precondition: SessionHasMultipleOpenChatsContext,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib + 1,
				when: ChatsPickerScopeContext,
				primary: KeyMod.CtrlCmd | KeyCode.Tab,
				mac: { primary: KeyMod.WinCtrl | KeyCode.Tab },
			},
		});
	}
	override run(accessor: ServicesAccessor): void {
		openChatsPicker(accessor, { backward: false });
	}
});

registerAction2(class QuickSwitchPreviousChatAction extends Action2 {
	constructor() {
		super({
			id: QUICK_SWITCH_PREVIOUS_CHAT_ID,
			title: localize2('quickSwitchPreviousChat', "Quick Switch to Previous Chat"),
			f1: false,
			category: SessionsCategories.Sessions,
			precondition: SessionHasMultipleOpenChatsContext,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib + 1,
				when: ChatsPickerScopeContext,
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Tab,
				mac: { primary: KeyMod.WinCtrl | KeyMod.Shift | KeyCode.Tab },
			},
		});
	}
	override run(accessor: ServicesAccessor): void {
		openChatsPicker(accessor, { backward: true });
	}
});

// While the picker is open, Ctrl+Tab / Ctrl+Shift+Tab cycle forward / backward.
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: CHATS_PICKER_QUICK_NAVIGATE_NEXT_ID,
	weight: KeybindingWeight.SessionsContrib + 50,
	handler: getQuickNavigateHandler(CHATS_PICKER_QUICK_NAVIGATE_NEXT_ID, true),
	when: SessionChatsPickerVisibleContext,
	primary: KeyMod.CtrlCmd | KeyCode.Tab,
	mac: { primary: KeyMod.WinCtrl | KeyCode.Tab },
});
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: CHATS_PICKER_QUICK_NAVIGATE_PREVIOUS_ID,
	weight: KeybindingWeight.SessionsContrib + 50,
	handler: getQuickNavigateHandler(CHATS_PICKER_QUICK_NAVIGATE_PREVIOUS_ID, false),
	when: SessionChatsPickerVisibleContext,
	primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Tab,
	mac: { primary: KeyMod.WinCtrl | KeyMod.Shift | KeyCode.Tab },
});

/**
 * Base class for the compact pill button rendered in the sessions UI (e.g. the "New" session/chat
 * buttons and the empty file editor actions). Subclasses provide the command id,
 * label, optional icon and hover/aria text.
 */
export abstract class CompactButtonActionViewItem extends BaseActionViewItem {

	constructor(
		action: IAction,
		@IKeybindingService protected readonly keybindingService: IKeybindingService,
		@IHoverService private readonly hoverService: IHoverService,
		@IContextKeyService protected readonly contextKeyService: IContextKeyService,
	) {
		super(undefined, action);
	}

	/** Command id used to look up the trailing keybinding hint. */
	protected abstract get commandId(): string;

	/** Visible pill label (e.g. "New", "New Chat"). */
	protected abstract get label(): string;

	/** Optional leading icon for the pill. */
	protected get icon(): ThemeIcon | undefined {
		return undefined;
	}

	/** Hover text; receives the resolved keybinding label, if any. */
	protected abstract getHoverContent(keybindingLabel: string | undefined): string;

	/** Accessible name; receives the resolved keybinding aria label, if any. */
	protected abstract getAriaLabel(keybindingAriaLabel: string | undefined): string;

	/** Optional onboarding spotlight target id for the pill. */
	protected get onboardingTargetId(): string | undefined {
		return undefined;
	}

	/** Whether to render the trailing keybinding hint chip in the label. */
	protected get showKeybindingHint(): boolean {
		return true;
	}

	/** Hook invoked right before the action runs (e.g. for telemetry). */
	protected onRun(): void { }

	protected runAction(_event: MouseEvent | undefined): void {
		void this.actionRunner.run(this.action, this._context);
	}

	protected configureButton(_button: Button): void { }

	override render(container: HTMLElement): void {
		super.render(container);

		if (!this.element) {
			return;
		}

		const button = this._register(new Button(this.element, {
			...defaultButtonStyles,
			buttonSecondaryBackground: asCssVariable(agentsNewSessionButtonBackground),
			buttonSecondaryForeground: asCssVariable(agentsNewSessionButtonForeground),
			buttonSecondaryHoverBackground: asCssVariable(agentsNewSessionButtonHoverBackground),
			buttonSecondaryBorder: asCssVariable(agentsNewSessionButtonBorder),
			secondary: true,
			supportIcons: true,
		}));
		button.element.classList.add('agent-sessions-compact-new-button');
		this.configureButton(button);
		const onboardingTargetId = this.onboardingTargetId;
		if (onboardingTargetId) {
			this._register(markOnboardingTarget(button.element, onboardingTargetId, {
				onDidActivate: Event.map(Event.filter(button.onDidClick, () => this.action.enabled), () => undefined),
			}));
		}
		this._register(button.onDidClick(e => {
			// Stop propagation so the parent <li> click handler doesn't run the action twice.
			EventHelper.stop(e, true);
			if (!this.action.enabled) {
				return;
			}
			this.onRun();
			this.runAction(isMouseEvent(e) ? e : undefined);
		}));

		const buttonLabel = $('span.new-session-button-label', undefined, this.label);
		const icon = this.icon;
		if (icon) {
			const iconElement = $('span.new-session-button-icon');
			iconElement.classList.add(...ThemeIcon.asClassNameArray(icon));
			iconElement.setAttribute('aria-hidden', 'true');
			buttonLabel.prepend(iconElement);
		}
		const keybindingHint = $('span.new-session-keybinding-hint');
		const keybindingHintLabel = this.showKeybindingHint
			? this._register(new KeybindingLabel(keybindingHint, OS, {
				disableTitle: true,
				keybindingLabelBackground: 'transparent',
				keybindingLabelForeground: 'inherit',
				keybindingLabelBorder: 'transparent',
				keybindingLabelBottomBorder: undefined,
				keybindingLabelShadow: undefined,
			}))
			: undefined;
		reset(button.element, buttonLabel);

		const getKeybinding = () => {
			const primaryKeybinding = this.keybindingService.lookupKeybinding(this.commandId, this.contextKeyService, true);
			const resolvedKeybindings = this.keybindingService.lookupKeybindings(this.commandId);
			return primaryKeybinding ?? resolvedKeybindings[0];
		};

		this._register(this.hoverService.setupDelayedHover(button.element, () => ({
			content: this.getHoverContent(getKeybinding()?.getLabel() ?? undefined),
			appearance: { compact: true, showPointer: true },
			position: { hoverPosition: HoverPosition.BELOW },
		})));

		let lastRenderedKeybindingLabel: string | undefined | null = null;
		let lastRenderedKeybindingAriaLabel: string | undefined | null = null;
		const updateButton = () => {
			const keybinding = getKeybinding();
			const keybindingLabel = keybinding?.getLabel() ?? undefined;
			const keybindingAriaLabel = keybinding?.getAriaLabel() ?? undefined;
			if (lastRenderedKeybindingLabel === keybindingLabel && lastRenderedKeybindingAriaLabel === keybindingAriaLabel) {
				return;
			}

			lastRenderedKeybindingLabel = keybindingLabel;
			lastRenderedKeybindingAriaLabel = keybindingAriaLabel;

			keybindingHintLabel?.set(keybinding);
			if (keybindingHintLabel && keybinding) {
				if (keybindingHint.parentElement !== button.element) {
					append(button.element, keybindingHint);
				}
			} else {
				keybindingHint.remove();
			}

			button.element.setAttribute('aria-label', this.getAriaLabel(keybindingAriaLabel));
		};
		this._register(Event.runAndSubscribe(this.keybindingService.onDidUpdateKeybindings, updateButton));
	}
}

/**
 * Renders the new-session action as the compact "New" pill of the titlebar.
 */
export class NewSessionActionViewItem extends CompactButtonActionViewItem {

	/** Styles a New button of the Agents window, also the New split button of the sessions header, as the experiment picked. */
	static applyStyle(element: HTMLElement, style: NewSessionButtonStyle): void {
		element.classList.toggle('lightweight', style === 'lightweight' || style === 'lightweightWithKeybindingBackground');
		element.classList.toggle('lightweight-keybinding-background', style === 'lightweightWithKeybindingBackground');
	}

	constructor(
		action: IAction,
		private readonly telemetrySource: SessionsInteractionSource,
		private readonly newSessionButtonStyle: IObservable<NewSessionButtonStyle>,
		@IKeybindingService keybindingService: IKeybindingService,
		@IHoverService hoverService: IHoverService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super(action, keybindingService, hoverService, contextKeyService);
	}

	/** New Session, or New Session in a chat window, which starts the session in the window the button is in. */
	protected override get commandId(): string {
		return this.action.id;
	}

	protected override get label(): string {
		return localize('newCompact', "New");
	}

	protected override get onboardingTargetId(): string | undefined {
		return this.action.id === NEW_SESSION_ACTION_ID ? 'sessions.newSession.button' : undefined;
	}

	protected override configureButton(button: Button): void {
		this._register(autorun(reader => NewSessionActionViewItem.applyStyle(button.element, this.newSessionButtonStyle.read(reader))));
	}

	protected override getHoverContent(keybindingLabel: string | undefined): string {
		return keybindingLabel
			? localize('newSessionButtonTitle', "New Session ({0})", keybindingLabel)
			: localize('newSessionButtonTitleWithoutKeybinding', "New Session");
	}

	protected override getAriaLabel(keybindingAriaLabel: string | undefined): string {
		return keybindingAriaLabel
			? localize('newSessionButtonAriaLabel', "New Session ({0})", keybindingAriaLabel)
			: localize('newSessionButtonAriaLabelWithoutKeybinding', "New Session");
	}

	protected override onRun(): void {
		logSessionsInteraction(this.telemetryService, 'newSession', this.telemetrySource);
	}

	protected override runAction(event: MouseEvent | undefined): void {
		if (this.action.id === NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID) {
			this.runInWindow();
		} else if (event?.altKey) {
			this.commandService.executeCommand(NEW_SESSION_ACTION_ID, { toSide: true }).catch(onUnexpectedError);
		} else {
			super.runAction(event);
		}
	}

	/** Also as the button is activated otherwise, such as by Ctrl+click on macOS or a tap, in the same window. */
	override onClick(event: EventLike, preserveFocus?: boolean): void {
		if (this.action.id !== NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID) {
			super.onClick(event, preserveFocus);
			return;
		}
		EventHelper.stop(event, true);
		if (this.action.enabled) {
			this.onRun();
			this.runInWindow();
		}
	}

	/** Also as the toolbar runs it, such as by Enter or Space while the toolbar has focused the item, in the same window. */
	override getActionToRun(event: EventLike & { readonly altKey?: boolean; readonly shiftKey?: boolean }): IAction {
		if (this.action.id !== NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID) {
			return super.getActionToRun(event);
		}
		return toAction({
			id: this.action.id,
			label: this.action.label,
			enabled: this.action.enabled,
			run: () => {
				this.onRun();
				this.runInWindow();
			},
		});
	}

	/**
	 * Starts the session in the window of the button, which may not have focus yet: the title bar's menu actions run
	 * their commands without the arguments they are run with, so the command runs with the window directly.
	 */
	private runInWindow(): void {
		const context: IWindowCommandContext = { windowId: getWindow(this.element).vscodeWindowId };
		this.commandService.executeCommand(NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID, context).catch(onUnexpectedError);
	}
}

/**
 * Renders the New menu of the sessions sidebar header as the shared "New" split button: "New" starts a new session, as
 * {@link NewSessionActionViewItem} does, also to the side with Alt, and its dropdown opens the other ways to start one.
 */
export class NewSessionSplitButtonActionViewItem extends NewSplitButtonActionViewItem {

	private readonly onDidRunNewSession = this._register(new Emitter<void>());

	constructor(
		menu: SubmenuItemAction,
		private readonly newSessionAction: MenuItemAction,
		options: IActionViewItemOptions | undefined,
		private readonly newSessionButtonStyle: IObservable<NewSessionButtonStyle>,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService notificationService: INotificationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super(menu, newSessionAction, options, { showMenuKeybindings: true }, contextMenuService, keybindingService, notificationService);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const element = this.element;
		if (!element) {
			return;
		}
		this._register(autorun(reader => NewSessionActionViewItem.applyStyle(element, this.newSessionButtonStyle.read(reader))));
		if (this.label) {
			this._register(markOnboardingTarget(this.label, 'sessions.newSession.button', { onDidActivate: this.onDidRunNewSession.event }));
		}
	}

	/** New Session, which is logged, and opens to the side with Alt, by mouse and keyboard alike. */
	override getActionToRun(event?: EventLike & { readonly altKey?: boolean; readonly shiftKey?: boolean }): IAction {
		const toSide = !!event?.altKey;
		return toAction({
			id: this.newSessionAction.id,
			label: this.newSessionAction.label,
			enabled: this.newSessionAction.enabled,
			run: async (...args: unknown[]) => {
				logSessionsInteraction(this.telemetryService, 'newSession', 'sidebar');
				this.onDidRunNewSession.fire();
				if (toSide) {
					await this.commandService.executeCommand(NEW_SESSION_ACTION_ID, { toSide: true });
				} else {
					await this.newSessionAction.run(...args);
				}
			},
		});
	}
}

// The New menu of the sessions sidebar header, which shows as the New split button where the sidebar shows no New Session row
// above the Sessions header: on phones and while AI features are disabled or hidden.
MenuRegistry.appendMenuItem(Menus.SidebarSessionsHeader, {
	submenu: Menus.SidebarSessionsNew,
	title: localize2('sessions.newMenu', "New"),
	icon: Codicon.add,
	group: 'navigation',
	order: 0,
	when: ContextKeyExpr.or(IsPhoneLayoutContext, ChatContextKeys.enabled.negate(), ChatEntitlementContextKeys.Setup.hidden),
});

/**
 * Registers {@link NewSessionSplitButtonActionViewItem} in the sessions sidebar header and {@link NewSessionActionViewItem} in the titlebar.
 * The titlebar entry is gated behind an A/B experiment via {@link SessionsTitleBarNewSessionEnabledContext}.
 */
export class NewSessionActionViewItemContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.newSessionActionViewItem';

	/** ExP treatment that shows the new-session button in the titlebar. */
	private static readonly NEW_SESSION_TITLEBAR_TREATMENT = 'agentSessionsTitleBarNewSession';

	private readonly titleBarEnabledContext: IContextKey<boolean>;
	private readonly newSessionButtonStyle = observableValue<NewSessionButtonStyle>(this, 'default');
	private newSessionButtonStyleRequest = 0;

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IProductService private readonly productService: IProductService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this.titleBarEnabledContext = SessionsTitleBarNewSessionEnabledContext.bindTo(contextKeyService);
		const configuredStyle = observableConfigValue<NewSessionButtonStyle>(NEW_SESSION_BUTTON_STYLE_SETTING, 'default', this.configurationService);
		const assignmentsChanged = observableSignalFromEvent(this, this.assignmentService.onDidRefetchAssignments);
		this._register(autorun(reader => {
			configuredStyle.read(reader);
			assignmentsChanged.read(reader);
			void this.updateNewSessionButtonStyle().catch(onUnexpectedError);
		}));

		const onDidRegister = this._register(new Emitter<void>());
		// The title bar of a chat window shows the window's own New Session, in place of the main window's.
		for (const commandId of [NEW_SESSION_ACTION_ID, NEW_SESSION_IN_CHAT_WINDOW_COMMAND_ID]) {
			this._register(actionViewItemService.register(AgentsWindowMenus.TitleBarLeftLayout, commandId, (action, _options, instantiationService) => {
				return action instanceof MenuItemAction ? instantiationService.createInstance(NewSessionActionViewItem, action, 'titleBar', this.newSessionButtonStyle) : undefined;
			}, onDidRegister.event));
		}
		// The sessions header shows its New menu as the New split button, or as the New Session icon in the Inbox layout.
		this._register(actionViewItemService.register(Menus.SidebarSessionsHeader, Menus.SidebarSessionsNew, (action, options, instantiationService) => {
			const newSession = action instanceof SubmenuItemAction ? action.actions.find(candidate => candidate.id === NEW_SESSION_ACTION_ID) : undefined;
			if (!(action instanceof SubmenuItemAction) || !(newSession instanceof MenuItemAction)) {
				return undefined;
			}
			if (SessionsViewGroupingContext.getValue(contextKeyService) === SessionsGrouping.Inbox) {
				return instantiationService.createInstance(MenuEntryActionViewItem, newSession, options);
			}
			return instantiationService.createInstance(NewSessionSplitButtonActionViewItem, action, newSession, options, this.newSessionButtonStyle);
		}, onDidRegister.event));
		onDidRegister.fire();

		// Resolve the titlebar experiment now and on refetch.
		this._register(this.assignmentService.onDidRefetchAssignments(() => this.updateTitleBarTreatment()));
		this.updateTitleBarTreatment();
	}

	private async updateNewSessionButtonStyle(): Promise<void> {
		const request = ++this.newSessionButtonStyleRequest;
		const inspection = this.configurationService.inspect<NewSessionButtonStyle>(NEW_SESSION_BUTTON_STYLE_SETTING);
		let value: string | undefined;
		if (isConfigured(inspection)) {
			value = inspection.value;
		} else {
			try {
				value = await this.assignmentService.getTreatment<string>(NEW_SESSION_BUTTON_STYLE_TREATMENT);
			} catch (error) {
				this.logService.warn('[NewSessionActionViewItemContribution] Failed to resolve the New Session button style treatment; using default.', error);
			}
		}
		if (request !== this.newSessionButtonStyleRequest) {
			return;
		}
		this.newSessionButtonStyle.set(this.normalizeNewSessionButtonStyle(value), undefined);
	}

	private normalizeNewSessionButtonStyle(value: string | undefined): NewSessionButtonStyle {
		if (value === undefined || value === 'default' || value === 'lightweight' || value === 'lightweightWithKeybindingBackground') {
			return value ?? 'default';
		}
		this.logService.warn(`[NewSessionActionViewItemContribution] Unsupported New Session button style treatment '${value}'; using 'default'.`);
		return 'default';
	}

	private async updateTitleBarTreatment(): Promise<void> {
		// Always show in dev builds (running from sources) to ease development, regardless of the experiment.
		if (!this.environmentService.isBuilt) {
			this.titleBarEnabledContext.set(true);
			return;
		}
		const enabled = await this.assignmentService.getTreatment<boolean>(NewSessionActionViewItemContribution.NEW_SESSION_TITLEBAR_TREATMENT);
		this.titleBarEnabledContext.set(enabled ?? this.productService.quality === 'insider');
	}
}

/**
 * Resolves the experiment that selects the primary action shown on session rows.
 */
export class SessionListActionsExperimentContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.sessionListActionsExperiment';
	private static readonly PROMOTE_NEW_CHAT_ACTION_TREATMENT = 'sessions.promoteNewChatAction';

	private readonly promoteNewChatActionContext: IContextKey<boolean>;
	private readonly treatmentCancellation = this._register(new MutableDisposable());

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this.promoteNewChatActionContext = SessionsListPromoteNewChatActionContext.bindTo(contextKeyService);
		this._register(this.assignmentService.onDidRefetchAssignments(() => this.updateTreatment()));
		this.updateTreatment();
	}

	private updateTreatment(): void {
		const cancellation = new CancellationTokenSource();
		this.treatmentCancellation.value = toDisposable(() => {
			cancellation.cancel();
			cancellation.dispose();
		});
		void this.resolveTreatment(cancellation.token);
	}

	private async resolveTreatment(token: CancellationToken): Promise<void> {
		let enabled = SESSIONS_LIST_PROMOTE_NEW_CHAT_ACTION_DEFAULT;
		try {
			enabled = await raceCancellationError(this.assignmentService.getTreatment<boolean>(SessionListActionsExperimentContribution.PROMOTE_NEW_CHAT_ACTION_TREATMENT), token) ?? SESSIONS_LIST_PROMOTE_NEW_CHAT_ACTION_DEFAULT;
		} catch (error) {
			if (isCancellationError(error)) {
				return;
			}
			this.logService.warn('[SessionListActionsExperimentContribution] Failed to resolve the promoted New Chat action treatment; using the default session row action.', error);
		}
		this.promoteNewChatActionContext.set(enabled);
	}
}

/**
 * Populates the Side Chats submenu for each visible session. Actions are
 * scoped per session via {@link SessionIdContext} and re-registered whenever
 * visible sessions or their chats change.
 */
export class SessionConversationActionsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.conversationActions';

	constructor(
		@ISessionsService private readonly _sessionsService: ISessionsService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
	) {
		super();
		this._register(autorun(reader => {
			const owners = new Set<string>();
			for (const pane of this._sessionsService.panes.read(reader)) {
				const session = pane.session.read(reader);
				if (session && !owners.has(session.sessionId)) {
					owners.add(session.sessionId);
					reader.store.add(this._registerSessionConversationActions(session, reader));
				}
			}
		}));
	}

	private _registerSessionConversationActions(session: ISession, reader: IReader): IDisposable {
		const store = new DisposableStore();
		const that = this;
		const extUri = this._uriIdentityService.extUri;

		// Scope every entry to this session's toolbar: the menu is rendered once
		// per session view against its own scoped context key service, where
		// `sessionId` resolves to that view's session.
		const scopedToSession = ContextKeyExpr.equals(SessionIdContext.key, session.sessionId);
		const conversationsVisible = ContextKeyExpr.and(
			scopedToSession,
			SessionIsCreatedContext,
			SessionIsArchivedContext.negate(),
			SessionActiveChatHasSideChatsContext,
		);

		const allChats = session.chats.read(reader);

		const registerOpen = (chat: IChat, parentChat: IChat, order: number) => {
			const chatResource = chat.resource;
			const title = chat.title.read(reader) || localize('untitledChat', "Untitled Chat");
			// Action IDs are global, so scope them to the session and a hash of the
			// chat resource (which is stable per chat) rather than embedding the raw
			// URI, which is long and can contain `:`, `/`, `#`.
			store.add(registerAction2(class extends Action2 {
				constructor() {
					super({
						id: getSessionConversationActionId(session.sessionId, chatResource),
						title,
						menu: {
							id: Menus.SessionConversations,
							group: SESSION_CONVERSATION_SIDE_CHATS_GROUP,
							order,
							when: ContextKeyExpr.and(conversationsVisible, ContextKeyExpr.equals(SessionActiveChatResourceContext.key, parentChat.resource.toString())),
						},
					});
				}
				override async run(accessor: ServicesAccessor, forwardedSession?: ISession, ...rest: unknown[]): Promise<void> {
					const target = forwardedSession ?? session;
					const targetChat = target.chats.get().find(c => extUri.isEqual(c.resource, chatResource));
					if (!targetChat) {
						return;
					}
					// Alt-invoke opens the chat to the side (in a new group beside the
					// active one) instead of in place; the dropdown's select handler
					// does not forward the mouse event, so read the live modifier state.
					// Side chats that show in the side pane open there either way.
					if (ModifierKeyEmitter.getInstance().keyStatus.altKey && !accessor.get(ISideChatPlacementService).inSidePane.get()) {
						const view = resolvePaneCommandTarget(accessor, [forwardedSession, ...rest])?.view;
						if (view) {
							await view.openChatToSide(targetChat.resource);
							return;
						}
					}
					await that._sessionsService.openChat(target, targetChat.resource, { from: resolveCommandOriginHost(accessor, [forwardedSession, ...rest]) });
				}
			}));
		};

		allChats.forEach((chat, index) => {
			// Skip untitled (in-composer) draft chats: they are transient "New
			// Chat" drafts that cannot be meaningfully selected, and listing
			// them here (titled "New Chat") just duplicates the New Chat action.
			if (chat.status.read(reader) === SessionStatus.Untitled) {
				return;
			}
			const parentChat = allChats.find(candidate => isSideChatOf(chat, candidate.resource));
			if (parentChat) {
				registerOpen(chat, parentChat, index);
			}
		});

		return store;
	}
}

for (const menu of SessionHeaderMenus) {
	MenuRegistry.appendMenuItem(menu, {
		submenu: MenuId.ChatViewMode,
		title: localize2('chat.viewMode', "View Mode"),
		group: 'secondary/4_manage',
		order: 10,
		when: ChatContextKeys.enabled,
	});

	MenuRegistry.appendMenuItem(menu, {
		submenu: Menus.SessionConversations,
		title: localize2('chatCompositeBar.sideChats', "Side Chats"),
		icon: Codicon.commentDiscussion,
		group: 'secondary/0_pane',
		order: 40,
		when: ContextKeyExpr.and(
			SessionIsCreatedContext,
			SessionIsArchivedContext.negate(),
			SessionActiveChatHasSideChatsContext,
		),
	});

	MenuRegistry.appendMenuItem(menu, {
		submenu: Menus.SessionChatTabs,
		title: localize2('chatCompositeBar.showChatTabs', "Show Chat Tabs"),
		group: 'secondary/0_pane',
		order: 50,
		when: ContextKeyExpr.and(SessionIsCreatedContext, SessionSupportsMultipleChatsContext),
	});
}

registerAction2(class ShowMultipleChatTabsAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.action.showMultipleChatTabs',
			title: localize2('showMultipleChatTabs', "Multiple"),
			toggled: ContextKeyExpr.equals(`config.${SESSIONS_CHAT_TABS_SETTING}`, SessionsChatTabsMode.Multiple),
			menu: {
				id: Menus.SessionChatTabs,
				group: '1_presentation',
				order: 10,
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConfigurationService).updateValue(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Multiple);
	}
});

registerAction2(class ShowSingleChatAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.action.showSingleChat',
			title: localize2('showSingleChat', "Single"),
			toggled: ContextKeyExpr.equals(`config.${SESSIONS_CHAT_TABS_SETTING}`, SessionsChatTabsMode.Single),
			menu: {
				id: Menus.SessionChatTabs,
				group: '1_presentation',
				order: 20,
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConfigurationService).updateValue(SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode.Single);
	}
});

registerAction2(class TogglePinSessionAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_PIN_SESSION_COMMAND_ID,
			title: localize2('chatCompositeBar.pin', "Pin"),
			icon: Codicon.pin,
			toggled: {
				condition: SessionIsStickyContext,
				icon: Codicon.pinned,
				title: localize('chatCompositeBar.unpin', "Unpin"),
			},
			menu: [{
				id: Menus.SessionBarToolbar,
				group: 'navigation',
				order: 10,
				when: ContextKeyExpr.and(SessionIsCreatedContext, SessionIsStickyContext, SessionIsArchivedContext.negate(), SessionHeaderShowsChatContext.negate(), SessionInChatEditorContext.negate()),
			}, ...SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/2_organize',
				order: 10,
				when: ContextKeyExpr.and(SessionIsCreatedContext, SessionIsArchivedContext.negate(), SessionHeaderShowsChatContext.negate(), SessionInChatEditorContext.negate()),
			}))],
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		// Only a pane of the grid pins: a chat editor's host has no pane of the grid, which it would pin.
		const session = resolvePaneCommandTarget(accessor, args)?.pane?.session.get();
		if (!session) {
			return;
		}
		accessor.get(ISessionsService).toggleSessionStickiness(session);
	}
});

registerAction2(class TogglePinChatAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_PIN_CHAT_COMMAND_ID,
			title: localize2('chatCompositeBar.pinChat', "Pin"),
			icon: Codicon.pin,
			toggled: {
				condition: SessionHeaderActiveChatIsPinnedContext,
				icon: Codicon.pinned,
				title: localize('chatCompositeBar.unpinChat', "Unpin"),
			},
			menu: [{
				id: Menus.SessionBarToolbar,
				group: 'navigation',
				order: 10,
				when: ContextKeyExpr.and(SessionIsCreatedContext, SessionHeaderShowsChatContext, SessionHeaderActiveChatIsPinnedContext, SessionIsArchivedContext.negate(), SessionInChatEditorContext.negate()),
			}, ...SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/2_organize',
				order: 10,
				when: ContextKeyExpr.and(SessionIsCreatedContext, SessionHeaderShowsChatContext, SessionIsArchivedContext.negate(), SessionInChatEditorContext.negate()),
			}))],
		});
	}

	override run(accessor: ServicesAccessor, ...args: unknown[]): void {
		resolvePaneCommandTarget(accessor, args)?.view?.toggleActiveChatPin();
	}
});

registerAction2(class RenameSessionHeaderAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.sessionHeader.rename',
			title: localize2('renameSessionHeader', "Rename..."),
			icon: Codicon.edit,
			keybinding: {
				primary: KeyCode.F2,
				weight: KeybindingWeight.SessionsContrib + 1,
				when: ContextKeyExpr.and(
					IsSessionsWindowContext,
					sessionGridWindowWhen,
					SessionsFocusContext,
					SessionSupportsRenameContext,
					SessionFocusedChatIsRenameTargetContext.negate(),
				),
			},
			menu: SessionHeaderMenus.map(id => ({
				id,
				group: 'secondary/4_manage',
				order: 10,
				when: ContextKeyExpr.and(SessionIsCreatedContext, SessionSupportsRenameContext, SessionHeaderShowsChatContext.negate(), SessionIsArchivedContext.negate()),
			})),
		});
	}

	override async run(accessor: ServicesAccessor, sessionArg: ISession | undefined, ...rest: unknown[]): Promise<void> {
		const target = resolvePaneCommandTarget(accessor, [sessionArg, ...rest]);
		// The session a host outside the grid shows, such as a chat editor's, which has no title to edit in the grid.
		const session = target?.pane?.session.get() ?? (target && !target.view ? sessionArg : undefined);
		if (!session) {
			return;
		}
		// Renaming in the header title is the lightest-weight affordance, but it
		// is only available while the header shows the title (e.g. not while the
		// single-group chat tabs row replaces it); prompt for the new title when
		// it cannot be used.
		if (target?.view?.startTitleEditing()) {
			return;
		}
		await accessor.get(ICommandService).executeCommand(RENAME_SESSION_COMMAND_ID, session);
	}
});

registerAction2(class CloseSessionAction extends Action2 {
	constructor() {
		super({
			id: CLOSE_SESSION_COMMAND_ID,
			title: localize2('chatCompositeBar.close', "Close"),
			tooltip: localize2('chatCompositeBar.closeTooltip', "Close Session"),
			icon: Codicon.closeSmall,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				when: ContextKeyExpr.and(
					IsNewChatSessionContext.negate(),
					IsSessionsWindowContext,
					sessionGridWindowWhen,
					SessionsFocusContext,
					EditorAreaFocusContext.negate(),
				),
				primary: KeyMod.CtrlCmd | KeyCode.KeyW,
				win: { primary: KeyMod.CtrlCmd | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyCode.KeyW] },
			},
			menu: [{
				id: Menus.SessionBarToolbar,
				when: ContextKeyExpr.and(
					MultipleSessionsVisibleContext,
					SessionToolbarShowsSessionContext,
				),
				group: 'navigation',
				order: 30,
			}, ...SessionHeaderMenus.map(id => ({
				id,
				when: ContextKeyExpr.and(
					// Not a new session a chat editor shows, such as a chat window's, which its tab closes: it has no pane to close
					ContextKeyExpr.or(SessionIsCreatedContext, ContextKeyExpr.and(MultipleSessionsVisibleContext, SessionInChatEditorContext.negate())),
					SessionHeaderShowsChatContext.negate(),
				),
				group: 'secondary/0_pane',
				order: 10,
			}))],
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const sessionsService = accessor.get(ISessionsService);
		// The pane its menu names; without one, the grid's active pane, which may be its empty slot; none while a chat window
		// is the focused host.
		const target = resolvePaneCommandTarget(accessor, args);
		if (!target) {
			return;
		}

		// A host of another surface, such as a chat editor's, closes there; focus stays where it is. A pane of the grid
		// closes in the grid, even when another surface shows its chat, such as the chat a slot falls back to.
		if (!target.view) {
			const shownChat = target.host.chatResource.get();
			if (target.opener && shownChat) {
				await target.opener.close(shownChat);
			}
			return;
		}

		const session = target.pane?.session.get();
		const sessionView = target.view;
		const activeChat = sessionView.getActiveChat();
		if (session
			&& activeChat
			&& accessor.get(IUriIdentityService).extUri.isEqual(activeChat.resource, session.mainChat.get().resource)
			&& await sessionView.closeChatGroup(activeChat.resource)) {
			return;
		}

		if (target.pane) {
			sessionsService.closePane(target.pane);
		} else {
			sessionsService.closeSession(undefined);
		}
		sessionsService.focusActiveSession();
	}
});

const sessionLayoutWhen = ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, ChatContextKeys.enabled, IsPhoneLayoutContext.negate());
const sessionGridWhen = ContextKeyExpr.and(sessionLayoutWhen, MultipleSessionsVisibleContext);
// Moving or unmaximizing a pane ends the edit of a plain text field in it, such as an inline rename; the chat input, an editor, keeps its own.
const notInPlainTextFieldWhen = ContextKeyExpr.or(InputFocusedContext.negate(), EditorContextKeys.textInputFocus);

for (const menu of SessionHeaderMenus) {
	MenuRegistry.appendMenuItem(menu, {
		submenu: Menus.SessionGridLayout,
		title: localize('sessionGridLayout', "Session Layout"),
		group: 'secondary/0_pane',
		order: 30,
		when: ContextKeyExpr.and(sessionLayoutWhen, ContextKeyExpr.or(MultipleSessionsVisibleContext, SessionHasSplitChatsContext)),
	});
}

registerAction2(class ArrangeSessionsAction extends Action2 {
	constructor() {
		super({
			id: ARRANGE_SESSIONS_COMMAND_ID,
			title: localize2('arrangeSessions', "Arrange Sessions in a Balanced Grid"),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: sessionGridWhen,
			menu: { id: Menus.SessionGridLayout, group: '0_arrange', order: 0, when: MultipleSessionsVisibleContext },
		});
	}
	run(accessor: ServicesAccessor): void {
		if (isChatWindowFocused(accessor)) {
			return;
		}
		accessor.get(ISessionsService).arrangeSessions();
	}
});

registerAction2(class EvenSessionSizesAction extends Action2 {
	constructor() {
		super({
			id: EVEN_SESSION_SIZES_COMMAND_ID,
			title: localize2('evenSessionSizes', "Reset Session Sizes"),
			metadata: { description: localize2('evenSessionSizesDescription', "Give the session panes, and the chats split within each session, equal sizes without changing their arrangement.") },
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: sessionLayoutWhen,
			menu: { id: Menus.SessionGridLayout, group: '0_arrange', order: 1 },
			keybinding: {
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.Equal),
				weight: KeybindingWeight.SessionsContrib,
				// Anywhere in the Agents window, as the precondition allows, not only in a focused session pane, but an editor part,
				// whose Reset Editor Group Sizes has the same key.
				when: ContextKeyExpr.and(EditorAreaFocusContext.negate(), notInPlainTextFieldWhen),
			},
		});
	}
	run(accessor: ServicesAccessor): void {
		if (isChatWindowFocused(accessor)) {
			return;
		}
		accessor.get(ISessionsService).evenSessionSizes();
	}
});

const sessionGridActions = [
	{ direction: Direction.Left, key: KeyCode.LeftArrow, focus: SESSION_GRID_FOCUS_COMMANDS.left, focusTitle: localize2('focusSessionLeft', "Focus Session to the Left"), move: SESSION_GRID_MOVE_COMMANDS.left, moveTitle: localize2('moveSessionLeft', "Move Session Left"), dock: SESSION_GRID_DOCK_COMMANDS.left, dockTitle: localize2('dockSessionLeft', "Dock Session to the Left"), resize: 'sessions.narrowSession', resizeTitle: localize2('narrowSession', "Decrease Session Width") },
	{ direction: Direction.Right, key: KeyCode.RightArrow, focus: SESSION_GRID_FOCUS_COMMANDS.right, focusTitle: localize2('focusSessionRight', "Focus Session to the Right"), move: SESSION_GRID_MOVE_COMMANDS.right, moveTitle: localize2('moveSessionRight', "Move Session Right"), dock: SESSION_GRID_DOCK_COMMANDS.right, dockTitle: localize2('dockSessionRight', "Dock Session to the Right"), resize: 'sessions.widenSession', resizeTitle: localize2('widenSession', "Increase Session Width") },
	{ direction: Direction.Up, key: KeyCode.UpArrow, focus: SESSION_GRID_FOCUS_COMMANDS.up, focusTitle: localize2('focusSessionAbove', "Focus Session Above"), move: SESSION_GRID_MOVE_COMMANDS.up, moveTitle: localize2('moveSessionUp', "Move Session Above"), dock: SESSION_GRID_DOCK_COMMANDS.up, dockTitle: localize2('dockSessionAbove', "Dock Session Above"), resize: 'sessions.shortenSession', resizeTitle: localize2('shortenSession', "Decrease Session Height") },
	{ direction: Direction.Down, key: KeyCode.DownArrow, focus: SESSION_GRID_FOCUS_COMMANDS.down, focusTitle: localize2('focusSessionBelow', "Focus Session Below"), move: SESSION_GRID_MOVE_COMMANDS.down, moveTitle: localize2('moveSessionDown', "Move Session Below"), dock: SESSION_GRID_DOCK_COMMANDS.down, dockTitle: localize2('dockSessionBelow', "Dock Session Below"), resize: 'sessions.heightenSession', resizeTitle: localize2('heightenSession', "Increase Session Height") },
] as const;

const sessionGridNavigationWhen = ContextKeyExpr.and(sessionGridWhen, SessionsFocusContext)!;
for (const item of sessionGridActions) {
	registerViewNavigationCommand(item.direction, item.focus, sessionGridNavigationWhen);
}

for (const item of sessionGridActions) {
	for (const operation of ['focus', 'move', 'dock', 'resize'] as const) {
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: item[operation],
					title: item[`${operation}Title`],
					category: SessionsCategories.Sessions,
					f1: true,
					precondition: sessionGridWhen,
					menu: {
						id: Menus.SessionGridLayout,
						group: operation === 'focus' ? '1_focus' : operation === 'resize' ? '3_size' : '2_move',
						order: operation === 'dock' ? 4 + item.direction : item.direction,
						when: MultipleSessionsVisibleContext,
					},
					keybinding: operation === 'focus' ? {
						primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | item.key),
						weight: KeybindingWeight.SessionsContrib,
						when: SessionsFocusContext,
						repeat: ChordRepeatContext,
					} : operation !== 'resize' ? {
						// Move: the chords of Move Editor Group, which take precedence while a session pane has focus. Dock adds Shift.
						primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, (operation === 'dock' ? KeyMod.Shift : 0) | item.key),
						weight: KeybindingWeight.SessionsContrib,
						when: ContextKeyExpr.and(SessionsFocusContext, notInPlainTextFieldWhen),
						repeat: ChordRepeatContext,
					} : undefined,
				});
			}
			run(accessor: ServicesAccessor, ...args: unknown[]): void {
				if (isChatWindowFocused(accessor)) {
					return;
				}
				const target = resolvePaneCommandTarget(accessor, args);
				if (target?.view && target.pane) {
					const service = accessor.get(ISessionsService);
					if (operation === 'dock') {
						service.movePaneInDirection(target.pane, item.direction, true);
					} else {
						service[`${operation}PaneInDirection`](target.pane, item.direction);
					}
				}
			}
		});
	}
}

registerAction2(class ToggleMaximizeSessionViewAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_MAXIMIZE_SESSION_COMMAND_ID,
			title: localize2('chatCompositeBar.maximize', "Maximize"),
			category: SessionsCategories.Sessions,
			precondition: sessionGridWhen,
			f1: true,
			keybinding: {
				// The key of Toggle Maximize Editor Group, which keeps it while an editor part has focus.
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyM),
				weight: KeybindingWeight.SessionsContrib,
				when: ContextKeyExpr.and(SessionsFocusContext, notInPlainTextFieldWhen),
			},
			icon: Codicon.screenFull,
			toggled: {
				condition: SessionIsMaximizedContext,
				icon: Codicon.screenNormal,
				title: localize('chatCompositeBar.unmaximize', "Restore Size"),
			},
			menu: SessionHeaderMenus.map(id => ({
				id,
				when: sessionGridWhen,
				group: 'secondary/0_pane',
				order: 20,
			})),
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		if (isChatWindowFocused(accessor)) {
			return;
		}
		const target = resolvePaneCommandTarget(accessor, args);
		if (!target?.view) {
			return;
		}
		if (!target.pane) {
			return;
		}
		accessor.get(ISessionsService).activatePane(target.pane);
		accessor.get(ISessionsPartService).toggleMaximizePane(target.pane);
	}
});

// While a session pane has focus, the layout keys of editor groups never arrange the editor part's groups: the grid's own
// command takes the key, and where none applies, such as with one session visible or in a plain text field, nothing does.
// Ranked below the grid's commands and above the editor's, whose keys these are.
const editorGroupLayoutKeys: readonly IKeybindings[] = [
	...sessionGridActions.flatMap(item => [
		{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | item.key) }, // Focus Left/Right/Above/Below Editor Group
		{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, item.key) }, // Move Editor Group Left/Right/Up/Down
	]),
	{ primary: KeyMod.CtrlCmd | KeyCode.Backslash }, // Split Editor
	{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.Backslash) }, // Split Editor Orthogonal, Left, Right, Up, Down
	{ primary: KeyMod.Shift | KeyMod.Alt | KeyCode.Digit0, mac: { primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Digit0 } }, // Toggle Vertical/Horizontal Editor Layout
	{ primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.LeftArrow, mac: { primary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.LeftArrow } }, // Move Editor into Previous Group
	{ primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.RightArrow, mac: { primary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.RightArrow } }, // Move Editor into Next Group
	{ primary: KeyMod.Shift | KeyMod.Alt | KeyCode.Digit1, mac: { primary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.Digit1 } }, // Move Editor into First Group
	{ primary: KeyMod.Shift | KeyMod.Alt | KeyCode.Digit9, mac: { primary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.Digit9 } }, // Move Editor into Last Group
];
for (const keybinding of editorGroupLayoutKeys) {
	KeybindingsRegistry.registerKeybindingRule({
		...keybinding,
		id: '',
		weight: KeybindingWeight.SessionsContrib - 1,
		when: ContextKeyExpr.and(IsSessionsWindowContext, sessionGridWindowWhen, SessionsFocusContext),
	});
}

// -- Close Editor Area (Watermark Toolbar) --

registerAction2(class CloseEditorAreaAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.closeEditorArea',
			title: localize2('closeEditorArea', "Close Editor Area"),
			icon: Codicon.close,
			category: SessionsCategories.Sessions,
			menu: {
				id: MenuId.EditorGroupWatermarkToolbar,
				group: 'navigation',
				order: 10,
				// A window with layout modes, such as a chat window, closes its own editor parts.
				when: ContextKeyExpr.and(IsSessionsWindowContext, LayoutModeContext.toNegated()),
			},
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const layoutService = accessor.get(IWorkbenchLayoutService);
		layoutService.setPartHidden(true, Parts.EDITOR_PART);
	}
});
