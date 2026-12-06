/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as vscode from 'vscode';
import { findDiffNavigationTarget } from '../preview/diffNavigation';
import { MarkdownPreviewLineDiffProvider } from '../preview/lineDiff';
import { navigateDiffSession } from '../preview/previewManager';
import { notifyDiffScrollLine } from '../util/diffScrollState';

suite('Markdown preview diff navigation', () => {
	test('exposes custom editor diff navigation direction values at runtime', () => {
		assert.deepStrictEqual([
			vscode.CustomEditorDiffChangeDirection.Next,
			vscode.CustomEditorDiffChangeDirection.Previous,
		], [1, 2]);
	});

	test('chooses next and previous stops with wraparound and rounded top lines', () => {
		const stops = [
			{ originalLine: 0, originalLineCount: 1, modifiedLine: 2, modifiedLineCount: 1 },
			{ originalLine: 8, originalLineCount: 1, modifiedLine: 10, modifiedLineCount: 1 },
			{ originalLine: 15, originalLineCount: 1, modifiedLine: 20, modifiedLineCount: 1 },
		];

		assert.deepStrictEqual([
			findDiffNavigationTarget(stops, 0, 'next', undefined),
			findDiffNavigationTarget(stops, 10, 'next', undefined),
			findDiffNavigationTarget(stops, 25, 'next', undefined),
			findDiffNavigationTarget(stops, 10, 'previous', undefined),
			findDiffNavigationTarget(stops, 1, 'previous', undefined),
			findDiffNavigationTarget(stops, 9.6, 'next', undefined),
		], [0, 2, 0, 0, 2, 2]);
	});

	test('uses the last stop to navigate between changes on the same line', () => {
		const stops = [
			{ originalLine: 0, originalLineCount: 1, modifiedLine: 5, modifiedLineCount: 1 },
			{ originalLine: 3, originalLineCount: 1, modifiedLine: 5, modifiedLineCount: 1 },
			{ originalLine: 8, originalLineCount: 1, modifiedLine: 9, modifiedLineCount: 1 },
		];

		assert.deepStrictEqual([
			findDiffNavigationTarget(stops, 5, 'next', 0),
			findDiffNavigationTarget(stops, 5, 'next', 1),
			findDiffNavigationTarget(stops, 5, 'previous', 1),
		], [1, 2, 0]);
	});

	test('reveals the next change in both previews', async () => {
		const revealedChanges: { side: 'original' | 'modified'; line: number; lineCount: number }[] = [];
		const session: NonNullable<Parameters<typeof navigateDiffSession>[0]> = {
			lineDiffProvider: {
				getNavigationStops: async () => [
					{ originalLine: 8, originalLineCount: 2, modifiedLine: 10, modifiedLineCount: 1 },
					{ originalLine: 20, originalLineCount: 3, modifiedLine: 23, modifiedLineCount: 2 },
				],
			},
			originalPreview: {
				revealDiffChange: (line, lineCount) => {
					revealedChanges.push({ side: 'original', line, lineCount });
				},
			},
			modifiedPreview: {
				topLine: 10,
				revealDiffChange: (line, lineCount) => {
					revealedChanges.push({ side: 'modified', line, lineCount });
				},
			},
			lastIndex: undefined,
		};
		const cancellation = new vscode.CancellationTokenSource();
		try {
			await navigateDiffSession(session, 'next', cancellation.token);
		} finally {
			cancellation.dispose();
		}

		assert.deepStrictEqual(revealedChanges, [
			{ side: 'modified', line: 23, lineCount: 2 },
			{ side: 'original', line: 20, lineCount: 3 },
		]);
		assert.strictEqual(session.lastIndex, 1);
	});

	test('forwards notes-style paragraph and fenced-code stops with per-pane line counts', async () => {
		const createNotes = (introSecondLine: string, codeSecondLine: string, paragraphs: string[]) => [
			'# Notes',
			'',
			'Intro paragraph line one',
			introSecondLine,
			'intro paragraph line three.',
			'',
			'```js',
			'const a = 1;',
			codeSecondLine,
			'const c = 3;',
			'```',
			'',
			'Following paragraph that must not be outlined.',
			'',
			'## Filler',
			'',
			paragraphs.join('\n\n'),
		].join('\n');
		const fillerParagraphs = Array.from({ length: 25 }, (_, index) => `Filler paragraph ${index + 1} with some text to make the notes longer.`);
		const original = await vscode.workspace.openTextDocument({
			language: 'markdown',
			content: createNotes('intro paragraph line two', 'const b = 2;', fillerParagraphs),
		});
		const modifiedFillerParagraphs = [...fillerParagraphs];
		modifiedFillerParagraphs[modifiedFillerParagraphs.length - 1] = 'Filler paragraph 25 (edited) with some text to make the notes longer.';
		const modified = await vscode.workspace.openTextDocument({
			language: 'markdown',
			content: createNotes('intro paragraph line TWO (changed)', 'const b = 20;', modifiedFillerParagraphs),
		});
		const lineDiffProvider = new MarkdownPreviewLineDiffProvider(original, modified);
		const revealedChanges: { side: 'original' | 'modified'; line: number; lineCount: number }[] = [];
		let topLine = 0;
		const session: NonNullable<Parameters<typeof navigateDiffSession>[0]> = {
			lineDiffProvider,
			originalPreview: {
				revealDiffChange: (line, lineCount) => {
					revealedChanges.push({ side: 'original', line, lineCount });
				},
			},
			modifiedPreview: {
				get topLine() { return topLine; },
				revealDiffChange: (line, lineCount) => {
					topLine = line;
					revealedChanges.push({ side: 'modified', line, lineCount });
				},
			},
			lastIndex: undefined,
		};
		const cancellation = new vscode.CancellationTokenSource();
		try {
			await navigateDiffSession(session, 'next', cancellation.token);
			await navigateDiffSession(session, 'next', cancellation.token);
			await navigateDiffSession(session, 'next', cancellation.token);
		} finally {
			cancellation.dispose();
		}

		assert.deepStrictEqual(revealedChanges, [
			{ side: 'modified', line: 3, lineCount: 1 },
			{ side: 'original', line: 3, lineCount: 1 },
			{ side: 'modified', line: 8, lineCount: 1 },
			{ side: 'original', line: 8, lineCount: 1 },
			{ side: 'modified', line: 64, lineCount: 1 },
			{ side: 'original', line: 64, lineCount: 1 },
		]);
	});

	test('reports synchronized scroll lines to extension state and the preview provider', () => {
		const state = { resource: 'file:///document.md', line: 2 };
		const calls: string[] = [];

		notifyDiffScrollLine(
			12,
			state,
			nextState => { calls.push(`state:${nextState.line}`); },
			line => { calls.push(`reveal:${line}`); },
		);

		assert.deepStrictEqual({ line: state.line, calls }, {
			line: 12,
			calls: ['state:12', 'reveal:12'],
		});
	});

	test('ignores a stale stop index and returns undefined when there are no stops', () => {
		assert.deepStrictEqual([
			findDiffNavigationTarget([{ originalLine: 0, originalLineCount: 1, modifiedLine: 2, modifiedLineCount: 1 }], 2, 'next', 7),
			findDiffNavigationTarget([], 2, 'next', undefined),
		], [0, undefined]);
	});

	test('splits changed Markdown blocks into separate navigation stops', async () => {
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n\nb\n\nc\n' });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n\nb2\n\nc2\n' });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops, [
			{ originalLine: 2, originalLineCount: 1, modifiedLine: 2, modifiedLineCount: 1 },
			{ originalLine: 4, originalLineCount: 1, modifiedLine: 4, modifiedLineCount: 1 },
		]);
	});

	test('includes line counts for a multiline paragraph change starting mid-paragraph', async () => {
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'before\n\nparagraph start\nold second\nold third\nparagraph end\n\nfollowing block' });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'before\n\nparagraph start\nnew second\nnew third\nparagraph end\n\nfollowing block' });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops, [
			{ originalLine: 3, originalLineCount: 2, modifiedLine: 3, modifiedLineCount: 2 },
		]);
	});

	test('returns one navigation stop for a contiguous addition', async () => {
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n' });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n\nnew1\n\nnew2\n' });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops.map(stop => stop.modifiedLine), [1]);
		assert.strictEqual(stops[0]?.originalLineCount, 0);
		assert.ok((stops[0]?.modifiedLineCount ?? 0) > 0);
	});

	test('returns a zero modified line count for a pure deletion', async () => {
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\nremoved\nb' });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\nb' });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops, [{ originalLine: 1, originalLineCount: 1, modifiedLine: 1, modifiedLineCount: 0 }]);
	});

	test('returns no navigation stops for identical content', async () => {
		const content = 'a\n\nb\n';
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops, []);
	});
});
