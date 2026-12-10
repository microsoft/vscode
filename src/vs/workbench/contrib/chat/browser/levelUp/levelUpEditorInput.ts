/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

/**
 * The input of the Level Up with Copilot editor. There is only one, and it has no resource.
 */
export class LevelUpEditorInput extends EditorInput {

	static readonly ID = 'workbench.input.chatLevelUp';

	private static instance: LevelUpEditorInput | undefined;

	static getOrCreate(): LevelUpEditorInput {
		if (!LevelUpEditorInput.instance || LevelUpEditorInput.instance.isDisposed()) {
			LevelUpEditorInput.instance = new LevelUpEditorInput();
		}
		return LevelUpEditorInput.instance;
	}

	readonly resource = undefined;

	override get typeId(): string {
		return LevelUpEditorInput.ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override getName(): string {
		return localize('levelUpEditorName', "Level Up with Copilot");
	}

	override getIcon(): ThemeIcon {
		return Codicon.copilot;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof LevelUpEditorInput;
	}
}
