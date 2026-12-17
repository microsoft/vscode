/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { Barrier } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { extname } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { DEFAULT_EDITOR_ASSOCIATION, IUntypedEditorInput } from '../../../../common/editor.js';
import { DiffEditorInput } from '../../../../common/editor/diffEditorInput.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { EditorResolverService } from '../../browser/editorResolverService.js';
import { IEditorGroupsService } from '../../common/editorGroupsService.js';
import { diffEditorsAssociationsAgentsWindowDefault, EditorInputFactoryObject, EditorMatchRuleSource, EditorMatches, IEditorResolverService, ResolvedStatus, RegisteredEditorPriority, diffEditorsAssociationsSettingId, editorsAssociationsAgentsWindowDefault, editorsAssociationsSettingId, markdownDefaultEditorAgentsWindowSettingId, MarkdownDefaultEditorMode } from '../../common/editorResolverService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { createEditorPart, ITestInstantiationService, TestFileEditorInput, TestServiceAccessor, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TestExtensionService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { FileOperationError, FileOperationResult } from '../../../../../platform/files/common/files.js';
import { NotificationPriority } from '../../../../../platform/notification/common/notification.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ConfigurationMigration, Extensions as WorkbenchExtensions, IConfigurationMigrationRegistry } from '../../../../common/configuration.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';

suite('EditorResolverService', () => {
	test('Agents window editor defaults use the Integrated Browser for HTML when available and follow the Markdown editor setting', () => {
		assert.deepStrictEqual({
			enabled: editorsAssociationsAgentsWindowDefault({ markdownDefaultEditor: 'on', integratedBrowserAvailable: true }),
			disabled: editorsAssociationsAgentsWindowDefault({ markdownDefaultEditor: 'off', integratedBrowserAvailable: true }),
			unavailable: editorsAssociationsAgentsWindowDefault({ markdownDefaultEditor: 'on', integratedBrowserAvailable: false }),
		}, {
			enabled: { '*.html': 'workbench.editor.browser', '*.md': 'vscode.markdown.editor' },
			disabled: { '*.html': 'workbench.editor.browser', '*.md': 'vscode.markdown.preview.editor' },
			unavailable: { '*.md': 'vscode.markdown.editor' },
		});
	});

	test('Agents window Markdown file and diff defaults follow screen-reader mode only in auto', () => {
		const modes: (MarkdownDefaultEditorMode | undefined)[] = [undefined, 'auto', 'on', 'off'];
		const defaults = modes.flatMap(markdownDefaultEditor =>
			[false, true].map(screenReaderOptimized => {
				const options = { markdownDefaultEditor, screenReaderOptimized, integratedBrowserAvailable: false };
				return [editorsAssociationsAgentsWindowDefault(options), diffEditorsAssociationsAgentsWindowDefault(options)];
			}));
		const expectedEditors = [
			'vscode.markdown.editor', DEFAULT_EDITOR_ASSOCIATION.id,
			'vscode.markdown.editor', DEFAULT_EDITOR_ASSOCIATION.id,
			'vscode.markdown.editor', 'vscode.markdown.editor',
			'vscode.markdown.preview.editor', 'vscode.markdown.preview.editor'
		];
		assert.deepStrictEqual(defaults, expectedEditors.map(editor => [{ '*.md': editor }, { '*.md': editor }]));
	});

	test('Agents window Markdown default migration preserves boolean preferences and leaves modes unchanged', async () => {
		const migrations = Registry.as<IConfigurationMigrationRegistry & { readonly migrations: readonly ConfigurationMigration[] }>(WorkbenchExtensions.ConfigurationMigration).migrations;
		const migration = migrations.find(migration => migration.key === markdownDefaultEditorAgentsWindowSettingId);
		assert.deepStrictEqual(await Promise.all([true, false, 'auto', 'on', 'off', undefined].map(value => migration?.migrateFn(value, () => undefined))), [
			{ value: 'on' }, { value: 'off' }, [], [], [], []
		]);
	});

	test('Explicit Markdown associations take precedence over screen-reader-aware defaults', async () => {
		let screenReaderOptimized = false;
		let workspaceAssociation = false;
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				if (key !== editorsAssociationsSettingId) {
					return super.inspect<T>(key);
				}
				const defaultValue = editorsAssociationsAgentsWindowDefault({ markdownDefaultEditor: 'auto', screenReaderOptimized, integratedBrowserAvailable: false });
				return {
					defaultValue: defaultValue as T,
					userValue: { '*.md': 'test.userEditor' } as T,
					workspaceValue: workspaceAssociation ? { '*.md': 'test.workspaceEditor' } as T : undefined
				};
			}
		}();
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		const associations = [false, true].flatMap(workspace => [false, true].map(screenReader => {
			workspaceAssociation = workspace;
			screenReaderOptimized = screenReader;
			return service.getAllUserAssociations();
		}));
		assert.deepStrictEqual(associations, [
			'test.userEditor', 'test.userEditor', 'test.workspaceEditor', 'test.workspaceEditor'
		].map(viewType => [{ filenamePattern: '*.md', viewType }]));
	});


	const TEST_EDITOR_INPUT_ID = 'testEditorInputForEditorResolverService';
	const disposables = new DisposableStore();

	teardown(() => {
		disposables.clear();
		sinon.restore();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	async function createEditorResolverService(instantiationService: ITestInstantiationService = workbenchInstantiationService(undefined, disposables)): Promise<[EditorPart, EditorResolverService, TestServiceAccessor]> {
		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		const editorResolverService = instantiationService.createInstance(EditorResolverService);
		instantiationService.stub(IEditorResolverService, editorResolverService);
		disposables.add(editorResolverService);

		return [part, editorResolverService, instantiationService.createInstance(TestServiceAccessor)];
	}

	function constructDisposableFileEditorInput(uri: URI, typeId: string, store: DisposableStore): TestFileEditorInput {
		const editor = new TestFileEditorInput(uri, typeId);
		store.add(editor);
		return editor;
	}

	const MAX_FILE_SIZE = 64 * 1024;
	const SIZE_LIMITED_EDITOR_ID = 'test.sizeLimitedEditor';
	const CONDITIONAL_EDITOR_ID = 'test.conditionalEditor';

	function registerEditors(service: EditorResolverService, editors: readonly { readonly id: string; readonly when?: string; readonly maxFileSize?: number }[]): void {
		for (const { id, when, maxFileSize } of editors) {
			disposables.add(service.registerEditor('*.md', {
				id, label: id, priority: RegisteredEditorPriority.builtin, when: ContextKeyExpr.deserialize(when), maxFileSize,
			}, {}, {
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, id, disposables) }),
				createDiffEditorInput: ({ original, modified }) => ({
					editor: constructDisposableFileEditorInput(modified.resource ?? original.resource!, id, disposables),
				}),
			}));
		}
	}

	function registerSizeLimitedEditors(service: EditorResolverService): void {
		registerEditors(service, [{ id: DEFAULT_EDITOR_ASSOCIATION.id }, { id: SIZE_LIMITED_EDITOR_ID, maxFileSize: MAX_FILE_SIZE }]);
	}

	async function resolveTypeId(service: EditorResolverService, part: EditorPart, input: IUntypedEditorInput): Promise<string | undefined> {
		const result = await service.resolveEditor(input, part.activeGroup);
		assert.notStrictEqual(typeof result, 'number');
		return typeof result === 'number' ? undefined : result.editor.typeId;
	}

	test('Automatic opens of resources above an editor\'s maxFileSize use the text editor, explicit opens do not', async () => {
		let size = MAX_FILE_SIZE;
		const fileService = disposables.add(new class extends TestFileService {
			override async stat(resource: URI) {
				return { ...await super.stat(resource), size };
			}
		}());
		const configurationService = new TestConfigurationService({ [editorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID } });
		const instantiation = workbenchInstantiationService({ fileService: () => fileService, configurationService: () => configurationService }, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiation);
		registerSizeLimitedEditors(service);
		const notify = sinon.spy(accessor.notificationService, 'notify');
		const resource = URI.file('/large.md');
		assert.strictEqual(await resolveTypeId(service, part, { resource }), SIZE_LIMITED_EDITOR_ID);
		size++;
		assert.strictEqual(await resolveTypeId(service, part, { resource }), DEFAULT_EDITOR_ASSOCIATION.id);
		assert.strictEqual(notify.lastCall.args[0].priority, NotificationPriority.SILENT);
		assert.strictEqual(await resolveTypeId(service, part, { resource, options: { override: SIZE_LIMITED_EDITOR_ID } }), SIZE_LIMITED_EDITOR_ID);
		assert.strictEqual(notify.callCount, 1);
	});

	test('maxFileSize checks use unsaved UTF-8 content and both sides of a diff', async () => {
		const configurationService = new TestConfigurationService({
			[editorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID },
			[diffEditorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID },
		});
		const [part, service, accessor] = await createEditorResolverService(workbenchInstantiationService({ configurationService: () => configurationService }, disposables));
		registerSizeLimitedEditors(service);
		const original = URI.file('/original.md');
		const modified = URI.file('/modified.md');
		disposables.add(accessor.modelService.createModel('é'.repeat(MAX_FILE_SIZE / 2 + 1), null, original));
		disposables.add(accessor.modelService.createModel('# Small', null, modified));
		assert.strictEqual(await resolveTypeId(service, part, { resource: original }), DEFAULT_EDITOR_ASSOCIATION.id);
		assert.strictEqual(await resolveTypeId(service, part, { original: { resource: original }, modified: { resource: modified } }), DEFAULT_EDITOR_ASSOCIATION.id);
	});

	test('maxFileSize checks allow new files but propagate other file errors', async () => {
		let operation = FileOperationResult.FILE_NOT_FOUND;
		const fileService = disposables.add(new class extends TestFileService {
			override async stat(_resource: URI): Promise<never> {
				throw new FileOperationError('Size check failed', operation);
			}
		}());
		const configurationService = new TestConfigurationService({ [editorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID } });
		const [part, service] = await createEditorResolverService(workbenchInstantiationService({ fileService: () => fileService, configurationService: () => configurationService }, disposables));
		registerSizeLimitedEditors(service);
		assert.strictEqual(await resolveTypeId(service, part, { resource: URI.file('/new.md') }), SIZE_LIMITED_EDITOR_ID);
		operation = FileOperationResult.FILE_PERMISSION_DENIED;
		await assert.rejects(service.resolveEditor({ resource: URI.file('/denied.md') }, part.activeGroup), /Size check failed/);
	});

	async function createConditionalEditorResolverService(editorIds: readonly string[]) {
		const configurationService = new TestConfigurationService({ [editorsAssociationsSettingId]: { '*.md': CONDITIONAL_EDITOR_ID } });
		const contextKeyService = disposables.add(new ContextKeyService(configurationService));
		const condition = contextKeyService.createKey<boolean>('testCondition', false);
		const [part, service] = await createEditorResolverService(workbenchInstantiationService({ configurationService: () => configurationService, contextKeyService: () => contextKeyService }, disposables));
		registerEditors(service, editorIds.map(id => ({ id, when: id === CONDITIONAL_EDITOR_ID ? 'testCondition' : undefined })));
		return { part, service, condition };
	}

	test('Editors whose when clause is false are not offered and their associations use the text editor', async () => {
		const { part, service, condition } = await createConditionalEditorResolverService([DEFAULT_EDITOR_ASSOCIATION.id, CONDITIONAL_EDITOR_ID]);
		const resource = URI.file('/conditional.md');
		assert.deepStrictEqual(service.getEditors(resource).map(editor => editor.id), [DEFAULT_EDITOR_ASSOCIATION.id]);
		assert.deepStrictEqual(service.getEditors().map(editor => editor.id), [DEFAULT_EDITOR_ASSOCIATION.id]);
		assert.strictEqual(await resolveTypeId(service, part, { resource }), DEFAULT_EDITOR_ASSOCIATION.id);
		condition.set(true);
		assert.ok(service.getEditors(resource).some(editor => editor.id === CONDITIONAL_EDITOR_ID));
		assert.strictEqual(await resolveTypeId(service, part, { resource }), CONDITIONAL_EDITOR_ID);
	});

	test('An association with an editor whose when clause is false uses the text editor even when another default editor matches', async () => {
		const { part, service } = await createConditionalEditorResolverService(['other.default.editor', DEFAULT_EDITOR_ASSOCIATION.id, CONDITIONAL_EDITOR_ID]);
		assert.strictEqual(await resolveTypeId(service, part, { resource: URI.file('/other.md') }), DEFAULT_EDITOR_ASSOCIATION.id);
	});

	function constructDisposableDiffEditorInput(accessor: TestServiceAccessor, original: { readonly resource?: URI }, modified: { readonly resource?: URI }, typeId: string): DiffEditorInput {
		return accessor.instantiationService.createInstance(
			DiffEditorInput,
			'name',
			'description',
			constructDisposableFileEditorInput(original.resource ?? URI.from({ scheme: Schemas.untitled }), typeId, disposables),
			constructDisposableFileEditorInput(modified.resource ?? URI.from({ scheme: Schemas.untitled }), typeId, disposables),
			undefined);
	}

	function registerDefaultEditorTestEditors(service: EditorResolverService, additionalDefaultEditorId?: string): void {
		const factory: EditorInputFactoryObject = {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) }),
			createDiffEditorInput: ({ modified }) => {
				if (!modified.resource) {
					throw new Error('Expected modified resource.');
				}
				return { editor: new TestFileEditorInput(modified.resource, TEST_EDITOR_INPUT_ID) };
			}
		};
		disposables.add(service.registerEditor('*', {
			id: DEFAULT_EDITOR_ASSOCIATION.id,
			label: DEFAULT_EDITOR_ASSOCIATION.displayName,
			priority: RegisteredEditorPriority.builtin
		}, {}, factory));
		disposables.add(service.registerEditor('*.component.html', {
			id: 'test.componentEditor',
			label: 'Component Editor',
			priority: RegisteredEditorPriority.default
		}, {}, factory));
		if (additionalDefaultEditorId) {
			disposables.add(service.registerEditor('*.component.html', {
				id: additionalDefaultEditorId,
				label: 'Additional Component Editor',
				priority: RegisteredEditorPriority.default
			}, {}, factory));
		}
	}

	function createMutableConfigurationService(configuration: Record<string, unknown>): TestConfigurationService & { readonly updateCount: number } {
		return new class extends TestConfigurationService {
			updateCount = 0;

			override async updateValue(key: string, value: unknown): Promise<void> {
				this.updateCount++;
				await this.setUserConfiguration(key, value);
			}
		}(configuration);
	}

	test('Simple Resolve', async () => {
		const [part, service] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
			}
		);

		const resultingResolution = await service.resolveEditor({ resource: URI.file('my://resource-basics.test') }, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, TEST_EDITOR_INPUT_ID);
			resultingResolution.editor.dispose();
		}
		registeredEditor.dispose();
	});

	test('singlePerResource finds editors by preferred resource', async () => {
		const [part, service] = await createEditorResolverService();
		const resource = URI.file('/workspace/index.test');
		const editorId = 'TEST_EDITOR';
		const existingEditor = constructDisposableFileEditorInput(URI.from({ scheme: Schemas.vscodeBrowser, path: 'browser-id' }), editorId, disposables);
		Object.defineProperty(existingEditor, 'preferredResource', { value: resource });
		await part.activeGroup.openEditor(existingEditor);
		let createCount = 0;
		disposables.add(service.registerEditor('*.test',
			{
				id: editorId,
				label: 'Test Editor Label',
				priority: RegisteredEditorPriority.default
			},
			{
				singlePerResource: true
			},
			{
				createEditorInput: () => {
					createCount++;
					return { editor: constructDisposableFileEditorInput(resource, editorId, disposables) };
				},
			}
		));

		const result = await service.resolveEditor({ resource, options: { override: editorId } }, part.activeGroup);

		assert.ok(result && result !== ResolvedStatus.ABORT && result !== ResolvedStatus.NONE);
		assert.deepStrictEqual({
			reusedExistingEditor: result.editor === existingEditor,
			createCount
		}, {
			reusedExistingEditor: true,
			createCount: 0
		});
	});

	test('Untitled Resolve', async () => {
		const UNTITLED_TEST_EDITOR_INPUT_ID = 'UNTITLED_TEST_INPUT';
		const [part, service] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
				createUntitledEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput((resource ? resource : URI.from({ scheme: Schemas.untitled })), UNTITLED_TEST_EDITOR_INPUT_ID) }),
			}
		);

		// Untyped untitled - no resource
		let resultingResolution = await service.resolveEditor({ resource: undefined }, part.activeGroup);
		assert.ok(resultingResolution);
		// We don't expect untitled to match the *.test glob
		assert.strictEqual(typeof resultingResolution, 'number');

		// Untyped untitled - with untitled resource
		resultingResolution = await service.resolveEditor({ resource: URI.from({ scheme: Schemas.untitled, path: 'foo.test' }) }, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, UNTITLED_TEST_EDITOR_INPUT_ID);
			resultingResolution.editor.dispose();
		}

		// Untyped untitled - file resource with forceUntitled
		resultingResolution = await service.resolveEditor({ resource: URI.file('/fake.test'), forceUntitled: true }, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, UNTITLED_TEST_EDITOR_INPUT_ID);
			resultingResolution.editor.dispose();
		}

		registeredEditor.dispose();
	});

	test('Side by side Resolve', async () => {
		const [part, service] = await createEditorResolverService();
		const registeredEditorPrimary = service.registerEditor('*.test-primary',
			{
				id: 'TEST_EDITOR_PRIMARY',
				label: 'Test Editor Label Primary',
				detail: 'Test Editor Details Primary',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
			}
		);

		const registeredEditorSecondary = service.registerEditor('*.test-secondary',
			{
				id: 'TEST_EDITOR_SECONDARY',
				label: 'Test Editor Label Secondary',
				detail: 'Test Editor Details Secondary',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
			}
		);

		const resultingResolution = await service.resolveEditor({
			primary: { resource: URI.file('my://resource-basics.test-primary') },
			secondary: { resource: URI.file('my://resource-basics.test-secondary') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editorinputs.sidebysideEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}
		registeredEditorPrimary.dispose();
		registeredEditorSecondary.dispose();
	});

	test('Diff editor Resolve', async () => {
		const [part, service, accessor] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test-diff',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		const resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-diff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}
		registeredEditor.dispose();
	});

	test('Diff editor Resolve - Falls back to editor associations', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.test-diff-association': 'TEST_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let customDiffCounter = 0;
		let defaultDiffCounter = 0;

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.builtin
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					defaultDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, TEST_EDITOR_INPUT_ID) };
				}
			}
		);

		const customRegisteredEditor = service.registerEditor('*.test-diff-association',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, CUSTOM_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					customDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, CUSTOM_EDITOR_INPUT_ID) };
				}
			}
		);

		const resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-diff-association') },
			modified: { resource: URI.file('resource-basics.test-diff-association') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(customDiffCounter, 1);
			assert.strictEqual(defaultDiffCounter, 0);
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		defaultRegisteredEditor.dispose();
		customRegisteredEditor.dispose();
	});

	test('Diff editor Resolve - Diff associations override editor associations', async () => {
		const EDITOR_ASSOCIATION_INPUT_ID = 'testEditorAssociationInput';
		const DIFF_ASSOCIATION_INPUT_ID = 'testDiffAssociationInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.test-diff-association': 'TEST_EDITOR'
				},
				[diffEditorsAssociationsSettingId]: {
					'*.test-diff-association': 'TEST_DIFF_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let editorAssociationDiffCounter = 0;
		let diffAssociationDiffCounter = 0;

		const editorAssociationRegisteredEditor = service.registerEditor('*.test-diff-association',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, EDITOR_ASSOCIATION_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					editorAssociationDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, EDITOR_ASSOCIATION_INPUT_ID) };
				}
			}
		);

		const diffAssociationRegisteredEditor = service.registerEditor('*.test-diff-association',
			{
				id: 'TEST_DIFF_EDITOR',
				label: 'Test Diff Editor Label',
				detail: 'Test Diff Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, DIFF_ASSOCIATION_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					diffAssociationDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, DIFF_ASSOCIATION_INPUT_ID) };
				}
			}
		);

		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-diff-association') },
			modified: { resource: URI.file('resource-basics.test-diff-association') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorAssociationDiffCounter, 0);
			assert.strictEqual(diffAssociationDiffCounter, 1);
			diffResolution.editor.dispose();
		} else {
			assert.fail();
		}

		const editorResolution = await service.resolveEditor({ resource: URI.file('resource-basics.test-diff-association') }, part.activeGroup);
		assert.ok(editorResolution);
		assert.notStrictEqual(typeof editorResolution, 'number');
		if (editorResolution !== ResolvedStatus.ABORT && editorResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorResolution.editor.typeId, EDITOR_ASSOCIATION_INPUT_ID);
			editorResolution.editor.dispose();
		} else {
			assert.fail();
		}

		editorAssociationRegisteredEditor.dispose();
		diffAssociationRegisteredEditor.dispose();
	});

	test('Editor Resolve - editorAssociations only select an `explicit` editor in the associated mode', async () => {
		const DEFAULT_DIFF_INPUT_ID = 'testDefaultDiffInput';
		const EXPLICIT_DIFF_INPUT_ID = 'testExplicitDiffInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.test-explicit-diff': 'EXPLICIT_DIFF_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let defaultDiffCounter = 0;
		let explicitDiffCounter = 0;

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.builtin
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					defaultDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, DEFAULT_DIFF_INPUT_ID) };
				}
			}
		);

		const explicitDiffRegisteredEditor = service.registerEditor('*.test-explicit-diff',
			{
				id: 'EXPLICIT_DIFF_EDITOR',
				label: 'Explicit Diff Editor Label',
				detail: 'Explicit Diff Editor Details',
				priority: {
					editor: RegisteredEditorPriority.explicit,
					diff: RegisteredEditorPriority.explicit
				}
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, EXPLICIT_DIFF_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					explicitDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, EXPLICIT_DIFF_INPUT_ID) };
				}
			}
		);

		// The text-mode association does not opt the editor into diff mode.
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-explicit-diff') },
			modified: { resource: URI.file('resource-basics.test-explicit-diff') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(explicitDiffCounter, 0);
			assert.strictEqual(defaultDiffCounter, 1);
			diffResolution.editor.dispose();
		} else {
			assert.fail();
		}

		const editorResolution = await service.resolveEditor({ resource: URI.file('resource-basics.test-explicit-diff') }, part.activeGroup);
		assert.ok(editorResolution);
		assert.notStrictEqual(typeof editorResolution, 'number');
		if (editorResolution !== ResolvedStatus.ABORT && editorResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorResolution.editor.typeId, EXPLICIT_DIFF_INPUT_ID);
			editorResolution.editor.dispose();
		} else {
			assert.fail();
		}

		defaultRegisteredEditor.dispose();
		explicitDiffRegisteredEditor.dispose();
	});

	test('Diff editor Resolve - diffEditorAssociations select an `explicit` diff editor', async () => {
		const DEFAULT_DIFF_INPUT_ID = 'testDefaultDiffInput';
		const EXPLICIT_DIFF_INPUT_ID = 'testExplicitDiffInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[diffEditorsAssociationsSettingId]: {
					'*.test-explicit-diff': 'EXPLICIT_DIFF_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let defaultDiffCounter = 0;
		let explicitDiffCounter = 0;

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.builtin
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					defaultDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, DEFAULT_DIFF_INPUT_ID) };
				}
			}
		);

		const explicitDiffRegisteredEditor = service.registerEditor('*.test-explicit-diff',
			{
				id: 'EXPLICIT_DIFF_EDITOR',
				label: 'Explicit Diff Editor Label',
				detail: 'Explicit Diff Editor Details',
				priority: {
					editor: RegisteredEditorPriority.option,
					diff: RegisteredEditorPriority.explicit
				}
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, EXPLICIT_DIFF_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					explicitDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, EXPLICIT_DIFF_INPUT_ID) };
				}
			}
		);

		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-explicit-diff') },
			modified: { resource: URI.file('resource-basics.test-explicit-diff') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(defaultDiffCounter, 0);
			assert.strictEqual(explicitDiffCounter, 1);
			diffResolution.editor.dispose();
		} else {
			assert.fail();
		}

		defaultRegisteredEditor.dispose();
		explicitDiffRegisteredEditor.dispose();
	});

	test('getBinaryDiffFallbackEditor returns a diff-capable `explicit` editor and ignores non-diff editors', async () => {
		const [, service] = await createEditorResolverService();

		const explicitWithDiff = service.registerEditor('*.bin',
			{
				id: 'BINARY_EDITOR',
				label: 'Binary Editor',
				detail: 'Binary Editor Details',
				priority: {
					editor: RegisteredEditorPriority.default,
					diff: RegisteredEditorPriority.explicit
				}
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, 'binaryInput', disposables) }),
				createDiffEditorInput: ({ modified, original }) => ({ editor: constructDisposableFileEditorInput(modified.resource ?? original.resource!, 'binaryDiffInput', disposables) })
			}
		);

		// A custom editor that provides no diff factory must never be used as a binary diff fallback.
		const noDiff = service.registerEditor('*.noDiff',
			{
				id: 'NO_DIFF_EDITOR',
				label: 'No Diff Editor',
				detail: 'No Diff Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, 'noDiffInput', disposables) })
			}
		);

		assert.strictEqual(service.getBinaryDiffFallbackEditor(URI.file('file.bin')), 'BINARY_EDITOR');
		assert.strictEqual(service.getBinaryDiffFallbackEditor(URI.file('file.noDiff')), undefined);
		assert.strictEqual(service.getBinaryDiffFallbackEditor(URI.file('file.unrelated')), undefined);

		explicitWithDiff.dispose();
		noDiff.dispose();
	});

	test('Diff editor Resolve - Different Types', async () => {
		const [part, service, accessor] = await createEditorResolverService();
		let diffOneCounter = 0;
		let diffTwoCounter = 0;
		let defaultDiffCounter = 0;
		const registeredEditor = service.registerEditor('*.test-diff',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => {
					diffOneCounter++;
					return {
						editor: accessor.instantiationService.createInstance(
							DiffEditorInput,
							'name',
							'description',
							constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
							constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
							undefined)
					};
				}
			}
		);

		const secondRegisteredEditor = service.registerEditor('*.test-secondDiff',
			{
				id: 'TEST_EDITOR_2',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
				createDiffEditorInput: ({ modified, original, options }, group) => {
					diffTwoCounter++;
					return {
						editor: accessor.instantiationService.createInstance(
							DiffEditorInput,
							'name',
							'description',
							constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
							constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
							undefined)
					};
				}
			}
		);

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
				createDiffEditorInput: ({ modified, original, options }, group) => {
					defaultDiffCounter++;
					return {
						editor: accessor.instantiationService.createInstance(
							DiffEditorInput,
							'name',
							'description',
							constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
							constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
							undefined)
					};
				}
			}
		);

		let resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-diff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 0);
			assert.strictEqual(defaultDiffCounter, 0);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-secondDiff') },
			modified: { resource: URI.file('my://resource-basics.test-secondDiff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 0);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-secondDiff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 1);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-diff') },
			modified: { resource: URI.file('my://resource-basics.test-secondDiff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 2);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-secondDiff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') },
			options: { override: 'TEST_EDITOR' }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 2);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 2);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		registeredEditor.dispose();
		secondRegisteredEditor.dispose();
		defaultRegisteredEditor.dispose();
	});

	test('Registry & Events', async () => {
		const [, service] = await createEditorResolverService();

		let eventCounter = 0;
		disposables.add(service.onDidChangeEditorRegistrations(() => {
			eventCounter++;
		}));

		const editors = service.getEditors();

		const registeredEditor = service.registerEditor('*.test',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) })
			}
		);

		assert.strictEqual(eventCounter, 1);
		assert.strictEqual(service.getEditors().length, editors.length + 1);
		assert.strictEqual(service.getEditors().some(editor => editor.id === 'TEST_EDITOR'), true);

		registeredEditor.dispose();

		assert.strictEqual(eventCounter, 2);
		assert.strictEqual(service.getEditors().length, editors.length);
		assert.strictEqual(service.getEditors().some(editor => editor.id === 'TEST_EDITOR'), false);
	});

	test('getEditors excludes exclusive registrations before deduplicating editor IDs', async () => {
		const [, service] = await createEditorResolverService();
		const factory: EditorInputFactoryObject = {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) })
		};
		disposables.add(service.registerEditor('exclusive:/**', {
			id: 'test.multiPriority',
			label: 'Multi-Priority Editor',
			priority: RegisteredEditorPriority.exclusive
		}, {}, factory));
		disposables.add(service.registerEditor('file:/**/*.html', {
			id: 'test.multiPriority',
			label: 'Multi-Priority Editor',
			priority: RegisteredEditorPriority.option
		}, {}, factory));

		assert.deepStrictEqual({
			all: service.getEditors().filter(editor => editor.id === 'test.multiPriority'),
			associationCandidates: service.getEditors({ excludeExclusiveEditors: true }).filter(editor => editor.id === 'test.multiPriority')
		}, {
			all: [{
				id: 'test.multiPriority',
				label: 'Multi-Priority Editor',
				detail: undefined,
				when: undefined,
				maxFileSize: undefined,
				priority: {
					editor: RegisteredEditorPriority.exclusive,
					diff: RegisteredEditorPriority.exclusive,
					merge: RegisteredEditorPriority.exclusive
				}
			}],
			associationCandidates: [{
				id: 'test.multiPriority',
				label: 'Multi-Priority Editor',
				detail: undefined,
				when: undefined,
				maxFileSize: undefined,
				priority: {
					editor: RegisteredEditorPriority.option,
					diff: RegisteredEditorPriority.option,
					merge: RegisteredEditorPriority.option
				}
			}]
		});
	});

	test('getEditors excludes registrations without diff support when requested', async () => {
		const [, service] = await createEditorResolverService();
		const createEditorInput: EditorInputFactoryObject['createEditorInput'] = ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) });
		disposables.add(service.registerEditor('*.diffable', {
			id: 'test.diffable',
			label: 'Diffable Editor',
			priority: RegisteredEditorPriority.default
		}, {}, { createEditorInput, createDiffEditorInput: ({ modified }) => ({ editor: new TestFileEditorInput(modified.resource!, TEST_EDITOR_INPUT_ID) }) }));
		disposables.add(service.registerEditor('*.notDiffable', {
			id: 'test.notDiffable',
			label: 'Non-Diffable Editor',
			priority: RegisteredEditorPriority.default
		}, {}, { createEditorInput }));

		const testEditorIds = (editors: readonly { id: string }[]) => editors.map(editor => editor.id).filter(id => id.startsWith('test.'));
		assert.deepStrictEqual({
			all: testEditorIds(service.getEditors()),
			diff: testEditorIds(service.getEditors({ isDiffEditor: true }))
		}, {
			all: ['test.diffable', 'test.notDiffable'],
			diff: ['test.diffable']
		});
	});

	test('editor associations only apply where the registered editor supports the resource', async () => {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.html': 'test.fileOnly'
				}
			})
		}, disposables);
		const [part, service] = await createEditorResolverService(instantiationService);
		disposables.add(service.registerEditor('*', {
			id: 'test.default',
			label: 'Default Editor',
			priority: RegisteredEditorPriority.builtin
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, 'test.defaultInput') })
		}));
		disposables.add(service.registerEditor('file:/**/*.html', {
			id: 'test.fileOnly',
			label: 'File-Only Editor',
			priority: RegisteredEditorPriority.option
		}, {
			canSupportResource: resource => resource.scheme === Schemas.file
		}, {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, 'test.fileOnlyInput') })
		}));

		const fileResult = await service.resolveEditor({ resource: URI.file('/workspace/index.html') }, part.activeGroup);
		const remoteResource = URI.parse('vscode-remote://host/workspace/index.html');
		const remoteCandidates = service.getEditors(remoteResource).map(editor => editor.id);
		const remoteResult = await service.resolveEditor({ resource: remoteResource }, part.activeGroup);
		assert.ok(fileResult !== ResolvedStatus.ABORT && fileResult !== ResolvedStatus.NONE);
		assert.ok(remoteResult !== ResolvedStatus.ABORT && remoteResult !== ResolvedStatus.NONE);

		assert.deepStrictEqual({
			file: fileResult.editor.typeId,
			remote: remoteResult.editor.typeId,
			remoteCandidates
		}, {
			file: 'test.fileOnlyInput',
			remote: 'test.defaultInput',
			remoteCandidates: ['test.default']
		});
		fileResult.editor.dispose();
		remoteResult.editor.dispose();
	});

	test('getEditors excludes inactive universal optional editors when requested', async () => {
		const [, service] = await createEditorResolverService();
		const resource = URI.file('/workspace/index.html');
		const factory: EditorInputFactoryObject = {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) })
		};
		disposables.add(service.registerEditor('*', {
			id: 'test.universalOptional',
			label: 'Universal Optional',
			priority: RegisteredEditorPriority.option
		}, {}, factory));
		disposables.add(service.registerEditor('*.html', {
			id: 'test.specificOptional',
			label: 'Specific Optional',
			priority: RegisteredEditorPriority.option
		}, {}, factory));

		const relevantIds = (currentEditorId?: string) => service.getEditors(resource, {
			excludeUnconfiguredUniversalOptionalEditors: true,
			currentEditorId
		}).map(editor => editor.id).filter(id => id.startsWith('test.'));

		assert.deepStrictEqual({
			all: service.getEditors(resource).map(editor => editor.id).filter(id => id.startsWith('test.')),
			filtered: relevantIds(),
			currentUniversal: relevantIds('test.universalOptional'),
			diff: service.getEditors(resource, {
				excludeUnconfiguredUniversalOptionalEditors: true,
				isDiffEditor: true
			}).map(editor => editor.id).filter(id => id.startsWith('test.'))
		}, {
			all: ['test.specificOptional', 'test.universalOptional'],
			filtered: ['test.specificOptional'],
			currentUniversal: ['test.specificOptional', 'test.universalOptional'],
			diff: []
		});
	});

	test('getEditorMatches derives the default rule from the complete match set', async () => {
		const [, service] = await createEditorResolverService();
		const factory: EditorInputFactoryObject = {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) }),
			createDiffEditorInput: ({ modified }) => {
				if (!modified.resource) {
					throw new Error('Expected modified resource.');
				}
				return { editor: new TestFileEditorInput(modified.resource, TEST_EDITOR_INPUT_ID) };
			}
		};
		disposables.add(service.registerEditor('*', {
			id: DEFAULT_EDITOR_ASSOCIATION.id,
			label: DEFAULT_EDITOR_ASSOCIATION.displayName,
			priority: RegisteredEditorPriority.builtin
		}, {}, factory));
		disposables.add(service.registerEditor('file:/**/*.html', {
			id: 'test.browser',
			label: 'Browser',
			priority: RegisteredEditorPriority.option
		}, {}, factory));
		disposables.add(service.registerEditor('*.component.html', {
			id: 'test.componentEditor',
			label: 'Component Editor',
			priority: {
				editor: RegisteredEditorPriority.default,
				diff: RegisteredEditorPriority.explicit
			}
		}, {}, factory));

		const componentResource = URI.file('/workspace/example.component.html');
		const htmlResource = URI.file('/workspace/example.html');
		const summarize = (matches: EditorMatches) => ({
			editorIds: matches.matches.map(match => match.editor.id),
			defaultRuleIndex: matches.defaultRuleIndex,
			defaultRule: {
				editorId: matches.defaultRule.editor.id,
				source: matches.defaultRule.source,
				associationPattern: matches.defaultRule.associationPattern
			},
			defaultIsArrayItem: matches.defaultRule === matches.matches[matches.defaultRuleIndex],
			naturalDefaultEditorId: matches.naturalDefaultRule.editor.id,
			naturalDefaultIsArrayItem: matches.naturalDefaultRule === matches.matches[matches.naturalDefaultRuleIndex],
			immutable: Object.isFrozen(matches)
				&& Object.isFrozen(matches.matches)
				&& matches.matches.every(match => Object.isFrozen(match) && Object.isFrozen(match.editor) && Object.isFrozen(match.editor.priority))
		});
		assert.deepStrictEqual({
			component: summarize(service.getEditorMatches(componentResource)),
			componentDiff: summarize(service.getEditorMatches(componentResource, { isDiffEditor: true })),
			html: summarize(service.getEditorMatches(htmlResource))
		}, {
			component: {
				editorIds: ['test.componentEditor', DEFAULT_EDITOR_ASSOCIATION.id, 'test.browser'],
				defaultRuleIndex: 0,
				defaultRule: {
					editorId: 'test.componentEditor',
					source: EditorMatchRuleSource.EditorRegistration,
					associationPattern: '*.component.html'
				},
				defaultIsArrayItem: true,
				naturalDefaultEditorId: 'test.componentEditor',
				naturalDefaultIsArrayItem: true,
				immutable: true
			},
			componentDiff: {
				editorIds: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.browser', 'test.componentEditor'],
				defaultRuleIndex: 0,
				defaultRule: {
					editorId: DEFAULT_EDITOR_ASSOCIATION.id,
					source: EditorMatchRuleSource.Fallback,
					associationPattern: '*.html'
				},
				defaultIsArrayItem: true,
				naturalDefaultEditorId: DEFAULT_EDITOR_ASSOCIATION.id,
				naturalDefaultIsArrayItem: true,
				immutable: true
			},
			html: {
				editorIds: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.browser'],
				defaultRuleIndex: 0,
				defaultRule: {
					editorId: DEFAULT_EDITOR_ASSOCIATION.id,
					source: EditorMatchRuleSource.Fallback,
					associationPattern: '*.html'
				},
				defaultIsArrayItem: true,
				naturalDefaultEditorId: DEFAULT_EDITOR_ASSOCIATION.id,
				naturalDefaultIsArrayItem: true,
				immutable: true
			}
		});
		assert.throws(() => new EditorMatches([], 0, 0, false), RangeError);
	});

	test('getEditorMatches reports the user association that selected the default', async () => {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.html': DEFAULT_EDITOR_ASSOCIATION.id
				}
			})
		}, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);

		const matches = service.getEditorMatches(URI.file('/workspace/example.component.html'));
		assert.deepStrictEqual({
			defaultIsArrayItem: matches.defaultRule === matches.matches[matches.defaultRuleIndex],
			editorId: matches.defaultRule.editor.id,
			naturalDefaultEditorId: matches.naturalDefaultRule.editor.id,
			source: matches.defaultRule.source,
			associationPattern: matches.defaultRule.associationPattern
		}, {
			defaultIsArrayItem: true,
			editorId: DEFAULT_EDITOR_ASSOCIATION.id,
			naturalDefaultEditorId: 'test.componentEditor',
			source: EditorMatchRuleSource.UserAssociation,
			associationPattern: '*.html'
		});
	});

	test('getEditorMatches matches untitled resources by the extension of their language', async () => {
		const configurationService = createMutableConfigurationService({});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service, accessor] = await createEditorResolverService(instantiationService);
		disposables.add(accessor.languageService.registerLanguage({ id: 'testMarkdown', extensions: ['.tmd'] }));
		disposables.add(accessor.languageService.registerLanguage({ id: 'testSearch', extensions: ['.tsearch'] }));
		disposables.add(service.registerEditor('*.tmd', { id: 'test.markdownEditor', label: 'Test Markdown Editor', priority: RegisteredEditorPriority.option }, {}, {}));
		disposables.add(service.registerEditor('README', { id: 'test.readmeEditor', label: 'Test Readme Editor', priority: RegisteredEditorPriority.option }, {}, {}));
		// Like the Search Editor: the filename pattern matches, but the editor checks the real resource
		disposables.add(service.registerEditor('*.tsearch', { id: 'test.searchEditor', label: 'Test Search Editor', priority: RegisteredEditorPriority.default }, { canSupportResource: resource => extname(resource) === '.tsearch' }, {}));

		const createUntitled = async (options: { languageId: string; associatedResource?: URI }) => {
			const model = disposables.add(accessor.untitledTextEditorService.create(options));
			await model.resolve();
			return model.resource;
		};
		const markdown = await createUntitled({ languageId: 'testMarkdown' });
		const search = await createUntitled({ languageId: 'testSearch' });
		const associatedReadme = await createUntitled({ languageId: 'testMarkdown', associatedResource: URI.file('/repo/README') });
		const withoutModel = URI.from({ scheme: Schemas.untitled, path: 'Untitled-42' });
		const summarize = (resource: URI) => {
			const matches = service.getEditorMatches(resource);
			return { editorIds: matches.matches.map(match => match.editor.id), associationPattern: matches.defaultRule.associationPattern };
		};

		const result = {
			markdown: summarize(markdown),
			search: summarize(search),
			associatedReadme: summarize(associatedReadme),
			withoutModel: summarize(withoutModel),
			associationsAfterSetDefault: (service.setDefaultEditor(markdown, 'test.markdownEditor'), service.getAllUserAssociations())
		};
		assert.deepStrictEqual(result, {
			markdown: { editorIds: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.markdownEditor'], associationPattern: '*.tmd' },
			search: { editorIds: [DEFAULT_EDITOR_ASSOCIATION.id], associationPattern: '*.tsearch' },
			associatedReadme: { editorIds: [DEFAULT_EDITOR_ASSOCIATION.id, 'test.readmeEditor'], associationPattern: '*' },
			withoutModel: { editorIds: [DEFAULT_EDITOR_ASSOCIATION.id], associationPattern: '*' },
			associationsAfterSetDefault: [{ filenamePattern: '*.tmd', viewType: 'test.markdownEditor' }]
		});
	});

	test('setDefaultEditor removes the association when restoring the natural registered default', async () => {
		const configurationService = createMutableConfigurationService({
			[editorsAssociationsSettingId]: {
				'*.component.html': DEFAULT_EDITOR_ASSOCIATION.id
			}
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);
		const resource = URI.file('/workspace/example.component.html');

		service.setDefaultEditor(resource, 'test.componentEditor');
		service.setDefaultEditor(resource, 'test.componentEditor');

		assert.deepStrictEqual({
			associations: service.getAllUserAssociations(),
			defaultEditorId: service.getEditorMatches(resource).defaultRule.editor.id,
			updateCount: configurationService.updateCount
		}, {
			associations: [],
			defaultEditorId: 'test.componentEditor',
			updateCount: 1
		});
	});

	test('setDefaultEditor writes an explicit association pattern and announces only actual changes', async () => {
		const configurationService = createMutableConfigurationService({
			[editorsAssociationsSettingId]: {
				'*': DEFAULT_EDITOR_ASSOCIATION.id
			}
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);
		const announced: string[] = [];
		disposables.add(service.onWillSetDefaultEditor(e => announced.push(`${e.editorId}:${e.source}`)));
		const resource = URI.file('/workspace/example.component.html');

		service.setDefaultEditor(resource, 'test.componentEditor', false, { source: 'editorTypePicker', associationPattern: '*.component.html' });

		assert.deepStrictEqual({
			associations: service.getAllUserAssociations(),
			defaultEditorId: service.getEditorMatches(resource).defaultRule.editor.id,
			announced
		}, {
			associations: [
				{ filenamePattern: '*', viewType: DEFAULT_EDITOR_ASSOCIATION.id },
				{ filenamePattern: '*.component.html', viewType: 'test.componentEditor' }
			],
			defaultEditorId: 'test.componentEditor',
			announced: ['test.componentEditor:editorTypePicker']
		});
	});

	test('setDefaultEditor does not announce a change when the editor already is the default', async () => {
		const configurationService = createMutableConfigurationService({});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);
		const announced: string[] = [];
		disposables.add(service.onWillSetDefaultEditor(e => announced.push(e.editorId)));

		service.setDefaultEditor(URI.file('/workspace/plain.txt'), DEFAULT_EDITOR_ASSOCIATION.id, false, { source: 'editorTypePicker' });

		assert.deepStrictEqual({ announced, updateCount: configurationService.updateCount }, { announced: [], updateCount: 0 });
	});

	test('setDefaultEditor retains the association when a broader rule masks the natural default', async () => {
		const configurationService = createMutableConfigurationService({
			[editorsAssociationsSettingId]: {
				'*.html': DEFAULT_EDITOR_ASSOCIATION.id,
				'*.component.html': DEFAULT_EDITOR_ASSOCIATION.id
			}
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);
		const resource = URI.file('/workspace/example.component.html');

		service.setDefaultEditor(resource, 'test.componentEditor');

		assert.deepStrictEqual({
			associations: service.getAllUserAssociations(),
			defaultEditorId: service.getEditorMatches(resource).defaultRule.editor.id
		}, {
			associations: [
				{ filenamePattern: '*.html', viewType: DEFAULT_EDITOR_ASSOCIATION.id },
				{ filenamePattern: '*.component.html', viewType: 'test.componentEditor' }
			],
			defaultEditorId: 'test.componentEditor'
		});
	});

	test('setDefaultEditor retains the diff association when the inherited rule masks the natural default', async () => {
		const configurationService = createMutableConfigurationService({
			[editorsAssociationsSettingId]: {
				'*.html': DEFAULT_EDITOR_ASSOCIATION.id
			},
			[diffEditorsAssociationsSettingId]: {
				'*.component.html': DEFAULT_EDITOR_ASSOCIATION.id
			}
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);
		const resource = URI.file('/workspace/example.component.html');

		service.setDefaultEditor(resource, 'test.componentEditor', true);

		assert.deepStrictEqual({
			diffAssociations: Object.entries(configurationService.getValue<Record<string, string>>(diffEditorsAssociationsSettingId) ?? {}),
			defaultEditorId: service.getEditorMatches(resource, { isDiffEditor: true }).defaultRule.editor.id
		}, {
			diffAssociations: [['*.component.html', 'test.componentEditor']],
			defaultEditorId: 'test.componentEditor'
		});
	});

	test('setDefaultEditor retains the association supplied by the default configuration layer', async () => {
		const defaultAssociations = { '*.component.html': DEFAULT_EDITOR_ASSOCIATION.id };
		let userAssociations: Record<string, string> | undefined;
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string) {
				if (key !== editorsAssociationsSettingId) {
					return super.inspect<T>(key);
				}
				const value = { ...defaultAssociations, ...userAssociations };
				return {
					value: value as T,
					defaultValue: defaultAssociations as T,
					userValue: userAssociations as T | undefined,
					userLocalValue: userAssociations as T | undefined
				};
			}

			override async updateValue(key: string, value: unknown): Promise<void> {
				if (key !== editorsAssociationsSettingId || !value || typeof value !== 'object' || Array.isArray(value)) {
					throw new Error('Expected editor associations.');
				}
				const entries = Object.entries(value);
				if (!entries.every((entry): entry is [string, string] => typeof entry[1] === 'string')) {
					throw new Error('Expected editor association values.');
				}
				userAssociations = Object.fromEntries(entries);
			}
		}();
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);
		const resource = URI.file('/workspace/example.component.html');

		service.setDefaultEditor(resource, 'test.componentEditor');

		assert.deepStrictEqual({
			userAssociations,
			defaultEditorId: service.getEditorMatches(resource).defaultRule.editor.id
		}, {
			userAssociations: {
				'*.component.html': 'test.componentEditor'
			},
			defaultEditorId: 'test.componentEditor'
		});
	});

	test('setDefaultEditor pins the selected editor when natural defaults conflict', async () => {
		const configurationService = createMutableConfigurationService({});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service, 'test.additionalComponentEditor');
		const resource = URI.file('/workspace/example.component.html');

		service.setDefaultEditor(resource, 'test.componentEditor');
		service.setDefaultEditor(resource, 'test.componentEditor');

		const matches = service.getEditorMatches(resource);
		assert.deepStrictEqual({
			associations: service.getAllUserAssociations(),
			defaultEditorId: matches.defaultRule.editor.id,
			conflictingDefault: matches.conflictingDefault,
			updateCount: configurationService.updateCount
		}, {
			associations: [{ filenamePattern: '*.component.html', viewType: 'test.componentEditor' }],
			defaultEditorId: 'test.componentEditor',
			conflictingDefault: false,
			updateCount: 2
		});
	});

	test('setDefaultEditor ignores a more specific association for an unregistered editor', async () => {
		const configurationService = createMutableConfigurationService({
			[editorsAssociationsSettingId]: {
				'*.component.html': 'test.unregisteredEditor'
			}
		});
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		const factory: EditorInputFactoryObject = {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) })
		};
		disposables.add(service.registerEditor('*', {
			id: DEFAULT_EDITOR_ASSOCIATION.id,
			label: DEFAULT_EDITOR_ASSOCIATION.displayName,
			priority: RegisteredEditorPriority.builtin
		}, {}, factory));
		disposables.add(service.registerEditor('*.html', {
			id: 'test.htmlEditor',
			label: 'HTML Editor',
			priority: RegisteredEditorPriority.default
		}, {}, factory));
		const resource = URI.file('/workspace/example.component.html');

		const displayedAssociationPattern = service.getEditorMatches(resource).defaultRule.associationPattern;
		service.setDefaultEditor(resource, DEFAULT_EDITOR_ASSOCIATION.id);

		assert.deepStrictEqual({
			displayedAssociationPattern,
			associations: service.getAllUserAssociations(),
			defaultEditorId: service.getEditorMatches(resource).defaultRule.editor.id
		}, {
			displayedAssociationPattern: '*.html',
			associations: [
				{ filenamePattern: '*.component.html', viewType: 'test.unregisteredEditor' },
				{ filenamePattern: '*.html', viewType: DEFAULT_EDITOR_ASSOCIATION.id }
			],
			defaultEditorId: DEFAULT_EDITOR_ASSOCIATION.id
		});
	});

	test('getEditors uses the effective diff priority', async () => {
		const [, service] = await createEditorResolverService();
		const resource = URI.file('/workspace/index.html');
		disposables.add(service.registerEditor('*.html', {
			id: 'test.exclusiveDiff',
			label: 'Exclusive Diff',
			priority: {
				editor: RegisteredEditorPriority.option,
				diff: RegisteredEditorPriority.exclusive
			}
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) }),
			createDiffEditorInput: () => { throw new Error('Unexpected diff editor creation.'); }
		}));

		assert.deepStrictEqual({
			editor: service.getEditors(resource).map(editor => editor.id).filter(id => id.startsWith('test.')),
			diff: service.getEditors(resource, { isDiffEditor: true }).map(editor => editor.id).filter(id => id.startsWith('test.'))
		}, {
			editor: ['test.exclusiveDiff'],
			diff: []
		});
	});

	test('getEditors preserves configured universal optional editors', async () => {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.html': 'test.universalOptional'
				}
			})
		}, disposables);
		const [, service] = await createEditorResolverService(instantiationService);
		const resource = URI.file('/workspace/index.html');
		disposables.add(service.registerEditor('*', {
			id: 'test.universalOptional',
			label: 'Universal Optional',
			priority: RegisteredEditorPriority.option
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, TEST_EDITOR_INPUT_ID) })
		}));

		assert.deepStrictEqual(
			service.getEditors(resource, { excludeUnconfiguredUniversalOptionalEditors: true }).map(editor => editor.id).filter(id => id.startsWith('test.')),
			['test.universalOptional']
		);
	});

	test('Multiple registrations to same glob and id #155859', async () => {
		const [part, service, accessor] = await createEditorResolverService();
		const testEditorInfo = {
			id: 'TEST_EDITOR',
			label: 'Test Editor Label',
			detail: 'Test Editor Details',
			priority: RegisteredEditorPriority.default
		};
		const registeredSingleEditor = service.registerEditor('*.test',
			testEditorInfo,
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) })
			}
		);

		const registeredDiffEditor = service.registerEditor('*.test',
			testEditorInfo,
			{},
			{
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		// Resolve a diff
		let resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test') },
			modified: { resource: URI.file('my://resource-basics.test') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		// Remove diff registration
		registeredDiffEditor.dispose();

		// Resolve a diff again, expected failure
		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test') },
			modified: { resource: URI.file('my://resource-basics.test') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.strictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.NONE) {
			assert.fail();
		}

		registeredSingleEditor.dispose();
	});

	test('User-configured editor association resolves on first startup with empty cache #244597', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorInput';

		// Set up a configuration with a user-configured editor association
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.md': 'CUSTOM_MD_EDITOR'
				}
			})
		}, disposables);

		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		const editorResolverService = instantiationService.createInstance(EditorResolverService);
		disposables.add(editorResolverService);

		// Register both the default text editor and the custom markdown editor with 'option' priority
		// (matching how markdown preview is registered in package.json)
		const defaultEditor = editorResolverService.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) })
			}
		);

		const customEditor = editorResolverService.registerEditor('*.md',
			{
				id: 'CUSTOM_MD_EDITOR',
				label: 'Markdown Preview',
				detail: 'Markdown Preview Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), CUSTOM_EDITOR_INPUT_ID) })
			}
		);

		// Resolve a .md file - should use the custom editor due to user association
		const resultingResolution = await editorResolverService.resolveEditor(
			{ resource: URI.file('test.md') },
			part.activeGroup
		);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, CUSTOM_EDITOR_INPUT_ID,
				'Should resolve to custom editor when user has configured editor association');
			resultingResolution.editor.dispose();
		} else {
			assert.fail('Expected editor to resolve successfully');
		}

		defaultEditor.dispose();
		customEditor.dispose();
	});

	test('Editor registered while waiting for extensions on startup is resolved #325506', async () => {
		const extensionsRegistered = new Barrier();
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.md': 'CUSTOM_MD_EDITOR'
				}
			})
		}, disposables);
		instantiationService.stub(IExtensionService, new class extends TestExtensionService {
			override whenInstalledExtensionsRegistered() {
				return extensionsRegistered.wait();
			}
		});
		const [part, service] = await createEditorResolverService(instantiationService);
		registerDefaultEditorTestEditors(service);

		const resolution = service.resolveEditor({ resource: URI.file('test.md') }, part.activeGroup);

		// Simulates an extension contributed editor that is registered when extension points are handled
		disposables.add(service.registerEditor('*.md', {
			id: 'CUSTOM_MD_EDITOR',
			label: 'Custom Markdown Editor',
			priority: RegisteredEditorPriority.option
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, 'testCustomMarkdownEditorInput') })
		}));
		extensionsRegistered.open();

		const result = await resolution;
		if (typeof result === 'number') {
			assert.fail(`Expected editor to resolve, got ${result}`);
		}
		disposables.add(result.editor);
		assert.deepStrictEqual({ typeId: result.editor.typeId, override: result.options?.override }, { typeId: 'testCustomMarkdownEditorInput', override: 'CUSTOM_MD_EDITOR' });
	});

	test('Diff editor Resolve - priority.diff overrides priority.editor for diffs', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorForDiffPriority';
		const [part, service, accessor] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test-diff-priority',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: {
					editor: RegisteredEditorPriority.default,
					diff: RegisteredEditorPriority.option,
					merge: RegisteredEditorPriority.default,
				},
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), CUSTOM_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		// Regular editor should use custom editor (priority.editor: default)
		const editorResolution = await service.resolveEditor({ resource: URI.file('my://resource.test-diff-priority') }, part.activeGroup);
		assert.ok(editorResolution);
		assert.notStrictEqual(typeof editorResolution, 'number');
		if (editorResolution !== ResolvedStatus.ABORT && editorResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorResolution.editor.typeId, CUSTOM_EDITOR_INPUT_ID);
			editorResolution.editor.dispose();
		} else {
			assert.fail('Expected editor to resolve successfully');
		}

		// Diff editor should NOT use custom editor (priority.diff: option)
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource.test-diff-priority') },
			modified: { resource: URI.file('my://resource.test-diff-priority') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		// With priority.diff: option, the custom editor should not be selected as default
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.notStrictEqual(diffResolution.editor.typeId, CUSTOM_EDITOR_INPUT_ID,
				'Custom editor with priority.diff:option should not be used for diffs');
			diffResolution.editor.dispose();
		}

		registeredEditor.dispose();
	});

	test('Diff editor Resolve - string priority expands to diff priority', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorNoDiffPriority';
		const [part, service, accessor] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test-no-diff-priority',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default,
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), CUSTOM_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		// Diff editor should use custom editor since string priority expands to priority.diff: default
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource.test-no-diff-priority') },
			modified: { resource: URI.file('my://resource.test-no-diff-priority') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			diffResolution.editor.dispose();
		} else {
			assert.fail('Expected diff editor to resolve successfully');
		}

		registeredEditor.dispose();
	});

	test('getEditors with untitledResource filters out editors that cannot open the untitled resource', async () => {
		const [, service] = await createEditorResolverService();
		const untitledFactory = (id: string): EditorInputFactoryObject => ({
			createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, id, disposables) }),
			createUntitledEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource ?? URI.from({ scheme: Schemas.untitled }), id, disposables) }),
		});
		const fileOnlyFactory = (id: string): EditorInputFactoryObject => ({
			createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, id, disposables) }),
		});
		const diffOnlyFactory = (id: string): EditorInputFactoryObject => ({
			createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, id, disposables) }),
			createDiffEditorInput: ({ modified }) => ({ editor: constructDisposableFileEditorInput(modified.resource!, id, disposables) }),
		});

		disposables.add(service.registerEditor('*', { id: 'test.text', label: 'Text', priority: RegisteredEditorPriority.builtin }, {}, untitledFactory('test.text')));
		disposables.add(service.registerEditor('*.md', { id: 'test.markdown', label: 'Markdown', priority: RegisteredEditorPriority.default }, {}, untitledFactory('test.markdown')));
		disposables.add(service.registerEditor('*.ipynb', { id: 'test.notebook', label: 'Notebook', priority: RegisteredEditorPriority.default }, { canSupportResource: resource => resource.scheme === Schemas.untitled || resource.scheme === Schemas.file }, untitledFactory('test.notebook')));
		disposables.add(service.registerEditor('untitled:/**', { id: 'test.untitledOnly', label: 'Untitled Only', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.untitledOnly')));
		disposables.add(service.registerEditor({ base: '/workspace', pattern: '*.txt' }, { id: 'test.relative', label: 'Relative', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.relative')));

		// Should be excluded for non-diff: no createUntitledEditorInput
		disposables.add(service.registerEditor('*.png', { id: 'test.imagePreview', label: 'Image Preview', priority: RegisteredEditorPriority.builtin }, {}, fileOnlyFactory('test.imagePreview')));
		// Diff-capable without createUntitledEditorInput: excluded for non-diff, included for diff
		disposables.add(service.registerEditor('*.diff', { id: 'test.diffOnly', label: 'Diff Only', priority: RegisteredEditorPriority.option }, {}, diffOnlyFactory('test.diffOnly')));
		// Should be excluded: empty or whitespace-only glob
		disposables.add(service.registerEditor('', { id: 'test.emptyGlob', label: 'Empty Glob', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.emptyGlob')));
		disposables.add(service.registerEditor(' ', { id: 'test.whitespaceGlob', label: 'Whitespace Glob', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.whitespaceGlob')));
		disposables.add(service.registerEditor({ base: '/workspace', pattern: '  ' }, { id: 'test.emptyRelative', label: 'Empty Relative', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.emptyRelative')));
		// Should be excluded: non-untitled scheme-specific glob
		disposables.add(service.registerEditor('custom-scheme:/**', { id: 'test.customScheme', label: 'Custom Scheme', priority: RegisteredEditorPriority.default }, {}, untitledFactory('test.customScheme')));
		disposables.add(service.registerEditor('vscode-chat:**/**', { id: 'test.chatScheme', label: 'Chat Scheme', priority: RegisteredEditorPriority.default }, {}, untitledFactory('test.chatScheme')));
		// Should be excluded: canSupportResource rejects untitled
		disposables.add(service.registerEditor('*.foo', { id: 'test.fileOnlySupport', label: 'File Only Support', priority: RegisteredEditorPriority.option }, { canSupportResource: resource => resource.scheme === Schemas.file }, untitledFactory('test.fileOnlySupport')));
		// Filename-sensitive canSupportResource: depends on the actual untitled URI
		disposables.add(service.registerEditor('*.foo', { id: 'test.fooExtensionSupport', label: 'Foo Support', priority: RegisteredEditorPriority.option }, { canSupportResource: resource => extname(resource) === '.foo' }, untitledFactory('test.fooExtensionSupport')));

		// Multi-registration: scheme-only + filename pattern should still be included via the filename pattern
		disposables.add(service.registerEditor('vscode-notebook-cell:/**/*.nb', { id: 'test.multiReg', label: 'Multi Reg', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.multiReg')));
		disposables.add(service.registerEditor('*.nb', { id: 'test.multiReg', label: 'Multi Reg', priority: RegisteredEditorPriority.option }, {}, untitledFactory('test.multiReg')));

		const genericUntitled = URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' });
		const untitledEditorIds = service.getEditors({ excludeExclusiveEditors: true, untitledResource: genericUntitled }).map(editor => editor.id);
		assert.deepStrictEqual(untitledEditorIds, [
			'test.text',
			'test.markdown',
			'test.notebook',
			'test.untitledOnly',
			'test.relative',
			'test.multiReg',
		]);

		// Filename-sensitive canSupportResource is evaluated against the actual untitled URI
		const fooUntitled = URI.from({ scheme: Schemas.untitled, path: '/workspace/example.foo' });
		const fooUntitledEditorIds = service.getEditors({ excludeExclusiveEditors: true, untitledResource: fooUntitled }).map(editor => editor.id);
		assert.ok(fooUntitledEditorIds.includes('test.fooExtensionSupport'));

		// Diff mode allows diff-capable editors even without createUntitledEditorInput
		const diffUntitledEditorIds = service.getEditors({ excludeExclusiveEditors: true, isDiffEditor: true, untitledResource: genericUntitled }).map(editor => editor.id);
		assert.deepStrictEqual(diffUntitledEditorIds, ['test.diffOnly']);

		// Without untitledResource, all non-exclusive editors are still returned
		const allEditorIds = service.getEditors({ excludeExclusiveEditors: true }).map(editor => editor.id);
		assert.ok(allEditorIds.includes('test.imagePreview'));
		assert.ok(allEditorIds.includes('test.emptyGlob'));
		assert.ok(allEditorIds.includes('test.customScheme'));
	});
});
