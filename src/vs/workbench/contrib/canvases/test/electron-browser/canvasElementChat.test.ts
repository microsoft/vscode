/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ICanvasReference } from '../../../../common/canvasReference.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IChatWidget, IChatWidgetService } from '../../../chat/browser/chat.js';
import { IChatRequestSubmittedEvent, IChatService } from '../../../chat/common/chatService/chatService.js';
import { IBrowserViewModel } from '../../../browserView/common/browserView.js';
import { createCommentedElementData, createFakeChatWidget, createFakeElementPage, IFakeElementPage } from '../../../browserView/test/electron-browser/features/browserElementChatTestUtils.js';
import { ICanvasContextService } from '../../common/canvas.js';
import { CanvasElementChat } from '../../electron-browser/canvasElementChat.js';
import { CanvasView } from '../../electron-browser/canvasView.js';

suite('CanvasElementChat', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const reference: ICanvasReference = { providerId: 'agent-host', session: URI.parse('session:/a'), chat: URI.parse('backend-chat:/a'), canvas: URI.parse('canvas:/plan') };
	const ownerResource = URI.parse('frontend-chat:/owner');

	function create() {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const submitted = store.add(new Emitter<IChatRequestSubmittedEvent>());
		const owner = createFakeChatWidget(store, ownerResource);
		const lastFocused = createFakeChatWidget(store, URI.parse('frontend-chat:/last-focused'));
		const widgets = new Map<string, IChatWidget>([[ownerResource.toString(), owner.widget]]);
		const revealed: { readonly resource: string; readonly preserveFocus: boolean | undefined }[] = [];
		const resolvedOwners: ICanvasReference[] = [];
		instantiationService.stub(IChatService, upcastPartial<IChatService>({ onDidSubmitRequest: submitted.event }));
		instantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({
			lastFocusedWidget: lastFocused.widget,
			revealWidget: async () => lastFocused.widget,
			getWidgetBySessionResource: resource => widgets.get(resource.toString()),
			reveal: async (widget, preserveFocus) => { revealed.push({ resource: String(widget.viewModel?.sessionResource), preserveFocus }); return true; },
		}));
		instantiationService.stub(ICanvasContextService, upcastPartial<ICanvasContextService>({
			getFrontendChatResource: canvasOwner => { resolvedOwners.push({ ...canvasOwner, canvas: reference.canvas }); return ownerResource; },
		}));
		instantiationService.stub(IAccessibilityService, upcastPartial<IAccessibilityService>({ status: () => { } }));
		instantiationService.stub(IAccessibleViewService, upcastPartial<IAccessibleViewService>({ getOpenAriaHint: () => null }));
		const livePage = observableValue<IBrowserViewModel | undefined>('livePage', undefined);
		const focused: string[] = [];
		const view = upcastPartial<CanvasView>({
			livePage,
			input: { reference, canvas: observableValue('canvas', undefined), membershipPending: observableValue('membershipPending', false) },
			focus: () => { focused.push('view'); },
		});
		const contextKeyService = instantiationService.get(IContextKeyService);
		const elementChat = store.add(instantiationService.createInstance(CanvasElementChat, view));
		return {
			owner, lastFocused, revealed, resolvedOwners, focused, elementChat,
			show: (page: IFakeElementPage | undefined) => livePage.set(page?.model, undefined),
			isLive: () => contextKeyService.getContextKeyValue('canvasPageLive'),
			mode: () => contextKeyService.getContextKeyValue('browserElementSelectionMode'),
			submit: () => submitted.fire({ chatSessionResource: ownerResource }),
		};
	}

	test('puts a comment on an element into the chat input of the chat that owns the canvas, not the chat that was focused last', async () => {
		const { owner, lastFocused, revealed, resolvedOwners, show } = create();
		const page = createFakeElementPage(store);
		show(page);
		page.selectElement(createCommentedElementData('Make it blue'));
		await timeout(0);

		assert.deepStrictEqual({
			owner: { input: owner.getInputText(), attached: owner.attached.map(entry => entry.name), pins: page.commentUpdates },
			lastFocused: { input: lastFocused.getInputText(), attached: lastFocused.attached.length },
			revealed,
			ownerLookups: resolvedOwners.map(lookup => lookup.chat.toString()),
		}, {
			owner: { input: '@button#save Make it blue', attached: ['button#save'], pins: [{ comments: [{ elementId: 'e1', body: 'Make it blue' }], pendingCommentIdsToDiscard: undefined }] },
			lastFocused: { input: '', attached: 0 },
			// The chat is revealed without taking focus from the page while comments are being made.
			revealed: [{ resource: ownerResource.toString(), preserveFocus: true }],
			ownerLookups: ['backend-chat:/a'],
		});
	});

	test('puts an element that is added without a comment into the chat that owns the canvas as a pill only, with no input text edit and no pin', async () => {
		const { owner, lastFocused, revealed, elementChat, show, mode, focused } = create();
		const page = createFakeElementPage(store);
		show(page);
		elementChat.toggleAddElement({ highlightFocusedElement: true });
		const selecting = mode();
		page.selectElement({ ...createCommentedElementData(''), comment: undefined });
		await timeout(0);

		assert.deepStrictEqual({
			selecting,
			requests: page.selectionRequests,
			owner: { input: owner.getInputText(), attached: owner.attached.map(entry => entry.name), pins: page.commentUpdates },
			lastFocused: lastFocused.attached.length,
			revealed,
			focusedView: focused.length,
		}, {
			selecting: 'select',
			requests: [{ enabled: true, options: { highlightFocusedElement: true, continuous: false, mode: 'select' } }],
			owner: { input: '', attached: ['button#save'], pins: [] },
			lastFocused: 0,
			revealed: [{ resource: ownerResource.toString(), preserveFocus: false }],
			focusedView: 1,
		});
	});

	test('toggles commenting on the page only while it is live, and stops selecting elements on request', () => {
		const { elementChat, focused, show, isLive, mode } = create();
		const page = createFakeElementPage(store);
		elementChat.toggleComments();
		const withoutPage = { live: isLive(), requests: page.selectionRequests.length };
		show(page);
		const live = isLive();
		elementChat.toggleComments({ highlightFocusedElement: true });
		const commenting = mode();
		elementChat.toggleComments();
		const toggledOff = mode();
		elementChat.toggleComments();
		elementChat.stopSelection();
		show(undefined);

		assert.deepStrictEqual({ withoutPage, live, commenting, toggledOff, stopped: mode(), requests: page.selectionRequests, closed: isLive(), focusedView: focused.length }, {
			withoutPage: { live: false, requests: 0 },
			live: true,
			commenting: 'comment',
			toggledOff: undefined,
			stopped: undefined,
			requests: [
				{ enabled: true, options: { highlightFocusedElement: true, continuous: true, mode: 'comment' } },
				{ enabled: false, options: { continuous: true, mode: 'comment' } },
				{ enabled: true, options: { continuous: true, mode: 'comment' } },
				{ enabled: false, options: undefined },
			],
			closed: false,
			focusedView: 3,
		});
	});

	test('stops selecting and clears the pins when the request is submitted, and detaches the pins when the canvas closes', async () => {
		const { owner, elementChat, show, submit, mode } = create();
		const submitting = createFakeElementPage(store);
		show(submitting);
		elementChat.toggleComments();
		submitting.selectElement(createCommentedElementData('Before submit'));
		await timeout(0);
		const commentingBeforeSubmit = mode();
		submit();

		const closing = createFakeElementPage(store);
		show(closing);
		closing.selectElement(createCommentedElementData('Before close'));
		await timeout(0);
		const updatesBeforeClose = closing.commentUpdates.length;
		show(undefined);
		closing.dispose();
		owner.appendToInput(' later');

		assert.deepStrictEqual({
			commentingBeforeSubmit,
			submitted: { selecting: submitting.selectionRequests.map(request => request.enabled), lastPins: submitting.commentUpdates[submitting.commentUpdates.length - 1] },
			closed: { mode: mode(), newPinUpdates: closing.commentUpdates.length - updatesBeforeClose },
		}, {
			commentingBeforeSubmit: 'comment',
			submitted: { selecting: [true, false], lastPins: { comments: [], pendingCommentIdsToDiscard: undefined } },
			closed: { mode: undefined, newPinUpdates: 0 },
		});
	});
});
