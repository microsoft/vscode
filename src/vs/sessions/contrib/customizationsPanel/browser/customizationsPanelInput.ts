/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput } from '../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { isMcpServersPanelEnabled } from '../common/customizationsPanelConstants.js';

/**
 * The MCP Servers tab of the Agents window's side pane. It has no state of its own: the panel
 * always shows the active session's MCP servers.
 */
export class CustomizationsPanelInput extends EditorInput {

	static readonly ID = 'workbench.editors.agentSessions.customizationsPanel';
	static readonly EDITOR_ID = 'workbench.editor.agentSessions.customizationsPanel';
	static readonly ICON = Codicon.tools;

	override get typeId(): string {
		return CustomizationsPanelInput.ID;
	}

	override get editorId(): string {
		return CustomizationsPanelInput.EDITOR_ID;
	}

	override get resource(): undefined {
		return undefined;
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton;
	}

	override getName(): string {
		return localize('customizationsPanel.name', "MCP Servers");
	}

	override getIcon(): ThemeIcon {
		return CustomizationsPanelInput.ICON;
	}

	override canReopen(): boolean {
		return true;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof CustomizationsPanelInput;
	}
}

export class CustomizationsPanelInputSerializer implements IEditorSerializer {

	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof CustomizationsPanelInput;
	}

	serialize(editorInput: EditorInput): string | undefined {
		return editorInput instanceof CustomizationsPanelInput ? '' : undefined;
	}

	deserialize(instantiationService: IInstantiationService): EditorInput | undefined {
		return instantiationService.invokeFunction(accessor => isMcpServersPanelEnabled(accessor.get(IConfigurationService)))
			? instantiationService.createInstance(CustomizationsPanelInput)
			: undefined;
	}
}
