/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorViewContentLabels } from '../../../../browser/viewParts/editorViewGpu/editorViewContentLabels.js';
import { createBareFontInfoFromRawSettings } from '../../../../common/config/fontInfoFromSettings.js';

suite('EditorViewContentLabels', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(css: string) {
		const root = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		root.className = 'monaco-editor';
		const style = mainWindow.document.head.appendChild(mainWindow.document.createElement('style'));
		style.textContent = css;
		store.add(toDisposable(() => {
			root.remove();
			style.remove();
		}));
		const labels = new EditorViewContentLabels(root);
		labels.setFontInfo(createBareFontInfoFromRawSettings({ fontFamily: 'monospace', fontSize: 10, lineHeight: 20 }, 1, true));
		const get = (classNames: string[], atLineStart = false, atLineEnd = false) => labels.get({ classNames, atLineStart, atLineEnd });
		return { root, labels, get };
	}

	test('measures margins, boxes and the white space that the line keeps', () => {
		const { get } = create(`
			.monaco-editor .plain::before { content: 'ab'; }
			.monaco-editor .spaced::before { content: ' ab '; }
			.monaco-editor .boxed::before { content: 'ab'; margin: 0 7px 0 2px; padding: 0 3px; border: 1px solid red; }
			.monaco-editor .fixed::before { content: ''; display: inline-block; width: 12px; height: 12px; }
		`);
		const plain = get(['plain'])!.width;
		const cell = plain / 2;
		assert.ok(cell > 0);
		const near = (actual: number | undefined, expected: number, message: string) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 0.1, `${message}: ${actual} instead of ${expected}`);
		near(get(['spaced'])?.width, plain + 2 * cell, 'between text');
		near(get(['spaced'], true)?.width, plain + cell, 'at the start of a line');
		near(get(['spaced'], true, true)?.width, plain, 'on an empty line');
		near(get(['boxed'])?.width, plain + 17, 'margin, padding and border');
		near(get(['fixed'])?.width, 12, 'fixed size');
		near(get(['plain', 'fixed'])?.width, plain + 12, 'two decorations');
	});

	test('leaves out what it cannot measure or place, and keeps the rest', () => {
		const { get } = create(`
			.monaco-editor .plain::before { content: 'ab'; }
			.monaco-editor .icon::before { content: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"); }
			.monaco-editor .counter::before { content: counter(a); }
			.monaco-editor .absolute::before { content: 'x'; position: absolute; }
			.monaco-editor .floating::before { content: 'x'; float: left; }
			.monaco-editor .hidden::before { content: 'x'; display: none; }
			.monaco-editor .after::after { content: 'x'; }
		`);
		for (const className of ['icon', 'counter', 'absolute', 'floating', 'hidden', 'after', 'missing-rule']) {
			assert.strictEqual(get([className]), undefined, className);
		}
		assert.deepStrictEqual(get(['icon', 'plain'])?.classNames, ['plain']);
	});

	test('measures again once a hidden editor has layout', () => {
		const { root, labels, get } = create(`.monaco-editor .plain::before { content: 'ab'; }`);
		root.style.display = 'none';
		assert.deepStrictEqual([get(['plain']), labels.unmeasured], [undefined, true]);
		const generation = labels.generation;
		root.style.display = '';
		assert.ok(get(['plain']));
		assert.deepStrictEqual([labels.unmeasured, labels.generation > generation], [false, true]);
	});

	test('reuses the elements of labels that move', () => {
		const { labels, get } = create(`.monaco-editor .plain::before { content: 'ab'; }`);
		const label = get(['plain'])!;
		const layout = { left: 0, width: 100, height: 100, scrollLeft: 5 };
		labels.show([{ label, left: 0, top: 0, height: 20 }, { label, left: 0, top: 20, height: 20 }], layout);
		const spans = Array.from(labels.domNode.domNode.querySelectorAll('.plain'));
		labels.show([{ label, left: 0, top: 40, height: 20 }], layout);
		const left = Array.from(labels.domNode.domNode.querySelectorAll('.plain'));
		assert.deepStrictEqual([spans.length, left.length, spans.includes(left[0])], [2, 1, true]);
	});
});
