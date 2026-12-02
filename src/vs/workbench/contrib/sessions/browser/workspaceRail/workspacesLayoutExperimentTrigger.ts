/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { observableSessionWorkspacesEnabled, SESSIONS_WORKSPACES_LAYOUT_SETTING } from '../../common/sessionConfig.js';

/**
 * Reports where the layouts of {@link SESSIONS_WORKSPACES_LAYOUT_SETTING} differ: in a window that offers workspaces,
 * whichever layout it shows them in. One layout shows the rail there, with Home and Add Workspace also before the window
 * has a workspace, and the other does not.
 */
export class SessionWorkspacesLayoutExperimentTrigger extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionWorkspacesLayoutExperimentTrigger';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IProductService productService: IProductService,
		@ITelemetryService telemetryService: ITelemetryService,
	) {
		super();
		const workspacesEnabled = observableSessionWorkspacesEnabled(configurationService, productService);
		this._register(autorun(reader => {
			if (workspacesEnabled.read(reader)) {
				logSettingExperimentTrigger(telemetryService, SESSIONS_WORKSPACES_LAYOUT_SETTING);
			}
		}));
	}
}
