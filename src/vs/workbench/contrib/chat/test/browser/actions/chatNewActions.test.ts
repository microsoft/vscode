/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { MarshalledId } from '../../../../../../base/common/marshallingIds.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ContextKeyValue, IContext } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { ChatAgentLocation } from '../../../common/constants.js';
import { NEW_CHAT_ICON_VARIANTS, NewChatAction, newChatIconVariantAction } from '../../../browser/actions/chatNewActions.js';
import { IChatViewHostService } from '../../../browser/chatViewHost.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { FocusedViewContext } from '../../../../../common/contextkeys.js';
import { ChatViewId } from '../../../browser/chat.js';
import { ACTION_ID_OPEN_CHAT } from '../../../browser/actions/chatActions.js';

function context(values: Record<string, ContextKeyValue>): IContext {
	return { getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined };
}

suite('Chat new actions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Ctrl+N opens a new editor from a chat editor without clearing the current chat', () => {
		const action = new NewChatAction();
		const keybinding = Array.isArray(action.desc.keybinding) ? action.desc.keybinding[0] : action.desc.keybinding;
		assert.ok(keybinding?.when);

		const chatContext = {
			[ChatContextKeys.enabled.key]: true,
			[ChatContextKeys.inChatSession.key]: true,
			[ChatContextKeys.location.key]: ChatAgentLocation.Chat,
		};
		const chatViewContext = context({
			...chatContext,
			[ChatContextKeys.inChatEditor.key]: false,
		});
		const chatEditorContext = context({
			...chatContext,
			[ChatContextKeys.inChatEditor.key]: true,
		});
		const sessionsListContext = context({
			[ChatContextKeys.enabled.key]: true,
			[FocusedViewContext.key]: ChatViewId,
			[ChatContextKeys.chatViewNewChatsOpenInEditor.key]: true,
		});

		assert.deepStrictEqual({
			primary: keybinding.primary,
			newChatInView: keybinding.when.evaluate(chatViewContext),
			newChatInEditor: keybinding.when.evaluate(chatEditorContext),
			newChatInSessionsList: action.desc.precondition?.evaluate(sessionsListContext) && keybinding.when.evaluate(sessionsListContext),
		}, {
			primary: KeyMod.CtrlCmd | KeyCode.KeyN,
			newChatInView: true,
			newChatInEditor: false,
			newChatInSessionsList: true,
		});
	});

	test('New Chat of every icon lets the host that replaces the Chat view start the new chat', async () => {
		let started = 0;
		const accessor = upcastPartial<ServicesAccessor>({
			get: (<T>(id: unknown) => {
				assert.ok(id === IChatViewHostService || id === IInstantiationService);
				return { replaced: constObservable(true), newChat: async () => { started++; return true; } } as T;
			}) as ServicesAccessor['get'],
		});
		for (const action of [new NewChatAction(), ...NEW_CHAT_ICON_VARIANTS.map(variant => new (newChatIconVariantAction(variant))())]) {
			await action.run(accessor);
		}

		assert.strictEqual(started, 1 + NEW_CHAT_ICON_VARIANTS.length);
	});

	test('New Chat completes only once the host that replaces the Chat view shows its new chat, so that a prompt that follows goes to it', async () => {
		const shows = new DeferredPromise<boolean>();
		const steps: string[] = [];
		const accessor = upcastPartial<ServicesAccessor>({
			get: (<T>() => ({ replaced: constObservable(true), newChat: () => shows.p }) as T) as ServicesAccessor['get'],
		});

		const run = new NewChatAction().run(accessor).then(() => steps.push('New Chat completes'));
		await timeout(0);
		steps.push('host shows its new chat');
		shows.complete(true);
		await run;

		assert.deepStrictEqual(steps, ['host shows its new chat', 'New Chat completes']);
	});

	test('without a host that replaces the Chat view, New Chat runs as it always did, without asking the Chat view to start it', async () => {
		const steps: string[] = [];
		const accessor = upcastPartial<ServicesAccessor>({
			get: (<T>(id: unknown) => (id === IChatViewHostService
				? { replaced: constObservable(false), newChatsOpenInEditor: constObservable(false), chatsOpenElsewhere: constObservable(false), newChat: async () => { steps.push('Chat view host asked'); return true; } }
				: { invokeFunction: () => { steps.push('New Chat runs'); } }) as T) as ServicesAccessor['get'],
		});

		await new NewChatAction().run(accessor);

		assert.deepStrictEqual(steps, ['New Chat runs']);
	});

	test('a legacy host can still open its own composer when chats open elsewhere', async () => {
		const steps: string[] = [];
		const accessor = upcastPartial<ServicesAccessor>({
			get: (<T>(id: unknown) => (id === IChatViewHostService
				? { replaced: constObservable(false), newChatsOpenInEditor: constObservable(false), chatsOpenElsewhere: constObservable(true), newChat: async (_target: unknown, options?: { ownChat?: boolean }) => { steps.push(`Chat view host asked for ${options?.ownChat ? 'its own' : 'a'} new chat`); return true; } }
				: { invokeFunction: () => { steps.push('New Chat runs'); } }) as T) as ServicesAccessor['get'],
		});

		await new NewChatAction().run(accessor);

		assert.deepStrictEqual(steps, ['Chat view host asked for its own new chat']);
	});

	test('New Chat of every icon invokes New Chat Editor in Editor Area', async () => {
		const commands: string[] = [];
		const accessor = upcastPartial<ServicesAccessor>({
			get: (<T>(id: unknown) => {
				if (id === ICommandService) {
					return { executeCommand: async (command: string) => { commands.push(command); } } as T;
				}
				assert.ok(id === IChatViewHostService || id === IInstantiationService);
				return { replaced: constObservable(false), newChatsOpenInEditor: constObservable(true) } as T;
			}) as ServicesAccessor['get'],
		});
		const actions = [new NewChatAction(), ...NEW_CHAT_ICON_VARIANTS.map(variant => new (newChatIconVariantAction(variant))())];
		for (const action of actions) {
			await action.run(accessor);
			await action.run(accessor, { $mid: MarshalledId.ChatViewContext, sessionResource: URI.parse('test:/current-chat') });
		}
		assert.deepStrictEqual(commands, actions.flatMap(() => [ACTION_ID_OPEN_CHAT, ACTION_ID_OPEN_CHAT]));
	});
});
