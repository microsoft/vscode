/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../../base/browser/window.js';
import { Event } from '../../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { NullHoverService } from '../../../../../../../platform/hover/test/browser/nullHoverService.js';
import { parseWorkPresentation } from '../../../../../../../platform/agentHost/common/workPresentation.js';
import { IChatModel, IChatRequestModel } from '../../../../common/model/chatModel.js';
import { WorkPresentationAnnotator } from '../../../../browser/widget/chatContentParts/workPresentation/chatWorkPresentationAnnotator.js';
import { chatWorkPresentationRenderer, getWorkPresentationDecision } from '../../../../browser/widget/chatContentParts/workPresentation/chatWorkPresentationPart.js';

suite('Work presentation renderer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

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
			actionAfterNotification: { kind: 'action', label: 'Create PR' },
			reply: { kind: 'reply', text: 'Make it blue.' },
		});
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
