/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getErrorMessage } from '../../../../base/common/errors.js';
import { appendEscapedMarkdownInlineCode } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../common/agent.js';
import { parseLeadingSlashCommand } from '../../common/agentHostSlashCommand.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { createErrorResponsePart, MessageKind, ResponsePartKind } from '../../common/state/sessionState.js';
import { ISessionSandboxPathService } from '../sessionSandboxPathService.js';
import type { ILocalChatCommand, ILocalChatCommandContext, ILocalChatCommandHandling, ILocalChatCommandRequest } from './localChatCommand.js';

/** Manages the host's saved session grants without starting the provider, a hook, or a terminal. */
export class SandboxGrantsLocalCommand extends Disposable implements ILocalChatCommand {
	readonly name = 'sandboxGrants';
	readonly recordsLocalTurn = true;

	constructor(
		private readonly _context: ILocalChatCommandContext,
		@ISessionSandboxPathService private readonly _paths: ISessionSandboxPathService,
	) { super(); }

	tryHandle(request: ILocalChatCommandRequest): ILocalChatCommandHandling | undefined {
		const parsed = parseLeadingSlashCommand(request.text);
		if (request.origin.kind !== MessageKind.User || parsed?.command.toLowerCase() !== 'sandbox') {
			return undefined;
		}
		const match = /^grants(?:\s+(?<args>.*))?$/is.exec(parsed.rest);
		if (!match || this._context.getProvider(request.turnChannel) !== COPILOT_CLI_AGENT_PROVIDER_ID) {
			return undefined;
		}
		const owner = URI.parse(this._context.getOwner(request.turnChannel));
		return {
			run: async () => {
				try {
					const content = await this._manage(owner, match.groups?.args?.trim() ?? '');
					this._context.dispatch(request.turnChannel, {
						type: ActionType.ChatResponsePart, turnId: request.turnId,
						part: { kind: ResponsePartKind.Markdown, id: generateUuid(), content },
					});
				} catch (error) {
					this._context.dispatch(request.turnChannel, {
						type: ActionType.ChatError, turnId: request.turnId, duration: 0,
						part: createErrorResponsePart({ errorType: 'sandboxGrants', message: getErrorMessage(error) }),
					});
				}
			},
		};
	}

	private async _manage(owner: URI, args: string): Promise<string> {
		if (args === 'reset-all') {
			await this._paths.forgetGrants(owner, 'all');
			return localize('sandboxGrants.reset', "All sandbox path grants saved for this session have been removed. Workspace, user, and organization rules are unchanged.");
		}
		const remove = /^remove[ \t]+(?<path>.+)$/s.exec(args);
		if (remove?.groups) {
			const raw = remove.groups.path;
			const path: unknown = raw.startsWith('"') ? JSON.parse(raw) : raw;
			if (typeof path !== 'string' || !path) {
				throw new Error(localize('sandboxGrants.invalidPath', "Use the path exactly as listed by /sandbox grants."));
			}
			await this._paths.forgetGrants(owner, { path });
			return localize('sandboxGrants.removed', "The sandbox path grant was removed from this session. Workspace, user, and organization rules are unchanged.");
		}
		if (args) {
			throw new Error(localize('sandboxGrants.usage', "Use /sandbox grants to list this session's saved paths, /sandbox grants remove <path> to remove one, or /sandbox grants reset-all to remove all of them."));
		}
		const { readonlyPaths, readwritePaths, removedReadonlyPaths } = await this._paths.getSavedGrants(owner);
		if (!readonlyPaths.length && !readwritePaths.length) {
			return removedReadonlyPaths.length
				? localize('sandboxGrants.onlyOverrides', "This session has only read-only overrides. Use `/sandbox grants reset-all` to restore the inherited rules.")
				: localize('sandboxGrants.empty', "This session has no sandbox path grants.");
		}
		return [
			localize('sandboxGrants.list', "Sandbox path grants for this session:"),
			'',
			...readonlyPaths.map(path => '- ' + localize('sandboxGrants.read', "Read: {0}", appendEscapedMarkdownInlineCode(JSON.stringify(path)))),
			...readwritePaths.map(path => '- ' + localize('sandboxGrants.write', "Read and write: {0}", appendEscapedMarkdownInlineCode(JSON.stringify(path)))),
			'',
			localize('sandboxGrants.help', "To forget one grant, use `{0}` with the path as listed. To forget all session grants and restore inherited rules, use `{1}`.", '/sandbox grants remove <path>', '/sandbox grants reset-all'),
		].join('\n');
	}
}
