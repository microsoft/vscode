/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EditorResourceAccessor, SideBySideEditor, EditorInputWithPreferredResource, EditorInputCapabilities, isEditorIdentifier, IResourceDiffEditorInput, IUntitledTextResourceEditorInput, isResourceEditorInput, isUntitledResourceEditorInput, isResourceDiffEditorInput, isEditorInputWithOptionsAndGroup, EditorInputWithOptions, isEditorInputWithOptions, isEditorInput, EditorInputWithOptionsAndGroup, isResourceSideBySideEditorInput, IResourceSideBySideEditorInput, isTextEditorViewState, isResourceMergeEditorInput, IResourceMergeEditorInput, IEditorPane } from '../../../../common/editor.js';
import { DiffEditorInput } from '../../../../common/editor/diffEditorInput.js';
import { toDirectoryDiffSource } from '../../../../common/editor/directoryDiff.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { workbenchInstantiationService, TestServiceAccessor, TestEditorInput, registerTestEditor, registerTestFileEditor, registerTestResourceEditor, TestFileEditorInput, createEditorPart, createEditorParts, registerTestSideBySideEditor } from '../../workbenchTestServices.js';
import { Schemas } from '../../../../../base/common/network.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { ConfirmResult } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestWorkingCopy } from '../../../common/workbenchTestServices.js';
import { UntitledTextEditorInput } from '../../../../services/untitled/common/untitledTextEditorInput.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../base/common/errors.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { ensureNoDisposablesAreLeakedInTestSuite, toResource } from '../../../../../base/test/common/utils.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { whenEditorClosed } from '../../../../browser/editor.js';
import { GroupDirection, IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { EditorService } from '../../../../services/editor/browser/editorService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { SideBySideEditorInput } from '../../../../common/editor/sideBySideEditorInput.js';
import { EditorResolution, IResourceEditorInput, ITextEditorOptions, TextEditorSelectionRevealType } from '../../../../../platform/editor/common/editor.js';
import { ICodeEditorViewState, IDiffEditorViewState } from '../../../../../editor/common/editorCommon.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { DEFAULT_EDITOR_PART_OPTIONS, fillActiveEditorSelection, IEditorGroupViewOptions } from '../../../../browser/parts/editor/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TextEditorPaneSelection } from '../../../../browser/parts/editor/textEditor.js';
import { EditorGroupView } from '../../../../browser/parts/editor/editorGroupView.js';
import { mainWindow } from '../../../../../base/browser/window.js';

suite('Workbench editor utils', () => {

	class TestEditorInputWithPreferredResource extends TestEditorInput implements EditorInputWithPreferredResource {

		constructor(resource: URI, public preferredResource: URI, typeId: string) {
			super(resource, typeId);
		}
	}

	const disposables = new DisposableStore();

	const TEST_EDITOR_ID = 'MyTestEditorForEditors';

	let instantiationService: IInstantiationService;
	let accessor: TestServiceAccessor;

	setup(() => {
		instantiationService = workbenchInstantiationService(undefined, disposables);
		accessor = instantiationService.createInstance(TestServiceAccessor);

		disposables.add(accessor.untitledTextEditorService);
		disposables.add(registerTestFileEditor());
		disposables.add(registerTestSideBySideEditor());
		disposables.add(registerTestResourceEditor());
		disposables.add(registerTestEditor(TEST_EDITOR_ID, [new SyncDescriptor(TestFileEditorInput)]));
	});

	teardown(() => {
		disposables.clear();
	});

	test('fillActiveEditorSelection transfers the current selection only for the source editor', () => {
		const source = disposables.add(new TestEditorInput(URI.file('/source'), 'test'));
		const other = disposables.add(new TestEditorInput(URI.file('/other'), 'test'));
		const selection = new Selection(30, 4, 32, 9);
		const pane = new class extends mock<IEditorPane>() {
			override readonly input = source;
			override getSelection() { return new TextEditorPaneSelection(selection); }
		};
		const group = new class extends mock<IEditorGroup>() {
			override readonly activeEditor = source;
			override readonly activeEditorPane = pane;
		};
		const options: ITextEditorOptions = { override: 'new-type', pinned: true, selection: { startLineNumber: 1, startColumn: 1 } };
		assert.deepStrictEqual({
			source: fillActiveEditorSelection(group, source, options),
			other: fillActiveEditorSelection(group, other, options),
			original: options
		}, {
			source: { override: 'new-type', pinned: true, selection, selectionRevealType: TextEditorSelectionRevealType.CenterIfOutsideViewport },
			other: { override: 'new-type', pinned: true, selection: { startLineNumber: 1, startColumn: 1 } },
			original: { override: 'new-type', pinned: true, selection: { startLineNumber: 1, startColumn: 1 } }
		});
	});

	test('fillActiveEditorSelection preserves options when selection is unsupported', () => {
		const source = disposables.add(new TestEditorInput(URI.file('/source'), 'test'));
		const group = new class extends mock<IEditorGroup>() {
			override readonly activeEditor = source;
			override readonly activeEditorPane = new class extends mock<IEditorPane>() {
				override readonly input = source;
			};
		};
		const options = { override: 'new-type', pinned: true };
		assert.strictEqual(fillActiveEditorSelection(group, source, options), options);
	});

	test('untyped check functions', () => {
		assert.ok(!isResourceEditorInput(undefined));
		assert.ok(!isResourceEditorInput({}));
		assert.ok(!isResourceEditorInput({ original: { resource: URI.file('/') }, modified: { resource: URI.file('/') } }));
		assert.ok(isResourceEditorInput({ resource: URI.file('/') }));

		assert.ok(!isUntitledResourceEditorInput(undefined));
		assert.ok(isUntitledResourceEditorInput({}));
		assert.ok(isUntitledResourceEditorInput({ resource: URI.file('/').with({ scheme: Schemas.untitled }) }));
		assert.ok(isUntitledResourceEditorInput({ resource: URI.file('/'), forceUntitled: true }));

		assert.ok(!isResourceDiffEditorInput(undefined));
		assert.ok(!isResourceDiffEditorInput({}));
		assert.ok(!isResourceDiffEditorInput({ resource: URI.file('/') }));
		assert.ok(isResourceDiffEditorInput({ original: { resource: URI.file('/') }, modified: { resource: URI.file('/') } }));
		assert.ok(isResourceDiffEditorInput({ original: { resource: URI.file('/') }, modified: { resource: URI.file('/') }, primary: { resource: URI.file('/') }, secondary: { resource: URI.file('/') } }));
		assert.ok(!isResourceDiffEditorInput({ primary: { resource: URI.file('/') }, secondary: { resource: URI.file('/') } }));

		assert.ok(!isResourceSideBySideEditorInput(undefined));
		assert.ok(!isResourceSideBySideEditorInput({}));
		assert.ok(!isResourceSideBySideEditorInput({ resource: URI.file('/') }));
		assert.ok(isResourceSideBySideEditorInput({ primary: { resource: URI.file('/') }, secondary: { resource: URI.file('/') } }));
		assert.ok(!isResourceSideBySideEditorInput({ original: { resource: URI.file('/') }, modified: { resource: URI.file('/') } }));
		assert.ok(!isResourceSideBySideEditorInput({ primary: { resource: URI.file('/') }, secondary: { resource: URI.file('/') }, original: { resource: URI.file('/') }, modified: { resource: URI.file('/') } }));

		assert.ok(!isResourceMergeEditorInput(undefined));
		assert.ok(!isResourceMergeEditorInput({}));
		assert.ok(!isResourceMergeEditorInput({ resource: URI.file('/') }));
		assert.ok(isResourceMergeEditorInput({ input1: { resource: URI.file('/') }, input2: { resource: URI.file('/') }, base: { resource: URI.file('/') }, result: { resource: URI.file('/') } }));
	});

	test('EditorInputCapabilities', () => {
		const testInput1 = disposables.add(new TestFileEditorInput(URI.file('resource1'), 'testTypeId'));
		const testInput2 = disposables.add(new TestFileEditorInput(URI.file('resource2'), 'testTypeId'));

		testInput1.capabilities = EditorInputCapabilities.None;
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.None), true);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.Readonly), false);
		assert.strictEqual(testInput1.isReadonly(), false);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.Untitled), false);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.RequiresTrust), false);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.Singleton), false);

		testInput1.capabilities |= EditorInputCapabilities.Readonly;
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.Readonly), true);
		assert.strictEqual(!!testInput1.isReadonly(), true);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.None), false);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.Untitled), false);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.RequiresTrust), false);
		assert.strictEqual(testInput1.hasCapability(EditorInputCapabilities.Singleton), false);

		testInput1.capabilities = EditorInputCapabilities.None;
		testInput2.capabilities = EditorInputCapabilities.None;

		const sideBySideInput = instantiationService.createInstance(SideBySideEditorInput, 'name', undefined, testInput1, testInput2);
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.MultipleEditors), true);
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Readonly), false);
		assert.strictEqual(sideBySideInput.isReadonly(), false);
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Untitled), false);
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.RequiresTrust), false);
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Singleton), false);

		testInput1.capabilities |= EditorInputCapabilities.Readonly;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Readonly), false);
		assert.strictEqual(sideBySideInput.isReadonly(), false);

		testInput2.capabilities |= EditorInputCapabilities.Readonly;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Readonly), true);
		assert.strictEqual(!!sideBySideInput.isReadonly(), true);

		testInput1.capabilities |= EditorInputCapabilities.Untitled;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Untitled), false);

		testInput2.capabilities |= EditorInputCapabilities.Untitled;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Untitled), true);

		testInput1.capabilities |= EditorInputCapabilities.RequiresTrust;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.RequiresTrust), true);

		testInput2.capabilities |= EditorInputCapabilities.RequiresTrust;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.RequiresTrust), true);

		testInput1.capabilities |= EditorInputCapabilities.Singleton;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Singleton), true);

		testInput2.capabilities |= EditorInputCapabilities.Singleton;
		assert.strictEqual(sideBySideInput.hasCapability(EditorInputCapabilities.Singleton), true);
	});

	test('EditorResourceAccessor - typed inputs', () => {
		const service = accessor.untitledTextEditorService;

		assert.ok(!EditorResourceAccessor.getCanonicalUri(null));
		assert.ok(!EditorResourceAccessor.getOriginalUri(null));

		const untitled = disposables.add(instantiationService.createInstance(UntitledTextEditorInput, service.create()));

		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled)?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.ANY })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { filterByScheme: Schemas.untitled })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource.toString());
		assert.ok(!EditorResourceAccessor.getCanonicalUri(untitled, { filterByScheme: Schemas.file }));

		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled)?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.ANY })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { filterByScheme: Schemas.untitled })?.toString(), untitled.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource.toString());
		assert.ok(!EditorResourceAccessor.getOriginalUri(untitled, { filterByScheme: Schemas.file }));

		const file = disposables.add(new TestEditorInput(URI.file('/some/path.txt'), 'editorResourceFileTest'));

		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file)?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.ANY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { filterByScheme: Schemas.file })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());
		assert.ok(!EditorResourceAccessor.getCanonicalUri(file, { filterByScheme: Schemas.untitled }));

		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file)?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.ANY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { filterByScheme: Schemas.file })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());
		assert.ok(!EditorResourceAccessor.getOriginalUri(file, { filterByScheme: Schemas.untitled }));

		const diffInput = instantiationService.createInstance(DiffEditorInput, 'name', 'description', untitled, file, undefined);
		const sideBySideInput = instantiationService.createInstance(SideBySideEditorInput, 'name', 'description', untitled, file);
		for (const input of [diffInput, sideBySideInput]) {
			assert.ok(!EditorResourceAccessor.getCanonicalUri(input));
			assert.ok(!EditorResourceAccessor.getCanonicalUri(input, { filterByScheme: Schemas.file }));

			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: Schemas.file })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());

			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: Schemas.untitled })?.toString(), untitled.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource.toString());

			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.file }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());

			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.untitled }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource.toString());

			assert.ok(!EditorResourceAccessor.getOriginalUri(input));
			assert.ok(!EditorResourceAccessor.getOriginalUri(input, { filterByScheme: Schemas.file }));

			assert.strictEqual(EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: Schemas.file })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());

			assert.strictEqual(EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: Schemas.untitled })?.toString(), untitled.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource.toString());

			assert.strictEqual((EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.file }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());

			assert.strictEqual((EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.untitled }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource.toString());
		}

		const resource = URI.file('/some/path.txt');
		const preferredResource = URI.file('/some/PATH.txt');
		const fileWithPreferredResource = disposables.add(new TestEditorInputWithPreferredResource(URI.file('/some/path.txt'), URI.file('/some/PATH.txt'), 'editorResourceFileTest'));

		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(fileWithPreferredResource)?.toString(), resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(fileWithPreferredResource)?.toString(), preferredResource.toString());
	});

	test('EditorResourceAccessor - untyped inputs', () => {

		assert.ok(!EditorResourceAccessor.getCanonicalUri(null));
		assert.ok(!EditorResourceAccessor.getOriginalUri(null));

		const untitledURI = URI.from({
			scheme: Schemas.untitled,
			authority: 'foo',
			path: '/bar'
		});
		const untitled: IUntitledTextResourceEditorInput = {
			resource: untitledURI
		};

		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled)?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.ANY })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { filterByScheme: Schemas.untitled })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untitled, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource?.toString());
		assert.ok(!EditorResourceAccessor.getCanonicalUri(untitled, { filterByScheme: Schemas.file }));

		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled)?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.ANY })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { filterByScheme: Schemas.untitled })?.toString(), untitled.resource?.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(untitled, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource?.toString());
		assert.ok(!EditorResourceAccessor.getOriginalUri(untitled, { filterByScheme: Schemas.file }));

		const file: IResourceEditorInput = {
			resource: URI.file('/some/path.txt')
		};

		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file)?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.ANY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { filterByScheme: Schemas.file })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(file, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());
		assert.ok(!EditorResourceAccessor.getCanonicalUri(file, { filterByScheme: Schemas.untitled }));

		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file)?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.ANY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { supportSideBySide: SideBySideEditor.BOTH })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { filterByScheme: Schemas.file })?.toString(), file.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(file, { filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());
		assert.ok(!EditorResourceAccessor.getOriginalUri(file, { filterByScheme: Schemas.untitled }));

		const diffInput: IResourceDiffEditorInput = { original: untitled, modified: file };
		const sideBySideInput: IResourceSideBySideEditorInput = { primary: file, secondary: untitled };
		for (const untypedInput of [diffInput, sideBySideInput]) {
			assert.ok(!EditorResourceAccessor.getCanonicalUri(untypedInput));
			assert.ok(!EditorResourceAccessor.getCanonicalUri(untypedInput, { filterByScheme: Schemas.file }));

			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: Schemas.file })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());

			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource?.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: Schemas.untitled })?.toString(), untitled.resource?.toString());
			assert.strictEqual(EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource?.toString());

			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.file }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());

			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource?.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.untitled }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource?.toString());
			assert.strictEqual((EditorResourceAccessor.getCanonicalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource?.toString());

			assert.ok(!EditorResourceAccessor.getOriginalUri(untypedInput));
			assert.ok(!EditorResourceAccessor.getOriginalUri(untypedInput, { filterByScheme: Schemas.file }));

			assert.strictEqual(EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: Schemas.file })?.toString(), file.resource.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.PRIMARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), file.resource.toString());

			assert.strictEqual(EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.SECONDARY })?.toString(), untitled.resource?.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: Schemas.untitled })?.toString(), untitled.resource?.toString());
			assert.strictEqual(EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.SECONDARY, filterByScheme: [Schemas.file, Schemas.untitled] })?.toString(), untitled.resource?.toString());

			assert.strictEqual((EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.file }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).primary.toString(), file.resource.toString());

			assert.strictEqual((EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource?.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: Schemas.untitled }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource?.toString());
			assert.strictEqual((EditorResourceAccessor.getOriginalUri(untypedInput, { supportSideBySide: SideBySideEditor.BOTH, filterByScheme: [Schemas.file, Schemas.untitled] }) as { primary: URI; secondary: URI }).secondary.toString(), untitled.resource?.toString());
		}

		const fileMerge: IResourceMergeEditorInput = {
			input1: { resource: URI.file('/some/remote.txt') },
			input2: { resource: URI.file('/some/local.txt') },
			base: { resource: URI.file('/some/base.txt') },
			result: { resource: URI.file('/some/merged.txt') }
		};

		assert.strictEqual(EditorResourceAccessor.getCanonicalUri(fileMerge)?.toString(), fileMerge.result.resource.toString());
		assert.strictEqual(EditorResourceAccessor.getOriginalUri(fileMerge)?.toString(), fileMerge.result.resource.toString());
	});

	test('isEditorIdentifier', () => {
		assert.strictEqual(isEditorIdentifier(undefined), false);
		assert.strictEqual(isEditorIdentifier('undefined'), false);

		const testInput1 = disposables.add(new TestFileEditorInput(URI.file('resource1'), 'testTypeId'));
		assert.strictEqual(isEditorIdentifier(testInput1), false);
		assert.strictEqual(isEditorIdentifier({ editor: testInput1, groupId: 3 }), true);
	});

	test('isEditorInputWithOptionsAndGroup', () => {
		const editorInput = disposables.add(new TestFileEditorInput(URI.file('resource1'), 'testTypeId'));
		assert.strictEqual(isEditorInput(editorInput), true);
		assert.strictEqual(isEditorInputWithOptions(editorInput), false);
		assert.strictEqual(isEditorInputWithOptionsAndGroup(editorInput), false);

		const editorInputWithOptions: EditorInputWithOptions = { editor: editorInput, options: { override: EditorResolution.EXCLUSIVE_ONLY } };
		assert.strictEqual(isEditorInput(editorInputWithOptions), false);
		assert.strictEqual(isEditorInputWithOptions(editorInputWithOptions), true);
		assert.strictEqual(isEditorInputWithOptionsAndGroup(editorInputWithOptions), false);

		const service = accessor.editorGroupService;
		const editorInputWithOptionsAndGroup: EditorInputWithOptionsAndGroup = { editor: editorInput, options: { override: EditorResolution.EXCLUSIVE_ONLY }, group: service.activeGroup };
		assert.strictEqual(isEditorInput(editorInputWithOptionsAndGroup), false);
		assert.strictEqual(isEditorInputWithOptions(editorInputWithOptionsAndGroup), true);
		assert.strictEqual(isEditorInputWithOptionsAndGroup(editorInputWithOptionsAndGroup), true);
	});

	test('isTextEditorViewState', () => {
		assert.strictEqual(isTextEditorViewState(undefined), false);
		assert.strictEqual(isTextEditorViewState({}), false);

		const codeEditorViewState: ICodeEditorViewState = {
			contributionsState: {},
			cursorState: [],
			viewState: {
				scrollLeft: 0,
				firstPosition: new Position(1, 1),
				firstPositionDeltaTop: 1
			}
		};

		assert.strictEqual(isTextEditorViewState(codeEditorViewState), true);

		const diffEditorViewState: IDiffEditorViewState = {
			original: codeEditorViewState,
			modified: codeEditorViewState
		};

		assert.strictEqual(isTextEditorViewState(diffEditorViewState), true);
	});

	test('editor tab action space reservation reserves by default and can be configured or enforced', async () => {
		assert.strictEqual(DEFAULT_EDITOR_PART_OPTIONS.tabActionReserveSpace, true);

		const configuredInstantiationService = workbenchInstantiationService({
			configurationService: () => {
				const configurationService = new TestConfigurationService({
					workbench: { editor: { tabActionReserveSpace: false } }
				});
				disposables.add(configurationService.onDidChangeConfigurationEmitter);
				return configurationService;
			}
		}, disposables);
		const part = await createEditorPart(configuredInstantiationService, disposables);

		const configured = part.partOptions.tabActionReserveSpace;
		const enforcedOverride = part.enforcePartOptions({ tabActionReserveSpace: true });
		assert.deepStrictEqual({
			configured,
			enforced: part.partOptions.tabActionReserveSpace,
		}, {
			configured: false,
			enforced: true,
		});

		enforcedOverride.dispose();
		assert.strictEqual(part.partOptions.tabActionReserveSpace, false);
	});

	test('title separator follows the inset editor content while tabs remain full width', async () => {
		const part = await createEditorPart(instantiationService, disposables);
		const root = mainWindow.document.createElement('div');
		root.className = 'monaco-workbench';
		mainWindow.document.body.appendChild(root);
		const partContainer = part.getContainer()!;
		partContainer.classList.add('part', 'editor');
		root.appendChild(partContainer);
		disposables.add(toDisposable(() => root.remove()));
		const group = part.activeGroup;
		assert.ok(group instanceof EditorGroupView);
		await group.openEditor(disposables.add(new TestFileEditorInput(URI.file('/title-separator.ts'), TEST_EDITOR_ID)), { pinned: true });
		const title = root.querySelector<HTMLElement>('.editor-group-container > .title')!;
		title.classList.add('title-border-bottom');
		const results = [];
		for (const { width, inset, left = 0 } of [{ width: 600, inset: 0 }, { width: 600, inset: 220 }, { width: 750, inset: 220 }, { width: 750, inset: 0 }, { width: 400, inset: 500 }, { width: 600, inset: 0, left: 220 }, { width: 700, inset: 100, left: 220 }, { width: 400, inset: 0, left: 500 }, { width: 600, inset: 0, left: 0 }]) {
			group.layout(width, 400, 0, 0);
			group.setContentHorizontalInsets(left, inset);
			results.push({
				width, inset, left,
				separatorWidth: mainWindow.getComputedStyle(title, '::after').width,
				separatorLeft: mainWindow.getComputedStyle(title, '::after').left,
				editorWidth: root.querySelector<HTMLElement>('.editor-container')!.style.width,
				editorLeft: root.querySelector<HTMLElement>('.editor-container')!.style.marginLeft,
			});
		}
		assert.deepStrictEqual(results, results.map(result => ({
			...result,
			separatorWidth: `${Math.max(0, result.width - result.left - result.inset)}px`,
			separatorLeft: `${result.left}px`,
			editorWidth: `${Math.max(0, result.width - result.left - result.inset)}px`,
			editorLeft: result.left ? `${result.left}px` : '',
		})));
	});

	test('vertical content insets reserve detail space without moving editor tabs or changing the right inset', async () => {
		const part = await createEditorPart(instantiationService, disposables);
		const group = part.activeGroup;
		assert.ok(group instanceof EditorGroupView);
		await group.openEditor(disposables.add(new TestFileEditorInput(URI.file('/vertical-insets.ts'), TEST_EDITOR_ID)), { pinned: true });
		group.layout(600, 400, 0, 0);
		group.setContentRightInset(100);
		const titleHeight = group.titleHeight.total;
		const editor = group.element.querySelector<HTMLElement>('.editor-container')!;
		const values = [[60, 0, 400], [0, 90, 400], [60, 90, 500], [0, 2000, 400], [0, 0, 400]];
		const results = values.map(([top, bottom, height]) => {
			group.layout(600, height, 0, 0);
			group.setContentVerticalInsets(top, bottom);
			return { width: editor.style.width, height: editor.style.height, margin: editor.style.marginTop, titleHeight: group.titleHeight.total };
		});
		assert.deepStrictEqual(results, values.map(([top, bottom, height]) => ({
			width: '500px', height: `${Math.max(0, height - titleHeight - top - bottom)}px`, margin: top ? `${top}px` : '', titleHeight,
		})));
	});

	test('group header spans the content insets only for the editors the group opts in', async () => {
		const parts = await createEditorParts(instantiationService, disposables);
		const layoutWith = async (headerSpansContentInset: IEditorGroupViewOptions['headerSpansContentInset'], left: number, right: number) => {
			const group = disposables.add(EditorGroupView.createNew(parts, parts.testMainPart, 'Group', 1, instantiationService, {
				showHeader: true,
				reserveHeaderSpace: () => true,
				headerSpansContentInset,
			}) as EditorGroupView);
			group.layout(800, 400, 0, 0);
			group.setContentHorizontalInsets(left, right);
			await group.openEditor(disposables.add(new TestFileEditorInput(URI.file('/file.ts'), TEST_EDITOR_ID)), { pinned: true });
			const title = group.element.querySelector<HTMLElement>('.title')!;
			const header = group.element.querySelector<HTMLElement>('.editor-group-header')!;
			const editor = group.element.querySelector<HTMLElement>('.editor-container')!;
			return {
				header: { left: header.style.marginLeft, width: header.style.width },
				separator: { left: title.style.getPropertyValue('--title-border-bottom-left'), width: title.style.getPropertyValue('--title-border-bottom-width') },
				editor: { left: editor.style.marginLeft, width: editor.style.width },
				spansInset: title.classList.contains('header-spans-content-inset'),
			};
		};
		const spansFileEditors = (editor: EditorInput | undefined) => editor instanceof TestFileEditorInput;

		assert.deepStrictEqual({
			spanningRightInset: await layoutWith(spansFileEditors, 0, 300),
			spanningLeftInset: await layoutWith(spansFileEditors, 300, 0),
			notForActiveEditor: await layoutWith(() => false, 0, 300),
			notOptedIn: await layoutWith(undefined, 300, 0),
			spanningWithoutInset: await layoutWith(spansFileEditors, 0, 0),
		}, {
			spanningRightInset: { header: { left: '', width: '800px' }, separator: { left: '0px', width: '800px' }, editor: { left: '', width: '500px' }, spansInset: true },
			spanningLeftInset: { header: { left: '', width: '800px' }, separator: { left: '0px', width: '800px' }, editor: { left: '300px', width: '500px' }, spansInset: true },
			notForActiveEditor: { header: { left: '', width: '500px' }, separator: { left: '0px', width: '500px' }, editor: { left: '', width: '500px' }, spansInset: false },
			notOptedIn: { header: { left: '300px', width: '500px' }, separator: { left: '300px', width: '500px' }, editor: { left: '300px', width: '500px' }, spansInset: false },
			spanningWithoutInset: { header: { left: '', width: '800px' }, separator: { left: '0px', width: '800px' }, editor: { left: '', width: '800px' }, spansInset: false },
		});
	});

	test('group header follows the editor that the group shows, which changes once opening the editor completes', async () => {
		const SLOW_TEST_EDITOR_ID = 'MySlowTestEditorForEditors';
		class SlowTestFileEditorInput extends TestFileEditorInput {
			readonly opening = new DeferredPromise<void>();
			override async resolve(): Promise<IDisposable | null> {
				await this.opening.p;
				return null;
			}
		}
		disposables.add(registerTestEditor(SLOW_TEST_EDITOR_ID, [new SyncDescriptor(SlowTestFileEditorInput)]));
		const parts = await createEditorParts(instantiationService, disposables);
		let group: EditorGroupView | undefined = undefined;
		const showsSlowEditor = () => !!group && ActiveEditorContext.getValue(group.scopedContextKeyService) === SLOW_TEST_EDITOR_ID;
		group = disposables.add(EditorGroupView.createNew(parts, parts.testMainPart, 'Group', 1, instantiationService, {
			showHeader: true,
			reserveHeaderSpace: showsSlowEditor,
			headerSpansContentInset: showsSlowEditor,
		}) as EditorGroupView);
		group.layout(800, 400, 0, 0);
		group.setContentRightInset(300);
		await group.openEditor(disposables.add(new TestFileEditorInput(URI.file('/file.ts'), TEST_EDITOR_ID)), { pinned: true });
		const title = group.element.querySelector<HTMLElement>('.title')!;
		const spansInset = () => title.classList.contains('header-spans-content-inset');
		const relayouts: boolean[] = [];
		disposables.add(group.onDidRelayout(() => relayouts.push(spansInset())));

		const slowEditor = disposables.add(new SlowTestFileEditorInput(URI.file('/slow.ts'), SLOW_TEST_EDITOR_ID));
		const opened = group.openEditor(slowEditor, { pinned: true });
		group.relayout();
		const whileOpening = spansInset();
		slowEditor.opening.complete();
		await opened;

		assert.deepStrictEqual({ whileOpening, lastRelayout: relayouts.at(-1) }, { whileOpening: false, lastRelayout: true });
	});

	test('editor tab mode class follows configured and enforced part options', async () => {
		const configuredInstantiationService = workbenchInstantiationService({
			configurationService: () => {
				const configurationService = new TestConfigurationService({
					workbench: { editor: { showTabs: 'single' } }
				});
				disposables.add(configurationService.onDidChangeConfigurationEmitter);
				return configurationService;
			}
		}, disposables);
		const part = await createEditorPart(configuredInstantiationService, disposables);
		const hasMultipleTabs = () => part.getContainer()!.classList.contains('editor-tabs-multiple');
		const states = [hasMultipleTabs()];
		for (const showTabs of ['multiple', 'none', 'single'] as const) {
			const override = disposables.add(part.enforcePartOptions({ showTabs }));
			states.push(hasMultipleTabs());
			override.dispose();
			states.push(hasMultipleTabs());
		}
		assert.deepStrictEqual(states, [false, true, false, false, false, false, false]);
	});

	test('whenEditorClosed (single editor)', async function () {
		return testWhenEditorClosed(false, false, toResource.call(this, '/path/index.txt'));
	});

	test('whenEditorClosed (multiple editor)', async function () {
		return testWhenEditorClosed(false, false, toResource.call(this, '/path/index.txt'), toResource.call(this, '/test.html'));
	});

	test('whenEditorClosed (single editor, diff editor)', async function () {
		return testWhenEditorClosed(true, false, toResource.call(this, '/path/index.txt'));
	});

	test('whenEditorClosed (multiple editor, diff editor)', async function () {
		return testWhenEditorClosed(true, false, toResource.call(this, '/path/index.txt'), toResource.call(this, '/test.html'));
	});

	test('whenEditorClosed (single custom editor)', async function () {
		return testWhenEditorClosed(false, true, toResource.call(this, '/path/index.txt'));
	});

	test('whenEditorClosed (multiple custom editor)', async function () {
		return testWhenEditorClosed(false, true, toResource.call(this, '/path/index.txt'), toResource.call(this, '/test.html'));
	});

	test('whenEditorClosed (directory diff editor)', async function () {
		const accessor = await createServices();

		const original = toResource.call(this, '/left');
		const modified = toResource.call(this, '/right');
		const source = toDirectoryDiffSource({ original, modified });
		const directoryDiff = new TestFileEditorInput(source, 'testTypeId');
		const swappedDirectoryDiff = new TestFileEditorInput(toDirectoryDiffSource({ original: modified, modified: original }), 'testTypeId');
		const { activeGroup } = accessor.editorGroupService;
		const otherGroup = accessor.editorGroupService.addGroup(activeGroup, GroupDirection.RIGHT);
		await activeGroup.openEditor(swappedDirectoryDiff, { pinned: true });
		await activeGroup.openEditor(directoryDiff, { pinned: true });
		await otherGroup.openEditor(directoryDiff, { pinned: true });

		let isClosed = false;
		const closedPromise = accessor.instantitionService.invokeFunction(accessor => whenEditorClosed(accessor, [source])).then(() => isClosed = true);
		const isClosedAfter = async (closing: Promise<boolean>) => {
			await closing;
			await timeout(0);
			return isClosed;
		};

		assert.deepStrictEqual({
			swapped: await isClosedAfter(activeGroup.closeEditor(swappedDirectoryDiff)),
			oneGroup: await isClosedAfter(activeGroup.closeEditor(directoryDiff)),
			allGroups: await isClosedAfter(otherGroup.closeEditor(directoryDiff)),
		}, { swapped: false, oneGroup: false, allGroups: true });
		await closedPromise;
	});

	test('whenEditorClosed (editor closed before its resource is known)', async function () {
		const accessor = await createServices();

		const resource = toResource.call(this, '/file.txt');
		const editor = new TestFileEditorInput(resource, 'testTypeId');
		const other = new TestFileEditorInput(toResource.call(this, '/other'), 'testTypeId');
		const { activeGroup } = accessor.editorGroupService;
		await activeGroup.openEditor(other, { pinned: true });
		await activeGroup.openEditor(editor, { pinned: true });

		let isClosed = false;
		const resources = new DeferredPromise<URI[]>();
		accessor.instantitionService.invokeFunction(accessor => whenEditorClosed(accessor, resources.p)).then(() => isClosed = true);
		await activeGroup.closeEditor(other);
		await activeGroup.closeEditor(editor);
		await timeout(0);
		const isClosedBeforeResourceIsKnown = isClosed;
		await resources.complete([resource]);
		await timeout(0);

		assert.deepStrictEqual([isClosedBeforeResourceIsKnown, isClosed], [false, true]);
	});

	test('whenEditorClosed (directory diff editor with unsaved files)', async function () {
		const accessor = await createServices();

		const directory = toResource.call(this, '/right');
		const source = toDirectoryDiffSource({ original: toResource.call(this, '/left'), modified: directory });
		const directoryDiff = createUnsavedDirectoryDiff(accessor, source, joinPath(directory, 'shown'));
		const other = new TestFileEditorInput(toResource.call(this, '/other'), 'testTypeId');
		disposables.add(accessor.workingCopyService.registerWorkingCopy(disposables.add(new TestWorkingCopy(joinPath(directory, 'unrelated'), true))));
		await accessor.editorService.openEditor(directoryDiff.editor, { pinned: true });
		await accessor.editorService.openEditor(other, { pinned: true });

		let isClosed = false;
		const closedPromise = accessor.instantitionService.invokeFunction(accessor => whenEditorClosed(accessor, [source])).then(() => isClosed = true);
		const { activeGroup } = accessor.editorGroupService;
		await activeGroup.closeEditors([directoryDiff.editor, other]); // both close events arrive before either is handled
		await timeout(0);
		const isClosedBeforeSave = isClosed;
		directoryDiff.save();
		await closedPromise;

		assert.deepStrictEqual([isClosedBeforeSave, isClosed], [false, true]);
	});

	test('whenEditorClosed (directory diff editors that showed different files)', async function () {
		const accessor = await createServices();

		const directory = toResource.call(this, '/right');
		const source = toDirectoryDiffSource({ original: toResource.call(this, '/left'), modified: directory });
		const outdated = createUnsavedDirectoryDiff(accessor, source, joinPath(directory, 'only shown before'));
		const current = new TestFileEditorInput(source, 'testTypeId');
		const { activeGroup } = accessor.editorGroupService;
		const otherGroup = accessor.editorGroupService.addGroup(activeGroup, GroupDirection.RIGHT);
		await activeGroup.openEditor(outdated.editor, { pinned: true });
		await otherGroup.openEditor(current, { pinned: true });

		let isClosed = false;
		const closedPromise = accessor.instantitionService.invokeFunction(accessor => whenEditorClosed(accessor, [source])).then(() => isClosed = true);
		await activeGroup.closeEditor(outdated.editor);
		await otherGroup.closeEditor(current);
		await timeout(0);
		const isClosedBeforeSave = isClosed;
		outdated.save();
		await closedPromise;

		assert.deepStrictEqual([isClosedBeforeSave, isClosed], [false, true]);
	});

	test('whenEditorClosed (directory diff editor that is not open once its resource is known)', async function () {
		const accessor = await createServices();

		const directory = toResource.call(this, '/right');
		const source = toDirectoryDiffSource({ original: toResource.call(this, '/left'), modified: directory });
		const closedWhileOpening = createUnsavedDirectoryDiff(accessor, source, joinPath(directory, 'shown'));
		await accessor.editorService.openEditor(closedWhileOpening.editor, { pinned: true });

		const errors: string[] = [];
		const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => errors.push(error.message));
		const closed = { closedWhileOpening: false, neverOpened: false, nothingToWaitFor: false, resourcesUnknown: false };
		const whenClosed = (name: keyof typeof closed, resources: URI[] | Promise<URI[]>) => accessor.instantitionService.invokeFunction(accessor => whenEditorClosed(accessor, resources)).then(() => closed[name] = true);
		try {
			const resources = new DeferredPromise<URI[]>();
			const closedPromise = whenClosed('closedWhileOpening', resources.p);
			whenClosed('neverOpened', [toDirectoryDiffSource({ original: toResource.call(this, '/other'), modified: directory })]);
			whenClosed('nothingToWaitFor', []);
			whenClosed('resourcesUnknown', Promise.reject(new Error('Cannot read the directories')));
			await accessor.editorGroupService.activeGroup.closeEditor(closedWhileOpening.editor);
			await resources.complete([source]);
			await timeout(0);
			const closedBeforeSave = { ...closed };
			closedWhileOpening.save();
			await closedPromise;

			assert.deepStrictEqual({ closedBeforeSave, closed, errors }, {
				closedBeforeSave: { closedWhileOpening: false, neverOpened: true, nothingToWaitFor: true, resourcesUnknown: true },
				closed: { closedWhileOpening: true, neverOpened: true, nothingToWaitFor: true, resourcesUnknown: true },
				errors: ['Cannot read the directories'],
			});
		} finally {
			setUnexpectedErrorHandler(previousErrorHandler);
		}
	});

	/**
	 * Creates the editor of a directory diff that shows an unsaved file until it is saved.
	 */
	function createUnsavedDirectoryDiff(accessor: TestServiceAccessor, source: URI, file: URI): { readonly editor: TestFileEditorInput; save(): void } {
		const editor = new class extends TestFileEditorInput {
			override readonly closeHandler = { showConfirm: () => false, confirm: async () => ConfirmResult.DONT_SAVE };
		}(source, 'testTypeId');
		editor.dirty = true;
		const workingCopy = disposables.add(new TestWorkingCopy(file, true));
		disposables.add(accessor.workingCopyService.registerWorkingCopy(workingCopy));

		return {
			editor,
			save: () => {
				editor.dirty = false;
				workingCopy.setDirty(false);
			}
		};
	}

	async function createServices(): Promise<TestServiceAccessor> {
		const instantiationService = workbenchInstantiationService(undefined, disposables);

		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		const editorService = disposables.add(instantiationService.createInstance(EditorService, undefined));
		instantiationService.stub(IEditorService, editorService);

		return instantiationService.createInstance(TestServiceAccessor);
	}

	async function testWhenEditorClosed(sideBySide: boolean, custom: boolean, ...resources: URI[]): Promise<void> {
		const accessor = await createServices();

		for (const resource of resources) {
			if (custom) {
				await accessor.editorService.openEditor(new TestFileEditorInput(resource, 'testTypeId'), { pinned: true });
			} else if (sideBySide) {
				await accessor.editorService.openEditor(instantiationService.createInstance(SideBySideEditorInput, 'testSideBySideEditor', undefined, new TestFileEditorInput(resource, 'testTypeId'), new TestFileEditorInput(resource, 'testTypeId')), { pinned: true });
			} else {
				await accessor.editorService.openEditor({ resource, options: { pinned: true } });
			}
		}

		const closedPromise = accessor.instantitionService.invokeFunction(accessor => whenEditorClosed(accessor, resources));

		accessor.editorGroupService.activeGroup.closeAllEditors();

		await closedPromise;
	}

	ensureNoDisposablesAreLeakedInTestSuite();
});
