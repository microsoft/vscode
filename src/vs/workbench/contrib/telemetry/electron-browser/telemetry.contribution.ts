/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchAssignmentService } from '../../../services/assignment/common/assignmentService.js';

/**
 * Tells the main process the experiment assignment context this window puts on its telemetry,
 * so that main-process events about the window, such as window and extension host crashes,
 * are attributed to the same experiments as the window's own events.
 */
export class WindowAssignmentContextContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.windowAssignmentContext';

	private request = 0;
	private sentAssignmentContext: string | undefined;

	constructor(
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this._register(this.assignmentService.onDidRefetchAssignments(() => this.update()));
		this.update();
	}

	private update(): void {
		this.doUpdate().catch(error => this.logService.error('Failed to send the window assignment context to the main process', error));
	}

	private async doUpdate(): Promise<void> {
		const request = ++this.request;
		const experiments = await this.assignmentService.getCurrentExperiments();
		if (request !== this.request || experiments === undefined) {
			return;
		}

		const assignmentContext = experiments.join(';');
		if (assignmentContext === this.sentAssignmentContext) {
			return;
		}

		this.sentAssignmentContext = assignmentContext;
		await this.nativeHostService.setWindowAssignmentContext(assignmentContext);
	}
}

registerWorkbenchContribution2(WindowAssignmentContextContribution.ID, WindowAssignmentContextContribution, WorkbenchPhase.BlockRestore);
