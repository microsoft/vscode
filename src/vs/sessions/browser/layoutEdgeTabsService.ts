/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../base/common/observable.js';
import { InstantiationType, registerSingleton } from '../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../platform/instantiation/common/instantiation.js';

export const ILayoutEdgeTabsService = createDecorator<ILayoutEdgeTabsService>('sessionsLayoutEdgeTabsService');

/**
 * The pointer as content that runs in a frame of its own reports it: its position in screen coordinates, and whether a
 * mouse button is held.
 */
export interface IEmbeddedContentPointer {
	readonly screenX: number;
	readonly screenY: number;
	readonly pressed: boolean;
}

/**
 * Lets the components of the window help the layout edge tabs on the boundaries of the chat: keep clear of the controls
 * at the edges of the chat, and follow the pointer over content that reports no pointer events to the window.
 */
export interface ILayoutEdgeTabsService {
	readonly _serviceBrand: undefined;

	/** The elements that the tabs keep clear of. */
	readonly keptClear: IObservable<ReadonlySet<HTMLElement>>;

	/**
	 * Keeps the tabs clear of `element` until the returned disposable is disposed. A tab that it overlaps moves along
	 * its boundary, below it or above it. The tabs follow changes to the size of `element` and of its parent, which
	 * positions it.
	 */
	keepClearOf(element: HTMLElement): IDisposable;

	/** Fires as the pointer moves over content in the main window that reports no pointer events to it, such as a webview. */
	readonly onDidMovePointerOverEmbeddedContent: Event<IEmbeddedContentPointer>;

	/** Reports that the pointer moved over content in the main window that reports no pointer events to it. */
	movePointerOverEmbeddedContent(pointer: IEmbeddedContentPointer): void;
}

export class LayoutEdgeTabsService extends Disposable implements ILayoutEdgeTabsService {
	declare readonly _serviceBrand: undefined;

	private readonly _keptClear = observableValue<ReadonlySet<HTMLElement>>(this, new Set());
	readonly keptClear: IObservable<ReadonlySet<HTMLElement>> = this._keptClear;

	private readonly _onDidMovePointerOverEmbeddedContent = this._register(new Emitter<IEmbeddedContentPointer>());
	readonly onDidMovePointerOverEmbeddedContent: Event<IEmbeddedContentPointer> = this._onDidMovePointerOverEmbeddedContent.event;

	keepClearOf(element: HTMLElement): IDisposable {
		this._keptClear.set(new Set([...this._keptClear.get(), element]), undefined);
		return toDisposable(() => {
			const keptClear = new Set(this._keptClear.get());
			keptClear.delete(element);
			this._keptClear.set(keptClear, undefined);
		});
	}

	movePointerOverEmbeddedContent(pointer: IEmbeddedContentPointer): void {
		this._onDidMovePointerOverEmbeddedContent.fire(pointer);
	}
}

registerSingleton(ILayoutEdgeTabsService, LayoutEdgeTabsService, InstantiationType.Delayed);
