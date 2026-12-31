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
import { getManagementModalAccessibilityHelp } from '../../../../workbench/browser/managementModal/managementModal.js';
import { EditorExtensions, IEditorOpenContext } from '../../../../workbench/common/editor.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AUTOMATIONS_MODAL_SETTING, AutomationsEditorInput } from './automationsEditorInput.js';
import { AutomationCommands } from './automationCommands.js';
import { AutomationsModalWidget, IAutomationsModalViewState } from './automationsModalWidget.js';

const AutomationsEditorFocusedContext = new RawContextKey<boolean>('automationsEditorFocused', false);

export class AutomationsEditor extends EditorPane {
	static readonly ID = 'sessions.editor.automations';
	private container: HTMLElement | undefined;
	private scopedContext: IScopedContextKeyService | undefined;
	private widgetInstantiationService: IInstantiationService | undefined;
	private readonly widget = this._register(new MutableDisposable<AutomationsModalWidget>());
	/** Where the modal was when it last closed in this window, so reopening it returns there. */
	private static viewState: IAutomationsModalViewState | undefined;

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
			this.clearWidget();
		}
	}

	override clearInput(): void {
		this.clearWidget();
		super.clearInput();
	}

	private updateWidget(): void {
		if (!this.container || !this.widgetInstantiationService || !this.input) {
			return;
		}
		if (!this.isEnabled() || !this.isVisible()) {
			this.clearWidget();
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
			if (AutomationsEditor.viewState) {
				this.widget.value.restoreViewState(AutomationsEditor.viewState);
			}
		}
		this.widget.value.layout();
	}

	private clearWidget(): void {
		if (this.widget.value) {
			AutomationsEditor.viewState = this.widget.value.getViewState();
		}
		this.widget.clear();
	}

	override dispose(): void {
		this.clearWidget();
		super.dispose();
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
				localize('automations.modal.help.overview', "You are in the Automations modal, which lists your automations, the sessions they started and templates."),
				localize('automations.modal.help.navigation', "The sidebar lists Session history and Templates, then the automation categories. Every page offers Create with Agent and Create Manually. On a category, the filters are the state filter, the environments, workspace and harness filters when they show, Refresh, and search. In the state filter, use Left and Right Arrow to move between options."),
				...getManagementModalAccessibilityHelp(),
				localize('automations.modal.help.filters', "The environments button lists where automations run; choose one to filter the table, connect a remote, or open Manage Remotes."),
				localize('automations.modal.help.status', "The top bar shows loading and host problems. Their details show on hover and in the Accessible View, {0}.", '<keybinding:editor.action.accessibleView>'),
				localize('automations.modal.help.actions', "Each row ends with Run Now, Edit and More Actions, which show on hover, selection or keyboard focus. Select Last run to open that run's session, or its page on GitHub for a cloud run without one. A schedule's hover shows its cron expression, time zone and next run; with the automation's details open, the Accessible View shows them too. Edit and Create Manually open a form beside the list, and the dropdown beside Create Manually offers Import Automation. On Templates, select a template to open the form with its values. Create with Agent closes the modal and starts a chat where you describe the automation."),
				localize('automations.modal.help.history', "Session history lists the sessions automations started, newest first, and an automation's details list the sessions it started. Sessions that can open are buttons: use Tab to move between them, and Enter or Space to open one, which closes the modal. A failed session offers Run Again, inline and in its context menu. Activate Show More at the end of a list to show more sessions."),
				localize('automations.modal.help.scope', "To return to the cards and history view, choose Switch to Previous View in View options."),
			].join('\n') : editor.getAccessibilityContent(),
			() => { if (dom.isHTMLElement(focused) && focused.isConnected) { focused.focus(); } else { editor.focus(); } },
			AccessibilityVerbositySettingId.Automations,
		);
	}
}

AccessibleViewRegistry.register(new AutomationsModalAccessibleView(AccessibleViewType.Help));
AccessibleViewRegistry.register(new AutomationsModalAccessibleView(AccessibleViewType.View));
