/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IUntypedEditorInput, EditorInputCapabilities, GroupIdentifier, ISaveOptions, SaveReason } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IModalEditorOptions, IModalEditorOptionsProvider } from '../../../../../platform/editor/common/editor.js';
import { AI_CUSTOMIZATION_MANAGEMENT_EDITOR_INPUT_ID } from './aiCustomizationManagement.js';
import { MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';

/**
 * Editor input for the AI Customizations Management Editor.
 * This is a singleton-style input with no file resource.
 */
export class AICustomizationManagementEditorInput extends EditorInput implements IModalEditorOptionsProvider {

	static readonly ID: string = AI_CUSTOMIZATION_MANAGEMENT_EDITOR_INPUT_ID;

	readonly resource = undefined;

	private _isDirty = false;
	private _saveHandler?: () => Promise<boolean>;
	private _harnessLabel: string | undefined;
	private _workspaceLabel: string | undefined;
	private _environmentLabel: string | undefined;
	private readonly sessionBinding = this._register(new MutableDisposable());

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.RequiresModal;
	}

	private static _instance: AICustomizationManagementEditorInput | undefined;

	/**
	 * Gets or creates the singleton instance of this input.
	 */
	static getOrCreate(): AICustomizationManagementEditorInput {
		if (!AICustomizationManagementEditorInput._instance || AICustomizationManagementEditorInput._instance.isDisposed()) {
			AICustomizationManagementEditorInput._instance = new AICustomizationManagementEditorInput();
		}
		return AICustomizationManagementEditorInput._instance;
	}

	constructor() {
		super();
	}

	bindSession(resource: URI, harnessService: ICustomizationHarnessService, workspaceService: IAICustomizationWorkspaceService): void {
		transaction(() => {
			this.sessionBinding.clear();
			const binding = harnessService.bindSession(resource);
			this.sessionBinding.value = toDisposable(() => transaction(() => {
				binding.dispose();
				workspaceService.setActiveSessionResource?.(undefined);
			}));
			workspaceService.setActiveSessionResource?.(resource);
		});
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof AICustomizationManagementEditorInput;
	}

	override get typeId(): string {
		return AICustomizationManagementEditorInput.ID;
	}

	override getName(): string {
		return localize('aiCustomizationManagementEditorName', "Customizations");
	}

	override getDescription(): string | undefined {
		const labels = [this._harnessLabel, this._workspaceLabel, this._environmentLabel].filter(label => label !== undefined);
		if (labels.length === 3) {
			return localize('aiCustomizationManagementEditorDescriptionWithThreeTargets', "({0} · {1} · {2})", labels[0], labels[1], labels[2]);
		}
		if (labels.length === 2) {
			return localize('aiCustomizationManagementEditorDescriptionWithTwoTargets', "({0} · {1})", labels[0], labels[1]);
		}
		if (labels.length === 1) {
			return localize('aiCustomizationManagementEditorDescriptionWithTarget', "({0})", labels[0]);
		}
		return undefined;
	}

	override getIcon(): ThemeIcon {
		return Codicon.settingsGear;
	}

	override getLabelExtraClasses(): string[] {
		return ['ai-customization-management-editor-label'];
	}

	getModalEditorOptions(): IModalEditorOptions {
		return {
			compactHeader: true,
			canMoveToEditorArea: false,
		};
	}

	override async resolve(): Promise<null> {
		return null;
	}

	override isDirty(): boolean {
		return this._isDirty;
	}

	override async save(group: GroupIdentifier, options?: ISaveOptions): Promise<EditorInput | undefined> {
		if (options?.reason !== undefined && options.reason !== SaveReason.EXPLICIT) {
			return undefined;
		}
		if (this._saveHandler) {
			const saved = await this._saveHandler();
			return saved ? this : undefined;
		}
		return undefined;
	}

	override async revert(): Promise<void> {
		this.setDirty(false);
	}

	setDirty(dirty: boolean): void {
		if (this._isDirty !== dirty) {
			this._isDirty = dirty;
			this._onDidChangeDirty.fire();
		}
	}

	setSaveHandler(handler: (() => Promise<boolean>) | undefined): void {
		this._saveHandler = handler;
	}

	setTargetLabels(harnessLabel: string | undefined, workspaceLabel?: string, environmentLabel?: string): void {
		harnessLabel = harnessLabel?.trim() || undefined;
		workspaceLabel = workspaceLabel?.trim() || undefined;
		environmentLabel = environmentLabel?.trim() || undefined;
		if (this._harnessLabel === harnessLabel && this._workspaceLabel === workspaceLabel && this._environmentLabel === environmentLabel) {
			return;
		}
		this._harnessLabel = harnessLabel;
		this._workspaceLabel = workspaceLabel;
		this._environmentLabel = environmentLabel;
		this._onDidChangeLabel.fire();
	}
}
