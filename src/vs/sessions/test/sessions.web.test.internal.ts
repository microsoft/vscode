/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Test entry point for the Sessions workbench with mock services.
// Mirrors sessions.web.main.internal.ts but uses TestSessionsBrowserMain.

import '../sessions.web.main.js';
import './web.test.terminal.js';
import { create as createTestWorkbench } from './web.test.factory.js';
import { DesktopWorkbench } from '../browser/desktopWorkbench.js';
import { connectNotificationsActivityBar } from '../browser/notificationsActivityBar.contribution.js';
import { IWorkbenchConstructionOptions } from '../../workbench/browser/web.api.js';
import { URI } from '../../base/common/uri.js';
import { Event, Emitter } from '../../base/common/event.js';
import { Disposable } from '../../base/common/lifecycle.js';
import { LogLevel } from '../../platform/log/common/log.js';

function create(domElement: HTMLElement, options: IWorkbenchConstructionOptions) {
	return createTestWorkbench(domElement, options, (parent, workbenchOptions, serviceCollection, logService) =>
		new DesktopWorkbench(parent, { ...workbenchOptions, connectNotificationsActivityBar }, serviceCollection, logService));
}

export {
	create,
	URI,
	Event,
	Emitter,
	Disposable,
	LogLevel,
};
