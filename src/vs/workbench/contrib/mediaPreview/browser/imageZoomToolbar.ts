/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { ActionViewItem, IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Action, IAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { SELECT_IMAGE_ZOOM_LEVEL_COMMAND_ID } from '../common/mediaPreview.js';
import { getImageZoomLabel, ImageViewer } from './imageViewer.js';

/**
 * Shows the zoom level as text, and opens the zoom level picker when clicked.
 */
class ZoomLevelActionViewItem extends ActionViewItem {

	constructor(action: IAction, options: IActionViewItemOptions) {
		super(undefined, action, { ...options, icon: false, label: true });
	}

	protected override updateAriaLabel(): void {
		this.label?.setAttribute('aria-label', localize('imageZoomToolbar.zoomLevelAriaLabel', "Image Zoom: {0}, Select Zoom Level", this.action.label));
	}
}

/**
 * Floating toolbar that shows the zoom level of an {@link ImageViewer} and zooms it in, out and
 * to fit. It is enabled by default where the workbench has no status bar to show and change the
 * zoom, such as in the Agents window.
 */
export class ImageZoomToolbar extends Disposable {

	readonly element: HTMLElement;

	constructor(
		private readonly _viewer: ImageViewer,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService commandService: ICommandService,
	) {
		super();

		this.element = $('.image-zoom-toolbar');
		this._register(toDisposable(() => this.element.remove()));

		const zoomOut = this._register(new Action('imageZoomToolbar.zoomOut', localize('imageZoomToolbar.zoomOut', "Zoom Out"), ThemeIcon.asClassName(Codicon.zoomOut), true, async () => this._zoom(() => _viewer.zoomOut())));
		const zoomLevel = this._register(new Action('imageZoomToolbar.selectZoomLevel', '', undefined, true, () => commandService.executeCommand(SELECT_IMAGE_ZOOM_LEVEL_COMMAND_ID, _viewer)));
		zoomLevel.tooltip = localize('imageZoomToolbar.selectZoomLevel', "Select Zoom Level");
		const zoomIn = this._register(new Action('imageZoomToolbar.zoomIn', localize('imageZoomToolbar.zoomIn', "Zoom In"), ThemeIcon.asClassName(Codicon.zoomIn), true, async () => this._zoom(() => _viewer.zoomIn())));
		const zoomToFit = this._register(new Action('imageZoomToolbar.zoomToFit', localize('imageZoomToolbar.zoomToFit', "Zoom to Fit"), ThemeIcon.asClassName(Codicon.screenNormal), true, async () => this._zoom(() => _viewer.setScale('fit'))));

		const toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, this.element, {
			ariaLabel: localize('imageZoomToolbar.ariaLabel', "Image Zoom"),
			actionViewItemProvider: (action, options) => action === zoomLevel ? new ZoomLevelActionViewItem(action, options) : undefined,
		}));
		toolbar.setActions([zoomOut, zoomLevel, zoomIn, zoomToFit]);

		const update = () => {
			const scale = _viewer.scale;
			zoomLevel.label = getImageZoomLabel(scale);
			zoomToFit.enabled = scale !== 'fit';
		};
		this._register(_viewer.onDidChangeScale(update));
		update();
	}

	private _zoom(zoom: () => void): void {
		zoom();
		status(localize('imageZoomToolbar.zoomStatus', "Image Zoom: {0}", getImageZoomLabel(this._viewer.scale)));
	}
}
