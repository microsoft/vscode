/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAiToolUsageService } from '../common/aiToolUsage.js';
import { AgentHostSessionCollector, LaunchEnvironmentCollector } from './aiToolUsageCollectors.js';

class AiToolUsageDesktopCollectorsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.aiToolUsageDesktopCollectors';

	constructor(
		@IAiToolUsageService aiToolUsageService: IAiToolUsageService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(aiToolUsageService.registerSnapshotCollector(new LaunchEnvironmentCollector()));
		this._register(aiToolUsageService.registerSnapshotCollector(instantiationService.createInstance(AgentHostSessionCollector)));
	}
}

registerWorkbenchContribution2(AiToolUsageDesktopCollectorsContribution.ID, AiToolUsageDesktopCollectorsContribution, WorkbenchPhase.Eventually);
