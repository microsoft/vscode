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
			{ originalLine: 0, modifiedLine: 2 },
			{ originalLine: 8, modifiedLine: 10 },
			{ originalLine: 15, modifiedLine: 20 },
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
			{ originalLine: 0, modifiedLine: 5 },
			{ originalLine: 3, modifiedLine: 5 },
			{ originalLine: 8, modifiedLine: 9 },
		];

		assert.deepStrictEqual([
			findDiffNavigationTarget(stops, 5, 'next', 0),
			findDiffNavigationTarget(stops, 5, 'next', 1),
			findDiffNavigationTarget(stops, 5, 'previous', 1),
		], [1, 2, 0]);
	});

	test('reveals the next change in both previews', async () => {
		const revealedChanges: { side: 'original' | 'modified'; line: number }[] = [];
		const session: NonNullable<Parameters<typeof navigateDiffSession>[0]> = {
			lineDiffProvider: {
				getNavigationStops: async () => [
					{ originalLine: 8, modifiedLine: 10 },
					{ originalLine: 20, modifiedLine: 23 },
				],
			},
			originalPreview: {
				revealDiffChange: line => revealedChanges.push({ side: 'original', line }),
			},
			modifiedPreview: {
				topLine: 10,
				revealDiffChange: line => revealedChanges.push({ side: 'modified', line }),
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
			{ side: 'modified', line: 23 },
			{ side: 'original', line: 20 },
		]);
		assert.strictEqual(session.lastIndex, 1);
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
			findDiffNavigationTarget([{ originalLine: 0, modifiedLine: 2 }], 2, 'next', 7),
			findDiffNavigationTarget([], 2, 'next', undefined),
		], [0, undefined]);
	});

	test('splits changed Markdown blocks into separate navigation stops', async () => {
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n\nb\n\nc\n' });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n\nb2\n\nc2\n' });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops, [
			{ originalLine: 2, modifiedLine: 2 },
			{ originalLine: 4, modifiedLine: 4 },
		]);
	});

	test('returns one navigation stop for a contiguous addition', async () => {
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n' });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\n\nnew1\n\nnew2\n' });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops.map(stop => stop.modifiedLine), [1]);
	});

	test('returns no navigation stops for identical content', async () => {
		const content = 'a\n\nb\n';
		const original = await vscode.workspace.openTextDocument({ language: 'markdown', content });
		const modified = await vscode.workspace.openTextDocument({ language: 'markdown', content });
		const stops = await new MarkdownPreviewLineDiffProvider(original, modified).getNavigationStops();

		assert.deepStrictEqual(stops, []);
	});
});
