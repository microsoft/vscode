/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IProgress } from '../../../../../platform/progress/common/progress.js';
import { IChatMessage } from '../languageModels.js';
import { IChatFollowup, IChatProgress, IChatSendRequestOptions } from '../chatService/chatService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { ChatAgentLocation, ChatModeKind } from '../constants.js';
import { URI } from '../../../../../base/common/uri.js';
import { getChatSessionType } from '../model/chatUri.js';
import { matchesSessionType } from '../promptSyntax/service/promptsService.js';

//#region slash service, commands etc

export interface IChatSlashData {
	command: string;
	detail: string;
	sortText?: string;
	/**
	 * Whether the command should execute as soon
	 * as it is entered. Defaults to `false`.
	 */
	executeImmediately?: boolean;

	/**
	 * Whether a silent command can execute independently while the chat has a request in progress.
	 */
	executeDuringRequest?: boolean;

	/**
	 * Whether the command should be added as a request/response
	 * turn to the chat history. Defaults to `false`.
	 *
	 * For instance, the `/save` command opens an untitled document
	 * to the side hence does not contain any chatbot responses.
	 */
	silent?: boolean;

	/**
	 * Whether a silent `executeImmediately` command never counts as an accepted request, also while its chat is idle.
	 * What follows a user's reply, such as Inbox moving to the next session, then does not follow the command.
	 */
	bypassesRequest?: boolean;

	locations: ChatAgentLocation[];
	modes?: ChatModeKind[];
	sessionTypes?: string[];

	/**
	 * Optional context key expression that controls visibility of this command.
	 * When set, the command is only shown if the expression evaluates to true.
	 */
	when?: ContextKeyExpression;

	/**
	 * Alternate presentations of this command in the leading slash completion
	 * list. These are UI templates, not separately executable commands.
	 */
	completionVariants?: readonly IChatSlashCommandCompletionVariant[];

	/**
	 * Lets a silent command whose work settles later, such as in another chat,
	 * acknowledge its submission at once. See {@link IChatSlashCommandOptimisticInput}.
	 */
	optimisticInput?: IChatSlashCommandOptimisticInput;
}

/**
 * How a composer submission of a slash command is acknowledged before the
 * command settles: the composer clears as soon as the submission is accepted,
 * and shows {@link progressLabel} while the command runs. If the command
 * throws, the draft returns to the composer, unless the user has typed a new
 * one or a later submission from the same chat was acknowledged since. A
 * command that completes, including one whose outcome is unknown, keeps the
 * draft cleared.
 *
 * Only a silent command reports its outcome this way. While its chat is busy,
 * an `executeImmediately` or `executeDuringRequest` command runs at once;
 * otherwise its submission waits in the queue with its draft, unacknowledged.
 */
export interface IChatSlashCommandOptimisticInput {
	/** Shown in the composer, and announced, while the command runs, for example "Forking conversation…". */
	readonly progressLabel: string;
	/**
	 * Whether a submission is acknowledged this way, given its chat and the text after the command.
	 * Defaults to every submission. Read {@link IChatSlashCommandOptimisticSubmission.argument} only when needed.
	 */
	readonly appliesTo?: (submission: IChatSlashCommandOptimisticSubmission) => boolean;
}

/** A composer submission of a command with {@link IChatSlashData.optimisticInput}. */
export interface IChatSlashCommandOptimisticSubmission {
	/** The chat the command is submitted in. */
	readonly sessionResource: URI;
	/** The draft's text after the command, including the whitespace that separates them. */
	readonly argument: string;
}

export interface IChatSlashCommandCompletionVariant {
	readonly label: string;
	readonly insertText: string;
	readonly detail?: string;
	readonly argumentHint?: string;
	readonly executeImmediately?: boolean;
}

/** Original composer text captured before a slash command clears its input. */
export interface IChatSlashCommandExecutionContext {
	readonly input: string;
}

/**
 * A silent immediate command may retain ownership of its source draft while
 * an asynchronous action completes. The action must restore or clear that
 * draft itself without overwriting input typed after invocation.
 */
export interface IChatSlashCommandResult {
	readonly followUp: IChatFollowup[];
	readonly preserveInput?: boolean;
}

export type IChatSlashCallback = { (prompt: string, progress: IProgress<IChatProgress>, history: IChatMessage[], location: ChatAgentLocation, sessionResource: URI, token: CancellationToken, options?: IChatSendRequestOptions, executionContext?: IChatSlashCommandExecutionContext): Promise<IChatSlashCommandResult | void> };

export const IChatSlashCommandService = createDecorator<IChatSlashCommandService>('chatSlashCommandService');

/**
 * This currently only exists to drive /clear and /help
 */
export interface IChatSlashCommandService {
	_serviceBrand: undefined;
	readonly onDidChangeCommands: Event<void>;
	registerSlashCommand(data: IChatSlashData, command: IChatSlashCallback): IDisposable;
	executeCommand(id: string, prompt: string, progress: IProgress<IChatProgress>, history: IChatMessage[], location: ChatAgentLocation, sessionResource: URI, token: CancellationToken, options?: IChatSendRequestOptions, executionContext?: IChatSlashCommandExecutionContext): Promise<IChatSlashCommandResult | void>;
	getCommands(location: ChatAgentLocation, mode: ChatModeKind): Array<IChatSlashData>;
	hasCommand(id: string, sessionType: string): boolean;
}

type RegisteredSlashCommand = { data: IChatSlashData; command?: IChatSlashCallback };

export class ChatSlashCommandService extends Disposable implements IChatSlashCommandService {

	declare _serviceBrand: undefined;

	private readonly _commands = new Map<string, RegisteredSlashCommand[]>();

	private readonly _onDidChangeCommands = this._register(new Emitter<void>());
	readonly onDidChangeCommands: Event<void> = this._onDidChangeCommands.event;

	constructor(@IExtensionService private readonly _extensionService: IExtensionService) {
		super();
	}

	override dispose(): void {
		super.dispose();
		this._commands.clear();
	}

	private getSessionScopedCommands(id: string): RegisteredSlashCommand[] {
		return this._commands.get(id) ?? [];
	}

	private commandsOverlap(dataA: IChatSlashData, dataB: IChatSlashData): boolean {
		if (dataA.sessionTypes === undefined || dataB.sessionTypes === undefined) {
			return true;
		}

		return dataA.sessionTypes.some(sessionType => dataB.sessionTypes?.includes(sessionType));
	}

	private getCommand(id: string, sessionType: string | undefined): RegisteredSlashCommand | undefined {
		return this.getSessionScopedCommands(id).find(candidate => matchesSessionType(candidate.data.sessionTypes, sessionType));
	}

	registerSlashCommand(data: IChatSlashData, command: IChatSlashCallback): IDisposable {
		const commandsForId = this.getSessionScopedCommands(data.command);
		if (commandsForId.some(candidate => this.commandsOverlap(candidate.data, data))) {
			throw new Error(`Already registered a command with id ${data.command}`);
		}

		const entry = { data, command };
		commandsForId.push(entry);
		this._commands.set(data.command, commandsForId);
		this._onDidChangeCommands.fire();

		return toDisposable(() => {
			const commandsForId = this._commands.get(data.command);
			if (!commandsForId) {
				return;
			}

			const entryIndex = commandsForId.indexOf(entry);
			if (entryIndex === -1) {
				return;
			}

			commandsForId.splice(entryIndex, 1);
			if (commandsForId.length === 0) {
				this._commands.delete(data.command);
			}

			this._onDidChangeCommands.fire();
		});
	}

	getCommands(location: ChatAgentLocation, mode: ChatModeKind): Array<IChatSlashData> {
		return Array
			.from(this._commands.values())
			.flatMap(commands => commands.map(v => v.data))
			.filter(c => c.locations.includes(location) && (!c.modes || c.modes.includes(mode)));
	}

	hasCommand(id: string, sessionType: string): boolean {
		return !!this.getCommand(id, sessionType);
	}

	async executeCommand(id: string, prompt: string, progress: IProgress<IChatProgress>, history: IChatMessage[], location: ChatAgentLocation, sessionResource: URI, token: CancellationToken, options?: IChatSendRequestOptions, executionContext?: IChatSlashCommandExecutionContext): Promise<IChatSlashCommandResult | void> {
		const data = this.getCommand(id, getChatSessionType(sessionResource));
		if (!data) {
			throw new Error(`No command with id ${id} NOT registered`);
		}
		if (!data.command) {
			await this._extensionService.activateByEvent(`onSlash:${id}`);
		}
		if (!data.command) {
			throw new Error(`No command with id ${id} NOT resolved`);
		}

		return await data.command(prompt, progress, history, location, sessionResource, token, options, executionContext);
	}
}
