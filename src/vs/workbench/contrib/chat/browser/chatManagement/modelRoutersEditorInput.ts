/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import type { IAgentModelRouterDecisionMatch, ModelRouterDecisionAction, ModelRouterDecisionReason } from '../../../../../platform/agentHost/common/meta/agentSystemNotificationMeta.js';
import { IEditorOptions, IModalEditorOptions, IModalEditorOptionsProvider } from '../../../../../platform/editor/common/editor.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { IEditorPaneRegistry } from '../../../../browser/editor.js';
import { EditorExtensions, EditorInputCapabilities, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

const modelRoutersEditorIcon = registerIcon('model-routers-editor-label-icon', Codicon.typeHierarchySub, localize('modelRoutersEditorLabelIcon', 'Icon of the Model Routers editor label.'));

export interface IModelRoutersEditorOptions extends IEditorOptions {
	/** The file of a router to open to be changed, rather than listing the routers. */
	readonly modelRouterFile?: URI;
}

/**
 * The editor that lists model routers. It opens beside the Language Models editor, and only a window
 * that has routers registers an editor pane for it.
 */
export class ModelRoutersEditorInput extends EditorInput implements IModalEditorOptionsProvider {

	static readonly ID: string = 'workbench.input.modelRouters';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.RequiresModal;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof ModelRoutersEditorInput;
	}

	override get typeId(): string {
		return ModelRoutersEditorInput.ID;
	}

	override getName(): string {
		return localize('modelRoutersEditorInputName', "Custom Copilot Fusion");
	}

	override getIcon(): ThemeIcon {
		return modelRoutersEditorIcon;
	}

	/** In a modal, the header lists this editor and the Language Models editor it opened beside as tabs. */
	getModalEditorOptions(): IModalEditorOptions {
		return { showEditorsInHeader: true };
	}

	override async resolve(): Promise<null> {
		return null;
	}
}

export const EDIT_DECISION_MODEL_ROUTER_COMMAND_ID = 'workbench.action.chat.editDecisionModelRouter';
export const TUNE_DECISION_MODEL_ROUTER_COMMAND_ID = 'workbench.action.chat.tuneDecisionModelRouter';

/** A routing decision: its router, what the router did with the message and why, which the decision's buttons act on. */
export interface IModelRouterDecisionTarget {
	/** The router's id as a language model, in the provider of the chat the decision was made in. */
	readonly model: string;
	readonly action: ModelRouterDecisionAction;
	readonly reason: ModelRouterDecisionReason;
	/** The route the turn ran on, as the decision names it: its name, or its model's id when it has none. */
	readonly route: string;
	/** The routes that matched the message best on its own, best first, when any matched. */
	readonly matches?: readonly IAgentModelRouterDecisionMatch[];
	/** The message the decision was about. */
	readonly text: string;
}

/** What came of opening a router in the editor. */
export type ModelRouterOpenResult =
	| { readonly kind: 'form' }
	/** The router opened as its file, which the form can't change or can't read. */
	| { readonly kind: 'file' }
	| { readonly kind: 'blocked'; readonly reason: string };

/** Whether this window has an editor for model routers, which only a window that has routers registers. */
export function hasModelRoutersEditor(): boolean {
	const input = new ModelRoutersEditorInput();
	try {
		return !!Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).getEditorPane(input);
	} finally {
		input.dispose();
	}
}
