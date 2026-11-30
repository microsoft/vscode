/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { createInstantHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ActionListItemKind, IActionListItem, IActionListOptions } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ISession, ISessionEnvironment } from '../../../../services/sessions/common/session.js';
import { getCompactCodicon } from '../../../chat/browser/chatIcons.js';
import { getNoWorkspaceChoicePresentation } from '../chat/noWorkspaceChoice.js';
import { ENVIRONMENT_PICKER_LIST_OPTIONS } from '../chat/sessionEnvironmentPicker.js';
import { createSessionPickerToolbar } from '../chat/sessionPickerToolbar.js';
import { WORKSPACE_PICKER_LIST_OPTIONS } from '../chat/sessionWorkspacePicker.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { getInboxWorkspaceOptions, getSessionEnvironments, IInboxWorkspaceFilter, LOCAL_SESSIONS_ENVIRONMENT, SessionsListFilters } from './sessionsListFilters.js';
import { IAgentsModeWindowSession } from './sessionsWindowScopeController.js';

interface IInboxScopePickerItem {
	readonly checked: boolean;
	readonly run: () => void;
}

/** The session a window was opened for in Agents mode, which the bar offers first until the user removes it. */
export interface ISessionsInboxScopeWindowSession {
	readonly windowSession: IObservable<IAgentsModeWindowSession | undefined>;
	removeWindowSession(): void;
}

const SESSION_SCOPE_ICON = Codicon.commentDiscussion;

function getEnvironmentIcon(environment: string): ThemeIcon {
	return environment === LOCAL_SESSIONS_ENVIRONMENT ? Codicon.deviceDesktop : environment === 'cloud' ? Codicon.cloud : Codicon.remote;
}

/**
 * The workspace and environment pickers of the Sessions list, which show only the sessions of the picks: of Inbox Mode,
 * and, where the bar shows in every grouping, of the list, whose picked workspace also scopes the window.
 */
export class SessionsInboxScope extends Disposable {
	private static readonly PICKER_USER = 'sessionsInboxScope';

	readonly element: HTMLElement;
	private activeTrigger: HTMLElement | undefined;

	constructor(
		container: HTMLElement,
		filters: SessionsListFilters,
		sessions: IObservable<readonly ISession[]>,
		environments: IObservable<readonly ISessionEnvironment[]>,
		localEnvironmentIds: IObservable<ReadonlySet<string>>,
		/** Whether the bar scopes Inbox Mode, rather than the list in another grouping; only its labels differ. */
		inbox: IObservable<boolean>,
		/** The window's own folders, which the bar offers also before they have sessions. */
		windowWorkspaces: IObservable<readonly IInboxWorkspaceFilter[]>,
		/**
		 * Whether the picks are fixed, such as while a window with a folder is in Agents mode without the bar in its other
		 * groupings: the bar then shows them without letting the user change them.
		 */
		private readonly fixed: IObservable<boolean>,
		/** The session the window was opened for, if any; nothing else puts a session in the bar. */
		windowSession: ISessionsInboxScopeWindowSession | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionWidgetService private readonly actionWidgetService: IActionWidgetService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
	) {
		super();
		this.element = dom.append(container, dom.$('.sessions-inbox-scope'));
		this._register(toDisposable(() => this.hidePicker()));
		const hoverDelegate = this._register(createInstantHoverDelegate());
		const changed = observableSignalFromEvent(this, filters.onDidChange);
		this._register(autorun(reader => {
			changed.read(reader);
			const localIds = localEnvironmentIds.read(reader);
			if (filters.inboxScope.environment && localIds.has(filters.inboxScope.environment.id)) {
				filters.setInboxEnvironment({ id: LOCAL_SESSIONS_ENVIRONMENT, label: localize('environment.local', "This Computer") });
			}
		}));
		const options = derived(this, reader => {
			changed.read(reader);
			const catalog = sessions.read(reader);
			const localIds = localEnvironmentIds.read(reader);
			const scope = filters.inboxScope;
			const environmentOptions = new Map(getSessionEnvironments(environments.read(reader)).map(environment => [environment.id, environment]));
			const availableEnvironments = new Set(environmentOptions.keys());
			for (const session of catalog) {
				if (!localIds.has(session.environment) && !environmentOptions.has(session.environment)) {
					environmentOptions.set(session.environment, {
						id: session.environment,
						label: scope.environment?.id === session.environment ? scope.environment.label : session.environment,
					});
				}
			}
			if (scope.environment && !localIds.has(scope.environment.id) && !environmentOptions.has(scope.environment.id)) {
				environmentOptions.set(scope.environment.id, scope.environment);
			}
			return {
				scope,
				environments: [...environmentOptions.values()].map(environment => ({
					id: environment.id,
					label: environment.label,
					isConnected: environment.isConnected?.read(reader),
					unavailable: !availableEnvironments.has(environment.id),
				})),
				workspaces: filters.withWindowWorkspaces(getInboxWorkspaceOptions(catalog, uriIdentityService.extUri, scope.environment?.id, reader), windowWorkspaces.read(reader), scope.environment?.id),
				hasQuickChats: catalog.some(session => (!scope.environment || scope.environment.id === session.environment) && session.isQuickChat?.read(reader)),
			};
		});
		const sessionLabel = (reader: IReader | undefined) => {
			const picked = options.read(reader).scope.session;
			if (!picked) {
				return undefined;
			}
			const session = sessions.read(reader).find(candidate => filters.isInboxScopeSession({ resource: candidate.resource }));
			const chat = session && picked.chat ? filters.getInboxScopeChat(session, reader) : undefined;
			const stored = windowSession?.windowSession.read(reader);
			return chat?.title.read(reader)
				?? (picked.chat ? undefined : session?.title.read(reader))
				?? (stored?.label || undefined)
				?? localize('session', "Session");
		};
		const workspaceLabel = derived(this, reader => {
			const { scope, workspaces, environments } = options.read(reader);
			const pickedSession = sessionLabel(reader);
			if (pickedSession !== undefined) {
				return pickedSession;
			}
			if (scope.workspace === undefined) {
				return localize('allWorkspaces', "All Workspaces");
			}
			if (scope.workspace === 'none') {
				return localize('noWorkspace', "No Workspace");
			}
			const selected = scope.workspace;
			const environment = environments.find(environment => environment.id === selected.environment);
			const environmentAvailable = selected.environment === LOCAL_SESSIONS_ENVIRONMENT || localEnvironmentIds.read(reader).has(selected.environment)
				|| (!!environment && !environment.unavailable && environment.isConnected !== false);
			return filters.getInboxWorkspaceLabel(selected, workspaces, environmentAvailable)
				?? localize('unavailableWorkspace', "Unavailable: {0}", selected.label);
		});
		const environmentLabel = derived(this, reader => {
			const { scope, environments } = options.read(reader);
			if (!scope.environment) {
				return localize('allEnvironments', "All Environments");
			}
			const selected = environments.find(environment => environment.id === scope.environment?.id);
			return selected?.unavailable
				? localize('unavailableEnvironment', "Unavailable: {0}", selected.label)
				: selected?.isConnected === false
					? localize('disconnectedEnvironment', "Disconnected: {0}", selected.label)
					: selected?.label ?? scope.environment.label;
		});
		const workspacePickerLabel = (inInbox = inbox.get()) => inInbox ? localize('workspaceFilter', "Filter Inbox by Workspace") : localize('workspaceScope', "Scope Sessions to Workspace");
		const environmentPickerLabel = (inInbox = inbox.get()) => inInbox ? localize('environmentFilter', "Filter Inbox by Environment") : localize('sessionsEnvironmentFilter', "Filter Sessions by Environment");
		const announce = () => status(inbox.get()
			? localize('scopeChanged', "Inbox scope: {0}, {1}.", workspaceLabel.get(), environmentLabel.get())
			: localize('sessionsScopeChanged', "Sessions scope: {0}, {1}.", workspaceLabel.get(), environmentLabel.get()));
		const workspaceContainer = dom.append(this.element, dom.$('.scope-picker.workspace-picker'));
		const workspace = createSessionPickerToolbar(this._store, workspaceContainer, instantiationService, 'sessions.inboxWorkspace',
			workspacePickerLabel(), () => pickWorkspace(), hoverDelegate);
		const environmentContainer = dom.append(this.element, dom.$('.scope-picker.environment-picker'));
		const environment = createSessionPickerToolbar(this._store, environmentContainer, instantiationService, 'sessions.inboxEnvironment',
			environmentPickerLabel(), () => pickEnvironment(), hoverDelegate);
		const workspaceIcon = dom.append(workspace.trigger, dom.$('span', { 'aria-hidden': 'true' }));
		const workspaceLabelElement = dom.append(workspace.trigger, dom.$('span.scope-label'));
		const environmentIcon = dom.append(environment.trigger, dom.$('span', { 'aria-hidden': 'true' }));
		const environmentLabelElement = dom.append(environment.trigger, dom.$('span.scope-label'));
		for (const [picker, show] of [[workspace, () => pickWorkspace()], [environment, () => pickEnvironment()]] as const) {
			dom.append(picker.trigger, dom.$(`span.scope-chevron${ThemeIcon.asCSSSelector(getCompactCodicon(Codicon.chevronDown))}`, { 'aria-hidden': 'true' }));
			picker.trigger.setAttribute('aria-haspopup', 'listbox');
			picker.trigger.setAttribute('aria-expanded', 'false');
			this._register(dom.addDisposableListener(picker.trigger, dom.EventType.KEY_DOWN, event => {
				if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
					dom.EventHelper.stop(event, true);
					show();
				}
			}));
		}
		this._register(autorun(reader => {
			const workspaceText = workspaceLabel.read(reader);
			const environmentText = environmentLabel.read(reader);
			workspaceLabelElement.textContent = workspaceText;
			environmentLabelElement.textContent = environmentText;
			const inInbox = inbox.read(reader);
			workspace.action.label = workspacePickerLabel(inInbox);
			environment.action.label = environmentPickerLabel(inInbox);
			workspace.trigger.setAttribute('aria-label', inInbox ? localize('workspaceScopeLabel', "Filter Inbox by Workspace: {0}", workspaceText) : localize('sessionsWorkspaceScopeLabel', "Scope Sessions to Workspace: {0}", workspaceText));
			environment.trigger.setAttribute('aria-label', inInbox ? localize('environmentScopeLabel', "Filter Inbox by Environment: {0}", environmentText) : localize('sessionsEnvironmentScopeLabel', "Filter Sessions by Environment: {0}", environmentText));
			const scope = options.read(reader).scope;
			workspaceIcon.className = ThemeIcon.asClassName(scope.session ? SESSION_SCOPE_ICON : getCompactCodicon(scope.workspace === 'none' ? getNoWorkspaceChoicePresentation(undefined).icon : Codicon.folder));
			environmentIcon.className = ThemeIcon.asClassName(getCompactCodicon(scope.environment ? getEnvironmentIcon(scope.environment.id) : Codicon.globe));
			const workspaceTooltip = scope.session
				? localize('sessionScopeDescription', "Session: {0}", workspaceText)
				: scope.workspace && scope.workspace !== 'none'
					? localize('workspaceScopeDescription', "{0}: {1}", workspaceText, scope.workspace.description ?? scope.workspace.resource)
					: workspaceText;
			const isFixed = fixed.read(reader);
			for (const [picker, tooltip] of [[workspace, workspaceTooltip], [environment, environmentText]] as const) {
				picker.action.enabled = !isFixed;
				picker.action.tooltip = isFixed ? localize('fixedScope', "{0} (fixed while this window is in Agents mode)", tooltip) : tooltip;
				if (isFixed) {
					picker.trigger.removeAttribute('aria-haspopup');
					picker.trigger.removeAttribute('aria-expanded');
				} else {
					picker.trigger.setAttribute('aria-haspopup', 'listbox');
					picker.trigger.setAttribute('aria-expanded', String(this.activeTrigger === picker.trigger));
				}
			}
			if (isFixed) {
				this.hidePicker();
			}
		}));

		const pickWorkspace = () => {
			const { scope, workspaces, environments, hasQuickChats } = options.get();
			const items: IActionListItem<IInboxScopePickerItem>[] = [];
			const offered = windowSession?.windowSession.get();
			if (offered) {
				const label = scope.session && filters.isInboxScopeSession(offered) ? workspaceLabel.get() : offered.label || localize('session', "Session");
				items.push({
					kind: ActionListItemKind.Action,
					label,
					group: { title: '', icon: SESSION_SCOPE_ICON },
					item: { checked: filters.isInboxScopeSession(offered), run: () => filters.pickInboxSession({ resource: offered.resource.toString(), chat: offered.chat?.toString() }) },
					onRemove: () => {
						windowSession!.removeWindowSession();
						status(localize('sessionRemoved', "Removed {0} from this window's workspaces filter", label));
					},
				}, { kind: ActionListItemKind.Separator, label: '' });
			}
			items.push({
				kind: ActionListItemKind.Action,
				label: localize('allWorkspaces', "All Workspaces"),
				group: { title: '', icon: Codicon.folder },
				item: { checked: scope.workspace === undefined && scope.session === undefined, run: () => filters.setInboxWorkspace(undefined) },
			});
			if (hasQuickChats || scope.workspace === 'none') {
				items.push({
					kind: ActionListItemKind.Action,
					label: localize('noWorkspace', "No Workspace"),
					group: { title: '', icon: getNoWorkspaceChoicePresentation(undefined).icon },
					item: { checked: scope.workspace === 'none', run: () => filters.setInboxWorkspace('none') },
				});
			}
			for (const workspace of workspaces) {
				items.push({
					kind: ActionListItemKind.Action,
					label: workspace.label,
					description: localize('workspaceLocation', "{0} - {1}", workspace.description ?? workspace.resource, environments.find(environment => environment.id === workspace.environment)?.label ?? workspace.environment),
					group: { title: '', icon: Codicon.folder },
					item: {
						checked: !!scope.workspace && scope.workspace !== 'none' && filters.isSameInboxWorkspace(scope.workspace, workspace),
						run: () => filters.setInboxWorkspace(workspace),
					},
				});
			}
			this.showPicker(workspace.trigger, items, workspacePickerLabel(), {
				...WORKSPACE_PICKER_LIST_OPTIONS,
				showFilter: true,
				focusFilterOnOpen: true,
				filterPlaceholder: localize('searchWorkspaces', "Search"),
				// Removing the window's session must not also pick it
				stopToolbarPointerPropagation: true,
			}, announce);
		};
		const pickEnvironment = () => {
			const { scope, environments } = options.get();
			const selectEnvironment = (environment: { id: string; label: string } | undefined) => {
				if (filters.setInboxEnvironment(environment)) {
					status(inbox.get() ? localize('workspaceScopeReset', "Inbox environment: {0}. Workspace reset to All Workspaces.", environmentLabel.get()) : localize('sessionsWorkspaceScopeReset', "Sessions environment: {0}. Workspace reset to All Workspaces.", environmentLabel.get()));
				} else {
					announce();
				}
			};
			const items: IActionListItem<IInboxScopePickerItem>[] = [{
				kind: ActionListItemKind.Action,
				label: localize('allEnvironments', "All Environments"),
				group: { title: '', icon: Codicon.globe },
				item: { checked: scope.environment === undefined, run: () => selectEnvironment(undefined) },
			}, ...environments.map(environment => ({
				kind: ActionListItemKind.Action,
				label: environment.label,
				description: environment.unavailable ? localize('unavailable', "Unavailable")
					: environment.isConnected === false ? localize('disconnected', "Disconnected")
						: environment.isConnected === true ? localize('connected', "Connected") : undefined,
				group: { title: '', icon: getEnvironmentIcon(environment.id) },
				item: {
					checked: environment.id === scope.environment?.id,
					run: () => selectEnvironment({ id: environment.id, label: environment.label }),
				},
			}))];
			this.showPicker(environment.trigger, items, environmentPickerLabel(), ENVIRONMENT_PICKER_LIST_OPTIONS);
		};
	}

	private showPicker(trigger: HTMLElement, items: IActionListItem<IInboxScopePickerItem>[], label: string, options: IActionListOptions, onSelect?: () => void): void {
		if (this._store.isDisposed || this.element.hidden || this.fixed.get() || this.actionWidgetService.isVisible) {
			return;
		}
		this.activeTrigger = trigger;
		trigger.setAttribute('aria-expanded', 'true');
		this.actionWidgetService.show(SessionsInboxScope.PICKER_USER, false, items, {
			onSelect: item => {
				this.actionWidgetService.hide();
				if (!this._store.isDisposed && !this.element.hidden) {
					item.run();
					onSelect?.();
				}
			},
			onHide: () => {
				this.activeTrigger = undefined;
				trigger.setAttribute('aria-expanded', 'false');
				if (!this._store.isDisposed && !this.element.hidden && trigger.isConnected) {
					trigger.focus();
				}
			},
		}, trigger, undefined, [], { getWidgetAriaLabel: () => label }, options);
	}

	private hidePicker(): void {
		if (this.activeTrigger) {
			this.actionWidgetService.hide(true);
		}
	}

	/**
	 * Shows or hides the scope. Hiding returns whether the scope had the focus, in its controls or in its open picker, which
	 * the hidden scope cannot keep and the caller then moves to a control that stays. Focus the user already moved elsewhere
	 * while the picker was closing stays there.
	 */
	setVisible(visible: boolean): boolean {
		if (visible || this.element.hidden) {
			this.element.hidden = !visible;
			return false;
		}
		// Focus the user moved elsewhere while the picker closes is not the scope's
		const hadFocus = dom.isAncestorOfActiveElement(this.element) || (!!this.activeTrigger && this.actionWidgetService.hasFocus(SessionsInboxScope.PICKER_USER));
		// Hidden before the picker closes, so that closing it does not focus its trigger
		this.element.hidden = true;
		this.hidePicker();
		return hadFocus;
	}
}
