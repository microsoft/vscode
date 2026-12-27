/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ISandboxDependencyInstallResult } from '../../../../../../platform/sandbox/common/terminalSandboxService.js';

export const IAgentHostSandboxRepairService = createDecorator<IAgentHostSandboxRepairService>('agentHostSandboxRepairService');

/**
 * Runs the commands of the sandbox warning's Repair action. Repair installs packages in a
 * terminal the user can type a password into, so a window without terminals registers an
 * implementation that returns no runner, and the warning then does not offer Repair.
 */
export interface IAgentHostSandboxRepairService {
	readonly _serviceBrand: undefined;

	/** Returns a runner for one sandbox warning, or `undefined` when this window cannot show a terminal. */
	createCommandRunner(): IAgentHostSandboxRepairCommandRunner | undefined;
}

export interface IAgentHostSandboxRepairCommandRunner {
	/**
	 * Runs a command built by the agent host's runtime in a terminal on that host's machine,
	 * then shows and focuses the terminal for any `sudo` password prompt. Commands on the
	 * same host share one terminal, so `sudo` asks for the password once.
	 * @param cwd Where a new terminal starts, in this window's URI space.
	 */
	run(host: IAgentConnection, argv: readonly string[], cwd: URI | undefined, token: CancellationToken): Promise<ISandboxDependencyInstallResult>;

	/** Runs the next command in a new terminal, for when the previous command may still be running. */
	releaseTerminal(): void;
}
