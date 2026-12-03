/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../common/agent.js';
import { parseCopilotAgentSlashCommand } from '../../common/copilotAgentSlashCommand.js';
import { getEffectiveAgents } from '../../common/customAgents.js';
import { toCommandCompletionAttachmentMeta } from '../../common/meta/agentCompletionAttachmentMeta.js';
import { readAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { CompletionItem, CompletionItemKind, CompletionsParams } from '../../common/state/protocol/commands.js';
import { MessageAttachmentKind } from '../../common/state/protocol/state.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { isAhpChatChannel, ResponsePartKind, type AgentCustomization, type ISessionWithDefaultChat, type URI as ProtocolURI } from '../../common/state/sessionState.js';
import { CompletionTriggerCharacter, IAgentHostCompletionItemProvider, type IAgentHostCompletionContext } from '../agentHostCompletions.js';
import { extractLeadingSlashToken, matchesSlashCompletion } from '../agentHostSlashCompletion.js';
import { ILocalChatCommand, ILocalChatCommandContext, ILocalChatCommandHandling, ILocalChatCommandRequest, LocalChatCommandRegistry } from './localChatCommand.js';

/** The name that selects the provider's default agent instead of a custom one. */
const DEFAULT_AGENT_NAME = 'agent';
/** {@link DEFAULT_AGENT_NAME} as the completions offer it, matching the default entry of the agent picker. */
const DEFAULT_AGENT_NAME_LABEL = 'Agent';
const AGENT_SLASH_COMMAND = 'agent';

/**
 * The chat a `/agent` command or completion on `channel` addresses, and the agents it can select,
 * when that chat runs Copilot; `undefined` otherwise, so other harnesses keep `/agent` for their agent.
 */
function getAgentCommandTarget(state: ISessionWithDefaultChat | undefined, channel: ProtocolURI): { readonly chat: ProtocolURI; readonly agents: readonly AgentCustomization[] } | undefined {
	const chat = isAhpChatChannel(channel) ? channel : state?.defaultChat;
	if (!state || !chat || (state.chats.find(summary => summary.resource === chat)?.provider ?? state.provider) !== COPILOT_CLI_AGENT_PROVIDER_ID) {
		return undefined;
	}
	return { chat, agents: getEffectiveAgents(state.customizations).filter(agent => readAgentCustomizationMeta(agent).userInvocable !== false) };
}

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
		const target = name !== undefined ? getAgentCommandTarget(this._context.getState(request.turnChannel), request.turnChannel) : undefined;
		if (name === undefined || !target) {
			return undefined;
		}
		return { run: () => this._run(request.turnChannel, request.turnId, target.chat, name.trim(), target.agents) };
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

/**
 * Offers `/agent` in Copilot chats and, after it, the names the command accepts: the selectable
 * agents and `Agent` for the default. Accepting `/agent` asks again for the names; accepting a
 * name sends the command when nothing follows the cursor.
 */
export class AgentCommandCompletionProvider implements IAgentHostCompletionItemProvider {
	readonly kinds: ReadonlySet<CompletionItemKind> = new Set([CompletionItemKind.UserMessage]);
	readonly triggerCharacters = [CompletionTriggerCharacter.Slash, CompletionTriggerCharacter.Space] as const;

	constructor(private readonly _getState: (channel: ProtocolURI) => ISessionWithDefaultChat | undefined) { }

	async provideCompletionItems(params: CompletionsParams, _context: IAgentHostCompletionContext, _token: CancellationToken): Promise<readonly CompletionItem[]> {
		const leading = extractLeadingSlashToken(params.text, params.offset);
		const argument = leading ? undefined : /^\/agent\s+(?<typed>\S*)$/i.exec(params.text.slice(0, params.offset));
		if ((!leading || !matchesSlashCompletion(leading.typed, AGENT_SLASH_COMMAND)) && !argument?.groups) {
			return [];
		}
		const target = getAgentCommandTarget(this._getState(params.channel), params.channel);
		if (!target) {
			return [];
		}
		if (leading) {
			return [{
				insertText: `/${AGENT_SLASH_COMMAND} `,
				rangeStart: leading.rangeStart,
				rangeEnd: leading.rangeEnd,
				attachment: {
					type: MessageAttachmentKind.Simple,
					label: `/${AGENT_SLASH_COMMAND}`,
					_meta: toCommandCompletionAttachmentMeta({
						command: AGENT_SLASH_COMMAND,
						description: localize('agentHostAgent.completion', "Select the agent for the next request"),
						retriggerSuggestions: true,
					}),
				},
			}];
		}
		const typed = argument!.groups!.typed;
		const rangeStart = params.offset - typed.length;
		let rangeEnd = params.offset;
		while (rangeEnd < params.text.length && !/\s/.test(params.text[rangeEnd])) {
			rangeEnd++;
		}
		const canSubmitOnAccept = !/\S/.test(params.text.slice(rangeEnd));
		const choices = [
			{ name: DEFAULT_AGENT_NAME_LABEL, description: localize('agentHostAgent.completion.default', "Use the default agent") },
			...target.agents.map(agent => ({ name: agent.name, description: agent.description })),
		];
		return choices.filter(choice => matchesSlashCompletion(typed, choice.name)).map((choice): CompletionItem => ({
			insertText: choice.name,
			rangeStart,
			rangeEnd,
			attachment: {
				type: MessageAttachmentKind.Simple,
				label: choice.name,
				_meta: toCommandCompletionAttachmentMeta({
					command: AGENT_SLASH_COMMAND,
					...(choice.description ? { description: choice.description } : {}),
					...(canSubmitOnAccept ? { submitOnAccept: true } : {}),
				}),
			},
		}));
	}
}
