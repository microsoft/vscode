/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../base/common/codicons.js';
import { getActiveElement } from '../../base/browser/dom.js';
import { Disposable, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { ThemeIcon } from '../../base/common/themables.js';
import { localize } from '../../nls.js';
import { IAccessibilityService } from '../../platform/accessibility/common/accessibility.js';
import { IActionViewItemService } from '../../platform/actions/browser/actionViewItemService.js';
import { IMenuEntryActionViewItemOptions } from '../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction, MenuRegistry } from '../../platform/actions/common/actions.js';
import { ICommandService } from '../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../platform/keybinding/common/keybinding.js';
import { INotificationService, NotificationsFilter } from '../../platform/notification/common/notification.js';
import { registerIcon } from '../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../platform/theme/common/themeService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../workbench/common/contributions.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext, NotificationsCenterVisibleContext } from '../../workbench/common/contextkeys.js';
import { NotificationsCenter } from '../../workbench/browser/parts/notifications/notificationsCenter.js';
import { TOGGLE_NOTIFICATIONS_CENTER } from '../../workbench/browser/parts/notifications/notificationsCommands.js';
import { NotificationsStatus } from '../../workbench/browser/parts/notifications/notificationsStatus.js';
import { Menus, SessionActivityBarGroup } from '../../workbench/contrib/sessions/browser/menus.js';
import { SessionActivityBarActionViewItem } from '../../workbench/contrib/sessions/browser/parts/sessionActivityBar.js';
import { SessionActivityBarFloatingContext } from '../../workbench/contrib/sessions/common/contextkeys.js';
import { ISessionActivityBarActivityService } from '../../workbench/contrib/sessions/common/sessionActivityBarActivityService.js';
import { ProgressBadge } from '../../workbench/services/activity/common/activity.js';

const notificationsIcon = registerIcon('sessions-notifications', Codicon.bell, localize('notificationsIcon', "Icon for the notifications activity bar entry."));
const doNotDisturbIcon = registerIcon('sessions-notifications-do-not-disturb', Codicon.bellSlash, localize('doNotDisturbIcon', "Icon for the notifications activity bar entry when Do Not Disturb is enabled."));
const visibilityContextKeys = new Set([NotificationsCenterVisibleContext.key]);

const notificationEntries = new Set<{ readonly container: HTMLElement; readonly label: HTMLElement }>();

export function connectNotificationsActivityBar(instantiationService: IInstantiationService, center: NotificationsCenter, status: NotificationsStatus): NotificationsActivityBarStatus {
	center.setFocusRestorerProvider(getNotificationsActivityBarFocusRestorer);
	return instantiationService.createInstance(NotificationsActivityBarStatus, status);
}

export function getNotificationsActivityBarFocusRestorer(element: HTMLElement): (() => boolean) | undefined {
	const entry = [...notificationEntries].find(entry => entry.label === element);
	const toolbar = entry?.container.parentElement;
	if (!toolbar) {
		return undefined;
	}
	return () => {
		const current = [...notificationEntries].find(entry => entry.container.parentElement === toolbar && entry.label.isConnected && entry.label.getClientRects().length > 0);
		current?.label.focus();
		return !!current && getActiveElement() === current.label;
	};
}

export class NotificationsActivityBarContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.contrib.notificationsActivityBar';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
	) {
		super();

		this._register(actionViewItemService.register(Menus.SessionActivityBar, TOGGLE_NOTIFICATIONS_CENTER, (action, options, instantiationService) =>
			action instanceof MenuItemAction ? instantiationService.createInstance(NotificationsActivityBarActionViewItem, action, options) : undefined));

		this._register(MenuRegistry.appendMenuItem(Menus.SessionActivityBar, {
			command: {
				id: TOGGLE_NOTIFICATIONS_CENTER,
				title: localize('notificationsActivityBar', "Notifications"),
				icon: notificationsIcon,
			},
			group: SessionActivityBarGroup.Notifications,
			when: ContextKeyExpr.and(IsSessionsWindowContext, IsAuxiliaryWindowContext.toNegated(), SessionActivityBarFloatingContext.negate()),
		}));
	}
}

class NotificationsActivityBarActionViewItem extends SessionActivityBarActionViewItem {

	constructor(
		action: MenuItemAction,
		options: IMenuEntryActionViewItemOptions | undefined,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService notificationService: INotificationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IThemeService themeService: IThemeService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IAccessibilityService accessibilityService: IAccessibilityService,
		@ISessionActivityBarActivityService activityService: ISessionActivityBarActivityService,
		@ICommandService commandService: ICommandService,
	) {
		super(action, options, keybindingService, notificationService, contextKeyService, themeService, contextMenuService, accessibilityService, activityService, commandService);

		this._register(notificationService.onDidChangeFilter(() => {
			this.updateIcon();
			this.updateTooltip();
		}));
		this._register(contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(visibilityContextKeys)) {
				this.updateChecked();
			}
		}));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.updateIcon();
		if (this.label) {
			const entry = { container, label: this.label };
			notificationEntries.add(entry);
			this._register(toDisposable(() => notificationEntries.delete(entry)));
		}
	}

	protected override updateClass(): void {
		super.updateClass();
		this.updateIcon();
	}

	protected override updateChecked(): void {
		if (this.label) {
			const checked = !!NotificationsCenterVisibleContext.getValue(this._contextKeyService);
			this.label.classList.toggle('checked', checked);
			this.label.setAttribute('aria-pressed', String(checked));
			this.label.setAttribute('role', 'button');
		}
	}

	protected override getTooltip(): string {
		const title = super.getTooltip();
		return this._notificationService.getFilter() === NotificationsFilter.ERROR
			? localize('notificationsActivityBar.doNotDisturb', "{0} - Do Not Disturb Mode is Enabled", title)
			: title;
	}

	private updateIcon(): void {
		if (!this.label) {
			return;
		}

		const doNotDisturb = this._notificationService.getFilter() === NotificationsFilter.ERROR;
		this.label.classList.remove(...ThemeIcon.asClassNameArray(doNotDisturb ? notificationsIcon : doNotDisturbIcon));
		this.label.classList.add(...ThemeIcon.asClassNameArray(doNotDisturb ? doNotDisturbIcon : notificationsIcon));
	}
}

export class NotificationsActivityBarStatus extends Disposable {

	private readonly activity = this._register(new MutableDisposable());

	constructor(
		status: NotificationsStatus,
		@ISessionActivityBarActivityService private readonly activityService: ISessionActivityBarActivityService,
	) {
		super();
		this.update(status.activity);
		this._register(status.onDidChangeActivity(activity => this.update(activity)));
	}

	private update(description: string | undefined): void {
		this.activity.value = description
			? this.activityService.showActivity(TOGGLE_NOTIFICATIONS_CENTER, { badge: new ProgressBadge(() => description) })
			: undefined;
	}
}

registerWorkbenchContribution2(NotificationsActivityBarContribution.ID, NotificationsActivityBarContribution, WorkbenchPhase.BlockRestore);
