/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import type { IAgentHostSessionStateStore } from '../../../common/agentHostSessionStateStore.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { MessageKind, type Message, type URI as ProtocolURI } from '../../../common/state/sessionState.js';
import type { AgentHostStateManager } from '../../agentHostStateManager.js';

/**
 * Selects the agent of a chat's next turn by replacing only the agent of its draft, which every client follows, and
 * persists the draft. `undefined` selects the default agent.
 */
export async function setChatDraftAgent(stateManager: AgentHostStateManager, sessionStateStore: IAgentHostSessionStateStore, session: ProtocolURI, chat: ProtocolURI, agent: { readonly uri: string } | undefined): Promise<void> {
	const { agent: _previous, ...draft } = stateManager.getChatState(chat)?.draft ?? { text: '', origin: { kind: MessageKind.User } };
	const updated: Message = agent ? { ...draft, agent: { uri: agent.uri } } : draft;
	stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft: updated });
	// A session before its first message has no database, so its draft stays in memory.
	if (!stateManager.isIdleProvisionalSession(session)) {
		await sessionStateStore.chatRows.setDraft(URI.parse(session), URI.parse(chat), updated);
	}
}
