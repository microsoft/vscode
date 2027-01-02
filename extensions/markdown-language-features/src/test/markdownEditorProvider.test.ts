/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';
import { MarkdownContributions } from '../markdownExtensions';
import { MarkdownPreviewLineDiffProvider } from '../preview/lineDiff';
import { getInDocumentLinkTargetRange, getMarkdownCodeBlockEditorApiV1, getMarkdownCodeBlockEditorApiV2, getMarkdownEditorConfiguration, isSupportedMarkdownCodeBlockEditorApiVersion, lineRangesToGutterMarkers } from '../preview/markdownEditorProvider';
import { clampMarkdownEditorZoomPercent, collectExtraBlockInsertActions, MARKDOWN_EDITOR_ZOOM_STEP_PERCENT, mergeCodeBlockEditorPresentation, stepMarkdownEditorZoomDelta, type CodeBlockEditorProviderDefinition } from '../preview/markdownEditorProtocol';
import { encodeWebviewInitialState } from '../preview/webviewInitialState';

suite('Markdown editor links', () => {
	test('maps only positioned links within the current document to source ranges', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '# First\n\n## Target\n' });
		const targetPosition = { line: 2, character: 0 };

		assert.deepStrictEqual({
			currentDocument: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri,
				positionOrRange: targetPosition,
			}),
			otherDocument: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri.with({ path: `${document.uri.path}-other` }),
				positionOrRange: targetPosition,
			}),
			currentDocumentRange: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri,
				positionOrRange: {
					start: targetPosition,
					end: { line: 2, character: 6 },
				},
			}),
			currentDocumentColumn: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri,
				positionOrRange: { line: 2, character: 3 },
			}),
			currentDocumentDifferentEol: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri,
				positionOrRange: targetPosition,
			}, '# First\r\n\r\n## Target\r\n'),
			withoutPosition: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri,
			}),
			outsideDocument: getInDocumentLinkTargetRange(document, {
				kind: 'file',
				uri: document.uri,
				positionOrRange: { line: document.lineCount, character: 0 },
			}),
		}, {
			currentDocument: {
				start: document.offsetAt(new vscode.Position(2, 0)),
				endExclusive: document.offsetAt(new vscode.Position(2, 9)),
				selectionStart: document.offsetAt(new vscode.Position(2, 0)),
			},
			otherDocument: undefined,
			currentDocumentRange: {
				start: document.offsetAt(new vscode.Position(2, 0)),
				endExclusive: document.offsetAt(new vscode.Position(2, 6)),
				selectionStart: document.offsetAt(new vscode.Position(2, 0)),
			},
			currentDocumentColumn: {
				start: document.offsetAt(new vscode.Position(2, 0)),
				endExclusive: document.offsetAt(new vscode.Position(2, 9)),
				selectionStart: document.offsetAt(new vscode.Position(2, 3)),
			},
			currentDocumentDifferentEol: {
				start: 11,
				endExclusive: 20,
				selectionStart: 11,
			},
			withoutPosition: undefined,
			outsideDocument: undefined,
		});
	});
});

suite('Markdown editor diff', () => {
	for (const { name, original, modified, markers, added, indicatorTypes } of [
		{
			name: 'an insertion at the start',
			original: 'one\n',
			modified: 'new\none\n',
			markers: [{ start: 0, endExclusive: 3, type: 'added' }],
			added: [0],
			indicatorTypes: [],
		},
		{
			name: 'an insertion in the middle',
			original: 'one\nthree\n',
			modified: 'one\ntwo\nthree\n',
			markers: [{ start: 4, endExclusive: 7, type: 'added' }],
			added: [1],
			indicatorTypes: [],
		},
		{
			name: 'an appended section',
			original: '# Heading\n',
			modified: '# Heading\n\n## New section\n\nAdded text.\n',
			markers: [{ start: 10, endExclusive: 38, type: 'added' }],
			added: [1, 2, 3, 4],
			indicatorTypes: [],
		},
		{
			name: 'an insertion with CRLF line endings',
			original: 'one\r\nthree\r\n',
			modified: 'one\r\ntwo\r\nthree\r\n',
			markers: [{ start: 5, endExclusive: 8, type: 'added' }],
			added: [1],
			indicatorTypes: [],
		},
		{
			name: 'a deletion',
			original: 'one\ntwo\nthree\n',
			modified: 'one\nthree\n',
			markers: [{ start: 4, endExclusive: 4, type: 'deleted' }],
			added: [],
			indicatorTypes: ['deletion'],
		},
		{
			name: 'a modification',
			original: 'one\ntwo\nthree\n',
			modified: 'one\ntwo changed\nthree\n',
			markers: [{ start: 4, endExclusive: 15, type: 'modified' }],
			added: [1],
			indicatorTypes: ['modification'],
		},
		{
			name: 'unchanged content',
			original: 'one\n',
			modified: 'one\n',
			markers: [],
			added: undefined,
			indicatorTypes: undefined,
		},
	]) {
		test(`computes gutter markers for ${name} without changing preview indicators`, async () => {
			const originalDocument = await vscode.workspace.openTextDocument({ language: 'markdown', content: original });
			const modifiedDocument = await vscode.workspace.openTextDocument({ language: 'markdown', content: modified });
			const provider = new MarkdownPreviewLineDiffProvider(originalDocument, modifiedDocument);
			const changes = await provider.getChangedLineRanges();
			const previewChanges = await provider.getModifiedLineChanges();

			assert.deepStrictEqual({
				markers: lineRangesToGutterMarkers(modifiedDocument, changes),
				added: previewChanges?.added,
				indicatorTypes: previewChanges?.changeIndicators?.map(indicator => indicator.type),
			}, { markers, added, indicatorTypes });
		});
	}

	test('maps modified-side line changes to quick diff gutter markers', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'one\ntwo changed\nthree added\nfour\n' });
		const changes = [
			{ originalRange: new vscode.Range(1, 0, 2, 0), modifiedRange: new vscode.Range(1, 0, 2, 0) },
			{ originalRange: new vscode.Range(2, 0, 2, 0), modifiedRange: new vscode.Range(2, 0, 3, 0) },
			{ originalRange: new vscode.Range(3, 0, 4, 0), modifiedRange: new vscode.Range(3, 0, 3, 0) },
		];

		assert.deepStrictEqual(lineRangesToGutterMarkers(document, changes), [
			{ start: 4, endExclusive: 15, type: 'modified' },
			{ start: 16, endExclusive: 27, type: 'added' },
			{ start: 28, endExclusive: 28, type: 'deleted' },
		]);
	});
});

suite('Markdown editor initial state', () => {
	test('safely round-trips document content', () => {
		const state = {
			taskProgressLabels: {
				title: 'Task Progress',
				summary: '{0} of {1} tasks completed <script>',
				language: 'en',
			},
			content: '</meta><script>globalThis.modified = true</script><!--\n# Heading "quoted"',
			readonly: true,
			richLinksEnabled: true,
			highlightActiveBlock: false,
			insertActionsEnabled: false,
			renderWhitespace: true,
			lineBreak: '\r\n' as const,
			zoomPercent: 120,
			documentReadonly: false,
			readonlyMessage: 'Cannot edit in read-only editor',
			pasteCaretMessage: 'Place the caret before pasting.',
			pasteReadonlyMessage: 'Switch to editing mode before pasting.',
			linkPresentationRules: [],
		};
		const encoded = encodeWebviewInitialState(state);

		assert.deepStrictEqual({
			containsHtmlAttributeSyntax: /["<>&]/.test(encoded),
			roundTrip: JSON.parse(decodeURIComponent(encoded)),
		}, {
			containsHtmlAttributeSyntax: false,
			roundTrip: state,
		});
	});
});

suite('Markdown editor configuration', () => {
	test('forwards Markdown preview typography settings with clamping and fallbacks', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '# Title' });
		const previewConfig = vscode.workspace.getConfiguration('markdown.preview', document);
		const keys = ['fontFamily', 'fontSize', 'lineHeight'] as const;
		const previous = keys.map(key => previewConfig.inspect(key)?.globalValue);
		const update = async (values: readonly unknown[]) => {
			for (let i = 0; i < keys.length; i++) {
				await previewConfig.update(keys[i], values[i], vscode.ConfigurationTarget.Global);
			}
		};
		try {
			await update(['Georgia', 22, 1.4]);
			const configured = getMarkdownEditorConfiguration(document, false);

			await update([undefined, 2, 0.1]);
			const clamped = getMarkdownEditorConfiguration(document, false);

			await update(['   ', 'not-a-number', 'not-a-number']);
			const invalidString = getMarkdownEditorConfiguration(document, true);

			await update(['', '', '   ']);
			const emptyStrings = getMarkdownEditorConfiguration(document, false);

			await update([null, null, false]);
			const nullAndBoolean = getMarkdownEditorConfiguration(document, false);

			const defaultFontFamily = previewConfig.inspect<string>('fontFamily')?.defaultValue;
			assert.deepStrictEqual(
				{
					configured: { fontFamily: configured.fontFamily, fontSize: configured.fontSize, lineHeight: configured.lineHeight },
					clamped: { fontFamily: clamped.fontFamily, fontSize: clamped.fontSize, lineHeight: clamped.lineHeight },
					invalidString: { fontFamily: invalidString.fontFamily, fontSize: invalidString.fontSize, lineHeight: invalidString.lineHeight, documentReadonly: invalidString.documentReadonly },
					emptyStrings: { fontFamily: emptyStrings.fontFamily, fontSize: emptyStrings.fontSize, lineHeight: emptyStrings.lineHeight },
					nullAndBoolean: { fontFamily: nullAndBoolean.fontFamily, fontSize: nullAndBoolean.fontSize, lineHeight: nullAndBoolean.lineHeight },
				},
				{
					configured: { fontFamily: 'Georgia', fontSize: 22, lineHeight: 1.4 },
					clamped: { fontFamily: defaultFontFamily, fontSize: 8, lineHeight: 0.6 },
					invalidString: { fontFamily: undefined, fontSize: undefined, lineHeight: undefined, documentReadonly: true },
					emptyStrings: { fontFamily: undefined, fontSize: undefined, lineHeight: undefined },
					nullAndBoolean: { fontFamily: undefined, fontSize: undefined, lineHeight: undefined },
				},
			);
		} finally {
			await update(previous);
		}
	});
});

suite('Markdown code block editor API versioning', () => {
	test('requires an explicit positive integer export API version', () => {
		assert.strictEqual(readCodeBlockEditorProviders({ kind: 'exportApi' }).length, 0);
		assert.strictEqual(readCodeBlockEditorProviders({ kind: 'exportApi', apiVersion: 0 }).length, 0);
		assert.strictEqual(readCodeBlockEditorProviders({ kind: 'exportApi', apiVersion: 1.5 }).length, 0);
		assert.deepStrictEqual(readCodeBlockEditorProviders({ kind: 'exportApi', apiVersion: 1 })[0]?.source, {
			kind: 'exportApi',
			apiVersion: 1,
		});
		assert.deepStrictEqual(readCodeBlockEditorProviders({ kind: 'exportApi', apiVersion: 2 })[0]?.source, {
			kind: 'exportApi',
			apiVersion: 2,
		});
	});

	test('only accepts the namespaced V1 extension API', () => {
		const apiV1 = { getProvider: () => undefined };
		assert.strictEqual(getMarkdownCodeBlockEditorApiV1({
			markdownCodeBlockEditors: { apiV1 },
		}), apiV1);
		assert.strictEqual(getMarkdownCodeBlockEditorApiV1({
			getMarkdownCodeBlockEditorProvider: () => undefined,
		}), undefined);
		assert.strictEqual(getMarkdownCodeBlockEditorApiV1({
			markdownCodeBlockEditors: { apiV1: {} },
		}), undefined);
		assert.strictEqual(getMarkdownCodeBlockEditorApiV1({
			markdownCodeBlockEditors: { apiV2: apiV1 },
		}), undefined);
	});

	test('accepts the namespaced V2 extension API', () => {
		const apiV2 = { getProvider: () => undefined };
		assert.strictEqual(getMarkdownCodeBlockEditorApiV2({
			markdownCodeBlockEditors: { apiV2 },
		}), apiV2);
		assert.strictEqual(getMarkdownCodeBlockEditorApiV2({
			markdownCodeBlockEditors: { apiV1: apiV2 },
		}), undefined);
	});

	test('advertises API versions 1 and 2', () => {
		assert.deepStrictEqual(
			[0, 1, 2, 3].map(isSupportedMarkdownCodeBlockEditorApiVersion),
			[false, true, true, false],
		);
	});

	test('reads the optional runtime key', () => {
		assert.strictEqual(readCodeBlockEditorProviders(
			{ kind: 'exportApi', apiVersion: 2 },
			'shared-runtime',
		)[0]?.runtimeKey, 'shared-runtime');
	});

	test('reads and validates presentation preferences', () => {
		const source = { kind: 'exportApi', apiVersion: 2 };
		const presentation = { resizable: true, fullWidth: false, fullView: true, minHeight: 160, maxAutomaticHeight: 400 };
		assert.deepStrictEqual(readCodeBlockEditorProviders(source, undefined, presentation)[0]?.presentation, presentation);
		for (const invalid of [{ resizable: 'yes' }, { minHeight: 0 }, { minHeight: Infinity }, { minHeight: 10_001 }, { maxAutomaticHeight: 0 }, { maxAutomaticHeight: 10_001 }]) {
			assert.strictEqual(readCodeBlockEditorProviders(source, undefined, invalid).length, 0);
		}
	});

	test('resolved presentation properties override contributed ones', () => {
		assert.deepStrictEqual(mergeCodeBlockEditorPresentation(
			{ resizable: true, minHeight: 120, maxAutomaticHeight: 400 },
			{ resizable: false, maxAutomaticHeight: 300 },
		), { resizable: false, fullWidth: undefined, fullView: undefined, minHeight: 120, maxAutomaticHeight: 300 });
	});

	test('contributions that differ only in their height cap are not equal', () => {
		const source = { kind: 'exportApi', apiVersion: 1 };
		const contributions = (maxAutomaticHeight: number) => MarkdownContributions.fromExtension(contributingExtension(source, undefined, { maxAutomaticHeight }));
		assert.strictEqual(MarkdownContributions.equal(contributions(400), contributions(400)), true);
		assert.strictEqual(MarkdownContributions.equal(contributions(400), contributions(300)), false);
	});

	test('reads insertActions arrays, joins line arrays, allows empty opt-out, and supports temporary singular insertAction fallback', () => {
		const source = { kind: 'exportApi', apiVersion: 1 };
		const fromExtra = (extra: Record<string, unknown>) => MarkdownContributions.fromExtension(contributingExtension(source, undefined, undefined, extra));

		assert.strictEqual(fromExtra({}).codeBlockEditorProviders[0]?.insertActions, undefined);
		assert.deepStrictEqual(fromExtra({ insertActions: [] }).codeBlockEditorProviders[0]?.insertActions, []);
		assert.deepStrictEqual(fromExtra({
			insertActions: [
				{ label: 'Flowchart', content: ['line 1', 'line 2'] },
				{ label: 'Blank' },
			],
		}).codeBlockEditorProviders[0]?.insertActions, [
			{ label: 'Flowchart', content: 'line 1\nline 2' },
			{ label: 'Blank', content: undefined },
		]);

		// Temporary backwards-compatibility fallback for singular `insertAction`.
		assert.deepStrictEqual(fromExtra({
			insertAction: { label: 'Draw.io', content: '<mxfile/>' },
		}).codeBlockEditorProviders[0]?.insertActions, [
			{ label: 'Draw.io', content: '<mxfile/>' },
		]);

		// Invalid insertActions or insertAction entries reject the provider.
		for (const invalid of [
			{ insertActions: 'not-an-array' },
			{ insertActions: [{ content: 'missing-label' }] },
			{ insertActions: [{ label: '' }] },
			{ insertActions: [{ label: 'Bad', content: [123] }] },
			{ insertAction: { label: '' } },
		]) {
			assert.strictEqual(fromExtra(invalid).codeBlockEditorProviders.length, 0);
		}

		assert.strictEqual(
			MarkdownContributions.equal(
				fromExtra({ insertActions: [{ label: 'A', content: 'x' }] }),
				fromExtra({ insertActions: [{ label: 'A', content: 'y' }] }),
			),
			false,
		);
	});

	test('collectExtraBlockInsertActions only exposes providers with explicit insertActions', () => {
		const provider = (id: string, language: string, insertActions?: CodeBlockEditorProviderDefinition['insertActions']): CodeBlockEditorProviderDefinition => ({
			id,
			selector: { language },
			source: { kind: 'exportApi' },
			insertActions,
		});

		const actions = collectExtraBlockInsertActions([
			provider('internal.a', 'internal-widget'),
			provider('internal.b', 'empty-widget', []),
			provider('builtin.mermaid', 'mermaid', [{ label: 'Custom Mermaid', content: 'graph TD' }]),
			provider('drawio.unregistered', 'drawio'),
			provider('drawio.registered', 'drawio', [{ label: 'Draw.io', content: '<mxfile/>' }]),
			provider('drawio.duplicate', 'drawio', [{ label: 'Duplicate Draw.io', content: '<mxfile/>' }]),
			provider('custom.multi', 'custom', [{ label: 'Starter', content: 'hello' }, { label: 'Empty' }]),
		]);

		assert.deepStrictEqual(actions, [
			{ id: 'drawio', label: 'Draw.io', text: '```drawio\n<mxfile/>\n```\n', cursorOffset: '```drawio\n<mxfile/>\n```\n'.length },
			{ id: 'contributed', label: 'Starter', text: '```custom\nhello\n```\n', cursorOffset: '```custom\nhello\n```\n'.length },
			{ id: 'contributed', label: 'Empty', text: '```custom\n\n```\n', cursorOffset: '```custom\n\n```\n'.length },
		]);
	});
});

suite('Markdown editor zoom', () => {
	test('preserves shared delta when stepping at the active editor clamp limits with differing defaults', () => {
		let delta = stepMarkdownEditorZoomDelta(100, 0, MARKDOWN_EDITOR_ZOOM_STEP_PERCENT);
		assert.strictEqual(delta, 10);
		assert.strictEqual(clampMarkdownEditorZoomPercent(100 + delta), 110);

		// Zooming in on an editor already configured to 400% must not reset the +10 delta.
		delta = stepMarkdownEditorZoomDelta(400, delta, MARKDOWN_EDITOR_ZOOM_STEP_PERCENT);
		assert.strictEqual(delta, 10);
		assert.strictEqual(clampMarkdownEditorZoomPercent(100 + delta), 110);

		// Symmetrically, zooming out on an editor configured to 25% must not reset a -10 delta.
		delta = stepMarkdownEditorZoomDelta(100, 0, -MARKDOWN_EDITOR_ZOOM_STEP_PERCENT);
		assert.strictEqual(delta, -10);
		delta = stepMarkdownEditorZoomDelta(25, delta, -MARKDOWN_EDITOR_ZOOM_STEP_PERCENT);
		assert.strictEqual(delta, -10);
		assert.strictEqual(clampMarkdownEditorZoomPercent(100 + delta), 90);
	});
});

function readCodeBlockEditorProviders(source: unknown, runtimeKey?: string, presentation?: unknown) {
	return MarkdownContributions.fromExtension(contributingExtension(source, runtimeKey, presentation)).codeBlockEditorProviders;
}

function contributingExtension(source: unknown, runtimeKey?: string, presentation?: unknown, extra?: Record<string, unknown>): vscode.Extension<unknown> {
	return {
		id: 'test.markdown-code-block-editor',
		extensionUri: vscode.Uri.file('/test/markdown-code-block-editor'),
		packageJSON: {
			version: '1.0.0',
			contributes: {
				'markdown.codeBlockEditorProviders': [{
					id: 'test',
					selector: { language: 'test' },
					source,
					runtimeKey,
					presentation,
					...extra,
				}],
			},
		},
	} as vscode.Extension<unknown>;
}
