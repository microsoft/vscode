/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { BrowserElementSelectionMode } from '../../../../../../platform/browserView/common/browserView.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IChatRequestSubmittedEvent, IChatService } from '../../../../chat/common/chatService/chatService.js';
import { BrowserElementChat, CONTEXT_BROWSER_ELEMENT_SELECTION_MODE, IBrowserElementChatHost, toggleElementAddSelection, toggleElementCommentSelection } from '../../../electron-browser/features/browserElementChat.js';
import { createCommentedElementData, createFakeChatWidget, createFakeElementPage } from './browserElementChatTestUtils.js';

suite('BrowserElementChat', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const chatResource = URI.parse('chat:/a');

	function create(host?: Partial<IBrowserElementChatHost>) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const submitted = store.add(new Emitter<IChatRequestSubmittedEvent>());
		const statuses: string[] = [];
		instantiationService.stub(IChatService, upcastPartial<IChatService>({ onDidSubmitRequest: submitted.event }));
		instantiationService.stub(IAccessibilityService, upcastPartial<IAccessibilityService>({ status: message => { statuses.push(String(message)); } }));
		instantiationService.stub(IAccessibleViewService, upcastPartial<IAccessibleViewService>({ getOpenAriaHint: () => null }));
		const chat = createFakeChatWidget(store, chatResource);
		const page = createFakeElementPage(store);
		const revealed: boolean[] = [];
		const attachedElements: boolean[] = [];
		const elementChat = store.add(instantiationService.createInstance(BrowserElementChat, {
			revealChatWidget: async preserveFocus => { revealed.push(preserveFocus); return chat.widget; },
			didAttachElement: attachImages => { attachedElements.push(attachImages); },
			...host,
		}));
		const attachment = store.add(new DisposableStore());
		elementChat.attach(page.model, attachment);
		const contextKeyService = instantiationService.get(IContextKeyService);
		return {
			chat, page, revealed, attachedElements, statuses, attachment,
			mode: () => contextKeyService.getContextKeyValue(CONTEXT_BROWSER_ELEMENT_SELECTION_MODE.key),
			submit: () => submitted.fire({ chatSessionResource: chatResource }),
		};
	}

	test('attaches a commented element, keeps its pin in sync with the chat input, and clears the pin when the request is submitted', async () => {
		const { chat, page, revealed, attachedElements, submit } = create();
		page.selectElement(createCommentedElementData('Make it blue'));
		await timeout(0);
		const afterComment = { input: chat.getInputText(), pinUpdates: page.commentUpdates.length };
		chat.appendToInput(' please');
		const afterEdit = page.commentUpdates[page.commentUpdates.length - 1];
		submit();
		const afterSubmit = page.commentUpdates[page.commentUpdates.length - 1];
		chat.appendToInput(' more');

		assert.deepStrictEqual({
			afterComment,
			attached: chat.attached.map(({ name, fullName, kind, value }) => ({ name, fullName, kind, value })),
			afterEdit,
			afterSubmit,
			pinUpdates: page.commentUpdates.length,
			revealedWithPreservedFocus: revealed,
			attachedEvents: attachedElements.length,
		}, {
			afterComment: { input: '@button#save Make it blue', pinUpdates: 1 },
			attached: [{
				name: 'button#save',
				fullName: 'button#save.primary',
				kind: 'element',
				value: [
					'Attached Element Context from Integrated Browser',
					'Element: button#save.primary',
					'URL: http://localhost:3000/',
					'HTML Path: body > button#save.primary',
					'Outer HTML:\n```html\n<button id="save" class="primary" data-element-id="save-button">Save</button>\n```',
					'Dimensions:\n- top: 2px\n- left: 1px\n- width: 30px\n- height: 10px',
					'CSS:\n```css\ncolor: red;\n```',
				].join('\n\n'),
			}],
			afterEdit: { comments: [{ elementId: 'e1', body: 'Make it blue please' }], pendingCommentIdsToDiscard: undefined },
			afterSubmit: { comments: [], pendingCommentIdsToDiscard: undefined },
			// Typing after the request was sent no longer updates the pin.
			pinUpdates: 3,
			revealedWithPreservedFocus: [true],
			attachedEvents: 1,
		});
	});

	test('attaches an element selected without a comment as a pill, without editing the chat input or tracking a pin', async () => {
		const { chat, page, revealed, attachedElements } = create();
		page.selectElement({ ...createCommentedElementData(''), comment: undefined });
		await timeout(0);

		assert.deepStrictEqual({
			input: chat.getInputText(),
			attached: chat.attached.map(({ name, kind }) => ({ name, kind })),
			references: chat.references.length,
			pinUpdates: page.commentUpdates,
			revealed,
			attachedEvents: attachedElements.length,
		}, {
			input: '',
			attached: [{ name: 'button#save', kind: 'element' }],
			references: 0,
			pinUpdates: [],
			revealed: [false],
			attachedEvents: 1,
		});
	});

	test('toggles selecting one element, switching to it from commenting and back, as the Integrated Browser does', () => {
		const { page } = create();
		toggleElementAddSelection(page.model);
		toggleElementCommentSelection(page.model);
		toggleElementAddSelection(page.model, { highlightFocusedElement: true });
		toggleElementAddSelection(page.model);

		assert.deepStrictEqual(page.selectionRequests, [
			{ enabled: true, options: { continuous: false, mode: 'select' } },
			{ enabled: true, options: { continuous: true, mode: 'comment' } },
			{ enabled: true, options: { highlightFocusedElement: true, continuous: false, mode: 'select' } },
			{ enabled: false, options: { continuous: false, mode: 'select' } },
		]);
	});

	test('removing a pin removes its comment and attachment from the chat input, and navigating or disposing the page detaches its pins', async () => {
		const removed = create();
		removed.page.selectElement(createCommentedElementData('Remove me'));
		await timeout(0);
		const attachmentId = removed.chat.attached[0].id;
		removed.page.removeComment('e1');

		const navigated = create();
		navigated.page.selectElement(createCommentedElementData('Navigate'));
		await timeout(0);
		navigated.page.navigate();
		navigated.chat.appendToInput(' later');

		const disposed = create();
		disposed.page.selectElement(createCommentedElementData('Dispose'));
		await timeout(0);
		const updatesBeforeDispose = disposed.page.commentUpdates.length;
		disposed.page.dispose();
		disposed.chat.appendToInput(' later');

		assert.deepStrictEqual({
			removed: { input: removed.chat.getInputText(), deletedOwnAttachment: removed.chat.deleted.includes(attachmentId) },
			navigated: { lastPins: navigated.page.commentUpdates[navigated.page.commentUpdates.length - 1], updates: navigated.page.commentUpdates.length },
			disposed: { newUpdates: disposed.page.commentUpdates.length - updatesBeforeDispose },
		}, {
			removed: { input: '', deletedOwnAttachment: true },
			// The pins are cleared once and are not synced afterwards.
			navigated: { lastPins: { comments: [] }, updates: 2 },
			disposed: { newUpdates: 0 },
		});
	});

	test('discards the pending comment when the content may not be attached or there is no chat to attach it to', async () => {
		const declined = create({ confirmContentAttachment: async () => false });
		declined.page.selectElement(createCommentedElementData('Declined'));
		await timeout(0);

		const noChat = create({ revealChatWidget: async () => undefined });
		noChat.page.selectElement(createCommentedElementData('No chat'));
		await timeout(0);

		assert.deepStrictEqual({
			declined: { attached: declined.chat.attached.length, pins: declined.page.commentUpdates },
			noChat: { pins: noChat.page.commentUpdates },
		}, {
			declined: { attached: 0, pins: [{ comments: [], pendingCommentIdsToDiscard: ['e1'] }] },
			noChat: { pins: [{ comments: [], pendingCommentIdsToDiscard: ['e1'] }] },
		});
	});

	test('announces the element selection mode, mirrors it in its context key, and resets it when the page is detached', () => {
		const { page, statuses, mode, attachment } = create();
		const idle = mode();
		void page.model.toggleElementSelection(true, { mode: BrowserElementSelectionMode.Comment, continuous: true });
		const commenting = mode();
		void page.model.toggleElementSelection(false);
		void page.model.toggleElementSelection(true, { mode: BrowserElementSelectionMode.Select });
		const selecting = mode();
		attachment.clear();

		assert.deepStrictEqual({ idle, commenting, selecting, detached: mode(), statuses }, {
			idle: undefined,
			commenting: 'comment',
			selecting: 'select',
			detached: undefined,
			statuses: [
				'Element commenting enabled. Press Enter to comment on the focused element.',
				'Element selection disabled.',
				'Element selection enabled. Press Enter to add the focused element to chat.',
			],
		});
	});
});
