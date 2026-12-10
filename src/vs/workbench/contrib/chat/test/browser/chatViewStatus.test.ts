/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { IHoverOptions, IHoverWidget } from '../../../../../base/browser/ui/hover/hover.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ChatStatusEntry, ChatStatusItemService, IChatStatusItemService } from '../../browser/chatStatus/chatStatusItemService.js';
import { ChatViewStatusAvailableContext, ChatViewStatusContribution, openChatViewStatus } from '../../browser/chatStatus/chatViewStatus.js';

suite('ChatViewStatus', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function attach<T extends HTMLElement>(element: T): T {
		mainWindow.document.body.appendChild(element);
		store.add(toDisposable(() => element.remove()));
		return element;
	}

	const entry = (id: string, label: string, description: string): ChatStatusEntry => ({ id, label, description, detail: undefined, tooltip: undefined });

	test('the status item service tells when an entry comes or goes, apart from when one changes', () => {
		const service = new ChatStatusItemService();
		const events: string[] = [];
		store.add(service.onDidChangeEntries(() => events.push('entries')));
		store.add(service.onDidChange(e => events.push(`changed ${e.entry.id}`)));

		service.setOrUpdateEntry(entry('copilot.sessionSyncStatus', 'Session Sync', 'Not enabled'));
		service.setOrUpdateEntry(entry('copilot.sessionSyncStatus', 'Session Sync', 'Enabled'));
		service.deleteEntry('copilot.sessionSyncStatus');
		service.deleteEntry('copilot.sessionSyncStatus');

		assert.deepStrictEqual(events, ['entries', 'changed copilot.sessionSyncStatus', 'entries']);
	});

	test('its button in the Chat view\'s title waits for Copilot to show Session Sync or the index', () => {
		const entries: ChatStatusEntry[] = [];
		const changed = store.add(new Emitter<void>());
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IChatStatusItemService, new class extends mock<IChatStatusItemService>() {
			override readonly onDidChangeEntries = changed.event;
			override getEntries() {
				return entries;
			}
		}());
		const contextKeyService = instantiationService.get(IContextKeyService);
		store.add(instantiationService.createInstance(ChatViewStatusContribution));
		const available = () => contextKeyService.getContextKeyValue<boolean>(ChatViewStatusAvailableContext.key);

		const before = available();
		entries.push(entry('copilot.otelStatus', 'Monitoring', 'Off'));
		changed.fire();
		const otherStatusOnly = available();
		entries.push(entry('copilot.workspaceIndexStatus', 'Codebase Semantic Index', 'Ready'));
		changed.fire();

		assert.deepStrictEqual({ before, otherStatusOnly, withIndex: available() }, { before: false, otherStatusOnly: false, withIndex: true });
	});

	test('opens under its button with Session Sync first, then the index, and no other status, and closes on the next press', () => {
		const hovers: IHoverOptions[] = [];
		let open: IHoverWidget | undefined;
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IHoverService, new class extends mock<IHoverService>() {
			override showInstantHover(options: IHoverOptions): IHoverWidget {
				hovers.push(options);
				const hover: IHoverWidget = new class extends mock<IHoverWidget>() {
					override dispose(): void {
						if (open === hover) {
							open = undefined;
							options.onDidHide?.();
						}
					}
				}();
				return open = hover;
			}
			override getStickyHover(target: HTMLElement): IHoverWidget | undefined {
				return hovers[hovers.length - 1]?.target === target ? open : undefined;
			}
			override setupDelayedHover(): IDisposable {
				return Disposable.None;
			}
			override setupManagedHover() {
				return { dispose: () => { }, show: () => { }, hide: () => { }, update: () => { } };
			}
			override hideHover(): void {
				open?.dispose();
			}
		}());
		instantiationService.stub(IChatStatusItemService, new class extends mock<IChatStatusItemService>() {
			override readonly onDidChange = Event.None;
			override getEntries() {
				return [
					entry('copilot.workspaceIndexStatus', 'Codebase Semantic Index', 'Out of date'),
					entry('copilot.otelStatus', 'Monitoring', 'Off'),
					entry('copilot.sessionSyncStatus', 'Session Sync', 'Not enabled'),
				];
			}
		}());
		instantiationService.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
			override readonly quotas = {};
			override readonly entitlement = ChatEntitlement.ProPlus;
			override readonly sentiment = { completed: true };
			override readonly anonymous = false;
			override readonly hasByokModels = false;
		}());
		instantiationService.stub(IInlineCompletionsService, new class extends mock<IInlineCompletionsService>() {
			override readonly onDidChangeIsSnoozing = Event.None;
			override isSnoozing(): boolean {
				return false;
			}
		}());
		instantiationService.stub(IMarkdownRendererService, new class extends mock<IMarkdownRendererService>() {
			override render(markdown: IMarkdownString) {
				return { element: $('span', undefined, markdown.value), dispose: () => { } };
			}
		}());
		const button = attach($('a', { tabindex: '0', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }));

		instantiationService.invokeFunction(openChatViewStatus, button, false);
		const content = hovers[0]?.content as HTMLElement;
		const shown = {
			rows: Array.from(content.querySelectorAll('.contributed-section .collapsible-label'), label => label.textContent),
			target: hovers[0]?.target === button,
			trapFocus: hovers[0]?.trapFocus,
			expanded: button.getAttribute('aria-expanded'),
		};
		instantiationService.invokeFunction(openChatViewStatus, button, false);

		assert.deepStrictEqual({ ...shown, closed: !open, collapsed: button.getAttribute('aria-expanded'), hovers: hovers.length }, {
			rows: ['Session Sync', 'Codebase Semantic Index'],
			target: true,
			trapFocus: false,
			expanded: 'true',
			closed: true,
			collapsed: 'false',
			hovers: 1,
		});
	});
});
