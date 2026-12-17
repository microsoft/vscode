/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { WebviewMouseActivity, webviewMouseActivityEvent } from '../../../../workbench/contrib/webview/common/webview.js';
import { ILayoutEdgeTabsService } from '../../../browser/layoutEdgeTabsService.js';

/**
 * Follows the pointer over the webviews of the main window for the layout edge tabs, as webviews report no pointer events
 * to the window, so that the area around a tab beside a webview in the side pane shows it too.
 */
export class LayoutEdgeTabsWebviewPointerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.layoutEdgeTabsWebviewPointer';

	constructor(
		@ILayoutEdgeTabsService layoutEdgeTabsService: ILayoutEdgeTabsService,
	) {
		super();

		this._register(addDisposableListener(mainWindow, webviewMouseActivityEvent, (e: Event) => {
			if (e instanceof mainWindow.CustomEvent) {
				const detail: Partial<WebviewMouseActivity> | null | undefined = e.detail;
				if (typeof detail?.screenX === 'number' && Number.isFinite(detail.screenX) && typeof detail.screenY === 'number' && Number.isFinite(detail.screenY)) {
					layoutEdgeTabsService.movePointerOverEmbeddedContent({ screenX: detail.screenX, screenY: detail.screenY });
				}
			}
		}));
	}
}
