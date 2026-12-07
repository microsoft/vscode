/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { IAction } from '../../../../base/common/actions.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { BrandedService, IConstructorSignature } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInput } from '../../../common/editor/editorInput.js';

/**
 * The context menu of an editor tab, as offered to an {@link IEditorTabContextMenuAdapter}.
 */
export interface IEditorTabContextMenuContext {
	/** The editor whose tab was clicked. It need not be the active editor. */
	readonly editor: EditorInput;
	/** The flattened `MenuId.EditorTitleContext` actions for {@link editor}, including contributed items. */
	readonly actions: readonly IAction[];
	/** The clicked tab. */
	readonly tab: HTMLElement;
	/** Where the menu opens. */
	readonly anchor: HTMLElement | StandardMouseEvent;
	readonly fromKeyboard: boolean;
}

/**
 * The actions to show instead of {@link IEditorTabContextMenuContext.actions}. Disposed when the menu hides.
 */
export interface IEditorTabContextMenuActions extends IDisposable {
	readonly actions: readonly IAction[];
}

/**
 * Adapts the tab context menu of editors of one type, for example to show menu content in place of a
 * registry item. Native menus render the returned actions as plain items, so adapted actions must remain
 * usable without HTML content.
 */
export interface IEditorTabContextMenuAdapter {
	/**
	 * Returns the actions to show, or `undefined` to show the registry actions unchanged.
	 */
	adapt(context: IEditorTabContextMenuContext): IEditorTabContextMenuActions | undefined;
}

/**
 * An adapter class whose constructor takes only injected services. The tabs control instantiates it each
 * time a tab context menu of its editor type opens.
 */
export type EditorTabContextMenuAdapterCtor<Services extends BrandedService[] = BrandedService[]> = new (...services: Services) => IEditorTabContextMenuAdapter;

const adapters = new Map<string, IConstructorSignature<IEditorTabContextMenuAdapter>>();

/**
 * Registers the tab context menu adapter for editors whose {@link EditorInput.typeId} is {@link typeId}.
 */
export function registerEditorTabContextMenuAdapter<Services extends BrandedService[]>(typeId: string, ctor: EditorTabContextMenuAdapterCtor<Services>): IDisposable {
	const signature = ctor as IConstructorSignature<IEditorTabContextMenuAdapter>;
	adapters.set(typeId, signature);
	return toDisposable(() => {
		if (adapters.get(typeId) === signature) {
			adapters.delete(typeId);
		}
	});
}

export function getEditorTabContextMenuAdapter(typeId: string): IConstructorSignature<IEditorTabContextMenuAdapter> | undefined {
	return adapters.get(typeId);
}
