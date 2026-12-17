/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { ISandboxDependencyInstallResult, ITerminalSandboxService } from '../../../../../../platform/sandbox/common/terminalSandboxService.js';
import { IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { ITerminalInstance, ITerminalService } from '../../../../terminal/browser/terminal.js';
import { IAgentHostSandboxRepairCommandRunner, IAgentHostSandboxRepairService } from './agentHostSandboxRepairService.js';

/** Runs Repair's commands in an integrated terminal or an agent host terminal. */
export class TerminalAgentHostSandboxRepairService implements IAgentHostSandboxRepairService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@ITerminalSandboxService private readonly _terminalSandboxService: ITerminalSandboxService,
		@IAgentHostTerminalService private readonly _agentHostTerminalService: IAgentHostTerminalService,
	) { }

	createCommandRunner(): IAgentHostSandboxRepairCommandRunner {
		/** The terminal the commands run in, reused so `sudo` asks for the password once. */
		let terminal: { readonly host: IAgentConnection; readonly instance: ITerminalInstance } | undefined;
		const getTerminal = async (host: IAgentConnection, cwd: URI | undefined) => {
			if (terminal && terminal.host === host && !terminal.instance.isDisposed) {
				return terminal.instance;
			}
			const instance = await this._createTerminal(host, cwd);
			terminal = { host, instance };
			return instance;
		};
		return {
			run: (host, argv, cwd, token) => this._run(argv, token, () => getTerminal(host, cwd)),
			releaseTerminal: () => { terminal = undefined; },
		};
	}

	private _run(argv: readonly string[], token: CancellationToken, getTerminal: () => Promise<ITerminalInstance>): Promise<ISandboxDependencyInstallResult> {
		// The sandbox warning explains the password prompt; a chat prompt would need an in-progress response.
		return this._terminalSandboxService.runSandboxCommand(argv, undefined, token, {
			// The command may stop at a `sudo` password prompt, so show the terminal it types into.
			createTerminal: async () => {
				const instance = await getTerminal();
				await this._focusTerminal(instance);
				return instance;
			},
			focusTerminal: terminal => this._focusTerminal(terminal as ITerminalInstance),
			onDidFinishCommand: terminal => this._agentHostTerminalService.onDidFinishCommand(terminal as ITerminalInstance),
		});
	}

	/**
	 * Opens the terminal on the agent host's machine. This window's own host uses an
	 * ordinary integrated terminal, which already runs on that machine (locally, or on
	 * the remote of a remote window). Any other host gets an agent host terminal.
	 */
	private async _createTerminal(connection: IAgentConnection, cwd: URI | undefined): Promise<ITerminalInstance> {
		if (connection === this._agentHostService && !isWeb) {
			return this._terminalService.createTerminal({ cwd });
		}
		return this._agentHostTerminalService.createTerminal(connection, {
			name: localize('agentHost.repairSandbox.terminalName', "Repair Sandbox"),
			cwd,
		});
	}

	private async _focusTerminal(instance: ITerminalInstance): Promise<void> {
		this._terminalService.setActiveInstance(instance);
		await this._terminalService.revealTerminal(instance, true);
		instance.focus();
	}
}
