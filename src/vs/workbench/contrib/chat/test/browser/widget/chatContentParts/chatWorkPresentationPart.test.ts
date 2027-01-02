/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Event } from '../../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILayoutService } from '../../../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { parseWorkPresentation, WORK_PRESENTATION_LANGUAGE_ID } from '../../../../../../../platform/agentHost/common/workPresentation.js';
import { IChatWidget, IChatWidgetService } from '../../../../browser/chat.js';
import { EditorPool } from '../../../../browser/widget/chatContentParts/chatContentCodePools.js';
import { IChatContentPartRenderContext } from '../../../../browser/widget/chatContentParts/chatContentParts.js';
import { IChatOutputPartStateCache } from '../../../../browser/widget/chatContentParts/chatOutputPartStateCache.js';
import { IChatService } from '../../../../common/chatService/chatService.js';
import { IChatModel, IChatRequestModel } from '../../../../common/model/chatModel.js';
import { IChatResponseViewModel } from '../../../../common/model/chatViewModel.js';
import { WorkPresentationAnnotator } from '../../../../browser/widget/chatContentParts/workPresentation/chatWorkPresentationAnnotator.js';
import { chatWorkPresentationRenderer, getWorkPresentationDecision } from '../../../../browser/widget/chatContentParts/workPresentation/chatWorkPresentationPart.js';

function createElement(store: Pick<DisposableStore, 'add'>, source: string, requests: IChatRequestModel[], sent: (string | undefined)[]): HTMLElement {
	const instantiationService = store.add(new TestInstantiationService());
	instantiationService.stub(IChatService, { getSession: () => upcastPartial<IChatModel>({ getRequests: () => requests, onDidChange: Event.None }) });
	instantiationService.stub(IChatWidgetService, { getWidgetBySessionResource: () => upcastPartial<IChatWidget>({ acceptInput: async query => { sent.push(query); return undefined; } }) });
	instantiationService.stub(IChatOutputPartStateCache, { get: () => undefined, set: () => { } });
	instantiationService.stub(IContextMenuService, {});
	instantiationService.stub(IOpenerService, {});
	instantiationService.stub(ILayoutService, {});
	instantiationService.stub(IHoverService, NullHoverService);
	instantiationService.stub(IFileService, { readFile: () => new Promise<never>(() => { }) });
	return store.add(chatWorkPresentationRenderer.createPart(
		instantiationService,
		{ codeBlockIndex: 0, element: upcastPartial<IChatResponseViewModel>({ id: 'response', requestId: 'presented', setVote: () => { } }), text: source, languageId: WORK_PRESENTATION_LANGUAGE_ID, chatSessionResource: URI.parse('test-session:/1') },
		upcastPartial<IChatContentPartRenderContext>({ currentWidth: observableValue('currentWidth', 400) }),
		upcastPartial<EditorPool>({}),
		() => { },
	)).element;
}

suite('Work presentation renderer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('describes what the presentation shows, including the default labels and actions of variants', () => {
		assert.deepStrictEqual(chatWorkPresentationRenderer.describe(JSON.stringify({
			title: 'Two toolbar designs',
			solution: 'Built both.',
			variants: [
				{ id: 'A', title: 'Inline', media: [{ type: 'image', path: 'file:///tmp/a.png', caption: 'Inline toolbar' }], action: { label: 'Use Inline', prompt: 'Use A.' } },
				{ id: 'B', title: 'Floating', summary: 'Takes less room.' },
			],
		}))?.split('\n'), [
			'Two toolbar designs',
			'Change: Built both.',
			'Option A: Inline',
			'- Screenshot (image): Inline toolbar',
			'Option B: Floating. Takes less room.',
			'Actions: Use Inline, Use B',
		]);
	});

	test('takes the decision from the user\'s next request, skipping system notifications', () => {
		const { presentation } = parseWorkPresentation(JSON.stringify({ title: 'T', solution: 'S', actions: [{ label: 'Create PR', prompt: 'Create a pull request.' }] }));
		const request = (id: string, text: string, isSystemInitiated?: boolean) => upcastPartial<IChatRequestModel>({ id, message: { text, parts: [] }, isSystemInitiated });
		const decide = (...later: IChatRequestModel[]) => getWorkPresentationDecision(upcastPartial<IChatModel>({ getRequests: () => [request('presented', 'Fix it'), ...later] }), 'presented', presentation!);
		assert.deepStrictEqual({
			none: decide(),
			onlyNotification: decide(request('note', 'The pull request checks failed.', true)),
			actionAfterNotification: decide(request('note', 'The pull request checks failed.', true), request('reply', 'Create a pull request.')),
			reply: decide(request('reply', 'Make it blue.')),
		}, {
			none: undefined,
			onlyNotification: undefined,
			actionAfterNotification: { kind: 'action', actionIndex: 0, label: 'Create PR' },
			reply: { kind: 'reply', text: 'Make it blue.' },
		});
	});

	test('keeps the actions available after the user decided, and marks only the chosen one when labels repeat', () => {
		const source = JSON.stringify({ title: 'T', solution: 'S', actions: [{ label: 'Create PR', prompt: 'Create a pull request in vscode.' }, { label: 'Create PR', prompt: 'Create a pull request in vscode-docs.' }] });
		const request = (id: string, text: string) => upcastPartial<IChatRequestModel>({ id, message: { text, parts: [] } });
		const requests = [request('presented', 'Fix it'), request('next', 'Create a pull request in vscode-docs.')];
		const sent: (string | undefined)[] = [];
		const element = createElement(store, source, requests, sent);

		const buttons = [...element.querySelectorAll<HTMLElement>('.chat-wp-actions .monaco-button')];
		buttons.at(0)?.click();
		assert.deepStrictEqual({
			buttons: buttons.map(button => ({ label: button.textContent, enabled: !button.classList.contains('disabled'), checkMark: !!button.querySelector('.codicon-check'), description: button.getAttribute('aria-description') })),
			decision: element.querySelector('.chat-wp-decision')?.textContent,
			sent,
		}, {
			buttons: [
				{ label: 'Create PR', enabled: true, checkMark: false, description: null },
				{ label: 'Create PR', enabled: true, checkMark: true, description: 'You chose this action' },
			],
			decision: 'You chose "Create PR"',
			sent: ['Create a pull request in vscode.'],
		});
	});
});

suite('App test result', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const source = JSON.stringify({
		title: 'Promo codes',
		solution: '1 of 2 checks failed',
		media: [{
			type: 'video', path: 'file:///test.mp4', checks: [
				{ title: 'Valid code', passed: true, start: 0, end: 2, expected: '€43.20', found: '€43.20' },
				{ title: 'Expired code', passed: false, start: 2, end: 5, expected: 'This code has expired', found: 'Not on the page' },
			]
		}],
		actions: [{ label: 'Fix and Retest', prompt: 'Fix it.' }],
	});

	test('shows the checks as bars and rows, which move the recording', () => {
		const element = createElement(store, source, [], []);
		const video = element.querySelector('video')!;
		const slider = element.querySelector('input')!;
		const rows = [...element.querySelectorAll<HTMLElement>('.chat-wp-check')];
		const state = () => ({ time: video.currentTime, position: slider.ariaValueText, current: rows.findIndex(row => row.ariaCurrent === 'true') });
		const drag = (time: number, seeking: boolean) => {
			Object.defineProperty(video, 'seeking', { value: seeking, configurable: true });
			slider.valueAsNumber = time;
			slider.dispatchEvent(new CustomEvent('input'));
			return state();
		};
		const opened = state();
		const dragged = [drag(1, false), drag(2.5, true), drag(3.5, true)];
		Object.defineProperty(video, 'seeking', { value: false });
		video.dispatchEvent(new CustomEvent('seeked'));
		assert.deepStrictEqual({
			opened,
			dragged,
			moved: state(),
			played: rows.map(row => { row.click(); return video.currentTime; }),
			bars: [...element.querySelectorAll<HTMLElement>('.chat-wp-timeline-progress')].map(({ style }) => [style.left, style.right, style.background]),
			verdict: element.querySelector('.chat-wp-decision')?.textContent,
			rows: rows.map(row => `${row.querySelector('.codicon')?.ariaLabel}: ${row.textContent}`),
			actions: [...element.querySelectorAll('.chat-wp-actions .monaco-button')].map(button => button.textContent),
		}, {
			opened: { time: 0, position: '0:00 / 0:05', current: 0 },
			// The controls follow at once, the recording when it is done with the last jump.
			dragged: [{ time: 1, position: '0:01 / 0:05', current: 0 }, { time: 1, position: '0:02 / 0:05', current: 1 }, { time: 1, position: '0:03 / 0:05', current: 1 }],
			moved: { time: 3.5, position: '0:03 / 0:05', current: 1 },
			played: [0, 2],
			bars: [['0%', 'calc(60% + 3px)', 'var(--vscode-charts-green)'], ['40%', 'calc(0% + 3px)', 'var(--vscode-charts-red)']],
			verdict: '1 of 2 checks failedPromo codes',
			rows: ['Passed: Valid code€43.20', 'Failed: Expired codeExpectedThis code has expiredFoundNot on the page'],
			actions: ['Fix and Retest'],
		});
	});

	test('describes the checks', () => {
		assert.deepStrictEqual(chatWorkPresentationRenderer.describe(source)?.split('\n').slice(4, 7), [
			'Checks:',
			'- Passed: Valid code, €43.20',
			'- Failed: Expired code, expected This code has expired, found Not on the page',
		]);
	});
});

suite('Work presentation annotator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('restores focus when cancelled, but leaves it to whoever handles the submission', async () => {
		const container = mainWindow.document.body.appendChild(dom.$('div'));
		store.add(toDisposable(() => container.remove()));
		const opener = dom.append(container, dom.$<HTMLButtonElement>('button'));
		const input = dom.append(container, dom.$<HTMLInputElement>('input'));
		const source = { label: 'Frame', image: dom.$<HTMLCanvasElement>('canvas'), width: 4, height: 3 };
		const clickButton = (label: string) => [...container.querySelectorAll<HTMLElement>('.chat-wp-annotator-buttons .monaco-button')].find(button => button.textContent === label)?.click();

		opener.focus();
		store.add(new WorkPresentationAnnotator(source, container, opener, NullHoverService));
		clickButton('Cancel');
		const focusAfterCancel = mainWindow.document.activeElement === opener;

		opener.focus();
		const annotator = store.add(new WorkPresentationAnnotator(source, container, opener, NullHoverService));
		store.add(annotator.onDidSubmit(() => input.focus()));
		const closed = Event.toPromise(annotator.onDidClose);
		clickButton('Add to Chat');
		await closed;

		assert.deepStrictEqual({ focusAfterCancel, focusAfterSubmit: mainWindow.document.activeElement === input }, { focusAfterCancel: true, focusAfterSubmit: true });
	});
});
