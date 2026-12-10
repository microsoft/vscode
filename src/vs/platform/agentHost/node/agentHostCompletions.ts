/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { CompletionItem, CompletionItemKind, CompletionsParams, CompletionsResult } from '../common/state/protocol/commands.js';
import { isAhpChatChannel, type Customization, type URI as ProtocolURI } from '../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';

export const IAgentHostCompletions = createDecorator<IAgentHostCompletions>('agentHostCompletions');

/**
 * Well-known completion trigger characters announced to clients in the
 * `initialize` handshake. Clients SHOULD issue a `completions` request when
 * the user types one of these characters in a {@link UserMessage} input.
 */
export const enum CompletionTriggerCharacter {
	/** File reference, used for `@`-mentions handled by the file completion provider. */
	File = '@',
	/** File reference, used for `#`-mentions handled by the file completion provider. */
	Hash = '#',
	/** Leading slash command or skill reference. */
	Slash = '/',
	/** Slash command argument separator. */
	Space = ' ',
}

/**
 * Whether the trigger character at `offset` in `text` starts a token: it is at
 * the start of the input, or follows whitespace or an opening bracket, as in
 * `(#file`. A trigger character within a word, as in `user@example`, does not.
 */
export function isCompletionTokenStart(text: string, offset: number): boolean {
	if (offset === 0) {
		return true;
	}
	const previous = text.charCodeAt(offset - 1);
	return previous === 0x20 /* space */ || previous === 0x09 /* tab */ || previous === 0x0a /* \n */ || previous === 0x0d /* \r */
		|| previous === 0x28 /* ( */ || previous === 0x5b /* [ */ || previous === 0x7b /* { */;
}

/**
 * Pluggable provider that contributes {@link CompletionItem}s for one or
 * more {@link CompletionItemKind}s.
 *
 * Providers are registered via {@link IAgentHostCompletions.registerProvider}
 * and may be agent-specific (e.g. registered alongside an `IAgent`) or
 * generic (e.g. the built-in workspace file completion provider).
 */
export interface IAgentHostCompletionItemProvider {
	/** Completion kinds this provider handles. Providers are skipped for any other kind. */
	readonly kinds: ReadonlySet<CompletionItemKind>;

	/**
	 * Characters that, when typed by the user, should trigger a request for
	 * this provider's completions. Aggregated across all registered providers
	 * and announced to clients via `InitializeResult.completionTriggerCharacters`.
	 */
	readonly triggerCharacters?: readonly string[];

	/**
	 * Compute completion items for the given input.
	 *
	 * Implementations SHOULD respect `token` and return promptly.
	 * Throwing or rejecting fails this provider only; other providers'
	 * results are still returned by {@link IAgentHostCompletions.completions}.
	 */
	provideCompletionItems(params: CompletionsParams, context: IAgentHostCompletionContext, token: CancellationToken): Promise<readonly CompletionItem[]>;
}

/** What the host knows about a completion request beyond its parameters. */
export interface IAgentHostCompletionContext {
	/**
	 * The session that owns the requested channel, from recorded state: the recorded owner when the
	 * channel is a chat, else the channel itself. Providers use this, not `params.channel`, for
	 * session lookups. `undefined` when the channel is a chat the host does not know.
	 */
	readonly session: ProtocolURI | undefined;

	/**
	 * The chat the request is for, from recorded state: the requested channel
	 * when it is a chat, else the default chat of the session it names (for
	 * older clients or clients without a known chat). `undefined` when the host
	 * knows neither.
	 */
	readonly chat: ProtocolURI | undefined;

	/**
	 * The customizations the host last published for the session that owns
	 * the requested channel. Providers on the keystroke path read these
	 * instead of resolving the session's customizations again, which can wait
	 * on the agent runtime. `undefined` when the host has published none yet.
	 */
	readonly customizations?: readonly Customization[];
}

/**
 * Server-side completions service. Owns a set of pluggable providers and
 * fans out a single `completions` request to every provider whose
 * {@link IAgentHostCompletionItemProvider.kinds} includes the requested kind.
 *
 * Provider results are concatenated in registration order; a single failing
 * provider does not prevent other providers' results from being returned.
 */
export interface IAgentHostCompletions {
	readonly _serviceBrand: undefined;

	/**
	 * Aggregated, deduplicated trigger characters from every registered
	 * provider. Used to populate `InitializeResult.completionTriggerCharacters`.
	 */
	readonly triggerCharacters: readonly string[];

	/**
	 * Register a completion provider. The returned {@link IDisposable} unregisters
	 * the provider when disposed.
	 */
	registerProvider(provider: IAgentHostCompletionItemProvider): IDisposable;

	/**
	 * Compute completion items by fanning out to all matching providers.
	 */
	completions(params: CompletionsParams, token?: CancellationToken): Promise<CompletionsResult>;
}

export class AgentHostCompletions extends Disposable implements IAgentHostCompletions {
	declare readonly _serviceBrand: undefined;

	private readonly _providers = new Set<IAgentHostCompletionItemProvider>();

	constructor(
		@ILogService private readonly _logService: ILogService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
	) {
		super();
	}

	get triggerCharacters(): readonly string[] {
		const seen = new Set<string>();
		for (const provider of this._providers) {
			if (provider.triggerCharacters) {
				for (const ch of provider.triggerCharacters) {
					seen.add(ch);
				}
			}
		}
		return [...seen];
	}

	registerProvider(provider: IAgentHostCompletionItemProvider): IDisposable {
		this._providers.add(provider);
		return toDisposable(() => this._providers.delete(provider));
	}

	async completions(params: CompletionsParams, token: CancellationToken = CancellationToken.None): Promise<CompletionsResult> {
		const matching = [...this._providers].filter(p => p.kinds.has(params.kind));
		if (matching.length === 0) {
			return { items: [] };
		}
		const session = isAhpChatChannel(params.channel)
			? this._stateManager.getChatOwner(params.channel)
			: params.channel;
		const context: IAgentHostCompletionContext = {
			session,
			chat: isAhpChatChannel(params.channel)
				? (session !== undefined ? params.channel : undefined)
				: this._stateManager.getDefaultChat(params.channel),
			customizations: session !== undefined ? this._stateManager.getSessionState(session)?.customizations : undefined,
		};
		const settled = await Promise.allSettled(
			matching.map(p => p.provideCompletionItems(params, context, token)),
		);
		const items: CompletionItem[] = [];
		for (let i = 0; i < settled.length; i++) {
			const result = settled[i];
			if (result.status === 'fulfilled') {
				items.push(...result.value);
			} else {
				this._logService.error(result.reason, `[AgentHostCompletions] Provider failed for kind=${params.kind}`);
			}
		}
		return { items };
	}
}
