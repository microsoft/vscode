/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../browser/parts/activitybar/media/menuActivityBar.css';
import './media/workspaceRail.css';
import { $, addDisposableListener, append, EventHelper, EventType, getActiveElement, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { ActionBar, ActionsOrientation } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ActionViewItem, IActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { HoverPosition } from '../../../../../base/browser/ui/hover/hoverWidget.js';
import { Action, IAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableFromEvent, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { WorkbenchHoverDelegate } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { getIconRegistry } from '../../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { IActiveSessionWorkspaceService, isSessionWorkspaceDraft } from '../../common/activeSessionWorkspace.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IRecentSessionWorkspace } from '../../common/sessionWorkspaces.js';
import { BlockedSessions } from '../blockedSessions.js';
import { Menus } from '../menus.js';
import { countSessionsNeedingInput, getSessionHeaderStatus, SessionHeaderStatus } from '../views/sessionsListHelpers.js';
import { getSessionWorkspaceCssColor } from '../workspaceEditor/sessionWorkspaceAppearance.js';
import { EDIT_SESSION_WORKSPACE_COMMAND_ID } from '../workspaceEditor/sessionWorkspaceEditorCommands.js';
import { ADD_SESSION_WORKSPACE_COMMAND_ID, SWITCH_SESSION_WORKSPACE_COMMAND_ID, SWITCH_TO_HOME_WORKSPACE } from './workspaceRailCommands.js';

/**
 * The room the rail takes at the left edge of the window: an entry of the Modern UI activity bar and the lane beside it
 * (see `menuActivityBar.css`), which includes the rail's border.
 */
export const WORKSPACE_RAIL_WIDTH = 44;

/** The key of the Home tab among the tabs' keys, which are otherwise the comparison keys of their workspaces' files. */
const HOME_KEY = '';

/**
 * The one or two letters that stand for a workspace of `name` where it has no icon of its own: of its first two words,
 * else its first two letters.
 */
export function getWorkspaceInitials(name: string): string {
	const words = name.split(/[\s\-_./]+/).filter(word => word.length > 0);
	const letters = words.length > 1 ? words.slice(0, 2).map(word => [...word][0]) : [...words[0] ?? ''].slice(0, 2);
	return letters.join('').toLocaleUpperCase();
}

/** What the sessions of a tab have for the user: the one indicator its tab shows, as a collapsed section of the Sessions list does. */
export interface IWorkspaceRailTabAttention {
	/** The most pressing of what the sessions have; `undefined` for nothing. */
	readonly status: SessionHeaderStatus | undefined;
	/** How many of the sessions need the user's input, which the indicator counts. */
	readonly needsInput: number;
}

/**
 * What the sessions of a tab have for the user. It follows the sessions, not the window: it stays until the user answers
 * or reads them, also while the window is switched to the tab.
 */
export function getWorkspaceRailTabAttention(sessions: readonly ISession[], reader: IReader | undefined, sessionsWithFailingCI: ReadonlySet<string> | undefined): IWorkspaceRailTabAttention {
	return { status: getSessionHeaderStatus(sessions, reader, sessionsWithFailingCI), needsInput: countSessionsNeedingInput(sessions, reader) };
}

/** The name of a tab as a screen reader and its tooltip tell it: with what its sessions have for the user, then what it lists. */
export function getWorkspaceRailTabLabel(name: string, detail: string, attention: IWorkspaceRailTabAttention): string {
	const state = attention.status === SessionHeaderStatus.NeedsInput
		? attention.needsInput === 1
			? localize('workspaceRail.tabNeedsAttention', "1 session needs attention")
			: localize('workspaceRail.tabNeedAttention', "{0} sessions need attention", attention.needsInput)
		: attention.status === SessionHeaderStatus.FailingCI
			? localize('workspaceRail.tabFailingCI', "a session has failing CI checks")
			: attention.status === SessionHeaderStatus.Unread
				? localize('workspaceRail.tabUnread', "unread sessions")
				: undefined;
	return state
		? localize('workspaceRail.tabLabelWithState', "{0}, {1} - {2}", name, state, detail)
		: localize('workspaceRail.tabLabel', "{0} - {1}", name, detail);
}

/** What a tab shows besides its action. */
interface IWorkspaceRailTabData {
	/** The letters shown in place of an icon, for a workspace that has none of its own. */
	readonly initials: string | undefined;
	/** The CSS color of the tab's icon or letters; the bar's own without one. */
	readonly color: IObservable<string | undefined>;
	/** What the sessions of the tab have for the user. */
	readonly attention: IObservable<IWorkspaceRailTabAttention>;
	/** The tab's name, and what it lists, which its label tells with {@link attention}. */
	readonly name: string;
	readonly detail: string;
	/** Opens the context menu of the tab's workspace; Home has none. */
	readonly showContextMenu: ((anchor: HTMLElement | StandardMouseEvent) => void) | undefined;
	/** Opens the tab's workspace for editing, as a double click on its row in the Sessions list does; Home has nothing to edit. */
	readonly edit: (() => void) | undefined;
}

/** A tab of the rail: Home, or a workspace. */
class WorkspaceRailTab extends ActionViewItem {

	constructor(
		action: IAction,
		options: IActionViewItemOptions,
		private readonly data: IWorkspaceRailTabData,
	) {
		super(undefined, action, { ...options, icon: !data.initials, label: !!data.initials });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const label = this.label;
		if (!label) {
			return;
		}
		label.classList.toggle('workspace-rail-initials', !!this.data.initials);
		// The tab's accessible label and tooltip tell what the indicator shows
		const badge = append(container, $('.menu-activity-bar-badge', { 'aria-hidden': 'true' }));
		this._register(autorun(reader => {
			label.style.color = this.data.color.read(reader) ?? '';
		}));
		this._register(autorun(reader => {
			const { status, needsInput } = this.data.attention.read(reader);
			// Sessions that need input are counted; failing CI checks and unread sessions show as a dot
			const counts = status === SessionHeaderStatus.NeedsInput;
			badge.classList.toggle('visible', status !== undefined);
			badge.classList.toggle('count', counts);
			badge.classList.toggle('failing-ci', status === SessionHeaderStatus.FailingCI);
			badge.textContent = !counts ? '' : needsInput > 99 ? '99+' : `${needsInput}`;
			this.updateTooltip();
		}));
		const edit = this.data.edit;
		if (edit) {
			this._register(addDisposableListener(label, EventType.DBLCLICK, e => {
				EventHelper.stop(e, true);
				edit();
			}));
		}
		const showContextMenu = this.data.showContextMenu;
		if (showContextMenu) {
			this._register(addDisposableListener(label, EventType.CONTEXT_MENU, e => {
				EventHelper.stop(e, true);
				// A menu opened with the keyboard has no pointer position: it opens at the tab
				showContextMenu(e.button === 2 ? new StandardMouseEvent(getWindow(label), e) : label);
			}));
			// Not every platform turns the keys of the context menu into its event
			this._register(addDisposableListener(label, EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyMod.Shift | KeyCode.F10) || event.equals(KeyCode.ContextMenu)) {
					EventHelper.stop(e, true);
					showContextMenu(label);
				}
			}));
		}
	}

	hasFocus(): boolean {
		return !!this.label && getActiveElement() === this.label;
	}

	protected override updateLabel(): void {
		if (this.label && this.data.initials) {
			this.label.textContent = this.data.initials;
		}
	}

	protected override getTooltip(): string | undefined {
		return getWorkspaceRailTabLabel(this.data.name, this.data.detail, this.data.attention.get());
	}
}

/**
 * The workspace rail of the Agents window: a tab for Home and for each workspace the window knows, which switch the window
 * ({@link IActiveSessionWorkspaceService}), and right under the last of them an action that adds a workspace. A workspace
 * that is being added has a tab of its own, the last one, until its first folder creates it. Its look is the Modern UI
 * activity bar's.
 */
export class WorkspaceRail extends Disposable {

	/** What the tab of each action shows, which the tabs' action bar asks for as it renders the action. */
	private readonly tabData = new Map<IAction, IWorkspaceRailTabData>();
	private readonly tabsStore = this._register(new DisposableStore());
	/** The keys of the tabs, in their order: {@link HOME_KEY}, then the comparison keys of the workspaces' files. */
	private tabKeys: readonly string[] = [];

	constructor(
		container: HTMLElement,
		@IActiveSessionWorkspaceService activeSessionWorkspaceService: IActiveSessionWorkspaceService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IThemeService themeService: IThemeService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILabelService private readonly labelService: ILabelService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const extUri = uriIdentityService.extUri;
		const element = append(container, $('.workspace-rail.menu-activity-bar'));
		// One delegate for the tabs and the actions below them, so a hover moves between them without waiting again. To
		// the right, where it covers neither the rail nor the window's edge.
		const hoverDelegate = this._register(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', { instantHover: true }, { position: { hoverPosition: HoverPosition.RIGHT } }));

		const tabs = this._register(new ActionBar(element, {
			orientation: ActionsOrientation.VERTICAL,
			ariaLabel: localize('workspaceRail.tabs', "Workspaces"),
			ariaRole: 'tablist',
			hoverDelegate,
			// A workspace's tab shows the workspace's menu, and Home the rail's own
			allowContextMenu: true,
			actionViewItemProvider: (action, options) => {
				const data = this.tabData.get(action);
				return data ? new WorkspaceRailTab(action, options, data) : undefined;
			},
		}));
		const actions = this._register(new ActionBar(append(element, $('.workspace-rail-actions')), {
			orientation: ActionsOrientation.VERTICAL,
			ariaLabel: localize('workspaceRail.actions', "Workspace Actions"),
			hoverDelegate,
			allowContextMenu: true,
		}));
		actions.push(this._register(new Action(ADD_SESSION_WORKSPACE_COMMAND_ID, localize('workspaceRail.addWorkspace', "Add Workspace..."), ThemeIcon.asClassName(Codicon.add), true, () => this.commandService.executeCommand(ADD_SESSION_WORKSPACE_COMMAND_ID))), { icon: true, label: false });

		// The rail's own menu, anywhere a workspace's tab does not show its own: on Home, Add Workspace and around the tabs
		this._register(addDisposableListener(element, EventType.CONTEXT_MENU, e => {
			EventHelper.stop(e, true);
			// A menu opened with the keyboard has no pointer position: it opens at what has the focus
			const anchor = e.button === 2 || !isHTMLElement(e.target) ? new StandardMouseEvent(getWindow(element), e) : e.target;
			this.contextMenuService.showContextMenu({
				menuId: Menus.WorkspaceRailViewContext,
				contextKeyService: this.contextKeyService,
				getAnchor: () => anchor,
			});
		}));

		const theme = observableFromEvent(this, themeService.onDidColorThemeChange, () => themeService.getColorTheme());
		const activeKey = derived(this, reader => {
			const active = activeSessionWorkspaceService.activeWorkspace.read(reader);
			return active ? extUri.getComparisonKey(active.uri) : HOME_KEY;
		});
		const sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSessions);
		// The sessions of each tab, by the tab's key: a workspace's are those created in it, Home's all the others
		const sessionsByTab = derived(this, reader => {
			sessionsChanged.read(reader);
			const sessions = new Map<string, ISession[]>();
			for (const session of sessionsManagementService.getSessions()) {
				const workspaceFile = session.workspace.read(reader)?.workspaceConfig?.uri;
				// As the window knows the file now, such as after a rename
				const workspace = workspaceFile && activeSessionWorkspaceService.getWorkspace(workspaceFile, reader);
				const key = workspace ? extUri.getComparisonKey(workspace.uri) : HOME_KEY;
				const ofTab = sessions.get(key);
				if (ofTab) {
					ofTab.push(session);
				} else {
					sessions.set(key, [session]);
				}
			}
			return sessions;
		});
		const blockedSessions = this._register(instantiationService.createInstance(BlockedSessions));
		const sessionsWithFailingCI = derived(this, reader => new Set(blockedSessions.failingCISessions.read(reader).map(session => session.sessionId)));

		// The workspace that is being added, which is none of the workspaces yet: the window is switched to it meanwhile
		const draft = derived(this, reader => {
			const active = activeSessionWorkspaceService.activeWorkspace.read(reader);
			return isSessionWorkspaceDraft(active) ? active : undefined;
		});

		// The tabs are rendered again only as the workspaces themselves change, or one starts or stops being added. Which
		// one is checked, and the sessions that wait in each, update the tabs in place, so a focused tab keeps its focus.
		this._register(autorun(reader => {
			const workspaces = activeSessionWorkspaceService.workspaces.read(reader);
			const adding = draft.read(reader);
			const focusedIndex = tabs.viewItems.findIndex(item => item instanceof WorkspaceRailTab && item.hasFocus());
			const focusedKey = focusedIndex >= 0 ? this.tabKeys[focusedIndex] : undefined;

			this.tabsStore.clear();
			this.tabData.clear();
			tabs.clear();
			const entries: readonly (IRecentSessionWorkspace | undefined)[] = [undefined, ...workspaces, ...(adding ? [adding] : [])];
			this.tabKeys = entries.map(workspace => workspace ? extUri.getComparisonKey(workspace.uri) : HOME_KEY);
			entries.forEach((workspace, index) => {
				const key = this.tabKeys[index];
				const action = this.tabsStore.add(this.createTabAction(workspace));
				this.tabData.set(action, {
					// A workspace whose file is missing shows a warning in place of its icon or initials, and one that is being
					// added an icon that tells so
					initials: workspace && workspace !== adding && !workspace.missing && !this.hasOwnIcon(workspace) ? getWorkspaceInitials(workspace.name) : undefined,
					color: derived(this, tabReader => workspace && !workspace.missing ? getSessionWorkspaceCssColor(workspace.color, theme.read(tabReader)) : undefined),
					attention: derived(this, tabReader => getWorkspaceRailTabAttention(sessionsByTab.read(tabReader).get(key) ?? [], tabReader, sessionsWithFailingCI.read(tabReader))),
					name: action.label,
					detail: this.getTabDetail(workspace),
					// A workspace that is being added has nothing to edit or remove yet
					showContextMenu: workspace && workspace !== adding ? anchor => this.showContextMenu(workspace, anchor) : undefined,
					edit: workspace && workspace !== adding ? () => this.commandService.executeCommand(EDIT_SESSION_WORKSPACE_COMMAND_ID, workspace.uri) : undefined,
				});
				this.tabsStore.add(autorun(tabReader => {
					action.checked = activeKey.read(tabReader) === key;
				}));
				tabs.push(action);
			});

			if (focusedKey !== undefined) {
				// The focused tab's workspace, else the tab that took its place
				const index = this.tabKeys.indexOf(focusedKey);
				tabs.focus(index >= 0 ? index : Math.min(focusedIndex, this.tabKeys.length - 1));
			}
		}));
	}

	private createTabAction(workspace: IRecentSessionWorkspace | undefined): Action {
		if (!workspace) {
			return new Action('workspaceRail.home', localize('workspaceRail.home', "Home"), ThemeIcon.asClassName(Codicon.home), true, () => this.commandService.executeCommand(SWITCH_SESSION_WORKSPACE_COMMAND_ID, SWITCH_TO_HOME_WORKSPACE));
		}
		if (isSessionWorkspaceDraft(workspace)) {
			// The window is switched to it already: running it again, as Add Workspace... does, moves the keyboard to where its
			// folders are chosen
			return new Action('workspaceRail.newWorkspace', workspace.name, `${ThemeIcon.asClassName(Codicon.newFolder)} workspace-rail-draft`, true, () => this.commandService.executeCommand(ADD_SESSION_WORKSPACE_COMMAND_ID));
		}
		const icon = workspace.missing ? ThemeIcon.asClassName(Codicon.warning) : this.hasOwnIcon(workspace) ? ThemeIcon.asClassName(ThemeIcon.fromId(workspace.icon)) : undefined;
		return new Action('workspaceRail.workspace', workspace.name, icon, true, () => this.commandService.executeCommand(SWITCH_SESSION_WORKSPACE_COMMAND_ID, workspace.uri));
	}

	/** What a tab lists, after its name in its label: Home's sessions, or the folders of its workspace. */
	private getTabDetail(workspace: IRecentSessionWorkspace | undefined): string {
		if (!workspace) {
			return localize('workspaceRail.homeDetail', "Sessions Outside Workspaces");
		}
		if (isSessionWorkspaceDraft(workspace)) {
			return localize('workspaceRail.workspaceDraft', "Choose Its Folders Under the Chat Input");
		}
		return workspace.missing
			? localize('workspaceRail.workspaceMissing', "Workspace file is missing")
			: workspace.folders.map(folder => this.labelService.getUriLabel(folder, { relative: false })).join(', ');
	}

	/** Whether the workspace has a registered icon of its own, which its tab shows; otherwise its tab shows its initials. */
	private hasOwnIcon(workspace: IRecentSessionWorkspace): workspace is IRecentSessionWorkspace & { readonly icon: string } {
		return !!workspace.icon && !!getIconRegistry().getIcon(workspace.icon);
	}

	private showContextMenu(workspace: IRecentSessionWorkspace, anchor: HTMLElement | StandardMouseEvent): void {
		this.contextMenuService.showContextMenu({
			menuId: Menus.WorkspaceRailContext,
			menuActionOptions: { arg: workspace.uri, shouldForwardArgs: true },
			contextKeyService: this.contextKeyService,
			getAnchor: () => anchor,
		});
	}
}
