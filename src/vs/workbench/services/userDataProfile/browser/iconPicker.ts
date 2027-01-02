/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dimension, DisposableResizeObserver, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { getIconRegistry, IconContribution, IconDefinition } from '../../../../platform/theme/common/iconRegistry.js';
import { IProductIconTheme } from '../../../../platform/theme/common/themeService.js';
import { WorkbenchIconSelectBox } from './iconSelectBox.js';
import './iconPicker.css';

/** Marks the container whose quick input shows the icon picker. */
const ICON_PICKER_VISIBLE_CLASS = 'icon-picker-visible';

// "Compact" names the layout density here, not the glyph size.
const excludedCodiconIds = new Set(Object.values(Codicon).map(icon => icon.id).filter(id => id !== Codicon.layoutDensityCompact.id && /(^|-)(?:small|compact)($|-)/.test(id)));
const excludedCodiconCharacters = new Set([...excludedCodiconIds].flatMap(id => {
	const defaults = getIconRegistry().getIcon(id)?.defaults;
	return defaults && !ThemeIcon.isThemeIcon(defaults) ? [defaults.fontCharacter] : [];
}));

function isExcludedGlyph(definition: IconDefinition): boolean {
	return !definition.font && excludedCodiconCharacters.has(definition.fontCharacter);
}

/** Resolves an exact icon name without reintroducing glyphs excluded from the picker. */
export function resolvePickableIcon(id: string, theme?: IProductIconTheme): ThemeIcon | undefined {
	const registry = getIconRegistry();
	const icon = registry.getIcon(id);
	if (id === 'blank' || excludedCodiconIds.has(id) || icon?.id !== id) {
		return undefined;
	}
	const themedDefinition = theme?.getIcon(icon);
	if (themedDefinition) {
		return !isExcludedGlyph(themedDefinition) ? icon : undefined;
	}
	const defaults = IconContribution.getDefinition(icon, registry);
	return defaults && !isExcludedGlyph(defaults) ? icon : undefined;
}

/**
 * Returns one icon per glyph, excluding small and compact variants. Read the registry each time the picker opens to include newly registered icons.
 */
export function getPickableIcons(): ThemeIcon[] {
	const characters = new Set<string>();
	return getIconRegistry().getIcons().filter(icon => {
		if (icon.id === 'blank' || ThemeIcon.isThemeIcon(icon.defaults) || isExcludedGlyph(icon.defaults)) {
			return false;
		}
		const character = icon.defaults.font ? `${icon.defaults.font.id}:${icon.defaults.fontCharacter}` : icon.defaults.fontCharacter;
		if (characters.has(character)) {
			return false;
		}
		characters.add(character);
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
				showResetAction: true,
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
