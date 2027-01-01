/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getClientArea } from '../../base/browser/dom.js';
import { mainWindow } from '../../base/browser/window.js';
import { isMobile, isWeb } from '../../base/common/platform.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { ILogService } from '../../platform/log/common/log.js';
import { MobileWorkbench } from './mobileWorkbench.js';
import { DesktopWorkbench } from './desktopWorkbench.js';
import { connectNotificationsActivityBar } from './notificationsActivityBar.contribution.js';
import { IWorkbenchOptions, Workbench } from './workbench.js';
import { AgentWorkbenchLayout } from '../../workbench/services/sessions/browser/sessionsHostLayoutService.js';

export function getSessionsWorkbenchLayout(viewportWidth: number, platform = { isWeb, isMobile }): AgentWorkbenchLayout {
	return platform.isWeb && platform.isMobile && viewportWidth < 640 ? AgentWorkbenchLayout.Mobile : AgentWorkbenchLayout.Desktop;
}

/** Entry-owned workbench construction, sharing the browser bootstrap. */
export type SessionsWorkbenchFactory = (parent: HTMLElement, options: IWorkbenchOptions | undefined, serviceCollection: ServiceCollection, logService: ILogService) => Workbench;

/**
 * Creates the Agents window workbench. Non-phone windows always use the
 * desktop variant; phones use the dedicated mobile workbench.
 */
export function createSessionsWorkbench(parent: HTMLElement, options: IWorkbenchOptions | undefined, serviceCollection: ServiceCollection, logService: ILogService): Workbench {
	const layout = getSessionsWorkbenchLayout(getClientArea(mainWindow.document.body).width);
	const workbenchOptions = { ...options, connectNotificationsActivityBar };
	return layout === AgentWorkbenchLayout.Mobile
		? new MobileWorkbench(parent, workbenchOptions, serviceCollection, logService)
		: new DesktopWorkbench(parent, workbenchOptions, serviceCollection, logService);
}
