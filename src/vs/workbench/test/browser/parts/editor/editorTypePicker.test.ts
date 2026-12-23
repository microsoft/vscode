/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { SubmenuAction } from '../../../../../base/common/actions.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IEditorOptions, TextEditorSelectionRevealType } from '../../../../../platform/editor/common/editor.js';
import { DEFAULT_EDITOR_ASSOCIATION, EditorInputCapabilities, IEditorInputWithDiffResources, IEditorPane, IEditorPaneSelection, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { createEditorTypeActions, getAvailableEditorTypes } from '../../../../browser/parts/editor/editorTypePicker.js';
import { EditorMatchRuleSource, EditorMatches, IEditorResolverService, IEditorResolverServiceGetEditorMatchesOptions, RegisteredEditorInfo, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService, PreferredGroup, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IEditorGroupsView, IEditorGroupView } from '../../../../browser/parts/editor/editor.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TextEditorPaneSelection } from '../../../../browser/parts/editor/textEditor.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { Schemas } from '../../../../../base/common/network.js';

suite('Editor Type Picker', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const noModels = new class extends mock<IModelService>() {
		override getModel() { return null; }
	};

	function createGroup(input: IUntypedEditorInput | undefined, activate: (group: IEditorGroupView) => void = () => { }, getSelection?: () => IEditorPaneSelection, capabilities = EditorInputCapabilities.None): IEditorGroupView {
		const sourceEditor = disposables.add(new class extends EditorInput {
			override readonly resource = undefined;
			override get capabilities() { return capabilities; }
			override get typeId(): string { return 'test.editor'; }
			override toUntyped(): IUntypedEditorInput | undefined { return input; }
		}());
		return new class extends mock<IEditorGroupView>() {
			override readonly id = 42;
			override readonly activeEditor = sourceEditor;
			override readonly activeEditorPane = new class extends mock<IEditorPane>() {
				override readonly input = sourceEditor;
				override getSelection() { return getSelection?.(); }
			};
			override getIndexOfEditor() { return 3; }
			override readonly groupsView = new class extends mock<IEditorGroupsView>() {
				override activateGroup(group: IEditorGroupView) {
					activate(group);
					return group;
				}
			};
		};
	}

	function editor(id: string, editorPriority: RegisteredEditorPriority, diffPriority = editorPriority): RegisteredEditorInfo {
		return {
			id,
			label: id,
			priority: {
				editor: editorPriority,
				diff: diffPriority,
				merge: editorPriority,
			}
		};
	}

	function editorMatches(editors: readonly RegisteredEditorInfo[], defaultEditorId = DEFAULT_EDITOR_ASSOCIATION.id): EditorMatches {
		const matches = editors.map(editor => ({
			editor,
			priority: editor.priority.editor,
			source: EditorMatchRuleSource.EditorRegistration as const,
			globPattern: '*.test',
			associationPattern: '*.test'
		}));
		const defaultRuleIndex = matches.findIndex(match => match.editor.id === defaultEditorId);
		return new EditorMatches(matches, defaultRuleIndex, defaultRuleIndex, false);
	}

	test('inline custom diff editor is classified as a diff editor', () => {
		const original = URI.file('/original/test.md');
		const modified = URI.file('/modified/test.md');
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.markdownEditor', RegisteredEditorPriority.option, RegisteredEditorPriority.explicit),
		];
		const matches = editorMatches(registeredEditors);
		const input = disposables.add(new class extends EditorInput implements IEditorInputWithDiffResources {
			override get typeId(): string { return 'test.inlineCustomDiffEditor'; }
			override get editorId(): string { return 'test.markdownEditor'; }
			override get resource(): URI { return modified; }
			get diffResources(): IEditorInputWithDiffResources['diffResources'] { return { original, modified }; }
			override getName(): string { return 'test'; }
		}());
		const requestedResources: URI[] = [];
		const requestedOptions: (IEditorResolverServiceGetEditorMatchesOptions | undefined)[] = [];
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override getEditorMatches(resource: URI, options?: IEditorResolverServiceGetEditorMatchesOptions): EditorMatches {
				requestedResources.push(resource);
				requestedOptions.push(options);
				return matches;
			}
		};

		const result = getAvailableEditorTypes(input, editorResolverService, noModels);

		assert.deepStrictEqual({ requestedResources, requestedOptions, result }, {
			requestedResources: [modified],
			requestedOptions: [{
				isDiffEditor: true,
			}],
			result: {
				resource: modified,
				isDiffEditor: true,
				originalResource: original,
				modifiedResource: modified,
				currentId: 'test.markdownEditor',
				editorMatches: matches,
				editors: registeredEditors,
			}
		});
	});
	test('hidden editor types are omitted unless currently active', () => {
		const resource = URI.file('/workspace/test.md');
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.markdownEditor', RegisteredEditorPriority.option),
			editor('test.markdownPreview', RegisteredEditorPriority.option),
		];
		const matches = editorMatches(registeredEditors);
		class TestEditorInput extends EditorInput {
			constructor(private readonly id: string) {
				super();
			}

			override get typeId(): string { return 'test.editor'; }
			override get editorId(): string { return this.id; }
			override get resource(): URI { return resource; }
			override getName(): string { return 'test'; }
		}
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override getEditorMatches(): EditorMatches {
				return matches;
			}
		};
		const markdownEditor = disposables.add(new TestEditorInput('test.markdownEditor'));
		const markdownPreview = disposables.add(new TestEditorInput('test.markdownPreview'));
		const getEditorIds = (input: EditorInput) => getAvailableEditorTypes(input, editorResolverService, noModels, ['test.markdownPreview'])?.editors.map(editor => editor.id);

		assert.deepStrictEqual({
			hidden: getEditorIds(markdownEditor),
			active: getEditorIds(markdownPreview),
		}, {
			hidden: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.markdownEditor'],
			active: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.markdownEditor', 'test.markdownPreview'],
		});
	});

	test('exclusive matches suppress the editor type picker', () => {
		const resource = URI.file('/workspace/test.hex');
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.hexEditor', RegisteredEditorPriority.exclusive),
		];
		const matches = editorMatches(registeredEditors, 'test.hexEditor');
		const input = disposables.add(new class extends EditorInput {
			override get typeId(): string { return 'test.hexEditorInput'; }
			override get editorId(): string { return 'test.hexEditor'; }
			override get resource(): URI { return resource; }
			override getName(): string { return 'test'; }
		}());
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override getEditorMatches(): EditorMatches {
				return matches;
			}
		};

		assert.strictEqual(getAvailableEditorTypes(input, editorResolverService, noModels), undefined);
	});

	test('untitled files in a custom editor only offer other editors when backed by a live text model', () => {
		const resource = URI.from({ scheme: Schemas.untitled, path: 'example.md' });
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.textCustomEditor', RegisteredEditorPriority.default),
			editor('test.binaryCustomEditor', RegisteredEditorPriority.option),
		];
		const matches = editorMatches(registeredEditors, 'test.textCustomEditor');
		class TestCustomEditorInput extends EditorInput {
			constructor(
				private readonly id: string,
				private readonly caps: EditorInputCapabilities,
			) {
				super();
			}

			override get typeId(): string { return 'test.customEditorInput'; }
			override get editorId(): string { return this.id; }
			override get resource(): URI { return resource; }
			override get capabilities(): EditorInputCapabilities { return this.caps; }
			override getName(): string { return 'test'; }
		}
		const textCustomEditor = disposables.add(new TestCustomEditorInput('test.textCustomEditor', EditorInputCapabilities.Untitled | EditorInputCapabilities.UsesTextModel));
		const binaryCustomEditor = disposables.add(new TestCustomEditorInput('test.binaryCustomEditor', EditorInputCapabilities.Untitled));
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override getEditorMatches(): EditorMatches {
				return matches;
			}
		};
		const withModel = new class extends mock<IModelService>() {
			override getModel(): ITextModel | null { return new class extends mock<ITextModel>() { }; }
		};

		assert.deepStrictEqual({
			textWithoutModel: getAvailableEditorTypes(textCustomEditor, editorResolverService, noModels),
			textWithModel: getAvailableEditorTypes(textCustomEditor, editorResolverService, withModel)?.editors.map(editor => editor.id),
			binaryWithStaleModel: getAvailableEditorTypes(binaryCustomEditor, editorResolverService, withModel),
		}, {
			textWithoutModel: undefined,
			textWithModel: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.textCustomEditor', 'test.binaryCustomEditor'],
			binaryWithStaleModel: undefined,
		});
	});

	test('returns undefined when the active editor is not among the matched editors', () => {
		const resource = URI.file('/workspace/test.txt');
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.markdownEditor', RegisteredEditorPriority.option),
		];
		const matches = editorMatches(registeredEditors);
		const input = disposables.add(new class extends EditorInput {
			override get typeId(): string { return 'test.customEditorInput'; }
			override get editorId(): string { return 'luna.editor'; }
			override get resource(): URI { return resource; }
			override getName(): string { return 'test'; }
		}());
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override getEditorMatches(): EditorMatches {
				return matches;
			}
		};

		assert.strictEqual(getAvailableEditorTypes(input, editorResolverService, noModels), undefined);
	});

	test('unconfigured universal optional matches only make the picker visible while active', () => {
		const resource = URI.file('/workspace/test.md');
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.universalPreview', RegisteredEditorPriority.option),
		];
		const matches = new EditorMatches(registeredEditors.map(editor => ({
			editor,
			priority: editor.priority.editor,
			source: EditorMatchRuleSource.EditorRegistration,
			globPattern: '*',
			associationPattern: '*.md'
		})), 0, 0, false);
		class TestEditorInput extends EditorInput {
			constructor(private readonly id: string) {
				super();
			}

			override get typeId(): string { return 'test.editorInput'; }
			override get editorId(): string { return this.id; }
			override get resource(): URI { return resource; }
			override getName(): string { return 'test'; }
		}
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override getEditorMatches(): EditorMatches {
				return matches;
			}
		};
		const textEditor = disposables.add(new TestEditorInput(DEFAULT_EDITOR_ASSOCIATION.id));
		const universalPreview = disposables.add(new TestEditorInput('test.universalPreview'));

		assert.deepStrictEqual({
			inactive: getAvailableEditorTypes(textEditor, editorResolverService, noModels),
			activeEditorIds: getAvailableEditorTypes(universalPreview, editorResolverService, noModels)?.editors.map(editor => editor.id)
		}, {
			inactive: undefined,
			activeEditorIds: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.universalPreview']
		});
	});

	test('set default uses the effective default scope instead of the active editor type', async () => {
		const resource = URI.file('/workspace/example.component.html');
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.componentEditor', RegisteredEditorPriority.default),
		];
		const updates: Array<{ resource: URI; editorId: string; forDiffEditor: boolean | undefined }> = [];
		const commands: Array<{ id: string; args: unknown[] }> = [];
		const matches = new EditorMatches(registeredEditors.map(editor => ({
			editor,
			priority: editor.priority.editor,
			source: EditorMatchRuleSource.EditorRegistration,
			globPattern: editor.id === 'test.componentEditor' ? '*.component.html' : '*',
			associationPattern: editor.id === 'test.componentEditor' ? '*.component.html' : '*.html'
		})), 1, 1, false);
		const editorResolverService = new class extends mock<IEditorResolverService>() {
			override setDefaultEditor(resource: URI, editorId: string, forDiffEditor?: boolean): void {
				updates.push({ resource, editorId, forDiffEditor });
			}
		};
		const commandService = new class extends mock<ICommandService>() {
			override async executeCommand<R = unknown>(id: string, ...args: unknown[]): Promise<R | undefined> {
				commands.push({ id, args });
				return undefined;
			}
		};
		const actions = createEditorTypeActions({
			resource,
			isDiffEditor: false,
			currentId: DEFAULT_EDITOR_ASSOCIATION.id,
			editorMatches: matches,
			editors: registeredEditors
		}, createGroup({ resource }), editorResolverService, commandService, new class extends mock<IEditorService>() { });
		const setDefaultSubmenu = actions.find((action): action is SubmenuAction => action instanceof SubmenuAction);
		assert.ok(setDefaultSubmenu);

		await setDefaultSubmenu.actions[0].run();

		assert.deepStrictEqual({
			label: setDefaultSubmenu.label,
			checked: setDefaultSubmenu.actions.map(action => action.checked),
			updates,
			commands
		}, {
			label: 'Set Default for \'*.component.html\'',
			checked: [false, true],
			updates: [{
				resource,
				editorId: DEFAULT_EDITOR_ASSOCIATION.id,
				forDiffEditor: false
			}],
			commands: [{
				id: 'reopenActiveEditorWith',
				args: [DEFAULT_EDITOR_ASSOCIATION.id, { groupId: 42, editorIndex: 3 }]
			}]
		});
	});

	test('set default submenu is omitted for extensionless resources', () => {
		const registeredEditors = [
			editor(DEFAULT_EDITOR_ASSOCIATION.id, RegisteredEditorPriority.builtin),
			editor('test.markdownEditor', RegisteredEditorPriority.option),
		];
		const matches = editorMatches(registeredEditors);
		const hasSetDefaultSubmenu = (resource: URI) => createEditorTypeActions({
			resource,
			isDiffEditor: false,
			currentId: DEFAULT_EDITOR_ASSOCIATION.id,
			editorMatches: matches,
			editors: registeredEditors
		}, createGroup({ resource }), new class extends mock<IEditorResolverService>() { }, new class extends mock<ICommandService>() { }, new class extends mock<IEditorService>() { })
			.some(action => action instanceof SubmenuAction);

		assert.deepStrictEqual({
			extensionlessUntitled: hasSetDefaultSubmenu(URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' })),
			untitledWithExtension: hasSetDefaultSubmenu(URI.from({ scheme: Schemas.untitled, path: 'example.md' })),
		}, {
			extensionlessUntitled: false,
			untitledWithExtension: true,
		});
	});

	for (const capabilities of [EditorInputCapabilities.None, EditorInputCapabilities.Singleton]) {
		test(`side-open alternatives respect source capabilities ${capabilities}`, () => {
			const resource = URI.file('/workspace/test.md');
			const group = createGroup({ resource }, undefined, undefined, capabilities);
			const registeredEditors = [editor('test.current', RegisteredEditorPriority.builtin), editor('test.other', RegisteredEditorPriority.option)];
			const actions = createEditorTypeActions({
				resource, isDiffEditor: false, currentId: 'test.current', editorMatches: editorMatches(registeredEditors, 'test.current'), editors: registeredEditors
			}, group, new class extends mock<IEditorResolverService>() { }, new class extends mock<ICommandService>() { }, new class extends mock<IEditorService>() { });

			assert.deepStrictEqual(actions.slice(0, 2).map(action => ({ id: action.id, alternative: action.alt?.id })), [
				{ id: 'test.current', alternative: capabilities === EditorInputCapabilities.Singleton ? undefined : 'editorType.openToSide.test.current' },
				{ id: 'test.other', alternative: 'editorType.openToSide.test.other' }
			]);
		});
	}

	for (const isDiffEditor of [false, true]) {
		test(`opens the source ${isDiffEditor ? 'diff' : 'editor'} with the selected type to its side without reopening it`, async () => {
			const resource = URI.file('/workspace/test.md');
			const original = URI.file('/workspace/original.md');
			const options = { override: 'test.oldEditor', pinned: false, preserveFocus: true };
			const input: IUntypedEditorInput = isDiffEditor ? { original: { resource: original }, modified: { resource }, options } : { resource, options };
			const commands: unknown[][] = [];
			const opens: unknown[] = [];
			let activeGroupId = 99;
			let selection = new Selection(10, 3, 12, 7);
			const group = createGroup(input, group => activeGroupId = group.id, () => new TextEditorPaneSelection(selection));
			const registeredEditors = [editor('test.oldEditor', RegisteredEditorPriority.builtin), editor('test.newEditor', RegisteredEditorPriority.option)];
			const actions = createEditorTypeActions({
				resource, isDiffEditor, currentId: 'test.oldEditor', editorMatches: editorMatches(registeredEditors, 'test.oldEditor'), editors: registeredEditors
			}, group, new class extends mock<IEditorResolverService>() { }, new class extends mock<ICommandService>() {
				override async executeCommand<T>(...args: unknown[]): Promise<T | undefined> {
					commands.push(args);
					return undefined;
				}
			}, new class extends mock<IEditorService>() {
				override async openEditor(input: IUntypedEditorInput | EditorInput, target?: PreferredGroup | IEditorOptions) {
					opens.push({ input, target, sourceGroupId: activeGroupId });
					activeGroupId = 100;
					return undefined;
				}
			});

			const firstSelection = selection;
			await actions[1].alt!.run();
			selection = new Selection(20, 1, 23, 5);
			await actions[1].alt!.run();
			const expectedOpen = {
				target: SIDE_GROUP,
				sourceGroupId: 42
			};
			assert.deepStrictEqual({ commands, opens, sourceOptions: input.options, labels: [actions[1].label, actions[1].alt!.label] }, {
				commands: [],
				opens: [firstSelection, selection].map(selection => ({
					...expectedOpen,
					input: { ...input, options: { override: 'test.newEditor', pinned: true, preserveFocus: false, selection, selectionRevealType: TextEditorSelectionRevealType.CenterIfOutsideViewport } }
				})),
				sourceOptions: options,
				labels: ['test.newEditor', 'test.newEditor (Open to the Side)']
			});

			await actions[1].run();
			assert.deepStrictEqual(commands, [['reopenActiveEditorWith', 'test.newEditor', { groupId: 42, editorIndex: 3 }]]);
		});
	}

});
