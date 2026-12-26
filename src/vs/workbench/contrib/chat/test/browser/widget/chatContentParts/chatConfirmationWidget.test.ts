/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Separator } from '../../../../../../../base/common/actions.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../../../base/common/async.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IMarkdownRendererService } from '../../../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { workbenchInstantiationService } from '../../../../../../test/browser/workbenchTestServices.js';
import { ChatCustomConfirmationWidget, ChatQueryTitlePart, SimpleChatConfirmationWidget, type IChatConfirmationButton } from '../../../../browser/widget/chatContentParts/chatConfirmationWidget.js';
import type { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { ChatTerminalToolExplanation } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatTerminalToolExplanation.js';
import { IChatSideChatService } from '../../../../common/chatSideChatService.js';

suite('ChatTerminalToolExplanation', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('explains only the current command in a fresh side chat, disabling repeated requests while pending', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const pending = new DeferredPromise<void>();
		const ask = sinon.spy(() => pending.p);
		instantiationService.stub(IChatSideChatService, { canAskInSideChat: () => true, askInSideChat: ask });
		let command = 'original';
		const resource = URI.parse('test:///secondary');
		const explanation = store.add(instantiationService.createInstance(ChatTerminalToolExplanation, resource, 'turn', () => command));
		const disabled: boolean[] = [];
		store.add(explanation.button!.onDidChangeDisablement!(value => disabled.push(value)));
		command = '  edited command  ';
		const first = explanation.explain();
		await explanation.explain();
		const disabledWhilePending = explanation.button!.disabled;
		await pending.complete();
		await first;
		assert.deepStrictEqual({
			calls: ask.getCalls().map(call => call.args),
			disabled, disabledWhilePending, disabledAfter: explanation.button!.disabled,
		}, {
			calls: [[resource, 'Explain what this terminal command will do. Do not run it.\n\n`edited command`', undefined, { sourceTurnId: 'turn', includeSourceContext: false }]],
			disabled: [true, false], disabledWhilePending: true, disabledAfter: false,
		});
	});

	test('formats shell backticks as part of the command rather than markdown delimiters', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const ask = sinon.spy(async (_resource: URI, _query: string) => { });
		instantiationService.stub(IChatSideChatService, { canAskInSideChat: () => true, askInSideChat: ask });
		const explanation = store.add(instantiationService.createInstance(ChatTerminalToolExplanation, URI.parse('test:///chat'), 'turn', () => 'echo `pwd`'));

		await explanation.explain();

		assert.strictEqual(ask.firstCall.args[1], 'Explain what this terminal command will do. Do not run it.\n\n`` echo `pwd` ``');
	});

	for (const [name, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
		test(`preserves multiline commands with ${name} line endings and embedded backtick fences`, async () => {
			const instantiationService = workbenchInstantiationService(undefined, store);
			const ask = sinon.spy(async (_resource: URI, _query: string) => { });
			instantiationService.stub(IChatSideChatService, { canAskInSideChat: () => true, askInSideChat: ask });
			const command = ['cat <<\'EOF\'', 'first line', '', '```', 'last line', 'EOF'].join(eol);
			const explanation = store.add(instantiationService.createInstance(ChatTerminalToolExplanation, URI.parse('test:///chat'), 'turn', () => command));

			await explanation.explain();

			assert.strictEqual(ask.firstCall.args[1], `Explain what this terminal command will do. Do not run it.\n\n\`\`\`\`\n${command}\n\`\`\`\``);
		});
	}

	test('omits unsupported explanations and reports failures without leaving the action disabled', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		let supported = false;
		instantiationService.stub(IChatSideChatService, { canAskInSideChat: () => supported, askInSideChat: async () => { throw new Error('Unavailable'); } });
		const error = sinon.spy();
		instantiationService.stub(INotificationService, 'error', error);
		const explanation = store.add(instantiationService.createInstance(ChatTerminalToolExplanation, URI.parse('test:///chat'), undefined, () => 'command'));
		const unsupported = explanation.button;
		supported = true;
		await explanation.explain();
		assert.deepStrictEqual({ unsupported, disabled: explanation.button!.disabled, errors: error.getCalls().map(call => call.args[0]) }, {
			unsupported: undefined, disabled: false, errors: ['The side chat could not be started: Unavailable'],
		});
	});
});

suite('ChatQueryTitlePart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('renders plain tool titles without the markdown pipeline', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const render = sinon.spy(instantiationService.get(IMarkdownRendererService), 'render');
		const titles: string[] = [];
		for (let i = 0; i < 200; i++) {
			const container = document.createElement('div');
			const title = `<tool-${i}> **literal** [details] $(check)`;
			store.add(instantiationService.createInstance(ChatQueryTitlePart, container, title, undefined, undefined));
			titles.push(container.textContent?.replace(/\u00a0/g, ' ') ?? '');
			assert.strictEqual(container.querySelector('a, img, strong, .codicon'), null);
		}
		assert.deepStrictEqual({ markdownRenders: render.callCount, first: titles[0], last: titles[199] }, {
			markdownRenders: 0,
			first: '<tool-0> **literal** [details] $(check)',
			last: '<tool-199> **literal** [details] $(check)',
		});
	});

	test('keeps markdown titles on the sanitized rendering path', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const render = sinon.spy(instantiationService.get(IMarkdownRendererService), 'render');
		const container = document.createElement('div');
		const title = new MarkdownString('Read **file** [details](https://example.com)<script>alert(1)</script>');
		const part = store.add(instantiationService.createInstance(ChatQueryTitlePart, container, title, undefined, undefined));
		const formatted = !!container.querySelector('strong');
		const unsafe = !!container.querySelector('script');
		part.title = 'Done';
		assert.deepStrictEqual({ formatted, unsafe, text: container.textContent, markdownRenders: render.callCount }, {
			formatted: true, unsafe: false, text: 'Done', markdownRenders: 1,
		});
	});

	test('preserves the markup of escaped plain text, links, and multiline titles', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const renderer = instantiationService.get(IMarkdownRendererService);
		for (const text of ['', 'Read file.ts', '  spaced\ttext  ', '<img src=x onerror=alert(1)> **literal** $(check)', '&copy; &amp;', 'Visit https://example.com', 'Contact test@example.com', 'First line\nSecond line', 'x'.repeat(100_001)]) {
			const expected = store.add(renderer.render(new MarkdownString('', { supportThemeIcons: true }).appendText(text)));
			const container = document.createElement('div');
			store.add(instantiationService.createInstance(ChatQueryTitlePart, container, text, undefined, undefined));
			assert.strictEqual(container.firstElementChild?.outerHTML, expected.element.outerHTML, text.slice(0, 100));
		}
	});

	test('applies initial markdown options without rendering the title twice', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const render = sinon.spy(instantiationService.get(IMarkdownRendererService), 'render');
		const container = document.createElement('div');
		store.add(instantiationService.createInstance(ChatQueryTitlePart, container, new MarkdownString('Visit https://example.com'), undefined, {
			markdownRenderOptions: { markedOptions: { gfm: false } },
		}));
		assert.deepStrictEqual({ markdownRenders: render.callCount, hasLink: !!container.querySelector('a') }, {
			markdownRenders: 1, hasLink: false,
		});
	});
});

suite('ChatCustomConfirmationWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createWidget(buttons: IChatConfirmationButton<boolean>[]): ChatCustomConfirmationWidget<boolean> {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const message = mainWindow.document.createElement('div');
		const widget = store.add(instantiationService.createInstance(
			ChatCustomConfirmationWidget<boolean>,
			{} as IChatContentPartRenderContext,
			{ title: 'Confirm', message, buttons }
		));
		mainWindow.document.body.appendChild(widget.domNode);
		store.add(toDisposable(() => widget.domNode.remove()));
		return widget;
	}

	function button(label: string, moreActions?: IChatConfirmationButton<boolean>[]): IChatConfirmationButton<boolean> {
		return { label, data: true, moreActions };
	}

	test('mounts the labelled focus target around the approval controls without moving focus', () => {
		const input = mainWindow.document.createElement('input');
		mainWindow.document.body.appendChild(input);
		store.add(toDisposable(() => input.remove()));
		input.focus();
		const widget = createWidget([button('Allow Once'), button('Skip')]);

		assert.strictEqual(mainWindow.document.activeElement, input);
		const confirmation = widget.domNode.closest<HTMLElement>('.chat-confirmation-widget-container[tabindex]');
		assert.ok(confirmation?.isConnected);
		assert.strictEqual(confirmation, widget.domNode);
		assert.strictEqual(confirmation.getAttribute('role'), 'group');
		assert.ok(confirmation.getAttribute('aria-label')?.includes('Confirm'));
		assert.deepStrictEqual([...confirmation.querySelectorAll('.monaco-button')].map(element => element.textContent), ['Allow Once', 'Skip']);
		confirmation.focus();
		assert.strictEqual(mainWindow.document.activeElement, confirmation);
	});

	test('hides and restores the mounted approval controls', () => {
		const widget = createWidget([button('Allow Once'), button('Skip')]);
		const controls = widget.domNode.querySelector('.chat-confirmation-widget-buttons');
		assert.ok(controls);
		widget.setShowButtons(false);
		assert.ok(controls.matches('.chat-confirmation-widget-container.hideButtons .chat-confirmation-widget-buttons'));
		widget.setShowButtons(true);
		assert.ok(!controls.matches('.chat-confirmation-widget-container.hideButtons .chat-confirmation-widget-buttons'));
	});

	test('runs the current primary action with its original button data', () => {
		const widget = createWidget([button('Allow Once', [button('Always Allow')]), button('Skip')]);
		const clicks: { label: string; data: boolean; isTouchClick: boolean }[] = [];
		store.add(widget.onDidClick(({ button, isTouchClick }) => clicks.push({ label: button.label, data: button.data, isTouchClick })));

		widget.runPrimaryAction();
		widget.updateButtons([{ label: 'Deny Once', data: false, moreActions: [button('Always Deny')] }]);
		widget.runPrimaryAction();
		widget.updateButtons([]);
		widget.runPrimaryAction();

		assert.deepStrictEqual(clicks, [
			{ label: 'Allow Once', data: true, isTouchClick: false },
			{ label: 'Deny Once', data: false, isTouchClick: false },
		]);
	});

	test('does not run a disabled primary action or fall through to a secondary action', () => {
		const disablement = store.add(new Emitter<boolean>());
		const widget = createWidget([
			{ ...button('Reveal Selected'), disabled: true, onDidChangeDisablement: disablement.event },
			{ label: 'Cancel', data: false, isSecondary: true },
		]);
		const clicks: string[] = [];
		store.add(widget.onDidClick(({ button }) => clicks.push(button.label)));

		widget.runPrimaryAction();
		const initiallyDisabled = [...clicks];
		disablement.fire(false);
		widget.runPrimaryAction();
		disablement.fire(true);
		widget.runPrimaryAction();

		assert.deepStrictEqual({ initiallyDisabled, clicks }, { initiallyDisabled: [], clicks: ['Reveal Selected'] });
	});

	test('renders a dropdown only when a button has an additional action', () => {
		const widget = createWidget([
			button('Allow'),
			button('Allow Empty', []),
			{ ...button('Allow Separator'), moreActions: [new Separator()] },
			button('Allow More', [button('Always Allow')]),
		]);

		assert.deepStrictEqual(
			[...widget.domNode.querySelectorAll('.monaco-button-dropdown')].map(element => element.textContent),
			['Allow More']
		);
	});

	test('preserves focused button when buttons reorder', () => {
		const widget = createWidget([button('Allow'), button('Skip')]);
		const initialButtons = widget.domNode.querySelectorAll<HTMLElement>('.monaco-button');
		initialButtons[1].focus();

		const updatedButtons = [button('Skip'), button('Allow', [button('Always Allow')])];
		widget.updateButtons(updatedButtons);
		const renderedButtons = widget.domNode.querySelectorAll<HTMLElement>('.monaco-button');
		assert.strictEqual(mainWindow.document.activeElement, renderedButtons[0]);
	});

	test('preserves focus on dropdown control', () => {
		const widget = createWidget([button('Allow', [button('Always Allow')]), button('Skip')]);
		let renderedButtons = widget.domNode.querySelectorAll<HTMLElement>('.monaco-button');
		renderedButtons[1].focus();

		widget.updateButtons([button('Skip'), button('Allow', [button('Always Allow')])]);
		renderedButtons = widget.domNode.querySelectorAll<HTMLElement>('.monaco-button');
		assert.strictEqual(mainWindow.document.activeElement, renderedButtons[2]);
	});

	test('does not move focus when focused button is removed', () => {
		const widget = createWidget([button('Allow'), button('Skip')]);
		const initialButtons = widget.domNode.querySelectorAll<HTMLElement>('.monaco-button');
		initialButtons[1].focus();

		widget.updateButtons([button('Allow')]);
		const renderedButton = widget.domNode.querySelector<HTMLElement>('.monaco-button');
		assert.notStrictEqual(mainWindow.document.activeElement, renderedButton);
	});

	test('does not move focus from outside the widget', () => {
		const widget = createWidget([button('Allow'), button('Skip')]);
		const externalButton = mainWindow.document.createElement('button');
		mainWindow.document.body.appendChild(externalButton);
		store.add(toDisposable(() => externalButton.remove()));
		externalButton.focus();

		widget.updateButtons([button('Skip'), button('Allow')]);
		assert.strictEqual(mainWindow.document.activeElement, externalButton);
	});
});

suite('SimpleChatConfirmationWidget accessibility', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('mounts the labelled focus target and preserves button visibility controls', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const widget = store.add(instantiationService.createInstance(
			SimpleChatConfirmationWidget<boolean>,
			{} as IChatContentPartRenderContext,
			{ title: 'Confirm action', message: 'Review the requested action', buttons: [{ label: 'Allow', data: true }] }
		));
		mainWindow.document.body.appendChild(widget.domNode);
		store.add(toDisposable(() => widget.domNode.remove()));

		const confirmation = widget.domNode.closest<HTMLElement>('.chat-confirmation-widget-container[tabindex]');
		assert.ok(confirmation?.isConnected);
		assert.strictEqual(confirmation, widget.domNode);
		assert.strictEqual(confirmation.getAttribute('role'), 'group');
		assert.ok(confirmation.getAttribute('aria-label')?.includes('Review the requested action'));
		confirmation.focus();
		assert.strictEqual(mainWindow.document.activeElement, confirmation);
		const controls = confirmation.querySelector('.chat-buttons-container');
		assert.ok(controls);
		widget.setShowButtons(false);
		assert.ok(controls.matches('.chat-confirmation-widget-container.hideButtons .chat-buttons-container'));
		widget.setShowButtons(true);
		assert.ok(!controls.matches('.chat-confirmation-widget-container.hideButtons .chat-buttons-container'));
	});
});
