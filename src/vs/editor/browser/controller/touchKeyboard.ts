/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';

/** Keep the software keyboard dismissed while a phone user browses a code editor. */
export class TouchKeyboard extends Disposable {
	private static readonly dragThreshold = 8;
	private static readonly keyboardResizeThreshold = 110;
	private minimumEditingHeight: number | undefined;
	private fullHeight: number;
	private readOnly = false;

	constructor(private readonly inputs: readonly HTMLElement[], private readonly viewport: VisualViewport) {
		super();
		this.fullHeight = viewport.height;
		let width = viewport.width;
		let scale = viewport.scale;
		this._register(addDisposableListener(viewport, 'resize', () => {
			if (viewport.width !== width || viewport.scale !== scale) {
				// A rotation or zoom invalidates the keyboard height measurements.
				width = viewport.width;
				scale = viewport.scale;
				this.fullHeight = viewport.height;
				this.minimumEditingHeight = undefined;
				return;
			}
			this.fullHeight = Math.max(this.fullHeight, viewport.height);
			if (this.minimumEditingHeight === undefined) {
				return;
			}
			this.minimumEditingHeight = Math.min(this.minimumEditingHeight, viewport.height);
			// The first tap may already be at keyboard height if focus came from Find.
			if (viewport.height - this.minimumEditingHeight > TouchKeyboard.keyboardResizeThreshold && this.fullHeight - viewport.height < 65) {
				this.blurInputs();
			}
		}));
		for (const input of inputs) {
			this._register(addDisposableListener(input, 'blur', e => {
				if (!inputs.some(node => node === e.relatedTarget)) {
					this.minimumEditingHeight = undefined;
				}
			}));
		}
		this._register(toDisposable(() => this.setReadOnly(false)));
	}

	public setReadOnly(readOnly: boolean): void {
		if (this.readOnly === readOnly) {
			return;
		}
		this.readOnly = readOnly;
		this.minimumEditingHeight = undefined;
		for (const input of this.inputs) {
			if (readOnly) {
				input.inputMode = 'none';
			} else {
				input.removeAttribute('inputmode');
			}
		}
	}

	public onScroll(maxTravel: number): void {
		if (!this.readOnly && this.minimumEditingHeight === undefined && maxTravel >= TouchKeyboard.dragThreshold &&
			this.fullHeight - this.viewport.height < TouchKeyboard.keyboardResizeThreshold) {
			this.blurInputs();
		}
	}

	private blurInputs(): void {
		this.minimumEditingHeight = undefined;
		for (const input of this.inputs) {
			input.blur();
		}
	}

	public allowTap(maxTravel: number): boolean {
		if (maxTravel >= TouchKeyboard.dragThreshold) {
			this.onScroll(maxTravel);
			return false;
		}
		if (!this.readOnly) {
			this.minimumEditingHeight ??= this.viewport.height;
		}
		return true;
	}
}
