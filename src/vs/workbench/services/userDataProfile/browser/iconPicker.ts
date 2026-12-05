/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dimension, DisposableResizeObserver, getWindow } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { getIconRegistry } from '../../../../platform/theme/common/iconRegistry.js';
import { WorkbenchIconSelectBox } from './iconSelectBox.js';
import './iconPicker.css';

/** Marks the container whose quick input shows the icon picker. */
const ICON_PICKER_VISIBLE_CLASS = 'icon-picker-visible';

/**
 * The icons that can be picked: the registered icons with a glyph of their own, each glyph once. Read it each time a
 * picker opens, so that icons registered meanwhile are offered too.
 */
export function getPickableIcons(): ThemeIcon[] {
	const characters = new Set<string>();
	return getIconRegistry().getIcons().filter(icon => {
		if (icon.id === 'blank' || ThemeIcon.isThemeIcon(icon.defaults) || characters.has(icon.defaults.fontCharacter)) {
			return false;
		}
		characters.add(icon.defaults.fontCharacter);
		return true;
	});
}

export class IconPicker extends Disposable {
	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@ILayoutService private readonly layoutService: ILayoutService,
	) {
		super();
	}

	/** Returns `null` for reset and `undefined` for cancellation. */
	async pickIcons(title = localize('changeIcon', "Change icon")): Promise<ThemeIcon | null | undefined> {
		const disposables = this._register(new DisposableStore());
		try {
			const picker = disposables.add(this.quickInputService.createQuickWidget());
			const grid = disposables.add(this.instantiationService.createInstance(WorkbenchIconSelectBox, {
				icons: getPickableIcons(),
				inputBoxStyles: defaultInputBoxStyles,
				showIconInfo: true,
				showResetButton: true,
			}));
			picker.title = title;
			picker.widget = grid.domNode;
			return await new Promise<ThemeIcon | null | undefined>(resolve => {
				let settled = false;
				const complete = (result: ThemeIcon | null | undefined) => {
					if (!settled) {
						settled = true;
						resolve(result);
					}
				};
				disposables.add(picker.onDidHide(() => complete(undefined)));
				disposables.add(grid.onDidSelect(icon => complete(icon)));
				disposables.add(grid.onDidReset(() => complete(null)));
				disposables.add(grid.onDidCancel(() => picker.hide()));
				const host = this.layoutService.activeContainer;
				host.classList.add(ICON_PICKER_VISIBLE_CLASS);
				disposables.add(toDisposable(() => host.classList.remove(ICON_PICKER_VISIBLE_CLASS)));
				picker.show();
				const container = grid.domNode.parentElement;
				if (!container) {
					throw new Error('The icon picker must be attached before layout');
				}
				let width = 0;
				const layout = () => {
					const containerWidth = container.clientWidth;
					if (containerWidth > 0 && containerWidth !== width) {
						width = containerWidth;
						grid.layout(new Dimension(width, 300));
					}
				};
				const observer = disposables.add(new DisposableResizeObserver('IconPicker.layout', layout, getWindow(container)));
				disposables.add(observer.observe(container));
				layout();
				grid.focus();
			});
		} finally {
			this._store.delete(disposables);
		}
	}
}
