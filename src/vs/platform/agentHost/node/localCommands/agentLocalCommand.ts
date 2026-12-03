/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../common/agent.js';
import { parseCopilotAgentSlashCommand } from '../../common/copilotAgentSlashCommand.js';
import { getEffectiveAgents } from '../../common/customAgents.js';
import { readAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { isAhpChatChannel, ResponsePartKind, type AgentCustomization, type URI as ProtocolURI } from '../../common/state/sessionState.js';
import { ILocalChatCommand, ILocalChatCommandContext, ILocalChatCommandHandling, ILocalChatCommandRequest, LocalChatCommandRegistry } from './localChatCommand.js';

/** The name that selects the provider's default agent instead of a custom one. */
const DEFAULT_AGENT_NAME = 'agent';

/**
 * The Copilot `/agent [name]` command: selects the custom agent the chat's next
 * turn runs, as Copilot CLI does, instead of forwarding the message to the
 * agent SDK. It changes only the agent of the chat's draft, which every client
 * follows. Without a name it lists the selectable agents; VS Code clients open
 * their agent picker for that instead.
 */
export class AgentLocalCommand extends Disposable implements ILocalChatCommand {

	readonly name = 'agent';
	readonly recordsLocalTurn = true;

	constructor(private readonly _context: ILocalChatCommandContext) {
		super();
	}

	tryHandle(request: ILocalChatCommandRequest): ILocalChatCommandHandling | undefined {
		const name = parseCopilotAgentSlashCommand(request.text);
		const state = name !== undefined ? this._context.getState(request.turnChannel) : undefined;
		const chat = isAhpChatChannel(request.turnChannel) ? request.turnChannel : state?.defaultChat;
		if (name === undefined || !state || !chat) {
			return undefined;
		}
		const provider = state.chats.find(summary => summary.resource === chat)?.provider ?? state.provider;
		if (provider !== COPILOT_CLI_AGENT_PROVIDER_ID) {
			return undefined;
		}
		const agents = getEffectiveAgents(state.customizations).filter(agent => readAgentCustomizationMeta(agent).userInvocable !== false);
		return { run: () => this._run(request.turnChannel, request.turnId, chat, name.trim(), agents) };
	}

	private async _run(channel: ProtocolURI, turnId: string, chat: ProtocolURI, name: string, agents: readonly AgentCustomization[]): Promise<void> {
		this._reply(channel, turnId, await this._select(chat, name, agents));
	}

	private async _select(chat: ProtocolURI, name: string, agents: readonly AgentCustomization[]): Promise<string> {
		if (!name) {
			return agents.length
				? localize('agentHostAgent.available', "Available agents: {0}. Use `/agent <name>` to select one, or `/agent Agent` for the default agent.", agents.map(agent => agent.name).join(', '))
				: localize('agentHostAgent.none', "No custom agents are available. The default agent is selected.");
		}
		const key = name.toLowerCase();
		if (key === DEFAULT_AGENT_NAME) {
			await this._context.setChatDraftAgent(chat, undefined);
			return localize('agentHostAgent.default', "Selected the default agent.");
		}
		const matches = agents.filter(agent => agent.name.toLowerCase() === key);
		if (matches.length !== 1) {
			return matches.length
				? localize('agentHostAgent.ambiguous', "More than one agent is named '{0}'. Use the agent picker to choose one.", name)
				: localize('agentHostAgent.notFound', "No selectable agent is named '{0}'.", name);
		}
		await this._context.setChatDraftAgent(chat, { uri: matches[0].uri });
		return localize('agentHostAgent.selected', "Selected agent: {0}", matches[0].name);
	}

	private _reply(channel: ProtocolURI, turnId: string, content: string): void {
		this._context.dispatch(channel, {
			type: ActionType.ChatResponsePart,
			turnId,
			part: { kind: ResponsePartKind.Markdown, id: generateUuid(), content },
		});
	}
}

LocalChatCommandRegistry.register(AgentLocalCommand);
