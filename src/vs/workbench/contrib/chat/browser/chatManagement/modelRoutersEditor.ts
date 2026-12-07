/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatManagementEditor.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Dimension } from '../../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup, IEditorGroupsService, IModalEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService, MODAL_GROUP } from '../../../../services/editor/common/editorService.js';
import { MODEL_ROUTERS_EDITOR_ID } from '../../common/constants.js';
import { IModelRouteAddition, IModelRoutersEditorOptions, ModelRouterOpenResult, ModelRoutersEditorInput } from './modelRoutersEditorInput.js';
import type { IOpenedModelRouter } from './modelRoutersViewModel.js';
import { ModelRoutersWidget } from './modelRoutersWidget.js';

const $ = DOM.$;

/** Shows the model routers, in the frame of the Language Models editor it opens beside. */
export class ModelRoutersEditor extends EditorPane {

	static readonly ID: string = MODEL_ROUTERS_EDITOR_ID;

	private bodyContainer: HTMLElement | undefined;
	private widget: ModelRoutersWidget | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super(ModelRoutersEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.bodyContainer = DOM.append(parent, $('.ai-models-management-editor'));
		this.widget = this._register(this.instantiationService.createInstance(ModelRoutersWidget, {
			beforeNavigate: () => this.closeModal(),
			openFile: file => this.openFile(file),
		}));
		this.bodyContainer.appendChild(this.widget.element);
	}

	override async setInput(input: ModelRoutersEditorInput, options: IModelRoutersEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.openModelRouter(options);
	}

	override setOptions(options: IModelRoutersEditorOptions | undefined): void {
		super.setOptions(options);
		this.openModelRouter(options);
	}

	private openModelRouter(options: IModelRoutersEditorOptions | undefined): void {
		if (options?.modelRouterFile) {
			this.openRouter(options.modelRouterFile).catch(onUnexpectedError);
		}
	}

	/** Opens the router that `file` defines to be changed, and says what came of it. The user is told when it can't be opened. */
	async openRouter(file: URI): Promise<ModelRouterOpenResult | undefined> {
		return this.widget?.openRouterOfFile(file);
	}

	/** Opens a router as it was read, with text added to one of its routes that is not saved yet. */
	openRouterWithAddition(read: IOpenedModelRouter, addition: IModelRouteAddition): ModelRouterOpenResult | undefined {
		return this.widget?.openRouterWithAddition(read, addition);
	}

	/** The modal editor that shows the editor, if one does. */
	private getModal(): IModalEditorPart | undefined {
		const modalEditorPart = this.editorGroupsService.activeModalEditorPart;
		return modalEditorPart?.groups.some(group => group.id === this.group.id) ? modalEditorPart : undefined;
	}

	/** Closes the modal that shows the editor, which would cover what the routers open next. False when it stays open. */
	private async closeModal(): Promise<boolean> {
		return this.getModal()?.close() ?? true;
	}

	/** Opens a file beside the editor: in the modal, as another of its tabs, and otherwise in the editor's group. */
	private async openFile(file: URI): Promise<void> {
		await this.editorService.openEditor({ resource: file, options: { pinned: true } }, this.getModal() ? MODAL_GROUP : this.group);
	}

	override layout(dimension: Dimension): void {
		if (this.bodyContainer) {
			this.widget?.layout(dimension.height - 15, this.bodyContainer.clientWidth - 24);
		}
	}

	override focus(): void {
		super.focus();
		this.widget?.focus();
	}

	/** The routers the editor lists, as text for the accessible view. None while the form for a router shows in their place. */
	getAccessibilityContent(): string | undefined {
		return this.widget?.isShowingForm ? undefined : this.widget?.getAccessibilityContent();
	}

	/** Whether the form for a router is showing in place of the routers. */
	get isShowingForm(): boolean {
		return !!this.widget?.isShowingForm;
	}
}
