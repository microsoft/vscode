/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../base/common/errors.js';
import { isNative } from '../../../../base/common/platform.js';
import { arcDiffTreatment } from '../../../../platform/telemetry/common/arcDiffExperiment.js';
import { IWorkbenchAssignmentService } from './assignmentService.js';

// Pin the same decision for the window, including the value forwarded to its local agent host.
const assignments = new WeakMap<IWorkbenchAssignmentService, Promise<boolean | undefined>>();

export function getArcDiffAssignment(service: IWorkbenchAssignmentService): Promise<boolean | undefined> {
	if (!isNative) {
		return Promise.resolve(undefined);
	}
	let assignment = assignments.get(service);
	if (!assignment) {
		assignment = service.getTreatmentWithAssignment<boolean>(arcDiffTreatment).then(async ({ value, hasAssignment }) => typeof value === 'boolean' && await hasAssignment ? value : undefined).catch(error => {
			onUnexpectedError(error);
			return undefined;
		});
		assignments.set(service, assignment);
	}
	return assignment;
}
