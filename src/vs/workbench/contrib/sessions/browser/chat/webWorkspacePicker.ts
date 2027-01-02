/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../../base/common/arrays.js';
import { CancellationToken, cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, IActionListItem } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionWorkspaceBrowseAction, SESSION_WORKSPACE_GROUP_GITHUB } from '../../../../services/sessions/common/session.js';
import { ISessionsRecentWorkspacesService } from '../sessionsRecentWorkspacesService.js';
import { IAgentHostFilterService } from '../../common/agentHostFilter.js';
import { IWorkspacePickerItem, IWorkspacePickerOptions, MAX_NEW_PICKER_RECENT_WORKSPACES, WorkspacePicker } from './sessionWorkspacePicker.js';
import { showMobileWorkspacePickerSheet, shouldUseMobileWorkspacePickerSheet } from './mobile/mobileWorkspacePickerSheet.js';

/**
 * Web variant of {@link WorkspacePicker} for the Agents window's
 * vscode.dev / insiders.vscode.dev surface. Two responsibilities on
 * top of the desktop picker:
 *
 *  1. Scopes its contents to the host currently selected in the agent
 *     host filter — recent workspaces for that host plus a single
 *     "Select Folder..." entry that invokes the host's browse action.
 *  2. On phone-layout viewports renders the picker as a bottom sheet
 *     (via `showMobileWorkspacePickerSheet`) instead of the desktop
 *     action-widget popup. Falls through to `super.showPicker()` on
 *     non-phone viewports, so a single instance works correctly
 *     across rotation across the phone breakpoint.
 *
 * Falls back to the Copilot local provider when no host is selected
 * (e.g. on Electron desktop, where the host filter UI is not
 * surfaced).
 */
export class WebWorkspacePicker extends WorkspacePicker {
	private readonly _mobilePicker = this._register(new MutableDisposable<DisposableStore>());
	private readonly _onDidChangeMobileItems = this._register(new Emitter<void>());

	constructor(
		options: IWorkspacePickerOptions,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@ISessionsRecentWorkspacesService recentWorkspacesService: ISessionsRecentWorkspacesService,
		@IRemoteAgentHostService remoteAgentHostService: IRemoteAgentHostService,
		@IConfigurationService configurationService: IConfigurationService,
		@ICommandService commandService: ICommandService,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IFileDialogService fileDialogService: IFileDialogService,
		@ITelemetryService telemetryService: ITelemetryService,
		@INotificationService notificationService: INotificationService,
		@IHoverService hoverService: IHoverService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IFileService fileService: IFileService,
		@IDialogService dialogService: IDialogService,
		@IAgentHostFilterService private readonly _agentHostFilterService: IAgentHostFilterService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IProgressService progressService: IProgressService,
		@ISessionWorkspacesService sessionWorkspacesService: ISessionWorkspacesService,
		@ILabelService labelService: ILabelService,
		@IProductService productService: IProductService,
	) {
		super(
			{
				...options,
				sessionWorkspaceProviderFilter: providerId => {
					const host = _agentHostFilterService.selectedHost;
					return host?.sessionCreationProviderId ? providerId === host.sessionCreationProviderId : host?.providerIds.includes(providerId) === true;
				},
			},
			actionWidgetService,
			uriIdentityService,
			sessionsProvidersService,
			recentWorkspacesService,
			remoteAgentHostService,
			configurationService,
			commandService,
			menuService,
			contextKeyService,
			instantiationService,
			fileDialogService,
			telemetryService,
			notificationService,
			hoverService,
			keybindingService,
			contextMenuService,
			fileService,
			dialogService,
			_agentHostFilterService,
			progressService,
			sessionWorkspacesService,
			labelService,
			productService,
		);

		// When the scoped host changes, if the current selection no longer
		// belongs to the selected host, reset it: prefer the most recent
		// workspace for the new host, otherwise clear the selection.
		let scopedHost = this._agentHostFilterService.selectedHost;
		this._register(this._agentHostFilterService.onDidChange(() => {
			const nextHost = this._agentHostFilterService.selectedHost;
			// Connection status updates must not reset the workspace and steal
			// focus from an open host picker through onDidSelectWorkspace.
			const creationProviderId = nextHost?.sessionCreationProviderId;
			// A new member of the same Cloud group does not change where a phone draft will be created.
			const sameProviders = options.searchWorkspaceTargetDirectly && creationProviderId && scopedHost?.sessionCreationProviderId === creationProviderId
				? nextHost.providerIds.includes(creationProviderId) === scopedHost.providerIds.includes(creationProviderId)
				: equals(nextHost?.providerIds ?? [], scopedHost?.providerIds ?? []);
			if (nextHost?.id === scopedHost?.id && creationProviderId === scopedHost?.sessionCreationProviderId && sameProviders) {
				scopedHost = nextHost;
				return;
			}
			scopedHost = nextHost;
			this._mobilePicker.clear();
			this._onScopedHostChanged();
		}));
	}

	override showPicker(force = false, anchor?: HTMLElement, preferredGroup?: string, attachesContext?: boolean): void {
		const trigger = anchor ?? this._triggerElement;
		if (!trigger || this._isReadOnly()) {
			return;
		}
		// On phone, render the picker as a bottom sheet instead of the
		// desktop action-widget popup. Falls through to `super` on non-
		// phone viewports so a single instance handles both desktop
		// browsers and rotation across the phone breakpoint.
		if (!shouldUseMobileWorkspacePickerSheet(this._layoutService)) {
			this._mobilePicker.clear();
			super.showPicker(force, trigger, preferredGroup, attachesContext);
			return;
		}
		this._setDirectPickerFilter(preferredGroup, attachesContext);
		this._workspaceFilter = '';
		const resources = new DisposableStore();
		this._mobilePicker.value = resources;
		void this._removeMissingLocalWorkspaces().catch(onUnexpectedError);
		void this._showPhoneWorkspacePicker(trigger, preferredGroup, attachesContext, cancelOnDispose(resources)).finally(() => {
			if (this._mobilePicker.value === resources) {
				this._mobilePicker.clear();
				this._workspaceFilter = '';
			}
		}).catch(onUnexpectedError);
	}

	private async _showPhoneWorkspacePicker(trigger: HTMLElement, preferredGroup: string | undefined, attachesContext: boolean | undefined, token: CancellationToken): Promise<void> {
		const items = this._buildItems();
		const actions = this._getAllowedFolders() ? [] : this._getAllBrowseActions();
		const host = this.options.searchWorkspaceTargetDirectly && preferredGroup === undefined && attachesContext !== true
			? this._agentHostFilterService.selectedHost : undefined;
		const surfaced = items.flatMap(({ item, disabled }) => item?.browseActionIndex !== undefined && !disabled ? [actions[item.browseActionIndex]] : [])
			.filter(action => action && !action.attachesContext);
		if (host?.sessionCreationProviderId) {
			const repositories = surfaced.filter(action => action.providerId === host.sessionCreationProviderId && action.group === SESSION_WORKSPACE_GROUP_GITHUB);
			if (repositories.length === 1) {
				const action = repositories[0];
				const pickedFolders = items.flatMap(({ item, disabled }) => !disabled && item?.providerId === action.providerId && item.folderUri ? [item.folderUri] : []);
				trigger.setAttribute('aria-expanded', 'true');
				const resetExpanded = token.onCancellationRequested(() => trigger.setAttribute('aria-expanded', 'false'));
				try {
					await this._dispatchPickerItem({ browseAction: action }, {
						getRecentFolders: () => [
							...pickedFolders,
							...host.providerIds.flatMap(id => this.sessionsProvidersService.getProvider(id)?.getRecentSessionTargets?.() ?? [])
								.filter(target => target.providerId === action.providerId && !this.recentWorkspacesService.isWorkspaceDismissed(target.folderUri))
								.map(target => target.folderUri),
						],
						token,
					});
				} finally {
					resetExpanded.dispose();
					if (!token.isCancellationRequested) {
						trigger.setAttribute('aria-expanded', 'false');
						if (trigger.isConnected && trigger.ownerDocument.activeElement === trigger.ownerDocument.body) {
							trigger.focus();
						}
					}
				}
				return;
			}
		}

		const folderProviders = new Set(surfaced.filter(action => action.listFolders && host && !host.grouped && host.providerIds.includes(action.providerId)).map(action => action.providerId));
		const scopeFolders = (entries: readonly IActionListItem<IWorkspacePickerItem>[]) => folderProviders.size === 0 ? entries : entries.filter(({ item }) => {
			if (item?.browseActionIndex !== undefined) {
				const action = actions[item.browseActionIndex];
				return action?.listFolders && folderProviders.has(action.providerId);
			}
			return item?.folderUri && item.providerId && folderProviders.has(item.providerId);
		});
		await showMobileWorkspacePickerSheet(
			this._layoutService,
			trigger,
			scopeFolders(items),
			item => this._dispatchPickerItem(item),
			actions,
			attachesContext !== true,
			token,
			undefined,
			{
				getItems: query => {
					this._workspaceFilter = query.trim().toLocaleLowerCase();
					return scopeFolders(this._buildItems());
				},
				onDidChange: this._onDidChangeMobileItems.event,
			},
			folderProviders.size > 0,
		);
	}

	protected override _refreshPickerItems(): void {
		this._mobilePicker?.clear();
		super._refreshPickerItems();
	}

	protected override _refreshRecentWorkspaces(): void {
		if (this._mobilePicker?.value) {
			this._onDidChangeMobileItems.fire();
		} else {
			super._refreshRecentWorkspaces();
		}
	}

	private _onScopedHostChanged(): void {
		const scoped = this._agentHostFilterService.selectedHost;
		const currentResolved = this.selectedResolved;
		if (currentResolved && (scoped?.sessionCreationProviderId
			? currentResolved.providerId === scoped.sessionCreationProviderId
			: scoped?.providerIds.includes(currentResolved.providerId))) {
			this._onDidChangeSelection.fire();
			return;
		}

		this._resetAutomaticSelection();
	}

	protected override _getAllBrowseActions(): ISessionWorkspaceBrowseAction[] {
		const providerId = this._agentHostFilterService?.selectedHost?.sessionCreationProviderId;
		return super._getAllBrowseActions().filter(action => !providerId || action.providerId === providerId);
	}

	protected override _buildItems(): IActionListItem<IWorkspacePickerItem>[] {
		const restricted = this.options.allowedFolders && this._buildRestrictedItems();
		if (restricted) {
			return restricted;
		}
		const items: IActionListItem<IWorkspacePickerItem>[] = [];

		const scoped = this._agentHostFilterService.selectedHost;
		if (!scoped) {
			return [];
		}
		const scopedProviderIds = new Set(scoped.providerIds);
		if (!scoped.providerIds.some(id => this.sessionsProvidersService.getProvider(id))) {
			return items;
		}

		// 1. Recent workspaces across every provider the entry scopes to.
		const isConsolidatedWorkspacePicker = this._directPickerGroup === undefined
			&& this._directPickerAttachesContext !== true;
		const includeGitHub = !!scoped.sessionCreationProviderId || this._directPickerGroup === SESSION_WORKSPACE_GROUP_GITHUB || isConsolidatedWorkspacePicker;
		const gitHubGroupAction = isConsolidatedWorkspacePicker && !scoped.sessionCreationProviderId
			? this.options.getWorkspaceGroupAction?.(SESSION_WORKSPACE_GROUP_GITHUB)
			: undefined;
		const recents = this._getRecentWorkspaces().filter(w =>
			(scoped.sessionCreationProviderId
				? w.providerId === scoped.sessionCreationProviderId
				: scopedProviderIds.has(w.providerId) || (includeGitHub && w.workspace.group === SESSION_WORKSPACE_GROUP_GITHUB))
			&& this._directPickerAttachesContext !== true
			&& (this._directPickerGroup === undefined || w.workspace.group === this._directPickerGroup)
		).filter(w => this._matchesWorkspaceFilter(w.workspace))
			.slice(0, this._workspaceFilter ? undefined : MAX_NEW_PICKER_RECENT_WORKSPACES);
		for (const { workspace, providerId } of recents) {
			const folderUri = workspace.folders[0]?.root;
			if (!folderUri) {
				continue;
			}
			const checked = this._isSelectedFolder(folderUri);
			items.push({
				kind: ActionListItemKind.Action,
				label: workspace.label,
				description: workspace.description,
				group: { title: '', icon: workspace.icon },
				disabled: this._isProviderUnavailable(providerId),
				item: { folderUri, providerId, checked: checked || undefined },
				onRemove: () => this._removeRecentWorkspace(folderUri),
			});
		}

		// 2. Browse actions for the scoped host and selected category. A grouped
		// entry contributes none of its own — no single machine to browse —
		// but GitHub actions are not machine-bound, so they still apply.
		const allBrowseActions = this._getAllBrowseActions();
		const browseActions = allBrowseActions
			.map((action, index) => ({ action, index }))
			.filter(({ action }) => scoped.sessionCreationProviderId
				? action.providerId === scoped.sessionCreationProviderId
				: (!scoped.grouped && scopedProviderIds.has(action.providerId))
				|| (includeGitHub && action.group === SESSION_WORKSPACE_GROUP_GITHUB));
		if (gitHubGroupAction || browseActions.length > 0) {
			if (items.length > 0) {
				items.push({ kind: ActionListItemKind.Separator, label: '' });
			}
			if (gitHubGroupAction) {
				items.push({
					kind: ActionListItemKind.Action,
					label: gitHubGroupAction.label,
					description: gitHubGroupAction.description,
					group: { title: '', icon: gitHubGroupAction.icon },
					item: { commandId: gitHubGroupAction.commandId },
				});
			}
			for (const { action, index } of browseActions) {
				items.push({
					kind: ActionListItemKind.Action,
					label: action.label,
					description: action.description,
					group: { title: '', icon: action.icon },
					disabled: this._isProviderUnavailable(action.providerId),
					item: { browseActionIndex: index },
				});
			}
		}

		if (items.length === 0 && includeGitHub) {
			items.push({
				kind: ActionListItemKind.Action,
				label: localize('scopedWorkspacePicker.githubLoading', "GitHub repositories are still loading"),
				group: { title: '', icon: Codicon.loading },
				disabled: true,
				item: {},
			});
		}

		return items;
	}
}
