/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';

/** Keep the software keyboard dismissed while a phone user browses a code editor. */
export class TouchKeyboard extends Disposable {
	private tapHeight = 0;
	private tapWidth = 0;
	private sawKeyboard = false;

	constructor(private readonly inputs: readonly HTMLElement[], private readonly viewport: VisualViewport) {
		super();
		const document = inputs[0].ownerDocument;
		this.browse();
		this._register(addDisposableListener(viewport, 'resize', () => {
			if (!this.tapHeight) {
				return;
			}
			// Browser chrome can resize the viewport too. Wait for a keyboard-sized
			// contraction followed by recovery before returning to browse mode.
			const loss = this.tapHeight - viewport.height;
			if (Math.abs(viewport.width - this.tapWidth) > 50 || (this.sawKeyboard && loss < 65)) {
				this.browse();
			} else if (loss > 110) {
				this.sawKeyboard = true;
			}
		}));
		this._register(addDisposableListener(document, 'visibilitychange', () => {
			if (document.hidden) {
				this.browse();
			}
		}));
		// Restore native tab navigation and pointer focus for physical input devices.
		this._register(addDisposableListener(document, 'keydown', e => {
			if (e.key === 'Tab') {
				this.enableInput();
			}
		}, true));
		this._register(addDisposableListener(document, 'pointerdown', e => {
			if (e.pointerType !== 'touch') {
				this.enableInput();
			} else if (!this.tapHeight) {
				this.browse();
			}
		}, true));
		this._register(toDisposable(() => this.enableInput()));
	}

	private browse(): void {
		this.tapHeight = 0;
		this.sawKeyboard = false;
		for (const input of this.inputs) {
			input.inert = true;
			input.blur();
		}
	}

	private enableInput(): void {
		for (const input of this.inputs) {
			input.inert = false;
		}
	}

	public allowTap(maxTravel: number, readOnly: boolean): boolean {
		if (maxTravel >= 8) {
			return false;
		}
		if (readOnly) {
			this.browse();
		} else if (!this.tapHeight) {
			this.tapHeight = this.viewport.height;
			this.tapWidth = this.viewport.width;
			this.enableInput();
		}
		return true;
	}
}
