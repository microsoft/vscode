/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../base/common/types.js';
import { ActionType, type ChatAction, type ChatUsageAction, type SessionAction } from '../../common/state/sessionActions.js';

export type CodexSubagentTurnEvent =
	| { readonly kind: 'action'; readonly action: SessionAction | ChatAction; readonly modelCallId?: string }
	| { readonly kind: 'resumed'; readonly text: string }
	| { readonly kind: 'completed' };

type PendingSubagentEvent =
	| { readonly kind: 'message'; readonly text: string; readonly beforeMessageActions: readonly (SessionAction | ChatAction)[] }
	| { readonly kind: 'action'; readonly action: SessionAction | ChatAction; readonly modelCallId?: string };

/**
 * Tracks the visible turns of one Codex subagent child thread. Codex can deliver
 * a follow-up and its response before tools from the preceding visible turn
 * finish, so actions are queued behind message boundaries until those tools
 * complete.
 */
export class CodexSubagentTurnTracker {

	private _active = true;
	private _initialPromptToSkip: string | undefined;
	private readonly _openToolCallIds = new Set<string>();
	private readonly _pendingEvents: PendingSubagentEvent[] = [];

	constructor(initialPromptToSkip?: string) {
		this._initialPromptToSkip = initialPromptToSkip;
	}

	/**
	 * Native user-message delivery, rather than the parent's send tool, starts a visible child turn.
	 * Returns `undefined` for the skipped opening echo, or the published events (possibly none while
	 * an open tool still blocks the new turn) when the follow-up is accepted.
	 * Actions already buffered for the preceding visible turn are released immediately before
	 * that turn closes and the follow-up turn opens.
	 */
	onUserMessage(text: string, beforeMessageActions: readonly (SessionAction | ChatAction)[] = []): readonly CodexSubagentTurnEvent[] | undefined {
		const initialPromptToSkip = this._initialPromptToSkip;
		this._initialPromptToSkip = undefined;
		if (initialPromptToSkip !== undefined && initialPromptToSkip === text) {
			return undefined;
		}
		this._pendingEvents.push({ kind: 'message', text, beforeMessageActions: [...beforeMessageActions] });
		return this._flush();
	}

	onActions(actions: readonly (SessionAction | ChatAction)[]): readonly CodexSubagentTurnEvent[] {
		for (const action of actions) {
			this._pendingEvents.push({ kind: 'action', action });
		}
		return this._flush();
	}

	/** Queues token usage with the model-call completion it reports, if any. */
	onUsage(action: ChatUsageAction, modelCallId?: string): readonly CodexSubagentTurnEvent[] {
		this._pendingEvents.push(modelCallId === undefined
			? { kind: 'action', action }
			: { kind: 'action', action, modelCallId });
		return this._flush();
	}

	onTurnCompleted(): readonly CodexSubagentTurnEvent[] {
		const events = this._flush();
		this._initialPromptToSkip = undefined;
		this._active = false;
		events.push({ kind: 'completed' });
		return events;
	}

	/** Keep old tool results in their owning turn before publishing a follow-up and its response. */
	private _flush(): CodexSubagentTurnEvent[] {
		const events: CodexSubagentTurnEvent[] = [];
		while (this._pendingEvents.length > 0) {
			let index = 0;
			if (this._pendingEvents[0].kind === 'message' && this._openToolCallIds.size > 0) {
				// Publish open tool progress before crossing the follow-up boundary.
				index = this._pendingEvents.findIndex(event => event.kind === 'action'
					&& hasKey(event.action, { toolCallId: true }) && this._openToolCallIds.has(event.action.toolCallId));
				if (index < 0) {
					break;
				}
			}
			const [event] = this._pendingEvents.splice(index, 1);
			if (event.kind === 'action') {
				if (event.action.type === ActionType.ChatToolCallStart) {
					this._openToolCallIds.add(event.action.toolCallId);
				} else if (event.action.type === ActionType.ChatToolCallComplete) {
					this._openToolCallIds.delete(event.action.toolCallId);
				}
				events.push(event);
				continue;
			}
			for (const action of event.beforeMessageActions) {
				events.push({ kind: 'action', action });
			}
			if (this._active) {
				events.push({ kind: 'completed' });
			}
			this._active = true;
			events.push({ kind: 'resumed', text: event.text });
		}
		return events;
	}
}
