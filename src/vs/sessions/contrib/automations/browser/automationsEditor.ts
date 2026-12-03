/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry, IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, IScopedContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorExtensions, IEditorOpenContext } from '../../../../workbench/common/editor.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AUTOMATIONS_MODAL_SETTING, AutomationsEditorInput } from './automationsEditorInput.js';
import { AutomationCommands } from './automationCommands.js';
import { AutomationsModalWidget } from './automationsModalWidget.js';

const AutomationsEditorFocusedContext = new RawContextKey<boolean>('automationsEditorFocused', false);

export class AutomationsEditor extends EditorPane {
	static readonly ID = 'sessions.editor.automations';
	private container: HTMLElement | undefined;
	private scopedContext: IScopedContextKeyService | undefined;
	private widgetInstantiationService: IInstantiationService | undefined;
	private readonly widget = this._register(new MutableDisposable<AutomationsModalWidget>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IEditorService private readonly editorService: IEditorService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ILogService private readonly logService: ILogService,
	) {
		super(AutomationsEditor.ID, group, telemetryService, themeService, storageService);
		this._register(configurationService.onDidChangeConfiguration(event => {
			if ([AUTOMATIONS_MODAL_SETTING, CHAT_AUTOMATIONS_ENABLED_SETTING, ChatAIDisabledSettingId].some(key => event.affectsConfiguration(key))) {
				this.updateWidget();
				if (!this.isEnabled() && this.input) {
					void this.editorService.closeEditor({ editor: this.input, groupId: this.group.id }).catch(error => {
						this.logService.error('[AutomationsEditor] Failed to close disabled modal', error);
					});
				}
			}
		}));
	}

	override get scopedContextKeyService(): IContextKeyService | undefined { return this.scopedContext; }

	protected override createEditor(parent: HTMLElement): void {
		this.container = dom.append(parent, dom.$('.automations-modal-editor'));
		this.scopedContext = this._register(this.contextKeyService.createScoped(this.container));
		AutomationsEditorFocusedContext.bindTo(this.scopedContext).set(true);
		this.widgetInstantiationService = this._register(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, this.scopedContext])));
	}

	override async setInput(input: AutomationsEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested) {
			this.updateWidget();
		}
	}

	protected override setEditorVisible(visible: boolean): void {
		if (visible) {
			this.updateWidget();
		} else {
			this.widget.clear();
		}
	}

	override clearInput(): void {
		this.widget.clear();
		super.clearInput();
	}

	private updateWidget(): void {
		if (!this.container || !this.widgetInstantiationService || !this.input) {
			return;
		}
		if (!this.isEnabled() || !this.isVisible()) {
			this.widget.clear();
			return;
		}
		if (!this.widget.value) {
			this.widget.value = this.widgetInstantiationService.createInstance(AutomationsModalWidget, this.container, async () => {
				if (this.input) {
					await this.editorService.closeEditor({ editor: this.input, groupId: this.group.id });
				}
				await this.commandService.executeCommand(AutomationCommands.createWithAgent.id, { skipIntroduction: true });
			}, async resource => {
				if (this.input) {
					await this.editorService.closeEditor({ editor: this.input, groupId: this.group.id });
				}
				await this.sessionsService.openSession(resource, { preserveFocus: false, source: 'automation' });
			});
		}
		this.widget.value.layout();
	}

	private isEnabled(): boolean {
		return this.configurationService.getValue<boolean>(AUTOMATIONS_MODAL_SETTING) === true
			&& this.configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) === true
			&& !this.configurationService.getValue<boolean>(ChatAIDisabledSettingId);
	}

	override focus(): void {
		super.focus();
		this.widget.value?.focus();
	}

	getAccessibilityContent(): string { return this.widget.value?.getAccessibilityContent() ?? ''; }

	layout(dimension: dom.Dimension): void {
		if (this.container) {
			dom.size(this.container, dimension.width, dimension.height);
			this.widget.value?.layout();
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(AutomationsEditor, AutomationsEditor.ID, localize('automations.modal.name', "Automations")),
	[new SyncDescriptor(AutomationsEditorInput)],
);

class AutomationsModalAccessibleView implements IAccessibleViewImplementation {
	readonly priority = 125;
	readonly name = 'automations-modal';
	readonly when = AutomationsEditorFocusedContext;
	constructor(readonly type: AccessibleViewType) { }

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider | undefined {
		const editor = accessor.get(IEditorService).activeEditorPane;
		if (!(editor instanceof AutomationsEditor)) {
			return undefined;
		}
		const focused = dom.getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.Automations,
			{ type: this.type },
			() => this.type === AccessibleViewType.Help ? [
				localize('automations.modal.help.overview', "You are in the Automations modal. It uses the same provider-owned automations as the default view. Closing the modal does not stop automations."),
				localize('automations.modal.help.navigation', "Use Tab and Shift+Tab to reach categories, the state filter, connection status actions, Refresh, search, creation controls, the column headers, and the table. In the state filter and the column headers, use Left and Right Arrow to move between options. Use Down Arrow from Search or a column header to enter the table, then Up and Down Arrow to navigate. Enter opens the selected automation's details. Close Details returns focus to the table. Escape closes the modal and returns focus to its opener."),
				localize('automations.modal.help.filters', "The state filter starts on Enabled, which lists automations that are on and haven't ended, including ones on a host VS Code can't reach right now. Disabled lists automations that are off, whose end date passed, or that ran once and won't run again. An automation moves to Disabled within a minute of its end date passing, even before its host reports that it turned off. All lists every automation. An automation you open or change stays in the list until you change the filter or category. Changing the filter never changes an automation."),
				localize('automations.modal.help.sorting', "Select a column header to sort by it, and select it again to reverse the order. Name and Runs on sort from A to Z, Schedule by the next run with the soonest first, and Last run with the newest first. On lists automations that are on, then off, then ended, then one-time automations that already ran, with the most recently run first in each group."),
				localize('automations.modal.help.status', "The top bar shows loading, refresh, and connection problems, with details on hover and in the Accessible View. Refresh loads automations again and shows progress until it finishes. Manage Remotes appears when a remote that Remote Environments manages, such as a dev tunnel, is disconnected or unavailable, and opens Remote Environments."),
				localize('automations.modal.help.actions', "The On column contains switches. A switch that can't be changed, such as for an automation on a host VS Code can't reach, keeps showing the automation's saved state and explains why in its hover and accessible name; VS Code can't tell whether an unreachable host is running it. An automation whose end date passed reads Ended, and its switch still shows its saved state. A one-time automation that already ran shows no switch. Schedules are described in words; hover a schedule for its cron expression, time zone, and next run. Right-click a row or press Shift+F10 on the focused row to edit, run, enable, disable, or delete that automation. Edit opens the automation dialog with its saved values. Save applies your changes; Cancel or Escape leaves it unchanged and returns to the modal. Run requests execution from the automation's provider; Last run updates when the provider publishes progress. Delete asks for confirmation before removing the automation, its run history, and associated sessions. Escape dismisses the menu and returns focus to the table. Create with Agent starts a new draft. Create Manually opens a separate automation dialog; its dropdown offers Import Automation. Escape closes only the top dialog. View options offers Refresh cloud automations and, when available, Show automations created by others."),
				localize('automations.modal.help.history', "The details pane lists the sessions the selected automation started, once it has started one. Tab into the sessions list, use Up and Down Arrow to navigate, and press Enter to open a session. Opening a session closes the modal and opens that exact session. A failed session offers Run Again, inline and in its context menu, which runs its automation again unless a request is already pending; when it can't run again, such as for a one-time automation, Run Again is unavailable and says why. The list updates as providers publish runs and sessions become available. Loading and unavailable messages mean it may be incomplete. When sessions couldn't be refreshed or some may be unavailable, the message is followed by Refresh, which works like the top bar's, and Manage Remotes when a remote that Remote Environments manages is disconnected or unavailable; this works on the Sessions page and in the details pane. Closing details stops observing it."),
				localize('automations.modal.help.historyPages', "The sessions list initially shows the ten most recent sessions, plus sessions that are running or need input. Activate Show More to reveal twenty more and focus the first newly shown session. No sessions are deleted."),
				localize('automations.modal.help.moreActions', "The row context menu also offers Open on GitHub, Duplicate, Export, and Remove end date when applicable. Run remains unavailable while its request is pending or waiting for history, and for a one-time automation that already ran. At narrow widths, categories, catalogue and details are stacked vertically; scroll to reach details."),
				localize('automations.modal.help.scope', "The default Automations view also offers history across all automations and templates. Turn off chat.automations.modal to return to that view."),
			].join('\n') : editor.getAccessibilityContent(),
			() => { if (dom.isHTMLElement(focused) && focused.isConnected) { focused.focus(); } else { editor.focus(); } },
			AccessibilityVerbositySettingId.Automations,
		);
	}
}

AccessibleViewRegistry.register(new AutomationsModalAccessibleView(AccessibleViewType.Help));
AccessibleViewRegistry.register(new AutomationsModalAccessibleView(AccessibleViewType.View));
