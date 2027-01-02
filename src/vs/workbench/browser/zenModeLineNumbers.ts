/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, MutableDisposable } from '../../base/common/lifecycle.js';
import { isCodeEditor } from '../../editor/browser/editorBrowser.js';
import { LineNumbersType } from '../../editor/common/config/editorOptions.js';
import { IEditor } from '../../editor/common/editorCommon.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IEditorService } from '../services/editor/common/editorService.js';

/**
 * Hides the line numbers of the visible text editors while Zen Mode asks for it
 * and restores them from the configuration afterwards, including for editors
 * that are hidden at that time and only become visible again later.
 */
export class ZenModeLineNumbers extends Disposable {

	private readonly editorsWithHiddenLineNumbers = this._register(new DisposableMap<IEditor>());
	private readonly visibleEditorsListener = this._register(new MutableDisposable());

	constructor(
		private readonly editorService: IEditorService,
		private readonly configurationService: IConfigurationService
	) {
		super();
	}

	hide(): void {
		this.visibleEditorsListener.value = this.editorService.onDidVisibleEditorsChange(() => this.hideVisibleEditors());
		this.hideVisibleEditors();
	}

	restore(): void {
		this.visibleEditorsListener.clear();
		this.restoreVisibleEditors();

		if (this.editorsWithHiddenLineNumbers.size > 0) {
			this.visibleEditorsListener.value = this.editorService.onDidVisibleEditorsChange(() => {
				this.restoreVisibleEditors();
				if (this.editorsWithHiddenLineNumbers.size === 0) {
					this.visibleEditorsListener.clear();
				}
			});
		}
	}

	private hideVisibleEditors(): void {
		for (const editor of this.editorService.visibleTextEditorControls) {
			if (!this.editorsWithHiddenLineNumbers.has(editor)) {
				this.editorsWithHiddenLineNumbers.set(editor, editor.onDidDispose(() => this.editorsWithHiddenLineNumbers.deleteAndDispose(editor)));
			}
			editor.updateOptions({ lineNumbers: 'off' });
		}
	}

	private restoreVisibleEditors(): void {
		for (const editor of this.editorService.visibleTextEditorControls) {
			if (this.editorsWithHiddenLineNumbers.has(editor)) {
				this.editorsWithHiddenLineNumbers.deleteAndDispose(editor);
				editor.updateOptions({ lineNumbers: this.getConfiguredLineNumbers(editor) });
			}
		}
	}

	private getConfiguredLineNumbers(editor: IEditor): LineNumbersType {
		if (isCodeEditor(editor) && editor.hasModel()) {
			const model = editor.getModel();
			const lineNumbers = this.configurationService.getValue<LineNumbersType | undefined>('editor.lineNumbers', { resource: model.uri, overrideIdentifier: model.getLanguageId() });
			if (lineNumbers) {
				return lineNumbers;
			}
		}

		return this.configurationService.getValue<LineNumbersType>('editor.lineNumbers');
	}
}
