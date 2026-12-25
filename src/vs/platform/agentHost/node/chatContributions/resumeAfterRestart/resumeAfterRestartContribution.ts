/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { IAgentHostChatContribution, IAgentHostChatContributionContext, IAgentHostWillShutdownEvent } from '../../../common/agentHostChatContributionsService.js';
import { IAgentHostResumeAfterRestart } from './resumeAfterRestartService.js';

/**
 * Records the chats working as the host begins a graceful shutdown, before providers stop and end their turns, so the
 * next host continues them (see {@link IAgentHostResumeAfterRestart}).
 */
export class ResumeAfterRestartContribution extends Disposable implements IAgentHostChatContribution {

	static readonly id = 'resumeAfterRestart';
	readonly order = 950;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentHostResumeAfterRestart private readonly _resumeAfterRestart: IAgentHostResumeAfterRestart,
	) {
		super();
	}

	onWillShutdown(event: IAgentHostWillShutdownEvent): void {
		this._resumeAfterRestart.recordWorkingChats(event.restart);
	}
}
