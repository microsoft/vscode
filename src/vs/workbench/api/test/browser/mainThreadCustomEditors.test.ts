/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError, errorHandler, setUnexpectedErrorHandler } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { InMemoryStorageService, IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { IUndoRedoService } from '../../../../platform/undoRedo/common/undoRedo.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { createTextModel } from '../../../../editor/test/common/testTextModel.js';
import { SymbolKind } from '../../../../editor/common/languages.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { CustomEditorDiffInput, CustomEditorSideBySideDiffInput } from '../../../contrib/customEditor/browser/customEditorDiffInput.js';
import { CustomEditorInput } from '../../../contrib/customEditor/browser/customEditorInput.js';
import { ICustomEditorService } from '../../../contrib/customEditor/common/customEditor.js';
import { CustomEditorModelManager } from '../../../contrib/customEditor/common/customEditorModelManager.js';
import { IOverlayWebview, WebviewContentOptions, WebviewExtensionDescription, WebviewOptions } from '../../../contrib/webview/browser/webview.js';
import { WebviewInput } from '../../../contrib/webviewPanel/browser/webviewEditorInput.js';
import { IWebviewWorkbenchService } from '../../../contrib/webviewPanel/browser/webviewWorkbenchService.js';
import { ICustomEditorLabelService } from '../../../services/editor/common/customEditorLabelService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IOutlineService } from '../../../services/outline/browser/outline.js';
import { ITextFileEditorModelManager, ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { IUntitledTextEditorService } from '../../../services/untitled/common/untitledTextEditorService.js';
import { IWorkingCopyFileService } from '../../../services/workingCopy/common/workingCopyFileService.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { MainThreadCustomEditors } from '../../browser/mainThreadCustomEditors.js';
import { MainThreadWebviewPanels } from '../../browser/mainThreadWebviewPanels.js';
import { MainThreadWebviews } from '../../browser/mainThreadWebviews.js';
import { CustomEditorProviderCapabilities, ExtHostCustomEditorsShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';
import { WebviewEditor } from '../../../contrib/webviewPanel/browser/webviewEditor.js';
import { workbenchInstantiationService } from '../../../test/browser/workbenchTestServices.js';
import { Selection } from '../../../../editor/common/core/selection.js';
import { TextEditorSelectionRevealType } from '../../../../platform/editor/common/editor.js';

type WebviewResolver = Parameters<IWebviewWorkbenchService['registerResolver']>[0];

suite('MainThreadCustomEditors', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const viewType = 'test.customEditor';
	const resource = URI.file('/workspace/file.custom');

	let unexpectedErrors: string[];
	let originalUnexpectedErrorHandler: (error: Error) => void;

	setup(() => {
		unexpectedErrors = [];
		originalUnexpectedErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => unexpectedErrors.push(error.message));
	});

	teardown(() => {
		setUnexpectedErrorHandler(originalUnexpectedErrorHandler);
	});

	/**
	 * Registers a custom editor provider backed by a fake extension host and returns the calls that reach it.
	 */
	function createCustomEditors(extHost: {
		createCustomDocument: (request: { readonly path: string; readonly attempt: number; readonly token: CancellationToken }) => Promise<{ editable: boolean }>;
		resolveCustomEditor?: (initData: { readonly initialMode?: 'read' | 'edit' }) => Promise<void>;
		capabilities?: CustomEditorProviderCapabilities;
		textEditor?: boolean;
		resolveNavigation?: (handle: string, token: CancellationToken) => Promise<{ selection: undefined } | undefined>;
		resolveOutline?: (handle: string, token: CancellationToken) => Promise<boolean>;
	}) {
		const calls: string[] = [];
		const handles: string[] = [];
		const handleName = (handle: string) => `webview#${handles.indexOf(handle) + 1}`;

		const createAttempts = new Map<string, number>();
		const proxy = new class extends mock<ExtHostCustomEditorsShape>() {
			override $createCustomDocument(resource: UriComponents, _viewType: string, _backupId: string | undefined, _untitledDocumentData: VSBuffer | undefined, token: CancellationToken) {
				const path = URI.revive(resource).path;
				const attempt = (createAttempts.get(path) ?? 0) + 1;
				createAttempts.set(path, attempt);
				calls.push(`$createCustomDocument(${path})`);
				return extHost.createCustomDocument({ path, attempt, token });
			}

			override async $disposeCustomDocument(resource: UriComponents) {
				calls.push(`$disposeCustomDocument(${URI.revive(resource).path})`);
			}

			override $resolveCustomEditor(resource: UriComponents, handle: string, _viewType: string, initData: { title: string; contentOptions: WebviewContentOptions; options: WebviewOptions; active: boolean; initialMode?: 'read' | 'edit' }) {
				calls.push(`$resolveCustomEditor(${URI.revive(resource).path}, ${handleName(handle)})`);
				return extHost.resolveCustomEditor?.(initData) ?? Promise.resolve();
			}

			override async $resolveCustomEditorInlineDiff(originalResource: UriComponents, modifiedResource: UriComponents, handle: string) {
				calls.push(`$resolveCustomEditorInlineDiff(${URI.revive(originalResource).path}, ${URI.revive(modifiedResource).path}, ${handleName(handle)})`);
			}

			override async $resolveCustomEditorSideBySideDiff(_originalResource: UriComponents, _modifiedResource: UriComponents, handles: { original: string; modified: string }) {
				calls.push(`$resolveCustomEditorSideBySideDiff(${handleName(handles.original)}, ${handleName(handles.modified)})`);
			}

			override async $navigateCustomEditorDiffChange(handle: string, _viewType: string, direction: 'next' | 'previous') {
				calls.push(`navigate(${handleName(handle)}, ${direction})`);
			}

			override async $resolveCustomTextEditorNavigation(handle: string, _viewType: string, _resource: UriComponents, token: CancellationToken) {
				calls.push(`resolveNavigation(${handleName(handle)})`);
				return extHost.resolveNavigation ? extHost.resolveNavigation(handle, token) : { selection: undefined };
			}

			override $disposeCustomTextEditorNavigation(handle: string): void {
				calls.push(`disposeNavigation(${handleName(handle)})`);
			}

			override $resolveCustomEditorOutline(handle: string, _viewType: string, _resource: UriComponents, token: CancellationToken) {
				return extHost.resolveOutline?.(handle, token) ?? Promise.resolve(false);
			}
		};

		const webviewInputs = new Map<string, WebviewInput>();
		const mainThreadWebviewPanels = new class extends mock<MainThreadWebviewPanels>() {
			override get webviewInputs(): Iterable<WebviewInput> {
				return webviewInputs.values();
			}

			override addWebviewInput(handle: string, input: WebviewInput) {
				handles.push(handle);
				webviewInputs.set(handle, input);
				calls.push(`addWebviewInput(${handleName(handle)})`);
			}
		};

		const mainThreadWebviews = new class extends mock<MainThreadWebviews>() {
			override getWebviewResolvedFailedContent(viewType: string) {
				return `failed to load ${viewType}`;
			}
		};

		const resolvers: WebviewResolver[] = [];
		const webviewWorkbenchService = new class extends mock<IWebviewWorkbenchService>() {
			override registerResolver(resolver: WebviewResolver) {
				resolvers.push(resolver);
				return Disposable.None;
			}

			override async resolveWebview(webview: WebviewInput, token: CancellationToken) {
				await resolvers.find(resolver => resolver.canResolve(webview))?.resolveWebview(webview, token);
			}
		};

		const models = new CustomEditorModelManager();
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ICustomEditorService, new class extends mock<ICustomEditorService>() {
			override readonly models = models;
			override registerCustomEditorCapabilities() { return Disposable.None; }
			override getCustomEditorCapabilities() { return undefined; }
		});
		instantiationService.stub(IWebviewWorkbenchService, webviewWorkbenchService);
		instantiationService.stub(IExtensionService, { activateByEvent: async () => { }, onWillStop: Event.None });
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IWorkingCopyService, { workingCopies: [] });
		instantiationService.stub(IWorkingCopyFileService, { registerWorkingCopyProvider: () => Disposable.None, onWillRunWorkingCopyFileOperation: Event.None });
		instantiationService.stub(IEditorGroupsService, { getGroup: () => undefined, getGroups: () => [] });
		instantiationService.stub(IEditorService, { activeEditor: undefined });
		instantiationService.stub(IUriIdentityService, { asCanonicalUri: (uri: URI) => uri });
		instantiationService.stub(IUntitledTextEditorService, { get: () => undefined });
		const copies: string[] = [];
		instantiationService.stub(IFileService, {
			onDidFilesChange: Event.None,
			onDidChangeFileSystemProviderRegistrations: Event.None,
			onDidChangeFileSystemProviderCapabilities: Event.None,
			copy: async (source: URI, target: URI, overwrite?: boolean) => {
				copies.push(`copy(${source.path}, ${target.path}, overwrite: ${overwrite})`);
				return undefined!;
			},
		});
		instantiationService.stub(ILabelService, { onDidChangeFormatters: Event.None, getUriLabel: (uri: URI) => uri.path });
		instantiationService.stub(IThemeService, new TestThemeService());
		instantiationService.stub(IFilesConfigurationService, { onDidChangeReadonly: Event.None, isReadonly: () => false });
		instantiationService.stub(ICustomEditorLabelService, { onDidChange: Event.None, getName: () => undefined });
		instantiationService.stub(IFileDialogService, {});
		instantiationService.stub(IUndoRedoService, {});
		instantiationService.stub(IWorkbenchEnvironmentService, {});
		instantiationService.stub(IPathService, {});
		instantiationService.stub(IWorkbenchLayoutService, {});
		let outlineChanges = 0;
		instantiationService.stub(IOutlineService, { notifyOutlineChanged: () => { outlineChanges++; } });
		if (extHost.textEditor) {
			const textModel = store.add(createTextModel('text', undefined, undefined, resource));
			const resolved = new class extends mock<IResolvedTextEditorModel>() {
				override textEditorModel = textModel;
				override isReadonly() { return false; }
			};
			instantiationService.stub(ITextModelService, { createModelReference: async () => ({ object: resolved, dispose: () => { } }) });
			instantiationService.stub(ITextFileService, {
				files: new class extends mock<ITextFileEditorModelManager>() {
					override get() { return undefined; }
					override onDidChangeDirty = Event.None;
				},
				isDirty: () => false
			});
		}

		const customEditors = store.add(instantiationService.createInstance(MainThreadCustomEditors, SingleProxyRPCProtocol(proxy), mainThreadWebviews, mainThreadWebviewPanels));
		const extension = { id: new ExtensionIdentifier('test.extension'), location: URI.file('/extensions/test') };
		if (extHost.textEditor) {
			customEditors.$registerTextEditorProvider(extension, viewType, {}, extHost.capabilities ?? {}, false);
		} else {
			customEditors.$registerCustomEditorProvider(extension, viewType, {}, extHost.capabilities ?? {}, false, false);
		}

		function createWebview() {
			const onDidDispose = new Emitter<void>();
			return new class extends mock<IOverlayWebview>() {
				html: string | undefined;
				override origin = '';
				override options: WebviewOptions = {};
				override contentOptions: WebviewContentOptions = {};
				override extension: WebviewExtensionDescription | undefined = undefined;
				override readonly onDidDispose = onDidDispose.event;

				override setHtml(html: string) {
					this.html = html;
				}

				override dispose() {
					onDidDispose.fire();
					onDidDispose.dispose();
				}
			};
		}

		function createInput(options?: { readonly initialMode?: 'read' | 'edit' }) {
			const webview = createWebview();
			const input = store.add(instantiationService.createInstance(CustomEditorInput, { resource, viewType, webviewTitle: undefined, preferredName: 'file.custom', iconPath: undefined }, webview, options ?? {}));
			return { input, webview };
		}

		function createDiffInput(originalResource: URI) {
			const input = store.add(instantiationService.createInstance(CustomEditorDiffInput, { originalResource, modifiedResource: resource, viewType, label: 'file.custom', description: undefined, iconPath: undefined }, createWebview()));
			return { input };
		}

		function createSideBySideDiffInputs(originalResource: URI) {
			const init = { originalResource, modifiedResource: resource, viewType, label: undefined, description: undefined, iconPath: undefined, diffId: 'side-by-side-diff' };
			const originalInput = store.add(instantiationService.createInstance(CustomEditorSideBySideDiffInput, { ...init, side: 'original' }, createWebview()));
			const modifiedInput = store.add(instantiationService.createInstance(CustomEditorSideBySideDiffInput, { ...init, side: 'modified' }, createWebview()));
			return { originalInput, modifiedInput };
		}

		return { calls, copies, models, resolvers, createInput, createDiffInput, createSideBySideDiffInputs, customEditors, outlineChanges: () => outlineChanges };
	}

	test('side-by-side text diff with diff navigation forwards navigateToChange to the modified panel', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			textEditor: true,
			capabilities: { supportsSideBySideDiff: true, supportsDiffNavigation: true },
		});
		const { originalInput, modifiedInput } = fixture.createSideBySideDiffInputs(URI.file('/workspace/original.custom'));

		await Promise.all([originalInput.resolve(), modifiedInput.resolve()]);
		await modifiedInput.navigateToChange(true);
		await modifiedInput.navigateToChange(false);

		assert.deepStrictEqual(fixture.calls.filter(call => call.startsWith('navigate(')), [
			'navigate(webview#2, next)',
			'navigate(webview#2, previous)',
		]);

		originalInput.dispose();
		modifiedInput.dispose();
		await timeout(0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('side-by-side diff without diff navigation does not call the extension host', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			textEditor: true,
			capabilities: { supportsSideBySideDiff: true },
		});
		const { originalInput, modifiedInput } = fixture.createSideBySideDiffInputs(URI.file('/workspace/original.custom'));

		await Promise.all([originalInput.resolve(), modifiedInput.resolve()]);
		await modifiedInput.navigateToChange(true);

		assert.strictEqual(fixture.calls.some(call => call.startsWith('navigate(')), false);

		originalInput.dispose();
		modifiedInput.dispose();
		await timeout(0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('side-by-side diff navigation is cleared when its input is disposed', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			textEditor: true,
			capabilities: { supportsSideBySideDiff: true, supportsDiffNavigation: true },
		});
		const { originalInput, modifiedInput } = fixture.createSideBySideDiffInputs(URI.file('/workspace/original.custom'));

		await Promise.all([originalInput.resolve(), modifiedInput.resolve()]);
		modifiedInput.dispose();
		await modifiedInput.navigateToChange(true);

		assert.strictEqual(fixture.calls.some(call => call.startsWith('navigate(')), false);

		originalInput.dispose();
		await timeout(0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('side-by-side diff input clears its change navigator on disposal', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			textEditor: true,
		});
		const { originalInput, modifiedInput } = fixture.createSideBySideDiffInputs(URI.file('/workspace/original.custom'));
		let navigationCalls = 0;
		modifiedInput.setChangeNavigator(async () => { navigationCalls++; });

		modifiedInput.dispose();
		await modifiedInput.navigateToChange(true);

		assert.strictEqual(navigationCalls, 0);

		originalInput.dispose();
		await timeout(0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('side-by-side diff navigation is cleared when its provider is unregistered', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			textEditor: true,
			capabilities: { supportsSideBySideDiff: true, supportsDiffNavigation: true },
		});
		const { originalInput, modifiedInput } = fixture.createSideBySideDiffInputs(URI.file('/workspace/original.custom'));

		await Promise.all([originalInput.resolve(), modifiedInput.resolve()]);
		fixture.customEditors.$unregisterEditorProvider(viewType);
		await modifiedInput.navigateToChange(true);

		assert.strictEqual(fixture.calls.some(call => call.startsWith('navigate(')), false);

		originalInput.dispose();
		modifiedInput.dispose();
		await timeout(0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('custom text navigation resolves only after its editor and invalidates Outline capability on disposal', async () => {
		const fixture = createCustomEditors({ createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true } });
		const { input } = fixture.createInput();
		assert.strictEqual(input.navigation, undefined);
		await input.resolve();
		assert.ok(input.navigation);
		assert.strictEqual(fixture.outlineChanges(), 1);
		assert.deepStrictEqual(fixture.calls, [
			'addWebviewInput(webview#1)',
			'$resolveCustomEditor(/workspace/file.custom, webview#1)',
			'resolveNavigation(webview#1)'
		]);
		await input.applyOptions({ selection: { startLineNumber: 1, startColumn: 1 } }, CancellationToken.Cancelled);
		input.dispose();
		assert.strictEqual(input.navigation, undefined);
		assert.strictEqual(fixture.outlineChanges(), 2);
		assert.strictEqual(fixture.calls.at(-1), 'disposeNavigation(webview#1)');
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('only custom text editors restore documents independently of retained webviews', async () => {
		const text = createCustomEditors({ createCustomDocument: async () => ({ editable: false }), textEditor: true });
		const textInput = text.createInput().input;
		await textInput.resolve();
		const binary = createCustomEditors({ createCustomDocument: async () => ({ editable: false }) });
		const binaryInput = binary.createInput().input;
		await binaryInput.resolve();
		assert.deepStrictEqual({
			text: textInput.webview.options.canRestoreOnRestart,
			binary: binaryInput.webview.options.canRestoreOnRestart,
		}, { text: true, binary: false });
		textInput.dispose();
		binaryInput.dispose();
		await timeout(0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('unregistering a text provider removes navigation from still-open panels', async () => {
		const fixture = createCustomEditors({ createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true } });
		const first = fixture.createInput().input;
		const second = fixture.createInput().input;
		await first.resolve();
		await second.resolve();
		assert.notStrictEqual(first.navigation, second.navigation);
		fixture.customEditors.$unregisterEditorProvider(viewType);
		assert.strictEqual(first.navigation, undefined);
		assert.strictEqual(second.navigation, undefined);
		assert.strictEqual(fixture.outlineChanges(), 4);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('navigation resolution is canceled when its panel closes before completion', async () => {
		const navigationRequested = new DeferredPromise<CancellationToken>();
		const navigation = new DeferredPromise<{ selection: undefined }>();
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true },
			resolveNavigation: (_handle, token) => {
				navigationRequested.complete(token);
				return navigation.p;
			}
		});
		const { input } = fixture.createInput();
		const resolution = input.resolve();
		const pendingToken = await navigationRequested.p;
		input.dispose();
		assert.strictEqual(pendingToken.isCancellationRequested, true);
		await resolution;
		navigation.complete({ selection: undefined });
		assert.strictEqual(input.navigation, undefined);
		assert.strictEqual(fixture.outlineChanges(), 0);
		assert.deepStrictEqual(unexpectedErrors, []);
	});

	test('binary custom editors and custom text diff panels do not resolve navigation', async () => {
		const binary = createCustomEditors({ createCustomDocument: async () => ({ editable: false }), capabilities: { supportsNavigation: true } });
		const binaryInput = binary.createInput().input;
		await binaryInput.resolve();
		const text = createCustomEditors({ createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true, supportsInlineDiff: true } });
		const diffInput = text.createDiffInput(URI.file('/workspace/original.custom')).input;
		await diffInput.resolve();
		assert.strictEqual(binary.calls.some(call => call.startsWith('resolveNavigation')), false);
		assert.strictEqual(text.calls.some(call => call.startsWith('resolveNavigation')), false);
		binaryInput.dispose();
		diffInput.dispose();
		await timeout(0);
	});

	test('navigation errors leave the custom panel intact without a text-editor fallback', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true },
			resolveNavigation: async () => { throw new Error('navigation failed'); }
		});
		const { input, webview } = fixture.createInput();
		await input.resolve();
		assert.strictEqual(input.navigation, undefined);
		assert.strictEqual(webview.html, undefined);
		assert.deepStrictEqual(unexpectedErrors, ['navigation failed']);
		input.dispose();
		await timeout(0);
	});

	test('selection notifications during navigation resolution supersede its initial snapshot', async () => {
		const navigationRequested = new DeferredPromise<string>();
		const navigation = new DeferredPromise<{ selection: undefined }>();
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true },
			resolveNavigation: (handle) => {
				navigationRequested.complete(handle);
				return navigation.p;
			}
		});
		const { input } = fixture.createInput();
		const resolution = input.resolve();
		const panelHandle = await navigationRequested.p;
		const selection = { selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 3 };
		fixture.customEditors.$onDidChangeCustomTextEditorSelection(panelHandle, selection);
		navigation.complete({ selection: undefined });
		await resolution;
		assert.strictEqual(input.navigation?.selection, selection);
		input.dispose();
		await timeout(0);
	});

	test('the outline of a custom editor shows while the extension resolves it, takes the updates of its panel, and goes when it fails, closes or loses its provider', async () => {
		const pending: { handle: string; token: CancellationToken; result: DeferredPromise<boolean> }[] = [];
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }), capabilities: { supportsOutline: true },
			resolveOutline: (handle, token) => {
				pending.push({ handle, token, result: new DeferredPromise<boolean>() });
				return pending.at(-1)!.result.p;
			}
		});
		const inputs = [1, 2, 3, 4].map(() => fixture.createInput().input);
		const record = () => ({
			outlines: inputs.map(input => input.outline?.symbols.map(symbol => symbol.name) ?? 'none'),
			canceled: pending.map(({ token }) => token.isCancellationRequested),
			outlineChanges: fixture.outlineChanges(),
		});
		for (const input of inputs) {
			await input.resolve();
		}
		// Like the extension host, send the symbols of a panel before its outline resolves
		fixture.customEditors.$onDidChangeCustomEditorOutline(pending[0].handle, 1, [{ id: 0, name: 'Introduction', kind: SymbolKind.String }], 0);
		fixture.customEditors.$onDidChangeCustomEditorOutline(pending[3].handle, 1, [{ id: 0, name: 'Appendix', kind: SymbolKind.String }], 0);
		const pendingResolution = record();
		// The first resolves, the second fails, and the third closes while it resolves, which a late success doesn't undo
		pending[0].result.complete(true);
		pending[1].result.complete(false);
		inputs[2].dispose();
		pending[2].result.complete(true);
		await timeout(0);
		const resolved = record();
		// The provider goes while the fourth resolves, and a late success doesn't bring the outlines back
		fixture.customEditors.$unregisterEditorProvider(viewType);
		pending[3].result.complete(true);
		await timeout(0);
		assert.deepStrictEqual({ pendingResolution, resolved, unregistered: record(), unexpectedErrors }, {
			pendingResolution: { outlines: [['Introduction'], [], [], ['Appendix']], canceled: [false, false, false, false], outlineChanges: 4 },
			resolved: { outlines: [['Introduction'], 'none', 'none', ['Appendix']], canceled: [false, true, true, false], outlineChanges: 6 },
			unregistered: { outlines: ['none', 'none', 'none', 'none'], canceled: [true, true, true, true], outlineChanges: 8 },
			unexpectedErrors: [],
		});
	});

	test('custom editor pane accepts missing options when switching back to an open editor', async () => {
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true },
		});
		const { input } = fixture.createInput();
		await input.resolve();
		const instantiationService = workbenchInstantiationService(undefined, store);
		const pane = store.add(instantiationService.createInstance(class extends WebviewEditor {
			override get input() { return input; }
		}, new class extends mock<IEditorGroup>() { }));

		await pane.setInput(input, undefined, {}, CancellationToken.None);
		pane.setOptions(undefined);
		await timeout(0);

		assert.deepStrictEqual({ options: pane.options, unexpectedErrors }, { options: undefined, unexpectedErrors: [] });
		input.dispose();
		await timeout(0);
	});

	test('forwards initialMode on initial resolution and keeps mode when reusing an open editor', async () => {
		const resolvedModes: Array<'read' | 'edit' | undefined> = [];
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			textEditor: true,
			resolveCustomEditor: async initData => { resolvedModes.push(initData.initialMode); },
		});
		const { input } = fixture.createInput({ initialMode: 'edit' });
		await input.resolve();

		const instantiationService = workbenchInstantiationService(undefined, store);
		const pane = store.add(instantiationService.createInstance(class extends WebviewEditor {
			override get input() { return input; }
		}, new class extends mock<IEditorGroup>() { }));

		// Reusing an already-open editor with a different initialMode keeps its current mode without re-resolving.
		await pane.setInput(input, { initialMode: 'read' }, {}, CancellationToken.None);
		await timeout(0);

		assert.deepStrictEqual({ resolvedModes, unexpectedErrors }, { resolvedModes: ['edit'], unexpectedErrors: [] });
		input.dispose();
		await timeout(0);
	});

	test('custom editor pane exposes live navigation selections for editor type switches', async () => {
		let handle: string | undefined;
		const fixture = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }), textEditor: true, capabilities: { supportsNavigation: true },
			resolveNavigation: async panelHandle => {
				handle = panelHandle;
				return { selection: undefined };
			}
		});
		const { input } = fixture.createInput();
		await input.resolve();
		const instantiationService = workbenchInstantiationService(undefined, store);
		const pane = store.add(instantiationService.createInstance(class extends WebviewEditor {
			override get input() { return input; }
		}, new class extends mock<IEditorGroup>() { }));
		const before = pane.getSelection();
		const selection = { selectionStartLineNumber: 1, selectionStartColumn: 4, positionLineNumber: 1, positionColumn: 1 };
		fixture.customEditors.$onDidChangeCustomTextEditorSelection(handle!, selection);
		const restored = pane.getSelection()?.restore({ override: 'default', pinned: true });
		fixture.customEditors.$onDidChangeCustomTextEditorSelection(handle!, undefined);
		assert.deepStrictEqual({ before, restored, after: pane.getSelection() }, {
			before: undefined,
			restored: { override: 'default', pinned: true, selection: Selection.liftSelection(selection), selectionRevealType: TextEditorSelectionRevealType.CenterIfOutsideViewport },
			after: undefined
		});
		input.dispose();
		await timeout(0);
	});

	test('creates the document before resolving the editor and disposes it with the editor', async () => {
		const customEditors = createCustomEditors({ createCustomDocument: async () => ({ editable: false }) });

		const { input } = customEditors.createInput();
		await input.resolve();
		input.dispose();
		await timeout(0);

		assert.deepStrictEqual({ calls: customEditors.calls, unexpectedErrors }, {
			calls: [
				'addWebviewInput(webview#1)',
				'$createCustomDocument(/workspace/file.custom)',
				'$resolveCustomEditor(/workspace/file.custom, webview#1)',
				'$disposeCustomDocument(/workspace/file.custom)',
			],
			unexpectedErrors: [],
		});
	});

	test('saves a readonly document as another file by copying it, replacing an existing file', async () => {
		const customEditors = createCustomEditors({ createCustomDocument: async () => ({ editable: false }) });

		const { input } = customEditors.createInput();
		await input.resolve();
		const model = await customEditors.models.get(resource, viewType);
		const saved = await model?.saveCustomEditorAs(resource, URI.file('/workspace/copy.custom'));
		input.dispose();
		await timeout(0);

		assert.deepStrictEqual({ saved, copies: customEditors.copies, unexpectedErrors }, {
			saved: true,
			// The save dialog already asked whether to replace an existing file
			copies: ['copy(/workspace/file.custom, /workspace/copy.custom, overwrite: true)'],
			unexpectedErrors: [],
		});
	});

	test('sets an error page instead of rejecting when the extension fails to resolve the editor', async () => {
		const customEditors = createCustomEditors({
			createCustomDocument: async () => ({ editable: false }),
			resolveCustomEditor: async () => { throw new Error('Could not render the editor'); },
		});

		const { input, webview } = customEditors.createInput();
		const resolver = customEditors.resolvers.find(resolver => resolver.canResolve(input))!;
		await resolver.resolveWebview(input, CancellationToken.None);
		const html = webview.html;
		input.dispose();
		await timeout(0);

		assert.deepStrictEqual({ calls: customEditors.calls, html, unexpectedErrors }, {
			calls: [
				'addWebviewInput(webview#1)',
				'$createCustomDocument(/workspace/file.custom)',
				'$resolveCustomEditor(/workspace/file.custom, webview#1)',
				'$disposeCustomDocument(/workspace/file.custom)',
			],
			html: `failed to load ${viewType}`,
			unexpectedErrors: ['Could not render the editor'],
		});
	});

	test('asks the extension again when a new editor opens a document that failed to open (#250622)', async () => {
		const customEditors = createCustomEditors({
			createCustomDocument: async ({ attempt }) => {
				if (attempt === 1) {
					throw new Error('Could not open the document');
				}
				return { editable: false };
			},
		});

		const failed = customEditors.createInput();
		await assert.rejects(failed.input.resolve(), /Could not open the document/);
		failed.input.dispose();

		const reopened = customEditors.createInput();
		await reopened.input.resolve();
		reopened.input.dispose();
		await timeout(0);

		assert.deepStrictEqual({ calls: customEditors.calls, unexpectedErrors }, {
			calls: [
				'addWebviewInput(webview#1)',
				'$createCustomDocument(/workspace/file.custom)',
				'addWebviewInput(webview#2)',
				'$createCustomDocument(/workspace/file.custom)',
				'$resolveCustomEditor(/workspace/file.custom, webview#2)',
				'$disposeCustomDocument(/workspace/file.custom)',
			],
			unexpectedErrors: [],
		});
	});

	test('asks the extension again when retrying an editor whose document failed to open (#250622)', async () => {
		const customEditors = createCustomEditors({
			createCustomDocument: async ({ attempt }) => {
				if (attempt === 1) {
					throw new Error('Could not open the document');
				}
				return { editable: false };
			},
		});

		const { input } = customEditors.createInput();
		await assert.rejects(input.resolve(), /Could not open the document/);
		await input.resolve();
		input.dispose();
		await timeout(0);

		assert.deepStrictEqual({ calls: customEditors.calls, unexpectedErrors }, {
			calls: [
				'addWebviewInput(webview#1)',
				'$createCustomDocument(/workspace/file.custom)',
				'$createCustomDocument(/workspace/file.custom)',
				'$resolveCustomEditor(/workspace/file.custom, webview#1)',
				'$disposeCustomDocument(/workspace/file.custom)',
			],
			unexpectedErrors: [],
		});
	});

	test('retries an editor whose shared document was canceled by closing another editor (#250622)', async () => {
		const customEditors = createCustomEditors({
			createCustomDocument: ({ attempt, token }) => {
				if (attempt === 1) {
					return new Promise((_resolve, reject) => {
						const listener = token.onCancellationRequested(() => {
							listener.dispose();
							reject(new CancellationError());
						});
					});
				}
				return Promise.resolve({ editable: false });
			},
		});

		const closed = customEditors.createInput();
		const remaining = customEditors.createInput();
		const resolving = [closed.input.resolve(), remaining.input.resolve()];
		await timeout(0);
		closed.input.dispose();
		const results = await Promise.allSettled(resolving);

		await remaining.input.resolve();
		remaining.input.dispose();
		await timeout(0);

		assert.deepStrictEqual({
			results: results.map(result => result.status === 'rejected' ? (result.reason as Error).message : result.status),
			calls: customEditors.calls,
			unexpectedErrors,
		}, {
			results: ['fulfilled', 'Canceled'],
			calls: [
				'addWebviewInput(webview#1)',
				'$createCustomDocument(/workspace/file.custom)',
				'addWebviewInput(webview#2)',
				'$createCustomDocument(/workspace/file.custom)',
				'$resolveCustomEditor(/workspace/file.custom, webview#2)',
				'$disposeCustomDocument(/workspace/file.custom)',
			],
			unexpectedErrors: [],
		});
	});

	test('retries an inline diff whose original document failed to open (#250622)', async () => {
		const originalResource = URI.file('/workspace/original.custom');
		const customEditors = createCustomEditors({
			capabilities: { supportsInlineDiff: true },
			createCustomDocument: async ({ path, attempt }) => {
				if (path === originalResource.path && attempt === 1) {
					throw new Error('Could not open the original document');
				}
				return { editable: false };
			},
		});

		const { input } = customEditors.createDiffInput(originalResource);
		await assert.rejects(input.resolve(), /Could not open the original document/);
		await input.resolve();
		input.dispose();
		await timeout(0);

		assert.deepStrictEqual({ calls: customEditors.calls, unexpectedErrors }, {
			calls: [
				'addWebviewInput(webview#1)',
				'$createCustomDocument(/workspace/file.custom)',
				'$createCustomDocument(/workspace/original.custom)',
				'$disposeCustomDocument(/workspace/file.custom)',
				'$createCustomDocument(/workspace/file.custom)',
				'$createCustomDocument(/workspace/original.custom)',
				'$resolveCustomEditorInlineDiff(/workspace/original.custom, /workspace/file.custom, webview#1)',
				'$disposeCustomDocument(/workspace/original.custom)',
				'$disposeCustomDocument(/workspace/file.custom)',
			],
			unexpectedErrors: [],
		});
	});
});
