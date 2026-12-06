/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentHostSandboxRepairCommandRunner, IAgentHostSandboxRepairService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostSandboxRepairService.js';

/**
 * Phone implementation of {@link IAgentHostSandboxRepairService}.
 *
 * Repair installs packages in a terminal the user types a password into, and the phone
 * has no terminal. Returning no runner keeps the sandbox warning and its other actions
 * on the phone, without its Repair action.
 */
export class MobileAgentHostSandboxRepairService implements IAgentHostSandboxRepairService {
	declare readonly _serviceBrand: undefined;

	createCommandRunner(): IAgentHostSandboxRepairCommandRunner | undefined {
		return undefined;
	}
}
