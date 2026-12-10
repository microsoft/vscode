/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../base/browser/dom.js';
import { ISerializableView } from '../../../base/browser/ui/grid/grid.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { WINDOW_STACKS_SETTING } from '../../../platform/window/common/windowStacks.js';
import { WINDOW_STACK_BAR_WIDTH, WindowStackBar } from '../../../workbench/browser/parts/windowStackBar/windowStackBar.js';

/**
 * The first column of the Agents window's content row, below the title bar, which shows the bar of the window stack of
 * the window while it is in one (see `window.stackWindows`). Editor windows show the same bar at the same place, over
 * the top of their activity bar, so that the bar stays in place when the stack switches windows.
 */
export class WindowStackBarColumn extends Disposable implements ISerializableView {

	static readonly ID = 'workbench.parts.windowStackBarColumn';

	readonly element = $('.window-stack-bar-column');

	readonly minimumWidth = WINDOW_STACK_BAR_WIDTH;
	readonly maximumWidth = WINDOW_STACK_BAR_WIDTH;
	readonly minimumHeight = 0;
	readonly maximumHeight = Number.POSITIVE_INFINITY;

	readonly onDidChange = Event.None;

	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	/** Fires when the window joins or leaves a window stack, which shows or hides the column. */
	readonly onDidChangeVisibility = this._onDidChangeVisibility.event;

	/** Only while window stacks are on, so that windows without them never ask for their stack. */
	private bar: WindowStackBar | undefined;
	private readonly barDisposables = this._register(new MutableDisposable<DisposableStore>());

	private _visible = false;
	get visible(): boolean { return this._visible; }

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
		super();

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(WINDOW_STACKS_SETTING)) {
				this.updateBar();
			}
		}));
		this.updateBar();
	}

	private updateBar(): void {
		const enabled = this.configurationService.getValue<boolean>(WINDOW_STACKS_SETTING) === true;
		if (enabled && !this.bar) {
			const disposables = this.barDisposables.value = new DisposableStore();
			const bar = this.bar = disposables.add(this.instantiationService.createInstance(WindowStackBar, { overlay: false, separator: false }));
			append(this.element, bar.element);
			disposables.add(bar.onDidChangeHeight(() => this.updateVisibility()));
		} else if (!enabled && this.bar) {
			this.bar = undefined;
			this.barDisposables.clear();
		}

		this.updateVisibility();
	}

	private updateVisibility(): void {
		const visible = !!this.bar && this.bar.height > 0;
		if (visible !== this._visible) {
			this._visible = visible;
			this._onDidChangeVisibility.fire(visible);
		}
	}

	layout(width: number, height: number): void {
		// The bar has the height of its items
	}

	toJSON(): object {
		return { type: WindowStackBarColumn.ID };
	}
}
