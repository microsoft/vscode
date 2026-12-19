/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { URI } from '../../../../../../base/common/uri.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { isLocation } from '../../../../../../editor/common/languages.js';
import { IChatAttachmentMoveEvent } from '../../../browser/attachments/chatAttachmentModel.js';
import { getMovedResource } from '../../../common/attachments/chatAttachmentMove.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { TrackedRangeStickiness } from '../../../../../../editor/common/model.js';
import { TestCodeEditorService } from '../../../../../../editor/test/browser/editorTestServices.js';
import { createTestCodeEditor } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IDynamicVariable, toAttachedContextDynamicVariable } from '../../../common/attachments/chatVariables.js';
import { IChatWidget } from '../../../browser/chat.js';
import { getDynamicVariablesForWidget, getSelectedToolAndToolSetsForWidget } from '../../../browser/attachments/chatVariables.js';
import { ChatDynamicVariableModel, dynamicVariableDecorationType } from '../../../browser/attachments/chatDynamicVariables.js';
import { IChatRequestVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { IToolData, ToolDataSource, ToolAndToolSetEnablementMap } from '../../../common/tools/languageModelToolsService.js';
import { observableValue } from '../../../../../../base/common/observable.js';

function createMockVariable(overrides?: Partial<IDynamicVariable>): IDynamicVariable {
	return {
		id: 'var-1',
		fullName: 'test-var',
		range: new Range(1, 1, 1, 10),
		data: 'test-data',
		...overrides,
	};
}

function createMockAttachment(overrides?: Partial<IChatRequestVariableEntry>): IChatRequestVariableEntry {
	return {
		id: 'attach-1',
		name: 'test-attachment',
		kind: 'file',
		value: 'test-value',
		...overrides,
	} as IChatRequestVariableEntry;
}

function createMockWidget(options: {
	hasViewModel?: boolean;
	supportsFileReferences?: boolean;
	contribVariables?: IDynamicVariable[];
	editing?: boolean;
	attachments?: IChatRequestVariableEntry[];
	editorTextLength?: number;
}): IChatWidget {
	const {
		hasViewModel = true,
		supportsFileReferences = true,
		contribVariables = [],
		editing = false,
		attachments = [],
		editorTextLength = 100,
	} = options;

	const contribModel = {
		id: ChatDynamicVariableModel.ID,
		variables: contribVariables,
	};

	return {
		viewModel: hasViewModel ? { editing: editing ? {} : undefined } : undefined,
		supportsFileReferences,
		getContrib: (id: string) => id === ChatDynamicVariableModel.ID ? contribModel : undefined,
		input: {
			attachmentModel: { attachments },
		},
		inputEditor: {
			getModel: () => ({
				getValueLength: () => editorTextLength,
				getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
			}),
		},
	} as unknown as IChatWidget;
}

suite('getDynamicVariablesForWidget', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('returns empty when no viewModel', () => {
		const widget = createMockWidget({ hasViewModel: false });
		assert.deepStrictEqual(getDynamicVariablesForWidget(widget), []);
	});

	test('returns only attachment references when file references are not supported', () => {
		const attachmentReference = createMockVariable({ id: 'attachment', isAttachmentReference: true });
		const widget = createMockWidget({
			supportsFileReferences: false,
			contribVariables: [createMockVariable(), attachmentReference],
		});
		assert.deepStrictEqual(getDynamicVariablesForWidget(widget), [attachmentReference]);
	});

	test('returns contrib model variables when not editing', () => {
		const variables = [createMockVariable()];
		const widget = createMockWidget({ contribVariables: variables });
		assert.deepStrictEqual(getDynamicVariablesForWidget(widget), variables);
	});

	test('returns contrib model variables when editing with existing variables', () => {
		const variables = [createMockVariable()];
		const widget = createMockWidget({ editing: true, contribVariables: variables });
		assert.deepStrictEqual(getDynamicVariablesForWidget(widget), variables);
	});

	test('converts attachments to dynamic variables when editing with attachments and no contrib variables', () => {
		const attachments = [
			createMockAttachment({
				id: 'a1',
				name: 'file.ts',
				kind: 'file',
				value: 'file-value',
				range: { start: 0, endExclusive: 8 },
			}),
		];
		const widget = createMockWidget({ editing: true, attachments, contribVariables: [] });
		const result = getDynamicVariablesForWidget(widget);

		assert.strictEqual(result.length, 1);
		assert.strictEqual(result[0].id, 'a1');
		assert.strictEqual(result[0].fullName, 'file.ts');
		assert.strictEqual(result[0].isFile, true);
		assert.strictEqual(result[0].isDirectory, false);
		assert.strictEqual(result[0].data, 'file-value');
	});

	test('skips attachments without range when editing', () => {
		const attachments = [createMockAttachment({ range: undefined })];
		const widget = createMockWidget({ editing: true, attachments, contribVariables: [] });
		const result = getDynamicVariablesForWidget(widget);

		// No ranged attachments, falls back to contrib model variables (empty)
		assert.deepStrictEqual(result, []);
	});

	test('skips attachments with empty range', () => {
		const attachments = [createMockAttachment({ range: { start: 5, endExclusive: 5 } })];
		const widget = createMockWidget({ editing: true, attachments, contribVariables: [] });
		const result = getDynamicVariablesForWidget(widget);
		assert.deepStrictEqual(result, []);
	});

	test('skips attachments with out-of-bounds range', () => {
		const attachments = [createMockAttachment({ range: { start: 0, endExclusive: 200 } })];
		const widget = createMockWidget({ editing: true, attachments, editorTextLength: 100, contribVariables: [] });
		const result = getDynamicVariablesForWidget(widget);
		assert.deepStrictEqual(result, []);
	});

	test('skips attachments with negative start', () => {
		const attachments = [createMockAttachment({ range: { start: -1, endExclusive: 5 } })];
		const widget = createMockWidget({ editing: true, attachments, contribVariables: [] });
		const result = getDynamicVariablesForWidget(widget);
		assert.deepStrictEqual(result, []);
	});

	test('sets isDirectory for directory attachments', () => {
		const attachments = [
			createMockAttachment({
				kind: 'directory',
				range: { start: 0, endExclusive: 5 },
			}),
		];
		const widget = createMockWidget({ editing: true, attachments, contribVariables: [] });
		const result = getDynamicVariablesForWidget(widget);

		assert.strictEqual(result.length, 1);
		assert.strictEqual(result[0].isFile, false);
		assert.strictEqual(result[0].isDirectory, true);
	});
});

suite('getSelectedToolAndToolSetsForWidget', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('returns the entriesMap from the selected tools model', () => {
		const toolData: IToolData = {
			id: 'tool-1',
			toolReferenceName: 'myTool',
			displayName: 'My Tool',
			modelDescription: 'A test tool',
			canBeReferencedInPrompt: true,
			source: ToolDataSource.Internal,
		};
		const expectedMap = ToolAndToolSetEnablementMap.fromEntries([[toolData, true]]);
		const entriesMap = observableValue('test', expectedMap);

		const widget = {
			input: {
				selectedToolsModel: { entriesMap },
			},
		} as unknown as IChatWidget;

		const result = getSelectedToolAndToolSetsForWidget(widget);
		assert.strictEqual(result, expectedMap);
	});
});

suite('inline attachment references', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps large attachment payloads out of inline reference state', () => {
		const attachment = createMockAttachment({
			kind: 'image',
			value: new Uint8Array(1024 * 1024),
		});
		const reference = toAttachedContextDynamicVariable(attachment, new Range(1, 1, 1, 20));

		assert.deepStrictEqual({
			data: reference.data,
			hasAttachment: Object.hasOwn(reference, 'attachment'),
			isAttachmentReference: reference.isAttachmentReference,
			hasCompactSerializedState: JSON.stringify(reference).length < 500,
		}, {
			data: undefined,
			hasAttachment: false,
			isAttachmentReference: true,
			hasCompactSerializedState: true,
		});
	});
});

suite('ChatDynamicVariableModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createDynamicVariableModel(text: string, updateAttachmentsBeforeReferences = false): { editor: ReturnType<typeof createTestCodeEditor>; model: ChatDynamicVariableModel; attachments: IChatRequestVariableEntry[]; onDidMoveResource: Emitter<IChatAttachmentMoveEvent> } {
		const textModel = store.add(createTextModel(text));
		const codeEditorService = store.add(new TestCodeEditorService(new TestThemeService()));
		store.add(codeEditorService.registerDecorationType('test', dynamicVariableDecorationType, {
			rangeBehavior: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		}));
		const editor = store.add(createTestCodeEditor(textModel, {
			serviceCollection: new ServiceCollection([ICodeEditorService, codeEditorService]),
		}));
		const onDidChangeActiveInputEditor = store.add(new Emitter<void>());
		const onDidChangeAttachments = store.add(new Emitter<{ deleted: readonly string[]; added: readonly IChatRequestVariableEntry[]; updated: readonly IChatRequestVariableEntry[] }>());
		if (updateAttachmentsBeforeReferences) {
			store.add(editor.onDidChangeModelContent(() => {
				onDidChangeAttachments.fire({ deleted: [], added: [], updated: [createMockAttachment()] });
			}));
		}
		const attachments: IChatRequestVariableEntry[] = [];
		const onDidMoveResource = store.add(new Emitter<IChatAttachmentMoveEvent>());
		const widget = {
			input: {
				attachmentModel: {
					attachments,
					onDidChange: onDidChangeAttachments.event,
					onDidMoveResource: onDidMoveResource.event,
				},
			},
			inputEditor: editor,
			onDidChangeActiveInputEditor: onDidChangeActiveInputEditor.event,
			refreshParsedInput: () => { },
		} as unknown as IChatWidget;
		const model = store.add(new ChatDynamicVariableModel(widget, {
			getUriLabel: () => '',
		} as unknown as ILabelService));
		return { editor, model, attachments, onDidMoveResource };
	}

	test('a reference to a file that was moved onto an attached file stands for that attachment', () => {
		const { model, attachments, onDidMoveResource } = createDynamicVariableModel('#file:a.ts');
		const source = URI.file('/ws/a.ts');
		const target = URI.file('/ws/b.ts');
		model.addReference({ id: source.toString(), isFile: true, range: new Range(1, 1, 1, 11), data: source });
		// The file that was attached stays attached when the reference to the moved file goes.
		attachments.push({ kind: 'file', id: target.toString(), name: 'b.ts', value: target });

		onDidMoveResource.fire({
			getMovedResource: resource => getMovedResource(resource, source, target, extUri),
			renamed: new Map(),
			isReservedId: () => false,
		});

		assert.deepStrictEqual(model.variables, [toAttachedContextDynamicVariable(attachments[0], new Range(1, 1, 1, 11))]);
	});

	test('another reference to a file that was moved onto the path of a removed image refers to the same file', () => {
		const { model, onDidMoveResource } = createDynamicVariableModel('#file:logo.png #file:logo.png #file:other.png');
		const source = URI.file('/ws/src/logo.png');
		const target = URI.file('/ws/dst/logo.png');
		const other = URI.file('/ws/other.png');
		model.addReference({ id: source.toString(), isFile: true, range: new Range(1, 1, 1, 15), data: source });
		// The snapshot of an image at the target, which undo can restore, keeps the id of the target.
		onDidMoveResource.fire({
			getMovedResource: resource => getMovedResource(resource, source, target, extUri),
			renamed: new Map(),
			isReservedId: id => id === target.toString(),
		});

		model.addReference({ id: target.toString(), isFile: true, range: new Range(1, 16, 1, 30), data: target });
		model.addReference({ id: other.toString(), isFile: true, range: new Range(1, 31, 1, 46), data: other });

		assert.deepStrictEqual(model.variables.map(reference => reference.id), ['vscode.file/file:///ws/dst/logo.png', 'vscode.file/file:///ws/dst/logo.png', 'file:///ws/other.png']);
	});

	test('references to a file that was moved refer to where it is now', () => {
		const { model, attachments, onDidMoveResource } = createDynamicVariableModel('#file:a.ts #file:a.ts:1-2 #attachment:a.ts #file:b.ts');
		const source = URI.file('/ws/a.ts');
		const target = URI.file('/ws/renamed.ts');
		const other = URI.file('/ws/b.ts');
		model.addReference({ id: source.toString(), isFile: true, range: new Range(1, 1, 1, 11), data: source });
		model.addReference({ id: 'vscode.selection', isFile: true, range: new Range(1, 12, 1, 26), data: { uri: source, range: new Range(1, 1, 2, 1) } });
		model.addReference(toAttachedContextDynamicVariable({ kind: 'file', id: source.toString(), name: 'a.ts', value: source }, new Range(1, 27, 1, 43)));
		model.addReference({ id: other.toString(), isFile: true, range: new Range(1, 44, 1, 54), data: other });
		let changes = 0;
		store.add(model.onDidChangeReferences(() => changes++));

		// The attachments follow a move before the references do.
		attachments.push({ kind: 'file', id: target.toString(), name: 'renamed.ts', value: target });
		onDidMoveResource.fire({
			getMovedResource: resource => getMovedResource(resource, source, target, extUri),
			renamed: new Map([[source.toString(), target.toString()]]),
			isReservedId: () => false,
		});

		assert.deepStrictEqual({
			changes,
			references: model.variables.map(reference => ({
				id: reference.id,
				name: reference.fullName,
				data: isLocation(reference.data) ? `${reference.data.uri.path}@${Range.lift(reference.data.range)}` : URI.isUri(reference.data) ? reference.data.path : reference.data,
				range: Range.lift(reference.range).toString(),
			})),
		}, {
			changes: 1,
			references: [
				// The typed reference to the attached file stands for the attachment, as one that is added does.
				{ id: 'file:///ws/renamed.ts', name: 'renamed.ts', data: undefined, range: '[1,1 -> 1,11]' },
				{ id: 'vscode.selection', name: undefined, data: '/ws/renamed.ts@[1,1 -> 2,1]', range: '[1,12 -> 1,26]' },
				{ id: 'file:///ws/renamed.ts', name: 'renamed.ts', data: undefined, range: '[1,27 -> 1,43]' },
				{ id: 'file:///ws/b.ts', name: undefined, data: '/ws/b.ts', range: '[1,44 -> 1,54]' },
			],
		});
	});

	test('replaces covered references only when requested and publishes once after disposing them', () => {
		const { model } = createDynamicVariableModel('/mcp enable /mcp');
		const disposed: string[] = [];
		model.addReference(Object.assign(toDisposable(() => disposed.push('parent')), createMockVariable({
			id: 'command',
			range: new Range(1, 1, 1, 5),
		})));
		model.addReference(Object.assign(toDisposable(() => disposed.push('other')), createMockVariable({
			id: 'command',
			range: new Range(1, 13, 1, 17),
		})));
		model.addReference(Object.assign(toDisposable(() => disposed.push('partial')), createMockVariable({
			id: 'partial',
			range: new Range(1, 10, 1, 17),
		})));
		const changes: { disposed: string[]; ranges: IDynamicVariable['range'][] }[] = [];
		store.add(model.onDidChangeReferences(() => changes.push({
			disposed: [...disposed],
			ranges: model.variables.map(reference => reference.range),
		})));

		model.addReference(Object.assign(toDisposable(() => disposed.push('previous')), createMockVariable({
			id: 'command',
			range: new Range(1, 1, 1, 12),
		})));
		model.addReference(createMockVariable({ id: 'command', range: new Range(1, 1, 1, 12) }), true);

		assert.deepStrictEqual(changes, [
			{
				disposed: [],
				ranges: [new Range(1, 1, 1, 5), new Range(1, 13, 1, 17), new Range(1, 10, 1, 17), new Range(1, 1, 1, 12)],
			},
			{
				disposed: ['parent', 'previous'],
				ranges: [new Range(1, 13, 1, 17), new Range(1, 10, 1, 17), new Range(1, 1, 1, 12)],
			},
		]);
	});

	test('keeps an inline skill highlight when parsing updates attachments before reference tracking', () => {
		const { editor, model } = createDynamicVariableModel('explain /skill now', true);
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 15),
			data: { $mid: 'agentHostCompletion', kind: 'skill' },
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 1, 1, 1),
			text: 'Please ',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables.map(variable => variable.range),
			highlights: editor.getModel()!.getAllDecorations()
				.filter(decoration => decoration.options.description === 'test')
				.map(decoration => ({ range: decoration.range, text: editor.getModel()!.getValueInRange(decoration.range) })),
		}, {
			text: 'Please explain /skill now',
			variables: [new Range(1, 16, 1, 22)],
			highlights: [{ range: new Range(1, 16, 1, 22), text: '/skill' }],
		});
	});

	test('tracks multiple inline skills across newline edits when attachments update first', () => {
		const { editor, model } = createDynamicVariableModel('use /skill and /other now', true);
		model.addReference(createMockVariable({
			id: 'skill',
			range: new Range(1, 5, 1, 11),
			data: { $mid: 'agentHostCompletion', kind: 'skill' },
		}));
		model.addReference(createMockVariable({
			id: 'other',
			range: new Range(1, 16, 1, 22),
			data: { $mid: 'agentHostCompletion', kind: 'skill' },
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 1, 1, 1),
			text: 'First\n',
		}]);
		const afterInsertion = model.variables.map(variable => variable.range);

		editor.executeEdits('test', [{
			range: new Range(1, 1, 2, 5),
			text: '',
		}]);

		assert.deepStrictEqual({
			afterInsertion,
			text: editor.getValue(),
			variables: model.variables.map(variable => ({ id: variable.id, range: variable.range })),
		}, {
			afterInsertion: [new Range(2, 5, 2, 11), new Range(2, 16, 2, 22)],
			text: '/skill and /other now',
			variables: [
				{ id: 'skill', range: new Range(1, 1, 1, 7) },
				{ id: 'other', range: new Range(1, 12, 1, 18) },
			],
		});
	});

	test('atomically removes an edited inline skill without losing another when attachments update first', () => {
		const { editor, model } = createDynamicVariableModel('use /skill and /other now', true);
		model.addReference(createMockVariable({
			id: 'skill',
			range: new Range(1, 5, 1, 11),
			data: { $mid: 'agentHostCompletion', kind: 'skill' },
		}));
		model.addReference(createMockVariable({
			id: 'other',
			range: new Range(1, 16, 1, 22),
			data: { $mid: 'agentHostCompletion', kind: 'skill' },
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 5, 1, 6),
			text: '',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables.map(variable => ({ id: variable.id, range: variable.range })),
		}, {
			text: 'use  and /other now',
			variables: [{ id: 'other', range: new Range(1, 10, 1, 16) }],
		});
	});

	test('keeps a reference when editing text before it', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example ');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 1, 1, 21),
			text: 'describe #sym:example',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables.map(variable => variable.range),
		}, {
			text: 'describe #sym:example ',
			variables: [new Range(1, 10, 1, 22)],
		});
	});

	test('removes a reference without deleting replacement text', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example ');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 1, 1, 21),
			text: 'describe',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables,
		}, {
			text: 'describe ',
			variables: [],
		});
	});

	test('removes the whole reference when editing inside it', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example ');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 14, 1, 15),
			text: 'X',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables,
		}, {
			text: 'explain  ',
			variables: [],
		});
	});

	test('does not retain attachment payload after the backing attachment is removed', () => {
		const attachment = createMockAttachment({
			kind: 'image',
			value: new Uint8Array([1, 2, 3]),
			mimeType: 'image/png',
		});
		const attachments = [attachment];
		const onDidChangeModelContent = store.add(new Emitter<{ changes: readonly unknown[] }>());
		const onDidChangeActiveInputEditor = store.add(new Emitter<void>());
		const onDidChangeAttachments = store.add(new Emitter<{ deleted: readonly string[]; added: readonly IChatRequestVariableEntry[]; updated: readonly IChatRequestVariableEntry[] }>());
		const widget = {
			input: {
				attachmentModel: {
					attachments,
					onDidChange: onDidChangeAttachments.event,
					onDidMoveResource: Event.None,
				},
			},
			inputEditor: {
				onDidChangeModelContent: onDidChangeModelContent.event,
				getModel: () => undefined,
				setDecorationsByType: () => [],
			},
			onDidChangeActiveInputEditor: onDidChangeActiveInputEditor.event,
			refreshParsedInput: () => { },
		} as unknown as IChatWidget;
		const model = store.add(new ChatDynamicVariableModel(widget, {
			getUriLabel: () => '',
		} as unknown as ILabelService));

		model.addReference(toAttachedContextDynamicVariable(attachment, new Range(1, 1, 1, 20)));
		attachments.length = 0;
		onDidChangeAttachments.fire({ deleted: [attachment.id], added: [], updated: [] });

		const inputState: Record<string, unknown> = {};
		model.getInputState(inputState);
		const serializedReference = (inputState[ChatDynamicVariableModel.ID] as IDynamicVariable[])[0];
		const requestReference = model.variables[0];
		assert.deepStrictEqual({
			serializedData: serializedReference.data,
			requestData: requestReference.data,
			hasSerializedAttachment: Object.hasOwn(serializedReference, 'attachment'),
			hasRequestAttachment: Object.hasOwn(requestReference, 'attachment'),
		}, {
			serializedData: undefined,
			requestData: undefined,
			hasSerializedAttachment: false,
			hasRequestAttachment: false,
		});
	});

	test('leaves image reference hovers to the custom hover participant', () => {
		const folderAttachment = createMockAttachment({
			id: 'folder',
			name: 'assets',
			kind: 'directory',
			value: URI.file('/workspace/assets'),
		});
		const imageAttachment = createMockAttachment({
			id: 'image',
			name: 'screenshot.png',
			kind: 'image',
			value: new Uint8Array([1, 2, 3]),
			mimeType: 'image/png',
			references: [{ reference: URI.file('/workspace/screenshot.png'), kind: 'reference' }],
		});
		const attachments = [folderAttachment, imageAttachment];
		const onDidChangeModelContent = store.add(new Emitter<{ changes: readonly unknown[] }>());
		const onDidChangeActiveInputEditor = store.add(new Emitter<void>());
		const onDidChangeAttachments = store.add(new Emitter<{ deleted: readonly string[]; added: readonly IChatRequestVariableEntry[]; updated: readonly IChatRequestVariableEntry[] }>());
		let folderHover = '';
		let hasImageDecorationHover = false;
		const widget = {
			input: {
				attachmentModel: {
					attachments,
					onDidChange: onDidChangeAttachments.event,
					onDidMoveResource: Event.None,
				},
			},
			inputEditor: {
				onDidChangeModelContent: onDidChangeModelContent.event,
				getModel: () => ({
					getVersionId: () => 1,
					getValueInRange: () => '#attachment',
					getDecorationRange: () => new Range(1, 1, 1, 20),
					getOffsetAt: (position: { column: number }) => position.column - 1,
				}),
				setDecorationsByType: (_owner: string, _type: string, decorations: Array<{ hoverMessage?: { value: string } }>) => {
					for (const decoration of decorations) {
						const value = decoration.hoverMessage?.value ?? '';
						if (value.includes('workspace/assets')) {
							folderHover = value;
						}
						if (value.includes('screenshot.png')) {
							hasImageDecorationHover = true;
						}
					}
					return decorations.map((_, index) => String(index));
				},
			},
			onDidChangeActiveInputEditor: onDidChangeActiveInputEditor.event,
			refreshParsedInput: () => { },
		} as unknown as IChatWidget;
		const model = store.add(new ChatDynamicVariableModel(widget, {
			getUriLabel: (uri: URI) => uri.path.slice(1),
		} as unknown as ILabelService));

		model.addReference(toAttachedContextDynamicVariable(folderAttachment, new Range(1, 1, 1, 20)));
		model.addReference(toAttachedContextDynamicVariable(imageAttachment, new Range(2, 1, 2, 20)));

		assert.deepStrictEqual({
			folderHover,
			hasImageDecorationHover,
		}, {
			folderHover: 'workspace/assets',
			hasImageDecorationHover: false,
		});
	});

	test('recovers a reference range after a delete strictly before it', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example ');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 8, 1, 9),
			text: '',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables.map(variable => variable.range),
		}, {
			text: 'explain#sym:example ',
			variables: [new Range(1, 8, 1, 20)],
		});
	});

	test('recovers a reference range after a replace strictly before it', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example ');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 1, 1, 8),
			text: 'describe',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables.map(variable => variable.range),
		}, {
			text: 'describe #sym:example ',
			variables: [new Range(1, 10, 1, 22)],
		});
	});

	test('removes the reference when a delete touches its first character', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example ');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [{
			range: new Range(1, 9, 1, 10),
			text: '',
		}]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables,
		}, {
			text: 'explain  ',
			variables: [],
		});
	});

	test('recovers a reference range across edits before and after it', () => {
		const { editor, model } = createDynamicVariableModel('explain #sym:example please');
		model.addReference(createMockVariable({
			range: new Range(1, 9, 1, 21),
		}));

		editor.executeEdits('test', [
			{ range: new Range(1, 1, 1, 8), text: 'describe' },
			{ range: new Range(1, 22, 1, 28), text: 'now' },
		]);

		assert.deepStrictEqual({
			text: editor.getValue(),
			variables: model.variables.map(variable => variable.range),
		}, {
			text: 'describe #sym:example now',
			variables: [new Range(1, 10, 1, 22)],
		});
	});
});
