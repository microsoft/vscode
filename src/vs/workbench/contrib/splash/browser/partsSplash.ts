/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onDidChangeFullscreen, isFullscreen } from '../../../../base/browser/browser.js';
import * as dom from '../../../../base/browser/dom.js';
import { Color } from '../../../../base/common/color.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { editorBackground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { getThemeTypeSelector, IPartsSplashPartBounds } from '../../../../platform/theme/common/themeService.js';
import { DEFAULT_EDITOR_MIN_DIMENSIONS } from '../../../browser/parts/editor/editor.js';
import * as themes from '../../../common/theme.js';
import { IWorkbenchLayoutService, LayoutSettings, Parts, Position } from '../../../services/layout/browser/layoutService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import * as perf from '../../../../base/common/performance.js';
import { assertReturnsDefined } from '../../../../base/common/types.js';
import { ISplashStorageService } from './splash.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { TitleBarSetting } from '../../../../platform/window/common/window.js';
import { IWorkbenchThemeService } from '../../../services/themes/common/workbenchThemeService.js';
import { ISizeService } from '../../../../platform/theme/common/sizeService.js';
import { activityBarCornerRadius, secondarySideBarCornerRadius, editorAreaCornerRadius, toolsPanelCornerRadius, primarySideBarCornerRadius } from '../../../../platform/theme/common/sizeRegistry.js';

export class PartsSplash {

	static readonly ID = 'workbench.contrib.partsSplash';

	private static readonly _splashElementId = 'monaco-parts-splash';

	private readonly _disposables = new DisposableStore();

	private _didChangeTitleBarStyle?: boolean;

	constructor(
		@IWorkbenchThemeService private readonly _themeService: IWorkbenchThemeService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IConfigurationService private readonly _configService: IConfigurationService,
		@ISplashStorageService private readonly _partSplashService: ISplashStorageService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ISizeService private readonly _sizeService: ISizeService,
	) {
		Event.once(_layoutService.onDidLayoutMainContainer)(() => {
			this._removePartsSplash();
			perf.mark('code/didRemovePartsSplash');
		}, undefined, this._disposables);

		const lastIdleSchedule = this._disposables.add(new MutableDisposable());
		const savePartsSplashSoon = () => {
			lastIdleSchedule.value = dom.runWhenWindowIdle(mainWindow, () => this._savePartsSplash(), 2500);
		};
		lifecycleService.when(LifecyclePhase.Restored).then(() => {
			Event.any(Event.filter(onDidChangeFullscreen, windowId => windowId === mainWindow.vscodeWindowId), editorGroupsService.mainPart.onDidLayout, _themeService.onDidColorThemeChange, _sizeService.onDidChangeSizes)(savePartsSplashSoon, undefined, this._disposables);
			savePartsSplashSoon();
		});

		_configService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(TitleBarSetting.TITLE_BAR_STYLE)) {
				this._didChangeTitleBarStyle = true;
				this._savePartsSplash();
			} else if (e.affectsConfiguration('workbench.sideBar.location') || e.affectsConfiguration(LayoutSettings.SECONDARY_SIDE_BAR_LOCATION)) {
				this._savePartsSplash();
			}
		}, this, this._disposables);
	}

	dispose(): void {
		this._disposables.dispose();
	}

	private _savePartsSplash() {
		const theme = this._themeService.getBaseColorTheme();
		const modernUIShellBackground = theme.getColor(themes.MODERN_UI_SHELL_BACKGROUND);
		const modernUIInactiveShellBackground = theme.getColor(themes.MODERN_UI_INACTIVE_SHELL_BACKGROUND);

		this._partSplashService.saveWindowSplash({
			zoomLevel: this._configService.getValue<undefined>('window.zoomLevel'),
			baseTheme: getThemeTypeSelector(theme.type),
			colorInfo: {
				foreground: theme.getColor(foreground)?.toString(),
				background: Color.Format.CSS.formatHex(theme.getColor(editorBackground) || themes.WORKBENCH_BACKGROUND(theme)),
				editorBackground: theme.getColor(editorBackground)?.toString(),
				titleBarBackground: theme.getColor(themes.TITLE_BAR_ACTIVE_BACKGROUND)?.makeOpaque(themes.WORKBENCH_BACKGROUND(theme)).toString(),
				titleBarInactiveBackground: theme.getColor(themes.TITLE_BAR_INACTIVE_BACKGROUND)?.makeOpaque(themes.WORKBENCH_BACKGROUND(theme)).toString(),
				titleBarBorder: theme.getColor(themes.TITLE_BAR_BORDER)?.toString(),
				activityBarBackground: theme.getColor(themes.ACTIVITY_BAR_BACKGROUND)?.toString(),
				activityBarBorder: theme.getColor(themes.ACTIVITY_BAR_BORDER)?.toString(),
				modernActivityBarBackground: theme.getColor(themes.MODERN_ACTIVITY_BAR_BACKGROUND)?.toString(),
				modernActivityBarInactiveBackground: theme.getColor(themes.MODERN_ACTIVITY_BAR_INACTIVE_BACKGROUND)?.toString(),
				modernActivityBarBorder: theme.getColor(themes.MODERN_ACTIVITY_BAR_BORDER)?.toString(),
				modernPanelBorder: theme.getColor(themes.MODERN_PANEL_BORDER)?.toString(),
				modernUIShellBackground: modernUIShellBackground?.makeOpaque(themes.WORKBENCH_BACKGROUND(theme)).toString(),
				modernUIInactiveShellBackground: modernUIInactiveShellBackground?.makeOpaque(themes.WORKBENCH_BACKGROUND(theme)).toString(),
				sideBarBackground: theme.getColor(themes.SIDE_BAR_BACKGROUND)?.toString(),
				sideBarBorder: theme.getColor(themes.SIDE_BAR_BORDER)?.toString(),
				panelBackground: theme.getColor(themes.PANEL_BACKGROUND)?.toString(),
				editorGroupBorder: theme.getColor(themes.EDITOR_GROUP_BORDER)?.toString(),
				editorBorder: theme.getColor(themes.EDITOR_BORDER)?.toString(),
				surfaceBackground: theme.getColor(themes.SURFACE_BACKGROUND)?.toString(),
				surfaceBorder: theme.getColor(themes.SURFACE_BORDER)?.toString(),
				agentsPanelBackground: theme.getColor('agentsPanel.background')?.toString(),
				agentsPanelBorder: theme.getColor('agentsPanel.border')?.toString(),
				statusBarBackground: theme.getColor(themes.STATUS_BAR_BACKGROUND)?.toString(),
				statusBarInactiveBackground: theme.getColor(themes.STATUS_BAR_INACTIVE_BACKGROUND)?.toString(),
				statusBarBorder: theme.getColor(themes.STATUS_BAR_BORDER)?.toString(),
				statusBarNoFolderBackground: theme.getColor(themes.STATUS_BAR_NO_FOLDER_BACKGROUND)?.toString(),
				windowBorder: theme.getColor(themes.WINDOW_ACTIVE_BORDER)?.toString() ?? theme.getColor(themes.WINDOW_INACTIVE_BORDER)?.toString()
			},
			layoutInfo: !this._shouldSaveLayoutInfo() ? undefined : {
				sideBarSide: this._layoutService.getSideBarPosition() === Position.RIGHT ? 'right' : 'left',
				auxiliaryBarSide: this._layoutService.getAuxiliaryBarPosition() === Position.RIGHT ? 'right' : 'left',
				editorPartMinWidth: DEFAULT_EDITOR_MIN_DIMENSIONS.width,
				titleBarHeight: this._layoutService.isVisible(Parts.TITLEBAR_PART, mainWindow) ? dom.getTotalHeight(assertReturnsDefined(this._layoutService.getContainer(mainWindow, Parts.TITLEBAR_PART))) : 0,
				activityBarWidth: this._layoutService.isVisible(Parts.ACTIVITYBAR_PART) ? dom.getTotalWidth(assertReturnsDefined(this._layoutService.getContainer(mainWindow, Parts.ACTIVITYBAR_PART))) : 0,
				sideBarWidth: this._layoutService.isVisible(Parts.SIDEBAR_PART) ? dom.getTotalWidth(assertReturnsDefined(this._layoutService.getContainer(mainWindow, Parts.SIDEBAR_PART))) : 0,
				auxiliaryBarWidth: this._layoutService.isAuxiliaryBarMaximized() ? Number.MAX_SAFE_INTEGER /* marker for maximized state */ : this._layoutService.isVisible(Parts.AUXILIARYBAR_PART) ? dom.getTotalWidth(assertReturnsDefined(this._layoutService.getContainer(mainWindow, Parts.AUXILIARYBAR_PART))) : 0,
				statusBarHeight: this._layoutService.isVisible(Parts.STATUSBAR_PART, mainWindow) ? dom.getTotalHeight(assertReturnsDefined(this._layoutService.getContainer(mainWindow, Parts.STATUSBAR_PART))) : 0,
				windowBorder: this._layoutService.hasMainWindowBorder(),
				windowBorderRadius: this._layoutService.getMainWindowBorderRadius(),
				modernUI: this._layoutService.isFloatingPanelsEnabled(),
				modernUICompact: this._layoutService.isModernUICompact(),
				panelSpacing: this._layoutService.getPanelSpacing(),
				partBounds: this._layoutService.isFloatingPanelsEnabled() ? {
					activityBar: this._getPartBounds(Parts.ACTIVITYBAR_PART),
					sideBar: this._getPartBounds(Parts.SIDEBAR_PART),
					auxiliaryBar: this._getPartBounds(Parts.AUXILIARYBAR_PART),
					panel: this._getPartBounds(Parts.PANEL_PART),
					editor: this._getPartBounds(Parts.EDITOR_PART)
				} : undefined
			}
		});
	}

	private _getPartBounds(part: Parts.ACTIVITYBAR_PART | Parts.SIDEBAR_PART | Parts.AUXILIARYBAR_PART | Parts.PANEL_PART | Parts.EDITOR_PART): IPartsSplashPartBounds | undefined {
		if (part === Parts.EDITOR_PART) {
			if (!this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				return undefined;
			}
		} else if (!this._layoutService.isVisible(part)) {
			return undefined;
		}

		const container = assertReturnsDefined(this._layoutService.getContainer(mainWindow, part));
		const position = dom.getDomNodePagePosition(container);
		const classPrefix = part === Parts.EDITOR_PART ? 'floating-editor' : 'floating-part';
		const activityBarOnLeft = this._layoutService.getSideBarPosition() === Position.LEFT;
		const radiusToken = {
			[Parts.ACTIVITYBAR_PART]: activityBarCornerRadius,
			[Parts.SIDEBAR_PART]: primarySideBarCornerRadius,
			[Parts.AUXILIARYBAR_PART]: secondarySideBarCornerRadius,
			[Parts.PANEL_PART]: toolsPanelCornerRadius,
			[Parts.EDITOR_PART]: editorAreaCornerRadius,
		}[part];
		return {
			top: position.top,
			left: position.left,
			width: position.width,
			height: position.height,
			cornerRadius: this._sizeService.getSize(radiusToken, this._themeService.getColorTheme())?.value,
			outerEdges: part === Parts.ACTIVITYBAR_PART ? {
				left: activityBarOnLeft,
				right: !activityBarOnLeft,
				top: true,
				bottom: true,
			} : {
				left: container.classList.contains(`${classPrefix}-outer-left`),
				right: container.classList.contains(`${classPrefix}-outer-right`),
				top: container.classList.contains(`${classPrefix}-outer-top`),
				bottom: container.classList.contains(`${classPrefix}-outer-bottom`),
			}
		};
	}

	private _shouldSaveLayoutInfo(): boolean {
		return !isFullscreen(mainWindow) && !this._environmentService.isExtensionDevelopment && !this._didChangeTitleBarStyle;
	}

	private _removePartsSplash(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const element = mainWindow.document.getElementById(PartsSplash._splashElementId);
		if (element) {
			element.style.display = 'none';
		}

		// remove initial colors
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const defaultStyles = mainWindow.document.head.getElementsByClassName('initialShellColors');
		defaultStyles[0]?.remove();
	}
}
