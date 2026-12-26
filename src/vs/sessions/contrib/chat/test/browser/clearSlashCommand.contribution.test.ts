/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { ChatAgentLocation, ChatModeKind } from '../../../../../workbench/contrib/chat/common/constants.js';
import { ChatSlashCommandService } from '../../../../../workbench/contrib/chat/common/participants/chatSlashCommands.js';
import { ISessionsNavigationService } from '../../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IExtensionService } from '../../../../../workbench/services/extensions/common/extensions.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ClearSlashCommandContribution } from '../../browser/clearSlashCommand.contribution.js';

suite('ClearSlashCommandContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { readonly status?: SessionStatus; readonly archiveError?: Error } = {}) {
		const calls: string[] = [];
		const createChat = (id: string) => upcastPartial<IChat>({ resource: URI.parse(`test:///${id}`), status: constObservable(options.status ?? SessionStatus.Completed) });
		const main = createChat('main');
		const nested = createChat('nested');
		const session = upcastPartial<ISession>({ sessionId: 'session', mainChat: constObservable(main) });

		const slashCommandService = store.add(new ChatSlashCommandService(new class extends mock<IExtensionService>() { }));
		const notificationService = new class extends TestNotificationService {
			override error(error: string | Error) {
				calls.push(`error: ${error}`);
				return super.error(error);
			}
		};
		store.add(new ClearSlashCommandContribution(
			slashCommandService,
			new TestConfigurationService(),
			upcastPartial<ISessionsManagementService>({
				getSessionForChatResource: resource => ({ session, chat: resource.path === '/main' ? main : nested }),
				archiveSession: async ({ sessionId }) => {
					if (options.archiveError) {
						throw options.archiveError;
					}
					calls.push(`archive ${sessionId}`);
				},
				archiveChat: async (_session, chat) => { calls.push(`archive ${chat.resource.path}`); },
			}),
			upcastPartial<ISessionsNavigationService>({
				closeArchivedChat: async (_session, chat) => { calls.push(`close ${chat.resource.path}`); },
			}),
			notificationService,
		));
		const clear = (chat: IChat) => slashCommandService.executeCommand('clear', '', { report: () => { } }, [], ChatAgentLocation.Chat, chat.resource, CancellationToken.None);
		return { calls, clear, main, nested, slashCommandService };
	}

	test('archives the session of a main chat, without adding a message to it', async () => {
		const { calls, clear, main, slashCommandService } = setup();
		await clear(main);
		assert.deepStrictEqual({
			calls,
			silent: slashCommandService.getCommands(ChatAgentLocation.Chat, ChatModeKind.Agent).map(({ command, silent }) => ({ command, silent })),
		}, { calls: ['archive session'], silent: [{ command: 'clear', silent: true }] });
	});

	test('archives only the nested chat it is run in', async () => {
		const { calls, clear, nested } = setup();
		await clear(nested);
		assert.deepStrictEqual(calls, ['archive /nested', 'close /nested']);
	});

	test('keeps a draft', async () => {
		const { calls, clear, main, nested } = setup({ status: SessionStatus.Untitled });
		await clear(main);
		await clear(nested);
		assert.deepStrictEqual(calls, []);
	});

	test('reports a chat that cannot be archived', async () => {
		const { calls, clear, main } = setup({ archiveError: new Error('host is offline') });
		await clear(main);
		assert.deepStrictEqual(calls, ['error: The chat could not be cleared: host is offline']);
	});
});
