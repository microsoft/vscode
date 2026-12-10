/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IEditorOpenContext } from '../../../../workbench/common/editor.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { CustomizationsPanelDataSource } from './customizationsPanelDataSource.js';
import { CustomizationsPanelInput } from './customizationsPanelInput.js';
import { CustomizationsPanelWidget } from './customizationsPanelWidget.js';

export const CustomizationsPanelFocusedContext = new RawContextKey<boolean>('customizationsPanelFocused', false, localize('customizationsPanelFocused', "Whether focus is in the Customizations panel."));

/** Shows the {@link CustomizationsPanelWidget} for the active session in the Agents window's side pane. */
export class CustomizationsPanelEditor extends EditorPane {

	static readonly ID = CustomizationsPanelInput.EDITOR_ID;

	private readonly aiEnabledContextKey = new Set([ChatContextKeys.enabled.key]);
	private container: HTMLElement | undefined;
	private widget: CustomizationsPanelWidget | undefined;
	private closingDisabledPanel = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@ILogService private readonly logService: ILogService,
	) {
		super(CustomizationsPanelEditor.ID, group, telemetryService, themeService, storageService);
		this._register(this.contextKeyService.onDidChangeContext(event => {
			if (event.affectsSome(this.aiEnabledContextKey)) {
				const enabled = this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled);
				if (this.container) {
					this.container.hidden = !enabled;
				}
				if (!enabled) {
					this.closeIfDisabled();
				}
			}
		}));
	}

	protected override createEditor(parent: HTMLElement): void {
		const container = append(parent, $('.customizations-panel-editor'));
		this.container = container;
		container.hidden = !this.isChatEnabled();
		const scopedContextKeyService = this._register(this.contextKeyService.createScoped(container));
		CustomizationsPanelFocusedContext.bindTo(scopedContextKeyService).set(true);
		const scopedInstantiationService = this._register(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, scopedContextKeyService])));

		const dataSource = this._register(scopedInstantiationService.createInstance(CustomizationsPanelDataSource));
		this.widget = this._register(scopedInstantiationService.createInstance(CustomizationsPanelWidget, container, dataSource));
	}

	override async setInput(input: CustomizationsPanelInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested && !this.isChatEnabled()) {
			this.closeIfDisabled();
		}
	}

	private isChatEnabled(): boolean {
		return this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled);
	}

	private closeIfDisabled(): void {
		if (this.isChatEnabled() || !this.input || this.closingDisabledPanel) {
			return;
		}
		this.closingDisabledPanel = true;
		void this.editorService.closeEditor({ editor: this.input, groupId: this.group.id })
			.catch(error => this.logService.error('[CustomizationsPanelEditor] Failed to close after AI features were disabled', error))
			.finally(() => this.closingDisabledPanel = false);
	}

	override focus(): void {
		super.focus();
		this.widget?.focus();
	}

	override layout(dimension: Dimension): void {
		this.widget?.layout(dimension.height, dimension.width);
	}
}
