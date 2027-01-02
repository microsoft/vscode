/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { IChatProgress, IChatToolInvocation, IChatToolInvocationSerialized, ToolConfirmKind } from '../../../common/chatService/chatService.js';
import { getToolInvocationSummary } from '../../../common/tools/toolInvocationSummary.js';

function needsInput(part: IChatProgress): boolean {
	const state = part.kind === 'toolInvocation' ? part.state.get().type : undefined;
	return state === IChatToolInvocation.StateKind.WaitingForConfirmation
		|| state === IChatToolInvocation.StateKind.WaitingForAuthentication
		|| state === IChatToolInvocation.StateKind.WaitingForPostApproval;
}

function endedUnsuccessfully(part: IChatToolInvocation | IChatToolInvocationSerialized): boolean {
	switch (getToolInvocationSummary(part)?.kind) {
		case 'blockedByHook':
		case 'denied':
		case 'failed':
		case 'skipped':
			return true;
	}
	const confirmation = IChatToolInvocation.executionConfirmedOrDenied(part)?.type;
	return confirmation === ToolConfirmKind.Denied || confirmation === ToolConfirmKind.Skipped || !!IChatToolInvocation.resultError(part);
}

export function isUnstartedSubagent(part: IChatProgress): boolean {
	if ((part.kind !== 'toolInvocation' && part.kind !== 'toolInvocationSerialized')
		|| part.subAgentInvocationId
		|| part.toolSpecificData?.kind !== 'subagent'
		|| part.toolSpecificData.hasStarted !== false) {
		return false;
	}
	return !needsInput(part) && !endedUnsuccessfully(part);
}

/** Publishes subagents when they start, end without starting, or become openable settled chats, without reserving earlier stream positions. */
export class AgentHostSubagentProgress extends Disposable {
	private readonly pending = this._register(new DisposableMap<IChatToolInvocation>());

	constructor(private readonly sink: (parts: IChatProgress[]) => void) {
		super();
	}

	publish(parts: IChatProgress[]): void {
		const ready = parts.filter(part => {
			if (!isUnstartedSubagent(part)) {
				return true;
			}
			if (part.kind === 'toolInvocation' && !this.pending.has(part)) {
				const tracker = new MutableDisposable();
				this.pending.set(part, tracker);
				let published = false;
				tracker.value = autorun(reader => {
					part.state.read(reader);
					const data = part.toolSpecificData;
					const hasStarted = data?.kind === 'subagent' && data.hasStarted === true;
					const isSettledAndOpenable = data?.kind === 'subagent' && data.hasStarted === undefined && data.isChatAvailable === true && data.isActive === false;
					if (!published && (hasStarted || isSettledAndOpenable || needsInput(part) || endedUnsuccessfully(part))) {
						published = true;
						this.sink([part]);
						queueMicrotask(() => this.pending.deleteAndDispose(part));
					}
				});
			}
			return false;
		});
		if (ready.length > 0) {
			this.sink(ready);
		}
	}
}
